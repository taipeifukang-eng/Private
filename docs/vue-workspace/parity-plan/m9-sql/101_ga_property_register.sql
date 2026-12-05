-- M9 正式區補丁 101：總務庶務 B 線「期初建檔與財產目錄」資料庫部分（DEV 已實跑：supabase/workspace-dev/20261204120000_ga_property_register.sql；正式區尚未套用，等使用者同意）。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md 第 5 節（2026-12-04 定案）。
-- 白話：
--   1. 期初建檔匯入批次表（防重複送出）。
--   2. 預設料件分類「期初建檔設備」（期初建檔自動建新品號時放的分類；已存在就不動）。
--   3. 期初建檔整批預檢＋整批寫入函式 ga_ws_property_opening_import：用同一套規則給品號、設備卡號（沿用既有觸發器）與財產編號；同一列數量 n 為同一批（n>=2 加子編碼）；有錯整批不寫。
--   4. 修改「草稿」設備建檔欄位的函式 ga_ws_property_register_update（已建檔確認的件不能改）。
-- 前置：必須先套用 99_ga_item_master_foundation.sql。不動：ga_equipment.asset_code 產生規則、ga_asset_code_sequences、ga_next_equipment_asset_code、ga_ws_po_receive、ga_ws_po_dispatch，也不改任何既有觸發器。
-- 不新增權限碼（沿用 99 的 general_affairs.property.manage／property.view）；正式區要給會計 property.view、給總務 property.manage，請在權限勾選頁授權。
-- 可重複執行。還原：101_ga_property_register.rollback.sql。驗證（唯讀）：101_ga_property_register.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：缺任何一個依賴就中止，不改任何東西。
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ga_property_batches','ga_property_events','ga_item_categories','ga_asset_classes','ga_part_categories','ga_parts','ga_equipment','ga_equipment_categories','ga_inventory_locations','organization_units','store_employees','stores','profiles'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少資料表 %，請先套用 99_ga_item_master_foundation.sql 與前面的補丁', t; END IF;
  END LOOP;
  IF to_regprocedure('public.ga_assign_equipment_property(uuid,text,uuid,integer,numeric,numeric,text,text)') IS NULL
     OR to_regprocedure('public.ga_assign_part_code(uuid,uuid)') IS NULL OR to_regprocedure('public.ga_item_needs_card(text,numeric,boolean)') IS NULL
     OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL OR to_regproc('public.current_user_has_permission') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少必要函式（請先套用 99_ga_item_master_foundation.sql）';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE code = 'general_affairs.property.manage') THEN RAISE EXCEPTION '前置檢查失敗：缺少權限碼 general_affairs.property.manage（請先套用 99）'; END IF;
END $$;

-- ===================================================================== 1. 匯入批次
CREATE TABLE IF NOT EXISTS public.ga_property_import_batches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL,
  file_name       text,
  total_rows      integer NOT NULL,
  equipment_count integer NOT NULL DEFAULT 0,
  created_by      uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_property_import_batches_key UNIQUE (idempotency_key)
);
ALTER TABLE public.ga_property_import_batches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ga_property_import_batches_read ON public.ga_property_import_batches;
CREATE POLICY ga_property_import_batches_read ON public.ga_property_import_batches FOR SELECT TO authenticated USING (public.current_user_has_permission('general_affairs.property.manage'));
REVOKE ALL ON public.ga_property_import_batches FROM PUBLIC, anon;
GRANT SELECT ON public.ga_property_import_batches TO authenticated;
GRANT ALL ON public.ga_property_import_batches TO service_role;

-- ===================================================================== 2. 預設料件分類（期初建檔自動建新品號時使用）
INSERT INTO public.ga_part_categories (name, code, description, default_base_unit, sort_order)
SELECT '期初建檔設備', 'OPENING-EQUIP', '期初建檔匯入自動建立的料件預設放這個分類，之後可在料件管理改分類', '台', 900
WHERE NOT EXISTS (SELECT 1 FROM public.ga_part_categories WHERE code = 'OPENING-EQUIP');

