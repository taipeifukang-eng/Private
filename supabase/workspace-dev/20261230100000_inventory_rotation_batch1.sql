-- 盤點輪盤第一批：每日庫存同步、輪次、匯入盤點明細表、進度、儲位圖、里程碑、每週 KPI 目標。
-- DEV 版；正式區對應 docs/vue-workspace/parity-plan/m9-sql/185_inventory_rotation_batch1.sql（除「DEV 測試角色」段落外逐字相同）。
-- 規格：docs/vue-workspace/parity-plan/inventory-rotation-batch1-plan.md 第 1 節。前置：1A（176／177）。可重複執行。
-- 還原：20261230100000_inventory_rotation_batch1.rollback.sql
--
-- ============================================================================================================================
-- 給 API／同步工具開發者（函式名稱前綴 workspace_inv_rotation_；全部只授權 service_role；回傳全部 jsonb，鍵名 camelCase）
-- ============================================================================================================================
-- 錯誤：例外訊息是「<代碼>|<中文訊息>」。forbidden→403、not_found→404、version_conflict／duplicate→409、invalid→400。
-- locationKey：由呼叫端用共用規則算好傳入（'' ＝未設儲位），資料庫不重算，只檢查：最長 20 字、大寫、沒有空白與全形字。
-- 排除品項（品號前兩碼 01、97、98、99）由資料庫依品號再判斷一次；純數字品號不足 8 碼會補 0。
-- 查詢函式沒有 p_actor，權限一律由 API 檢查（inventory.rotation.*）。
--
-- 1) stock_ingest(p_run uuid, p_store_code text, p_rows jsonb, p_force boolean DEFAULT false)   -- 同步工具用
--      p_rows=[{code, name, unit, locationRaw, locationKey, qty}]；排除品項與 qty<=0 的列略過。
--      整店取代。空陣列（或過濾後沒有資料）一律拒絕；筆數低於上次的 50% 拒絕，除非 p_force。
--      -> {storeCode, rows, inserted, updated, deleted} 或 {storeCode, skipped:true}（沒有這間門市）
-- 2) progress_summary() -> [{storeId, total, done, cycleNo, startedOn, syncedAt}]（只含列入輪盤的門市；沒開輪次時 cycleNo 為 null）
-- 3) store_progress(p_store_id uuid)
--      -> {cycle:{id, cycleNo, startedOn, note, version}|null, syncedAt, total, done, locations:[{key, total, done, lastCountedOn}]}
--      從沒同步過庫存的門市沒有分母：2)～4) 一律回 total=0、done=0、空清單（不可拿已盤品項當分母顯示 100%）。
-- 4) location_items(p_store_id uuid, p_key text) -> [{code, name, unit, qty, counted, countedOn}]（未盤在前；已盤但無庫存的 qty=0）
-- 5) scope_save(p_actor, p_store_id uuid, p_in_scope boolean, p_note text, p_version int) -> {storeId, inScope, version}（kpi_manage；原本沒有設定時 p_version 傳 null）
-- 6) restart_cycle(p_actor, p_store_id uuid, p_cycle_id uuid, p_note text)（kpi_manage；p_cycle_id＝畫面看到的現行輪次，沒有傳 null）
--      -> {cycleId, cycleNo, startedOn, closed:{cycleId, total, done}|null}
-- 7) slots_save(p_actor, p_session_id uuid, p_keys text[], p_version int) -> {id, version, count}（只限排定中；本人或 kpi_manage）
-- 8) import_save(p_actor, p_session_id uuid, p_version int, p_meta jsonb, p_items jsonb)（import 或 kpi_manage；本人或 kpi_manage）
--      p_meta={fileName, fileSha256(64 碼小寫十六進位), orderNo|null, settled(boolean), startedAt, endedAt}
--      p_items=[{code, name, unit, location1, location2, locationKey, diffQty, diffMemberAmount, diffCost, unitCost, stockQty, stockAmount}]
--        （檔案的全部明細列，含排除品項，不含合計列；1～5000 列；品號不可重複）
--      金額由資料庫以非排除品項計算：netAmount=Σ diffCost、grossAmount=Σ|diffCost|、stockAmount=Σ stockAmount。
--      -> {id, status:'counted', version, importId, importVersion, cycleId, cycleNo, rowCount, itemCount, validItems, diffCount, netAmount, grossAmount, stockAmount}
-- 9) milestone_save(p_actor, p_month date(每月1號), p_min numeric, p_goal numeric, p_version int) -> {month:'YYYY-MM', version}（kpi_manage）
-- 10) map_import(p_store_code text, p_pages jsonb, p_links jsonb)   -- 匯入工具用
--      p_pages=[{title, mapYear, source, ...其餘鍵（h、cells、labels、lines 等）原樣存進 data}]，page_no＝陣列順序（從 1）
--      p_links=[{key, cell, matched, total}]。整店取代。 -> {storeCode, pages, links} 或 {storeCode, skipped:true}
-- 11) target_save(p_actor, p_month date, p_outing_days_per_week int, p_stores_per_day int, p_min_items int,
--      p_daily_min_items int, p_daily_goal_items int, p_close_workdays int, p_version int) -> {month, version}（kpi_manage；取代 1A 舊簽名）
-- 12) session_change（1A 同簽名）：result 改為只有 kpi_manage 可用，已匯入的場次不可人工登錄；
--      過期排程改期產生的新場次會帶著原本選的儲位。
-- 13) import_void(p_actor, p_session_id uuid, p_version int, p_reason text)（kpi_manage；匯錯場次時作廢該場的匯入）
--      匯入版本保留但全部不算數，場次回到排定中（單號、項數、時間、輪次清掉），該輪有效項數重算；原檔可再匯到正確場次。
--      -> {id, status:'planned', version}
-- 內部函式：can（多了 'import'）、key_ok、items、recount。
-- ============================================================================================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.inventory_rotation_sessions') IS NULL OR to_regprocedure('public.workspace_inv_rotation_need_self(uuid,uuid,text)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.permissions WHERE code = 'inventory.rotation.kpi_manage') THEN
    RAISE EXCEPTION '前置檢查失敗：請先套用盤點輪盤 1A（176、177）';
  END IF;
END $pre$;

-- ================================================================ 1. 權限碼（不授權任何角色）
INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('inventory', 'rotation', 'inventory.rotation.import', 'import', '盤點輪盤：匯入盤點明細表')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;
-- DEV-ONLY-BEGIN
-- DEV 專用：盤點人員測試角色加上匯入權限（正式區不授權）。
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT r.id, p.id, true FROM public.roles r, public.permissions p
 WHERE r.code = 'vue_workspace_invrot_member' AND p.code = 'inventory.rotation.import'
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id);
-- DEV-ONLY-END

