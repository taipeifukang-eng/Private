-- 期初建檔匯入（ga_ws_property_opening_import，107 集合運算版）的 DEV 整合驗證：全程在同一個交易內，最後用例外把結果帶出，所以一定整筆回滾，不留任何資料。
-- 執行：node scripts/check-ga-opening-import-dev.cjs（有環境守衛，只連 DEV）。
-- 以「使用者身分」執行：呼叫前 SET LOCAL ROLE authenticated，並用 request.jwt.claims 模擬登入；財產管理權限用交易內臨時角色授予。
-- 注意：DEV/正式區對 authenticator 載入了 safeupdate（UPDATE/DELETE 沒有 WHERE 會報錯），一般連線不允許 LOAD，所以這裡用「靜態檢查函式本文每個 UPDATE/DELETE 都有 WHERE」代替。
CREATE TEMP TABLE t_res (n serial, item text, ok boolean, detail text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.chk(p_item text, p_ok boolean, p_detail text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_res (item, ok, detail) VALUES (p_item, COALESCE(p_ok, false), p_detail)
$$;
-- 以使用者身分呼叫匯入函式（呼叫期間 role = authenticated，回來後還原）
CREATE OR REPLACE FUNCTION pg_temp.imp(p_uid uuid, p_rows jsonb, p_key text, p_dry boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE j jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN '' ELSE jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
  SET LOCAL ROLE authenticated;
  j := public.ga_ws_property_opening_import(p_rows, 'gaim.xlsx', p_key, p_dry);
  RESET ROLE;
  RETURN j;
END $$;

DO $$
DECLARE
  u_prop uuid; u_none uuid; role_prop uuid; perm_pm uuid;
  v_store text; v_cat text; v_cat2 text; v_eq text; v_pcat uuid; v_part_legacy uuid;
  base jsonb; r jsonb; rows jsonb; v_fp0 text; v_fp1 text; n0 integer; n1 integer; codes text[]; v_key text := 'gaim-' || md5(random()::text);
  v_src text; v_bad integer; v_cat_id uuid; v_serials integer; v_subs integer[]; v_ids integer;
BEGIN
  SELECT id INTO u_prop FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO u_none FROM profiles ORDER BY id OFFSET 1 LIMIT 1;
  SELECT store_code INTO v_store FROM stores WHERE is_active AND store_code IS NOT NULL ORDER BY store_code LIMIT 1;
  SELECT code INTO v_cat FROM ga_item_categories WHERE is_active AND mgmt_code IN ('01', '02', '06') ORDER BY code LIMIT 1;
  SELECT code INTO v_cat2 FROM ga_item_categories WHERE is_active AND mgmt_code IN ('01', '02', '06') AND code <> v_cat ORDER BY code LIMIT 1;
  SELECT code INTO v_eq FROM ga_equipment_categories
   WHERE deleted_at IS NULL AND is_active AND NOT requires_brand AND NOT requires_model AND NOT requires_serial_number AND ga_category_has_active_path('equipment', id) ORDER BY id LIMIT 1;
  SELECT id INTO v_pcat FROM ga_part_categories WHERE deleted_at IS NULL AND is_active ORDER BY created_at LIMIT 1;
  IF u_prop IS NULL OR u_none IS NULL OR v_store IS NULL OR v_cat IS NULL OR v_cat2 IS NULL OR v_eq IS NULL OR v_pcat IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有足夠的帳號、門市、品類、設備分類', false, format('prop=%s none=%s store=%s cat=%s cat2=%s eq=%s pcat=%s', u_prop, u_none, v_store, v_cat, v_cat2, v_eq, v_pcat));
    RAISE EXCEPTION 'GAIM_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  SELECT id INTO perm_pm FROM permissions WHERE code = 'general_affairs.property.manage';
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gaim_prop', '[GAIM]財產管理', 'tmp', true, false) RETURNING id INTO role_prop;
  INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_prop, perm_pm, true);
  DELETE FROM user_roles WHERE user_id IN (u_prop, u_none);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_prop, role_prop, true);
  PERFORM pg_temp.chk('準備：測試帳號與臨時角色已建立（交易內，回滾）', true, NULL);

  -- 靜態檢查：函式本文每個 UPDATE／DELETE 都要有 WHERE（模擬 safeupdate）
  SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_src FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)');
  SELECT count(*) INTO v_bad FROM unnest(string_to_array(v_src, ';')) s WHERE s ~* '^\s*(UPDATE|DELETE\s+FROM)\s' AND s !~* '\mWHERE\M';
  PERFORM pg_temp.chk('函式本文沒有缺 WHERE 的 UPDATE／DELETE（safeupdate）', v_bad = 0, format('缺 WHERE 的語句 %s 句', v_bad));
  PERFORM pg_temp.chk('暫存表都用 pg_temp. 明確 schema', v_src !~* '(TABLE|FROM|JOIN|UPDATE|INTO)\s+_ga_oi', NULL);

  base := jsonb_build_object('item_category_code', v_cat, 'asset_class_code', '71', 'acquired_at', '2025-03-04', 'amount_gross', 90000, 'amount_net', 80000,
                             'useful_life_years', 5, 'equipment_category_code', v_eq, 'store_code', v_store, 'brand', 'GAIM', 'model', 'G1');

  -- ---------------------------------------------------------------- 權限不足 403
  r := pg_temp.imp(u_none, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]無權限"}'), NULL, true);
  PERFORM pg_temp.chk('沒有財產管理權限回 403', (r->>'status') = '403' AND NOT (r->>'ok')::boolean, r::text);
  r := pg_temp.imp(NULL, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]未登入"}'), NULL, true);
  PERFORM pg_temp.chk('未登入回 401', (r->>'status') = '401', r::text);

  -- ---------------------------------------------------------------- 預檢不留資料（含兩次預檢，驗證暫存表不會 already exists）
  SELECT md5((SELECT COALESCE(string_agg(concat_ws('|', item_category_id, last_value), ',' ORDER BY item_category_id), '') FROM ga_item_part_seq)
          || (SELECT COALESCE(string_agg(concat_ws('|', property_type, asset_class_code, last_value), ',' ORDER BY property_type, asset_class_code), '') FROM ga_property_serials)
          || (SELECT COALESCE(string_agg(concat_ws('|', level2_category_code, purchase_date, last_value), ',' ORDER BY level2_category_code, purchase_date), '') FROM ga_asset_code_sequences)) INTO v_fp0;
  SELECT count(*) INTO n0 FROM ga_equipment WHERE name LIKE '[GAIM]%';
  rows := jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]預檢A"}', base || '{"row_no":3,"name":"[GAIM]預檢B","quantity":3}');
  r := pg_temp.imp(u_prop, rows, NULL, true);
  PERFORM pg_temp.chk('預檢成功、無錯誤、不寫入', (r->>'ok')::boolean AND jsonb_array_length(r#>'{data,errors}') = 0 AND NOT (r#>>'{data,committed}')::boolean AND (r#>>'{data,equipment_count}') = '4', r::text);
  r := pg_temp.imp(u_prop, rows, NULL, true);
  PERFORM pg_temp.chk('同一交易內第二次預檢不報 already exists', (r->>'ok')::boolean AND (r#>>'{data,equipment_count}') = '4', r::text);
  SELECT md5((SELECT COALESCE(string_agg(concat_ws('|', item_category_id, last_value), ',' ORDER BY item_category_id), '') FROM ga_item_part_seq)
          || (SELECT COALESCE(string_agg(concat_ws('|', property_type, asset_class_code, last_value), ',' ORDER BY property_type, asset_class_code), '') FROM ga_property_serials)
          || (SELECT COALESCE(string_agg(concat_ws('|', level2_category_code, purchase_date, last_value), ',' ORDER BY level2_category_code, purchase_date), '') FROM ga_asset_code_sequences)) INTO v_fp1;
  SELECT count(*) INTO n1 FROM ga_equipment WHERE name LIKE '[GAIM]%';
  PERFORM pg_temp.chk('預檢後設備與三個序號表都沒變', n0 = n1 AND v_fp0 = v_fp1, format('設備 %s→%s 指紋 %s→%s', n0, n1, v_fp0, v_fp1));
  PERFORM pg_temp.chk('預檢後沒有留下新品號', NOT EXISTS (SELECT 1 FROM ga_parts WHERE name LIKE '[GAIM]%'), NULL);

  -- ---------------------------------------------------------------- 有錯整批不寫入（正式寫入模式也一樣）
  rows := jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]有錯A"}', base || '{"row_no":3,"name":""}', base || '{"row_no":4,"name":"[GAIM]有錯C"}');
  r := pg_temp.imp(u_prop, rows, 'gaim-err-' || md5(random()::text), false);
  PERFORM pg_temp.chk('有錯誤時整批不寫入（committed=false、帶出第 3 列錯誤）', (r->>'ok')::boolean AND NOT (r#>>'{data,committed}')::boolean AND (r#>>'{data,errors,0,row_no}') = '3'
    AND NOT EXISTS (SELECT 1 FROM ga_equipment WHERE name LIKE '[GAIM]%') AND NOT EXISTS (SELECT 1 FROM ga_parts WHERE name LIKE '[GAIM]%'), r::text);

  -- ---------------------------------------------------------------- 混合檔：舊品號沒品類＋填品類代碼，同時有同品類新品號（修正前會撞號 23505）
  INSERT INTO ga_parts (category_id, name, part_code, base_unit) VALUES (v_pcat, '[GAIM]舊料件', 'GAIMLEGACY1', '台') RETURNING id INTO v_part_legacy;
  INSERT INTO ga_parts (category_id, name, part_code, base_unit) VALUES (v_pcat, '[GAIM]舊料件2', 'GAIMLEGACY2', '台');
  rows := jsonb_build_array(
    base || '{"row_no":2,"name":"[GAIM]舊料件","part_code":"GAIMLEGACY1"}',
    base || '{"row_no":3,"name":"[GAIM]新品B","legacy_property_no":"GAIM-LEG-1"}',
    base || '{"row_no":4,"name":"[GAIM]新品B","quantity":3}',
    base || '{"row_no":5,"name":"[GAIM]新品D"}',
    base || '{"row_no":6,"name":"[GAIM]舊料件2","part_code":"GAIMLEGACY2"}',
    (base || '{"row_no":7,"name":"[GAIM]他品類新品"}') || jsonb_build_object('item_category_code', v_cat2));
  r := pg_temp.imp(u_prop, rows, NULL, true);
  PERFORM pg_temp.chk('混合檔預檢通過（無錯誤）', (r->>'ok')::boolean AND jsonb_array_length(r#>'{data,errors}') = 0 AND (r#>>'{data,equipment_count}') = '8', r::text);
  SELECT array_agg(x->>'part_code' ORDER BY (x->>'row_no')::int) INTO codes FROM jsonb_array_elements(r#>'{data,rows}') x;
  PERFORM pg_temp.chk('混合檔預檢的品號互不相同（舊品號補品類 2 個＋新品號 2 個＋他品類 1 個）', (SELECT count(DISTINCT c) FROM unnest(codes) c) = 5 AND array_length(codes, 1) = 6 AND codes[3] = codes[2], array_to_string(codes, ','));
  v_key := 'gaim-mix-' || md5(random()::text);
  r := pg_temp.imp(u_prop, rows, v_key, false);
  PERFORM pg_temp.chk('混合檔正式匯入成功（committed）', (r->>'ok')::boolean AND (r#>>'{data,committed}')::boolean AND (r#>>'{data,equipment_count}') = '8', r::text);
  SELECT count(*) INTO n1 FROM ga_equipment WHERE name LIKE '[GAIM]%';
  PERFORM pg_temp.chk('寫入 8 件設備', n1 = 8, n1::text);
  PERFORM pg_temp.chk('兩個舊品號都換成新品號並保留舊料號', (SELECT count(*) FROM ga_parts WHERE legacy_part_code IN ('GAIMLEGACY1', 'GAIMLEGACY2') AND part_code ~ '^[0-9]{2}[A-Z]{4}[0-9]{3}$' AND item_category_id IS NOT NULL) = 2, NULL);
  PERFORM pg_temp.chk('本批品號沒有重複', (SELECT count(*) - count(DISTINCT part_code) FROM ga_parts WHERE name LIKE '[GAIM]%') = 0, NULL);
  SELECT count(DISTINCT e.property_serial), array_agg(e.property_sub ORDER BY e.property_sub), count(DISTINCT e.property_no), count(DISTINCT e.property_batch_id)
    INTO v_serials, v_subs, v_ids, n1 FROM ga_equipment e WHERE e.name = '[GAIM]新品B' AND e.property_sub IS NOT NULL;
  PERFORM pg_temp.chk('數量 3 的一列：同批共用流水、子編碼 001~003、財產編號各不相同、同一個批次', v_serials = 1 AND v_subs = ARRAY[1, 2, 3] AND v_ids = 3 AND n1 = 1, format('serials=%s subs=%s nos=%s batches=%s', v_serials, v_subs, v_ids, n1));
  PERFORM pg_temp.chk('數量 1 的一列沒有子編碼，且流水與數量 3 那一批不同', (SELECT count(*) FROM ga_equipment WHERE name = '[GAIM]新品B' AND property_sub IS NULL AND property_no IS NOT NULL) = 1
    AND (SELECT count(DISTINCT property_serial) FROM ga_equipment WHERE name = '[GAIM]新品B' AND property_no IS NOT NULL) = 2, NULL);
  PERFORM pg_temp.chk('設備卡號 8 件都不重複', (SELECT count(DISTINCT asset_code) FROM ga_equipment WHERE name LIKE '[GAIM]%') = 8, NULL);
  PERFORM pg_temp.chk('舊財產編號寫入', EXISTS (SELECT 1 FROM ga_equipment WHERE legacy_property_no = 'GAIM-LEG-1'), NULL);
  PERFORM pg_temp.chk('寫入了匯入批次紀錄', EXISTS (SELECT 1 FROM ga_property_import_batches WHERE idempotency_key = v_key AND equipment_count = 8), NULL);

  -- ---------------------------------------------------------------- 已匯入識別碼重送：不重複寫入
  r := pg_temp.imp(u_prop, rows, v_key, false);
  PERFORM pg_temp.chk('已匯入的識別碼重送：already_imported，不重複寫入', (r->>'ok')::boolean AND (r#>>'{data,already_imported}')::boolean AND (SELECT count(*) FROM ga_equipment WHERE name LIKE '[GAIM]%') = 8, r::text);
  r := pg_temp.imp(u_prop, rows, v_key, true);
  PERFORM pg_temp.chk('已匯入的識別碼重新預檢：回 already_imported，不顯示舊財產編號重複', (r->>'ok')::boolean AND (r#>>'{data,already_imported}')::boolean, r::text);

  -- ---------------------------------------------------------------- 同一交易內再正式匯入第二份檔（暫存表仍在，不可報 already exists）
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]第二份","quantity":2}'), 'gaim-2nd-' || md5(random()::text), false);
  PERFORM pg_temp.chk('同一交易內連續兩次正式匯入不報 already exists', (r->>'ok')::boolean AND (r#>>'{data,committed}')::boolean, r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]第二份","quantity":2}'), NULL, true);
  PERFORM pg_temp.chk('正式匯入後接著預檢也正常（同名同規格重用既有品號）', (r->>'ok')::boolean AND (r#>>'{data,rows,0,part_created}') = 'false', r::text);

  -- ---------------------------------------------------------------- 錯誤訊息與上限
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]S","quantity":2,"serial_number":"SN1"}', base || '{"row_no":3,"name":"[GAIM]L1","legacy_property_no":"GAIM-DUP"}', base || '{"row_no":4,"name":"[GAIM]L2","legacy_property_no":"GAIM-DUP"}'), NULL, true);
  PERFORM pg_temp.chk('數量>1 填序號、同檔舊財產編號重複各回報在正確的列', (r#>>'{data,errors,0,row_no}') = '2' AND (r#>>'{data,errors,1,row_no}') = '4' AND jsonb_array_length(r#>'{data,errors}') = 2, r#>>'{data,errors}');
  r := pg_temp.imp(u_prop, (SELECT jsonb_agg(base || jsonb_build_object('row_no', g + 1, 'name', '[GAIM]X' || g)) FROM generate_series(1, 2001) g), NULL, true);
  PERFORM pg_temp.chk('超過 2000 列回 400', (r->>'status') = '400', r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]Q","quantity":1000}'), NULL, true);
  PERFORM pg_temp.chk('單列數量超過 999 回報錯誤', jsonb_array_length(r#>'{data,errors}') = 1, r::text);
  r := pg_temp.imp(u_prop, '[]'::jsonb, NULL, true);
  PERFORM pg_temp.chk('空陣列回 400', (r->>'status') = '400', r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]K"}'), NULL, false);
  PERFORM pg_temp.chk('正式匯入沒有識別碼回 400', (r->>'status') = '400', r::text);

  RAISE EXCEPTION 'GAIM_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 400) END) ORDER BY n) FROM t_res);
END $$;
