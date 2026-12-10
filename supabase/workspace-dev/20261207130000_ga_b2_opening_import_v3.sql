-- 總務整併第二批 M4「期初建檔 v3」（DEV；對應正式區補丁 115_ga_b2_opening_import_v3.sql；套用腳本 scripts/apply-workspace-ga-b2-opening-import-v3-dev.cjs，加 --rollback 還原；還原檔 20261207130000_ga_b2_opening_import_v3.rollback.sql；計畫 ga-consolidation-batch2-plan.md 第 2.2 節 M4；使用者定稿 D1、D5、D22、D9）。
-- 白話：
--   1. ga_ws_property_opening_import 整支改寫（簽章與回傳格式不變）：不再有「設備分類」「料件分類」。卡號改用品類碼（4 碼）＋取得日期＋當天流水 3 碼，跟 ga_next_card_no 共用流水表 ga_card_no_seq（同品類同日最多 999 張，預檢時算「現有最大值／流水表」並鎖流水列）；
--      新品號 category_id（舊料件分類）寫空，不再用預設分類「期初建檔設備」；舊的 equipment_category_code、part_category_code 欄有填也忽略、不報錯（過渡一版）。品牌／型號／序號必填改看品類旗標（品牌型號本列沒填就看品號；序號對庫存中的卡放寬）。
--   2. 允許 07 設施品類（ga_item_needs_card 已納入 07）；狀態新增 IN_STOCK「庫存中」：庫存位置的卡沒填狀態時預設「庫存中」（才能被需求單選卡出庫），其餘預設「使用中」；庫存中只能放庫存位置，放門市或使用單位回「庫存中的設備卡一定放在庫存位置」。
--   3. ga_ws_import_assets（舊 Excel 匯入）改成全部拒收（設備、設施都不收）：不寫任何資料，每列回「Excel 匯入已停用」白話訊息；不再檢查設施權限。
-- 不動：財產編號（列帳／列管／不編號）規則、批次與冪等、2000 列上限、舊 ga_asset_code_sequences 與舊設備分類表（最後一支 M8 才刪）。
-- 守衛：被替換的函式本文 md5 必須是前一版（107 版／111 版）或本版，否則整支中止、不改任何東西；先備份在 ga_m7m8_function_backups（鍵 ga_b2:<簽章>）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：需要已套用 112（流水表、品類旗標、IN_STOCK）與 113（卡號由品號帶出）。
DO $pre$
BEGIN
  IF to_regclass('public.ga_card_no_seq') IS NULL OR to_regprocedure('public.ga_next_card_no(uuid,date)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 112（ga_b2_foundation）';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name = 'requires_serial_number') THEN
    RAISE EXCEPTION 'Missing prerequisite: 品類必填旗標欄位不存在（112）';
  END IF;
  IF position('IN_STOCK' IN pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'ga_equipment_status_check' AND conrelid = 'public.ga_equipment'::regclass))) = 0 THEN
    RAISE EXCEPTION 'Missing prerequisite: 設備狀態還不允許 IN_STOCK（112）';
  END IF;
  IF to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 113（ga_b2_card_from_part）';
  END IF;
  IF to_regclass('public.ga_item_part_seq') IS NULL OR to_regprocedure('public.ga_assign_part_code(uuid,uuid)') IS NULL OR to_regprocedure('public.ga_property_judge(numeric,numeric,boolean,numeric,numeric,numeric)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 商品主檔基礎線（99）或財產判斷函式不存在';
  END IF;
END $pre$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」或「本版」，否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE v text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)');
  IF v IS NULL OR v NOT IN ('f02654efd316ea5161fa69dbe276a6d9', 'b7260399c35c43530ef6f19c9c25e8f2') THEN RAISE EXCEPTION 'ga_ws_property_opening_import 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_import_assets(jsonb,text,text,boolean)');
  IF v IS NULL OR v NOT IN ('bf9705a97af961975f2401f668553d35', 'c148310de2575b8a4a1bf66bed3b4555') THEN RAISE EXCEPTION 'ga_ws_import_assets 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $guard$;

