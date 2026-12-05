-- M9 正式區補丁 102：總務設備盤點（DEV 已實跑：supabase/workspace-dev/20261204130000_ga_stocktake.sql；正式區尚未套用，等使用者同意）。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md 第 6、8 節。
-- 白話：
--   盤點計畫（範圍：門市／部門／倉庫，全盤／抽盤，基準日）→ 建立時產生清冊快照（設備逐件；數量品項照庫存餘額）→ 初盤（店長掃 QR 逐件核對；數量品項輸入實盤數；清冊外掃到的記為盤盈）
--   → 總務複盤／抽盤 → 差異報告 → 主管核准 → 依核准結果更新設備資料（現況位置、狀態）並寫事件；數量差異用既有庫存調整過帳（ADJUST_IN／ADJUST_OUT）。
-- 資料表：ga_stocktake_plans／units／items／events（全部開 RLS，只有 service_role 可直接存取）；函式 ga_ws_stocktake_*（驗權限＋同一交易寫事件）。
-- 權限碼沿用 99（general_affairs.stocktake.view／manage／count／approve），本檔不新增權限碼；99 已把它們授權給 admin 角色，其他角色（總務、店長、會計）要在權限勾選頁另外授權。
-- 前置：99_ga_item_master_foundation（ga_equipment_custody_v、ga_equipment 新欄位）。不動：ga_equipment.asset_code 規則、ga_asset_code_sequences、ga_next_equipment_asset_code、ga_ws_po_receive、ga_ws_po_dispatch。
-- 可重複執行。還原：102_ga_stocktake.rollback.sql。驗證（唯讀）：102_ga_stocktake.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：缺任何依賴就中止，不改任何東西（要先套用 99；庫存過帳與組織單位也要已存在）。
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organization_units','stores','store_managers','profiles','ga_equipment','ga_equipment_custody_v','ga_parts','ga_inventory_locations','ga_inventory_balances','ga_inventory_transactions','ga_property_events'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少資料表或檢視 %，請先套用 99_ga_item_master_foundation 與前面的補丁', t; END IF;
  END LOOP;
  IF to_regprocedure('public.has_permission(uuid,character varying)') IS NULL OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL
     OR to_regprocedure('public.ga_inv_map_error(text,text)') IS NULL OR to_regprocedure('public.ga_post_inventory_transaction(text,uuid,uuid,numeric,text,text,text,text,uuid,text,timestamptz,jsonb)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少必要函式（has_permission、ga_ws_actor_name、ga_inv_map_error、ga_post_inventory_transaction）';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE code = 'general_affairs.stocktake.manage') THEN RAISE EXCEPTION '前置檢查失敗：缺少權限碼 general_affairs.stocktake.*，請先套用 99';
  END IF;
END $$;


-- ===================================================================== 1. 資料表
CREATE TABLE IF NOT EXISTS public.ga_stocktake_plans (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_no                  text NOT NULL UNIQUE,
  name                     text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 80),
  base_date                date NOT NULL,
  stocktake_type           text NOT NULL CHECK (stocktake_type IN ('FULL', 'SAMPLE')),
  sample_percent           integer CHECK (sample_percent IS NULL OR sample_percent BETWEEN 1 AND 99),
  status                   text NOT NULL DEFAULT 'COUNTING' CHECK (status IN ('COUNTING', 'RECOUNTING', 'PENDING_APPROVAL', 'CLOSED', 'CANCELED')),
  note                     text CHECK (note IS NULL OR char_length(note) <= 500),
  snapshot_equipment_count integer NOT NULL DEFAULT 0,
  snapshot_quantity_count  integer NOT NULL DEFAULT 0,
  created_by               uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name          text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  recount_started_at       timestamptz,
  submitted_by_name        text,
  submitted_at             timestamptz,
  approved_by_name         text,
  approved_at              timestamptz,
  approved_note            text,
  last_reject_by_name      text,
  last_reject_at           timestamptz,
  last_reject_reason       text,
  closed_at                timestamptz,
  canceled_by_name         text,
  canceled_at              timestamptz,
  canceled_reason          text,
  CONSTRAINT ga_stocktake_plans_sample_rule CHECK ((stocktake_type = 'SAMPLE') = (sample_percent IS NOT NULL))
);
COMMENT ON TABLE public.ga_stocktake_plans IS '盤點計畫：建立時產生清冊快照；狀態 COUNTING 初盤中 → RECOUNTING 複盤中 → PENDING_APPROVAL 待核准 → CLOSED 已結案（或 CANCELED）';

