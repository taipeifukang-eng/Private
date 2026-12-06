-- 還原 107：期初建檔匯入函式換回 101 版（單次上限 300 列、300 件；逐列迴圈版，原文取自 101_ga_property_register.sql）。已匯入的資料不受影響。守衛同 107。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE v text;
BEGIN
  IF to_regclass('public.ga_property_import_batches') IS NULL OR to_regprocedure('public.ga_assign_part_code(uuid,uuid)') IS NULL
     OR to_regprocedure('public.ga_property_no_format(text,text,integer,integer)') IS NULL OR to_regprocedure('public.ga_property_judge(numeric,numeric,boolean,numeric,numeric,numeric)') IS NULL
     OR to_regprocedure('public.ga_item_needs_card(text,numeric,boolean,numeric)') IS NULL OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：請先套用 99、101';
  END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)');
  IF v IS NULL OR v NOT IN ('ffba5a91305bd7ab906ae2e0e60194b1','f02654efd316ea5161fa69dbe276a6d9') THEN RAISE EXCEPTION 'ga_ws_property_opening_import 不是 101 版也不是 107 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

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

REVOKE ALL ON FUNCTION public.ga_ws_property_opening_import(jsonb, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_property_opening_import(jsonb, text, text, boolean) TO authenticated, service_role;
COMMIT;
