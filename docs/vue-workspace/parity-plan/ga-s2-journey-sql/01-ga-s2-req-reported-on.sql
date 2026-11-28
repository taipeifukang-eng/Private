-- 需求單「實際提出日」（reported_on，老闆 2026-11-28 問卷 ga-journey-s2，M-GA-S2 F1）：
--   1. ga_service_requests 新增 reported_on（DATE）：先加欄位、用建單當天（台北）回填所有舊單、再設預設值與 NOT NULL
--      （不可直接 ADD COLUMN NOT NULL DEFAULT now()，那會讓舊單全變成套用當天）。新增索引 (reported_on DESC, created_at DESC) 供列表排序。
--   2. 改既有函式（完整新版）：ga_ws_req_create(jsonb,text)——讀 payload.reported_on（空＝今天；不可晚於今天、不可早於今天－60 天，白話錯誤），
--      寫入 reported_on，並把 reported_on／backfilled 併進 REQUEST_CREATED 事件內容。事件時間不動（歷程仍是真正建單時間）；其餘（權限、門市範圍、防重送）逐字保留。
--   沒有新增權限碼、沒有授權給任何角色。可重複執行。還原：20261128100000_ga_s2_req_reported_on.rollback.sql（已有補登資料時中止）。
DO $$
DECLARE d text;
BEGIN
  IF to_regclass('public.ga_service_requests') IS NULL OR to_regclass('public.ga_service_request_events') IS NULL
     OR to_regprocedure('public.ga_ws_req_create(jsonb,text)') IS NULL OR to_regprocedure('public.ga_rq_err(integer,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請先套用需求單（M7M8 B4 32-b4-request-rules）';
  END IF;
  d := pg_get_functiondef('public.ga_ws_req_create(jsonb,text)'::regprocedure);
  IF d NOT LIKE '%ga_req_create:%' OR d NOT LIKE '%REQUEST_CREATED%' THEN
    RAISE EXCEPTION 'ga_ws_req_create 現行定義與預期原版不同（找不到防重送與 REQUEST_CREATED 標記），為避免覆蓋被改過的函式而中止；請先用 pg_get_functiondef 比對';
  END IF;
END $$;

ALTER TABLE public.ga_service_requests ADD COLUMN IF NOT EXISTS reported_on date;
UPDATE public.ga_service_requests SET reported_on = (created_at AT TIME ZONE 'Asia/Taipei')::date WHERE reported_on IS NULL;
ALTER TABLE public.ga_service_requests ALTER COLUMN reported_on SET DEFAULT ((now() AT TIME ZONE 'Asia/Taipei')::date);
ALTER TABLE public.ga_service_requests ALTER COLUMN reported_on SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_service_requests_reported ON public.ga_service_requests (reported_on DESC, created_at DESC);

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
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_rep_txt text := NULLIF(btrim(COALESCE(p_payload->>'reported_on', '')), '');
  v_reported date;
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
  -- 實際提出日（補登用，選填）：沒填＝今天（台北）；不可晚於今天、不可早於今天－60 天。
  IF v_rep_txt IS NULL THEN
    v_reported := v_today;
  ELSE
    IF v_rep_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN public.ga_rq_err(400, 'REPORTED_ON_INVALID', '實際提出日格式錯誤（YYYY-MM-DD）'); END IF;
    BEGIN v_reported := v_rep_txt::date; EXCEPTION WHEN OTHERS THEN RETURN public.ga_rq_err(400, 'REPORTED_ON_INVALID', '實際提出日不存在'); END;
    IF v_reported > v_today THEN RETURN public.ga_rq_err(422, 'REPORTED_ON_FUTURE', '實際提出日不可晚於今天'); END IF;
    IF v_reported < v_today - 60 THEN RETURN public.ga_rq_err(422, 'REPORTED_ON_TOO_OLD', '實際提出日不可早於 60 天前（' || to_char(v_today - 60, 'YYYY-MM-DD') || ' 以後才可補登）'); END IF;
  END IF;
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
      desired_quantity, desired_unit, desired_spec, impact_description, temporary_workaround, contact_name, contact_phone, main_status, public_progress, reported_on)
    VALUES (v_store, v_uid, (SELECT full_name FROM public.profiles WHERE id = v_uid), p_payload->>'request_type', p_payload->>'title', p_payload->>'description',
      NULLIF(p_payload->>'resource_type', ''), NULLIF(p_payload->>'equipment_id', '')::uuid, NULLIF(p_payload->>'facility_id', '')::uuid, NULLIF(p_payload->>'part_id', '')::uuid,
      NULLIF(p_payload->>'desired_quantity', '')::numeric, NULLIF(p_payload->>'desired_unit', ''), NULLIF(p_payload->>'desired_spec', ''),
      NULLIF(p_payload->>'impact_description', ''), NULLIF(p_payload->>'temporary_workaround', ''), NULLIF(p_payload->>'contact_name', ''), NULLIF(p_payload->>'contact_phone', ''),
      'PENDING_INTAKE', '門市已送出需求，等待總務受理。', v_reported)
    RETURNING id, request_no INTO v_id, v_no;
    -- 歷程仍記真正的建單時間（事件 created_at 不動）；實際提出日與是否補登寫進事件內容。
    UPDATE public.ga_service_request_events
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('reported_on', to_char(v_reported, 'YYYY-MM-DD'), 'backfilled', v_reported <> v_today)
                      || CASE WHEN v_key IS NOT NULL THEN jsonb_build_object('idempotency_key', v_key) ELSE '{}'::jsonb END
     WHERE request_id = v_id AND event_type = 'REQUEST_CREATED';
    RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_id, 'request_no', v_no, 'main_status', 'PENDING_INTAKE'));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.ga_ws_req_create(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_req_create(jsonb, text) TO authenticated;
NOTIFY pgrst, 'reload schema';
