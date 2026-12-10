-- 總務整併第二批 M3（補丁 114）的 DEV 整合驗證：全程在同一個交易內，最後用例外把結果帶出來，所以一定整筆回滾，不留任何資料。
-- 執行：node scripts/check-ga-b2-card-no-dev.cjs GAB2.card-issue.sql（有環境守衛，只連 DEV）。
-- 內容：卡品號擋數量出庫（USE_CARD_ISSUE）、卡池與數量池、選卡出庫（轉門市、出庫單號、事件、履行文件、冪等、超量、跨位置、替代品、序號、報廢單擋住）、07 設施卡出庫。
CREATE TEMP TABLE t_res (n serial, item text, ok boolean, detail text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.chk(p_item text, p_ok boolean, p_detail text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_res (item, ok, detail) VALUES (p_item, COALESCE(p_ok, false), p_detail)
$$;
CREATE OR REPLACE FUNCTION pg_temp.as_user(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN '' ELSE jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
END $$;
-- 拿「例外訊息」：執行一段 SQL，回傳它丟出的錯誤訊息（沒丟錯回 NULL）。
CREATE OR REPLACE FUNCTION pg_temp.err(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLERRM;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.mkpart(p_cat text, p_name text, p_brand text DEFAULT NULL, p_model text DEFAULT NULL, p_months integer DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_cat uuid; v_id uuid;
BEGIN
  SELECT id INTO v_cat FROM ga_item_categories WHERE code = p_cat;
  INSERT INTO ga_parts (name, part_code, base_unit, item_category_id, brand, model, default_warranty_months)
  VALUES (p_name, ga_next_part_code(v_cat), '個', v_cat, p_brand, p_model, p_months) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.mkeq(p_part uuid, p_store uuid, p_loc uuid, p_status text DEFAULT 'ACTIVE', p_date date DEFAULT NULL, p_serial text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO ga_equipment (store_id, inventory_location_id, name, part_id, status, purchased_at, serial_number)
  VALUES (p_store, p_loc, '[GAB2]卡', p_part, p_status, p_date, p_serial) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

DO $$
DECLARE
  u_ga uuid; u_m1 uuid; s1 uuid; l1 uuid; l2 uuid; ln1 text;
  c_scis uuid; role_ga uuid; perm uuid; pcode text;
  p_scis uuid; p_scis2 uuid; p_papr uuid; p_sign uuid;
  rq1 uuid; rq2 uuid; rq3 uuid; rq4 uuid; rq5 uuid;
  e1 uuid; e2 uuid; e3 uuid; e4 uuid; e5 uuid; e6 uuid; e7 uuid; e8 uuid; esign uuid;
  r jsonb; r2 jsonb; msg text; v_n integer; rec record; v_no text; v_ful uuid;
BEGIN
  -- ================================================================ 準備
  SELECT id INTO u_ga FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO u_m1 FROM profiles ORDER BY id OFFSET 1 LIMIT 1;
  SELECT id INTO s1 FROM stores WHERE is_active ORDER BY store_code LIMIT 1;
  SELECT id, name INTO l1, ln1 FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active ORDER BY code LIMIT 1;
  SELECT id INTO l2 FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active AND id <> l1 ORDER BY code LIMIT 1;
  -- DEV 清空（M7）後可能只剩一個庫存位置：不夠就在這個（整筆回滾的）交易內臨時補一個，不留資料。
  IF l1 IS NULL THEN INSERT INTO ga_inventory_locations (code, name, location_type, description) VALUES ('GAB2-TMP-WH1', '[GAB2]臨時倉1', 'CENTRAL_WAREHOUSE', 'GAB2 整合測試臨時倉庫（交易回滾）') RETURNING id INTO l1; END IF;
  IF l2 IS NULL THEN INSERT INTO ga_inventory_locations (code, name, location_type, description) VALUES ('GAB2-TMP-WH2', '[GAB2]臨時倉2', 'CENTRAL_WAREHOUSE', 'GAB2 整合測試臨時倉庫（交易回滾）') RETURNING id INTO l2; END IF;
  SELECT id INTO c_scis FROM ga_item_categories WHERE code = 'SCIS';
  IF u_ga IS NULL OR u_m1 IS NULL OR s1 IS NULL OR l1 IS NULL OR l2 IS NULL OR c_scis IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有足夠的帳號、門市、庫存位置與品類', false, format('u_ga=%s m1=%s s1=%s l1=%s l2=%s', u_ga, u_m1, s1, l1, l2));
    RAISE EXCEPTION 'GAB2_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gab2_ci', '[GAB2]出庫總務', 'tmp', true, false) RETURNING id INTO role_ga;
  FOR pcode IN SELECT unnest(ARRAY['general_affairs.part_fulfillment.manage', 'general_affairs.inventory_transaction.manage', 'general_affairs.part.view', 'general_affairs.part.manage', 'general_affairs.item_master.manage']) LOOP
    SELECT id INTO perm FROM permissions WHERE permissions.code = pcode;
    IF perm IS NOT NULL THEN INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm, true) ON CONFLICT DO NOTHING; END IF;
  END LOOP;
  DELETE FROM user_roles WHERE user_id IN (u_ga, u_m1);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_ga, role_ga, true);
  DELETE FROM store_managers WHERE user_id IN (u_ga, u_m1);
  INSERT INTO store_managers (user_id, store_id, role_type, is_primary) VALUES (u_m1, s1, 'store_manager', true);
  p_scis := pg_temp.mkpart('SCIS', '[GAB2]剪刀', 'MAX', 'S1');
  p_scis2 := pg_temp.mkpart('SCIS', '[GAB2]替代剪刀', 'MAX', 'S2');
  p_papr := pg_temp.mkpart('PAPR', '[GAB2]影印紙');
  p_sign := pg_temp.mkpart('SIGN', '[GAB2]招牌');
  e1 := pg_temp.mkeq(p_scis, NULL, l1, 'IN_STOCK', DATE '2026-12-01');
  e2 := pg_temp.mkeq(p_scis, NULL, l1, 'IN_STOCK', DATE '2026-12-02');
  e3 := pg_temp.mkeq(p_scis, NULL, l1, 'IN_STOCK', DATE '2026-12-03');
  e4 := pg_temp.mkeq(p_scis, NULL, l2, 'IN_STOCK', DATE '2026-12-04');
  e5 := pg_temp.mkeq(p_scis, NULL, l2, 'IN_STOCK', DATE '2026-12-05');
  e6 := pg_temp.mkeq(p_scis2, NULL, l1, 'IN_STOCK', DATE '2026-12-05');
  e7 := pg_temp.mkeq(p_scis, s1, NULL, 'ACTIVE', DATE '2026-12-05');
  esign := pg_temp.mkeq(p_sign, NULL, l1, 'IN_STOCK', DATE '2026-12-05');
  INSERT INTO ga_service_requests (store_id, created_by, request_type, title, description, resource_type, part_id, desired_quantity, desired_unit, main_status, intake_route)
  VALUES (s1, u_m1, 'PURCHASE_SUPPLEMENT', '[GAB2]要剪刀', 'x', 'PART', p_scis, 3, '個', 'ACCEPTED', 'STOCK_ISSUE') RETURNING id INTO rq1;
  INSERT INTO ga_service_requests (store_id, created_by, request_type, title, description, resource_type, part_id, desired_quantity, desired_unit, main_status, intake_route)
  VALUES (s1, u_m1, 'PURCHASE_SUPPLEMENT', '[GAB2]要剪刀（替代）', 'x', 'PART', p_scis, 2, '個', 'ACCEPTED', 'STOCK_ISSUE') RETURNING id INTO rq2;
  INSERT INTO ga_service_requests (store_id, created_by, request_type, title, description, resource_type, part_id, desired_quantity, desired_unit, main_status, intake_route)
  VALUES (s1, u_m1, 'PURCHASE_SUPPLEMENT', '[GAB2]要影印紙', 'x', 'PART', p_papr, 5, '包', 'ACCEPTED', 'STOCK_ISSUE') RETURNING id INTO rq3;
  INSERT INTO ga_service_requests (store_id, created_by, request_type, title, description, resource_type, part_id, desired_quantity, desired_unit, main_status, intake_route)
  VALUES (s1, u_m1, 'PURCHASE_SUPPLEMENT', '[GAB2]要招牌', 'x', 'PART', p_sign, 1, '個', 'ACCEPTED', 'STOCK_ISSUE') RETURNING id INTO rq4;
  INSERT INTO ga_service_requests (store_id, created_by, request_type, title, description, resource_type, part_id, desired_quantity, desired_unit, main_status, intake_route)
  VALUES (s1, u_m1, 'PURCHASE_SUPPLEMENT', '[GAB2]未分流', 'x', 'PART', p_scis, 1, '個', 'ACCEPTED', NULL) RETURNING id INTO rq5;
  PERFORM pg_temp.chk('準備：測試帳號、品號、倉庫卡與需求單已建立（交易內，回滾）', true, NULL);
  PERFORM pg_temp.as_user(u_ga);

  -- ================================================================ A. 卡品號擋數量出庫
  PERFORM pg_temp.chk('A1 ga_part_is_card_only：剪刀（02）與招牌（07）是卡品號、影印紙（03）不是', ga_part_is_card_only(p_scis) AND ga_part_is_card_only(p_sign) AND NOT ga_part_is_card_only(p_papr) AND NOT ga_part_is_card_only(NULL), NULL);
  r := ga_ws_req_stock_issue(rq1, l1, p_scis, 1, 'BASE', NULL, NULL, NULL, 'gab2-si-1');
  PERFORM pg_temp.chk('A2 卡品號數量出庫回 409 USE_CARD_ISSUE', (r->>'status')::int = 409 AND r->>'code' = 'USE_CARD_ISSUE', r::text);
  r := ga_ws_req_stock_issue(rq3, l1, p_papr, 1, 'BASE', NULL, NULL, NULL, 'gab2-si-2');
  PERFORM pg_temp.chk('A3 影印紙（03）不被卡守衛擋（沒庫存會是別的錯）', COALESCE(r->>'code', '') <> 'USE_CARD_ISSUE', r::text);
  PERFORM pg_temp.chk('A4 工單領料函式內含 USE_CARD_TRANSFER 守衛', (SELECT position('USE_CARD_TRANSFER' IN prosrc) > 0 FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_wo_issue_part(uuid,uuid,uuid,numeric,text,text,text,text,timestamp with time zone)')), NULL);

  -- ================================================================ B. 卡池與數量池
  r := ga_ws_req_issuable_cards(rq1, NULL, NULL, 500);
  PERFORM pg_temp.chk('B1 可選的卡 5 張全可出，最舊的在前', (r->>'ok')::boolean AND (r->'data'->>'total')::int = 5 AND (r->'data'->>'available')::int = 5 AND r->'data'->'cards'->0->>'id' = e1::text AND r->'data'->'cards'->4->>'id' = e5::text, left(r::text, 300));
  r := ga_ws_req_issuable_cards(rq1, NULL, l2, 500);
  PERFORM pg_temp.chk('B2 只看一個位置：該位置 2 張', (r->'data'->>'total')::int = 2, r::text);
  r := ga_ws_req_issuable_cards(rq1, p_scis2, NULL, 500);
  PERFORM pg_temp.chk('B3 替代品號的卡另外查（1 張）且標示替代', (r->'data'->>'total')::int = 1 AND (r->'data'->'part'->>'is_substitute')::boolean, r::text);
  r := ga_ws_req_issue_pools(rq1, NULL);
  PERFORM pg_temp.chk('B4 池：剪刀 card_only、兩個位置各 3 與 2 張、沒有數量池、剩餘 3', (r->'data'->>'card_only')::boolean AND jsonb_array_length(r->'data'->'card_pools') = 2 AND (r->'data'->>'remaining')::numeric = 3 AND jsonb_array_length(r->'data'->'qty_pools') = 0, left(r::text, 400));
  r := ga_ws_req_issue_pools(rq3, NULL);
  PERFORM pg_temp.chk('B5 池：影印紙不是 card_only', NOT (r->'data'->>'card_only')::boolean, r::text);
  PERFORM pg_temp.as_user(u_m1);
  r := ga_ws_req_issuable_cards(rq1, NULL, NULL, 500);
  PERFORM pg_temp.chk('B6 沒有料件處理管理權限的人看不到卡池（403）', (r->>'status')::int = 403, r::text);
  PERFORM pg_temp.as_user(u_ga);

  -- ================================================================ C. 選卡出庫（需求 3 把）
  PERFORM pg_temp.as_user(u_m1);
  r := ga_ws_req_card_issue(rq1, jsonb_build_array(e1), NULL, NULL, 'gab2-ci-0');
  PERFORM pg_temp.chk('C0 沒有權限的人不能出庫（403）', (r->>'status')::int = 403, r::text);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_req_card_issue(rq1, jsonb_build_array(e1, e2), NULL, '[GAB2]第一次', 'gab2-ci-1');
  v_no := r->'data'->>'issue_no';
  PERFORM pg_temp.chk('C1 選 2 張卡出庫成功（201），出庫單號 CIS-日期-流水', (r->>'ok')::boolean AND (r->>'status')::int = 201 AND v_no ~ '^CIS-[0-9]{8}-[0-9]{3}$' AND (r->'data'->>'card_count')::int = 2 AND jsonb_array_length(r->'data'->'cards') = 2, left(r::text, 400));
  PERFORM pg_temp.chk('C2 卡轉到門市：store_id、無倉庫位置、使用中；卡號財產編號不變', (SELECT count(*) = 2 FROM ga_equipment WHERE id IN (e1, e2) AND store_id = s1 AND inventory_location_id IS NULL AND status = 'ACTIVE' AND source_request_id = rq1 AND asset_code ~ '^SCIS[0-9]{8}[0-9]{3}$'), NULL);
  PERFORM pg_temp.chk('C3 卡的財產編號與卡號沒被改（和出庫單快照一致）', (SELECT count(*) = 2 FROM ga_card_issue_items i JOIN ga_equipment e ON e.id = i.equipment_id WHERE i.issue_id = (r->'data'->>'issue_id')::uuid AND i.asset_code = e.asset_code AND i.property_no IS NOT DISTINCT FROM e.property_no AND i.from_place = ln1), NULL);
  SELECT count(*) INTO v_n FROM ga_asset_events WHERE event_type = 'CARD_ISSUED' AND asset_id IN (e1, e2) AND note = '出庫單 ' || v_no AND from_place = ln1;
  PERFORM pg_temp.chk('C4 每張卡寫一筆 CARD_ISSUED 事件（含來源位置與出庫單號）', v_n = 2, v_n::text);
  SELECT f.id INTO v_ful FROM ga_part_fulfillments f WHERE f.request_id = rq1;
  PERFORM pg_temp.chk('C5 履行文件：STOCK_ISSUE、單號＝出庫單號、數量 2；履行量 2', (SELECT count(*) = 1 FROM ga_part_fulfillment_documents WHERE fulfillment_id = v_ful AND document_type = 'STOCK_ISSUE' AND document_no = v_no AND quantity = 2) AND (SELECT fulfilled_quantity = 2 FROM ga_part_fulfillments WHERE id = v_ful), NULL);
  PERFORM pg_temp.chk('C6 需求單進入處理中', (SELECT main_status = 'IN_PROGRESS' FROM ga_service_requests WHERE id = rq1), NULL);
  r2 := ga_ws_req_card_issue(rq1, jsonb_build_array(e1, e2), NULL, '[GAB2]第一次', 'gab2-ci-1');
  SELECT count(*) INTO v_n FROM ga_asset_events WHERE event_type = 'CARD_ISSUED' AND asset_id IN (e1, e2);
  PERFORM pg_temp.chk('C7 同一防重複識別重送：回原出庫單、不重複寫入', (r2->>'idempotent_replay')::boolean AND r2->'data'->>'issue_no' = v_no AND v_n = 2 AND (SELECT count(*) = 1 FROM ga_card_issues WHERE request_id = rq1), left(r2::text, 300));
  r := ga_ws_req_card_issue(rq1, jsonb_build_array(e1), NULL, NULL, 'gab2-ci-2');
  PERFORM pg_temp.chk('C8 已出庫的卡再選：409 CARD_NOT_IN_STOCK', (r->>'status')::int = 409 AND r->>'code' = 'CARD_NOT_IN_STOCK', r::text);
  r := ga_ws_req_card_issue(rq1, jsonb_build_array(e3, e4), NULL, NULL, 'gab2-ci-3');
  PERFORM pg_temp.chk('C9 超過剩餘需求量：409 OVER_REQUEST，卡原封不動', (r->>'status')::int = 409 AND r->>'code' = 'OVER_REQUEST' AND (SELECT count(*) = 2 FROM ga_equipment WHERE id IN (e3, e4) AND status = 'IN_STOCK'), r::text);
  r := ga_ws_req_card_issue(rq1, jsonb_build_array(e4), NULL, NULL, 'gab2-ci-4');
  PERFORM pg_temp.chk('C10 跨位置的卡一樣可出，湊滿 3 把', (r->>'ok')::boolean AND (SELECT fulfilled_quantity = 3 FROM ga_part_fulfillments WHERE id = v_ful) AND (SELECT count(*) = 2 FROM ga_card_issues WHERE request_id = rq1), left(r::text, 300));
  r := ga_ws_req_card_issue(rq1, jsonb_build_array(e3), NULL, NULL, 'gab2-ci-5');
  PERFORM pg_temp.chk('C11 已經出滿再出：409 OVER_REQUEST', (r->>'status')::int = 409 AND r->>'code' = 'OVER_REQUEST', r::text);

  -- ================================================================ D. 輸入與狀態檢查
  r := ga_ws_req_card_issue(rq2, '[]'::jsonb, NULL, NULL, 'gab2-d-1');
  PERFORM pg_temp.chk('D1 沒選卡：400 CARDS_REQUIRED', r->>'code' = 'CARDS_REQUIRED', r::text);
  r := ga_ws_req_card_issue(rq2, jsonb_build_array('abc'), NULL, NULL, 'gab2-d-2');
  PERFORM pg_temp.chk('D2 識別碼格式錯：400 CARDS_INVALID', r->>'code' = 'CARDS_INVALID', r::text);
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e5, e5), NULL, NULL, 'gab2-d-3');
  PERFORM pg_temp.chk('D3 重複選同一張：400 CARDS_DUPLICATED', r->>'code' = 'CARDS_DUPLICATED', r::text);
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(gen_random_uuid()), NULL, NULL, 'gab2-d-4');
  PERFORM pg_temp.chk('D4 找不到的卡：404 CARD_NOT_FOUND', r->>'code' = 'CARD_NOT_FOUND', r::text);
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e5), NULL, NULL, NULL);
  PERFORM pg_temp.chk('D5 缺防重複識別碼：400', r->>'code' = 'IDEMPOTENCY_KEY_REQUIRED', r::text);
  r := ga_ws_req_card_issue(rq5, jsonb_build_array(e5), NULL, NULL, 'gab2-d-6');
  PERFORM pg_temp.chk('D6 需求單還沒分流為庫存出庫：409 INVALID_STATE', r->>'code' = 'INVALID_STATE', r::text);
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e7), NULL, NULL, 'gab2-d-7');
  PERFORM pg_temp.chk('D7 已經在門市的卡不能選：409 CARD_NOT_IN_STOCK', r->>'code' = 'CARD_NOT_IN_STOCK', r::text);
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e6), NULL, NULL, 'gab2-d-8');
  PERFORM pg_temp.chk('D8 替代品沒填原因：422 SUBSTITUTE_REASON_REQUIRED', (r->>'status')::int = 422 AND r->>'code' = 'SUBSTITUTE_REASON_REQUIRED', r::text);
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e6), '[GAB2]原品號缺貨', NULL, 'gab2-d-9');
  PERFORM pg_temp.chk('D9 替代品填原因就能出，出庫單留原因', (r->>'ok')::boolean AND (SELECT substitute_reason = '[GAB2]原品號缺貨' FROM ga_card_issues WHERE id = (r->'data'->>'issue_id')::uuid), left(r::text, 300));
  -- 進行中的設備轉移單或報廢單擋住
  INSERT INTO ga_equipment_scrap_orders (scrap_no, equipment_id, equipment_name, equipment_code, status, reason, disposal_method, created_by, created_by_name)
  SELECT 'GAB2-SCRAP-1', id, name, asset_code, 'DRAFT', '[GAB2]測試', 'DISCARD', u_ga, 'x' FROM ga_equipment WHERE id = e5;
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e5), NULL, NULL, 'gab2-d-10');
  PERFORM pg_temp.chk('D10 卡有進行中的報廢單：409 CARD_BLOCKED，且卡池標示被擋', r->>'code' = 'CARD_BLOCKED' AND (SELECT sum((p->>'blocked')::int) = 1 FROM jsonb_array_elements(ga_ws_req_issue_pools(rq2, NULL)->'data'->'card_pools') p), r::text);
  DELETE FROM ga_equipment_scrap_orders WHERE equipment_id = e5;
  -- 品類要序號
  UPDATE ga_item_categories SET requires_serial_number = true WHERE id = c_scis;
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e5), NULL, NULL, 'gab2-d-11');
  PERFORM pg_temp.chk('D11 品類要序號、卡沒序號：422 SERIAL_REQUIRED', (r->>'status')::int = 422 AND r->>'code' = 'SERIAL_REQUIRED', r::text);
  PERFORM pg_temp.chk('D12 可選的卡清單標示缺序號被擋', NOT (SELECT (c->>'can_issue')::boolean FROM jsonb_array_elements(ga_ws_req_issuable_cards(rq2, NULL, NULL, 500)->'data'->'cards') c LIMIT 1), NULL);
  UPDATE ga_equipment SET serial_number = 'GAB2-SN-5' WHERE id = e5;
  r := ga_ws_req_card_issue(rq2, jsonb_build_array(e5), NULL, NULL, 'gab2-d-13');
  PERFORM pg_temp.chk('D13 補了序號就能出庫（序號留在出庫單快照）', (r->>'ok')::boolean AND (SELECT serial_number = 'GAB2-SN-5' FROM ga_card_issue_items WHERE issue_id = (r->'data'->>'issue_id')::uuid), left(r::text, 300));
  UPDATE ga_item_categories SET requires_serial_number = false WHERE id = c_scis;

  -- ================================================================ E. 設施（07）卡也能由需求單出庫到門市
  r := ga_ws_req_card_issue(rq4, jsonb_build_array(esign), NULL, NULL, 'gab2-e-1');
  PERFORM pg_temp.chk('E1 07 設施卡選卡出庫到門市成功（出庫不受設備轉移單「只能轉門市」限制）', (r->>'ok')::boolean AND (SELECT store_id = s1 AND status = 'ACTIVE' FROM ga_equipment WHERE id = esign), left(r::text, 300));
  PERFORM pg_temp.chk('E2 出庫單權限：只給 SELECT、不能直接寫', has_table_privilege('authenticated', 'public.ga_card_issues', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.ga_card_issues', 'INSERT') AND NOT has_table_privilege('authenticated', 'public.ga_card_issue_items', 'INSERT'), NULL);
  PERFORM pg_temp.chk('E3 取號函式只有 service_role 能執行', NOT has_function_privilege('authenticated', 'public.ga_next_card_issue_no()', 'EXECUTE'), NULL);

  RAISE EXCEPTION 'GAB2_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
END $$;