-- ================================================================ 2. 資料表
CREATE TABLE IF NOT EXISTS public.inventory_rotation_store_settings (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  in_scope boolean NOT NULL,
  note text,
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- 沒有列＝不列入輪盤。重跑不覆蓋已改過的設定。
INSERT INTO public.inventory_rotation_store_settings (store_id, in_scope, note)
SELECT s.id, true, NULL FROM public.stores s
 WHERE s.store_code IN ('0002','0003','0004','0005B','0007','0008','0009B','0010','0012','0014','0015B','0017','0018','0019','0020','0021','0022B','0023B','0024B','0025','0026B','0027','0028B','0029B','0030','0031B','0032','0033B','0034','0035','0036','0037B','0038','0039','0040','0041B','0042','0043','0044B','0045','0047','0048','0050','0051','0052','0053')
ON CONFLICT (store_id) DO NOTHING;
INSERT INTO public.inventory_rotation_store_settings (store_id, in_scope, note)
SELECT s.id, false, CASE s.store_code WHEN '0049' THEN '新竹湖口，不列入輪盤（2026-12-28 決定）' ELSE '中南部，不列入輪盤（2026-12-28 決定）' END
  FROM public.stores s WHERE s.store_code IN ('0011','0046','0049')
ON CONFLICT (store_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.inventory_rotation_stock (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_code text NOT NULL,
  product_name text,
  unit text,
  location_raw text,
  location_key text NOT NULL DEFAULT '',
  qty numeric NOT NULL CHECK (qty > 0),
  PRIMARY KEY (store_id, product_code)
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_stock_syncs (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  row_count integer NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now(),
  run_id uuid
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  cycle_no integer NOT NULL,
  started_on date NOT NULL,
  started_by uuid,
  ended_at timestamptz,
  ended_by uuid,
  end_total integer,
  end_done integer,
  note text,
  row_version integer NOT NULL DEFAULT 1,
  UNIQUE (store_id, cycle_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_rotation_cycles_open_uq ON public.inventory_rotation_cycles (store_id) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS public.inventory_rotation_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.inventory_rotation_sessions(id) ON DELETE CASCADE,
  version_no integer NOT NULL,
  kind text NOT NULL DEFAULT 'initial' CHECK (kind IN ('initial', 'final')),
  is_current boolean NOT NULL DEFAULT true,
  file_name text NOT NULL,
  file_sha256 text NOT NULL,
  order_no text,
  settled boolean NOT NULL,
  row_count integer NOT NULL,
  item_count integer NOT NULL,
  diff_count integer NOT NULL,
  net_amount numeric NOT NULL,
  gross_amount numeric NOT NULL,
  stock_amount numeric NOT NULL,
  imported_by uuid,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, kind, version_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_rotation_imports_current_uq ON public.inventory_rotation_imports (session_id, kind) WHERE is_current;
CREATE INDEX IF NOT EXISTS inventory_rotation_imports_sha_idx ON public.inventory_rotation_imports (file_sha256);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_import_items (
  import_id uuid NOT NULL REFERENCES public.inventory_rotation_imports(id) ON DELETE CASCADE,
  product_code text NOT NULL,
  product_name text,
  unit text,
  location1 text,
  location2 text,
  location_key text NOT NULL DEFAULT '',
  diff_qty numeric NOT NULL DEFAULT 0,
  diff_member_amount numeric NOT NULL DEFAULT 0,
  diff_cost numeric NOT NULL DEFAULT 0,
  unit_cost numeric NOT NULL DEFAULT 0,
  stock_qty numeric NOT NULL DEFAULT 0,
  stock_amount numeric NOT NULL DEFAULT 0,
  excluded boolean NOT NULL,
  PRIMARY KEY (import_id, product_code)
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_session_slots (
  session_id uuid NOT NULL REFERENCES public.inventory_rotation_sessions(id) ON DELETE CASCADE,
  location_key text NOT NULL,
  PRIMARY KEY (session_id, location_key)
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_maps (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  page_no integer NOT NULL,
  title text,
  map_year integer,
  source text,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, page_no)
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_location_links (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  location_key text NOT NULL,
  cell_code text NOT NULL,
  matched integer NOT NULL,
  total integer NOT NULL,
  PRIMARY KEY (store_id, location_key)
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_milestones (
  month date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  min_pct numeric NOT NULL CHECK (min_pct BETWEEN 0 AND 100),
  goal_pct numeric NOT NULL CHECK (goal_pct BETWEEN 0 AND 100),
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.inventory_rotation_milestones (month, min_pct, goal_pct) VALUES
  ('2027-01-01', 16, 19), ('2027-02-01', 28, 33), ('2027-03-01', 42, 49), ('2027-04-01', 57, 66), ('2027-05-01', 74, 86), ('2027-06-01', 90, 100)
ON CONFLICT (month) DO NOTHING;

-- 改既有表：場次掛輪次、可由匯入產生（未結案的檔案沒有單號）。
ALTER TABLE public.inventory_rotation_sessions ADD COLUMN IF NOT EXISTS cycle_id uuid REFERENCES public.inventory_rotation_cycles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS inventory_rotation_sessions_cycle_idx ON public.inventory_rotation_sessions (cycle_id);
DO $chk$
DECLARE r record;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.inventory_rotation_sessions'::regclass AND contype = 'c'
            AND (pg_get_constraintdef(oid) LIKE '%order_no%' OR pg_get_constraintdef(oid) LIKE '%source%') LOOP
    EXECUTE format('ALTER TABLE public.inventory_rotation_sessions DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $chk$;
ALTER TABLE public.inventory_rotation_sessions
  ADD CONSTRAINT inventory_rotation_sessions_source_check CHECK (source IN ('manual', 'import')),
  ADD CONSTRAINT inventory_rotation_sessions_counted_check CHECK (status <> 'counted'
    OR ((order_no IS NOT NULL OR source IS NOT DISTINCT FROM 'import') AND total_items IS NOT NULL AND valid_items IS NOT NULL));

-- KPI 目標改每週制。
ALTER TABLE public.inventory_rotation_targets
  ADD COLUMN IF NOT EXISTS outing_days_per_week integer NOT NULL DEFAULT 4 CHECK (outing_days_per_week BETWEEN 0 AND 7),
  ADD COLUMN IF NOT EXISTS daily_min_items integer NOT NULL DEFAULT 600 CHECK (daily_min_items >= 0),
  ADD COLUMN IF NOT EXISTS daily_goal_items integer NOT NULL DEFAULT 700 CHECK (daily_goal_items >= 0),
  DROP COLUMN IF EXISTS outing_days,
  DROP COLUMN IF EXISTS avg_items;

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_rotation_store_settings', 'inventory_rotation_stock', 'inventory_rotation_stock_syncs', 'inventory_rotation_cycles', 'inventory_rotation_imports',
                           'inventory_rotation_import_items', 'inventory_rotation_session_slots', 'inventory_rotation_maps', 'inventory_rotation_location_links', 'inventory_rotation_milestones'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $rls$;

-- ================================================================ 3. 內部函式
-- p_cap：manage｜plan｜kpi｜import（kpi_manage 含其他三項）。
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_can(p_actor uuid, p_cap text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.kpi_manage')
      OR (p_cap = 'plan' AND public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.plan'))
      OR (p_cap = 'kpi' AND public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.kpi_own'))
      OR (p_cap = 'import' AND public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.import'));
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_key_ok(p_key text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_key IS NOT NULL AND char_length(p_key) <= 20 AND p_key = upper(p_key) AND p_key !~ '[[:space:]\u3000\uFF01-\uFF5E]';
$function$;

-- 單店某一輪的應盤清單：目前有庫存的 ∪ 本輪盤過但現在沒庫存的。儲位：有庫存用同步的，否則用最後一次匯入檔的。
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_items(p_store_id uuid, p_cycle_id uuid)
RETURNS TABLE (product_code text, product_name text, unit text, qty numeric, location_key text, counted boolean, counted_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH c AS (
    SELECT DISTINCT ON (it.product_code) it.product_code, it.product_name, it.unit, it.location_key, s.plan_date
      FROM public.inventory_rotation_sessions s
      JOIN public.inventory_rotation_imports i ON i.session_id = s.id AND i.is_current AND i.kind = 'initial'
      JOIN public.inventory_rotation_import_items it ON it.import_id = i.id AND NOT it.excluded
     WHERE s.cycle_id = p_cycle_id AND s.store_id = p_store_id AND s.status = 'counted'
     ORDER BY it.product_code, s.plan_date DESC, s.started_at DESC, s.id DESC),
  t AS (SELECT k.product_code, k.product_name, k.unit, k.qty, k.location_key FROM public.inventory_rotation_stock k WHERE k.store_id = p_store_id)
  SELECT product_code, COALESCE(t.product_name, c.product_name), COALESCE(t.unit, c.unit), COALESCE(t.qty, 0),
         COALESCE(t.location_key, c.location_key), c.plan_date IS NOT NULL, c.plan_date
    FROM t FULL JOIN c USING (product_code)
   WHERE EXISTS (SELECT 1 FROM public.inventory_rotation_stock_syncs y WHERE y.store_id = p_store_id); -- 沒同步過就沒有分母
$function$;

-- 重算一輪各場次的 valid_items：依（plan_date、started_at、id）順序「第一次」盤到的非排除品號數。
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_recount(p_cycle_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH s AS (
    SELECT x.id, x.plan_date, x.started_at, i.id AS import_id
      FROM public.inventory_rotation_sessions x
      JOIN public.inventory_rotation_imports i ON i.session_id = x.id AND i.is_current AND i.kind = 'initial'
     WHERE x.cycle_id = p_cycle_id AND x.status = 'counted'),
  firsts AS (
    SELECT DISTINCT ON (it.product_code) it.product_code, s.id
      FROM s JOIN public.inventory_rotation_import_items it ON it.import_id = s.import_id AND NOT it.excluded
     ORDER BY it.product_code, s.plan_date, s.started_at, s.id),
  n AS (SELECT s.id, count(f.product_code)::integer AS valid FROM s LEFT JOIN firsts f ON f.id = s.id GROUP BY s.id)
  UPDATE public.inventory_rotation_sessions x SET valid_items = n.valid FROM n WHERE x.id = n.id AND x.valid_items IS DISTINCT FROM n.valid;
$function$;

-- ================================================================ 4. 同步與查詢
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_stock_ingest(p_run uuid, p_store_code text, p_rows jsonb, p_force boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_store uuid;
  v_codes text[];
  v_data jsonb;
  v_n integer;
  v_prev integer;
  v_deleted integer;
  v_inserted integer;
  v_updated integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN RAISE EXCEPTION 'invalid|沒有庫存資料，為避免誤清空不處理'; END IF;
  SELECT id INTO v_store FROM public.stores WHERE store_code = p_store_code;
  IF NOT FOUND THEN RETURN jsonb_build_object('storeCode', p_store_code, 'skipped', true); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_stock:' || v_store::text, 0));

  BEGIN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE jsonb_typeof(e) <> 'object' OR COALESCE(btrim(e ->> 'code'), '') = ''
                OR (e ->> 'qty') IS NULL OR NOT public.workspace_inv_rotation_key_ok(e ->> 'locationKey')) THEN
      RAISE EXCEPTION 'invalid|庫存資料格式不正確（品號、數量、儲位代碼）';
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('code', r.code, 'name', r.name, 'unit', r.unit, 'raw', r."locationRaw", 'key', r."locationKey", 'qty', r.qty)), '[]'::jsonb),
           array_agg(r.code)
      INTO v_data, v_codes
      FROM (SELECT CASE WHEN btrim(x.code) ~ '^[0-9]{1,7}$' THEN lpad(btrim(x.code), 8, '0') ELSE btrim(x.code) END AS code,
                   x.name, x.unit, x."locationRaw", x."locationKey", x.qty
              FROM jsonb_to_recordset(p_rows) AS x(code text, name text, unit text, "locationRaw" text, "locationKey" text, qty numeric)) r
     WHERE r.qty > 0 AND left(r.code, 2) NOT IN ('01', '97', '98', '99');
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'invalid|庫存數量格式不正確';
  END;
  v_n := jsonb_array_length(v_data);
  IF v_n = 0 THEN RAISE EXCEPTION 'invalid|沒有可寫入的庫存資料，為避免誤清空不處理'; END IF;
  IF v_n <> (SELECT count(DISTINCT c) FROM unnest(v_codes) c) THEN RAISE EXCEPTION 'invalid|庫存資料有重複品號'; END IF;
  SELECT row_count INTO v_prev FROM public.inventory_rotation_stock_syncs WHERE store_id = v_store;
  IF p_force IS NOT TRUE AND v_n * 2 < v_prev THEN RAISE EXCEPTION 'invalid|筆數 % 不到上次 % 的一半，已停止（確認無誤再用強制模式）', v_n, v_prev; END IF;

  DELETE FROM public.inventory_rotation_stock WHERE store_id = v_store AND NOT (product_code = ANY (v_codes));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  WITH up AS (
    INSERT INTO public.inventory_rotation_stock AS k (store_id, product_code, product_name, unit, location_raw, location_key, qty)
    SELECT v_store, d.code, d.name, d.unit, d.raw, d.key, d.qty FROM jsonb_to_recordset(v_data) AS d(code text, name text, unit text, raw text, key text, qty numeric)
    ON CONFLICT (store_id, product_code) DO UPDATE SET product_name = EXCLUDED.product_name, unit = EXCLUDED.unit, location_raw = EXCLUDED.location_raw, location_key = EXCLUDED.location_key, qty = EXCLUDED.qty
      WHERE (k.product_name, k.unit, k.location_raw, k.location_key, k.qty) IS DISTINCT FROM (EXCLUDED.product_name, EXCLUDED.unit, EXCLUDED.location_raw, EXCLUDED.location_key, EXCLUDED.qty)
    RETURNING (xmax = 0) AS is_new)
  SELECT count(*) FILTER (WHERE is_new), count(*) FILTER (WHERE NOT is_new) INTO v_inserted, v_updated FROM up;
  INSERT INTO public.inventory_rotation_stock_syncs (store_id, row_count, synced_at, run_id) VALUES (v_store, v_n, now(), p_run)
  ON CONFLICT (store_id) DO UPDATE SET row_count = EXCLUDED.row_count, synced_at = EXCLUDED.synced_at, run_id = EXCLUDED.run_id;
  PERFORM public.workspace_inv_rotation_event(NULL, 'stock', p_store_code, 'ingest',
    jsonb_build_object('run', p_run, 'rows', v_n, 'inserted', v_inserted, 'updated', v_updated, 'deleted', v_deleted, 'force', p_force IS TRUE));
  RETURN jsonb_build_object('storeCode', p_store_code, 'rows', v_n, 'inserted', v_inserted, 'updated', v_updated, 'deleted', v_deleted);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_progress_summary()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH sc AS (
    SELECT st.store_id, s.store_code, c.id AS cycle_id, c.cycle_no, c.started_on
      FROM public.inventory_rotation_store_settings st
      JOIN public.stores s ON s.id = st.store_id
      LEFT JOIN public.inventory_rotation_cycles c ON c.store_id = st.store_id AND c.ended_at IS NULL
     WHERE st.in_scope),
  counted AS (
    SELECT DISTINCT sc.store_id, it.product_code
      FROM sc
      JOIN public.inventory_rotation_sessions x ON x.cycle_id = sc.cycle_id AND x.status = 'counted'
      JOIN public.inventory_rotation_imports i ON i.session_id = x.id AND i.is_current AND i.kind = 'initial'
      JOIN public.inventory_rotation_import_items it ON it.import_id = i.id AND NOT it.excluded),
  done AS (
    SELECT c.store_id, count(*) AS done, count(*) FILTER (WHERE k.product_code IS NULL) AS gone
      FROM counted c LEFT JOIN public.inventory_rotation_stock k ON k.store_id = c.store_id AND k.product_code = c.product_code
     GROUP BY c.store_id),
  stk AS (SELECT k.store_id, count(*) AS n FROM public.inventory_rotation_stock k GROUP BY k.store_id)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('storeId', sc.store_id,
           'total', CASE WHEN y.store_id IS NULL THEN 0 ELSE COALESCE(stk.n, 0) + COALESCE(done.gone, 0) END,
           'done', CASE WHEN y.store_id IS NULL THEN 0 ELSE COALESCE(done.done, 0) END,
           'cycleNo', sc.cycle_no, 'startedOn', sc.started_on, 'syncedAt', y.synced_at) ORDER BY sc.store_code), '[]'::jsonb)
    FROM sc
    LEFT JOIN stk ON stk.store_id = sc.store_id
    LEFT JOIN done ON done.store_id = sc.store_id
    LEFT JOIN public.inventory_rotation_stock_syncs y ON y.store_id = sc.store_id;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_store_progress(p_store_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cycle public.inventory_rotation_cycles%ROWTYPE;
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id) THEN RAISE EXCEPTION 'not_found|找不到這間門市'; END IF;
  SELECT * INTO v_cycle FROM public.inventory_rotation_cycles WHERE store_id = p_store_id AND ended_at IS NULL;
  WITH loc AS (
    SELECT location_key AS key, count(*) AS total, count(*) FILTER (WHERE counted) AS done, max(counted_on) AS last_on
      FROM public.workspace_inv_rotation_items(p_store_id, v_cycle.id) GROUP BY location_key)
  SELECT jsonb_build_object(
    'cycle', CASE WHEN v_cycle.id IS NULL THEN NULL ELSE jsonb_build_object('id', v_cycle.id, 'cycleNo', v_cycle.cycle_no, 'startedOn', v_cycle.started_on, 'note', v_cycle.note, 'version', v_cycle.row_version) END,
    'syncedAt', (SELECT synced_at FROM public.inventory_rotation_stock_syncs WHERE store_id = p_store_id),
    'total', COALESCE(sum(total), 0), 'done', COALESCE(sum(done), 0),
    'locations', COALESCE(jsonb_agg(jsonb_build_object('key', key, 'total', total, 'done', done, 'lastCountedOn', last_on) ORDER BY total - done DESC, key), '[]'::jsonb))
    INTO v_result FROM loc;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_location_items(p_store_id uuid, p_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('code', product_code, 'name', product_name, 'unit', unit, 'qty', qty, 'counted', counted, 'countedOn', counted_on) ORDER BY counted, product_code), '[]'::jsonb)
    FROM public.workspace_inv_rotation_items(p_store_id, (SELECT id FROM public.inventory_rotation_cycles WHERE store_id = p_store_id AND ended_at IS NULL))
   WHERE location_key = COALESCE(p_key, '');
$function$;

-- ================================================================ 5. 寫入函式
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_scope_save(p_actor uuid, p_store_id uuid, p_in_scope boolean, p_note text DEFAULT NULL, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cur integer;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以設定列入輪盤的門市'; END IF;
  IF p_store_id IS NULL OR p_in_scope IS NULL THEN RAISE EXCEPTION 'invalid|請選門市與是否列入'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id) THEN RAISE EXCEPTION 'not_found|找不到這間門市'; END IF;
  SELECT row_version INTO v_cur FROM public.inventory_rotation_store_settings WHERE store_id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version IS NOT NULL THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    INSERT INTO public.inventory_rotation_store_settings (store_id, in_scope, note, updated_by)
    VALUES (p_store_id, p_in_scope, NULLIF(btrim(p_note), ''), p_actor) ON CONFLICT (store_id) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    v_ver := 1;
  ELSE
    IF v_cur IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    UPDATE public.inventory_rotation_store_settings SET in_scope = p_in_scope, note = NULLIF(btrim(p_note), ''), row_version = row_version + 1, updated_by = p_actor, updated_at = now()
     WHERE store_id = p_store_id RETURNING row_version INTO v_ver;
  END IF;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'scope', p_store_id::text, 'save', jsonb_build_object('inScope', p_in_scope, 'note', p_note));
  RETURN jsonb_build_object('storeId', p_store_id, 'inScope', p_in_scope, 'version', v_ver);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_restart_cycle(p_actor uuid, p_store_id uuid, p_cycle_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old public.inventory_rotation_cycles%ROWTYPE;
  v_today date := public.workspace_inv_rotation_today();
  v_closed jsonb;
  v_total integer;
  v_done integer;
  v_no integer;
  v_id uuid;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以重新開始一輪'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id) THEN RAISE EXCEPTION 'not_found|找不到這間門市'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_cycle:' || p_store_id::text, 0));
  SELECT * INTO v_old FROM public.inventory_rotation_cycles WHERE store_id = p_store_id AND ended_at IS NULL FOR UPDATE;
  IF v_old.id IS DISTINCT FROM p_cycle_id THEN RAISE EXCEPTION 'version_conflict|輪次已被別人更新，請重新整理'; END IF;
  IF v_old.id IS NOT NULL THEN
    -- 沒同步過庫存就不知道分母，結束快照留空
    IF EXISTS (SELECT 1 FROM public.inventory_rotation_stock_syncs WHERE store_id = p_store_id) THEN
      SELECT count(*), count(*) FILTER (WHERE counted) INTO v_total, v_done FROM public.workspace_inv_rotation_items(p_store_id, v_old.id);
    END IF;
    UPDATE public.inventory_rotation_cycles SET ended_at = now(), ended_by = p_actor, end_total = v_total, end_done = v_done, row_version = row_version + 1 WHERE id = v_old.id;
    v_closed := jsonb_build_object('cycleId', v_old.id, 'total', v_total, 'done', v_done);
  END IF;
  SELECT COALESCE(max(cycle_no), 0) + 1 INTO v_no FROM public.inventory_rotation_cycles WHERE store_id = p_store_id;
  INSERT INTO public.inventory_rotation_cycles (store_id, cycle_no, started_on, started_by, note)
  VALUES (p_store_id, v_no, v_today, p_actor, NULLIF(btrim(p_note), '')) RETURNING id INTO v_id;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'cycle', v_id::text, 'restart', jsonb_build_object('storeId', p_store_id, 'cycleNo', v_no, 'closed', v_closed, 'note', p_note));
  RETURN jsonb_build_object('cycleId', v_id, 'cycleNo', v_no, 'startedOn', v_today, 'closed', v_closed);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_slots_save(p_actor uuid, p_session_id uuid, p_keys text[], p_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.inventory_rotation_sessions%ROWTYPE;
  v_ver integer;
  v_n integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'plan') THEN RAISE EXCEPTION 'forbidden|您沒有盤點輪盤的排程權限'; END IF;
  SELECT * INTO v_row FROM public.inventory_rotation_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found|找不到這個場次'; END IF;
  PERFORM public.workspace_inv_rotation_need_self(p_actor, v_row.user_id, 'plan');
  IF v_row.row_version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
  IF v_row.status <> 'planned' THEN RAISE EXCEPTION 'invalid|只有排定中的場次可以選儲位'; END IF;
  IF p_keys IS NULL OR cardinality(p_keys) > 2000 OR EXISTS (SELECT 1 FROM unnest(p_keys) k WHERE NOT COALESCE(public.workspace_inv_rotation_key_ok(k), false)) THEN
    RAISE EXCEPTION 'invalid|儲位代碼不正確';
  END IF;
  DELETE FROM public.inventory_rotation_session_slots WHERE session_id = p_session_id;
  INSERT INTO public.inventory_rotation_session_slots (session_id, location_key) SELECT DISTINCT p_session_id, k FROM unnest(p_keys) k;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE public.inventory_rotation_sessions SET row_version = row_version + 1, updated_by = p_actor, updated_at = now() WHERE id = p_session_id RETURNING row_version INTO v_ver;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'session', p_session_id::text, 'slots', jsonb_build_object('keys', to_jsonb(p_keys)));
  RETURN jsonb_build_object('id', p_session_id, 'version', v_ver, 'count', v_n);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_import_save(p_actor uuid, p_session_id uuid, p_version integer, p_meta jsonb, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.inventory_rotation_sessions%ROWTYPE;
  v_imp public.inventory_rotation_imports%ROWTYPE;
  v_cycle public.inventory_rotation_cycles%ROWTYPE;
  v_today date := public.workspace_inv_rotation_today();
  v_store uuid;
  v_first timestamptz;
  v_name text;
  v_sha text;
  v_order text;
  v_settled boolean;
  v_started timestamptz;
  v_ended timestamptz;
  v_rows integer;
  v_no integer;
  v_id uuid;
  v_ver integer;
  v_valid integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'import') THEN RAISE EXCEPTION 'forbidden|您沒有匯入盤點明細表的權限'; END IF;
  SELECT store_id INTO v_store FROM public.inventory_rotation_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found|找不到這個場次'; END IF;
  -- 同店的匯入與重新開始一輪排隊，重算才不會互相蓋掉（先鎖門市再鎖場次，避免互卡）。
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_cycle:' || v_store::text, 0));
  SELECT * INTO v_row FROM public.inventory_rotation_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found|找不到這個場次'; END IF;
  PERFORM public.workspace_inv_rotation_need_self(p_actor, v_row.user_id, 'import');
  IF v_row.row_version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
  IF v_row.status NOT IN ('planned', 'counted') THEN RAISE EXCEPTION 'invalid|這個場次不能匯入'; END IF;
  IF v_row.plan_date > v_today THEN RAISE EXCEPTION 'invalid|還沒到排定日期，不能匯入'; END IF;
  IF v_row.status = 'counted' AND NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN
    SELECT min(imported_at) INTO v_first FROM public.inventory_rotation_imports WHERE session_id = p_session_id;
    IF v_today - (v_first AT TIME ZONE 'Asia/Taipei')::date > 7 THEN RAISE EXCEPTION 'forbidden|第一次匯入超過 7 天，請主管重新匯入'; END IF;
  END IF;

  IF p_meta IS NULL OR jsonb_typeof(p_meta) <> 'object' THEN RAISE EXCEPTION 'invalid|匯入資料格式不正確'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN RAISE EXCEPTION 'invalid|匯入資料格式不正確'; END IF;
  v_rows := jsonb_array_length(p_items);
  IF v_rows NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'invalid|明細要在 1 到 5000 列之間'; END IF;
  v_name := NULLIF(btrim(p_meta ->> 'fileName'), '');
  v_sha := p_meta ->> 'fileSha256';
  v_order := NULLIF(btrim(p_meta ->> 'orderNo'), '');
  IF v_name IS NULL OR v_sha IS NULL OR v_sha !~ '^[0-9a-f]{64}$' OR COALESCE(jsonb_typeof(p_meta -> 'settled'), '') <> 'boolean' THEN
    RAISE EXCEPTION 'invalid|檔案資訊不完整';
  END IF;
  v_settled := (p_meta ->> 'settled')::boolean;
  BEGIN
    v_started := (p_meta ->> 'startedAt')::timestamptz;
    v_ended := (p_meta ->> 'endedAt')::timestamptz;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'invalid|開始或結束時間格式不正確';
  END;
  IF v_started IS NULL OR v_ended IS NULL THEN RAISE EXCEPTION 'invalid|請填開始與結束時間'; END IF;
  IF v_ended < v_started THEN RAISE EXCEPTION 'invalid|結束時間不可早於開始時間'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e WHERE jsonb_typeof(e) <> 'object' OR COALESCE(btrim(e ->> 'code'), '') = ''
              OR NOT COALESCE(public.workspace_inv_rotation_key_ok(e ->> 'locationKey'), false)) THEN
    RAISE EXCEPTION 'invalid|明細的品號或儲位代碼不正確';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_file:' || v_sha, 0));
  -- 只看目前有效的版本：被取代或作廢的舊版不擋原檔匯到正確場次
  IF EXISTS (SELECT 1 FROM public.inventory_rotation_imports WHERE file_sha256 = v_sha AND session_id <> p_session_id AND is_current) THEN
    RAISE EXCEPTION 'duplicate|這個檔案已經匯入到別的場次';
  END IF;
  IF v_order IS NOT NULL AND EXISTS (SELECT 1 FROM public.inventory_rotation_sessions WHERE store_id = v_store AND order_no = v_order AND id <> p_session_id AND status <> 'cancelled') THEN
    RAISE EXCEPTION 'duplicate|這間門市的這個盤點單號已經用在別的場次';
  END IF;

  SELECT COALESCE(max(version_no), 0) + 1 INTO v_no FROM public.inventory_rotation_imports WHERE session_id = p_session_id AND kind = 'initial';
  UPDATE public.inventory_rotation_imports SET is_current = false WHERE session_id = p_session_id AND kind = 'initial' AND is_current;
  INSERT INTO public.inventory_rotation_imports (session_id, version_no, file_name, file_sha256, order_no, settled, row_count, item_count, diff_count, net_amount, gross_amount, stock_amount, imported_by)
  VALUES (p_session_id, v_no, v_name, v_sha, v_order, v_settled, v_rows, 0, 0, 0, 0, 0, p_actor) RETURNING id INTO v_id;
  BEGIN
    INSERT INTO public.inventory_rotation_import_items (import_id, product_code, product_name, unit, location1, location2, location_key, diff_qty, diff_member_amount, diff_cost, unit_cost, stock_qty, stock_amount, excluded)
    SELECT v_id, x.code, x.name, x.unit, x.location1, x.location2, x."locationKey", COALESCE(x."diffQty", 0), COALESCE(x."diffMemberAmount", 0), COALESCE(x."diffCost", 0),
           COALESCE(x."unitCost", 0), COALESCE(x."stockQty", 0), COALESCE(x."stockAmount", 0), left(x.code, 2) IN ('01', '97', '98', '99')
      FROM (SELECT CASE WHEN btrim(r.code) ~ '^[0-9]{1,7}$' THEN lpad(btrim(r.code), 8, '0') ELSE btrim(r.code) END AS code, r.name, r.unit, r.location1, r.location2, r."locationKey",
                   r."diffQty", r."diffMemberAmount", r."diffCost", r."unitCost", r."stockQty", r."stockAmount"
              FROM jsonb_to_recordset(p_items) AS r(code text, name text, unit text, location1 text, location2 text, "locationKey" text, "diffQty" numeric,
                   "diffMemberAmount" numeric, "diffCost" numeric, "unitCost" numeric, "stockQty" numeric, "stockAmount" numeric)) x;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'invalid|明細有重複品號';
    WHEN data_exception THEN RAISE EXCEPTION 'invalid|明細的數字欄格式不正確';
  END;
  UPDATE public.inventory_rotation_imports i SET item_count = a.n, diff_count = a.d, net_amount = a.net, gross_amount = a.gross, stock_amount = a.stock
    FROM (SELECT count(*) FILTER (WHERE NOT excluded) AS n, count(*) FILTER (WHERE NOT excluded AND diff_qty <> 0) AS d,
                 COALESCE(sum(diff_cost) FILTER (WHERE NOT excluded), 0) AS net, COALESCE(sum(abs(diff_cost)) FILTER (WHERE NOT excluded), 0) AS gross,
                 COALESCE(sum(stock_amount) FILTER (WHERE NOT excluded), 0) AS stock
            FROM public.inventory_rotation_import_items WHERE import_id = v_id) a
   WHERE i.id = v_id RETURNING i.* INTO v_imp;

  -- 輪次：已經歸過的不換；否則歸到涵蓋 plan_date 的那一輪，比第 1 輪還早就把第 1 輪起日往前移。
  IF v_row.cycle_id IS NOT NULL THEN
    SELECT * INTO v_cycle FROM public.inventory_rotation_cycles WHERE id = v_row.cycle_id;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_cycles WHERE store_id = v_store) THEN
      INSERT INTO public.inventory_rotation_cycles (store_id, cycle_no, started_on, started_by) VALUES (v_store, 1, v_row.plan_date, p_actor);
    END IF;
    SELECT * INTO v_cycle FROM public.inventory_rotation_cycles WHERE store_id = v_store AND started_on <= v_row.plan_date ORDER BY cycle_no DESC LIMIT 1;
    IF NOT FOUND THEN
      UPDATE public.inventory_rotation_cycles SET started_on = v_row.plan_date, row_version = row_version + 1
       WHERE id = (SELECT id FROM public.inventory_rotation_cycles WHERE store_id = v_store ORDER BY cycle_no LIMIT 1) RETURNING * INTO v_cycle;
    END IF;
  END IF;

  BEGIN
    UPDATE public.inventory_rotation_sessions
       SET status = 'counted', source = 'import', order_no = v_order, started_at = v_started, ended_at = v_ended, total_items = v_rows, valid_items = 0,
           cycle_id = v_cycle.id, counted_at = COALESCE(counted_at, now()), row_version = row_version + 1, updated_by = p_actor, updated_at = now()
     WHERE id = p_session_id RETURNING row_version INTO v_ver;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'duplicate|這間門市的這個盤點單號已經用在別的場次';
  END;
  PERFORM public.workspace_inv_rotation_recount(v_cycle.id);
  SELECT valid_items INTO v_valid FROM public.inventory_rotation_sessions WHERE id = p_session_id;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'session', p_session_id::text, 'import',
    jsonb_build_object('importId', v_id, 'importVersion', v_no, 'orderNo', v_order, 'rows', v_rows, 'cycleId', v_cycle.id,
      'before', jsonb_build_object('status', v_row.status, 'source', v_row.source, 'orderNo', v_row.order_no, 'totalItems', v_row.total_items, 'validItems', v_row.valid_items)));
  RETURN jsonb_build_object('id', p_session_id, 'status', 'counted', 'version', v_ver, 'importId', v_id, 'importVersion', v_no, 'cycleId', v_cycle.id, 'cycleNo', v_cycle.cycle_no,
    'rowCount', v_rows, 'itemCount', v_imp.item_count, 'validItems', v_valid, 'diffCount', v_imp.diff_count,
    'netAmount', v_imp.net_amount, 'grossAmount', v_imp.gross_amount, 'stockAmount', v_imp.stock_amount);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_import_void(p_actor uuid, p_session_id uuid, p_version integer, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.inventory_rotation_sessions%ROWTYPE;
  v_store uuid;
  v_reason text := NULLIF(btrim(p_reason), '');
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以作廢匯入'; END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'invalid|作廢匯入要填原因'; END IF;
  SELECT store_id INTO v_store FROM public.inventory_rotation_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found|找不到這個場次'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_cycle:' || v_store::text, 0));
  SELECT * INTO v_row FROM public.inventory_rotation_sessions WHERE id = p_session_id FOR UPDATE;
  IF v_row.row_version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
  IF v_row.status <> 'counted' OR v_row.source IS DISTINCT FROM 'import' THEN RAISE EXCEPTION 'invalid|只有已匯入的場次可以作廢匯入'; END IF;
  UPDATE public.inventory_rotation_imports SET is_current = false WHERE session_id = p_session_id AND is_current;
  UPDATE public.inventory_rotation_sessions
     SET status = 'planned', source = NULL, order_no = NULL, total_items = NULL, valid_items = NULL, started_at = NULL, ended_at = NULL,
         counted_at = NULL, cycle_id = NULL, reason = v_reason, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
   WHERE id = p_session_id RETURNING row_version INTO v_ver;
  PERFORM public.workspace_inv_rotation_recount(v_row.cycle_id);
  PERFORM public.workspace_inv_rotation_event(p_actor, 'session', p_session_id::text, 'import_void',
    jsonb_build_object('reason', v_reason, 'before', jsonb_build_object('orderNo', v_row.order_no, 'totalItems', v_row.total_items, 'validItems', v_row.valid_items, 'cycleId', v_row.cycle_id)));
  RETURN jsonb_build_object('id', p_session_id, 'status', 'planned', 'version', v_ver);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_milestone_save(p_actor uuid, p_month date, p_min numeric, p_goal numeric, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cur integer;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以設定里程碑'; END IF;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 THEN RAISE EXCEPTION 'invalid|月份格式不正確'; END IF;
  IF p_min IS NULL OR p_goal IS NULL OR p_min NOT BETWEEN 0 AND 100 OR p_goal NOT BETWEEN 0 AND 100 OR p_min > p_goal THEN
    RAISE EXCEPTION 'invalid|百分比要在 0 到 100，且最低標準不可高於目標';
  END IF;
  SELECT row_version INTO v_cur FROM public.inventory_rotation_milestones WHERE month = p_month FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version IS NOT NULL THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    INSERT INTO public.inventory_rotation_milestones (month, min_pct, goal_pct, updated_by) VALUES (p_month, p_min, p_goal, p_actor) ON CONFLICT (month) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    v_ver := 1;
  ELSE
    IF v_cur IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    UPDATE public.inventory_rotation_milestones SET min_pct = p_min, goal_pct = p_goal, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
     WHERE month = p_month RETURNING row_version INTO v_ver;
  END IF;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'milestone', to_char(p_month, 'YYYY-MM'), 'save', jsonb_build_object('min', p_min, 'goal', p_goal));
  RETURN jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'version', v_ver);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_map_import(p_store_code text, p_pages jsonb, p_links jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_store uuid;
  v_pages integer;
  v_links integer;
BEGIN
  IF p_pages IS NULL OR p_links IS NULL OR jsonb_typeof(p_pages) <> 'array' OR jsonb_typeof(p_links) <> 'array' THEN RAISE EXCEPTION 'invalid|儲位圖資料格式不正確'; END IF;
  IF jsonb_array_length(p_pages) = 0 THEN RAISE EXCEPTION 'invalid|沒有圖頁，不處理'; END IF;
  SELECT id INTO v_store FROM public.stores WHERE store_code = p_store_code;
  IF NOT FOUND THEN RETURN jsonb_build_object('storeCode', p_store_code, 'skipped', true); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_map:' || v_store::text, 0));
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_pages) e WHERE jsonb_typeof(e) <> 'object')
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_links) e WHERE jsonb_typeof(e) <> 'object' OR COALESCE(e ->> 'cell', '') = ''
                 OR (e ->> 'matched') IS NULL OR (e ->> 'total') IS NULL OR COALESCE(e ->> 'key', '') = '' OR NOT public.workspace_inv_rotation_key_ok(e ->> 'key')) THEN
    RAISE EXCEPTION 'invalid|儲位圖資料格式不正確';
  END IF;
  DELETE FROM public.inventory_rotation_maps WHERE store_id = v_store;
  DELETE FROM public.inventory_rotation_location_links WHERE store_id = v_store;
  BEGIN
    INSERT INTO public.inventory_rotation_maps (store_id, page_no, title, map_year, source, data)
    SELECT v_store, o.n, o.e ->> 'title', (o.e ->> 'mapYear')::integer, o.e ->> 'source', o.e - 'title' - 'mapYear' - 'source'
      FROM jsonb_array_elements(p_pages) WITH ORDINALITY AS o(e, n);
    GET DIAGNOSTICS v_pages = ROW_COUNT;
    INSERT INTO public.inventory_rotation_location_links (store_id, location_key, cell_code, matched, total)
    SELECT v_store, x.key, x.cell, x.matched, x.total FROM jsonb_to_recordset(p_links) AS x(key text, cell text, matched integer, total integer);
    GET DIAGNOSTICS v_links = ROW_COUNT;
  EXCEPTION
    WHEN unique_violation THEN RAISE EXCEPTION 'invalid|儲位代碼對照重複';
    WHEN data_exception THEN RAISE EXCEPTION 'invalid|儲位圖的數字格式不正確';
  END;
  PERFORM public.workspace_inv_rotation_event(NULL, 'map', p_store_code, 'import', jsonb_build_object('pages', v_pages, 'links', v_links));
  RETURN jsonb_build_object('storeCode', p_store_code, 'pages', v_pages, 'links', v_links);
