-- 04-ga-s2-scrap-orders（設備報廢單：資料表、權限碼、函式）（正式區草稿，與 DEV 檔 20261128130000_ga_s2_scrap_orders.sql 內容相同，只差註解）：尚未在正式區執行。套用順序與撤回順序見同資料夾 README.md。
-- 設備報廢單（老闆 2026-11-28 問卷 ga-journey-s2，M-GA-S2 F4）：
--   流程：總務建立並送出（DRAFT → PENDING_APPROVAL）→ 主管確認（設備立即 SCRAPPED、QR 由既有觸發器作廢、單進 WAITING_DISPOSAL）→ 門市店長（或總務代報）附照片回報已處理（CLOSED）。
--   駁回：須填原因，回到 DRAFT 讓總務修改再送；主管確認前總務可撤回（CANCELED）。同一台設備同時只能有一張進行中的報廢單。
--   確認／駁回需要新權限 general_affairs.equipment_scrap.approve，且不可是建單人或最後送出的人（管理員也不例外）。
--   本檔：3 張表（報廢單、照片、事件）、1 條序號、1 個權限碼（不授權給任何角色）、函式 ga_ws_scrap_candidates／save／add_photos／remove_photo／action。
--   讀取走資料表列級權限（RLS），寫入全部走函式。守門觸發器在下一支檔（20261128140000_ga_s2_scrap_guard.sql），要最後套用。
--   不改任何既有函式。可重複執行。還原：20261128130000_ga_s2_scrap_orders.rollback.sql（表內有資料時中止）。
DO $$
BEGIN
  IF to_regclass('public.ga_equipment') IS NULL OR to_regclass('public.ga_asset_transfers') IS NULL OR to_regclass('public.ga_service_requests') IS NULL
     OR to_regclass('public.store_managers') IS NULL OR to_regclass('public.permissions') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite table (ga_equipment / ga_asset_transfers / ga_service_requests / store_managers / permissions)';
  END IF;
  IF to_regprocedure('public.has_permission(uuid,character varying)') IS NULL OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL
     OR to_regprocedure('public.current_user_has_permission(character varying)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite function (has_permission / ga_ws_actor_name / current_user_has_permission)';
  END IF;
END $$;

-- 權限碼（只新增，不指派給任何角色；到權限勾選頁授權）
INSERT INTO public.permissions (module, feature, code, action, description, is_active)
VALUES ('general_affairs', 'equipment_scrap', 'general_affairs.equipment_scrap.approve', 'approve',
        '設備報廢確認：確認或駁回設備報廢單（確認後設備立即變為報廢、QR 作廢）；不可確認自己建立或最後送出的單，管理員也不例外', true)
ON CONFLICT (code) DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS public.ga_equipment_scrap_no_seq;

CREATE TABLE IF NOT EXISTS public.ga_equipment_scrap_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scrap_no text NOT NULL,
  equipment_id uuid NOT NULL REFERENCES public.ga_equipment(id),
  equipment_name text NOT NULL,
  equipment_code text,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL', 'CLOSED', 'CANCELED')),
  reason text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  disposal_method text NOT NULL CHECK (disposal_method IN ('DISCARD', 'RECYCLE', 'SELL', 'DONATE', 'RETURN_VENDOR')),
  replacement_equipment_id uuid REFERENCES public.ga_equipment(id),
  request_id uuid REFERENCES public.ga_service_requests(id),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name text,
  submitted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  submitted_at timestamptz,
  approved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_by_name text,
  approved_at timestamptz,
  approved_note text,
  last_reject_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  last_reject_by_name text,
  last_reject_at timestamptz,
  last_reject_reason text,
  disposed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  disposed_by_name text,
  disposed_at timestamptz,
  disposed_note text,
  disposed_by_proxy boolean NOT NULL DEFAULT false,
  closed_at timestamptz,
  canceled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  canceled_by_name text,
  canceled_at timestamptz,
  canceled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_equipment_scrap_orders_no_key UNIQUE (scrap_no),
  CONSTRAINT ga_equipment_scrap_orders_replacement_differs CHECK (replacement_equipment_id IS NULL OR replacement_equipment_id <> equipment_id)
);
-- 同一台設備同時只能有一張進行中的報廢單
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_scrap_open_equipment ON public.ga_equipment_scrap_orders (equipment_id) WHERE status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL');
CREATE INDEX IF NOT EXISTS idx_ga_scrap_orders_status ON public.ga_equipment_scrap_orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ga_scrap_orders_store ON public.ga_equipment_scrap_orders (store_id, status);
CREATE INDEX IF NOT EXISTS idx_ga_scrap_orders_equipment ON public.ga_equipment_scrap_orders (equipment_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.ga_scrap_touch()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS trg_ga_scrap_orders_touch ON public.ga_equipment_scrap_orders;
CREATE TRIGGER trg_ga_scrap_orders_touch BEFORE UPDATE ON public.ga_equipment_scrap_orders FOR EACH ROW EXECUTE FUNCTION public.ga_scrap_touch();

CREATE TABLE IF NOT EXISTS public.ga_equipment_scrap_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.ga_equipment_scrap_orders(id) ON DELETE CASCADE,
  step text NOT NULL CHECK (step IN ('PROPOSE', 'DISPOSAL')),
  storage_bucket text NOT NULL DEFAULT 'general-affairs-attachments' CHECK (storage_bucket = 'general-affairs-attachments'),
  storage_path text NOT NULL CHECK (storage_path !~ '(^|/)\.\.(/|$)' AND storage_path !~ '^/' AND storage_path !~ '\\'),
  file_name text NOT NULL,
  content_type text NOT NULL CHECK (content_type LIKE 'image/%'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520),
  uploaded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_scrap_photos_order ON public.ga_equipment_scrap_photos (order_id, step);

CREATE TABLE IF NOT EXISTS public.ga_equipment_scrap_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.ga_equipment_scrap_orders(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('CREATED', 'UPDATED', 'PHOTO_ADDED', 'PHOTO_REMOVED', 'SUBMITTED', 'WITHDRAWN', 'REJECTED', 'APPROVED', 'DISPOSAL_REPORTED', 'CLOSED')),
  from_status text,
  to_status text,
  actor_id uuid,
  actor_name text,
  note text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_scrap_events_order ON public.ga_equipment_scrap_events (order_id, created_at);

-- 事件不可修改；一般使用者也不可刪除。只有後台維護身分（service_role／資料庫管理者）能刪，供測試資料清理與資料修復用（actor_id 刻意不設外鍵）。
CREATE OR REPLACE FUNCTION public.ga_scrap_events_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user IN ('service_role', 'postgres', 'supabase_admin') THEN RETURN OLD; END IF;
  RAISE EXCEPTION '設備報廢單的歷程紀錄不可修改或刪除';
END;
$$;
DROP TRIGGER IF EXISTS trg_ga_scrap_events_immutable ON public.ga_equipment_scrap_events;
CREATE TRIGGER trg_ga_scrap_events_immutable BEFORE UPDATE OR DELETE ON public.ga_equipment_scrap_events FOR EACH ROW EXECUTE FUNCTION public.ga_scrap_events_immutable();

ALTER TABLE public.ga_equipment_scrap_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_equipment_scrap_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_equipment_scrap_events ENABLE ROW LEVEL SECURITY;

-- 讀取：設備查看或管理、報廢確認權限，或該門市名單成員（店長待辦要看到自己門市的單）。沒有任何寫入政策：寫入只走函式。
DROP POLICY IF EXISTS ga_scrap_orders_read ON public.ga_equipment_scrap_orders;
CREATE POLICY ga_scrap_orders_read ON public.ga_equipment_scrap_orders FOR SELECT USING (
  public.current_user_has_permission('general_affairs.equipment.view')
  OR public.current_user_has_permission('general_affairs.equipment.manage')
  OR public.current_user_has_permission('general_affairs.equipment_scrap.approve')
  OR EXISTS (SELECT 1 FROM public.store_managers sm WHERE sm.user_id = auth.uid() AND sm.store_id = ga_equipment_scrap_orders.store_id)
);
DROP POLICY IF EXISTS ga_scrap_photos_read ON public.ga_equipment_scrap_photos;
CREATE POLICY ga_scrap_photos_read ON public.ga_equipment_scrap_photos FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.ga_equipment_scrap_orders o WHERE o.id = ga_equipment_scrap_photos.order_id)
);
DROP POLICY IF EXISTS ga_scrap_events_read ON public.ga_equipment_scrap_events;
CREATE POLICY ga_scrap_events_read ON public.ga_equipment_scrap_events FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.ga_equipment_scrap_orders o WHERE o.id = ga_equipment_scrap_events.order_id)
);
REVOKE ALL ON public.ga_equipment_scrap_orders, public.ga_equipment_scrap_photos, public.ga_equipment_scrap_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_equipment_scrap_orders, public.ga_equipment_scrap_photos, public.ga_equipment_scrap_events TO authenticated;
REVOKE ALL ON SEQUENCE public.ga_equipment_scrap_no_seq FROM PUBLIC, anon, authenticated;