-- ===================================================================== 3. 期初建檔匯入
-- p_rows：陣列，每列 {row_no, part_code, item_category_code, part_category_code, name, spec, brand, model, serial_number, acquired_at, amount_gross, amount_net,
--   quantity, asset_class_code, useful_life_years, equipment_category_code, store_code, department, custodian, location, location_detail, legacy_property_no, status, notes}。
--   日期、數字由伺服端先轉成標準格式。最多 300 列、全部數量合計最多 300 件（使用者身分的語句逾時 8 秒；實測每件約 11 毫秒，預檢與寫入各跑一次）。
-- p_dry_run = true：預檢（不留下任何資料，回傳每列預計的品號、判斷結果與財產編號範圍）；false：全部通過才寫入並登錄批次。
-- 回傳 {ok,status,data:{dry_run,committed,already_imported,batch_id,total,equipment_count,errors:[{row_no,error}],rows:[...]}}。
CREATE OR REPLACE FUNCTION public.ga_ws_property_opening_import(p_rows jsonb, p_file_name text, p_idempotency_key text, p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_key text := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_n integer;
  v_batch uuid := gen_random_uuid();
  v_existing record;
  r jsonb;
  v_idx integer := 0;
  v_row_no integer;
  v_errors jsonb := '[]'::jsonb;
  v_results jsonb := '[]'::jsonb;
  v_total_eq integer := 0;
  v_ok_eq integer := 0;
  v_committed boolean := false;
  v_msg text;
  -- 單列
  v_name text; v_spec text; v_brand text; v_model text; v_serial text;
  v_qty integer; v_date date; v_gross numeric; v_net numeric; v_life numeric;
  v_part ga_parts%ROWTYPE; v_new_part uuid; v_cat ga_item_categories%ROWTYPE; v_part_created boolean; v_part_changed boolean;
  v_part_code text; v_cat_code text; v_pcat_code text; v_pcat_id uuid;
  v_store uuid; v_dept uuid; v_cust uuid; v_loc uuid;
  v_store_code text; v_dept_text text; v_cust_text text; v_loc_text text;
  v_eqcat uuid; v_eqcat_code text; v_status text; v_class text; v_legacy text; v_cnt integer;
  v_row_batch uuid;
  v_i integer; v_id uuid; v_assign jsonb;
  v_first_no text; v_last_no text; v_first_code text; v_last_code text; v_type text; v_code text;
  v_onboarding text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有財產管理權限，不能做期初建檔'); END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '匯入內容格式錯誤'); END IF;
  v_n := jsonb_array_length(p_rows);
  IF v_n = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '沒有可匯入的資料列'); END IF;
  IF v_n > 300 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '單次最多匯入 300 列，請分檔'); END IF;
  IF NOT COALESCE(p_dry_run, true) THEN
    IF v_key IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '缺少防重複識別碼'); END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ga_property_import:' || v_key, 0));
  END IF;
  -- 預檢帶了識別碼時也先看是否已匯入過（否則已匯入的檔案重新預檢，會因舊財產編號已存在而顯示「舊財產編號重複」）
  IF v_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM ga_property_import_batches WHERE idempotency_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
        'dry_run', COALESCE(p_dry_run, true), 'committed', true, 'already_imported', true, 'batch_id', v_existing.id, 'total', v_existing.total_rows,
        'equipment_count', v_existing.equipment_count, 'errors', '[]'::jsonb, 'rows', '[]'::jsonb));
    END IF;
  END IF;

  BEGIN  -- 外層：有任何錯誤或只是預檢，就整段撤回
    FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
      v_idx := v_idx + 1;
      v_row_no := COALESCE(NULLIF(r->>'row_no', '')::integer, v_idx);
      BEGIN  -- 每列各自一個子交易，錯誤只記錄不中斷（最後整批撤回）
        v_part_created := false; v_part_changed := false; v_part := NULL; v_cat := NULL;
        v_store := NULL; v_dept := NULL; v_cust := NULL; v_loc := NULL; v_eqcat := NULL;
        v_name := NULLIF(btrim(COALESCE(r->>'name', '')), '');
        IF v_name IS NULL THEN RAISE EXCEPTION '請填名稱'; END IF;
        v_spec := NULLIF(btrim(COALESCE(r->>'spec', '')), '');
        v_brand := NULLIF(btrim(COALESCE(r->>'brand', '')), '');
        v_model := NULLIF(btrim(COALESCE(r->>'model', '')), '');
        v_serial := NULLIF(btrim(COALESCE(r->>'serial_number', '')), '');
        v_qty := COALESCE(NULLIF(btrim(COALESCE(r->>'quantity', '')), '')::integer, 1);
        IF v_qty < 1 OR v_qty > 300 THEN RAISE EXCEPTION '數量要是 1 到 300 的整數'; END IF;
        v_total_eq := v_total_eq + v_qty;
        IF v_total_eq > 300 THEN RAISE EXCEPTION '全部列的數量合計超過 300 件，請分檔匯入'; END IF;
        IF v_qty > 1 AND v_serial IS NOT NULL THEN RAISE EXCEPTION '數量大於 1 時序號請留空（序號每件不同，請分列填寫）'; END IF;
        IF NULLIF(btrim(COALESCE(r->>'acquired_at', '')), '') IS NULL THEN RAISE EXCEPTION '請填取得日期（系統要用它產生設備卡號）'; END IF;
        v_date := (r->>'acquired_at')::date;
        v_gross := NULLIF(btrim(COALESCE(r->>'amount_gross', '')), '')::numeric;
        v_net := NULLIF(btrim(COALESCE(r->>'amount_net', '')), '')::numeric;
        v_life := NULLIF(btrim(COALESCE(r->>'useful_life_years', '')), '')::numeric;
        IF v_gross IS NOT NULL AND v_gross < 0 THEN RAISE EXCEPTION '含稅金額不可為負數'; END IF;
        IF v_net IS NOT NULL AND v_net < 0 THEN RAISE EXCEPTION '未稅金額不可為負數'; END IF;
        IF v_gross IS NOT NULL AND v_net IS NOT NULL AND v_net > v_gross THEN RAISE EXCEPTION '未稅金額不可大於含稅金額'; END IF;
        IF v_life IS NOT NULL AND (v_life < 0 OR v_life > 99) THEN RAISE EXCEPTION '耐用年數要在 0 到 99 之間'; END IF;

        -- 品號與品類
        v_part_code := upper(btrim(COALESCE(r->>'part_code', '')));
        v_cat_code := upper(btrim(COALESCE(r->>'item_category_code', '')));
        IF v_cat_code <> '' THEN
          SELECT * INTO v_cat FROM ga_item_categories WHERE code = v_cat_code;
          IF NOT FOUND THEN RAISE EXCEPTION '找不到品類代碼「%」（4 碼英文，請對照「代碼對照」分頁）', v_cat_code; END IF;
          IF NOT v_cat.is_active THEN RAISE EXCEPTION '品類「%」已停用', v_cat_code; END IF;
        END IF;
        IF v_part_code <> '' THEN
          SELECT * INTO v_part FROM ga_parts WHERE deleted_at IS NULL AND (upper(btrim(part_code)) = v_part_code OR upper(btrim(legacy_part_code)) = v_part_code)
           ORDER BY (upper(btrim(part_code)) = v_part_code) DESC LIMIT 1;
          IF NOT FOUND THEN RAISE EXCEPTION '找不到品號「%」（新品號或舊料號都可以）', v_part_code; END IF;
          IF v_part.item_category_id IS NULL THEN
            IF v_cat.id IS NULL THEN RAISE EXCEPTION '品號「%」還沒有指定品類，請同時填「品類代碼」，系統會一併改成新品號', v_part_code; END IF;
            PERFORM ga_assign_part_code(v_part.id, v_cat.id);
            SELECT * INTO v_part FROM ga_parts WHERE id = v_part.id;
            v_part_changed := true;
          ELSIF v_cat.id IS NOT NULL AND v_cat.id <> v_part.item_category_id THEN
            RAISE EXCEPTION '品號「%」屬於另一個品類，與「品類代碼」不一致', v_part_code;
          END IF;
        ELSIF v_cat.id IS NOT NULL THEN
          SELECT * INTO v_part FROM ga_parts
           WHERE deleted_at IS NULL AND item_category_id = v_cat.id AND name = v_name
             AND COALESCE(specification, '') = COALESCE(v_spec, '') AND COALESCE(upper(brand), '') = COALESCE(upper(v_brand), '') AND COALESCE(upper(model), '') = COALESCE(upper(v_model), '')
           ORDER BY created_at LIMIT 1;
          IF NOT FOUND THEN
            v_pcat_code := upper(btrim(COALESCE(r->>'part_category_code', '')));
            IF v_pcat_code <> '' THEN
              SELECT id INTO v_pcat_id FROM ga_part_categories WHERE upper(code) = v_pcat_code AND deleted_at IS NULL AND is_active;
              IF v_pcat_id IS NULL THEN RAISE EXCEPTION '找不到料件分類代碼「%」', v_pcat_code; END IF;
            ELSE
              SELECT id INTO v_pcat_id FROM ga_part_categories WHERE code = 'OPENING-EQUIP' AND deleted_at IS NULL AND is_active;
              IF v_pcat_id IS NULL THEN RAISE EXCEPTION '系統沒有預設的料件分類，請在「料件分類代碼」欄填一個啟用中的料件分類'; END IF;
            END IF;
            INSERT INTO ga_parts (category_id, name, brand, model, specification, base_unit)
            VALUES (v_pcat_id, v_name, v_brand, v_model, v_spec, '台') RETURNING id INTO v_new_part;
            PERFORM ga_assign_part_code(v_new_part, v_cat.id);
            SELECT * INTO v_part FROM ga_parts WHERE id = v_new_part;
            v_part_created := true;
          END IF;
        ELSE
          RAISE EXCEPTION '請填品號，或填品類代碼讓系統建立新品號';
        END IF;
        IF v_cat.id IS NULL THEN SELECT * INTO v_cat FROM ga_item_categories WHERE id = v_part.item_category_id; END IF;
        IF NOT ga_item_needs_card(v_cat.mgmt_code, v_gross, v_cat.is_info_storage) THEN
          RAISE EXCEPTION '這個品類（管理分類 %）單價未達列管門檻、也不是資訊儲存設備，只做數量管理，不需要建設備卡', v_cat.mgmt_code;
        END IF;

        -- 放在哪裡：門市／總部（使用單位＋保管人）／庫存位置，三選一
        v_store_code := btrim(COALESCE(r->>'store_code', ''));
        v_dept_text := btrim(COALESCE(r->>'department', ''));
        v_cust_text := btrim(COALESCE(r->>'custodian', ''));
        v_loc_text := btrim(COALESCE(r->>'location', ''));
        IF v_store_code <> '' THEN
          IF v_dept_text <> '' OR v_cust_text <> '' OR v_loc_text <> '' THEN
            RAISE EXCEPTION '填了門市代碼就不要再填使用單位、保管人或庫存位置（門市設備的保管人由系統即時帶現任店長）';
          END IF;
          SELECT id INTO v_store FROM stores WHERE upper(store_code) = upper(v_store_code) AND is_active;
          IF v_store IS NULL THEN RAISE EXCEPTION '找不到門市代碼「%」，或該門市已停用', v_store_code; END IF;
        ELSIF v_dept_text <> '' THEN
          IF v_loc_text <> '' THEN RAISE EXCEPTION '使用單位與庫存位置只能填一個'; END IF;
          SELECT count(*), min(id::text)::uuid INTO v_cnt, v_dept FROM organization_units WHERE status = 'active' AND (upper(code) = upper(v_dept_text) OR name = v_dept_text OR short_name = v_dept_text);
          IF v_cnt = 0 THEN RAISE EXCEPTION '找不到使用單位「%」（填組織單位的代碼或名稱）', v_dept_text; END IF;
          IF v_cnt > 1 THEN RAISE EXCEPTION '使用單位「%」有多個符合，請改填組織單位代碼', v_dept_text; END IF;
          IF v_cust_text <> '' THEN
            SELECT count(*), min(id::text)::uuid INTO v_cnt, v_cust FROM store_employees WHERE COALESCE(is_active, true) AND (upper(employee_code) = upper(v_cust_text) OR employee_name = v_cust_text);
            IF v_cnt = 0 THEN RAISE EXCEPTION '找不到保管人「%」（填員工編號或姓名）', v_cust_text; END IF;
            IF v_cnt > 1 THEN RAISE EXCEPTION '保管人「%」有多位符合，請改填員工編號', v_cust_text; END IF;
          END IF;
        ELSIF v_loc_text <> '' THEN
          IF v_cust_text <> '' THEN RAISE EXCEPTION '庫存位置的設備保管人固定是總務，不用填保管人'; END IF;
          SELECT count(*), min(id::text)::uuid INTO v_cnt, v_loc FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active AND (upper(code) = upper(v_loc_text) OR name = v_loc_text);
          IF v_cnt = 0 THEN RAISE EXCEPTION '找不到庫存位置「%」（填位置代碼或名稱）', v_loc_text; END IF;
          IF v_cnt > 1 THEN RAISE EXCEPTION '庫存位置「%」有多個符合，請改填位置代碼', v_loc_text; END IF;
        ELSE
          RAISE EXCEPTION '請填門市代碼、使用單位或庫存位置其中一種（設備放在哪裡）';
        END IF;
        IF v_cust_text <> '' AND v_dept_text = '' THEN RAISE EXCEPTION '保管人要搭配使用單位一起填'; END IF;

        -- 設備分類（既有設備分類樹，用來產生設備卡號）：優先用填的，否則用料件綁定的設備範本分類
        v_eqcat_code := upper(btrim(COALESCE(r->>'equipment_category_code', '')));
        IF v_eqcat_code <> '' THEN
          SELECT id INTO v_eqcat FROM ga_equipment_categories WHERE upper(code) = v_eqcat_code AND deleted_at IS NULL AND is_active;
          IF v_eqcat IS NULL THEN RAISE EXCEPTION '找不到設備分類代碼「%」（須為啟用中的設備分類）', v_eqcat_code; END IF;
        ELSIF v_part.equipment_template_id IS NOT NULL THEN
          SELECT category_id INTO v_eqcat FROM ga_equipment_templates WHERE id = v_part.equipment_template_id AND deleted_at IS NULL;
        END IF;
        IF v_eqcat IS NULL THEN RAISE EXCEPTION '請填設備分類代碼（用來產生設備卡號，見「代碼對照」分頁）'; END IF;

        v_status := COALESCE(NULLIF(btrim(COALESCE(r->>'status', '')), ''), 'ACTIVE');
        IF v_status NOT IN ('ACTIVE', 'TEMPORARILY_STOPPED', 'SPARE', 'RETIRED') THEN RAISE EXCEPTION '狀態只能是使用中、暫停使用、備品或退役'; END IF;
        v_class := NULLIF(btrim(COALESCE(r->>'asset_class_code', '')), '');
        IF v_class IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ga_asset_classes WHERE code = v_class AND is_active) THEN RAISE EXCEPTION '找不到資產分類碼「%」（11 到 91）', v_class; END IF;
        v_legacy := NULLIF(btrim(COALESCE(r->>'legacy_property_no', '')), '');
        IF v_legacy IS NOT NULL THEN
          IF v_qty > 1 THEN RAISE EXCEPTION '舊財產編號只屬於一件設備，數量大於 1 時請分列填寫'; END IF;
          IF EXISTS (SELECT 1 FROM ga_equipment WHERE deleted_at IS NULL AND upper(legacy_property_no) = upper(v_legacy)) THEN
            RAISE EXCEPTION '舊財產編號「%」已有設備使用（或同一份檔案重複）', v_legacy;
          END IF;
        END IF;
        -- 不需貼標的品類（存放處標籤）與沒有門市的設備（沒有店長可上傳照片）不進貼標待辦
        v_onboarding := CASE WHEN v_cat.label_spec = 'NONE' OR v_store IS NULL THEN 'COMPLETED' ELSE 'NEEDS_EQUIPMENT_PHOTO' END;

        v_row_batch := gen_random_uuid();
        v_first_no := NULL; v_last_no := NULL; v_first_code := NULL; v_last_code := NULL; v_type := 'NONE';
        FOR v_i IN 1..v_qty LOOP
          INSERT INTO ga_equipment (store_id, category_id, name, brand, model, serial_number, status, purchased_at, purchase_amount,
                                    part_id, acquisition_amount_gross, acquisition_amount_net, useful_life_years, asset_class_code, legacy_property_no,
                                    use_department_id, custodian_employee_id, inventory_location_id, location_detail, notes, specs, onboarding_status)
          VALUES (v_store, v_eqcat, v_name, v_brand, v_model, v_serial, v_status, v_date, v_net,
                  v_part.id, v_gross, v_net, v_life, v_class, v_legacy,
                  v_dept, v_cust, v_loc, NULLIF(btrim(COALESCE(r->>'location_detail', '')), ''), NULLIF(btrim(COALESCE(r->>'notes', '')), ''),
                  jsonb_strip_nulls(jsonb_build_object('property_import_batch_id', v_batch, 'spec_text', v_spec)), v_onboarding)
          RETURNING id, asset_code INTO v_id, v_code;
          v_assign := ga_assign_equipment_property(v_id, 'OPENING', v_row_batch, v_qty, v_gross, v_life, v_class, NULL);
          v_type := COALESCE(v_assign->>'property_type', 'NONE');
          IF v_i = 1 THEN v_first_no := v_assign->>'property_no'; v_first_code := v_code; END IF;
          v_last_no := v_assign->>'property_no'; v_last_code := v_code;
        END LOOP;
        v_results := v_results || jsonb_build_object('row_no', v_row_no, 'name', v_name, 'quantity', v_qty, 'part_code', v_part.part_code,
          'part_created', v_part_created, 'part_changed', v_part_changed, 'property_type', v_type, 'first_property_no', v_first_no, 'last_property_no', v_last_no,
          'first_asset_code', v_first_code, 'last_asset_code', v_last_code, 'holder_kind', CASE WHEN v_store IS NOT NULL THEN 'STORE' WHEN v_dept IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END);
      EXCEPTION WHEN OTHERS THEN
        v_msg := CASE
          WHEN SQLSTATE = '23505' THEN '編號重複：舊財產編號、設備卡號或品號已存在，或檔案內有重複'
          WHEN SQLSTATE IN ('22007', '22008') THEN '日期格式錯誤（請用 YYYY-MM-DD）'
          WHEN SQLSTATE IN ('22P02', '22003') THEN '數字或欄位值格式錯誤'
          WHEN SQLSTATE = '23514' AND SQLERRM !~ '[一-鿿]' THEN '欄位值不在允許的範圍（金額、狀態、放置處等）'
          WHEN SQLERRM ~ '[一-鿿]' THEN regexp_replace(SQLERRM, '^[A-Z0-9_]+:\s*', '')
          ELSE '資料不符合規則' END;
        v_errors := v_errors || jsonb_build_object('row_no', v_row_no, 'error', v_msg);
      END;
    END LOOP;

    SELECT COALESCE(sum((x->>'quantity')::integer), 0)::integer INTO v_ok_eq FROM jsonb_array_elements(v_results) x;
    IF COALESCE(p_dry_run, true) OR jsonb_array_length(v_errors) > 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'P0A01', MESSAGE = 'ga_property_import_rollback';
    END IF;
    INSERT INTO ga_property_import_batches (id, idempotency_key, file_name, total_rows, equipment_count, created_by, created_by_name)
    VALUES (v_batch, v_key, left(COALESCE(p_file_name, ''), 200), v_n, v_ok_eq, v_uid, ga_ws_actor_name(v_uid));
    v_committed := true;
  EXCEPTION WHEN SQLSTATE 'P0A01' THEN
    v_committed := false;
  END;

  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'dry_run', COALESCE(p_dry_run, true), 'committed', v_committed, 'already_imported', false,
    'batch_id', CASE WHEN v_committed THEN v_batch END, 'total', v_n, 'equipment_count', v_ok_eq, 'errors', v_errors, 'rows', v_results));