END;
$function$;

DROP FUNCTION IF EXISTS public.workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer);
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_target_save(p_actor uuid, p_month date, p_outing_days_per_week integer, p_stores_per_day integer, p_min_items integer,
  p_daily_min_items integer, p_daily_goal_items integer, p_close_workdays integer, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cur integer;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以設定目標'; END IF;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 THEN RAISE EXCEPTION 'invalid|生效月份格式不正確'; END IF;
  IF p_outing_days_per_week IS NULL OR p_stores_per_day IS NULL OR p_min_items IS NULL OR p_daily_min_items IS NULL OR p_daily_goal_items IS NULL OR p_close_workdays IS NULL
     OR p_outing_days_per_week NOT BETWEEN 0 AND 7 OR p_stores_per_day NOT BETWEEN 1 AND 10 OR p_min_items < 0 OR p_daily_min_items < 0
     OR p_daily_goal_items < p_daily_min_items OR p_close_workdays NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'invalid|目標數字超出範圍';
  END IF;
  SELECT row_version INTO v_cur FROM public.inventory_rotation_targets WHERE effective_month = p_month FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version IS NOT NULL THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    INSERT INTO public.inventory_rotation_targets (effective_month, outing_days_per_week, stores_per_day, min_items, daily_min_items, daily_goal_items, close_workdays, updated_by)
    VALUES (p_month, p_outing_days_per_week, p_stores_per_day, p_min_items, p_daily_min_items, p_daily_goal_items, p_close_workdays, p_actor) ON CONFLICT (effective_month) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    v_ver := 1;
  ELSE
    IF v_cur IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    UPDATE public.inventory_rotation_targets SET outing_days_per_week = p_outing_days_per_week, stores_per_day = p_stores_per_day, min_items = p_min_items,
           daily_min_items = p_daily_min_items, daily_goal_items = p_daily_goal_items, close_workdays = p_close_workdays, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
     WHERE effective_month = p_month RETURNING row_version INTO v_ver;
  END IF;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'target', to_char(p_month, 'YYYY-MM'), 'save',
    jsonb_build_object('outingDaysPerWeek', p_outing_days_per_week, 'storesPerDay', p_stores_per_day, 'minItems', p_min_items,
      'dailyMinItems', p_daily_min_items, 'dailyGoalItems', p_daily_goal_items, 'closeWorkdays', p_close_workdays));
  RETURN jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'version', v_ver);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_session_change(p_actor uuid, p_id uuid, p_action text, p_version integer, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.inventory_rotation_sessions%ROWTYPE;
  v_data jsonb := COALESCE(p_data, '{}'::jsonb);
  v_today date := public.workspace_inv_rotation_today();
  v_manage boolean;
  v_frozen boolean;
  v_reason text;
  v_status text;
  v_new_date date;
  v_new_id uuid;
  v_order text;
  v_total integer;
  v_valid integer;
  v_closing boolean;
  v_started timestamptz;
  v_ended timestamptz;
  v_late boolean := false;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'plan') THEN RAISE EXCEPTION 'forbidden|您沒有盤點輪盤的排程權限'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('move', 'cancel', 'result', 'closing') THEN RAISE EXCEPTION 'invalid|不支援的動作'; END IF;
  IF jsonb_typeof(v_data) <> 'object' THEN RAISE EXCEPTION 'invalid|資料格式不正確'; END IF;
  SELECT * INTO v_row FROM public.inventory_rotation_sessions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found|找不到這個場次'; END IF;
  PERFORM public.workspace_inv_rotation_need_self(p_actor, v_row.user_id, 'plan');
  v_manage := public.workspace_inv_rotation_can(p_actor, 'manage');
  IF v_row.row_version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
  v_reason := NULLIF(btrim(v_data ->> 'reason'), '');
  v_frozen := v_row.plan_date <= v_today;
  v_status := v_row.status;

  BEGIN
    IF p_action = 'move' THEN
      IF v_row.status <> 'planned' THEN RAISE EXCEPTION 'invalid|只有排定中的場次可以改期'; END IF;
      v_new_date := (v_data ->> 'plan_date')::date;
      IF v_new_date IS NULL OR v_new_date = v_row.plan_date THEN RAISE EXCEPTION 'invalid|請選另一個日期'; END IF;
      IF v_new_date < v_today THEN RAISE EXCEPTION 'invalid|不能改到過去的日期'; END IF;
      IF v_frozen AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|當天或過去的排程改期要填原因'; END IF;
      -- 新日期也要是盤點人員的有效期間（與 session_create 相同）
      IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_members WHERE user_id = v_row.user_id AND is_active AND started_on <= v_new_date AND (ended_on IS NULL OR ended_on >= v_new_date)) THEN
        RAISE EXCEPTION 'invalid|這位員工在該日不是啟用中的盤點人員';
      END IF;
      IF v_frozen THEN
        v_status := 'missed';
        UPDATE public.inventory_rotation_sessions SET status = 'missed', reason = v_reason, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
         WHERE id = p_id RETURNING row_version INTO v_ver;
        INSERT INTO public.inventory_rotation_sessions (store_id, plan_date, user_id, is_same_day_added, note, created_by, updated_by)
        VALUES (v_row.store_id, v_new_date, v_row.user_id, v_new_date = v_today, v_row.note, p_actor, p_actor) RETURNING id INTO v_new_id;
        UPDATE public.inventory_rotation_sessions SET moved_to = v_new_id WHERE id = p_id;
        INSERT INTO public.inventory_rotation_session_slots (session_id, location_key) SELECT v_new_id, location_key FROM public.inventory_rotation_session_slots WHERE session_id = p_id;
        PERFORM public.workspace_inv_rotation_event(p_actor, 'session', v_new_id::text, 'create', jsonb_build_object('movedFrom', p_id, 'planDate', v_new_date));
      ELSE
        UPDATE public.inventory_rotation_sessions SET plan_date = v_new_date, is_same_day_added = (v_new_date = v_today), reason = COALESCE(v_reason, reason),
               row_version = row_version + 1, updated_by = p_actor, updated_at = now()
         WHERE id = p_id RETURNING row_version INTO v_ver;
      END IF;

    ELSIF p_action = 'cancel' THEN
      IF v_row.status <> 'planned' THEN RAISE EXCEPTION 'invalid|只有排定中的場次可以取消'; END IF;
      IF v_frozen AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|當天或過去的排程取消要填原因'; END IF;
      v_status := CASE WHEN v_frozen THEN 'missed' ELSE 'cancelled' END;
      UPDATE public.inventory_rotation_sessions SET status = v_status, reason = v_reason, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
       WHERE id = p_id RETURNING row_version INTO v_ver;

    ELSIF p_action = 'result' THEN
      IF NOT v_manage THEN RAISE EXCEPTION 'forbidden|只有主管可以人工登錄盤點結果，請改用匯入盤點明細表'; END IF;
      IF v_row.status NOT IN ('planned', 'counted') THEN RAISE EXCEPTION 'invalid|這個場次不能登錄結果'; END IF;
      IF v_row.source = 'import' THEN RAISE EXCEPTION 'invalid|已匯入的場次不能再人工登錄'; END IF;
      IF v_row.plan_date > v_today THEN RAISE EXCEPTION 'invalid|還沒到排定日期，不能登錄結果'; END IF;
      IF v_row.status = 'counted' THEN
        v_late := v_today - (v_row.counted_at AT TIME ZONE 'Asia/Taipei')::date > 7;
        IF v_late AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|超過 7 天的更正要填原因'; END IF;
      END IF;
      v_order := NULLIF(btrim(v_data ->> 'order_no'), '');
      v_total := (v_data ->> 'total_items')::integer;
      v_valid := (v_data ->> 'valid_items')::integer;
      IF v_order IS NULL OR v_total IS NULL OR v_valid IS NULL THEN RAISE EXCEPTION 'invalid|請填單號、總項數與有效項數'; END IF;
      IF v_valid < 0 OR v_valid > v_total THEN RAISE EXCEPTION 'invalid|有效項數要介於 0 和總項數之間'; END IF;
      v_closing := COALESCE((v_data ->> 'is_closing')::boolean, v_row.is_closing);
      v_started := COALESCE((v_data ->> 'started_at')::timestamptz, v_row.started_at);
      v_ended := COALESCE((v_data ->> 'ended_at')::timestamptz, v_row.ended_at);
      IF v_started IS NOT NULL AND v_ended IS NOT NULL AND v_ended < v_started THEN RAISE EXCEPTION 'invalid|結束時間不可早於開始時間'; END IF;
      v_status := 'counted';
      UPDATE public.inventory_rotation_sessions
         SET status = 'counted', order_no = v_order, total_items = v_total, valid_items = v_valid, is_closing = v_closing, source = 'manual',
             counted_at = COALESCE(counted_at, now()), started_at = v_started, ended_at = v_ended,
             note = CASE WHEN v_data ? 'note' THEN NULLIF(btrim(v_data ->> 'note'), '') ELSE note END,
             reason = COALESCE(v_reason, reason), row_version = row_version + 1, updated_by = p_actor, updated_at = now()
       WHERE id = p_id RETURNING row_version INTO v_ver;

    ELSE -- closing
      IF NOT v_manage THEN RAISE EXCEPTION 'forbidden|只有主管可以標記收尾場'; END IF;
      IF v_row.status NOT IN ('planned', 'counted') THEN RAISE EXCEPTION 'invalid|這個場次不能標記收尾場'; END IF;
      v_closing := (v_data ->> 'is_closing')::boolean;
      IF v_closing IS NULL THEN RAISE EXCEPTION 'invalid|請指定是否為收尾場'; END IF;
      -- 收尾場會改變有效場次，登錄超過 7 天的一樣要填原因（與更正結果相同）
      IF v_row.status = 'counted' THEN
        v_late := v_today - (v_row.counted_at AT TIME ZONE 'Asia/Taipei')::date > 7;
        IF v_late AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|超過 7 天的更正要填原因'; END IF;
      END IF;
      UPDATE public.inventory_rotation_sessions SET is_closing = v_closing, reason = COALESCE(v_reason, reason), row_version = row_version + 1, updated_by = p_actor, updated_at = now()
       WHERE id = p_id RETURNING row_version INTO v_ver;
    END IF;
  EXCEPTION
    WHEN unique_violation THEN
      IF p_action = 'result' THEN RAISE EXCEPTION 'duplicate|這間門市已經登錄過相同的單號'; END IF;
      RAISE EXCEPTION 'duplicate|這間門市當天已經排過了';
    WHEN data_exception THEN
      RAISE EXCEPTION 'invalid|日期、時間或數字格式不正確';
  END;

  PERFORM public.workspace_inv_rotation_event(p_actor, 'session', p_id::text, p_action,
    jsonb_build_object('data', v_data, 'before', jsonb_build_object('status', v_row.status, 'planDate', v_row.plan_date, 'orderNo', v_row.order_no,
      'totalItems', v_row.total_items, 'validItems', v_row.valid_items, 'isClosing', v_row.is_closing), 'movedTo', v_new_id));
  RETURN jsonb_build_object('id', p_id, 'status', v_status, 'version', v_ver, 'movedTo', v_new_id);
END;
$function$;

-- ================================================================ 6. 函式權限：只授權 service_role
DO $grant$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'workspace\_inv\_rotation\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $grant$;

COMMIT;