CREATE TABLE IF NOT EXISTS public.ga_stocktake_units (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id            uuid NOT NULL REFERENCES public.ga_stocktake_plans(id) ON DELETE CASCADE,
  unit_kind          text NOT NULL CHECK (unit_kind IN ('STORE', 'DEPARTMENT', 'LOCATION')),
  store_id           uuid REFERENCES public.stores(id) ON DELETE SET NULL,
  department_id      uuid REFERENCES public.organization_units(id) ON DELETE SET NULL,
  location_id        uuid REFERENCES public.ga_inventory_locations(id) ON DELETE SET NULL,
  label              text NOT NULL,
  count_done_at      timestamptz,
  count_done_by      uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  count_done_by_name text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_stocktake_units_target CHECK (
    (unit_kind = 'STORE' AND store_id IS NOT NULL) OR (unit_kind = 'DEPARTMENT' AND department_id IS NOT NULL) OR (unit_kind = 'LOCATION' AND location_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_units_plan ON public.ga_stocktake_units (plan_id);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_units_store ON public.ga_stocktake_units (store_id) WHERE store_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.ga_stocktake_items (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id              uuid NOT NULL REFERENCES public.ga_stocktake_plans(id) ON DELETE CASCADE,
  unit_id              uuid NOT NULL REFERENCES public.ga_stocktake_units(id) ON DELETE CASCADE,
  item_kind            text NOT NULL CHECK (item_kind IN ('EQUIPMENT', 'QUANTITY', 'SURPLUS')),
  equipment_id         uuid REFERENCES public.ga_equipment(id) ON DELETE SET NULL,
  item_name            text NOT NULL,
  asset_code           text,
  property_no          text,
  brand_model          text,
  serial_number        text,
  snap_status          text,
  snap_location        text,
  snap_custodian       text,
  part_id              uuid REFERENCES public.ga_parts(id) ON DELETE SET NULL,
  inventory_location_id uuid REFERENCES public.ga_inventory_locations(id) ON DELETE SET NULL,
  part_code            text,
  base_unit            text,
  system_qty           numeric(18, 4),
  -- 初盤
  count_result         text CHECK (count_result IS NULL OR count_result IN ('PRESENT', 'ABSENT')),
  counted_qty          numeric(18, 4) CHECK (counted_qty IS NULL OR counted_qty >= 0),
  condition            text NOT NULL DEFAULT 'GOOD' CHECK (condition IN ('GOOD', 'DAMAGED', 'IDLE')),
  custodian_mismatch   boolean NOT NULL DEFAULT false,
  location_mismatch    boolean NOT NULL DEFAULT false,
  label_missing        boolean NOT NULL DEFAULT false,
  actual_location_text text CHECK (actual_location_text IS NULL OR char_length(actual_location_text) <= 200),
  actual_custodian_text text CHECK (actual_custodian_text IS NULL OR char_length(actual_custodian_text) <= 100),
  count_note           text CHECK (count_note IS NULL OR char_length(count_note) <= 300),
  counted_at           timestamptz,
  counted_by           uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  counted_by_name      text,
  -- 複盤／抽盤
  recount_result       text CHECK (recount_result IS NULL OR recount_result IN ('PRESENT', 'ABSENT')),
  recount_qty          numeric(18, 4) CHECK (recount_qty IS NULL OR recount_qty >= 0),
  recount_note         text CHECK (recount_note IS NULL OR char_length(recount_note) <= 300),
  recounted_at         timestamptz,
  recounted_by_name    text,
  -- 處理方式（核准時依此套用；空白 = 依差異類型的預設）
  disposition          text CHECK (disposition IS NULL OR disposition IN ('NONE', 'UPDATE_RECORD', 'INVESTIGATE', 'SCRAP', 'ADD_CARD', 'ADJUST_QTY')),
  review_note          text CHECK (review_note IS NULL OR char_length(review_note) <= 300),
  applied_at           timestamptz,
  apply_result         jsonb,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_items_plan ON public.ga_stocktake_items (plan_id);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_items_unit ON public.ga_stocktake_items (unit_id);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_items_equipment ON public.ga_stocktake_items (equipment_id) WHERE equipment_id IS NOT NULL;
-- 同一份計畫同一件設備只出現一次（清冊內與盤盈都算）。
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_stocktake_items_plan_equipment ON public.ga_stocktake_items (plan_id, equipment_id) WHERE equipment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_stocktake_items_plan_part_location ON public.ga_stocktake_items (plan_id, part_id, inventory_location_id) WHERE item_kind = 'QUANTITY';

CREATE TABLE IF NOT EXISTS public.ga_stocktake_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id      uuid NOT NULL REFERENCES public.ga_stocktake_plans(id) ON DELETE CASCADE,
  item_id      uuid REFERENCES public.ga_stocktake_items(id) ON DELETE SET NULL,
  equipment_id uuid REFERENCES public.ga_equipment(id) ON DELETE SET NULL,
  event_type   text NOT NULL CHECK (event_type IN ('CREATED', 'UNIT_DONE', 'UNIT_REOPENED', 'RECOUNT_STARTED', 'REOPENED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELED', 'ITEM_APPLIED', 'SURPLUS_ADDED')),
  from_status  text,
  to_status    text,
  actor_id     uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name   text,
  note         text,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_events_plan ON public.ga_stocktake_events (plan_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_events_equipment ON public.ga_stocktake_events (equipment_id, created_at) WHERE equipment_id IS NOT NULL;

ALTER TABLE public.ga_stocktake_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_stocktake_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_stocktake_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_stocktake_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_stocktake_plans, public.ga_stocktake_units, public.ga_stocktake_items, public.ga_stocktake_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_stocktake_plans, public.ga_stocktake_units, public.ga_stocktake_items, public.ga_stocktake_events TO service_role;

-- ===================================================================== 2. 差異判斷（與 lib/workspace/general-affairs/stocktake-rules.ts 的 classifyItem／defaultDisposition 等價）
-- 差異標籤：SURPLUS 盤盈、MISSING 盤虧、MISMATCH 資料不符、IDLE 閒置、DAMAGED 毀損、UNCOUNTED 未盤。
CREATE OR REPLACE FUNCTION public.ga_stocktake_item_tags(i public.ga_stocktake_items) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_tags text[] := ARRAY[]::text[];
  v_result text := COALESCE(i.recount_result, i.count_result);
  v_qty numeric := COALESCE(i.recount_qty, i.counted_qty);
BEGIN
  IF i.item_kind = 'QUANTITY' THEN
    IF v_qty IS NULL THEN RETURN ARRAY['UNCOUNTED']; END IF;
    IF v_qty > COALESCE(i.system_qty, 0) THEN v_tags := array_append(v_tags, 'SURPLUS'); ELSIF v_qty < COALESCE(i.system_qty, 0) THEN v_tags := array_append(v_tags, 'MISSING'); END IF;
    RETURN v_tags;
  END IF;
  IF i.item_kind = 'SURPLUS' THEN
    v_tags := ARRAY['SURPLUS'];
  ELSE
    IF v_result IS NULL THEN RETURN ARRAY['UNCOUNTED']; END IF;
    IF v_result = 'ABSENT' THEN RETURN ARRAY['MISSING']; END IF;
  END IF;
  IF i.location_mismatch OR i.custodian_mismatch OR i.label_missing THEN v_tags := array_append(v_tags, 'MISMATCH'); END IF;
  IF i.condition = 'IDLE' THEN v_tags := array_append(v_tags, 'IDLE'); END IF;
  IF i.condition = 'DAMAGED' THEN v_tags := array_append(v_tags, 'DAMAGED'); END IF;
  RETURN v_tags;
END $fn$;

CREATE OR REPLACE FUNCTION public.ga_stocktake_default_disposition(p_kind text, p_has_equipment boolean, p_tags text[]) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT CASE
    WHEN p_tags && ARRAY['UNCOUNTED'] THEN 'NONE'
    WHEN p_kind = 'QUANTITY' THEN CASE WHEN cardinality(p_tags) > 0 THEN 'ADJUST_QTY' ELSE 'NONE' END
    WHEN p_kind = 'SURPLUS' THEN CASE WHEN p_has_equipment THEN 'NONE' ELSE 'ADD_CARD' END
    WHEN p_tags && ARRAY['MISSING'] THEN 'INVESTIGATE'
    WHEN p_tags && ARRAY['MISMATCH', 'IDLE', 'DAMAGED'] THEN 'UPDATE_RECORD'
    ELSE 'NONE'
  END
$fn$;

CREATE OR REPLACE FUNCTION public.ga_stocktake_err(p_message text, p_sqlstate text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_code text := substring(COALESCE(p_message, '') FROM '^([A-Z][A-Z0-9_]+):');
  v_detail text := btrim(regexp_replace(COALESCE(p_message, ''), '^[A-Z][A-Z0-9_]+:\s*', ''));
BEGIN
  IF v_code IN ('AUTH_REQUIRED', 'PERMISSION_DENIED', 'NOT_FOUND', 'BAD_REQUEST', 'STATE_CONFLICT', 'UNCOUNTED_ITEMS', 'EMPTY_SNAPSHOT', 'DUPLICATE_ITEM', 'NO_STOCK_PERMISSION') THEN
    RETURN jsonb_build_object('ok', false, 'status', CASE v_code WHEN 'AUTH_REQUIRED' THEN 401 WHEN 'PERMISSION_DENIED' THEN 403 WHEN 'NO_STOCK_PERMISSION' THEN 403
      WHEN 'NOT_FOUND' THEN 404 WHEN 'BAD_REQUEST' THEN 400 WHEN 'EMPTY_SNAPSHOT' THEN 422 ELSE 409 END, 'code', v_code, 'error', v_detail);
  END IF;
  IF v_code IS NULL AND p_sqlstate = '23505' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'DUPLICATE_ITEM', 'error', '這筆資料已經存在，請重新整理後再試');
  END IF;
  RETURN public.ga_inv_map_error(p_message, p_sqlstate);
END $fn$;

-- 能不能初盤這個單位：總務（stocktake.manage）全部；有 count 權限者只限自己是名單成員的門市單位。
CREATE OR REPLACE FUNCTION public.ga_stocktake_can_count(p_uid uuid, p_unit_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE u public.ga_stocktake_units%ROWTYPE;
BEGIN
  IF p_uid IS NULL THEN RETURN false; END IF;
  IF has_permission(p_uid, 'general_affairs.stocktake.manage') THEN RETURN true; END IF;
  IF NOT has_permission(p_uid, 'general_affairs.stocktake.count') THEN RETURN false; END IF;
  SELECT * INTO u FROM public.ga_stocktake_units WHERE id = p_unit_id;
  IF NOT FOUND OR u.store_id IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM public.store_managers sm WHERE sm.user_id = p_uid AND sm.store_id = u.store_id);
END $fn$;

-- ===================================================================== 3. 建立計畫與清冊快照
-- payload：name、base_date、stocktake_type（FULL／SAMPLE）、sample_percent、note、scopes:[{kind:STORE|DEPARTMENT|LOCATION,id}]
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_create(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_payload->>'name', ''));
  v_type text := COALESCE(NULLIF(p_payload->>'stocktake_type', ''), 'FULL');
  v_pct integer;
  v_base date;
  v_note text := NULLIF(btrim(COALESCE(p_payload->>'note', '')), '');
  v_actor text;
  v_plan uuid := gen_random_uuid();
  v_no text;
  v_n integer;
  s jsonb;
  v_kind text;
  v_id uuid;
  v_label text;
  v_unit uuid;
  v_eq integer := 0;
  v_qt integer := 0;
  v_c integer;
  v_seen text[] := ARRAY[]::text[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  IF NOT has_permission(v_uid, 'general_affairs.stocktake.manage') THEN RAISE EXCEPTION 'PERMISSION_DENIED: 沒有建立盤點計畫的權限'; END IF;
  IF v_name = '' OR char_length(v_name) > 80 THEN RAISE EXCEPTION 'BAD_REQUEST: 請填寫盤點名稱（80 字內）'; END IF;
  IF v_type NOT IN ('FULL', 'SAMPLE') THEN RAISE EXCEPTION 'BAD_REQUEST: 盤點類型只能是全盤或抽盤'; END IF;
  IF v_type = 'SAMPLE' THEN
    BEGIN v_pct := (p_payload->>'sample_percent')::integer; EXCEPTION WHEN OTHERS THEN v_pct := NULL; END;
    IF v_pct IS NULL OR v_pct < 1 OR v_pct > 99 THEN RAISE EXCEPTION 'BAD_REQUEST: 抽盤比例請填 1 到 99'; END IF;
  END IF;
  BEGIN v_base := COALESCE(NULLIF(p_payload->>'base_date', '')::date, current_date); EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'BAD_REQUEST: 基準日格式錯誤'; END;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RAISE EXCEPTION 'BAD_REQUEST: 備註請在 500 字內'; END IF;
  IF jsonb_typeof(p_payload->'scopes') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'scopes') NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'BAD_REQUEST: 請至少選一個盤點範圍（門市、部門或倉庫）';
  END IF;
  v_actor := ga_ws_actor_name(v_uid);

  PERFORM pg_advisory_xact_lock(hashtextextended('ga_stocktake_plan_no', 0));
  SELECT count(*) + 1 INTO v_n FROM public.ga_stocktake_plans WHERE plan_no LIKE 'ST' || to_char(now(), 'YYYYMMDD') || '-%';
  v_no := 'ST' || to_char(now(), 'YYYYMMDD') || '-' || lpad(v_n::text, 3, '0');

  INSERT INTO public.ga_stocktake_plans (id, plan_no, name, base_date, stocktake_type, sample_percent, note, created_by, created_by_name)
  VALUES (v_plan, v_no, v_name, v_base, v_type, v_pct, v_note, v_uid, v_actor);

  FOR s IN SELECT * FROM jsonb_array_elements(p_payload->'scopes') LOOP
    v_kind := s->>'kind';
    BEGIN v_id := (s->>'id')::uuid; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'BAD_REQUEST: 盤點範圍格式錯誤'; END;
    IF v_kind NOT IN ('STORE', 'DEPARTMENT', 'LOCATION') THEN RAISE EXCEPTION 'BAD_REQUEST: 盤點範圍只能是門市、部門或倉庫'; END IF;
    IF (v_kind || ':' || v_id::text) = ANY (v_seen) THEN CONTINUE; END IF;
    v_seen := v_seen || (v_kind || ':' || v_id::text);
    IF v_kind = 'STORE' THEN
      SELECT store_code || ' ' || COALESCE(short_name, store_name) INTO v_label FROM public.stores WHERE id = v_id;
    ELSIF v_kind = 'DEPARTMENT' THEN
      SELECT name INTO v_label FROM public.organization_units WHERE id = v_id;
    ELSE
      SELECT COALESCE(code || ' ', '') || name INTO v_label FROM public.ga_inventory_locations WHERE id = v_id AND deleted_at IS NULL;
    END IF;
    IF v_label IS NULL THEN RAISE EXCEPTION 'NOT_FOUND: 找不到盤點範圍（門市、部門或倉庫可能已被刪除）'; END IF;

    INSERT INTO public.ga_stocktake_units (plan_id, unit_kind, store_id, department_id, location_id, label)
    VALUES (v_plan, v_kind, CASE WHEN v_kind = 'STORE' THEN v_id END, CASE WHEN v_kind = 'DEPARTMENT' THEN v_id END, CASE WHEN v_kind = 'LOCATION' THEN v_id END, v_label)
    RETURNING id INTO v_unit;

    -- 設備快照（逐件）：未刪除、未報廢、未退役；同一件設備在同一份計畫只算一次。
    WITH cand AS (
      SELECT e.id, row_number() OVER (ORDER BY random()) AS rn, count(*) OVER () AS total
      FROM public.ga_equipment e
      WHERE e.deleted_at IS NULL AND e.status NOT IN ('SCRAPPED', 'RETIRED')
        AND ((v_kind = 'STORE' AND e.store_id = v_id) OR (v_kind = 'DEPARTMENT' AND e.use_department_id = v_id) OR (v_kind = 'LOCATION' AND e.inventory_location_id = v_id))
        AND NOT EXISTS (SELECT 1 FROM public.ga_stocktake_items x WHERE x.plan_id = v_plan AND x.equipment_id = e.id)
    )
    INSERT INTO public.ga_stocktake_items (plan_id, unit_id, item_kind, equipment_id, item_name, asset_code, property_no, brand_model, serial_number, snap_status, snap_location, snap_custodian)
    SELECT v_plan, v_unit, 'EQUIPMENT', e.id, e.name, e.asset_code, e.property_no, NULLIF(concat_ws(' ', e.brand, e.model), ''), e.serial_number, e.status,
           NULLIF(concat_ws(' / ', COALESCE(st.short_name, st.store_name), cv.use_department_name, cv.location_name, e.area, e.location_detail), ''), cv.custodian_name
    FROM cand c
    JOIN public.ga_equipment e ON e.id = c.id
    LEFT JOIN public.stores st ON st.id = e.store_id
    LEFT JOIN public.ga_equipment_custody_v cv ON cv.equipment_id = e.id
    WHERE v_type = 'FULL' OR c.rn <= ceil(c.total * v_pct / 100.0);
    GET DIAGNOSTICS v_c = ROW_COUNT;
    v_eq := v_eq + v_c;

    -- 數量品項快照：門市單位 = 該門市的庫存位置；倉庫單位 = 該位置；部門單位沒有數量品項。
    IF v_kind IN ('STORE', 'LOCATION') THEN
      WITH cand AS (
        SELECT b.id, row_number() OVER (ORDER BY random()) AS rn, count(*) OVER () AS total
        FROM public.ga_inventory_balances b
        JOIN public.ga_inventory_locations l ON l.id = b.location_id AND l.deleted_at IS NULL
        JOIN public.ga_parts p ON p.id = b.part_id AND p.deleted_at IS NULL
        WHERE ((v_kind = 'STORE' AND l.store_id = v_id) OR (v_kind = 'LOCATION' AND l.id = v_id))
          AND NOT EXISTS (SELECT 1 FROM public.ga_stocktake_items x WHERE x.plan_id = v_plan AND x.item_kind = 'QUANTITY' AND x.part_id = b.part_id AND x.inventory_location_id = b.location_id)
      )
      INSERT INTO public.ga_stocktake_items (plan_id, unit_id, item_kind, item_name, snap_location, part_id, inventory_location_id, part_code, base_unit, system_qty)
      SELECT v_plan, v_unit, 'QUANTITY', p.name, COALESCE(l.code || ' ', '') || l.name, b.part_id, b.location_id, p.part_code, p.base_unit, b.quantity_base
      FROM cand c
      JOIN public.ga_inventory_balances b ON b.id = c.id
      JOIN public.ga_inventory_locations l ON l.id = b.location_id
      JOIN public.ga_parts p ON p.id = b.part_id
      WHERE v_type = 'FULL' OR c.rn <= ceil(c.total * v_pct / 100.0);
      GET DIAGNOSTICS v_c = ROW_COUNT;
      v_qt := v_qt + v_c;
    END IF;
  END LOOP;

  IF v_eq + v_qt = 0 THEN RAISE EXCEPTION 'EMPTY_SNAPSHOT: 這個範圍內沒有可盤點的設備或庫存品項，請換一個範圍'; END IF;
  UPDATE public.ga_stocktake_plans SET snapshot_equipment_count = v_eq, snapshot_quantity_count = v_qt WHERE id = v_plan;
  INSERT INTO public.ga_stocktake_events (plan_id, event_type, to_status, actor_id, actor_name, payload)
  VALUES (v_plan, 'CREATED', 'COUNTING', v_uid, v_actor, jsonb_build_object('equipment', v_eq, 'quantity', v_qt, 'type', v_type, 'sample_percent', v_pct));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_plan, 'plan_no', v_no, 'equipment_count', v_eq, 'quantity_count', v_qt));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- ===================================================================== 4. 初盤：逐件標記
-- payload：result（PRESENT／ABSENT，設備用）、counted_qty（數量品項用）、condition、custodian_mismatch、location_mismatch、label_missing、actual_location_text、actual_custodian_text、note
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_mark(p_item_id uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  i public.ga_stocktake_items%ROWTYPE;
  pl public.ga_stocktake_plans%ROWTYPE;
  u public.ga_stocktake_units%ROWTYPE;
  v_result text := NULLIF(p_payload->>'result', '');
  v_qty numeric;
  v_cond text := COALESCE(NULLIF(p_payload->>'condition', ''), 'GOOD');
  v_cm boolean := COALESCE((p_payload->>'custodian_mismatch')::boolean, false);
  v_lm boolean := COALESCE((p_payload->>'location_mismatch')::boolean, false);
  v_lb boolean := COALESCE((p_payload->>'label_missing')::boolean, false);
  v_aloc text := NULLIF(btrim(COALESCE(p_payload->>'actual_location_text', '')), '');
  v_acus text := NULLIF(btrim(COALESCE(p_payload->>'actual_custodian_text', '')), '');
  v_note text := NULLIF(btrim(COALESCE(p_payload->>'note', '')), '');
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  SELECT * INTO i FROM public.ga_stocktake_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到這筆盤點項目'; END IF;
  SELECT * INTO pl FROM public.ga_stocktake_plans WHERE id = i.plan_id;
  SELECT * INTO u FROM public.ga_stocktake_units WHERE id = i.unit_id;
  IF NOT public.ga_stocktake_can_count(v_uid, i.unit_id) THEN RAISE EXCEPTION 'PERMISSION_DENIED: 您沒有初盤這個單位的權限（店長只能盤自己門市）'; END IF;
  IF pl.status <> 'COUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 這份盤點已經不在初盤階段，不能再修改初盤結果'; END IF;
  IF u.count_done_at IS NOT NULL AND NOT has_permission(v_uid, 'general_affairs.stocktake.manage') THEN
    RAISE EXCEPTION 'STATE_CONFLICT: 這個單位已回報初盤完成，如需修改請洽總務重新開放';
  END IF;
  IF v_cond NOT IN ('GOOD', 'DAMAGED', 'IDLE') THEN RAISE EXCEPTION 'BAD_REQUEST: 設備狀況只能是正常、毀損或閒置'; END IF;
  IF char_length(COALESCE(v_note, '')) > 300 OR char_length(COALESCE(v_aloc, '')) > 200 OR char_length(COALESCE(v_acus, '')) > 100 THEN RAISE EXCEPTION 'BAD_REQUEST: 備註或實際地點、保管人文字太長'; END IF;
  IF i.item_kind = 'QUANTITY' THEN
    BEGIN v_qty := (p_payload->>'counted_qty')::numeric; EXCEPTION WHEN OTHERS THEN v_qty := NULL; END;
    IF v_qty IS NULL OR v_qty < 0 OR v_qty <> round(v_qty, 4) THEN RAISE EXCEPTION 'BAD_REQUEST: 請輸入 0 以上的實盤數（最多 4 位小數）'; END IF;
    UPDATE public.ga_stocktake_items SET counted_qty = v_qty, count_result = 'PRESENT', count_note = v_note, counted_at = now(), counted_by = v_uid, counted_by_name = ga_ws_actor_name(v_uid), updated_at = now() WHERE id = i.id;
  ELSE
    IF v_result NOT IN ('PRESENT', 'ABSENT') OR v_result IS NULL THEN RAISE EXCEPTION 'BAD_REQUEST: 請選擇「在」或「不在」'; END IF;
    IF v_result = 'ABSENT' THEN v_cond := 'GOOD'; v_cm := false; v_lm := false; v_lb := false; v_aloc := NULL; v_acus := NULL; END IF;
    IF NOT v_lm THEN v_aloc := NULL; END IF;
    IF NOT v_cm THEN v_acus := NULL; END IF;
    UPDATE public.ga_stocktake_items SET count_result = v_result, condition = v_cond, custodian_mismatch = v_cm, location_mismatch = v_lm, label_missing = v_lb,
      actual_location_text = v_aloc, actual_custodian_text = v_acus, count_note = v_note, counted_at = now(), counted_by = v_uid, counted_by_name = ga_ws_actor_name(v_uid), updated_at = now()
    WHERE id = i.id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT to_jsonb(x) FROM public.ga_stocktake_items x WHERE x.id = i.id));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- 清冊外掃到的設備記為盤盈（payload：equipment_id 或 name、note）。同一件設備在同一份計畫只能記一次。
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_add_surplus(p_plan_id uuid, p_unit_id uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  pl public.ga_stocktake_plans%ROWTYPE;
  u public.ga_stocktake_units%ROWTYPE;
  e public.ga_equipment%ROWTYPE;
  v_eq uuid;
  v_name text := NULLIF(btrim(COALESCE(p_payload->>'name', '')), '');
  v_note text := NULLIF(btrim(COALESCE(p_payload->>'note', '')), '');
  v_new uuid := gen_random_uuid();
  v_exist uuid;
  v_store_name text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  SELECT * INTO pl FROM public.ga_stocktake_plans WHERE id = p_plan_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到盤點計畫'; END IF;
  SELECT * INTO u FROM public.ga_stocktake_units WHERE id = p_unit_id AND plan_id = p_plan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到盤點單位'; END IF;
  IF NOT public.ga_stocktake_can_count(v_uid, p_unit_id) THEN RAISE EXCEPTION 'PERMISSION_DENIED: 您沒有初盤這個單位的權限'; END IF;
  IF pl.status <> 'COUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 這份盤點已經不在初盤階段'; END IF;
  IF u.count_done_at IS NOT NULL AND NOT has_permission(v_uid, 'general_affairs.stocktake.manage') THEN
    RAISE EXCEPTION 'STATE_CONFLICT: 這個單位已回報初盤完成，如需修改請洽總務重新開放';
  END IF;
  IF char_length(COALESCE(v_note, '')) > 300 THEN RAISE EXCEPTION 'BAD_REQUEST: 備註請在 300 字內'; END IF;
  BEGIN v_eq := NULLIF(p_payload->>'equipment_id', '')::uuid; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'BAD_REQUEST: 設備格式錯誤'; END;
  IF v_eq IS NOT NULL THEN
    SELECT id INTO v_exist FROM public.ga_stocktake_items WHERE plan_id = p_plan_id AND equipment_id = v_eq;
    IF v_exist IS NOT NULL THEN RAISE EXCEPTION 'DUPLICATE_ITEM: 這件設備已經在這份盤點清冊內，請直接標記，不用記為盤盈'; END IF;
    SELECT * INTO e FROM public.ga_equipment WHERE id = v_eq AND deleted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到這件設備'; END IF;
    IF e.status IN ('SCRAPPED', 'RETIRED') OR e.qr_token_revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'BAD_REQUEST: 這件設備已報廢或退役（標籤已作廢），不能記為盤盈；請洽總務確認';
    END IF;
    SELECT COALESCE(short_name, store_name) INTO v_store_name FROM public.stores WHERE id = e.store_id;
    INSERT INTO public.ga_stocktake_items (id, plan_id, unit_id, item_kind, equipment_id, item_name, asset_code, property_no, brand_model, serial_number, snap_status, snap_location,
      count_result, count_note, counted_at, counted_by, counted_by_name)
    VALUES (v_new, p_plan_id, p_unit_id, 'SURPLUS', e.id, e.name, e.asset_code, e.property_no, NULLIF(concat_ws(' ', e.brand, e.model), ''), e.serial_number, e.status,
            NULLIF(concat_ws(' / ', v_store_name, e.area, e.location_detail), ''), 'PRESENT', v_note, now(), v_uid, ga_ws_actor_name(v_uid));
  ELSE
    IF v_name IS NULL OR char_length(v_name) > 100 THEN RAISE EXCEPTION 'BAD_REQUEST: 清冊外的物品請填名稱（100 字內）'; END IF;
    INSERT INTO public.ga_stocktake_items (id, plan_id, unit_id, item_kind, item_name, count_result, count_note, counted_at, counted_by, counted_by_name)
    VALUES (v_new, p_plan_id, p_unit_id, 'SURPLUS', v_name, 'PRESENT', v_note, now(), v_uid, ga_ws_actor_name(v_uid));
  END IF;
  INSERT INTO public.ga_stocktake_events (plan_id, item_id, equipment_id, event_type, actor_id, actor_name, note, payload)
  VALUES (p_plan_id, v_new, v_eq, 'SURPLUS_ADDED', v_uid, ga_ws_actor_name(v_uid), v_note, jsonb_build_object('unit_id', p_unit_id));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', (SELECT to_jsonb(x) FROM public.ga_stocktake_items x WHERE x.id = v_new));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- 單位回報初盤完成／重新開放（p_done=false 只有總務可以）。回報完成前每一項都要盤過；總務可用 p_force 略過。
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_unit_done(p_unit_id uuid, p_done boolean, p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  u public.ga_stocktake_units%ROWTYPE;
  pl public.ga_stocktake_plans%ROWTYPE;
  v_left integer;
  v_manage boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  SELECT * INTO u FROM public.ga_stocktake_units WHERE id = p_unit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到盤點單位'; END IF;
  SELECT * INTO pl FROM public.ga_stocktake_plans WHERE id = u.plan_id;
  v_manage := has_permission(v_uid, 'general_affairs.stocktake.manage');
  IF NOT public.ga_stocktake_can_count(v_uid, p_unit_id) THEN RAISE EXCEPTION 'PERMISSION_DENIED: 您沒有這個單位的初盤權限'; END IF;
  IF pl.status <> 'COUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 這份盤點已經不在初盤階段'; END IF;
  IF p_done THEN
    SELECT count(*) INTO v_left FROM public.ga_stocktake_items i WHERE i.unit_id = p_unit_id AND i.item_kind <> 'SURPLUS'
      AND ((i.item_kind = 'QUANTITY' AND i.counted_qty IS NULL) OR (i.item_kind = 'EQUIPMENT' AND i.count_result IS NULL));
    IF v_left > 0 AND NOT (v_manage AND p_force) THEN
      RAISE EXCEPTION 'UNCOUNTED_ITEMS: 還有 % 項沒有盤，請全部盤完再回報完成', v_left;
    END IF;
    UPDATE public.ga_stocktake_units SET count_done_at = now(), count_done_by = v_uid, count_done_by_name = ga_ws_actor_name(v_uid) WHERE id = p_unit_id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, actor_id, actor_name, payload) VALUES (u.plan_id, 'UNIT_DONE', v_uid, ga_ws_actor_name(v_uid), jsonb_build_object('unit_id', u.id, 'label', u.label, 'uncounted', v_left));
  ELSE
    IF NOT v_manage THEN RAISE EXCEPTION 'PERMISSION_DENIED: 只有總務可以重新開放初盤'; END IF;
    UPDATE public.ga_stocktake_units SET count_done_at = NULL, count_done_by = NULL, count_done_by_name = NULL WHERE id = p_unit_id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, actor_id, actor_name, payload) VALUES (u.plan_id, 'UNIT_REOPENED', v_uid, ga_ws_actor_name(v_uid), jsonb_build_object('unit_id', u.id, 'label', u.label));
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT to_jsonb(x) FROM public.ga_stocktake_units x WHERE x.id = p_unit_id));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- ===================================================================== 5. 總務複盤／抽盤與處理方式
-- payload（有帶的欄位才更新）：recount_result、recount_qty、condition、custodian_mismatch、location_mismatch、label_missing、actual_location_text、actual_custodian_text、recount_note、disposition（空字串 = 清除，用預設）、review_note
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_review(p_item_id uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  i public.ga_stocktake_items%ROWTYPE;
  pl public.ga_stocktake_plans%ROWTYPE;
  v_res text;
  v_qty numeric;
  v_disp text;
  v_recounted boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  IF NOT has_permission(v_uid, 'general_affairs.stocktake.manage') THEN RAISE EXCEPTION 'PERMISSION_DENIED: 沒有複盤的權限'; END IF;
  SELECT * INTO i FROM public.ga_stocktake_items WHERE id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到這筆盤點項目'; END IF;
  SELECT * INTO pl FROM public.ga_stocktake_plans WHERE id = i.plan_id;
  IF pl.status <> 'RECOUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有「複盤中」的盤點可以複盤與設定處理方式'; END IF;
  IF p_payload ? 'recount_result' THEN
    v_res := NULLIF(p_payload->>'recount_result', '');
    IF v_res IS NOT NULL AND v_res NOT IN ('PRESENT', 'ABSENT') THEN RAISE EXCEPTION 'BAD_REQUEST: 複盤結果只能是在或不在'; END IF;
    IF i.item_kind = 'QUANTITY' THEN RAISE EXCEPTION 'BAD_REQUEST: 數量品項請輸入複盤數量'; END IF;
    i.recount_result := v_res; v_recounted := true;
  END IF;
  IF p_payload ? 'recount_qty' THEN
    IF i.item_kind <> 'QUANTITY' THEN RAISE EXCEPTION 'BAD_REQUEST: 只有數量品項可以填複盤數量'; END IF;
    BEGIN v_qty := NULLIF(p_payload->>'recount_qty', '')::numeric; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'BAD_REQUEST: 複盤數量格式錯誤'; END;
    IF v_qty IS NOT NULL AND (v_qty < 0 OR v_qty <> round(v_qty, 4)) THEN RAISE EXCEPTION 'BAD_REQUEST: 請輸入 0 以上的數量（最多 4 位小數）'; END IF;
    i.recount_qty := v_qty; v_recounted := true;
  END IF;
  IF p_payload ? 'condition' THEN
    IF COALESCE(p_payload->>'condition', '') NOT IN ('GOOD', 'DAMAGED', 'IDLE') THEN RAISE EXCEPTION 'BAD_REQUEST: 設備狀況只能是正常、毀損或閒置'; END IF;
    i.condition := p_payload->>'condition';
  END IF;
  IF p_payload ? 'custodian_mismatch' THEN i.custodian_mismatch := COALESCE((p_payload->>'custodian_mismatch')::boolean, false); END IF;
  IF p_payload ? 'location_mismatch' THEN i.location_mismatch := COALESCE((p_payload->>'location_mismatch')::boolean, false); END IF;
  IF p_payload ? 'label_missing' THEN i.label_missing := COALESCE((p_payload->>'label_missing')::boolean, false); END IF;
  IF p_payload ? 'actual_location_text' THEN i.actual_location_text := NULLIF(btrim(COALESCE(p_payload->>'actual_location_text', '')), ''); END IF;
  IF p_payload ? 'actual_custodian_text' THEN i.actual_custodian_text := NULLIF(btrim(COALESCE(p_payload->>'actual_custodian_text', '')), ''); END IF;
  IF p_payload ? 'recount_note' THEN i.recount_note := NULLIF(btrim(COALESCE(p_payload->>'recount_note', '')), ''); END IF;
  IF p_payload ? 'review_note' THEN i.review_note := NULLIF(btrim(COALESCE(p_payload->>'review_note', '')), ''); END IF;
  IF p_payload ? 'disposition' THEN
    v_disp := NULLIF(p_payload->>'disposition', '');
    IF v_disp IS NOT NULL AND v_disp NOT IN ('NONE', 'UPDATE_RECORD', 'INVESTIGATE', 'SCRAP', 'ADD_CARD', 'ADJUST_QTY') THEN RAISE EXCEPTION 'BAD_REQUEST: 處理方式不正確'; END IF;
    IF v_disp = 'ADJUST_QTY' AND i.item_kind <> 'QUANTITY' THEN RAISE EXCEPTION 'BAD_REQUEST: 只有數量品項可以調整庫存'; END IF;
    IF v_disp IN ('UPDATE_RECORD', 'INVESTIGATE', 'SCRAP') AND i.item_kind = 'QUANTITY' THEN RAISE EXCEPTION 'BAD_REQUEST: 數量品項的處理方式只能是調整庫存或不處理'; END IF;
    IF v_disp = 'ADD_CARD' AND i.item_kind <> 'SURPLUS' THEN RAISE EXCEPTION 'BAD_REQUEST: 只有盤盈的項目可以補建卡'; END IF;
    i.disposition := v_disp;
  END IF;
  IF NOT i.location_mismatch THEN i.actual_location_text := NULL; END IF;
  IF NOT i.custodian_mismatch THEN i.actual_custodian_text := NULL; END IF;
  UPDATE public.ga_stocktake_items SET
    recount_result = i.recount_result, recount_qty = i.recount_qty, condition = i.condition, custodian_mismatch = i.custodian_mismatch, location_mismatch = i.location_mismatch,
    label_missing = i.label_missing, actual_location_text = i.actual_location_text, actual_custodian_text = i.actual_custodian_text, recount_note = i.recount_note,
    review_note = i.review_note, disposition = i.disposition,
    recounted_at = CASE WHEN v_recounted THEN now() ELSE recounted_at END, recounted_by_name = CASE WHEN v_recounted THEN ga_ws_actor_name(v_uid) ELSE recounted_by_name END,
    updated_at = now()
  WHERE id = i.id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT to_jsonb(x) FROM public.ga_stocktake_items x WHERE x.id = i.id));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- ===================================================================== 6. 狀態流轉與核准套用