-- 內部小工具：寫一筆事件
CREATE OR REPLACE FUNCTION public.ga_scrap_event(p_order uuid, p_type text, p_from text, p_to text, p_actor uuid, p_note text, p_meta jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
  INSERT INTO ga_equipment_scrap_events (order_id, event_type, from_status, to_status, actor_id, actor_name, note, metadata)
  VALUES (p_order, p_type, p_from, p_to, p_actor, ga_ws_actor_name(p_actor), NULLIF(btrim(COALESCE(p_note, '')), ''), COALESCE(p_meta, '{}'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.ga_scrap_event(uuid, text, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;

-- 內部小工具：設備是否可以開報廢單。回傳 NULL＝可以，否則回白話原因。
CREATE OR REPLACE FUNCTION public.ga_scrap_equipment_problem(p_equipment uuid, p_ignore_order uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  e record;
  v_no text;
BEGIN
  SELECT id, status, deleted_at INTO e FROM ga_equipment WHERE id = p_equipment;
  IF NOT FOUND OR e.deleted_at IS NOT NULL THEN RETURN '找不到這台設備'; END IF;
  IF e.status = 'SCRAPPED' THEN RETURN '這台設備已經是報廢狀態'; END IF;
  IF e.status <> 'ACTIVE' THEN RETURN '只有「使用中」的設備可以開報廢單'; END IF;
  SELECT transfer_no INTO v_no FROM ga_asset_transfers WHERE asset_type = 'EQUIPMENT' AND asset_id = p_equipment AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') LIMIT 1;
  IF v_no IS NOT NULL THEN RETURN format('這台設備有進行中的轉移單 %s，請先取消轉移單', v_no); END IF;
  SELECT scrap_no INTO v_no FROM ga_equipment_scrap_orders
   WHERE equipment_id = p_equipment AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL') AND id IS DISTINCT FROM p_ignore_order LIMIT 1;
  IF v_no IS NOT NULL THEN RETURN format('這台設備已經有進行中的報廢單 %s', v_no); END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.ga_scrap_equipment_problem(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 可選設備：使用中、未刪除、沒有進行中的報廢單與轉移單。
CREATE OR REPLACE FUNCTION public.ga_ws_scrap_candidates(p_q text DEFAULT NULL, p_store_id uuid DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := NULLIF(btrim(COALESCE(p_q, '')), '');
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'store_code', x->>'name'), '[]'::jsonb) INTO v_rows FROM (
    SELECT jsonb_build_object('id', e.id, 'asset_code', e.asset_code, 'name', e.name, 'store_id', e.store_id,
             'store_code', s.store_code, 'store_name', COALESCE(NULLIF(s.short_name, ''), s.store_name), 'brand', e.brand, 'model', e.model) AS x
      FROM ga_equipment e JOIN stores s ON s.id = e.store_id
     WHERE e.deleted_at IS NULL AND e.status = 'ACTIVE'
       AND (p_store_id IS NULL OR e.store_id = p_store_id)
       AND (v_q IS NULL OR e.name ILIKE '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%' OR e.asset_code ILIKE '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
       AND NOT EXISTS (SELECT 1 FROM ga_equipment_scrap_orders o WHERE o.equipment_id = e.id AND o.status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL'))
       AND NOT EXISTS (SELECT 1 FROM ga_asset_transfers t WHERE t.asset_type = 'EQUIPMENT' AND t.asset_id = e.id AND t.status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE'))
     ORDER BY s.store_code, e.name
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50)
  ) q;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', v_rows);
END;
$$;

-- 建立（p_id 為 NULL）或修改草稿。欄位：equipment_id、reason、disposal_method、replacement_equipment_id、request_id。
CREATE OR REPLACE FUNCTION public.ga_ws_scrap_save(p_id uuid, p_payload jsonb, p_expected_updated_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_payload->>'reason', '')), '');
  v_method text := NULLIF(btrim(COALESCE(p_payload->>'disposal_method', '')), '');
  v_eq uuid;
  v_repl uuid;
  v_req uuid;
  v_problem text;
  o ga_equipment_scrap_orders%ROWTYPE;
  e record;
  v_no text;
  v_id uuid := gen_random_uuid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資料格式錯誤'); END IF;
  BEGIN
    v_eq := NULLIF(p_payload->>'equipment_id', '')::uuid;
    v_repl := NULLIF(p_payload->>'replacement_equipment_id', '')::uuid;
    v_req := NULLIF(p_payload->>'request_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '設備、取代設備或需求單的格式錯誤');
  END;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請填寫報廢原因'); END IF;
  IF char_length(v_reason) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '報廢原因不可超過 500 字'); END IF;
  IF v_method IS NULL OR v_method NOT IN ('DISCARD', 'RECYCLE', 'SELL', 'DONATE', 'RETURN_VENDOR') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇處置方式');
  END IF;
  IF v_repl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ga_equipment WHERE id = v_repl AND deleted_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到取代的新設備');
  END IF;
  IF v_req IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ga_service_requests WHERE id = v_req AND deleted_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到相關需求單');
  END IF;

  IF p_id IS NULL THEN
    IF v_eq IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇要報廢的設備'); END IF;
    IF v_repl IS NOT NULL AND v_repl = v_eq THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取代的新設備不可以是同一台'); END IF;
    SELECT id, name, asset_code, store_id INTO e FROM ga_equipment WHERE id = v_eq FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到這台設備'); END IF;
    v_problem := ga_scrap_equipment_problem(v_eq, NULL);
    IF v_problem IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', CASE WHEN v_problem LIKE '%進行中的報廢單%' THEN 'ALREADY_OPEN' ELSE 'EQUIPMENT_NOT_ELIGIBLE' END, 'error', v_problem);
    END IF;
    v_no := 'ES' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('ga_equipment_scrap_no_seq')::text, 4, '0');
    BEGIN
      INSERT INTO ga_equipment_scrap_orders (id, scrap_no, equipment_id, equipment_name, equipment_code, store_id, reason, disposal_method, replacement_equipment_id, request_id, created_by, created_by_name)
      VALUES (v_id, v_no, v_eq, e.name, e.asset_code, e.store_id, v_reason, v_method, v_repl, v_req, v_uid, ga_ws_actor_name(v_uid));
    EXCEPTION WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ALREADY_OPEN', 'error', '這台設備已經有進行中的報廢單');
    END;
    PERFORM ga_scrap_event(v_id, 'CREATED', NULL, 'DRAFT', v_uid, v_reason, jsonb_build_object('disposal_method', v_method, 'equipment_id', v_eq));
    SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = v_id;
    RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at));
  END IF;

  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到報廢單'); END IF;
  IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單已被其他人處理過，請重新載入');
  END IF;
  IF o.status <> 'DRAFT' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '只有草稿（含被駁回退回的單）可以修改，請重新載入'); END IF;
  v_eq := COALESCE(v_eq, o.equipment_id);
  IF v_repl IS NOT NULL AND v_repl = v_eq THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取代的新設備不可以是同一台'); END IF;
  IF v_eq <> o.equipment_id THEN
    SELECT id, name, asset_code, store_id INTO e FROM ga_equipment WHERE id = v_eq FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到這台設備'); END IF;
    v_problem := ga_scrap_equipment_problem(v_eq, p_id);
    IF v_problem IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', CASE WHEN v_problem LIKE '%進行中的報廢單%' THEN 'ALREADY_OPEN' ELSE 'EQUIPMENT_NOT_ELIGIBLE' END, 'error', v_problem);
    END IF;
    BEGIN
      UPDATE ga_equipment_scrap_orders SET equipment_id = v_eq, equipment_name = e.name, equipment_code = e.asset_code, store_id = e.store_id WHERE id = p_id;
    EXCEPTION WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ALREADY_OPEN', 'error', '這台設備已經有進行中的報廢單');
    END;
  END IF;
  UPDATE ga_equipment_scrap_orders SET reason = v_reason, disposal_method = v_method, replacement_equipment_id = v_repl, request_id = v_req WHERE id = p_id;
  PERFORM ga_scrap_event(p_id, 'UPDATED', 'DRAFT', 'DRAFT', v_uid, v_reason, jsonb_build_object('disposal_method', v_method, 'equipment_id', v_eq));
  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at));
