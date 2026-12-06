-- M9 正式區補丁 111：舊 Excel 匯入只收設施（總務整併第一批 A2，2026-12-06；DEV 已實跑：supabase/workspace-dev/20261206140000_ga_import_assets_facility_only.sql；正式區只寫未套用，等使用者同意）。
-- 號碼說明：原本預留 109，但 109（料件分類非必填）、110（採購品項必須選品號）已被同批其他項目使用，所以本檔用 111。
-- 白話：只替換 ga_ws_import_assets（簽章、回傳格式、設施處理、防重複識別碼都不變）：設備列（類型填「設備」）在預檢與寫入都逐列報錯「設備請改用期初建檔匯入」，整批因此不寫入；不再檢查設備管理權限（設備列不收，不需要）。設施列照舊。
-- 守衛：函式本文（忽略 CR）md5 必須是原版（m7m8-sql/23-b2-import-history.sql 的版本，7fc7299dcd2e2f7acc1f74adc009cbc6）或已是 111 版（bf9705a97af961975f2401f668553d35），否則整支中止、不改任何東西。套用前請先唯讀核對正式區現行 md5。
-- 不改任何資料列、不動資料表、不新增權限碼。還原：111_ga_import_assets_facility_only.rollback.sql。驗證（唯讀）：111_ga_import_assets_facility_only.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE v text;
BEGIN
  IF to_regclass('public.ga_asset_import_batches') IS NULL OR to_regclass('public.ga_equipment') IS NULL OR to_regclass('public.ga_facilities') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少匯入批次表或設備／設施表';
  END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_ws_import_assets(jsonb,text,text,boolean)');
  IF v IS NULL OR v NOT IN ('7fc7299dcd2e2f7acc1f74adc009cbc6','bf9705a97af961975f2401f668553d35') THEN RAISE EXCEPTION 'ga_ws_import_assets 不是原版（m7m8 b2）也不是 111 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ga_ws_import_assets(p_rows jsonb, p_file_name text, p_idempotency_key text, p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_key text := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  v_n integer;
  v_need_eq boolean;
  v_need_fac boolean;
  v_batch uuid := gen_random_uuid();
  v_existing record;
  r jsonb;
  v_idx integer := 0;
  v_row_no integer;
  v_kind text;
  v_store uuid;
  v_cat uuid;
  v_new_id uuid;
  v_new_code text;
  v_warranty boolean;
  v_specs jsonb;
  v_errors jsonb := '[]'::jsonb;
  v_results jsonb := '[]'::jsonb;
  v_eq integer := 0;
  v_fac integer := 0;
  v_stores integer := 0;
  v_msg text;
  v_committed boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '匯入內容格式錯誤'); END IF;
  v_n := jsonb_array_length(p_rows);
  IF v_n = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '沒有可匯入的資料列'); END IF;
  IF v_n > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '單次最多匯入 500 列，請分檔'); END IF;
  SELECT bool_or(upper(btrim(COALESCE(x->>'kind', ''))) = 'EQUIPMENT'), bool_or(upper(btrim(COALESCE(x->>'kind', ''))) = 'FACILITY')
    INTO v_need_eq, v_need_fac FROM jsonb_array_elements(p_rows) x;
  -- 111：設備列不再收（逐列報錯），所以不在這裡檢查設備管理權限。
  IF COALESCE(v_need_fac, false) AND NOT has_permission(v_uid, 'general_affairs.facility.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設施管理權限，不能匯入設施');
  END IF;
  IF NOT COALESCE(p_dry_run, true) THEN
    IF v_key IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '缺少防重複識別碼'); END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ga_import:' || v_key, 0));
    SELECT * INTO v_existing FROM ga_asset_import_batches WHERE idempotency_key = v_key;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
        'dry_run', false, 'committed', true, 'already_imported', true, 'batch_id', v_existing.id, 'total', v_existing.total_rows,
        'equipment_count', v_existing.equipment_count, 'facility_count', v_existing.facility_count, 'store_count', v_existing.store_count,
        'errors', '[]'::jsonb, 'rows', '[]'::jsonb));
    END IF;
  END IF;

  BEGIN  -- 外層：有任何錯誤或只是預檢，就整段撤回
    FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
      v_idx := v_idx + 1;
      v_row_no := COALESCE(NULLIF(r->>'row_no', '')::integer, v_idx);
      BEGIN  -- 每列各自一個子交易，錯誤只記錄不中斷（最後整批撤回）
        v_kind := upper(btrim(COALESCE(r->>'kind', '')));
        IF v_kind NOT IN ('EQUIPMENT', 'FACILITY') THEN RAISE EXCEPTION '類型必須是設備或設施'; END IF;
        IF v_kind = 'EQUIPMENT' THEN RAISE EXCEPTION '設備請改用期初建檔匯入（商品與財產 → 期初建檔），這裡只收設施'; END IF;
        SELECT id INTO v_store FROM stores WHERE upper(store_code) = upper(btrim(COALESCE(r->>'store_code', ''))) AND is_active;
        IF v_store IS NULL THEN RAISE EXCEPTION '找不到門市代碼「%」，或該門市已停用', COALESCE(r->>'store_code', ''); END IF;
        IF v_kind = 'EQUIPMENT' THEN
          SELECT id INTO v_cat FROM ga_equipment_categories WHERE upper(code) = upper(btrim(COALESCE(r->>'category_code', ''))) AND deleted_at IS NULL AND is_active;
        ELSE
          SELECT id INTO v_cat FROM ga_facility_categories WHERE upper(code) = upper(btrim(COALESCE(r->>'category_code', ''))) AND deleted_at IS NULL AND is_active;
        END IF;
        IF v_cat IS NULL THEN RAISE EXCEPTION '找不到分類代碼「%」（須為啟用中的%分類）', COALESCE(r->>'category_code', ''), CASE v_kind WHEN 'EQUIPMENT' THEN '設備' ELSE '設施' END; END IF;
        v_warranty := lower(btrim(COALESCE(r->>'has_warranty', ''))) IN ('true', '1', 'y', 'yes', '是');
        v_specs := jsonb_build_object('import_batch_id', v_batch);
        IF v_kind = 'EQUIPMENT' THEN
          INSERT INTO ga_equipment (store_id, category_id, name, brand, model, serial_number, asset_code, status, criticality, area, location_detail,
                                    installed_at, purchased_at, purchase_amount, has_warranty, warranty_end_date, notes, specs)
          VALUES (v_store, v_cat, COALESCE(r->>'name', ''), NULLIF(r->>'brand', ''), NULLIF(r->>'model', ''), NULLIF(r->>'serial_number', ''),
                  NULLIF(btrim(COALESCE(r->>'asset_code', '')), ''), COALESCE(NULLIF(r->>'status', ''), 'ACTIVE'), COALESCE(NULLIF(r->>'criticality', ''), 'NORMAL'),
                  NULLIF(r->>'area', ''), NULLIF(r->>'location_detail', ''), NULLIF(r->>'installed_at', '')::date, NULLIF(r->>'purchased_at', '')::date,
                  NULLIF(r->>'purchase_amount', '')::numeric, v_warranty, CASE WHEN v_warranty THEN NULLIF(r->>'warranty_end_date', '')::date END,
                  NULLIF(r->>'notes', ''), v_specs)
          RETURNING id, asset_code INTO v_new_id, v_new_code;
          v_eq := v_eq + 1;
        ELSE
          IF v_warranty THEN
            v_specs := v_specs || jsonb_build_object('facility_has_warranty', true);
            IF NULLIF(r->>'warranty_end_date', '') IS NOT NULL THEN
              v_specs := v_specs || jsonb_build_object('facility_warranty_end_date', (NULLIF(r->>'warranty_end_date', '')::date)::text);
            END IF;
          END IF;
          INSERT INTO ga_facilities (store_id, category_id, name, facility_code, status, criticality, area, location_detail, installed_at, purchased_at,
                                     purchase_amount, quantity, unit, notes, specs)
          VALUES (v_store, v_cat, COALESCE(r->>'name', ''), NULLIF(btrim(COALESCE(r->>'facility_code', '')), ''), COALESCE(NULLIF(r->>'status', ''), 'ACTIVE'),
                  COALESCE(NULLIF(r->>'criticality', ''), 'NORMAL'), NULLIF(r->>'area', ''), NULLIF(r->>'location_detail', ''),
                  NULLIF(r->>'installed_at', '')::date, NULLIF(r->>'purchased_at', '')::date, NULLIF(r->>'purchase_amount', '')::numeric,
                  NULLIF(r->>'quantity', '')::numeric, NULLIF(r->>'unit', ''), NULLIF(r->>'notes', ''), v_specs)
          RETURNING id, facility_code INTO v_new_id, v_new_code;
          v_fac := v_fac + 1;
        END IF;
        v_results := v_results || jsonb_build_object('row_no', v_row_no, 'asset_type', v_kind, 'id', v_new_id, 'code', v_new_code, 'store_id', v_store);
      EXCEPTION WHEN OTHERS THEN
        v_msg := CASE
          WHEN SQLSTATE = '23505' THEN '編號重複：資產編號或設施代碼已存在，或檔案內有重複'
          WHEN SQLSTATE IN ('22007', '22008') THEN '日期格式錯誤（請用 YYYY-MM-DD）'
          WHEN SQLSTATE IN ('22P02', '22003') THEN '數字或欄位值格式錯誤'
          WHEN SQLSTATE = '23514' AND SQLERRM !~ '[一-鿿]' THEN '欄位值不在允許的範圍（狀態、重要程度、數量與單位、金額等）'
          WHEN SQLERRM ~ '[一-鿿]' THEN regexp_replace(SQLERRM, '^[A-Z0-9_]+:\s*', '')
          ELSE '資料不符合規則' END;
        v_errors := v_errors || jsonb_build_object('row_no', v_row_no, 'error', v_msg);
      END;
    END LOOP;

    SELECT count(DISTINCT x->>'store_id')::integer INTO v_stores FROM jsonb_array_elements(v_results) x;
    IF COALESCE(p_dry_run, true) OR jsonb_array_length(v_errors) > 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'P0A01', MESSAGE = 'ga_import_rollback';
    END IF;
    INSERT INTO ga_asset_import_batches (id, idempotency_key, file_name, total_rows, equipment_count, facility_count, store_count, created_by, created_by_name)
    VALUES (v_batch, v_key, left(COALESCE(p_file_name, ''), 200), v_n, v_eq, v_fac, v_stores, v_uid, ga_ws_actor_name(v_uid));
    v_committed := true;
  EXCEPTION WHEN SQLSTATE 'P0A01' THEN
    v_committed := false;
  END;

  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'dry_run', COALESCE(p_dry_run, true), 'committed', v_committed, 'already_imported', false,
    'batch_id', CASE WHEN v_committed THEN v_batch END, 'total', v_n, 'equipment_count', v_eq, 'facility_count', v_fac, 'store_count', v_stores,
    'errors', v_errors,
    -- 預檢（已撤回）不回傳資產 id，只回預計編號
    'rows', CASE WHEN v_committed THEN v_results ELSE (SELECT COALESCE(jsonb_agg(x - 'id'), '[]'::jsonb) FROM jsonb_array_elements(v_results) x) END));
END;
$$;

REVOKE ALL ON FUNCTION public.ga_ws_import_assets(jsonb, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_import_assets(jsonb, text, text, boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