-- p_action：start_recount（初盤→複盤）、reopen（複盤→初盤）、submit（複盤→送審）、approve（核准並套用）、reject（駁回回複盤，要原因）、cancel（取消，要原因）
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_transition(p_plan_id uuid, p_action text, p_note text DEFAULT NULL, p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_actor text;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  pl public.ga_stocktake_plans%ROWTYPE;
  v_to text;
  v_open integer;
  v_unit_open integer;
  i public.ga_stocktake_items%ROWTYPE;
  e public.ga_equipment%ROWTYPE;
  v_tags text[];
  v_disp text;
  v_final_qty numeric;
  v_delta numeric;
  v_live numeric;
  v_err jsonb;
  v_tx record;
  v_applied integer := 0;
  v_adjusted integer := 0;
  v_follow_scrap integer := 0;
  v_follow_invest integer := 0;
  v_follow_card integer := 0;
  v_new_status text;
  v_before jsonb;
  v_after jsonb;
  v_need_stock boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  v_actor := ga_ws_actor_name(v_uid);
  SELECT * INTO pl FROM public.ga_stocktake_plans WHERE id = p_plan_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到盤點計畫'; END IF;
  IF char_length(COALESCE(v_note, '')) > 300 THEN RAISE EXCEPTION 'BAD_REQUEST: 說明請在 300 字內'; END IF;

  IF p_action IN ('start_recount', 'reopen', 'submit', 'cancel') AND NOT has_permission(v_uid, 'general_affairs.stocktake.manage') THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: 沒有盤點管理權限';
  END IF;
  IF p_action IN ('approve', 'reject') AND NOT has_permission(v_uid, 'general_affairs.stocktake.approve') THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: 沒有核准盤點的權限';
  END IF;

  IF p_action = 'start_recount' THEN
    IF pl.status <> 'COUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有初盤中的盤點可以結束初盤'; END IF;
    SELECT count(*) INTO v_open FROM public.ga_stocktake_items i2 WHERE i2.plan_id = pl.id AND i2.item_kind <> 'SURPLUS'
      AND ((i2.item_kind = 'QUANTITY' AND i2.counted_qty IS NULL) OR (i2.item_kind = 'EQUIPMENT' AND i2.count_result IS NULL));
    SELECT count(*) INTO v_unit_open FROM public.ga_stocktake_units WHERE plan_id = pl.id AND count_done_at IS NULL;
    IF (v_open > 0 OR v_unit_open > 0) AND NOT p_force THEN
      RAISE EXCEPTION 'UNCOUNTED_ITEMS: 還有 % 個單位沒回報完成、% 項沒有盤；確定要結束初盤請勾選「仍要結束」', v_unit_open, v_open;
    END IF;
    UPDATE public.ga_stocktake_plans SET status = 'RECOUNTING', recount_started_at = now(), updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note, payload)
    VALUES (pl.id, 'RECOUNT_STARTED', 'COUNTING', 'RECOUNTING', v_uid, v_actor, v_note, jsonb_build_object('uncounted', v_open, 'units_open', v_unit_open));
    v_to := 'RECOUNTING';
  ELSIF p_action = 'reopen' THEN
    IF pl.status <> 'RECOUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有複盤中的盤點可以退回初盤'; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'COUNTING', updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note) VALUES (pl.id, 'REOPENED', 'RECOUNTING', 'COUNTING', v_uid, v_actor, v_note);
    v_to := 'COUNTING';
  ELSIF p_action = 'submit' THEN
    IF pl.status <> 'RECOUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有複盤中的盤點可以送審'; END IF;
    SELECT count(*) INTO v_open FROM public.ga_stocktake_items i2 WHERE i2.plan_id = pl.id AND i2.item_kind <> 'SURPLUS'
      AND ((i2.item_kind = 'QUANTITY' AND COALESCE(i2.recount_qty, i2.counted_qty) IS NULL) OR (i2.item_kind = 'EQUIPMENT' AND COALESCE(i2.recount_result, i2.count_result) IS NULL));
    IF v_open > 0 AND NOT p_force THEN RAISE EXCEPTION 'UNCOUNTED_ITEMS: 還有 % 項沒有盤點結果；未盤的項目送審後不會做任何處理，確定要送審請勾選「仍要送審」', v_open; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'PENDING_APPROVAL', submitted_by_name = v_actor, submitted_at = now(), updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note, payload)
    VALUES (pl.id, 'SUBMITTED', 'RECOUNTING', 'PENDING_APPROVAL', v_uid, v_actor, v_note, jsonb_build_object('uncounted', v_open));
    v_to := 'PENDING_APPROVAL';
  ELSIF p_action = 'reject' THEN
    IF pl.status <> 'PENDING_APPROVAL' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有待核准的盤點可以駁回'; END IF;
    IF v_note IS NULL THEN RAISE EXCEPTION 'BAD_REQUEST: 駁回請填原因'; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'RECOUNTING', last_reject_by_name = v_actor, last_reject_at = now(), last_reject_reason = v_note, updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note) VALUES (pl.id, 'REJECTED', 'PENDING_APPROVAL', 'RECOUNTING', v_uid, v_actor, v_note);
    v_to := 'RECOUNTING';
  ELSIF p_action = 'cancel' THEN
    IF pl.status NOT IN ('COUNTING', 'RECOUNTING', 'PENDING_APPROVAL') THEN RAISE EXCEPTION 'STATE_CONFLICT: 這份盤點已經結案或取消'; END IF;
    IF v_note IS NULL THEN RAISE EXCEPTION 'BAD_REQUEST: 取消請填原因'; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'CANCELED', canceled_by_name = v_actor, canceled_at = now(), canceled_reason = v_note, updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note) VALUES (pl.id, 'CANCELED', pl.status, 'CANCELED', v_uid, v_actor, v_note);
    v_to := 'CANCELED';
  ELSIF p_action = 'approve' THEN
    IF pl.status <> 'PENDING_APPROVAL' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有待核准的盤點可以核准'; END IF;
    -- 有數量品項要調整庫存時，核准人要有庫存交易管理與料件查看（沿用既有庫存過帳規則）。
    SELECT EXISTS (SELECT 1 FROM public.ga_stocktake_items x WHERE x.plan_id = pl.id AND x.item_kind = 'QUANTITY'
      AND COALESCE(x.disposition, public.ga_stocktake_default_disposition(x.item_kind, x.equipment_id IS NOT NULL, public.ga_stocktake_item_tags(x))) = 'ADJUST_QTY') INTO v_need_stock;
    IF v_need_stock AND NOT (has_permission(v_uid, 'general_affairs.inventory_transaction.manage')
        AND (has_permission(v_uid, 'general_affairs.part.view') OR has_permission(v_uid, 'general_affairs.part.manage'))) THEN
      RAISE EXCEPTION 'NO_STOCK_PERMISSION: 這份盤點有庫存數量要調整，核准人需要「庫存交易管理」與「料件查看」權限，請洽管理員或請有權限的人核准';
    END IF;
    FOR i IN SELECT * FROM public.ga_stocktake_items WHERE plan_id = pl.id ORDER BY created_at, id FOR UPDATE LOOP
      v_tags := public.ga_stocktake_item_tags(i);
      v_disp := COALESCE(i.disposition, public.ga_stocktake_default_disposition(i.item_kind, i.equipment_id IS NOT NULL, v_tags));
      v_before := NULL; v_after := NULL;
      IF v_disp = 'ADJUST_QTY' AND i.item_kind = 'QUANTITY' AND NOT (v_tags && ARRAY['UNCOUNTED']) THEN
        v_final_qty := COALESCE(i.recount_qty, i.counted_qty);
        -- 以核准當下的即時餘額為基準（鎖住該位置＋料件的餘額列），盤點期間有進出貨也不會重複或少算。
        SELECT COALESCE(sum(b.quantity_base), 0) INTO v_live FROM public.ga_inventory_balances b WHERE b.location_id = i.inventory_location_id AND b.part_id = i.part_id;
        PERFORM 1 FROM public.ga_inventory_balances b WHERE b.location_id = i.inventory_location_id AND b.part_id = i.part_id FOR UPDATE;
        v_delta := v_final_qty - v_live;
        IF v_delta <> 0 THEN
          BEGIN
            SELECT * INTO v_tx FROM public.ga_post_inventory_transaction(CASE WHEN v_delta > 0 THEN 'ADJUST_IN' ELSE 'ADJUST_OUT' END, i.inventory_location_id, i.part_id, abs(v_delta), 'BASE',
              '盤點調整 ' || pl.plan_no, pl.name, 'STOCKTAKE', pl.id, 'stocktake:' || i.id::text, now(), jsonb_build_object('stocktake_plan_no', pl.plan_no, 'stocktake_item_id', i.id, 'snapshot_qty', i.system_qty, 'live_qty', v_live));
          EXCEPTION WHEN OTHERS THEN
            v_err := public.ga_inv_map_error(SQLERRM, SQLSTATE);
            RAISE EXCEPTION 'STATE_CONFLICT: 「%」（%）庫存調整失敗：%', i.item_name, COALESCE(i.snap_location, '-'), COALESCE(v_err->>'error', SQLERRM);
          END;
          v_adjusted := v_adjusted + 1;
          v_after := jsonb_build_object('transaction_no', v_tx.transaction_no, 'delta', v_delta, 'balance_after', v_tx.balance_after, 'snapshot_qty', i.system_qty, 'live_qty', v_live);
        END IF;
      ELSIF v_disp = 'UPDATE_RECORD' AND i.item_kind = 'EQUIPMENT' AND i.equipment_id IS NOT NULL AND NOT (v_tags && ARRAY['UNCOUNTED', 'MISSING']) THEN
        SELECT * INTO e FROM public.ga_equipment WHERE id = i.equipment_id AND deleted_at IS NULL FOR UPDATE;
        IF FOUND THEN
          v_before := jsonb_build_object('status', e.status, 'location_detail', e.location_detail);
          v_new_status := e.status;
          IF e.status = 'ACTIVE' AND 'DAMAGED' = ANY (v_tags) THEN v_new_status := 'TEMPORARILY_STOPPED';
          ELSIF e.status = 'ACTIVE' AND 'IDLE' = ANY (v_tags) THEN v_new_status := 'SPARE'; END IF;
          UPDATE public.ga_equipment SET status = v_new_status,
            location_detail = CASE WHEN i.location_mismatch AND i.actual_location_text IS NOT NULL THEN left(i.actual_location_text, 200) ELSE location_detail END,
            updated_by = v_uid
          WHERE id = e.id;
          v_after := jsonb_build_object('status', v_new_status, 'location_detail', CASE WHEN i.location_mismatch AND i.actual_location_text IS NOT NULL THEN left(i.actual_location_text, 200) ELSE e.location_detail END,
                                        'custodian_note', i.actual_custodian_text, 'label_missing', i.label_missing);
        END IF;
      ELSIF v_disp = 'SCRAP' THEN v_follow_scrap := v_follow_scrap + 1;
      ELSIF v_disp = 'INVESTIGATE' THEN v_follow_invest := v_follow_invest + 1;
      ELSIF v_disp = 'ADD_CARD' THEN v_follow_card := v_follow_card + 1;
      END IF;
      UPDATE public.ga_stocktake_items SET applied_at = now(), apply_result = jsonb_build_object('disposition', v_disp, 'tags', to_jsonb(v_tags), 'before', v_before, 'after', v_after), updated_at = now() WHERE id = i.id;
      IF v_disp <> 'NONE' OR cardinality(v_tags) > 0 THEN
        INSERT INTO public.ga_stocktake_events (plan_id, item_id, equipment_id, event_type, actor_id, actor_name, note, payload)
        VALUES (pl.id, i.id, i.equipment_id, 'ITEM_APPLIED', v_uid, v_actor, i.review_note, jsonb_build_object('disposition', v_disp, 'tags', to_jsonb(v_tags), 'item_name', i.item_name, 'before', v_before, 'after', v_after));
        v_applied := v_applied + 1;
      END IF;
    END LOOP;
    UPDATE public.ga_stocktake_plans SET status = 'CLOSED', approved_by_name = v_actor, approved_at = now(), approved_note = v_note, closed_at = now(), updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note, payload)
    VALUES (pl.id, 'APPROVED', 'PENDING_APPROVAL', 'CLOSED', v_uid, v_actor, v_note,
            jsonb_build_object('items_applied', v_applied, 'stock_adjusted', v_adjusted, 'follow_scrap', v_follow_scrap, 'follow_investigate', v_follow_invest, 'follow_add_card', v_follow_card));
    v_to := 'CLOSED';
  ELSE
    RAISE EXCEPTION 'BAD_REQUEST: 不支援的操作';
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', pl.id, 'status', v_to, 'items_applied', v_applied, 'stock_adjusted', v_adjusted,
    'follow_scrap', v_follow_scrap, 'follow_investigate', v_follow_invest, 'follow_add_card', v_follow_card));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- ===================================================================== 7. 進度與差異彙總（API 用，只有 service_role 可執行）