-- 備份前一版函式定義（只在現行是前一版時備份；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_property_opening_import(jsonb,text,text,boolean)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)') AND md5(replace(p.prosrc, E'\r', '')) IN ('f02654efd316ea5161fa69dbe276a6d9')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_import_assets(jsonb,text,text,boolean)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_import_assets(jsonb,text,text,boolean)') AND md5(replace(p.prosrc, E'\r', '')) IN ('bf9705a97af961975f2401f668553d35')
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ga_ws_property_opening_import(p_rows jsonb, p_file_name text, p_idempotency_key text, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_max_rows CONSTANT integer := 2000;
  c_max_qty CONSTANT integer := 999;
  v_uid uuid := auth.uid();
  v_key text := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_dry boolean := COALESCE(p_dry_run, true);
  v_n integer;
  v_batch uuid := gen_random_uuid();
  v_existing record;
  v_errors jsonb := '[]'::jsonb;
  v_results jsonb := '[]'::jsonb;
  v_ok_eq integer := 0;
  v_committed boolean := false;
  v_has_err boolean;
  v_ledger numeric;
  v_control numeric;
  v_minlife numeric;
  v_x record;
  v_msg text;
  v_prefix text;
  v_max integer;
  v_last integer;
  v_got boolean;
  v_t0 timestamptz;
  v_acnt integer;
  v_detail text;
  v_val text;
  v_rows text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有財產管理權限，不能做期初建檔'); END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '匯入內容格式錯誤'); END IF;
  v_n := jsonb_array_length(p_rows);
  IF v_n = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '沒有可匯入的資料列'); END IF;
  IF v_n > c_max_rows THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '單次最多匯入 2000 列，請分檔'); END IF;
  IF NOT v_dry THEN
    IF v_key IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '缺少防重複識別碼'); END IF;
    -- 同一個識別碼同時送兩次（連按兩下）：不用會被 8 秒語句逾時打斷的阻塞鎖，改成最多等 3 秒，取不到就回 409
    v_t0 := clock_timestamp();
    LOOP
      v_got := pg_try_advisory_xact_lock(hashtextextended('ga_property_import:' || v_key, 0));
      EXIT WHEN v_got OR clock_timestamp() > v_t0 + interval '3 seconds';
      PERFORM pg_sleep(0.2);
    END LOOP;
    IF NOT v_got THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這份檔案正在匯入中，請稍後再確認結果'); END IF;
  END IF;
  -- 預檢帶了識別碼時也先看是否已匯入過（否則已匯入的檔案重新預檢，會因舊財產編號已存在而顯示「舊財產編號重複」）
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM ga_property_import_batches WHERE idempotency_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
        'dry_run', v_dry, 'committed', true, 'already_imported', true, 'batch_id', v_existing.id, 'total', v_existing.total_rows,
        'equipment_count', v_existing.equipment_count, 'errors', '[]'::jsonb, 'rows', '[]'::jsonb));
    END IF;
  END IF;

  v_ledger := ga_wf_num('property_ledger_threshold', 80000);
  v_control := ga_wf_num('property_control_threshold', 20000);
  v_minlife := ga_wf_num('property_ledger_min_life_years', 2);

  BEGIN  -- 外層：有任何錯誤或只是預檢，就整段撤回
    -- 匯入之間序列化（兩份大檔同時匯入時，編號序列不互相卡死）；整批在集合運算內完成，不逐列開子交易
    -- 預檢：取不到鎖就立刻回 409（不排隊，避免被 8 秒語句逾時打斷）；正式寫入：最多等 3 秒再回 409（等待時間不算進整批運算的 8 秒預算太多）
    v_t0 := clock_timestamp();
    LOOP
      v_got := pg_try_advisory_xact_lock(hashtextextended('ga_property_import_all', 0));
      EXIT WHEN v_got OR v_dry OR clock_timestamp() > v_t0 + interval '3 seconds';
      PERFORM pg_sleep(0.2);
    END LOOP;
    IF NOT v_got THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'error', CASE WHEN v_dry THEN '有人正在匯入，請稍後再預檢' ELSE '有人正在匯入，請稍後再按匯入' END);
    END IF;
    DROP TABLE IF EXISTS pg_temp._ga_oi;
    CREATE TEMP TABLE pg_temp._ga_oi (
      idx integer PRIMARY KEY, row_no integer, err text,
      name text, spec text, brand text, model text, serial text,
      qty_t text, acq_t text, gross_t text, net_t text, life_t text,
      qty integer, acq date, gross numeric, net numeric, life numeric,
      part_code text, cat_code text, store_code text, dept_t text, cust_t text, loc_t text,
      status text, class_t text, legacy text, loc_detail text, notes text,
      cat_id uuid, part_id uuid, part_cat uuid, need_part_assign boolean NOT NULL DEFAULT false, new_part boolean NOT NULL DEFAULT false,
      eff_cat uuid, store_id uuid, dept_id uuid, cust_id uuid, loc_id uuid, class text,
      key_no integer, pcode text, part_created boolean NOT NULL DEFAULT false, part_changed boolean NOT NULL DEFAULT false,
      batch uuid NOT NULL DEFAULT gen_random_uuid(), bid uuid NOT NULL DEFAULT gen_random_uuid(),
      ptype text, plife numeric, pclass text, pserial integer, onboarding text, holder text
    ) ON COMMIT DROP;

    -- ===== 1. 讀入每一列（只做字串整理，不查任何資料表）
    INSERT INTO pg_temp._ga_oi (idx, row_no, name, spec, brand, model, serial, qty_t, acq_t, gross_t, net_t, life_t, part_code, cat_code,
                        store_code, dept_t, cust_t, loc_t, status, class_t, legacy, loc_detail, notes)
    SELECT t.ord::integer,
           COALESCE(CASE WHEN x.rn ~ '^[0-9]{1,9}$' THEN x.rn::integer END, t.ord::integer),
           NULLIF(btrim(COALESCE(t.r->>'name', '')), ''), NULLIF(btrim(COALESCE(t.r->>'spec', '')), ''), NULLIF(btrim(COALESCE(t.r->>'brand', '')), ''),
           NULLIF(btrim(COALESCE(t.r->>'model', '')), ''), NULLIF(btrim(COALESCE(t.r->>'serial_number', '')), ''),
           NULLIF(btrim(COALESCE(t.r->>'quantity', '')), ''), NULLIF(btrim(COALESCE(t.r->>'acquired_at', '')), ''),
           NULLIF(btrim(COALESCE(t.r->>'amount_gross', '')), ''), NULLIF(btrim(COALESCE(t.r->>'amount_net', '')), ''), NULLIF(btrim(COALESCE(t.r->>'useful_life_years', '')), ''),
           upper(btrim(COALESCE(t.r->>'part_code', ''))), upper(btrim(COALESCE(t.r->>'item_category_code', ''))),
           btrim(COALESCE(t.r->>'store_code', '')), btrim(COALESCE(t.r->>'department', '')), btrim(COALESCE(t.r->>'custodian', '')), btrim(COALESCE(t.r->>'location', '')),
           COALESCE(NULLIF(upper(btrim(COALESCE(t.r->>'status', ''))), ''), ''),
           NULLIF(btrim(COALESCE(t.r->>'asset_class_code', '')), ''), NULLIF(btrim(COALESCE(t.r->>'legacy_property_no', '')), ''),
           NULLIF(btrim(COALESCE(t.r->>'location_detail', '')), ''), NULLIF(btrim(COALESCE(t.r->>'notes', '')), '')
      FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS t(r, ord), LATERAL (SELECT NULLIF(btrim(COALESCE(t.r->>'row_no', '')), '') AS rn) x;

    -- ===== 2. 逐項檢查（每一項只標記「還沒有錯誤」的列，所以每列只留第一個錯誤，順序與舊版逐列檢查相同）
    UPDATE pg_temp._ga_oi SET err = '請填名稱' WHERE err IS NULL AND name IS NULL;
    UPDATE pg_temp._ga_oi SET qty = CASE WHEN qty_t IS NULL THEN 1 WHEN qty_t ~ '^-?[0-9]{1,9}$' THEN qty_t::integer END WHERE err IS NULL;
    UPDATE pg_temp._ga_oi SET err = '數字或欄位值格式錯誤' WHERE err IS NULL AND qty IS NULL;
    UPDATE pg_temp._ga_oi SET err = format('數量要是 1 到 %s 的整數（同一列的子編碼最多 %s 件）', c_max_qty, c_max_qty) WHERE err IS NULL AND (qty < 1 OR qty > c_max_qty);
    -- 全部列的數量合計（依列序累加；超過上限的那一列起都不能匯入）
    UPDATE pg_temp._ga_oi o SET err = format('全部列的數量合計超過 %s 件，請分檔匯入', c_max_rows)
      FROM (SELECT idx, sum(qty) OVER (ORDER BY idx) AS cs FROM pg_temp._ga_oi WHERE err IS NULL) c
     WHERE o.idx = c.idx AND c.cs > c_max_rows;
    UPDATE pg_temp._ga_oi SET err = '數量大於 1 時序號請留空（序號每件不同，請分列填寫）' WHERE err IS NULL AND qty > 1 AND serial IS NOT NULL;
    UPDATE pg_temp._ga_oi SET err = '請填取得日期（系統要用它產生設備卡號）' WHERE err IS NULL AND acq_t IS NULL;
    UPDATE pg_temp._ga_oi SET acq = CASE WHEN acq_t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        CASE WHEN substr(acq_t, 1, 4)::integer BETWEEN 1900 AND 2099 AND substr(acq_t, 6, 2)::integer BETWEEN 1 AND 12 AND substr(acq_t, 9, 2)::integer >= 1
              AND substr(acq_t, 9, 2)::integer <= CASE substr(acq_t, 6, 2)::integer
                    WHEN 2 THEN CASE WHEN (substr(acq_t, 1, 4)::integer % 4 = 0 AND substr(acq_t, 1, 4)::integer % 100 <> 0) OR substr(acq_t, 1, 4)::integer % 400 = 0 THEN 29 ELSE 28 END
                    WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END
             THEN acq_t::date END END
      WHERE err IS NULL;
    UPDATE pg_temp._ga_oi SET err = '日期格式錯誤（請用 YYYY-MM-DD）' WHERE err IS NULL AND acq IS NULL;
    UPDATE pg_temp._ga_oi SET gross = CASE WHEN gross_t ~ '^-?[0-9]{1,11}(\.[0-9]{1,6})?$' THEN gross_t::numeric END,
                      net = CASE WHEN net_t ~ '^-?[0-9]{1,11}(\.[0-9]{1,6})?$' THEN net_t::numeric END,
                      life = CASE WHEN life_t ~ '^-?[0-9]{1,6}(\.[0-9]{1,6})?$' THEN life_t::numeric END
      WHERE err IS NULL;
    UPDATE pg_temp._ga_oi SET err = '數字或欄位值格式錯誤'
      WHERE err IS NULL AND ((gross_t IS NOT NULL AND gross IS NULL) OR (net_t IS NOT NULL AND net IS NULL) OR (life_t IS NOT NULL AND life IS NULL));
    UPDATE pg_temp._ga_oi SET err = '含稅金額不可為負數' WHERE err IS NULL AND gross < 0;
    UPDATE pg_temp._ga_oi SET err = '未稅金額不可為負數' WHERE err IS NULL AND net < 0;
    UPDATE pg_temp._ga_oi SET err = '未稅金額不可大於含稅金額' WHERE err IS NULL AND gross IS NOT NULL AND net IS NOT NULL AND net > gross;
    UPDATE pg_temp._ga_oi SET err = '耐用年數要在 0 到 99 之間' WHERE err IS NULL AND life IS NOT NULL AND (life < 0 OR life > 99);

    -- 品類
    UPDATE pg_temp._ga_oi o SET cat_id = c.id, err = CASE WHEN NOT c.is_active THEN format('品類「%s」已停用', o.cat_code) END
      FROM ga_item_categories c WHERE o.err IS NULL AND o.cat_code <> '' AND c.code = o.cat_code;
    UPDATE pg_temp._ga_oi SET err = format('找不到品類代碼「%s」（4 碼英文，請對照「代碼對照」分頁）', cat_code) WHERE err IS NULL AND cat_code <> '' AND cat_id IS NULL;

    -- 品號：填了品號 → 找既有料件；沒填 → 用品類＋名稱＋規格＋廠牌＋型號找既有料件，找不到就建立新品號
    UPDATE pg_temp._ga_oi o SET part_id = m.id, part_cat = m.item_category_id
      FROM (SELECT DISTINCT ON (pc) pc, id, item_category_id FROM (
              SELECT x.pc, p.id, p.item_category_id, 1 AS pri FROM (SELECT DISTINCT part_code AS pc FROM pg_temp._ga_oi WHERE err IS NULL AND part_code <> '') x
                JOIN ga_parts p ON p.deleted_at IS NULL AND upper(btrim(p.part_code)) = x.pc
              UNION ALL
              SELECT x.pc, p.id, p.item_category_id, 2 FROM (SELECT DISTINCT part_code AS pc FROM pg_temp._ga_oi WHERE err IS NULL AND part_code <> '') x
                JOIN ga_parts p ON p.deleted_at IS NULL AND upper(btrim(p.legacy_part_code)) = x.pc) u
             ORDER BY pc, pri) m
     WHERE o.err IS NULL AND o.part_code = m.pc;
    UPDATE pg_temp._ga_oi SET err = format('找不到品號「%s」（新品號或舊料號都可以）', part_code) WHERE err IS NULL AND part_code <> '' AND part_id IS NULL;
    UPDATE pg_temp._ga_oi SET err = format('品號「%s」還沒有指定品類，請同時填「品類代碼」，系統會一併改成新品號', part_code) WHERE err IS NULL AND part_code <> '' AND part_cat IS NULL AND cat_id IS NULL;
    UPDATE pg_temp._ga_oi SET need_part_assign = true WHERE err IS NULL AND part_code <> '' AND part_cat IS NULL AND cat_id IS NOT NULL;
    UPDATE pg_temp._ga_oi SET err = format('品號「%s」屬於另一個品類，與「品類代碼」不一致', part_code) WHERE err IS NULL AND part_code <> '' AND part_cat IS NOT NULL AND cat_id IS NOT NULL AND cat_id <> part_cat;
    -- 同一個還沒有品類的品號被多列指定不同品類：以第一列為準
    UPDATE pg_temp._ga_oi o SET err = format('品號「%s」屬於另一個品類，與「品類代碼」不一致', o.part_code)
      FROM (SELECT idx, first_value(cat_id) OVER (PARTITION BY part_id ORDER BY idx) AS first_cat FROM pg_temp._ga_oi WHERE err IS NULL AND need_part_assign) f
     WHERE o.idx = f.idx AND o.cat_id <> f.first_cat;
    UPDATE pg_temp._ga_oi o SET part_id = m.id, part_cat = o.cat_id
      FROM (SELECT DISTINCT ON (o2.idx) o2.idx, p.id
              FROM pg_temp._ga_oi o2 JOIN ga_parts p ON p.deleted_at IS NULL AND p.item_category_id = o2.cat_id AND p.name = o2.name
               AND COALESCE(p.specification, '') = COALESCE(o2.spec, '') AND COALESCE(upper(p.brand), '') = COALESCE(upper(o2.brand), '') AND COALESCE(upper(p.model), '') = COALESCE(upper(o2.model), '')
             WHERE o2.err IS NULL AND o2.part_code = '' AND o2.cat_id IS NOT NULL
             ORDER BY o2.idx, p.created_at) m
     WHERE o.idx = m.idx;
    UPDATE pg_temp._ga_oi SET err = '請填品號，或填品類代碼讓系統建立新品號' WHERE err IS NULL AND part_code = '' AND cat_id IS NULL;
    UPDATE pg_temp._ga_oi SET new_part = true WHERE err IS NULL AND part_code = '' AND part_id IS NULL;
    -- 第二批：新品號不再需要料件分類（category_id 寫空）；舊的「料件分類代碼」欄有填也忽略。
    UPDATE pg_temp._ga_oi SET eff_cat = COALESCE(cat_id, part_cat) WHERE err IS NULL;
    UPDATE pg_temp._ga_oi o SET err = format('這個品類（管理分類 %s）單價未達列管門檻、也不是資訊儲存設備，只做數量管理，不需要建設備卡', c.mgmt_code)
      FROM ga_item_categories c WHERE o.err IS NULL AND c.id = o.eff_cat AND NOT ga_item_needs_card(c.mgmt_code, o.gross, c.is_info_storage, v_control);

    -- 放在哪裡：門市／總部（使用單位＋保管人）／庫存位置，三選一
    UPDATE pg_temp._ga_oi SET err = '填了門市代碼就不要再填使用單位、保管人或庫存位置（門市設備的保管人由系統即時帶現任店長）'
      WHERE err IS NULL AND store_code <> '' AND (dept_t <> '' OR cust_t <> '' OR loc_t <> '');
    UPDATE pg_temp._ga_oi o SET store_id = s.id
      FROM (SELECT DISTINCT ON (upper(store_code)) upper(store_code) AS k, id FROM stores WHERE is_active ORDER BY upper(store_code), id) s
     WHERE o.err IS NULL AND o.store_code <> '' AND upper(o.store_code) = s.k;
    UPDATE pg_temp._ga_oi SET err = format('找不到門市代碼「%s」，或該門市已停用', store_code) WHERE err IS NULL AND store_code <> '' AND store_id IS NULL;
    UPDATE pg_temp._ga_oi SET err = '使用單位與庫存位置只能填一個' WHERE err IS NULL AND store_code = '' AND dept_t <> '' AND loc_t <> '';
    -- 使用單位（代碼、名稱或簡稱，必須剛好符合一個）
    DROP TABLE IF EXISTS pg_temp._ga_oi_dept;
    CREATE TEMP TABLE pg_temp._ga_oi_dept ON COMMIT DROP AS
      SELECT x.t, count(DISTINCT m.id)::integer AS cnt, min(m.id::text)::uuid AS id FROM (SELECT DISTINCT dept_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND store_code = '' AND dept_t <> '') x
        LEFT JOIN (SELECT x2.t, u.id FROM (SELECT DISTINCT dept_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND store_code = '' AND dept_t <> '') x2 JOIN organization_units u ON u.status = 'active' AND upper(u.code) = upper(x2.t)
                   UNION SELECT x2.t, u.id FROM (SELECT DISTINCT dept_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND store_code = '' AND dept_t <> '') x2 JOIN organization_units u ON u.status = 'active' AND u.name = x2.t
                   UNION SELECT x2.t, u.id FROM (SELECT DISTINCT dept_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND store_code = '' AND dept_t <> '') x2 JOIN organization_units u ON u.status = 'active' AND u.short_name = x2.t) m ON m.t = x.t
       GROUP BY x.t;
    UPDATE pg_temp._ga_oi o SET dept_id = CASE WHEN d.cnt = 1 THEN d.id END,
                        err = CASE WHEN d.cnt = 0 THEN format('找不到使用單位「%s」（填組織單位的代碼或名稱）', o.dept_t) WHEN d.cnt > 1 THEN format('使用單位「%s」有多個符合，請改填組織單位代碼', o.dept_t) END
      FROM pg_temp._ga_oi_dept d WHERE o.err IS NULL AND o.store_code = '' AND o.dept_t <> '' AND o.dept_t = d.t;
    DROP TABLE IF EXISTS pg_temp._ga_oi_cust;
    CREATE TEMP TABLE pg_temp._ga_oi_cust ON COMMIT DROP AS
      SELECT x.t, count(DISTINCT m.id)::integer AS cnt, min(m.id::text)::uuid AS id FROM (SELECT DISTINCT cust_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND dept_t <> '' AND cust_t <> '') x
        LEFT JOIN (SELECT x2.t, e.id FROM (SELECT DISTINCT cust_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND dept_t <> '' AND cust_t <> '') x2 JOIN store_employees e ON COALESCE(e.is_active, true) AND upper(e.employee_code) = upper(x2.t)
                   UNION SELECT x2.t, e.id FROM (SELECT DISTINCT cust_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND dept_t <> '' AND cust_t <> '') x2 JOIN store_employees e ON COALESCE(e.is_active, true) AND e.employee_name = x2.t) m ON m.t = x.t
       GROUP BY x.t;
    UPDATE pg_temp._ga_oi o SET cust_id = CASE WHEN d.cnt = 1 THEN d.id END,
                        err = CASE WHEN d.cnt = 0 THEN format('找不到保管人「%s」（填員工編號或姓名）', o.cust_t) WHEN d.cnt > 1 THEN format('保管人「%s」有多位符合，請改填員工編號', o.cust_t) END
      FROM pg_temp._ga_oi_cust d WHERE o.err IS NULL AND o.dept_t <> '' AND o.cust_t <> '' AND o.cust_t = d.t;
    -- 庫存位置
    UPDATE pg_temp._ga_oi SET err = '庫存位置的設備保管人固定是總務，不用填保管人' WHERE err IS NULL AND store_code = '' AND dept_t = '' AND loc_t <> '' AND cust_t <> '';
    DROP TABLE IF EXISTS pg_temp._ga_oi_loc;
    CREATE TEMP TABLE pg_temp._ga_oi_loc ON COMMIT DROP AS
      SELECT x.t, count(DISTINCT m.id)::integer AS cnt, min(m.id::text)::uuid AS id FROM (SELECT DISTINCT loc_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND store_code = '' AND dept_t = '' AND loc_t <> '') x
        LEFT JOIN (SELECT x2.t, l.id FROM (SELECT DISTINCT loc_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND store_code = '' AND dept_t = '' AND loc_t <> '') x2 JOIN ga_inventory_locations l ON l.deleted_at IS NULL AND l.is_active AND upper(l.code) = upper(x2.t)
                   UNION SELECT x2.t, l.id FROM (SELECT DISTINCT loc_t AS t FROM pg_temp._ga_oi WHERE err IS NULL AND store_code = '' AND dept_t = '' AND loc_t <> '') x2 JOIN ga_inventory_locations l ON l.deleted_at IS NULL AND l.is_active AND l.name = x2.t) m ON m.t = x.t
       GROUP BY x.t;
    UPDATE pg_temp._ga_oi o SET loc_id = CASE WHEN d.cnt = 1 THEN d.id END,
                        err = CASE WHEN d.cnt = 0 THEN format('找不到庫存位置「%s」（填位置代碼或名稱）', o.loc_t) WHEN d.cnt > 1 THEN format('庫存位置「%s」有多個符合，請改填位置代碼', o.loc_t) END
      FROM pg_temp._ga_oi_loc d WHERE o.err IS NULL AND o.store_code = '' AND o.dept_t = '' AND o.loc_t <> '' AND o.loc_t = d.t;
    UPDATE pg_temp._ga_oi SET err = '請填門市代碼、使用單位或庫存位置其中一種（設備放在哪裡）' WHERE err IS NULL AND store_code = '' AND dept_t = '' AND loc_t = '';
    UPDATE pg_temp._ga_oi SET holder = CASE WHEN store_id IS NOT NULL THEN 'STORE' WHEN dept_id IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END WHERE err IS NULL;

    -- 第二批：設備卡號與必填旗標都由品類決定（不再有設備分類）；舊的「設備分類代碼」欄有填也忽略。
    -- 狀態沒填：庫存位置的卡預設「庫存中」（IN_STOCK，之後才能由需求單選卡出庫），其餘預設「使用中」。庫存中只能放在庫存位置。
    UPDATE pg_temp._ga_oi SET status = CASE WHEN holder = 'WAREHOUSE' THEN 'IN_STOCK' ELSE 'ACTIVE' END WHERE err IS NULL AND status = '';
    UPDATE pg_temp._ga_oi SET err = '狀態只能是使用中、暫停使用、備品、退役或庫存中' WHERE err IS NULL AND status NOT IN ('ACTIVE', 'TEMPORARILY_STOPPED', 'SPARE', 'RETIRED', 'IN_STOCK');
    UPDATE pg_temp._ga_oi SET err = '庫存中的設備卡一定放在庫存位置，請填庫存位置（門市或使用單位的設備不能是庫存中）' WHERE err IS NULL AND status = 'IN_STOCK' AND holder <> 'WAREHOUSE';
    -- 品牌、型號：本列沒填就看品號；序號：庫存中的卡可以先不填（離開倉庫前要補）。
    UPDATE pg_temp._ga_oi o SET err = '此品類要求填寫品牌（本列或品號要有品牌）' FROM ga_item_categories c
     WHERE o.err IS NULL AND c.id = o.eff_cat AND c.requires_brand AND o.brand IS NULL AND NOT EXISTS (SELECT 1 FROM ga_parts p WHERE p.id = o.part_id AND NULLIF(btrim(p.brand), '') IS NOT NULL);
    UPDATE pg_temp._ga_oi o SET err = '此品類要求填寫型號（本列或品號要有型號）' FROM ga_item_categories c
     WHERE o.err IS NULL AND c.id = o.eff_cat AND c.requires_model AND o.model IS NULL AND NOT EXISTS (SELECT 1 FROM ga_parts p WHERE p.id = o.part_id AND NULLIF(btrim(p.model), '') IS NOT NULL);
    UPDATE pg_temp._ga_oi o SET err = '此品類要求填寫序號（庫存中的卡可以先不填）' FROM ga_item_categories c
     WHERE o.err IS NULL AND c.id = o.eff_cat AND c.requires_serial_number AND o.serial IS NULL AND o.status <> 'IN_STOCK';
    UPDATE pg_temp._ga_oi o SET class = a.code FROM ga_asset_classes a WHERE o.err IS NULL AND o.class_t IS NOT NULL AND a.code = o.class_t AND a.is_active;
    UPDATE pg_temp._ga_oi SET err = format('找不到資產分類碼「%s」（11 到 91）', class_t) WHERE err IS NULL AND class_t IS NOT NULL AND class IS NULL;
    UPDATE pg_temp._ga_oi SET err = '舊財產編號只屬於一件設備，數量大於 1 時請分列填寫' WHERE err IS NULL AND legacy IS NOT NULL AND qty > 1;
    UPDATE pg_temp._ga_oi o SET err = format('舊財產編號「%s」已有設備使用（或同一份檔案重複）', o.legacy)
     WHERE o.err IS NULL AND o.legacy IS NOT NULL AND EXISTS (SELECT 1 FROM ga_equipment e WHERE e.deleted_at IS NULL AND upper(e.legacy_property_no) = upper(o.legacy));

    -- 財產判斷（列帳／列管／不編號）、使用年限、資產分類碼
    UPDATE pg_temp._ga_oi o SET plife = COALESCE(o.life, c.default_useful_life_years), pclass = COALESCE(o.class, c.default_asset_class_code),
                        ptype = ga_property_judge(o.gross, COALESCE(o.life, c.default_useful_life_years), COALESCE(c.is_info_storage, false), v_ledger, v_control, v_minlife),
                        onboarding = CASE WHEN c.label_spec = 'NONE' OR o.store_id IS NULL THEN 'COMPLETED' ELSE 'NEEDS_EQUIPMENT_PHOTO' END
      FROM ga_item_categories c WHERE o.err IS NULL AND c.id = o.eff_cat;
    UPDATE pg_temp._ga_oi SET err = '需要財產編號但沒有資產分類碼，請選擇資產分類碼' WHERE err IS NULL AND ptype <> 'NONE' AND pclass IS NULL;
    UPDATE pg_temp._ga_oi SET err = format('找不到資產分類碼「%s」（11 到 91）', pclass) WHERE err IS NULL AND ptype <> 'NONE' AND NOT EXISTS (SELECT 1 FROM ga_asset_classes a WHERE a.code = pclass);
    -- 同一份檔案內重複的舊財產編號：第一列可以，其後的列不行
    UPDATE pg_temp._ga_oi o SET err = format('舊財產編號「%s」已有設備使用（或同一份檔案重複）', o.legacy)
      FROM (SELECT idx, row_number() OVER (PARTITION BY upper(legacy) ORDER BY idx) AS rn FROM pg_temp._ga_oi WHERE err IS NULL AND legacy IS NOT NULL) d
     WHERE o.idx = d.idx AND d.rn > 1;

    -- ===== 3. 編號容量預檢（品號流水 999、設備卡號流水 999、財產流水 99999）：只讀取並鎖定序號列，超過的列標記錯誤，不寫任何資料
    -- 3a 設備卡號：同一「品類＋取得日期」一天最多 999 張（卡號＝品類碼 4 碼＋日期 8 碼＋流水 3 碼；與 ga_next_card_no 共用流水表 ga_card_no_seq）
    DROP TABLE IF EXISTS pg_temp._ga_oi_a;
    CREATE TEMP TABLE pg_temp._ga_oi_a ON COMMIT DROP AS
      SELECT o.eff_cat AS cat, c.code AS ccode, o.acq, sum(o.qty)::integer AS cnt, 0 AS mx, 0 AS lastv, 1 AS start_no
        FROM pg_temp._ga_oi o JOIN ga_item_categories c ON c.id = o.eff_cat WHERE o.err IS NULL GROUP BY o.eff_cat, c.code, o.acq;
    -- 流水列不存在時 FOR UPDATE 鎖不到東西：先建立（last_value = 0，與「沒有列」語意相同；ga_next_card_no 是 upsert GREATEST(last+1, 現有最大+1)），再鎖，併發取號就會在這一列排隊
    INSERT INTO ga_card_no_seq (item_category_id, acquired_on, last_value)
      SELECT cat, acq, 0 FROM pg_temp._ga_oi_a ORDER BY cat, acq ON CONFLICT (item_category_id, acquired_on) DO NOTHING;
    PERFORM 1 FROM ga_card_no_seq s JOIN pg_temp._ga_oi_a a ON s.item_category_id = a.cat AND s.acquired_on = a.acq
     ORDER BY s.item_category_id, s.acquired_on FOR UPDATE OF s;
    UPDATE pg_temp._ga_oi_a a SET lastv = s.last_value FROM ga_card_no_seq s WHERE s.item_category_id = a.cat AND s.acquired_on = a.acq;
    -- 現有最大流水（含已刪除的卡，避免重用舊卡號；與 ga_next_card_no 相同）
    UPDATE pg_temp._ga_oi_a a SET mx = m.mx
      FROM (SELECT left(e.asset_code, 12) AS pre, max(right(e.asset_code, 3)::integer) AS mx
              FROM ga_equipment e
             WHERE e.asset_code IS NOT NULL AND length(e.asset_code) = 15 AND right(e.asset_code, 3) ~ '^[0-9]{3}$'
               AND left(e.asset_code, 12) IN (SELECT ccode || to_char(acq, 'YYYYMMDD') FROM pg_temp._ga_oi_a)
             GROUP BY 1) m
     WHERE a.ccode || to_char(a.acq, 'YYYYMMDD') = m.pre;
    UPDATE pg_temp._ga_oi_a SET start_no = GREATEST(lastv + 1, mx + 1) WHERE true;
    UPDATE pg_temp._ga_oi o SET err = '同一品類與取得日期的設備卡號流水已達上限 999（同一品類同一天最多 999 張，請分日期或分批）'
      FROM (SELECT o2.idx, sum(o2.qty) OVER (PARTITION BY o2.eff_cat, o2.acq ORDER BY o2.idx) AS cum, a.start_no FROM pg_temp._ga_oi o2 JOIN pg_temp._ga_oi_a a ON a.cat = o2.eff_cat AND a.acq = o2.acq WHERE o2.err IS NULL) c
     WHERE o.idx = c.idx AND c.start_no + c.cum - 1 > 999;
    -- 3b 財產流水碼（列帳／列管 × 資產分類碼）
    DROP TABLE IF EXISTS pg_temp._ga_oi_s;
    CREATE TEMP TABLE pg_temp._ga_oi_s ON COMMIT DROP AS
      SELECT DISTINCT ptype, pclass, 0 AS lastv FROM pg_temp._ga_oi WHERE err IS NULL AND ptype <> 'NONE';
    INSERT INTO ga_property_serials (property_type, asset_class_code, last_value)
      SELECT ptype, pclass, 0 FROM pg_temp._ga_oi_s ORDER BY ptype, pclass ON CONFLICT (property_type, asset_class_code) DO NOTHING;
    PERFORM 1 FROM ga_property_serials s JOIN pg_temp._ga_oi_s a ON s.property_type = a.ptype AND s.asset_class_code = a.pclass ORDER BY s.property_type, s.asset_class_code FOR UPDATE OF s;
    UPDATE pg_temp._ga_oi_s a SET lastv = s.last_value FROM ga_property_serials s WHERE s.property_type = a.ptype AND s.asset_class_code = a.pclass;
    UPDATE pg_temp._ga_oi o SET err = '財產流水碼已達上限 99999'
      FROM (SELECT o2.idx, row_number() OVER (PARTITION BY o2.ptype, o2.pclass ORDER BY o2.idx) AS rn, a.lastv FROM pg_temp._ga_oi o2 JOIN pg_temp._ga_oi_s a ON a.ptype = o2.ptype AND a.pclass = o2.pclass WHERE o2.err IS NULL AND o2.ptype <> 'NONE') c
     WHERE o.idx = c.idx AND c.lastv + c.rn > 99999;
    -- 3c 新品號：每個品類一個序號（流水 3 碼，最多 999）。同品類、同名稱、同規格、同廠牌型號的列共用同一個新品號
    DROP TABLE IF EXISTS pg_temp._ga_oi_k;
    CREATE TEMP TABLE pg_temp._ga_oi_k ON COMMIT DROP AS
      SELECT row_number() OVER (ORDER BY min(idx))::integer AS kno, cat_id, name, spec_k, brand_k, model_k, min(idx) AS first_idx, gen_random_uuid() AS pid,
             row_number() OVER (PARTITION BY cat_id ORDER BY min(idx))::integer AS crank, NULL::integer AS cstart, NULL::integer AS code_no, NULL::text AS pcode
        FROM (SELECT idx, cat_id, name, COALESCE(spec, '') AS spec_k, COALESCE(upper(brand), '') AS brand_k, COALESCE(upper(model), '') AS model_k FROM pg_temp._ga_oi WHERE err IS NULL AND new_part) z
       GROUP BY cat_id, name, spec_k, brand_k, model_k;
    FOR v_x IN SELECT DISTINCT cat_id FROM pg_temp._ga_oi_k ORDER BY cat_id LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('ga_part_code:' || v_x.cat_id::text, 0));
      SELECT mgmt_code || code INTO v_prefix FROM ga_item_categories WHERE id = v_x.cat_id;
      SELECT COALESCE(max(substring(part_code from 7 for 3)::integer), 0) INTO v_max FROM ga_parts WHERE part_code ~ ('^' || v_prefix || '[0-9]{3}$');
      INSERT INTO ga_item_part_seq (item_category_id, last_value) VALUES (v_x.cat_id, 0) ON CONFLICT (item_category_id) DO NOTHING;
      SELECT last_value INTO v_last FROM ga_item_part_seq WHERE item_category_id = v_x.cat_id FOR UPDATE;
      -- 同一個品類若還有「舊品號補品類」的列，寫入時（4a）會先用掉這個品類的流水號，新品號要排在它們後面
      SELECT count(DISTINCT part_id)::integer INTO v_acnt FROM pg_temp._ga_oi WHERE err IS NULL AND need_part_assign AND cat_id = v_x.cat_id;
      UPDATE pg_temp._ga_oi_k SET cstart = GREATEST(COALESCE(v_last, 0) + 1, v_max + 1) + v_acnt WHERE cat_id = v_x.cat_id;
    END LOOP;
    UPDATE pg_temp._ga_oi o SET key_no = k.kno FROM pg_temp._ga_oi_k k
     WHERE o.err IS NULL AND o.new_part AND k.cat_id = o.cat_id AND k.name = o.name AND k.spec_k = COALESCE(o.spec, '') AND k.brand_k = COALESCE(upper(o.brand), '') AND k.model_k = COALESCE(upper(o.model), '');
    UPDATE pg_temp._ga_oi o SET err = format('品類「%s」的新品號流水已達上限 999，請改用既有品號', c.code)
      FROM pg_temp._ga_oi_k k JOIN ga_item_categories c ON c.id = k.cat_id WHERE o.err IS NULL AND o.key_no = k.kno AND k.cstart + k.crank - 1 > 999;

    SELECT EXISTS (SELECT 1 FROM pg_temp._ga_oi WHERE err IS NOT NULL) INTO v_has_err;
    -- ===== 4. 寫入（預檢也真的寫入再整段撤回；正式寫入只有在全部列都沒有錯誤時才做）。全部用集合運算，不逐件呼叫給號函式
    IF (v_dry OR NOT v_has_err) AND EXISTS (SELECT 1 FROM pg_temp._ga_oi WHERE err IS NULL) THEN
      BEGIN
        -- 4a 填了品號但品號還沒有品類：沿用原本的給號函式（很少見，逐個品號處理）
        FOR v_x IN SELECT DISTINCT ON (part_id) idx, part_id, cat_id FROM pg_temp._ga_oi WHERE err IS NULL AND need_part_assign ORDER BY part_id, idx LOOP
          PERFORM ga_assign_part_code(v_x.part_id, v_x.cat_id);
          UPDATE pg_temp._ga_oi SET part_changed = true WHERE idx = v_x.idx;
        END LOOP;
        -- 4a 用掉流水號後，重新依序號表與現有品號算一次起始號（防止與 4a 撞號）
        FOR v_x IN SELECT DISTINCT o.cat_id FROM pg_temp._ga_oi o WHERE o.err IS NULL AND o.need_part_assign AND o.cat_id IN (SELECT cat_id FROM pg_temp._ga_oi_k) ORDER BY o.cat_id LOOP
          SELECT mgmt_code || code INTO v_prefix FROM ga_item_categories WHERE id = v_x.cat_id;
          SELECT COALESCE(max(substring(part_code from 7 for 3)::integer), 0) INTO v_max FROM ga_parts WHERE part_code ~ ('^' || v_prefix || '[0-9]{3}$');
          SELECT last_value INTO v_last FROM ga_item_part_seq WHERE item_category_id = v_x.cat_id;
          UPDATE pg_temp._ga_oi_k SET cstart = GREATEST(COALESCE(v_last, 0) + 1, v_max + 1) WHERE cat_id = v_x.cat_id;
        END LOOP;
        -- 4b 新品號：只留下還有有效列的組，重新排號（避免因為其他檢查被剔除的列造成號碼空洞），建立料件並登錄品號序號
        UPDATE pg_temp._ga_oi_k SET first_idx = NULL WHERE true;
        UPDATE pg_temp._ga_oi_k k SET first_idx = m.mi FROM (SELECT key_no, min(idx) AS mi FROM pg_temp._ga_oi WHERE err IS NULL AND key_no IS NOT NULL GROUP BY key_no) m WHERE m.key_no = k.kno;
        DELETE FROM pg_temp._ga_oi_k WHERE first_idx IS NULL;
        UPDATE pg_temp._ga_oi_k k SET crank = r.rn FROM (SELECT kno, row_number() OVER (PARTITION BY cat_id ORDER BY first_idx)::integer AS rn FROM pg_temp._ga_oi_k) r WHERE k.kno = r.kno;
        UPDATE pg_temp._ga_oi_k k SET code_no = k.cstart + k.crank - 1, pcode = c.mgmt_code || c.code || lpad((k.cstart + k.crank - 1)::text, 3, '0') FROM ga_item_categories c WHERE c.id = k.cat_id;
        INSERT INTO ga_parts (id, name, brand, model, specification, base_unit, part_code, item_category_id, part_code_assigned_at)
          SELECT k.pid, o.name, o.brand, o.model, o.spec, '台', k.pcode, k.cat_id, now() FROM pg_temp._ga_oi_k k JOIN pg_temp._ga_oi o ON o.idx = k.first_idx ORDER BY k.kno;
        INSERT INTO ga_item_part_seq AS s (item_category_id, last_value)
          SELECT cat_id, max(code_no) FROM pg_temp._ga_oi_k GROUP BY cat_id ORDER BY cat_id
          ON CONFLICT (item_category_id) DO UPDATE SET last_value = GREATEST(s.last_value, EXCLUDED.last_value), updated_at = now();
        UPDATE pg_temp._ga_oi o SET part_id = k.pid, pcode = k.pcode, part_created = (o.idx = k.first_idx) FROM pg_temp._ga_oi_k k WHERE o.err IS NULL AND o.key_no = k.kno;
        UPDATE pg_temp._ga_oi o SET pcode = p.part_code FROM ga_parts p WHERE o.err IS NULL AND o.pcode IS NULL AND p.id = o.part_id;
        -- 4c 財產流水碼與批次（同一列＝同一批，共用流水；數量 2 以上每件加 3 碼子編碼）
        UPDATE pg_temp._ga_oi o SET pserial = s.lastv + d.rn
          FROM (SELECT idx, ptype, pclass, row_number() OVER (PARTITION BY ptype, pclass ORDER BY idx)::integer AS rn FROM pg_temp._ga_oi WHERE err IS NULL AND ptype <> 'NONE') d
          JOIN pg_temp._ga_oi_s s ON s.ptype = d.ptype AND s.pclass = d.pclass
         WHERE o.idx = d.idx;
        INSERT INTO ga_property_serials AS s (property_type, asset_class_code, last_value)
          SELECT ptype, pclass, max(pserial) FROM pg_temp._ga_oi WHERE err IS NULL AND ptype <> 'NONE' GROUP BY ptype, pclass ORDER BY ptype, pclass
          ON CONFLICT (property_type, asset_class_code) DO UPDATE SET last_value = GREATEST(s.last_value, EXCLUDED.last_value), updated_at = now();
        INSERT INTO ga_property_batches (id, batch_key_type, batch_key, property_type, asset_class_code, property_serial, batch_qty, sub_used)
          SELECT bid, 'OPENING', batch, ptype, pclass, pserial, qty, qty FROM pg_temp._ga_oi WHERE err IS NULL AND ptype <> 'NONE' ORDER BY idx;
        -- 4d 設備卡號（品類碼＋取得日期＋當天流水 3 碼；流水表 ga_card_no_seq 同步前進）
        UPDATE pg_temp._ga_oi_a a SET cnt = COALESCE(c.cnt, 0)
          FROM pg_temp._ga_oi_a a2 LEFT JOIN (SELECT eff_cat, acq, sum(qty)::integer AS cnt FROM pg_temp._ga_oi WHERE err IS NULL GROUP BY eff_cat, acq) c ON c.eff_cat = a2.cat AND c.acq = a2.acq
         WHERE a.cat = a2.cat AND a.acq = a2.acq;
        INSERT INTO ga_card_no_seq AS s (item_category_id, acquired_on, last_value)
          SELECT cat, acq, start_no + cnt - 1 FROM pg_temp._ga_oi_a WHERE cnt > 0 ORDER BY cat, acq
          ON CONFLICT (item_category_id, acquired_on) DO UPDATE SET last_value = GREATEST(s.last_value, EXCLUDED.last_value), updated_at = now();
        DROP TABLE IF EXISTS pg_temp._ga_oi_p;
        CREATE TEMP TABLE pg_temp._ga_oi_p ON COMMIT DROP AS
          SELECT o.idx, g AS piece, gen_random_uuid() AS id,
                 a.ccode || to_char(o.acq, 'YYYYMMDD') || lpad((a.start_no + row_number() OVER (PARTITION BY o.eff_cat, o.acq ORDER BY o.idx, g) - 1)::text, 3, '0') AS asset_code,
                 CASE WHEN o.ptype <> 'NONE' THEN ga_property_no_format(o.ptype, o.pclass, o.pserial, CASE WHEN o.qty >= 2 THEN g END) END AS property_no,
                 CASE WHEN o.ptype <> 'NONE' AND o.qty >= 2 THEN g END AS psub
            FROM pg_temp._ga_oi o JOIN pg_temp._ga_oi_a a ON a.cat = o.eff_cat AND a.acq = o.acq CROSS JOIN LATERAL generate_series(1, o.qty) g
           WHERE o.err IS NULL;
        -- 4e 設備（每件一筆）與財產事件
        INSERT INTO ga_equipment (id, store_id, name, brand, model, serial_number, status, purchased_at, purchase_amount, part_id,
                                  acquisition_amount_gross, acquisition_amount_net, useful_life_years, asset_class_code, legacy_property_no,
                                  use_department_id, custodian_employee_id, inventory_location_id, location_detail, notes, specs, onboarding_status,
                                  asset_code, property_type, property_no, property_serial, property_sub, property_batch_id)
          SELECT p.id, o.store_id, o.name, o.brand, o.model, o.serial, o.status, o.acq, o.net, o.part_id,
                 o.gross, o.net, o.plife, o.pclass, o.legacy,
                 o.dept_id, o.cust_id, o.loc_id, o.loc_detail, o.notes,
                 jsonb_strip_nulls(jsonb_build_object('property_import_batch_id', v_batch, 'spec_text', o.spec)), o.onboarding,
                 p.asset_code, o.ptype, p.property_no, o.pserial, p.psub, CASE WHEN o.ptype <> 'NONE' THEN o.bid END
            FROM pg_temp._ga_oi_p p JOIN pg_temp._ga_oi o ON o.idx = p.idx ORDER BY p.idx, p.piece;
        INSERT INTO ga_property_events (equipment_id, event_type, to_value, new_property_no, reason, payload)
          SELECT p.id, 'PROPERTY_NO_ISSUED', o.ptype, p.property_no, '系統產生', jsonb_build_object('batch_key_type', 'OPENING', 'batch_key', o.batch)
            FROM pg_temp._ga_oi_p p JOIN pg_temp._ga_oi o ON o.idx = p.idx WHERE p.property_no IS NOT NULL ORDER BY p.idx, p.piece;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('row_no', o.row_no, 'name', o.name, 'quantity', o.qty, 'part_code', o.pcode,
                 'part_created', o.part_created, 'part_changed', o.part_changed, 'property_type', o.ptype, 'first_property_no', x.fp, 'last_property_no', x.lp,
                 'first_asset_code', x.fa, 'last_asset_code', x.la, 'holder_kind', o.holder) ORDER BY o.idx), '[]'::jsonb)
          INTO v_results
          FROM pg_temp._ga_oi o JOIN (SELECT idx, min(property_no) AS fp, max(property_no) AS lp, min(asset_code) AS fa, max(asset_code) AS la FROM pg_temp._ga_oi_p GROUP BY idx) x ON x.idx = o.idx
         WHERE o.err IS NULL;
      EXCEPTION WHEN OTHERS THEN
        -- 整批 INSERT 失敗：盡量從錯誤細節（Key (...)=(值)）對回列號，對不到就請使用者重新預檢
        GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
        v_val := substring(COALESCE(v_detail, '') from '\)=\((.*)\)');
        SELECT string_agg(row_no::text, '、' ORDER BY idx) INTO v_rows
          FROM (SELECT idx, row_no FROM pg_temp._ga_oi WHERE err IS NULL AND v_val IS NOT NULL AND (upper(legacy) = upper(v_val) OR serial = v_val OR name = v_val) ORDER BY idx LIMIT 5) z;
        v_msg := CASE
          WHEN SQLSTATE = '23505' THEN '編號重複：舊財產編號、設備卡號或品號已存在（可能剛好有人同時在建檔）' || COALESCE('，可能是第 ' || v_rows || ' 列', '') || '，請重新預檢一次'
          WHEN SQLERRM ~ '[一-鿿]' THEN regexp_replace(SQLERRM, '^[A-Z0-9_]+:\s*', '') || COALESCE('（可能是第 ' || v_rows || ' 列）', '')
          ELSE '建立設備時資料不符合規則（' || SQLSTATE || '）' || COALESCE('，可能是第 ' || v_rows || ' 列', '') || '，請重新預檢；若仍失敗請聯絡系統管理員' END;
        RETURN jsonb_build_object('ok', false, 'status', CASE WHEN v_msg ~ '[一-鿿]' THEN 400 ELSE 500 END, 'error', v_msg);
      END;
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('row_no', row_no, 'error', err) ORDER BY idx), '[]'::jsonb) INTO v_errors FROM pg_temp._ga_oi WHERE err IS NOT NULL;
    SELECT COALESCE(sum(qty), 0)::integer INTO v_ok_eq FROM pg_temp._ga_oi WHERE err IS NULL;
    IF v_dry OR jsonb_array_length(v_errors) > 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'P0A01', MESSAGE = 'ga_property_import_rollback';
    END IF;
    INSERT INTO ga_property_import_batches (id, idempotency_key, file_name, total_rows, equipment_count, created_by, created_by_name)
    VALUES (v_batch, v_key, left(COALESCE(p_file_name, ''), 200), v_n, v_ok_eq, v_uid, ga_ws_actor_name(v_uid));
    v_committed := true;
  EXCEPTION WHEN SQLSTATE 'P0A01' THEN
    v_committed := false;
  END;

  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'dry_run', v_dry, 'committed', v_committed, 'already_imported', false,
    'batch_id', CASE WHEN v_committed THEN v_batch END, 'total', v_n, 'equipment_count', v_ok_eq, 'errors', v_errors, 'rows', v_results));