END
$fn$;

-- ===================================================================== 4. 修改草稿設備的建檔欄位
-- p_patch 可含：name、brand、model、serial_number、spec（規格文字）、purchased_at、acquisition_amount_gross、acquisition_amount_net、useful_life_years、
--   asset_class_code、legacy_property_no、notes、location_detail、holder（{kind:'STORE'|'DEPARTMENT'|'WAREHOUSE', store_id, department_id, custodian_employee_id, location_id}）。
-- 已建檔確認的件不能改（走異動流程）；已有財產編號時改資產分類碼，會在同一個交易內把舊編號作廢（留事件）並依新分類碼重新產號。
CREATE OR REPLACE FUNCTION public.ga_ws_property_register_update(p_equipment_id uuid, p_patch jsonb, p_expected_updated_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  e ga_equipment%ROWTYPE;
  v_h jsonb := p_patch->'holder';
  v_kind text;
  v_store uuid; v_dept uuid; v_cust uuid; v_loc uuid;
  v_class text; v_legacy text; v_name text; v_specs jsonb;
  v_gross numeric; v_net numeric; v_life numeric;
  v_renum boolean := false; v_old_no text; v_n record; v_onb text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有財產管理權限'); END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '修改內容格式錯誤'); END IF;
  SELECT * INTO e FROM ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到設備'); END IF;
  IF p_expected_updated_at IS NOT NULL AND e.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這件設備已被其他人修改，請重新載入後再儲存');
  END IF;
  IF e.registration_status = 'CONFIRMED' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CONFIRMED_LOCKED', 'error', '這件設備的建檔已確認，不能直接修改，請改走異動流程');
  END IF;
  BEGIN
    v_name := CASE WHEN p_patch ? 'name' THEN NULLIF(btrim(COALESCE(p_patch->>'name', '')), '') ELSE e.name END;
    IF v_name IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '名稱不可空白'); END IF;
    v_gross := CASE WHEN p_patch ? 'acquisition_amount_gross' THEN NULLIF(btrim(COALESCE(p_patch->>'acquisition_amount_gross', '')), '')::numeric ELSE e.acquisition_amount_gross END;
    v_net := CASE WHEN p_patch ? 'acquisition_amount_net' THEN NULLIF(btrim(COALESCE(p_patch->>'acquisition_amount_net', '')), '')::numeric ELSE e.acquisition_amount_net END;
    v_life := CASE WHEN p_patch ? 'useful_life_years' THEN NULLIF(btrim(COALESCE(p_patch->>'useful_life_years', '')), '')::numeric ELSE e.useful_life_years END;
    IF (v_gross IS NOT NULL AND v_gross < 0) OR (v_net IS NOT NULL AND v_net < 0) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '金額不可小於 0'); END IF;
    IF v_gross IS NOT NULL AND v_net IS NOT NULL AND v_net > v_gross THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '未稅金額不可大於含稅金額'); END IF;
    IF v_life IS NOT NULL AND (v_life < 0 OR v_life > 99) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '耐用年數要在 0 到 99 之間'); END IF;
    v_class := CASE WHEN p_patch ? 'asset_class_code' THEN NULLIF(btrim(COALESCE(p_patch->>'asset_class_code', '')), '') ELSE e.asset_class_code END;
    IF v_class IS DISTINCT FROM e.asset_class_code THEN
      IF e.property_no IS NOT NULL AND v_class IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '已經有財產編號，資產分類碼不能清空');
      END IF;
      IF v_class IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ga_asset_classes WHERE code = v_class AND is_active) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到資產分類碼'); END IF;
    END IF;
    v_legacy := CASE WHEN p_patch ? 'legacy_property_no' THEN NULLIF(btrim(COALESCE(p_patch->>'legacy_property_no', '')), '') ELSE e.legacy_property_no END;
    IF v_legacy IS NOT NULL AND v_legacy IS DISTINCT FROM e.legacy_property_no
       AND EXISTS (SELECT 1 FROM ga_equipment WHERE deleted_at IS NULL AND id <> e.id AND upper(legacy_property_no) = upper(v_legacy)) THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '舊財產編號「' || v_legacy || '」已有其他設備使用');
    END IF;
    v_store := e.store_id; v_dept := e.use_department_id; v_cust := e.custodian_employee_id; v_loc := e.inventory_location_id;
    IF v_h IS NOT NULL AND jsonb_typeof(v_h) = 'object' THEN
      v_kind := v_h->>'kind';
      v_store := NULL; v_dept := NULL; v_cust := NULL; v_loc := NULL;
      IF v_kind = 'STORE' THEN
        v_store := NULLIF(v_h->>'store_id', '')::uuid;
        IF v_store IS NULL OR NOT EXISTS (SELECT 1 FROM stores WHERE id = v_store AND is_active) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市'); END IF;
      ELSIF v_kind = 'DEPARTMENT' THEN
        v_dept := NULLIF(v_h->>'department_id', '')::uuid;
        IF v_dept IS NULL OR NOT EXISTS (SELECT 1 FROM organization_units WHERE id = v_dept AND status = 'active') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的使用單位'); END IF;
        v_cust := NULLIF(v_h->>'custodian_employee_id', '')::uuid;
        IF v_cust IS NOT NULL AND NOT EXISTS (SELECT 1 FROM store_employees WHERE id = v_cust) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到保管人'); END IF;
      ELSIF v_kind = 'WAREHOUSE' THEN
        v_loc := NULLIF(v_h->>'location_id', '')::uuid;
        IF v_loc IS NULL OR NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE id = v_loc AND deleted_at IS NULL AND is_active) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的庫存位置'); END IF;
      ELSE
        RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '放置處只能是門市、使用單位或庫存位置');
      END IF;
    END IF;
    v_specs := COALESCE(e.specs, '{}'::jsonb);
    IF p_patch ? 'spec' THEN
      v_specs := CASE WHEN NULLIF(btrim(COALESCE(p_patch->>'spec', '')), '') IS NULL THEN v_specs - 'spec_text' ELSE v_specs || jsonb_build_object('spec_text', btrim(p_patch->>'spec')) END;
    END IF;
    -- 已有財產編號又改資產分類碼：同一個交易內把舊編號作廢（留事件）並依新分類碼重新產號
    IF v_class IS DISTINCT FROM e.asset_class_code AND e.property_no IS NOT NULL THEN
      v_renum := true; v_old_no := e.property_no;
      PERFORM set_config('app.ga_property_renumber', 'on', true);
      INSERT INTO ga_property_events (equipment_id, event_type, from_value, voided_property_no, reason, actor_id, actor_name)
      VALUES (e.id, 'PROPERTY_NO_VOIDED', e.property_type, v_old_no, '修改資產分類碼，財產編號重新產生', v_uid, ga_ws_actor_name(v_uid));
      UPDATE ga_equipment SET property_no = NULL, property_serial = NULL, property_sub = NULL, property_batch_id = NULL WHERE id = e.id;
    END IF;
    -- 放置處改變時同步貼標待辦：沒有門市（總部、倉庫、使用單位）不進貼標待辦；從沒有門市改成有門市且品類要貼標，補回貼標待辦
    v_onb := e.onboarding_status;
    IF v_store IS NULL AND v_onb IN ('NEEDS_EQUIPMENT_PHOTO', 'NEEDS_LABEL_PHOTO') THEN
      v_onb := 'COMPLETED';
    ELSIF e.store_id IS NULL AND v_store IS NOT NULL AND v_onb = 'COMPLETED'
          AND EXISTS (SELECT 1 FROM ga_parts gp JOIN ga_item_categories ic ON ic.id = gp.item_category_id WHERE gp.id = e.part_id AND ic.label_spec <> 'NONE') THEN
      v_onb := 'NEEDS_EQUIPMENT_PHOTO';
    END IF;
    UPDATE ga_equipment SET
      onboarding_status = v_onb,
      name = v_name,
      brand = CASE WHEN p_patch ? 'brand' THEN NULLIF(btrim(COALESCE(p_patch->>'brand', '')), '') ELSE brand END,
      model = CASE WHEN p_patch ? 'model' THEN NULLIF(btrim(COALESCE(p_patch->>'model', '')), '') ELSE model END,
      serial_number = CASE WHEN p_patch ? 'serial_number' THEN NULLIF(btrim(COALESCE(p_patch->>'serial_number', '')), '') ELSE serial_number END,
      purchased_at = CASE WHEN p_patch ? 'purchased_at' THEN NULLIF(btrim(COALESCE(p_patch->>'purchased_at', '')), '')::date ELSE purchased_at END,
      purchase_amount = CASE WHEN p_patch ? 'acquisition_amount_net' THEN v_net ELSE purchase_amount END,
      acquisition_amount_gross = v_gross, acquisition_amount_net = v_net, useful_life_years = v_life,
      asset_class_code = v_class, legacy_property_no = v_legacy,
      notes = CASE WHEN p_patch ? 'notes' THEN NULLIF(btrim(COALESCE(p_patch->>'notes', '')), '') ELSE notes END,
      location_detail = CASE WHEN p_patch ? 'location_detail' THEN NULLIF(btrim(COALESCE(p_patch->>'location_detail', '')), '') ELSE location_detail END,
      specs = v_specs,
      store_id = v_store, use_department_id = v_dept, custodian_employee_id = v_cust, inventory_location_id = v_loc
    WHERE id = e.id;
    IF v_renum THEN
      SELECT * INTO v_n FROM ga_next_property_no('SINGLE', gen_random_uuid(), e.property_type, v_class, 1);
      UPDATE ga_equipment SET property_no = v_n.property_no, property_serial = v_n.property_serial, property_sub = v_n.property_sub, property_batch_id = v_n.property_batch_id WHERE id = e.id;
      INSERT INTO ga_property_events (equipment_id, event_type, to_value, new_property_no, reason, actor_id, actor_name)
      VALUES (e.id, 'PROPERTY_NO_ISSUED', e.property_type, v_n.property_no, '修改資產分類碼，財產編號重新產生', v_uid, ga_ws_actor_name(v_uid));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', CASE
      WHEN SQLSTATE = '23505' THEN '編號重複，已有相同的資料'
      WHEN SQLSTATE IN ('22007', '22008') THEN '日期格式錯誤（請用 YYYY-MM-DD）'
      WHEN SQLSTATE IN ('22P02', '22003') THEN '數字或欄位值格式錯誤'
      WHEN SQLERRM ~ '[一-鿿]' THEN regexp_replace(SQLERRM, '^[A-Z0-9_]+:\s*', '')
      ELSE '資料不符合規則' END);
  END;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT to_jsonb(x) FROM (SELECT id, updated_at, registration_status, property_type, property_no FROM ga_equipment WHERE id = e.id) x));
END
$fn$;

-- ===================================================================== 4b. 基礎線函式修正：改判斷「重新產號」的批次鍵
-- 原本用 ('SINGLE', 設備 id) 當批次鍵，數量 1 的批次只能取一次號，同一件設備第三次重新產號（或同類別連續重新產號）會報 BATCH_QTY_EXCEEDED。
-- 改成每次取號用新的 uuid。找不到預期字串就中止（避免改壞）。
DO $$
DECLARE
  v_def text;
  v_old text := 'ga_next_property_no(''SINGLE'', e.id, p_new_type';
  v_new text := 'ga_next_property_no(''SINGLE'', gen_random_uuid(), p_new_type';
BEGIN
  v_def := pg_get_functiondef('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)'::regprocedure);
  IF position(v_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'ga_ws_property_change_judgement 找不到預期字串，中止（避免改壞）'; END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $$;

-- ===================================================================== 5. 權限
REVOKE ALL ON FUNCTION public.ga_ws_property_opening_import(jsonb, text, text, boolean), public.ga_ws_property_register_update(uuid, jsonb, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_property_opening_import(jsonb, text, text, boolean), public.ga_ws_property_register_update(uuid, jsonb, timestamptz) TO authenticated, service_role;

COMMIT;