-- 每個單位的進度：total／counted 不含清冊外的盤盈，surplus 是盤盈筆數。
CREATE OR REPLACE FUNCTION public.ga_stocktake_progress(p_plan_ids uuid[]) RETURNS TABLE (plan_id uuid, unit_id uuid, total integer, counted integer, surplus integer)
LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT i.plan_id, i.unit_id,
         (count(*) FILTER (WHERE i.item_kind <> 'SURPLUS'))::integer,
         (count(*) FILTER (WHERE (i.item_kind = 'QUANTITY' AND i.counted_qty IS NOT NULL) OR (i.item_kind = 'EQUIPMENT' AND i.count_result IS NOT NULL)))::integer,
         (count(*) FILTER (WHERE i.item_kind = 'SURPLUS'))::integer
  FROM public.ga_stocktake_items i WHERE i.plan_id = ANY (p_plan_ids) GROUP BY i.plan_id, i.unit_id
$fn$;

-- 整份計畫的差異彙總（與 TS summarizeItems 等價）。
CREATE OR REPLACE FUNCTION public.ga_stocktake_summary(p_plan_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $fn$
  WITH t AS (
    SELECT public.ga_stocktake_item_tags(i) AS tags,
           (i.item_kind = 'SURPLUS' OR (i.item_kind = 'QUANTITY' AND i.counted_qty IS NOT NULL) OR (i.item_kind = 'EQUIPMENT' AND i.count_result IS NOT NULL)) AS counted
    FROM public.ga_stocktake_items i WHERE i.plan_id = p_plan_id
  )
  SELECT jsonb_build_object(
    'total', count(*), 'counted', count(*) FILTER (WHERE counted), 'uncounted', count(*) FILTER (WHERE NOT counted),
    'ok', count(*) FILTER (WHERE cardinality(tags) = 0),
    'withDiff', count(*) FILTER (WHERE cardinality(tags) > 0 AND NOT ('UNCOUNTED' = ANY (tags))),
    'byTag', jsonb_build_object(
      'SURPLUS', count(*) FILTER (WHERE 'SURPLUS' = ANY (tags)), 'MISSING', count(*) FILTER (WHERE 'MISSING' = ANY (tags)),
      'MISMATCH', count(*) FILTER (WHERE 'MISMATCH' = ANY (tags)), 'IDLE', count(*) FILTER (WHERE 'IDLE' = ANY (tags)),
      'DAMAGED', count(*) FILTER (WHERE 'DAMAGED' = ANY (tags)), 'UNCOUNTED', count(*) FILTER (WHERE 'UNCOUNTED' = ANY (tags))))
  FROM t
$fn$;

-- ===================================================================== 8. 權限
REVOKE ALL ON FUNCTION public.ga_stocktake_item_tags(public.ga_stocktake_items), public.ga_stocktake_default_disposition(text, boolean, text[]), public.ga_stocktake_err(text, text),
  public.ga_stocktake_can_count(uuid, uuid), public.ga_stocktake_progress(uuid[]), public.ga_stocktake_summary(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_stocktake_item_tags(public.ga_stocktake_items), public.ga_stocktake_default_disposition(text, boolean, text[]), public.ga_stocktake_err(text, text),
  public.ga_stocktake_can_count(uuid, uuid), public.ga_stocktake_progress(uuid[]), public.ga_stocktake_summary(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ga_ws_stocktake_create(jsonb), public.ga_ws_stocktake_mark(uuid, jsonb), public.ga_ws_stocktake_add_surplus(uuid, uuid, jsonb),
  public.ga_ws_stocktake_unit_done(uuid, boolean, boolean), public.ga_ws_stocktake_review(uuid, jsonb), public.ga_ws_stocktake_transition(uuid, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_stocktake_create(jsonb), public.ga_ws_stocktake_mark(uuid, jsonb), public.ga_ws_stocktake_add_surplus(uuid, uuid, jsonb),
  public.ga_ws_stocktake_unit_done(uuid, boolean, boolean), public.ga_ws_stocktake_review(uuid, jsonb), public.ga_ws_stocktake_transition(uuid, text, text, boolean) TO authenticated, service_role;

COMMIT;
