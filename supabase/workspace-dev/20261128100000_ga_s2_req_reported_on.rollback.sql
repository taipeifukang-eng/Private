-- 還原 20261128100000_ga_s2_req_reported_on.sql：ga_ws_req_create 還原成原版、移除索引與 reported_on 欄位。
--   已有補登資料（reported_on 與建單日不同的需求單）時中止，避免補登日期被丟掉。可重複執行。
DO $$
BEGIN
  IF to_regclass('public.ga_service_requests') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_service_requests' AND column_name = 'reported_on') THEN
    IF EXISTS (SELECT 1 FROM public.ga_service_requests WHERE reported_on <> (created_at AT TIME ZONE 'Asia/Taipei')::date) THEN
      RAISE EXCEPTION '已有補登的需求單（實際提出日與建單日不同），撤回會丟失補登日期，已中止';
    END IF;
  END IF;
END $$;

-- 原版 ga_ws_req_create
CREATE OR REPLACE FUNCTION public.ga_ws_req_create(p_payload jsonb, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_store uuid;
  v_any boolean;
  v_id uuid;
  v_no text;
  v_key text := ga_normalize_optional_text(p_key);
  v_exist public.ga_service_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.request.create') THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有建立總務需求單權限'); END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RETURN public.ga_rq_err(400, 'PAYLOAD_INVALID', '送出的內容格式錯誤'); END IF;
  BEGIN
    v_store := (p_payload->>'store_id')::uuid;
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_err(400, 'STORE_REQUIRED', '請選擇門市');
  END;
  IF v_store IS NULL OR NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_store) THEN RETURN public.ga_rq_err(400, 'STORE_REQUIRED', '請選擇門市'); END IF;
  v_any := has_permission(v_uid, 'general_affairs.request.manage') OR has_permission(v_uid, 'store.manage') OR has_permission(v_uid, 'employee.manage');
  IF NOT v_any AND NOT public.ga_rq_is_store_member(v_uid, v_store) THEN RETURN public.ga_rq_err(403, 'STORE_SCOPE', '只能替自己管理的門市建立需求單'); END IF;
  BEGIN
    -- 同一個固定識別 30 分鐘內只建一張（防連點重複送出）。
    IF v_key IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('ga_req_create:' || v_uid::text || ':' || v_key, 0));
      SELECT * INTO v_exist FROM public.ga_service_requests r
       WHERE r.created_by = v_uid AND r.created_at > now() - interval '30 minutes' AND r.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM public.ga_service_request_events e WHERE e.request_id = r.id AND e.event_type = 'REQUEST_CREATED' AND e.metadata->>'idempotency_key' = v_key)
       LIMIT 1;
      IF FOUND THEN RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', true, 'data', jsonb_build_object('id', v_exist.id, 'request_no', v_exist.request_no, 'main_status', v_exist.main_status)); END IF;
    END IF;
    INSERT INTO public.ga_service_requests (store_id, created_by, created_by_name, request_type, title, description, resource_type, equipment_id, facility_id, part_id,
      desired_quantity, desired_unit, desired_spec, impact_description, temporary_workaround, contact_name, contact_phone, main_status, public_progress)
    VALUES (v_store, v_uid, (SELECT full_name FROM public.profiles WHERE id = v_uid), p_payload->>'request_type', p_payload->>'title', p_payload->>'description',
      NULLIF(p_payload->>'resource_type', ''), NULLIF(p_payload->>'equipment_id', '')::uuid, NULLIF(p_payload->>'facility_id', '')::uuid, NULLIF(p_payload->>'part_id', '')::uuid,
      NULLIF(p_payload->>'desired_quantity', '')::numeric, NULLIF(p_payload->>'desired_unit', ''), NULLIF(p_payload->>'desired_spec', ''),
      NULLIF(p_payload->>'impact_description', ''), NULLIF(p_payload->>'temporary_workaround', ''), NULLIF(p_payload->>'contact_name', ''), NULLIF(p_payload->>'contact_phone', ''),
      'PENDING_INTAKE', '門市已送出需求，等待總務受理。')
    RETURNING id, request_no INTO v_id, v_no;
    IF v_key IS NOT NULL THEN
      UPDATE public.ga_service_request_events SET metadata = metadata || jsonb_build_object('idempotency_key', v_key) WHERE request_id = v_id AND event_type = 'REQUEST_CREATED';
    END IF;
    RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_id, 'request_no', v_no, 'main_status', 'PENDING_INTAKE'));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.ga_ws_req_create(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_req_create(jsonb, text) TO authenticated;
DROP INDEX IF EXISTS public.idx_ga_service_requests_reported;
ALTER TABLE public.ga_service_requests DROP COLUMN IF EXISTS reported_on;
NOTIFY pgrst, 'reload schema';
