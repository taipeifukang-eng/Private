-- 總部與倉庫設備的轉移單與報廢單（M9 正式區補丁 104（DEV 已實跑：supabase/workspace-dev/20261205100000_ga_hq_transfer_scrap.sql；正式區尚未套用，等使用者同意））。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md 第 10 節第 1 點。
-- 前置：99_ga_item_master_foundation.sql 必須已套用（ga_equipment.store_id 可空與 ga_equipment_placement_check）。
-- 白話：
--   1. 轉移單：轉出端與轉入端都可以是「門市」「總部使用單位（可帶保管員工）」「倉庫（庫存位置）」。轉到門市時清空使用單位、庫存位置、保管人；轉到總部要選使用單位（保管員工可空）；轉到倉庫要選庫存位置。
--      門市端仍由該店店長確認交出／收到；總部或倉庫端由有設備管理權限的總務確認。完成時依 ga_equipment_placement_check 設定欄位並寫異動紀錄（門市對門市仍是 STORE_TRANSFER，其餘是新類型 PLACE_TRANSFER）。
--      總部或倉庫沒有門市可以接手，所以只有門市對門市才會把進行中的維修單搬走。設施仍只能在門市之間轉移。
--   2. 報廢單：總部與倉庫設備（store_id 為空）也能開單，流程、權限與審核與門市設備相同（建單／送出／撤回要設備管理權限，確認／駁回要設備報廢確認權限且不可自己確認，回報已處理由總務代報）。
--   3. 新增內部函式 ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid)：建立報廢單草稿，手動建單與盤點後續共用（只有 service_role 與其他 SECURITY DEFINER 函式可執行）。
--   4. 移除 99 的 HQ_EQUIPMENT_UNSUPPORTED 擋板（觸發器與 ga_hq_equipment_unsupported）；更正所屬門市遇到總部或倉庫設備給白話提示（要換地點請用轉移單）。
-- 不動：asset_code 取號、ga_ws_po_receive、ga_ws_po_dispatch、ga_next_equipment_asset_code、ga_asset_code_sequences。
-- 守衛：9 個既有函式本文（忽略 CR）md5 必須是原版或已是 104 版，否則中止、不改任何東西（ga_ws_transfer_create 舊簽章要是原版，新簽章要是 104 版）。不改任何資料列。可重複執行。
-- 還原：104_ga_hq_transfer_scrap.rollback.sql（已有總部或倉庫的轉移單、報廢單時中止）。驗證（唯讀）：104_ga_hq_transfer_scrap.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ===================================================================== 0. 前置與守衛
DO $$
DECLARE v text;
BEGIN
  IF to_regclass('public.ga_asset_transfers') IS NULL OR to_regclass('public.ga_asset_events') IS NULL OR to_regclass('public.ga_equipment_scrap_orders') IS NULL
     OR to_regclass('public.organization_units') IS NULL OR to_regclass('public.store_employees') IS NULL OR to_regclass('public.ga_inventory_locations') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少轉移單、報廢單、組織單位、員工或庫存位置資料表，請先套用前面的補丁';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_placement_check' AND conrelid = 'public.ga_equipment'::regclass) THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_equipment_placement_check，請先套用 99_ga_item_master_foundation';
  END IF;
  IF to_regprocedure('public.has_permission(uuid,character varying)') IS NULL OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL
     OR to_regprocedure('public.ga_scrap_event(uuid,text,text,text,uuid,text,jsonb)') IS NULL OR to_regprocedure('public.ga_scrap_equipment_problem(uuid,uuid)') IS NULL
     OR to_regprocedure('public.ga_ws_lock_asset(text,uuid)') IS NULL OR to_regprocedure('public.ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少報廢單或轉移單的內部函式，請先套用 M7/M8 與 ga-s2 的補丁';
  END IF;
  -- ga_ws_transfer_create：舊簽章（5 個參數）本文必須是原版；若已是新簽章（9 個參數）本文必須是 104 版
  IF to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)');
    IF v IS NULL OR v NOT IN ('cb04418730c777f4408dddfc4d9184f1', '6aa1a78c19820e5a4de54e93422f84e3') THEN RAISE EXCEPTION 'ga_ws_transfer_create 新簽章的本文不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  ELSIF to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text)');
    IF v <> 'c0895e163e52bf74f326f4b9d13efa1b' THEN RAISE EXCEPTION 'ga_ws_transfer_create 不是原版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  ELSE RAISE EXCEPTION '找不到 ga_ws_transfer_create，請先套用 M7/M8 第 2 批的轉移單補丁'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_handover(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('1a77fd84c4c9d42514ac182aba3d15ee', 'eca3688613770e65cdcfc134a99822e2') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_handover 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('c9b96e563e92dce1ca2364382228cfec', '2989b9857209ab5f5bac55502faaa557') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_receive 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('9f7d5794969be325f878d2c99c8cb844', '18736348049a1875e78dd5fab5a901bf') THEN RAISE EXCEPTION 'ga_ws_correct_asset_store 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_move_preview(text,uuid)');
  IF v IS NULL OR v NOT IN ('3777875f5686fba3ed4a6bec5188f5ba', '19d65ef390bf47df91d9bed734ab5b35') THEN RAISE EXCEPTION 'ga_ws_asset_move_preview 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_candidates(text,uuid,integer)');
  IF v IS NULL OR v NOT IN ('8d02a7c92e7e8a9400d748258228f7fb', 'bd1b7b99d7e89b18517eb5c37fab5e62') THEN RAISE EXCEPTION 'ga_ws_scrap_candidates 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_save(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('2fb777307134514ab5d61642b31a6185', '00d5937995b53937fe974a1399ba9309') THEN RAISE EXCEPTION 'ga_ws_scrap_save 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_action(uuid,text,timestamp with time zone,text,jsonb)');
  IF v IS NULL OR v NOT IN ('566a78ce52f5462381cdbf629932b4d8', '634c27b4a6e29b84fd7ba5b6f1c0db92') THEN RAISE EXCEPTION 'ga_ws_scrap_action 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_cancel(uuid,text)');
  IF v IS NULL OR v NOT IN ('ef5a8cbad15e6437d06654ba6818d572', '8a208fe7e70fa885d39ea82dfbefe608') THEN RAISE EXCEPTION 'ga_ws_transfer_cancel 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