END;
$$;

-- 提出照片（草稿才可以增刪，最多 3 張；p_photos 為 [{path,file_name,content_type,size_bytes}]）
CREATE OR REPLACE FUNCTION public.ga_ws_scrap_add_photos(p_id uuid, p_photos jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  o ga_equipment_scrap_orders%ROWTYPE;
  v_prefix text := 'equipment-scraps/' || COALESCE(p_id::text, '') || '/propose/';
  v_have integer;
  v_new integer;
  p jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  IF p_photos IS NULL OR jsonb_typeof(p_photos) <> 'array' OR jsonb_array_length(p_photos) = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇照片'); END IF;
  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到報廢單'); END IF;
  IF o.status <> 'DRAFT' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '只有草稿可以增減照片，請重新載入'); END IF;
  SELECT count(*) INTO v_have FROM ga_equipment_scrap_photos WHERE order_id = p_id AND step = 'PROPOSE';
  v_new := jsonb_array_length(p_photos);
  IF v_have + v_new > 3 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '提出照片最多 3 張'); END IF;
  FOR p IN SELECT * FROM jsonb_array_elements(p_photos) LOOP
    IF left(COALESCE(p->>'path', ''), length(v_prefix)) <> v_prefix THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '照片路徑不屬於這張報廢單'); END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects so WHERE so.bucket_id = 'general-affairs-attachments' AND so.name = p->>'path') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '照片尚未上傳完成，請重新上傳'); END IF;
    IF COALESCE(p->>'content_type', '') NOT LIKE 'image/%' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '只收圖片'); END IF;
    INSERT INTO ga_equipment_scrap_photos (order_id, step, storage_path, file_name, content_type, size_bytes, uploaded_by)
    VALUES (p_id, 'PROPOSE', p->>'path', left(COALESCE(NULLIF(btrim(p->>'file_name'), ''), 'photo'), 200), lower(p->>'content_type'), COALESCE(NULLIF(p->>'size_bytes', '')::bigint, 0), v_uid);
  END LOOP;
  PERFORM ga_scrap_event(p_id, 'PHOTO_ADDED', 'DRAFT', 'DRAFT', v_uid, NULL, jsonb_build_object('count', v_new));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', p_id, 'photo_count', v_have + v_new));
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'status', 400, 'error', SQLERRM);
END;
$$;

