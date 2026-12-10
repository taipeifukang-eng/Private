-- 期初建檔匯入（ga_ws_property_opening_import，第二批 M4＝補丁 115 的 v3：卡號用品類碼、不再有設備分類與料件分類、允許 07 與庫存中 IN_STOCK）的 DEV 整合驗證：全程在同一個交易內，最後用例外把結果帶出，所以一定整筆回滾，不留任何資料。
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
  v_store text; v_cat text; v_cat2 text; v_loc text; v_part_legacy uuid; v_c3 uuid;
  base jsonb; r jsonb; rows jsonb; v_fp0 text; v_fp1 text; n0 integer; n1 integer; codes text[]; v_key text := 'gaim-' || md5(random()::text);
  v_src text; v_dept text; v_bad integer; v_cat_id uuid; v_serials integer; v_subs integer[]; v_ids integer;
BEGIN
  SELECT id INTO u_prop FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO u_none FROM profiles ORDER BY id OFFSET 1 LIMIT 1;
  SELECT store_code INTO v_store FROM stores WHERE is_active AND store_code IS NOT NULL ORDER BY store_code LIMIT 1;
  SELECT code INTO v_cat FROM ga_item_categories WHERE is_active AND mgmt_code IN ('01', '02', '06') ORDER BY code LIMIT 1;
  SELECT code INTO v_cat2 FROM ga_item_categories WHERE is_active AND mgmt_code IN ('01', '02', '06') AND code <> v_cat ORDER BY code LIMIT 1;
  SELECT code INTO v_loc FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active ORDER BY code LIMIT 1;
  UPDATE ga_item_categories SET requires_brand = false, requires_model = false, requires_serial_number = false WHERE code IN (v_cat, v_cat2);
  IF u_prop IS NULL OR u_none IS NULL OR v_store IS NULL OR v_cat IS NULL OR v_cat2 IS NULL OR v_loc IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有足夠的帳號、門市、品類、庫存位置', false, format('prop=%s none=%s store=%s cat=%s cat2=%s loc=%s', u_prop, u_none, v_store, v_cat, v_cat2, v_loc));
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
                             'useful_life_years', 5, 'store_code', v_store, 'brand', 'GAIM', 'model', 'G1');

  -- ---------------------------------------------------------------- 權限不足 403
  r := pg_temp.imp(u_none, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]無權限"}'), NULL, true);
  PERFORM pg_temp.chk('沒有財產管理權限回 403', (r->>'status') = '403' AND NOT (r->>'ok')::boolean, r::text);
  r := pg_temp.imp(NULL, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]未登入"}'), NULL, true);
  PERFORM pg_temp.chk('未登入回 401', (r->>'status') = '401', r::text);

  -- ---------------------------------------------------------------- 預檢不留資料（含兩次預檢，驗證暫存表不會 already exists）
  SELECT md5((SELECT COALESCE(string_agg(concat_ws('|', item_category_id, last_value), ',' ORDER BY item_category_id), '') FROM ga_item_part_seq)
          || (SELECT COALESCE(string_agg(concat_ws('|', property_type, asset_class_code, last_value), ',' ORDER BY property_type, asset_class_code), '') FROM ga_property_serials)
          || (SELECT COALESCE(string_agg(concat_ws('|', item_category_id, acquired_on, last_value), ',' ORDER BY item_category_id, acquired_on), '') FROM ga_card_no_seq)) INTO v_fp0;
  SELECT count(*) INTO n0 FROM ga_equipment WHERE name LIKE '[GAIM]%';
  rows := jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]預檢A"}', base || '{"row_no":3,"name":"[GAIM]預檢B","quantity":3}');
  r := pg_temp.imp(u_prop, rows, NULL, true);
  PERFORM pg_temp.chk('預檢成功、無錯誤、不寫入', (r->>'ok')::boolean AND jsonb_array_length(r#>'{data,errors}') = 0 AND NOT (r#>>'{data,committed}')::boolean AND (r#>>'{data,equipment_count}') = '4', r::text);
  r := pg_temp.imp(u_prop, rows, NULL, true);
  PERFORM pg_temp.chk('同一交易內第二次預檢不報 already exists', (r->>'ok')::boolean AND (r#>>'{data,equipment_count}') = '4', r::text);
  SELECT md5((SELECT COALESCE(string_agg(concat_ws('|', item_category_id, last_value), ',' ORDER BY item_category_id), '') FROM ga_item_part_seq)
          || (SELECT COALESCE(string_agg(concat_ws('|', property_type, asset_class_code, last_value), ',' ORDER BY property_type, asset_class_code), '') FROM ga_property_serials)
          || (SELECT COALESCE(string_agg(concat_ws('|', item_category_id, acquired_on, last_value), ',' ORDER BY item_category_id, acquired_on), '') FROM ga_card_no_seq)) INTO v_fp1;
  SELECT count(*) INTO n1 FROM ga_equipment WHERE name LIKE '[GAIM]%';
  PERFORM pg_temp.chk('預檢後設備與三個序號表（品號、財產、卡號流水）都沒變', n0 = n1 AND v_fp0 = v_fp1, format('設備 %s→%s 指紋 %s→%s', n0, n1, v_fp0, v_fp1));
  PERFORM pg_temp.chk('預檢後沒有留下新品號', NOT EXISTS (SELECT 1 FROM ga_parts WHERE name LIKE '[GAIM]%'), NULL);

  -- ---------------------------------------------------------------- 有錯整批不寫入（正式寫入模式也一樣）
  rows := jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]有錯A"}', base || '{"row_no":3,"name":""}', base || '{"row_no":4,"name":"[GAIM]有錯C"}');
  r := pg_temp.imp(u_prop, rows, 'gaim-err-' || md5(random()::text), false);
  PERFORM pg_temp.chk('有錯誤時整批不寫入（committed=false、帶出第 3 列錯誤）', (r->>'ok')::boolean AND NOT (r#>>'{data,committed}')::boolean AND (r#>>'{data,errors,0,row_no}') = '3'
    AND NOT EXISTS (SELECT 1 FROM ga_equipment WHERE name LIKE '[GAIM]%') AND NOT EXISTS (SELECT 1 FROM ga_parts WHERE name LIKE '[GAIM]%'), r::text);

  -- ---------------------------------------------------------------- 混合檔：舊品號沒品類＋填品類代碼，同時有同品類新品號（修正前會撞號 23505）
  INSERT INTO ga_parts (name, part_code, base_unit) VALUES ('[GAIM]舊料件', 'GAIMLEGACY1', '台') RETURNING id INTO v_part_legacy;
  INSERT INTO ga_parts (name, part_code, base_unit) VALUES ('[GAIM]舊料件2', 'GAIMLEGACY2', '台');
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
  PERFORM pg_temp.chk('卡號格式：品類碼 4 碼＋取得日期 20250304＋流水 3 碼', (SELECT count(*) = 8 FROM ga_equipment WHERE name LIKE '[GAIM]%' AND asset_code ~ '^[A-Z]{4}20250304[0-9]{3}$'), (SELECT string_agg(asset_code, ',') FROM ga_equipment WHERE name LIKE '[GAIM]%'));
  PERFORM pg_temp.chk('舊設備分類欄位（category_id）寫空、新品號的舊料件分類寫空（M8 之後欄位已刪，用 to_jsonb 讀取，兩種狀態都能跑）', NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.name LIKE '[GAIM]%' AND to_jsonb(e)->>'category_id' IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM ga_parts p WHERE p.name LIKE '[GAIM]新品%' AND to_jsonb(p)->>'category_id' IS NOT NULL), NULL);
  PERFORM pg_temp.chk('卡號流水表同步前進（同品類同日最後一號＝該日最大流水）', (SELECT count(*) = count(*) FILTER (WHERE s.last_value >= m.mx) FROM ga_card_no_seq s JOIN (SELECT left(asset_code, 4) AS cc, max(right(asset_code, 3)::int) AS mx FROM ga_equipment WHERE name LIKE '[GAIM]%' GROUP BY 1) m ON s.acquired_on = DATE '2025-03-04' AND s.item_category_id = (SELECT id FROM ga_item_categories WHERE code = m.cc)), NULL);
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

  -- ---------------------------------------------------------------- 第二批 M4：舊欄位忽略、07 設施、庫存中、品類旗標、999 上限、舊 Excel 匯入停用
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]舊欄位","equipment_category_code":"NOPE","part_category_code":"NOPE"}'), NULL, true);
  PERFORM pg_temp.chk('舊欄位 equipment_category_code／part_category_code 有填也忽略、不報錯', (r->>'ok')::boolean AND jsonb_array_length(r#>'{data,errors}') = 0, r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array((base - 'store_code') || jsonb_build_object('row_no', 2, 'name', '[GAIM]庫存位置沒填狀態', 'location', v_loc)), 'gaim-wh-' || md5(random()::text), false);
  PERFORM pg_temp.chk('庫存位置的卡沒填狀態：預設庫存中（IN_STOCK）', (r->>'ok')::boolean AND (r#>>'{data,committed}')::boolean AND EXISTS (SELECT 1 FROM ga_equipment WHERE name = '[GAIM]庫存位置沒填狀態' AND status = 'IN_STOCK' AND inventory_location_id IS NOT NULL), r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array((base - 'store_code') || jsonb_build_object('row_no', 2, 'name', '[GAIM]庫存位置填使用中', 'location', v_loc, 'status', 'ACTIVE')), 'gaim-wh2-' || md5(random()::text), false);
  PERFORM pg_temp.chk('庫存位置的卡明確填使用中：照填', (r->>'ok')::boolean AND EXISTS (SELECT 1 FROM ga_equipment WHERE name = '[GAIM]庫存位置填使用中' AND status = 'ACTIVE'), r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]門市填庫存中","status":"IN_STOCK"}'), NULL, true);
  PERFORM pg_temp.chk('放在門市卻填庫存中：回報錯誤', (r#>>'{data,errors,0,error}') LIKE '%庫存中%庫存位置%', r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]狀態亂填","status":"WHATEVER"}'), NULL, true);
  PERFORM pg_temp.chk('狀態不在允許清單：回報錯誤（含庫存中）', (r#>>'{data,errors,0,error}') LIKE '%庫存中%', r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array((base || jsonb_build_object('item_category_code', 'SIGN', 'row_no', 2, 'name', '[GAIM]招牌'))), 'gaim-sign-' || md5(random()::text), false);
  PERFORM pg_temp.chk('07 設施品類（SIGN）一律建卡，卡號 SIGN 開頭、財產編號用品類預設資產分類碼', (r->>'ok')::boolean AND (r#>>'{data,committed}')::boolean AND EXISTS (SELECT 1 FROM ga_equipment WHERE name = '[GAIM]招牌' AND asset_code ~ '^SIGN20250304[0-9]{3}$' AND property_no IS NOT NULL), r::text);
  UPDATE ga_item_categories SET requires_serial_number = true, requires_brand = true WHERE code = v_cat2;
  r := pg_temp.imp(u_prop, jsonb_build_array(((base || jsonb_build_object('item_category_code', v_cat2, 'row_no', 2, 'name', '[GAIM]要序號')) - 'brand')), NULL, true);
  PERFORM pg_temp.chk('品類要品牌：本列沒填、品號也沒有就被擋', (r#>>'{data,errors,0,error}') LIKE '%品牌%', r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array((base || jsonb_build_object('item_category_code', v_cat2, 'row_no', 2, 'name', '[GAIM]要序號'))), NULL, true);
  PERFORM pg_temp.chk('品類要序號：門市的卡沒填序號被擋', (r#>>'{data,errors,0,error}') LIKE '%序號%', r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array((base - 'store_code') || jsonb_build_object('item_category_code', v_cat2, 'row_no', 2, 'name', '[GAIM]要序號倉庫', 'location', v_loc)), NULL, true);
  PERFORM pg_temp.chk('品類要序號：庫存中的卡可以先不填', jsonb_array_length(r#>'{data,errors}') = 0, r::text);
  UPDATE ga_item_categories SET requires_serial_number = false, requires_brand = false WHERE code = v_cat2;
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('item_category_code', v_cat2, 'acquired_at', '2031-01-01', 'row_no', 2, 'name', '[GAIM]滿 999', 'quantity', 999), base || jsonb_build_object('item_category_code', v_cat2, 'acquired_at', '2031-01-01', 'row_no', 3, 'name', '[GAIM]滿 999 再一張')), NULL, true);
  PERFORM pg_temp.chk('同品類同日第 1000 張：回報卡號流水已達上限 999（第 3 列）', jsonb_array_length(r#>'{data,errors}') = 1 AND (r#>>'{data,errors,0,row_no}') = '3' AND (r#>>'{data,errors,0,error}') LIKE '%999%', r#>>'{data,errors}');
  INSERT INTO ga_equipment (store_id, name, asset_code) SELECT id, '[GAIM]手動卡號', 'MONI20310202007' FROM stores WHERE is_active LIMIT 1;
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('item_category_code', (SELECT code FROM ga_item_categories WHERE code = 'MONI'), 'acquired_at', '2031-02-02', 'row_no', 2, 'name', '[GAIM]接號')), 'gaim-mx-' || md5(random()::text), false);
  PERFORM pg_temp.chk('現有最大流水 007 之後接 008（流水表沒有也一樣）', (r->>'ok')::boolean AND EXISTS (SELECT 1 FROM ga_equipment WHERE name = '[GAIM]接號' AND asset_code = 'MONI20310202008'), r::text);
  PERFORM set_config('request.jwt.claim.sub', u_prop::text, true);
  r := public.ga_ws_import_assets(jsonb_build_array('{"kind":"EQUIPMENT","row_no":2,"name":"[GAIM]舊匯入"}'::jsonb, '{"kind":"FACILITY","row_no":3,"name":"[GAIM]舊匯入設施"}'::jsonb), 'x.xlsx', 'gaim-old-' || md5(random()::text), false);
  PERFORM pg_temp.chk('舊 Excel 匯入全部拒收：每列回「已停用」、不寫入', (r->>'ok')::boolean AND NOT (r#>>'{data,committed}')::boolean AND jsonb_array_length(r#>'{data,errors}') = 2 AND (r#>>'{data,errors,0,error}') LIKE '%已停用%'
    AND NOT EXISTS (SELECT 1 FROM ga_equipment WHERE name LIKE '[GAIM]舊匯入%') AND NOT EXISTS (SELECT 1 FROM ga_facilities WHERE name LIKE '[GAIM]舊匯入%'), r::text);

  -- ---------------------------------------------------------------- 補丁 128（2026-12-10）：期初建檔的倉庫卡也要出貼標待辦
  -- 規則：標籤規格 NONE → COMPLETED；庫存位置（倉庫）→ NEEDS_EQUIPMENT_PHOTO；門市 → NEEDS_EQUIPMENT_PHOTO；總部使用單位 → COMPLETED
  SELECT code INTO v_dept FROM organization_units WHERE status = 'active' ORDER BY code LIMIT 1;
  r := pg_temp.imp(u_prop, jsonb_build_array(base || '{"row_no":2,"name":"[GAIM]貼標門市"}', (base - 'store_code') || jsonb_build_object('row_no', 3, 'name', '[GAIM]貼標倉庫', 'location', v_loc)), 'gaim-lbl-' || md5(random()::text), false);
  PERFORM pg_temp.chk('貼標待辦：期初匯入成功（門市卡＋倉庫卡）', (r->>'ok')::boolean AND (r#>>'{data,committed}')::boolean, r::text);
  PERFORM pg_temp.chk('貼標待辦：倉庫卡（IN_STOCK）→ NEEDS_EQUIPMENT_PHOTO', EXISTS (SELECT 1 FROM ga_equipment WHERE name = '[GAIM]貼標倉庫' AND status = 'IN_STOCK' AND onboarding_status = 'NEEDS_EQUIPMENT_PHOTO'), (SELECT onboarding_status FROM ga_equipment WHERE name = '[GAIM]貼標倉庫'));
  PERFORM pg_temp.chk('貼標待辦：門市卡 → NEEDS_EQUIPMENT_PHOTO', EXISTS (SELECT 1 FROM ga_equipment WHERE name = '[GAIM]貼標門市' AND onboarding_status = 'NEEDS_EQUIPMENT_PHOTO'), (SELECT onboarding_status FROM ga_equipment WHERE name = '[GAIM]貼標門市'));
  PERFORM pg_temp.chk('貼標待辦：兩張卡都在待辦資料來源（onboarding_status 非 COMPLETED）', (SELECT count(*) FROM ga_equipment WHERE name LIKE '[GAIM]貼標%' AND onboarding_status <> 'COMPLETED' AND deleted_at IS NULL) = 2, NULL);
  UPDATE ga_item_categories SET label_spec = 'NONE' WHERE code = v_cat2;
  r := pg_temp.imp(u_prop, jsonb_build_array((base || jsonb_build_object('item_category_code', v_cat2, 'row_no', 2, 'name', '[GAIM]免貼標門市')),
                                              (base - 'store_code') || jsonb_build_object('item_category_code', v_cat2, 'row_no', 3, 'name', '[GAIM]免貼標倉庫', 'location', v_loc)), 'gaim-lbl2-' || md5(random()::text), false);
  PERFORM pg_temp.chk('貼標待辦：標籤規格 NONE 的卡（門市與倉庫）→ COMPLETED', (r->>'ok')::boolean AND (SELECT count(*) FROM ga_equipment WHERE name LIKE '[GAIM]免貼標%' AND onboarding_status = 'COMPLETED') = 2, r::text);
  IF v_dept IS NOT NULL THEN
    r := pg_temp.imp(u_prop, jsonb_build_array((base - 'store_code') || jsonb_build_object('row_no', 2, 'name', '[GAIM]貼標總部', 'department', v_dept)), 'gaim-lbl3-' || md5(random()::text), false);
    PERFORM pg_temp.chk('貼標待辦：總部使用單位的卡 → COMPLETED', (r->>'ok')::boolean AND EXISTS (SELECT 1 FROM ga_equipment WHERE name = '[GAIM]貼標總部' AND use_department_id IS NOT NULL AND onboarding_status = 'COMPLETED'), r::text);
  ELSE
    PERFORM pg_temp.chk('貼標待辦：總部使用單位的卡 → COMPLETED（DEV 沒有可用組織單位，略過）', true, NULL);
  END IF;
  PERFORM pg_temp.chk('貼標待辦：函式本文含 128 的新規則', (SELECT position($q$WHEN o.holder = 'WAREHOUSE' OR o.store_id IS NOT NULL THEN 'NEEDS_EQUIPMENT_PHOTO'$q$ IN prosrc) > 0 FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)')), NULL);

  RAISE EXCEPTION 'GAIM_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 400) END) ORDER BY n) FROM t_res);
END $$;