-- ===================================================================== 1. 轉移單：轉出／轉入可以是門市、總部使用單位或倉庫
ALTER TABLE public.ga_asset_transfers ALTER COLUMN from_store_id DROP NOT NULL;
ALTER TABLE public.ga_asset_transfers ALTER COLUMN to_store_id DROP NOT NULL;
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS from_kind text NOT NULL DEFAULT 'STORE';
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS from_department_id uuid REFERENCES public.organization_units(id);
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS from_location_id uuid REFERENCES public.ga_inventory_locations(id);
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS from_place text;
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS to_kind text NOT NULL DEFAULT 'STORE';
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS to_department_id uuid REFERENCES public.organization_units(id);
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS to_location_id uuid REFERENCES public.ga_inventory_locations(id);
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS to_custodian_id uuid REFERENCES public.store_employees(id);
ALTER TABLE public.ga_asset_transfers ADD COLUMN IF NOT EXISTS to_place text;
COMMENT ON COLUMN public.ga_asset_transfers.from_kind IS '轉出端類型：STORE 門市／DEPARTMENT 總部使用單位／WAREHOUSE 倉庫（庫存位置）';
COMMENT ON COLUMN public.ga_asset_transfers.to_kind IS '轉入端類型：STORE／DEPARTMENT（可帶保管員工 to_custodian_id）／WAREHOUSE';
COMMENT ON COLUMN public.ga_asset_transfers.from_place IS '發起當時轉出端的顯示文字（門市代碼與名稱、總部單位與保管人、倉庫名稱）';
COMMENT ON COLUMN public.ga_asset_transfers.to_place IS '發起當時轉入端的顯示文字';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_asset_transfers_kinds_check' AND conrelid = 'public.ga_asset_transfers'::regclass) THEN
    ALTER TABLE public.ga_asset_transfers ADD CONSTRAINT ga_asset_transfers_kinds_check CHECK (from_kind IN ('STORE', 'DEPARTMENT', 'WAREHOUSE') AND to_kind IN ('STORE', 'DEPARTMENT', 'WAREHOUSE'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_asset_transfers_from_shape' AND conrelid = 'public.ga_asset_transfers'::regclass) THEN
    ALTER TABLE public.ga_asset_transfers ADD CONSTRAINT ga_asset_transfers_from_shape CHECK (
      (from_kind = 'STORE' AND from_store_id IS NOT NULL AND from_department_id IS NULL AND from_location_id IS NULL)
      OR (from_kind = 'DEPARTMENT' AND from_store_id IS NULL AND from_department_id IS NOT NULL)
      OR (from_kind = 'WAREHOUSE' AND from_store_id IS NULL AND from_department_id IS NULL AND from_location_id IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_asset_transfers_to_shape' AND conrelid = 'public.ga_asset_transfers'::regclass) THEN
    ALTER TABLE public.ga_asset_transfers ADD CONSTRAINT ga_asset_transfers_to_shape CHECK (
      (to_kind = 'STORE' AND to_store_id IS NOT NULL AND to_department_id IS NULL AND to_location_id IS NULL AND to_custodian_id IS NULL)
      OR (to_kind = 'DEPARTMENT' AND to_store_id IS NULL AND to_department_id IS NOT NULL AND to_location_id IS NULL)
      OR (to_kind = 'WAREHOUSE' AND to_store_id IS NULL AND to_department_id IS NULL AND to_location_id IS NOT NULL AND to_custodian_id IS NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_asset_transfers_facility_store_only' AND conrelid = 'public.ga_asset_transfers'::regclass) THEN
    ALTER TABLE public.ga_asset_transfers ADD CONSTRAINT ga_asset_transfers_facility_store_only CHECK (asset_type = 'EQUIPMENT' OR (from_kind = 'STORE' AND to_kind = 'STORE'));
  END IF;
END $$;

-- 異動紀錄：記轉出／轉入的顯示文字；非門市對門市的完成事件用新類型 PLACE_TRANSFER（門市對門市仍是 STORE_TRANSFER，行為不變）
ALTER TABLE public.ga_asset_events ADD COLUMN IF NOT EXISTS from_place text;
ALTER TABLE public.ga_asset_events ADD COLUMN IF NOT EXISTS to_place text;
DO $$
DECLARE v_name text; v_def text;
BEGIN
  SELECT conname, pg_get_constraintdef(oid) INTO v_name, v_def FROM pg_constraint
   WHERE conrelid = 'public.ga_asset_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%STORE_TRANSFER%' LIMIT 1;
  IF v_name IS NULL THEN RAISE EXCEPTION '找不到 ga_asset_events 的事件類型限制，中止'; END IF;
  IF v_def NOT LIKE '%PLACE_TRANSFER%' THEN
    EXECUTE format('ALTER TABLE public.ga_asset_events DROP CONSTRAINT %I', v_name);
    EXECUTE 'ALTER TABLE public.ga_asset_events ADD CONSTRAINT ga_asset_events_event_type_check ' || replace(v_def, '''STORE_TRANSFER''::text', '''STORE_TRANSFER''::text, ''PLACE_TRANSFER''::text');
  END IF;
END $$;

-- ===================================================================== 2. 報廢單：總部與倉庫設備也能開單
ALTER TABLE public.ga_equipment_scrap_orders ALTER COLUMN store_id DROP NOT NULL;
ALTER TABLE public.ga_equipment_scrap_orders ADD COLUMN IF NOT EXISTS place_label text;
ALTER TABLE public.ga_equipment_scrap_orders ADD COLUMN IF NOT EXISTS source_type text;
ALTER TABLE public.ga_equipment_scrap_orders ADD COLUMN IF NOT EXISTS source_id uuid;
COMMENT ON COLUMN public.ga_equipment_scrap_orders.place_label IS '建單當時設備放置處的顯示文字（門市、總部單位與保管人、倉庫）；總部與倉庫設備 store_id 為空';
COMMENT ON COLUMN public.ga_equipment_scrap_orders.source_type IS '建單來源：MANUAL 總務手動、STOCKTAKE 盤點盤虧…；source_id 為來源單 id';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_scrap_orders_source_len' AND conrelid = 'public.ga_equipment_scrap_orders'::regclass) THEN
    ALTER TABLE public.ga_equipment_scrap_orders ADD CONSTRAINT ga_scrap_orders_source_len CHECK (source_type IS NULL OR char_length(source_type) <= 30);
  END IF;
END $$;

-- 99 的「總部與倉庫設備暫不支援」擋板不再需要：移除觸發器與函式
DROP TRIGGER IF EXISTS trg_ga_asset_transfers_hq_unsupported ON public.ga_asset_transfers;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_orders_hq_unsupported ON public.ga_equipment_scrap_orders;
DROP FUNCTION IF EXISTS public.ga_hq_equipment_unsupported();

-- ===================================================================== 3. 內部函式
CREATE OR REPLACE FUNCTION public.ga_place_label(p_kind text, p_store uuid, p_department uuid, p_location uuid, p_custodian uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
  SELECT CASE p_kind
    WHEN 'STORE' THEN (SELECT s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name) FROM stores s WHERE s.id = p_store)
    WHEN 'DEPARTMENT' THEN '總部 ' || COALESCE((SELECT d.name FROM organization_units d WHERE d.id = p_department), '（單位已不存在）')
                           || COALESCE('（保管：' || (SELECT se.employee_name FROM store_employees se WHERE se.id = p_custodian) || '）', '')
    WHEN 'WAREHOUSE' THEN '倉庫 ' || COALESCE((SELECT l.name FROM ga_inventory_locations l WHERE l.id = p_location), '（位置已不存在）')
  END
$fn$;
CREATE OR REPLACE FUNCTION public.ga_equipment_place_label(p_equipment uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
  SELECT ga_place_label(
           CASE WHEN e.store_id IS NOT NULL THEN 'STORE' WHEN e.use_department_id IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END,
           e.store_id, e.use_department_id, e.inventory_location_id, e.custodian_employee_id)
    FROM ga_equipment e WHERE e.id = p_equipment
$fn$;
REVOKE ALL ON FUNCTION public.ga_place_label(text, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ga_equipment_place_label(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_place_label(text, uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ga_equipment_place_label(uuid) TO service_role;

-- 建立報廢單草稿（內部函式；總務手動建單 ga_ws_scrap_save 與盤點核准後的盤虧都呼叫它，只有 service_role／其他 SECURITY DEFINER 函式能執行）。
--   p_equipment_ids：要報廢的設備 id 陣列（可多台，重複會去重）；p_reason 必填（≤500 字）；p_actor：建單人（寫進建單人與事件，可為 NULL）。
--   p_source / p_source_id：來源類型與來源單 id（例如 'STOCKTAKE' 與盤點計畫 id；手動建單為 'MANUAL'），寫進報廢單與 CREATED 事件。
--   其餘三個可省略：處置方式預設 DISCARD（草稿，總務之後可改）、取代設備、相關需求單。
--   每台設備各自判斷：可以就建一張 DRAFT 單；不行（找不到、已報廢、非使用中、有進行中轉移單或報廢單）就略過並回報原因，不影響其他台。
--   回傳 {"created":[{"equipment_id","id","scrap_no"}],"skipped":[{"equipment_id","code","reason"}]}；code 為 NOT_FOUND／ALREADY_OPEN／EQUIPMENT_NOT_ELIGIBLE。
--   參數本身不合法（沒有原因、原因太長、處置方式錯誤、沒有設備）直接丟例外。不檢查權限：呼叫端自己負責。
CREATE OR REPLACE FUNCTION public.ga_scrap_create_draft(
  p_equipment_ids uuid[], p_reason text, p_actor uuid, p_source text DEFAULT 'MANUAL', p_source_id uuid DEFAULT NULL,
  p_disposal_method text DEFAULT 'DISCARD', p_replacement_equipment_id uuid DEFAULT NULL, p_request_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_method text := COALESCE(NULLIF(btrim(COALESCE(p_disposal_method, '')), ''), 'DISCARD');
  v_source text := COALESCE(NULLIF(btrim(COALESCE(p_source, '')), ''), 'MANUAL');
  v_ids uuid[];
  v_eq uuid;
  e record;
  v_problem text;
  v_id uuid;
  v_no text;
  v_created jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
BEGIN
  IF v_reason IS NULL THEN RAISE EXCEPTION '請填寫報廢原因'; END IF;
  IF char_length(v_reason) > 500 THEN RAISE EXCEPTION '報廢原因不可超過 500 字'; END IF;
  IF v_method NOT IN ('DISCARD', 'RECYCLE', 'SELL', 'DONATE', 'RETURN_VENDOR') THEN RAISE EXCEPTION '處置方式錯誤'; END IF;
  IF char_length(v_source) > 30 THEN RAISE EXCEPTION '來源類型不可超過 30 字'; END IF;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids FROM unnest(p_equipment_ids) AS x WHERE x IS NOT NULL;
  IF v_ids IS NULL OR cardinality(v_ids) = 0 THEN RAISE EXCEPTION '請指定要報廢的設備'; END IF;
  IF p_replacement_equipment_id IS NOT NULL AND (p_replacement_equipment_id = ANY (v_ids) OR NOT EXISTS (SELECT 1 FROM ga_equipment WHERE id = p_replacement_equipment_id AND deleted_at IS NULL)) THEN
    RAISE EXCEPTION '找不到取代的新設備，或取代的新設備不可以是同一台';
  END IF;
  IF p_request_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ga_service_requests WHERE id = p_request_id AND deleted_at IS NULL) THEN RAISE EXCEPTION '找不到相關需求單'; END IF;
  FOREACH v_eq IN ARRAY v_ids LOOP
    SELECT id, name, asset_code, store_id INTO e FROM ga_equipment WHERE id = v_eq FOR UPDATE;
    IF NOT FOUND THEN
      v_skipped := v_skipped || jsonb_build_object('equipment_id', v_eq, 'code', 'NOT_FOUND', 'reason', '找不到這台設備');
      CONTINUE;
    END IF;
    v_problem := ga_scrap_equipment_problem(v_eq, NULL);
    IF v_problem IS NOT NULL THEN
      v_skipped := v_skipped || jsonb_build_object('equipment_id', v_eq, 'code', CASE WHEN v_problem LIKE '%進行中的報廢單%' THEN 'ALREADY_OPEN' ELSE 'EQUIPMENT_NOT_ELIGIBLE' END, 'reason', v_problem);
      CONTINUE;
    END IF;
    v_id := gen_random_uuid();
    v_no := 'ES' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('ga_equipment_scrap_no_seq')::text, 4, '0');
    BEGIN
      INSERT INTO ga_equipment_scrap_orders (id, scrap_no, equipment_id, equipment_name, equipment_code, store_id, place_label, source_type, source_id,
                                             reason, disposal_method, replacement_equipment_id, request_id, created_by, created_by_name)
      VALUES (v_id, v_no, v_eq, e.name, e.asset_code, e.store_id, ga_equipment_place_label(v_eq), v_source, p_source_id,
              v_reason, v_method, p_replacement_equipment_id, p_request_id, p_actor, ga_ws_actor_name(p_actor));
    EXCEPTION WHEN unique_violation THEN
      v_skipped := v_skipped || jsonb_build_object('equipment_id', v_eq, 'code', 'ALREADY_OPEN', 'reason', '這台設備已經有進行中的報廢單');
      CONTINUE;
    END;
    PERFORM ga_scrap_event(v_id, 'CREATED', NULL, 'DRAFT', p_actor, v_reason,
      jsonb_build_object('disposal_method', v_method, 'equipment_id', v_eq, 'source', v_source, 'source_id', p_source_id));
    v_created := v_created || jsonb_build_object('equipment_id', v_eq, 'id', v_id, 'scrap_no', v_no);
  END LOOP;
  RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
END;
$fn$;
REVOKE ALL ON FUNCTION public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid) TO service_role;

-- ===================================================================== 4. 使用者函式（轉移單 5 個、報廢單 3 個、搬單預覽 1 個；替換既有函式，簽章除了 ga_ws_transfer_create 外都不變；取消轉移單 ga_ws_transfer_cancel 只多帶轉出／轉入顯示文字）
-- ga_ws_transfer_create 多了 4 個有預設值的參數（轉入地點類型、使用單位、保管員工、庫存位置），舊的 5 個參數呼叫方式照常可用；舊簽章先移除再建新的。
DROP FUNCTION IF EXISTS public.ga_ws_transfer_create(text, uuid, uuid, text, text);
CREATE OR REPLACE FUNCTION public.ga_ws_transfer_create(
  p_type text, p_asset_id uuid, p_to_store_id uuid, p_reason text, p_note text DEFAULT NULL,
  p_to_kind text DEFAULT 'STORE', p_to_department_id uuid DEFAULT NULL, p_to_custodian_id uuid DEFAULT NULL, p_to_location_id uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_a jsonb;
  v_eq record;
  v_from_kind text := 'STORE';
  v_from_store uuid;
  v_from_dept uuid;
  v_from_loc uuid;
  v_from_cust uuid;
  v_to_kind text := COALESCE(NULLIF(btrim(COALESCE(p_to_kind, '')), ''), 'STORE');
  v_to_store uuid;
  v_to_dept uuid;
  v_to_loc uuid;
  v_to_cust uuid;
  v_from_place text;
  v_to_place text;
  v_counts jsonb;
  v_id uuid := gen_random_uuid();
  v_no text;
  v_status text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type NOT IN ('EQUIPMENT', 'FACILITY') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', CASE p_type WHEN 'EQUIPMENT' THEN '沒有設備管理權限' ELSE '沒有設施管理權限' END);
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入轉移原因'); END IF;
  IF char_length(v_reason) > 200 OR char_length(COALESCE(v_note, '')) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉移原因不可超過 200 字、備註不可超過 500 字');
  END IF;
  IF v_to_kind NOT IN ('STORE', 'DEPARTMENT', 'WAREHOUSE') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入地點類型錯誤'); END IF;
  IF p_type = 'FACILITY' AND v_to_kind <> 'STORE' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '設施只能轉到門市'); END IF;
  v_a := ga_ws_lock_asset(p_type, p_asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  v_status := v_a->>'status';
  IF (p_type = 'EQUIPMENT' AND v_status = 'SCRAPPED') OR (p_type = 'FACILITY' AND v_status = 'RETIRED') OR (v_a->>'qr_revoked_at') IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '已報廢或已作廢 QR 的資產不能轉移，請先恢復使用');
  END IF;
  -- 轉出端（目前所在）：門市、總部使用單位，或倉庫（庫存位置）
  v_from_store := (v_a->>'store_id')::uuid;
  IF p_type = 'EQUIPMENT' THEN
    SELECT store_id, use_department_id, inventory_location_id, custodian_employee_id INTO v_eq FROM ga_equipment WHERE id = p_asset_id;
    v_from_store := v_eq.store_id;
    v_from_cust := v_eq.custodian_employee_id;
    IF v_eq.store_id IS NOT NULL THEN v_from_kind := 'STORE';
    ELSIF v_eq.use_department_id IS NOT NULL THEN v_from_kind := 'DEPARTMENT'; v_from_dept := v_eq.use_department_id; v_from_loc := v_eq.inventory_location_id;
    ELSE v_from_kind := 'WAREHOUSE'; v_from_loc := v_eq.inventory_location_id; END IF;
  END IF;
  -- 轉入端
  IF v_to_kind = 'STORE' THEN
    IF p_to_store_id IS NULL OR NOT ga_is_store_active(p_to_store_id) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市'); END IF;
    IF p_to_store_id = v_from_store THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入門市與目前所屬門市相同'); END IF;
    v_to_store := p_to_store_id;
  ELSIF v_to_kind = 'DEPARTMENT' THEN
    IF p_to_department_id IS NULL OR NOT EXISTS (SELECT 1 FROM organization_units WHERE id = p_to_department_id AND status = 'active') THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的使用單位');
    END IF;
    IF p_to_custodian_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM store_employees WHERE id = p_to_custodian_id AND is_active) THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到這位在職的保管人');
    END IF;
    IF v_eq.store_id IS NULL AND v_eq.use_department_id IS NOT DISTINCT FROM p_to_department_id AND v_eq.custodian_employee_id IS NOT DISTINCT FROM p_to_custodian_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入的使用單位與保管人跟目前相同');
    END IF;
    v_to_dept := p_to_department_id;
    v_to_cust := p_to_custodian_id;
  ELSE
    IF p_to_location_id IS NULL OR NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE id = p_to_location_id AND deleted_at IS NULL AND is_active) THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的庫存位置');
    END IF;
    IF v_eq.store_id IS NULL AND v_eq.use_department_id IS NULL AND v_eq.inventory_location_id IS NOT DISTINCT FROM p_to_location_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入的庫存位置跟目前相同');
    END IF;
    v_to_loc := p_to_location_id;
  END IF;
  IF EXISTS (SELECT 1 FROM ga_asset_transfers WHERE asset_type = p_type AND asset_id = p_asset_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_TRANSFER', 'error', '這項資產已有進行中的轉移單');
  END IF;
  IF p_type = 'EQUIPMENT' AND EXISTS (SELECT 1 FROM ga_equipment_scrap_orders WHERE equipment_id = p_asset_id AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_SCRAP', 'error', '這項資產有進行中的報廢單，請先處理');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_asset_id);
  v_from_place := ga_place_label(v_from_kind, v_from_store, v_from_dept, v_from_loc, CASE WHEN v_from_kind = 'DEPARTMENT' THEN v_from_cust END);
  v_to_place := ga_place_label(v_to_kind, v_to_store, v_to_dept, v_to_loc, v_to_cust);
  v_no := 'AT' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('ga_asset_transfer_no_seq')::text, 4, '0');
  INSERT INTO ga_asset_transfers (id, transfer_no, asset_type, asset_id, asset_name, asset_code, from_store_id, to_store_id, reason, note,
                                  open_request_count, requested_by, requested_by_name,
                                  from_kind, from_department_id, from_location_id, from_place, to_kind, to_department_id, to_location_id, to_custodian_id, to_place)
  VALUES (v_id, v_no, p_type, p_asset_id, v_a->>'name', v_a->>'code', v_from_store, v_to_store, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid),
          v_from_kind, v_from_dept, v_from_loc, v_from_place, v_to_kind, v_to_dept, v_to_loc, v_to_cust, v_to_place);
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, note,
                               open_request_count, actor_id, actor_name, from_place, to_place)
  VALUES (p_type, p_asset_id, v_a->>'name', v_a->>'code', 'TRANSFER_REQUESTED', v_from_store, v_to_store, v_id, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid), v_from_place, v_to_place);
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object(
    'id', v_id, 'transfer_no', v_no, 'status', 'PENDING_HANDOVER', 'open_count', (v_counts->>'open_count')::integer, 'from_place', v_from_place, 'to_place', v_to_place));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_transfer_confirm_handover(p_transfer_id uuid, p_note text DEFAULT NULL::text, p_photos jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  t ga_asset_transfers%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註不可超過 500 字'); END IF;
  SELECT * INTO t FROM ga_asset_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到轉移單'); END IF;
  -- 轉出端是門市：只認該店店長；轉出端是總部或倉庫：沒有店長，由有設備管理權限的總務確認。
  IF t.from_kind = 'STORE' THEN
    IF NOT EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND role_type = 'store_manager' AND store_id = t.from_store_id) THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有轉出門市的店長可以確認交出');
    END IF;
  ELSIF NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '轉出端是總部或倉庫，只有有設備管理權限的總務可以確認交出');
  END IF;
  IF t.status <> 'PENDING_HANDOVER' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張轉移單目前不是「待交出」狀態，請重新載入');
  END IF;
  UPDATE ga_asset_transfers SET status = 'PENDING_RECEIVE', handover_by = v_uid, handover_by_name = ga_ws_actor_name(v_uid),
         handover_at = now(), handover_note = v_note, updated_at = now() WHERE id = p_transfer_id;
  PERFORM ga_ws_transfer_add_photos(p_transfer_id, 'HANDOVER', p_photos);
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, note, actor_id, actor_name, from_place, to_place)
  VALUES (t.asset_type, t.asset_id, t.asset_name, t.asset_code, 'TRANSFER_HANDED_OVER', t.from_store_id, t.to_store_id, t.id, v_note, v_uid, ga_ws_actor_name(v_uid), t.from_place, t.to_place);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'PENDING_RECEIVE'));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_transfer_confirm_receive(p_transfer_id uuid, p_note text DEFAULT NULL::text, p_photos jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  t ga_asset_transfers%ROWTYPE;
  v_a jsonb;
  v_eq record;
  v_counts jsonb;
  v_event uuid;
  v_moved jsonb := '{}'::jsonb;
  v_event_type text;
  v_changed boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註不可超過 500 字'); END IF;
  SELECT * INTO t FROM ga_asset_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到轉移單'); END IF;
  -- 轉入端是門市：只認該店店長；轉入端是總部或倉庫：由有設備管理權限的總務確認。
  IF t.to_kind = 'STORE' THEN
    IF NOT EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND role_type = 'store_manager' AND store_id = t.to_store_id) THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有轉入門市的店長可以確認收到');
    END IF;
  ELSIF NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '轉入端是總部或倉庫，只有有設備管理權限的總務可以確認收到');
  END IF;
  IF t.status <> 'PENDING_RECEIVE' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張轉移單目前不是「待收到」狀態（轉出端還沒確認交出，或已處理過），請重新載入');
  END IF;
  v_a := ga_ws_lock_asset(t.asset_type, t.asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產已被刪除，請通知總務取消轉移單');
  END IF;
  -- 發起後放置位置不能被改過（門市、使用單位、庫存位置都要跟發起當時一樣）
  IF t.asset_type = 'EQUIPMENT' THEN
    SELECT store_id, use_department_id, inventory_location_id INTO v_eq FROM ga_equipment WHERE id = t.asset_id;
    v_changed := v_eq.store_id IS DISTINCT FROM t.from_store_id
      OR (t.from_kind = 'STORE' AND (v_eq.use_department_id IS NOT NULL OR v_eq.inventory_location_id IS NOT NULL))
      OR (t.from_kind <> 'STORE' AND (v_eq.use_department_id IS DISTINCT FROM t.from_department_id OR v_eq.inventory_location_id IS DISTINCT FROM t.from_location_id));
  ELSE
    v_changed := (v_a->>'store_id')::uuid IS DISTINCT FROM t.from_store_id;
  END IF;
  IF v_changed THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', CASE WHEN t.from_kind = 'STORE' THEN '這項資產的所屬門市已被更正，請通知總務取消並重新發起' ELSE '這項資產的放置位置已被更正，請通知總務取消並重新發起' END);
  END IF;
  IF t.to_kind = 'STORE' AND NOT ga_is_store_active(t.to_store_id) THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '轉入門市已停用'); END IF;
  IF t.to_kind = 'DEPARTMENT' AND NOT EXISTS (SELECT 1 FROM organization_units WHERE id = t.to_department_id AND status = 'active') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '轉入的使用單位已停用，請通知總務取消並重新發起');
  END IF;
  IF t.to_kind = 'DEPARTMENT' AND t.to_custodian_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM store_employees WHERE id = t.to_custodian_id AND is_active) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '指定的保管人已不在職，請通知總務取消並重新發起');
  END IF;
  IF t.to_kind = 'WAREHOUSE' AND NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE id = t.to_location_id AND deleted_at IS NULL AND is_active) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '轉入的庫存位置已停用，請通知總務取消並重新發起');
  END IF;
  IF (v_a->>'qr_revoked_at') IS NOT NULL OR (t.asset_type = 'EQUIPMENT' AND v_a->>'status' = 'SCRAPPED') OR (t.asset_type = 'FACILITY' AND v_a->>'status' = 'RETIRED') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產已報廢／作廢，不能再轉移，請通知總務取消轉移單');
  END IF;
  v_counts := ga_ws_open_order_count(t.asset_type, t.asset_id);
  -- 依 ga_equipment_placement_check 設定欄位：門市＝只有 store_id；總部＝使用單位（＋保管員工）；倉庫＝庫存位置。其餘一律清空。
  IF t.asset_type = 'EQUIPMENT' THEN
    IF t.to_kind = 'STORE' THEN
      UPDATE ga_equipment SET store_id = t.to_store_id, use_department_id = NULL, inventory_location_id = NULL, custodian_employee_id = NULL WHERE id = t.asset_id;
    ELSIF t.to_kind = 'DEPARTMENT' THEN
      UPDATE ga_equipment SET store_id = NULL, use_department_id = t.to_department_id, inventory_location_id = NULL, custodian_employee_id = t.to_custodian_id WHERE id = t.asset_id;
    ELSE
      UPDATE ga_equipment SET store_id = NULL, use_department_id = NULL, inventory_location_id = t.to_location_id, custodian_employee_id = NULL WHERE id = t.asset_id;
    END IF;
  ELSE UPDATE ga_facilities SET store_id = t.to_store_id WHERE id = t.asset_id; END IF;
  UPDATE ga_asset_transfers SET status = 'COMPLETED', received_by = v_uid, received_by_name = ga_ws_actor_name(v_uid),
         received_at = now(), receive_note = v_note, updated_at = now() WHERE id = p_transfer_id;
  PERFORM ga_ws_transfer_add_photos(p_transfer_id, 'RECEIVE', p_photos);
  v_event_type := CASE WHEN t.from_kind = 'STORE' AND t.to_kind = 'STORE' THEN 'STORE_TRANSFER' ELSE 'PLACE_TRANSFER' END;
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, note, open_request_count, actor_id, actor_name, from_place, to_place)
  VALUES (t.asset_type, t.asset_id, t.asset_name, t.asset_code, v_event_type, t.from_store_id, t.to_store_id, t.id, t.reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid), t.from_place, t.to_place)
  RETURNING id INTO v_event;
  -- 第 4 批 G27（D20、D21）：門市對門市時，同一交易內把這項資產「維修類未結案需求單及其工單」一起轉到新門市（其他類型不搬、舊式工單只列清單）。
  -- 總部或倉庫沒有門市可以接手，不搬單。
  IF t.from_kind = 'STORE' AND t.to_kind = 'STORE' THEN
    v_moved := ga_ws_asset_move_open_requests(t.asset_type, t.asset_id, t.from_store_id, t.to_store_id, t.id, v_event, v_uid, 'TRANSFER');
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'COMPLETED', 'to_store_id', t.to_store_id, 'to_kind', t.to_kind, 'to_place', t.to_place,
    'moved_request_count', COALESCE((v_moved->>'moved_request_count')::integer, 0), 'unlinked_work_order_count', COALESCE((v_moved->>'unlinked_work_order_count')::integer, 0)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_correct_asset_store(p_type text, p_id uuid, p_to_store_id uuid, p_reason text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_a jsonb;
  v_from uuid;
  v_counts jsonb;
  v_updated timestamptz;
  v_event uuid;
  v_moved jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type NOT IN ('EQUIPMENT', 'FACILITY') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', CASE p_type WHEN 'EQUIPMENT' THEN '沒有設備管理權限' ELSE '沒有設施管理權限' END);
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入更正原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '更正原因不可超過 200 字'); END IF;
  v_a := ga_ws_lock_asset(p_type, p_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  IF p_expected_updated_at IS NOT NULL AND (v_a->>'updated_at')::timestamptz IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這筆資料已被其他人修改，請重新載入後再操作');
  END IF;
  v_from := (v_a->>'store_id')::uuid;
  IF p_type = 'EQUIPMENT' AND v_from IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '總部或倉庫的設備沒有所屬門市，要換地點請發起轉移單');
  END IF;
  IF p_to_store_id IS NULL OR NOT ga_is_store_active(p_to_store_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市');
  END IF;
  IF p_to_store_id = v_from THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '新門市與目前所屬門市相同'); END IF;
  IF EXISTS (SELECT 1 FROM ga_asset_transfers WHERE asset_type = p_type AND asset_id = p_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產有進行中的轉移單，請先完成或取消轉移單');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_id);

  IF p_type = 'EQUIPMENT' THEN
    UPDATE ga_equipment SET store_id = p_to_store_id WHERE id = p_id RETURNING updated_at INTO v_updated;
  ELSE
    UPDATE ga_facilities SET store_id = p_to_store_id WHERE id = p_id RETURNING updated_at INTO v_updated;
  END IF;
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, reason, open_request_count, actor_id, actor_name)
  VALUES (p_type, p_id, v_a->>'name', v_a->>'code', 'STORE_CORRECTION', v_from, p_to_store_id, v_reason, (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid))
  RETURNING id INTO v_event;
  -- 第 4 批 G27（D21）：更正所屬門市也帶走進行中的維修單。
  v_moved := ga_ws_asset_move_open_requests(p_type, p_id, v_from, p_to_store_id, NULL, v_event, v_uid, 'CORRECTION');
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'from_store_id', v_from, 'to_store_id', p_to_store_id, 'open_count', (v_counts->>'open_count')::integer, 'updated_at', v_updated,
    'moved_request_count', (v_moved->>'moved_request_count')::integer, 'unlinked_work_order_count', (v_moved->>'unlinked_work_order_count')::integer));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_asset_move_preview(p_type text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_store uuid;
  v_moving jsonb;
  v_staying jsonb;
  v_unlinked jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type NOT IN ('EQUIPMENT', 'FACILITY') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT (has_permission(v_uid, ga_ws_asset_manage_code(p_type)) OR has_permission(v_uid, ga_ws_asset_view_code(p_type))) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有查看權限');
  END IF;
  IF p_type = 'EQUIPMENT' THEN SELECT store_id INTO v_store FROM public.ga_equipment WHERE id = p_id AND deleted_at IS NULL;
  ELSE SELECT store_id INTO v_store FROM public.ga_facilities WHERE id = p_id AND deleted_at IS NULL; END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  -- 總部或倉庫的設備沒有門市：沒有需要跟著搬的門市單，回傳空清單。
  IF v_store IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('moving', '[]'::jsonb, 'moving_count', 0, 'staying', '[]'::jsonb, 'staying_count', 0, 'unlinked_work_orders', '[]'::jsonb, 'unlinked_count', 0));
  END IF;
  WITH o AS (
    SELECT sr.id, sr.request_no, sr.title, sr.main_status, sr.request_type, sr.maintenance_request_id
      FROM public.ga_service_requests sr
     WHERE sr.deleted_at IS NULL AND sr.main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED') AND sr.store_id = v_store
       AND ((p_type = 'EQUIPMENT' AND sr.equipment_id = p_id) OR (p_type = 'FACILITY' AND sr.facility_id = p_id))
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('request_id', id, 'request_no', request_no, 'title', title, 'main_status', main_status, 'has_work_order', maintenance_request_id IS NOT NULL) ORDER BY request_no) FILTER (WHERE request_type = 'REPAIR'), '[]'::jsonb),
         COALESCE(jsonb_agg(jsonb_build_object('request_id', id, 'request_no', request_no, 'title', title, 'main_status', main_status, 'request_type', request_type) ORDER BY request_no) FILTER (WHERE request_type <> 'REPAIR'), '[]'::jsonb)
    INTO v_moving, v_staying FROM o;
  v_unlinked := public.ga_ws_asset_unlinked_work_orders(p_type, p_id, v_store);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'moving', v_moving, 'moving_count', jsonb_array_length(v_moving),
    'staying', v_staying, 'staying_count', jsonb_array_length(v_staying),
    'unlinked_work_orders', v_unlinked, 'unlinked_count', jsonb_array_length(v_unlinked)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_scrap_candidates(p_q text DEFAULT NULL::text, p_store_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := NULLIF(btrim(COALESCE(p_q, '')), '');
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'store_code', x->>'name'), '[]'::jsonb) INTO v_rows FROM (
    SELECT jsonb_build_object('id', e.id, 'asset_code', e.asset_code, 'name', e.name, 'store_id', e.store_id,
             'store_code', s.store_code, 'store_name', COALESCE(NULLIF(s.short_name, ''), s.store_name), 'place', ga_equipment_place_label(e.id),
             'holder_kind', CASE WHEN e.store_id IS NOT NULL THEN 'STORE' WHEN e.use_department_id IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END,
             'brand', e.brand, 'model', e.model) AS x
      FROM ga_equipment e LEFT JOIN stores s ON s.id = e.store_id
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
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_scrap_save(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  v_id uuid;
  v_res jsonb;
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
    -- 建立草稿的實作集中在內部函式 ga_scrap_create_draft（總部與倉庫設備同樣可建；盤點後續也呼叫它）。
    v_res := ga_scrap_create_draft(ARRAY[v_eq], v_reason, v_uid, 'MANUAL', NULL, v_method, v_repl, v_req);
    IF jsonb_array_length(v_res->'created') = 0 THEN
      RETURN jsonb_build_object('ok', false, 'status', CASE WHEN v_res->'skipped'->0->>'code' = 'NOT_FOUND' THEN 404 ELSE 409 END,
        'code', v_res->'skipped'->0->>'code', 'error', v_res->'skipped'->0->>'reason');
    END IF;
    v_id := (v_res->'created'->0->>'id')::uuid;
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
      UPDATE ga_equipment_scrap_orders SET equipment_id = v_eq, equipment_name = e.name, equipment_code = e.asset_code, store_id = e.store_id, place_label = ga_equipment_place_label(v_eq) WHERE id = p_id;
    EXCEPTION WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ALREADY_OPEN', 'error', '這台設備已經有進行中的報廢單');
    END;
  END IF;
  UPDATE ga_equipment_scrap_orders SET reason = v_reason, disposal_method = v_method, replacement_equipment_id = v_repl, request_id = v_req WHERE id = p_id;
  PERFORM ga_scrap_event(p_id, 'UPDATED', 'DRAFT', 'DRAFT', v_uid, v_reason, jsonb_build_object('disposal_method', v_method, 'equipment_id', v_eq));
  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_scrap_action(p_id uuid, p_action text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_note text DEFAULT NULL::text, p_photos jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
           disposed_by_proxy = NOT (v_member OR o.store_id IS NULL), closed_at = now()
     WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'DISPOSAL_REPORTED', 'WAITING_DISPOSAL', 'CLOSED', v_uid, v_note, jsonb_build_object('proxy', NOT (v_member OR o.store_id IS NULL), 'photo_count', jsonb_array_length(p_photos), 'store_has_managers', v_has_mgr));
    PERFORM ga_scrap_event(p_id, 'CLOSED', 'WAITING_DISPOSAL', 'CLOSED', v_uid, NULL);
  END IF;

  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at, 'disposed_by_proxy', o.disposed_by_proxy));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_transfer_cancel(p_transfer_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  t ga_asset_transfers%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入取消原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取消原因不可超過 200 字'); END IF;
  SELECT * INTO t FROM ga_asset_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到轉移單'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有取消轉移單的權限');
  END IF;
  IF t.status NOT IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張轉移單已完成或已取消，請重新載入');
  END IF;
  UPDATE ga_asset_transfers SET status = 'CANCELLED', cancelled_by = v_uid, cancelled_by_name = ga_ws_actor_name(v_uid),
         cancelled_at = now(), cancel_reason = v_reason, updated_at = now() WHERE id = p_transfer_id;
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, actor_id, actor_name, from_place, to_place)
  VALUES (t.asset_type, t.asset_id, t.asset_name, t.asset_code, 'TRANSFER_CANCELLED', t.from_store_id, t.to_store_id, t.id, v_reason, v_uid, ga_ws_actor_name(v_uid), t.from_place, t.to_place);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'CANCELLED'));
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_transfer_create(text, uuid, uuid, text, text, text, uuid, uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_transfer_cancel(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_transfer_confirm_handover(uuid, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_transfer_confirm_receive(uuid, text, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_correct_asset_store(text, uuid, uuid, text, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_asset_move_preview(text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_scrap_candidates(text, uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_scrap_save(uuid, jsonb, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_scrap_action(uuid, text, timestamptz, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_create(text, uuid, uuid, text, text, text, uuid, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_cancel(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_confirm_handover(uuid, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_confirm_receive(uuid, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_correct_asset_store(text, uuid, uuid, text, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_asset_move_preview(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_candidates(text, uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_save(uuid, jsonb, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_scrap_action(uuid, text, timestamptz, text, jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