CREATE OR REPLACE FUNCTION public.ga_ws_scrap_remove_photo(p_photo_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  ph ga_equipment_scrap_photos%ROWTYPE;
  o ga_equipment_scrap_orders%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  SELECT * INTO ph FROM ga_equipment_scrap_photos WHERE id = p_photo_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到照片'); END IF;
  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = ph.order_id FOR UPDATE;
  IF o.status <> 'DRAFT' OR ph.step <> 'PROPOSE' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '只有草稿的提出照片可以刪除，請重新載入'); END IF;
  DELETE FROM ga_equipment_scrap_photos WHERE id = p_photo_id;
  PERFORM ga_scrap_event(o.id, 'PHOTO_REMOVED', 'DRAFT', 'DRAFT', v_uid, NULL, jsonb_build_object('file_name', ph.file_name));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'removed_path', ph.storage_path));
END;
$$;

-- 狀態動作：submit、cancel、approve、reject、report_disposal
CREATE OR REPLACE FUNCTION public.ga_ws_scrap_action(p_id uuid, p_action text, p_expected_updated_at timestamptz DEFAULT NULL, p_note text DEFAULT NULL, p_photos jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  o ga_equipment_scrap_orders%ROWTYPE;
  e record;
  v_member boolean;
  v_manage boolean;
  v_has_mgr boolean;
  v_prefix text;
  v_n integer;
  p jsonb;
  v_problem text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_action NOT IN ('submit', 'cancel', 'approve', 'reject', 'report_disposal') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '動作錯誤'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '原因或備註不可超過 500 字'); END IF;
  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到報廢單'); END IF;
  v_manage := has_permission(v_uid, 'general_affairs.equipment.manage');

  -- 權限（先判斷，再判斷版本與狀態，避免沒權限的人從錯誤訊息探到單的狀態）
  IF p_action IN ('submit', 'cancel') AND NOT v_manage THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  IF p_action IN ('approve', 'reject') THEN
    IF NOT has_permission(v_uid, 'general_affairs.equipment_scrap.approve') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備報廢確認權限'); END IF;
    IF o.created_by = v_uid OR o.submitted_by = v_uid THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'SELF_APPROVAL', 'error', '您是這張單的提出人或最後送出的人，不能自己確認或駁回，請由其他持有「設備報廢確認」權限的人處理');
    END IF;
  END IF;
  IF p_action = 'report_disposal' THEN
    v_member := EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND store_id = o.store_id);
    IF NOT (v_member OR v_manage) THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有該門市店長或總務可以回報已處理'); END IF;
  END IF;

  IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單已被其他人處理過，請重新載入');
  END IF;

  IF p_action = 'submit' THEN
    IF o.status <> 'DRAFT' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是草稿，請重新載入'); END IF;
    v_problem := ga_scrap_equipment_problem(o.equipment_id, o.id);
    IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_NOT_ELIGIBLE', 'error', v_problem); END IF;
    UPDATE ga_equipment_scrap_orders SET status = 'PENDING_APPROVAL', submitted_by = v_uid, submitted_at = now() WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'SUBMITTED', 'DRAFT', 'PENDING_APPROVAL', v_uid, v_note);

  ELSIF p_action = 'cancel' THEN
    IF o.status NOT IN ('DRAFT', 'PENDING_APPROVAL') THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單已經不能撤回，請重新載入'); END IF;
    IF o.status = 'PENDING_APPROVAL' AND v_note IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '撤回已送出的單必須填寫原因'); END IF;
    UPDATE ga_equipment_scrap_orders SET status = 'CANCELED', canceled_by = v_uid, canceled_by_name = ga_ws_actor_name(v_uid), canceled_at = now(), canceled_reason = v_note WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'WITHDRAWN', o.status, 'CANCELED', v_uid, v_note);

  ELSIF p_action = 'reject' THEN
    IF o.status <> 'PENDING_APPROVAL' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是「待確認」，請重新載入'); END IF;
    IF v_note IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '駁回必須填寫原因'); END IF;
    UPDATE ga_equipment_scrap_orders SET status = 'DRAFT', last_reject_by = v_uid, last_reject_by_name = ga_ws_actor_name(v_uid), last_reject_at = now(), last_reject_reason = v_note, submitted_by = NULL, submitted_at = NULL WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'REJECTED', 'PENDING_APPROVAL', 'DRAFT', v_uid, v_note);

  ELSIF p_action = 'approve' THEN
    IF o.status <> 'PENDING_APPROVAL' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是「待確認」，請重新載入'); END IF;
    SELECT id, status, deleted_at INTO e FROM ga_equipment WHERE id = o.equipment_id FOR UPDATE;
    IF NOT FOUND OR e.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_NOT_ELIGIBLE', 'error', '找不到這台設備（可能已被刪除），無法確認報廢'); END IF;
    IF e.status = 'SCRAPPED' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_NOT_ELIGIBLE', 'error', '這台設備已經是報廢狀態'); END IF;
    SELECT transfer_no INTO v_problem FROM ga_asset_transfers WHERE asset_type = 'EQUIPMENT' AND asset_id = o.equipment_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') LIMIT 1;
    IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_TRANSFER', 'error', format('這台設備有進行中的轉移單 %s，請先取消轉移單', v_problem)); END IF;
    BEGIN
      PERFORM set_config('app.ga_scrap_confirm', 'on', true);
      UPDATE ga_equipment SET status = 'SCRAPPED', updated_by = v_uid WHERE id = o.equipment_id;
      PERFORM set_config('app.ga_scrap_confirm', '', true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.ga_scrap_confirm', '', true);
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_UPDATE_BLOCKED',
        'error', '設備所屬分類或門市已停用，或資料不符規則，請先處理後再確認（' || SQLERRM || '）');
    END;
    UPDATE ga_equipment_scrap_orders SET status = 'WAITING_DISPOSAL', approved_by = v_uid, approved_by_name = ga_ws_actor_name(v_uid), approved_at = now(), approved_note = v_note WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'APPROVED', 'PENDING_APPROVAL', 'WAITING_DISPOSAL', v_uid, v_note, jsonb_build_object('equipment_id', o.equipment_id));

  ELSIF p_action = 'report_disposal' THEN
    IF o.status <> 'WAITING_DISPOSAL' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是「待門市處理」，請重新載入'); END IF;
    IF p_photos IS NULL OR jsonb_typeof(p_photos) <> 'array' OR jsonb_array_length(p_photos) = 0 THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請至少上傳 1 張處理照片');
    END IF;
    IF jsonb_array_length(p_photos) > 3 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '處理照片最多 3 張'); END IF;
    v_prefix := 'equipment-scraps/' || o.id::text || '/disposal/';
    FOR p IN SELECT * FROM jsonb_array_elements(p_photos) LOOP
      IF left(COALESCE(p->>'path', ''), length(v_prefix)) <> v_prefix THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '照片路徑不屬於這張報廢單'); END IF;
      IF NOT EXISTS (SELECT 1 FROM storage.objects so WHERE so.bucket_id = 'general-affairs-attachments' AND so.name = p->>'path') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '照片尚未上傳完成，請重新上傳'); END IF;
      IF COALESCE(p->>'content_type', '') NOT LIKE 'image/%' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '只收圖片'); END IF;
    END LOOP;
    FOR p IN SELECT * FROM jsonb_array_elements(p_photos) LOOP
      INSERT INTO ga_equipment_scrap_photos (order_id, step, storage_path, file_name, content_type, size_bytes, uploaded_by)
      VALUES (o.id, 'DISPOSAL', p->>'path', left(COALESCE(NULLIF(btrim(p->>'file_name'), ''), 'photo'), 200), lower(p->>'content_type'), COALESCE(NULLIF(p->>'size_bytes', '')::bigint, 1), v_uid);
    END LOOP;
    v_has_mgr := EXISTS (SELECT 1 FROM store_managers WHERE store_id = o.store_id);
    UPDATE ga_equipment_scrap_orders
       SET status = 'CLOSED', disposed_by = v_uid, disposed_by_name = ga_ws_actor_name(v_uid), disposed_at = now(), disposed_note = v_note,
           disposed_by_proxy = NOT v_member, closed_at = now()
     WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'DISPOSAL_REPORTED', 'WAITING_DISPOSAL', 'CLOSED', v_uid, v_note, jsonb_build_object('proxy', NOT v_member, 'photo_count', jsonb_array_length(p_photos), 'store_has_managers', v_has_mgr));
    PERFORM ga_scrap_event(p_id, 'CLOSED', 'WAITING_DISPOSAL', 'CLOSED', v_uid, NULL);
  END IF;

  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at, 'disposed_by_proxy', o.disposed_by_proxy));
END;
$$;

REVOKE ALL ON FUNCTION public.ga_ws_scrap_candidates(text, uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_scrap_save(uuid, jsonb, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_scrap_add_photos(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_scrap_remove_photo(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_scrap_action(uuid, text, timestamptz, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_candidates(text, uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_save(uuid, jsonb, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_add_photos(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_remove_photo(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_action(uuid, text, timestamptz, text, jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