END
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_import_assets(p_rows jsonb, p_file_name text, p_idempotency_key text, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_n integer;
  v_errors jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '匯入內容格式錯誤'); END IF;
  v_n := jsonb_array_length(p_rows);
  IF v_n = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '沒有可匯入的資料列'); END IF;
  IF v_n > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '單次最多匯入 500 列，請分檔'); END IF;
  -- 第二批 M4：舊 Excel 匯入整個停用（設備、設施都不收）。設施已併入商品主檔的管理分類 07，設備與設施一律用「期初建檔」匯入或單筆新增。
  -- 不寫任何資料；每列回報同一句白話訊息，畫面照舊顯示逐列錯誤。
  SELECT COALESCE(jsonb_agg(jsonb_build_object('row_no', COALESCE(CASE WHEN x.r->>'row_no' ~ '^[0-9]{1,9}$' THEN (x.r->>'row_no')::integer END, x.ord::integer),
           'error', 'Excel 匯入已停用：設備與設施請改用「期初建檔」匯入（商品與財產 → 期初建檔），設施的品類在管理分類 07') ORDER BY x.ord), '[]'::jsonb)
    INTO v_errors FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS x(r, ord);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'dry_run', COALESCE(p_dry_run, true), 'committed', false, 'already_imported', false, 'batch_id', NULL, 'total', v_n,
    'equipment_count', 0, 'facility_count', 0, 'store_count', 0, 'errors', v_errors, 'rows', '[]'::jsonb));
END;
$function$;

COMMIT;
