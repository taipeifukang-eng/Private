-- 總務整併第二批 M1／M2（補丁 112、113）的 DEV 整合驗證：全程在同一個交易內，最後用例外把結果帶出來，所以一定整筆回滾，不留任何資料。
-- 執行：node scripts/check-ga-b2-card-no-dev.cjs（有環境守衛，只連 DEV）。
-- 內容：新卡號（格式、同日流水、999 上限、台北日、掃現有最大值）、ga_validate_equipment 新版（品號帶品牌型號、旗標、IN_STOCK 序號例外）、
--      ga_part_needs_card 資料點（與 TS needsEquipmentCard 等價）、採購驗收入庫即建卡（卡／數量庫存並存、替代品、序號、200 張上限、非整數、直送只許卡品項、配發停用、作廢被擋）、
--      庫存護欄 CARD_PART_NO_QTY、轉移（設施 07 只能轉門市、IN_STOCK／ACTIVE 切換、卡號財產編號不變）、貼標說明與範例圖 RPC、品類旗標儲存。
-- 作法：借用 DEV 既有的幾個 profiles，在交易內臨時給它們角色、權限、店長名單與測試資料（全部回滾），用 auth.uid() 模擬登入後直接呼叫 ga_ws_* 函式。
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
  u_ga uuid; u_m1 uuid; u_m2 uuid;
  s1 uuid; s2 uuid; d1 uuid; l1 uuid; l2 uuid;
  c_moni uuid; c_prnt uuid; c_papr uuid; c_hdmi uuid; c_scis uuid; c_sign uuid;
  p_moni uuid; p_prnt uuid; p_scis uuid; p_papr uuid; p_hdmi_a uuid; p_hdmi_b uuid; p_sign uuid; p_sub uuid; p_nocat uuid;
  perm uuid; role_ga uuid; pcode text; v_card text;
  r jsonb; r2 jsonb; msg text; v_n integer; eid uuid; eid2 uuid; po1 uuid; po2 uuid; po3 uuid;
  i_prnt uuid; i_scis uuid; i_papr uuid; i_hdmi_a uuid; i_hdmi_b uuid; i_sign uuid; i_bad uuid; i_big uuid; i_frac uuid;
  t_id uuid; ev record; rec record; v_today text; v_bal numeric; rcpt_id uuid; img_prefix text;
BEGIN
  -- ================================================================ 準備
  SELECT id INTO u_ga FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO u_m1 FROM profiles ORDER BY id OFFSET 1 LIMIT 1;
  SELECT id INTO u_m2 FROM profiles ORDER BY id OFFSET 2 LIMIT 1;
  SELECT id INTO s1 FROM stores WHERE is_active ORDER BY store_code LIMIT 1;
  SELECT id INTO s2 FROM stores WHERE is_active AND id <> s1 ORDER BY store_code LIMIT 1;
  SELECT id INTO l1 FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active ORDER BY code LIMIT 1;
  SELECT id INTO l2 FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active AND id <> l1 ORDER BY code LIMIT 1;
  -- DEV 清空（M7）後可能只剩一個庫存位置：不夠就在這個（整筆回滾的）交易內臨時補一個，不留資料。
  IF l1 IS NULL THEN INSERT INTO ga_inventory_locations (code, name, location_type, description) VALUES ('GAB2-TMP-WH1', '[GAB2]臨時倉1', 'CENTRAL_WAREHOUSE', 'GAB2 整合測試臨時倉庫（交易回滾）') RETURNING id INTO l1; END IF;
  IF l2 IS NULL THEN INSERT INTO ga_inventory_locations (code, name, location_type, description) VALUES ('GAB2-TMP-WH2', '[GAB2]臨時倉2', 'CENTRAL_WAREHOUSE', 'GAB2 整合測試臨時倉庫（交易回滾）') RETURNING id INTO l2; END IF;
  SELECT id INTO c_moni FROM ga_item_categories WHERE code = 'MONI';
  SELECT id INTO c_prnt FROM ga_item_categories WHERE code = 'PRNT';
  SELECT id INTO c_papr FROM ga_item_categories WHERE code = 'PAPR';
  SELECT id INTO c_hdmi FROM ga_item_categories WHERE code = 'HDMI';
  SELECT id INTO c_scis FROM ga_item_categories WHERE code = 'SCIS';
  SELECT id INTO c_sign FROM ga_item_categories WHERE code = 'SIGN';
  IF u_ga IS NULL OR u_m1 IS NULL OR u_m2 IS NULL OR s1 IS NULL OR s2 IS NULL OR l1 IS NULL OR l2 IS NULL OR c_moni IS NULL OR c_sign IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有足夠的帳號、門市、庫存位置與品類（含 07 設施）', false, format('u_ga=%s m1=%s m2=%s s1=%s s2=%s l1=%s l2=%s moni=%s sign=%s', u_ga, u_m1, u_m2, s1, s2, l1, l2, c_moni, c_sign));
    RAISE EXCEPTION 'GAB2_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  INSERT INTO organization_units (code, name, type, status) VALUES ('GAB2-D1', '[GAB2]測試部', 'department', 'active') RETURNING id INTO d1;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gab2_ga', '[GAB2]總務', 'tmp', true, false) RETURNING id INTO role_ga;
  FOR pcode IN SELECT unnest(ARRAY['general_affairs.purchase_review.manage', 'general_affairs.inventory_transaction.manage', 'general_affairs.part.view', 'general_affairs.part.manage',
                                  'general_affairs.equipment.manage', 'general_affairs.item_master.manage', 'general_affairs.inventory_location.manage', 'general_affairs.property.manage']) LOOP
    SELECT id INTO perm FROM permissions WHERE permissions.code = pcode;
    IF perm IS NOT NULL THEN INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm, true) ON CONFLICT DO NOTHING; END IF;
  END LOOP;
  DELETE FROM user_roles WHERE user_id IN (u_ga, u_m1, u_m2);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_ga, role_ga, true);
  DELETE FROM store_managers WHERE user_id IN (u_ga, u_m1, u_m2);
  INSERT INTO store_managers (user_id, store_id, role_type, is_primary) VALUES (u_m1, s1, 'store_manager', true), (u_m2, s2, 'store_manager', true);
  PERFORM pg_temp.chk('準備：測試帳號、角色、店長名單與測試單位已建立（交易內，回滾）', true, NULL);
  v_today := to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD');

  -- ================================================================ A. 新卡號 ga_next_card_no
  v_card := ga_next_card_no(c_moni, DATE '2026-12-06');
  PERFORM pg_temp.chk('A1 第一張：品類碼＋日期＋001', v_card = 'MONI20261206001', v_card);
  v_card := ga_next_card_no(c_moni, DATE '2026-12-06');
  PERFORM pg_temp.chk('A2 同品類同日第二張是 002', v_card = 'MONI20261206002', v_card);
  PERFORM pg_temp.chk('A3 換日從 001 起算', ga_next_card_no(c_moni, DATE '2026-12-07') = 'MONI20261207001', NULL);
  PERFORM pg_temp.chk('A4 換品類從 001 起算', ga_next_card_no(c_prnt, DATE '2026-12-06') = 'PRNT20261206001', NULL);
  PERFORM pg_temp.chk('A5 沒給日期用台北今日', ga_next_card_no(c_hdmi, NULL) = 'HDMI' || v_today || '001', NULL);
  PERFORM pg_temp.chk('A6 卡號固定 15 碼', length(ga_next_card_no(c_scis, DATE '2026-01-01')) = 15, NULL);
  INSERT INTO ga_equipment (store_id, name, asset_code) VALUES (s1, '[GAB2]手動卡號', 'MONI20270105007');
  PERFORM pg_temp.chk('A7 掃到現有最大流水（序號表沒有也接著 008）', ga_next_card_no(c_moni, DATE '2027-01-05') = 'MONI20270105008', NULL);
  INSERT INTO ga_card_no_seq (item_category_id, acquired_on, last_value) VALUES (c_moni, DATE '2027-02-02', 998);
  PERFORM pg_temp.chk('A8 第 999 張還可以取', ga_next_card_no(c_moni, DATE '2027-02-02') = 'MONI20270202999', NULL);
  msg := pg_temp.err($e$SELECT ga_next_card_no((SELECT id FROM ga_item_categories WHERE code = 'MONI'), DATE '2027-02-02')$e$);
  PERFORM pg_temp.chk('A9 第 1000 張報 CARD_NO_LIMIT', msg LIKE 'CARD_NO_LIMIT:%', msg);
  msg := pg_temp.err($e$SELECT ga_next_card_no(gen_random_uuid(), DATE '2027-02-02')$e$);
  PERFORM pg_temp.chk('A10 找不到品類報 CARD_NO_CATEGORY', msg LIKE 'CARD_NO_CATEGORY:%', msg);
  PERFORM pg_temp.chk('A11 取號函式只有 service_role 能執行', NOT has_function_privilege('authenticated', 'public.ga_next_card_no(uuid,date)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.ga_next_card_no(uuid,date)', 'EXECUTE'), NULL);

  -- ================================================================ B. ga_validate_equipment 新版
  p_moni := pg_temp.mkpart('MONI', '[GAB2]螢幕', 'DELL', 'U2720');
  p_nocat := (SELECT id FROM ga_parts WHERE item_category_id IS NULL AND deleted_at IS NULL LIMIT 1);
  eid := pg_temp.mkeq(p_moni, s1, NULL, 'ACTIVE', DATE '2026-12-06');
  SELECT asset_code, brand, model INTO rec FROM ga_equipment WHERE id = eid;
  PERFORM pg_temp.chk('B1 以品號建卡：卡號是品類碼＋購置日＋流水', rec.asset_code ~ '^MONI20261206[0-9]{3}$', rec.asset_code);
  PERFORM pg_temp.chk('B2 卡上沒填品牌型號，新增時由品號帶入', rec.brand = 'DELL' AND rec.model = 'U2720', rec.brand || '/' || rec.model);
  eid2 := pg_temp.mkeq(p_moni, s1, NULL, 'ACTIVE', DATE '2026-12-06');
  PERFORM pg_temp.chk('B3 同品類同日第二張流水加 1', (SELECT right(asset_code, 3)::int FROM ga_equipment WHERE id = eid2) = (SELECT right(asset_code, 3)::int + 1 FROM ga_equipment WHERE id = eid), NULL);
  eid2 := pg_temp.mkeq(p_moni, s1, NULL, 'ACTIVE', NULL);
  PERFORM pg_temp.chk('B4 沒有購置日用台北今日', (SELECT asset_code FROM ga_equipment WHERE id = eid2) ~ ('^MONI' || v_today || '[0-9]{3}$'), (SELECT asset_code FROM ga_equipment WHERE id = eid2));
  INSERT INTO ga_equipment (store_id, name, part_id, asset_code) VALUES (s1, '[GAB2]指定卡號', p_moni, 'KEEP20260101001') RETURNING id INTO eid2;
  PERFORM pg_temp.chk('B5 自己指定卡號就不取號', (SELECT asset_code FROM ga_equipment WHERE id = eid2) = 'KEEP20260101001', NULL);
  INSERT INTO ga_equipment (store_id, name) VALUES (s1, '[GAB2]沒有品號的卡') RETURNING id INTO eid2;
  PERFORM pg_temp.chk('B6 part_id 為空：不用分類也能建、不取號（category_id 欄位 M8 後已刪，用 to_jsonb 讀取）', (SELECT asset_code IS NULL AND to_jsonb(e) ->> 'category_id' IS NULL FROM ga_equipment e WHERE e.id = eid2), NULL);
  UPDATE ga_item_categories SET requires_serial_number = true WHERE id = c_moni;
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (store_id, name, part_id, status) VALUES (%L, 'x', %L, 'ACTIVE')$e$, s1, p_moni));
  PERFORM pg_temp.chk('B7 品類要序號：使用中的卡沒序號被擋', msg LIKE '%序號%', msg);
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (inventory_location_id, name, part_id, status) VALUES (%L, 'x', %L, 'IN_STOCK')$e$, l1, p_moni));
  PERFORM pg_temp.chk('B8 品類要序號：庫存中（IN_STOCK）的卡可以先不填', msg IS NULL, msg);
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (store_id, name, part_id, status, serial_number) VALUES (%L, 'x', %L, 'ACTIVE', 'SN-GAB2-1')$e$, s1, p_moni));
  PERFORM pg_temp.chk('B9 品類要序號：有序號就通過', msg IS NULL, msg);
  UPDATE ga_item_categories SET requires_serial_number = false, requires_brand = true WHERE id = c_scis;
  p_scis := pg_temp.mkpart('SCIS', '[GAB2]剪刀（無品牌）');
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (store_id, name, part_id) VALUES (%L, 'x', %L)$e$, s1, p_scis));
  PERFORM pg_temp.chk('B10 品類要品牌：品號與卡都沒品牌被擋', msg LIKE '%品牌%', msg);
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (store_id, name, part_id, brand) VALUES (%L, 'x', %L, 'MAX')$e$, s1, p_scis));
  PERFORM pg_temp.chk('B11 品類要品牌：卡上填了就通過', msg IS NULL, msg);
  UPDATE ga_item_categories SET requires_brand = false WHERE id = c_scis;
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (inventory_location_id, name, part_id, status) VALUES (%L, 'x', %L, 'IN_STOCK')$e$, l1, p_scis));
  PERFORM pg_temp.chk('B12 設備狀態可以是 IN_STOCK', msg IS NULL, msg);
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (store_id, name, status) VALUES (%L, 'x', 'NOPE')$e$, s1));
  PERFORM pg_temp.chk('B13 不認識的狀態仍被 CHECK 擋', msg LIKE '%ga_equipment_status_check%', msg);
  msg := pg_temp.err(format($e$INSERT INTO ga_equipment (store_id, name, part_id) VALUES (%L, 'x', %L)$e$, s1, gen_random_uuid()));
  PERFORM pg_temp.chk('B14 品號不存在被擋', msg IS NOT NULL, msg);

  -- ================================================================ C. ga_part_needs_card 資料點（與 TS needsEquipmentCard 等價）
  p_prnt := pg_temp.mkpart('PRNT', '[GAB2]印表機', 'EPSON', 'L6490', 12);
  p_papr := pg_temp.mkpart('PAPR', '[GAB2]影印紙');
  p_hdmi_a := pg_temp.mkpart('HDMI', '[GAB2]HDMI 線 A');
  p_sign := pg_temp.mkpart('SIGN', '[GAB2]招牌');
  PERFORM pg_temp.chk('C1 01 列管設備：價錢再低也要卡', ga_part_needs_card(p_prnt, 0) AND ga_part_needs_card(p_prnt, 100) AND ga_part_needs_card(p_prnt, NULL), NULL);
  PERFORM pg_temp.chk('C2 02 耐用器具：一律要卡', ga_part_needs_card(p_scis, 150), NULL);
  PERFORM pg_temp.chk('C3 07 設施：一律要卡', ga_part_needs_card(p_sign, 1) AND ga_part_needs_card(p_sign, NULL), NULL);
  PERFORM pg_temp.chk('C4 03 一般用品單價 100 不要卡', NOT ga_part_needs_card(p_papr, 100), NULL);
  PERFORM pg_temp.chk('C5 04 配件材料 300 元不要卡、25,000 元要卡', NOT ga_part_needs_card(p_hdmi_a, 300) AND ga_part_needs_card(p_hdmi_a, 25000), NULL);
  PERFORM pg_temp.chk('C6 剛好等於列管門檻 20,000 要卡、19,999.99 不要卡', ga_part_needs_card(p_hdmi_a, 20000) AND NOT ga_part_needs_card(p_hdmi_a, 19999.99), NULL);
  PERFORM pg_temp.chk('C7 沒有品類的品號、不存在的品號都回 false', NOT ga_part_needs_card(p_nocat, 999999) AND NOT ga_part_needs_card(gen_random_uuid(), 999999), NULL);
  PERFORM pg_temp.chk('C8 4 參數 ga_item_needs_card：07 true、08 false', ga_item_needs_card('07', 0, false, 20000) AND NOT ga_item_needs_card('08', 99999, true, 20000), NULL);

  -- ================================================================ D. 採購驗收：入庫即建卡
  UPDATE ga_item_categories SET default_asset_class_code = '71' WHERE id = c_hdmi AND default_asset_class_code IS NULL;
  p_hdmi_b := p_hdmi_a;
  p_sub := pg_temp.mkpart('PRNT', '[GAB2]替代印表機', 'BROTHER', 'T920', 24);
  INSERT INTO ga_inventory_location_parts (location_id, part_id, is_active) VALUES (l1, p_papr, true), (l1, p_hdmi_a, true) ON CONFLICT DO NOTHING;
  INSERT INTO ga_purchase_orders (po_no, status, receiving_location_id, ordered_at, created_by, ordered_by) VALUES ('GAB2-PO1', 'ORDERED', l1, now(), u_ga, u_ga) RETURNING id INTO po1;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode) VALUES (po1, 1, p_prnt, '印表機', '個', 2, 2, 8500, 17000, 'STOCK') RETURNING id INTO i_prnt;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode) VALUES (po1, 2, p_scis, '剪刀', '個', 3, 3, 150, 450, 'STOCK') RETURNING id INTO i_scis;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode) VALUES (po1, 3, p_papr, '影印紙', '個', 5, 5, 100, 500, 'STOCK') RETURNING id INTO i_papr;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode) VALUES (po1, 4, p_hdmi_a, 'HDMI 線 A 批', '個', 10, 10, 300, 3000, 'STOCK') RETURNING id INTO i_hdmi_a;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode) VALUES (po1, 5, p_hdmi_b, 'HDMI 線 B 批', '個', 2, 2, 25000, 50000, 'STOCK') RETURNING id INTO i_hdmi_b;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode, target_store_id) VALUES (po1, 6, p_sign, '招牌', '個', 1, 1, 30000, 30000, 'DIRECT_ASSET', s1) RETURNING id INTO i_sign;
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_po_receive(po1, '{}'::jsonb, jsonb_build_array(
    jsonb_build_object('po_item_id', i_prnt, 'delivered_qty', 2, 'serials', jsonb_build_array('GAB2-SN-1', 'GAB2-SN-2')),
    jsonb_build_object('po_item_id', i_scis, 'delivered_qty', 3),
    jsonb_build_object('po_item_id', i_papr, 'delivered_qty', 5),
    jsonb_build_object('po_item_id', i_hdmi_a, 'delivered_qty', 10),
    jsonb_build_object('po_item_id', i_hdmi_b, 'delivered_qty', 2),
    jsonb_build_object('po_item_id', i_sign, 'delivered_qty', 1)), 'gab2-key-1');
  PERFORM pg_temp.chk('D1 驗收成功（印表機、剪刀、影印紙、HDMI 兩批、直送門市的招牌）', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('D2 回傳 cards_created = 2 + 3 + 2 + 1 = 8', (r->>'cards_created')::int = 8, r->>'cards_created');
  rcpt_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.chk('D3 印表機 2 張卡：IN_STOCK、掛收貨位置、沒有門市、卡號是 PRNT 開頭', (SELECT count(*) = 2 AND bool_and(status = 'IN_STOCK' AND inventory_location_id = l1 AND store_id IS NULL AND asset_code ~ '^PRNT[0-9]{11}$') FROM ga_equipment WHERE source_po_item_id = i_prnt), NULL);
  PERFORM pg_temp.chk('D4 印表機卡：品牌型號來自品號、保固 12 個月、序號照填', (SELECT bool_and(brand = 'EPSON' AND model = 'L6490' AND has_warranty AND warranty_end_date > warranty_start_date) AND count(*) FILTER (WHERE serial_number IN ('GAB2-SN-1', 'GAB2-SN-2')) = 2 FROM ga_equipment WHERE source_po_item_id = i_prnt), NULL);
  PERFORM pg_temp.chk('D5 剪刀 3 張卡（02 一律建卡）', (SELECT count(*) = 3 AND bool_and(status = 'IN_STOCK' AND asset_code ~ '^SCIS[0-9]{11}$') FROM ga_equipment WHERE source_po_item_id = i_scis), NULL);
  PERFORM pg_temp.chk('D6 影印紙只有數量庫存（沒有卡）', NOT EXISTS (SELECT 1 FROM ga_equipment WHERE source_po_item_id = i_papr) AND COALESCE((SELECT quantity_base FROM ga_inventory_balances WHERE location_id = l1 AND part_id = p_papr), 0) = 5, NULL);
  PERFORM pg_temp.chk('D7 HDMI A 批（300 元）只有數量庫存 10', NOT EXISTS (SELECT 1 FROM ga_equipment WHERE source_po_item_id = i_hdmi_a) AND COALESCE((SELECT quantity_base FROM ga_inventory_balances WHERE location_id = l1 AND part_id = p_hdmi_a), 0) = 10, NULL);
  PERFORM pg_temp.chk('D8 HDMI B 批（25,000 元）建 2 張卡並給財產編號', (SELECT count(*) = 2 AND bool_and(status = 'IN_STOCK' AND property_type <> 'NONE' AND property_no IS NOT NULL AND asset_code ~ '^HDMI[0-9]{11}$') FROM ga_equipment WHERE source_po_item_id = i_hdmi_b), (SELECT string_agg(property_type || ':' || COALESCE(property_no, '-'), ',') FROM ga_equipment WHERE source_po_item_id = i_hdmi_b));
  PERFORM pg_temp.chk('D9 直送門市的招牌：掛門市、沒有庫存位置（ACTIVE；125 之後是 IN_STOCK 待門市確認）', (SELECT count(*) = 1 AND bool_and(status IN ('ACTIVE', 'IN_STOCK') AND store_id = s1 AND inventory_location_id IS NULL AND asset_code ~ '^SIGN[0-9]{11}$' AND property_no IS NOT NULL) FROM ga_equipment WHERE source_po_item_id = i_sign), (SELECT property_type || ':' || COALESCE(property_no, '-') FROM ga_equipment WHERE source_po_item_id = i_sign LIMIT 1));
  PERFORM pg_temp.chk('D10 建卡行不入數量庫存（驗收明細沒有庫存交易）；數量行有', (SELECT bool_and((inventory_transaction_id IS NULL) = (po_item_id IN (i_prnt, i_scis, i_hdmi_b, i_sign))) FROM ga_purchase_receipt_items WHERE receipt_id = rcpt_id), NULL);
  PERFORM pg_temp.chk('D11 印表機沒有數量庫存列', COALESCE((SELECT sum(quantity_base) FROM ga_inventory_balances WHERE part_id = p_prnt), 0) = 0, NULL);
  PERFORM pg_temp.chk('D12 每張卡都寫了 CARD_CREATED 事件（共 8 件）', (SELECT count(*) FROM ga_asset_events WHERE event_type = 'CARD_CREATED' AND asset_id IN (SELECT id FROM ga_equipment WHERE source_purchase_order_id = po1)) = 8, NULL);
  PERFORM pg_temp.chk('D13 驗收回傳的卡清單含 status／property_no', (SELECT bool_and(e ? 'status' AND e ? 'property_no') FROM jsonb_array_elements(r->'data'->'items') it, jsonb_array_elements(it->'equipment') e), NULL);
  PERFORM pg_temp.chk('D14 採購單狀態：整張到貨（RECEIVED）', (SELECT status FROM ga_purchase_orders WHERE id = po1) = 'RECEIVED', NULL);
  r2 := ga_ws_po_receive(po1, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_prnt, 'delivered_qty', 2, 'serials', jsonb_build_array('GAB2-SN-1', 'GAB2-SN-2'))), 'gab2-key-1');
  PERFORM pg_temp.chk('D15 同識別碼重送：不另外建卡（冪等）', (r2->>'idempotent_replay')::boolean IS NOT FALSE AND (SELECT count(*) FROM ga_equipment WHERE source_po_item_id = i_prnt) = 2, r2::text);
  r2 := ga_ws_po_receipt_void(po1, rcpt_id, '測試作廢', 'gab2-void-1', (SELECT updated_at FROM ga_purchase_receipts WHERE id = rcpt_id));
  PERFORM pg_temp.chk('D16 已建卡的進貨不能作廢（RECEIPT_ASSET_CREATED）', r2->>'code' = 'RECEIPT_ASSET_CREATED', r2::text);
  r2 := ga_ws_po_dispatch(i_prnt, s1, 1, NULL, NULL, l1, NULL, NULL, 'gab2-disp-1');
  PERFORM pg_temp.chk('D17 配發固定回 DISPATCH_RETIRED', r2->>'code' = 'DISPATCH_RETIRED' AND (r2->>'status')::int = 409, r2::text);
  r2 := ga_ws_po_receipts_get(po1);
  PERFORM pg_temp.chk('D18 receipts_get：每項有 needs_card、card_count；dispatchable_base 為 0', (SELECT bool_and(i ? 'needs_card' AND i ? 'card_count' AND (i->>'dispatchable_base')::numeric = 0) FROM jsonb_array_elements(r2->'data'->'items') i)
    AND (SELECT (i->>'card_count')::int FROM jsonb_array_elements(r2->'data'->'items') i WHERE i->>'po_item_id' = i_prnt::text) = 2, r2::text);
  PERFORM pg_temp.chk('D19 ga_po_data：每項有 needs_card，沒有 equipment_template_id', (SELECT bool_and(i ? 'needs_card' AND NOT (i ? 'equipment_template_id')) FROM jsonb_array_elements(ga_po_data(po1)->'items') i), NULL);

  -- D 續：錯誤情境
  INSERT INTO ga_purchase_orders (po_no, status, receiving_location_id, ordered_at, created_by, ordered_by) VALUES ('GAB2-PO2', 'ORDERED', l1, now(), u_ga, u_ga) RETURNING id INTO po2;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode, target_store_id) VALUES (po2, 1, p_papr, '影印紙（誤選直送）', '個', 2, 2, 100, 200, 'DIRECT_ASSET', s1) RETURNING id INTO i_bad;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode) VALUES (po2, 2, p_scis, '剪刀 201 把', '個', 201, 201, 150, 30150, 'STOCK') RETURNING id INTO i_big;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode) VALUES (po2, 3, p_scis, '剪刀 1.5', '個', 1.5, 1.5, 150, 225, 'STOCK') RETURNING id INTO i_frac;
  r := ga_ws_po_receive(po2, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_bad, 'delivered_qty', 2)), 'gab2-key-2');
  PERFORM pg_temp.chk('D20 非卡品項選直送門市：到貨被擋 DIRECT_NOT_CARD', r->>'code' = 'DIRECT_NOT_CARD', r::text);
  r := ga_ws_po_receive(po2, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_big, 'delivered_qty', 201)), 'gab2-key-3');
  PERFORM pg_temp.chk('D21 一次 201 張被擋 ASSET_QUANTITY_LIMIT（200 件上限）', r->>'code' = 'ASSET_QUANTITY_LIMIT', r::text);
  r := ga_ws_po_receive(po2, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_frac, 'delivered_qty', 1.5)), 'gab2-key-4');
  PERFORM pg_temp.chk('D22 卡品項數量不是整數被擋 ASSET_QUANTITY_INTEGER', r->>'code' = 'ASSET_QUANTITY_INTEGER', r::text);
  PERFORM pg_temp.chk('D23 被擋的到貨都不留卡', NOT EXISTS (SELECT 1 FROM ga_equipment WHERE source_po_item_id IN (i_bad, i_big, i_frac)), NULL);
  r := ga_ws_po_receive(po2, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_frac, 'delivered_qty', 1, 'serials', jsonb_build_array('GAB2-SN-9'), 'received_part_id', p_prnt, 'change_reason', '替代品')), 'gab2-key-5');
  PERFORM pg_temp.chk('D24 替代品（卡品項改收另一個卡品號）可以驗收', (r->>'ok')::boolean AND (SELECT count(*) = 1 AND bool_and(part_id = p_prnt) FROM ga_equipment WHERE source_po_item_id = i_frac) , r::text);
  r := ga_ws_po_receive(po2, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_frac, 'delivered_qty', 0.5, 'received_part_id', p_prnt)), 'gab2-key-6');
  PERFORM pg_temp.chk('D25 改收替代品沒填原因被擋 CHANGE_REASON_REQUIRED', r->>'code' = 'CHANGE_REASON_REQUIRED', r::text);
  msg := pg_temp.err(format($e$SELECT ga_po_items_apply(%L, %L::jsonb)$e$, po2, jsonb_build_array(jsonb_build_object('part_id', p_papr, 'quantity', 1, 'unit_price', 100, 'fulfil_mode', 'DIRECT_ASSET', 'target_store_id', s1))::text));
  PERFORM pg_temp.chk('D26 開單／改單：非卡品項選直送門市被擋 DIRECT_NOT_CARD', msg LIKE '%DIRECT_NOT_CARD%', msg);
  PERFORM pg_temp.as_user(u_ga);
  UPDATE ga_item_categories SET requires_serial_number = true WHERE id = c_sign;
  INSERT INTO ga_purchase_orders (po_no, status, receiving_location_id, ordered_at, created_by, ordered_by) VALUES ('GAB2-PO3', 'ORDERED', l1, now(), u_ga, u_ga) RETURNING id INTO po3;
  INSERT INTO ga_purchase_order_items (po_id, line_no, part_id, item_name, unit, quantity, quantity_base, unit_price, line_amount, fulfil_mode, target_store_id) VALUES (po3, 1, p_sign, '招牌需序號', '個', 1, 1, 30000, 30000, 'DIRECT_ASSET', s1) RETURNING id INTO i_sign;
  r := ga_ws_po_receive(po3, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_sign, 'delivered_qty', 1)), 'gab2-key-7');
  PERFORM pg_temp.chk('D27 品類要序號：直送門市的卡沒填序號被擋 SERIAL_REQUIRED', r->>'code' = 'SERIAL_REQUIRED', r::text);
  PERFORM pg_temp.mkeq(p_sign, s1, NULL, 'ACTIVE', DATE '2026-12-06', 'GAB2-DUP');
  r := ga_ws_po_receive(po3, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_sign, 'delivered_qty', 1, 'serials', jsonb_build_array('GAB2-DUP'))), 'gab2-key-8');
  PERFORM pg_temp.chk('D28 序號與同品號其他設備重複被擋 SERIAL_DUPLICATE', r->>'code' = 'SERIAL_DUPLICATE', r::text);
  r := ga_ws_po_receive(po3, '{}'::jsonb, jsonb_build_array(jsonb_build_object('po_item_id', i_sign, 'delivered_qty', 1, 'serials', jsonb_build_array('GAB2-OK-1'))), 'gab2-key-9');
  PERFORM pg_temp.chk('D29 品類要序號：填了序號的直送門市卡可以建（ACTIVE 或待門市確認的 IN_STOCK）', (r->>'ok')::boolean AND (SELECT count(*) = 1 FROM ga_equipment WHERE source_po_item_id = i_sign AND serial_number = 'GAB2-OK-1' AND status IN ('ACTIVE', 'IN_STOCK')), r::text);
  UPDATE ga_item_categories SET requires_serial_number = false WHERE id = c_sign;

  -- ================================================================ E. 庫存護欄
  r := ga_ws_inv_post('RECEIPT', l1, p_prnt, 1, 'BASE', '手動入庫測試', NULL, 'gab2-inv-1');
  PERFORM pg_temp.chk('E1 卡品號手動數量入庫被擋 CARD_PART_NO_QTY', r->>'code' = 'CARD_PART_NO_QTY', r::text);
  r := ga_ws_inv_post('RECEIPT', l1, p_papr, 1, 'BASE', '手動入庫測試', NULL, 'gab2-inv-2');
  PERFORM pg_temp.chk('E2 一般用品手動數量入庫照常', (r->>'ok')::boolean, r::text);
  r := ga_ws_inv_add_location_parts(l2, jsonb_build_array(jsonb_build_object('part_id', p_prnt)));
  PERFORM pg_temp.chk('E3 位置料件設定不能加卡品號 CARD_PART_NO_QTY', r->>'code' = 'CARD_PART_NO_QTY', r::text);
  r := ga_ws_inv_add_location_parts(l2, jsonb_build_array(jsonb_build_object('part_id', p_papr)));
  PERFORM pg_temp.chk('E4 位置料件設定加一般用品照常', (r->>'ok')::boolean, r::text);

  -- ================================================================ F. 轉移：IN_STOCK／ACTIVE 切換、設施只能轉門市
  SELECT id, asset_code, property_no INTO rec FROM ga_equipment WHERE source_po_item_id = i_hdmi_b ORDER BY asset_code LIMIT 1;
  eid := rec.id;
  r := ga_ws_transfer_create('EQUIPMENT', eid, s1, '出庫到門市', NULL, 'STORE');
  PERFORM pg_temp.chk('F1 倉庫卡轉到門市：發起成功', (r->>'ok')::boolean, r::text);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.chk('F2 總務（轉出端是倉庫）確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_m1);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('F3 店長確認收到', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('F4 到門市後狀態 IN_STOCK -> ACTIVE、卡號與財產編號不變', (SELECT status = 'ACTIVE' AND store_id = s1 AND inventory_location_id IS NULL AND asset_code = rec.asset_code AND property_no = rec.property_no FROM ga_equipment WHERE id = eid), NULL);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_create('EQUIPMENT', eid, NULL, '門市退回倉庫', NULL, 'WAREHOUSE', NULL, NULL, l1);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.chk('F5 退回倉庫：發起成功', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.as_user(u_m1);
  PERFORM pg_temp.chk('F6 退回倉庫：店長確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('F7 退回倉庫：總務確認收到', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('F8 退回後狀態回 IN_STOCK、只剩庫存位置、卡號財產編號不變、數量庫存不增加', (SELECT status = 'IN_STOCK' AND store_id IS NULL AND inventory_location_id = l1 AND asset_code = rec.asset_code AND property_no = rec.property_no FROM ga_equipment WHERE id = eid)
    AND COALESCE((SELECT sum(quantity_base) FROM ga_inventory_balances WHERE part_id = p_hdmi_a AND location_id = l1), 0) = 10, NULL);
  PERFORM pg_temp.chk('F8b 庫存中（IN_STOCK）的卡沒有「不能報廢」的問題', ga_scrap_equipment_problem(eid, NULL) IS NULL, ga_scrap_equipment_problem(eid, NULL));
  r := ga_ws_scrap_save(NULL, jsonb_build_object('equipment_id', eid, 'reason', 'GAB2 庫存中的卡報廢', 'disposal_method', 'DISCARD'), NULL);
  PERFORM pg_temp.chk('F8c 庫存中的卡可以開報廢單', (r->>'ok')::boolean, r::text);
  -- 設施（07）
  eid := pg_temp.mkeq(p_sign, s1, NULL, 'ACTIVE', DATE '2026-12-06');
  r := ga_ws_transfer_create('EQUIPMENT', eid, NULL, '招牌放倉庫', NULL, 'WAREHOUSE', NULL, NULL, l1);
  PERFORM pg_temp.chk('F9 設施轉到倉庫被擋 FACILITY_STORE_ONLY「設施只能轉到門市」', r->>'code' = 'FACILITY_STORE_ONLY' AND r->>'error' = '設施只能轉到門市' AND (r->>'status')::int = 400, r::text);
  r := ga_ws_transfer_create('EQUIPMENT', eid, NULL, '招牌放部門', NULL, 'DEPARTMENT', d1, NULL, NULL);
  PERFORM pg_temp.chk('F10 設施轉到部門（總部）也被擋', r->>'code' = 'FACILITY_STORE_ONLY', r::text);
  msg := pg_temp.err(format($e$INSERT INTO ga_asset_transfers (transfer_no, asset_type, asset_id, asset_name, from_store_id, status, reason, from_kind, to_kind, to_location_id, open_request_count, requested_at) VALUES ('GAB2-T-%s', 'EQUIPMENT', %L, 'x', %L, 'PENDING_HANDOVER', 'r', 'STORE', 'WAREHOUSE', %L, 0, now())$e$, floor(random() * 100000)::int, eid, s1, l1));
  PERFORM pg_temp.chk('F11 資料庫最後防線：直接寫入轉到倉庫的設施轉移單被觸發器擋', msg LIKE '%FACILITY_STORE_ONLY%', msg);
  r := ga_ws_transfer_create('EQUIPMENT', eid, s2, '招牌轉到另一家門市', NULL, 'STORE');
  PERFORM pg_temp.chk('F12 設施轉到另一家門市可以', (r->>'ok')::boolean, r::text);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.as_user(u_m1);
  PERFORM pg_temp.chk('F13 設施轉門市：店長交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_m2);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('F14 設施轉門市：對方店長收到、狀態維持 ACTIVE', (r->>'ok')::boolean AND (SELECT status = 'ACTIVE' AND store_id = s2 FROM ga_equipment WHERE id = eid), r::text);
  PERFORM pg_temp.as_user(u_ga);
  eid := pg_temp.mkeq(p_sign, NULL, l1, 'IN_STOCK', DATE '2026-12-06');
  r := ga_ws_transfer_create('EQUIPMENT', eid, s1, '倉庫設施出庫到門市', NULL, 'STORE');
  PERFORM pg_temp.chk('F15 入庫掛倉庫的設施可以轉到門市（出庫不受設施限制）', (r->>'ok')::boolean, r::text);

  -- ================================================================ G. 貼標位置說明與範例圖
  img_prefix := 'parts/' || p_prnt::text || '/label-position/';
  r := ga_ws_part_label_note_set(p_prnt, '貼在機身右側', NULL);
  PERFORM pg_temp.chk('G1 寫貼標說明', (r->>'ok')::boolean AND (SELECT label_position_note FROM ga_parts WHERE id = p_prnt) = '貼在機身右側', r::text);
  r := ga_ws_part_label_note_set(p_prnt, repeat('字', 201), NULL);
  PERFORM pg_temp.chk('G2 超過 200 字回 400', (r->>'status')::int = 400, r::text);
  r := ga_ws_part_label_note_set(p_prnt, '舊版本', now() - interval '1 day');
  PERFORM pg_temp.chk('G3 版本不符回 409 STALE', r->>'code' = 'STALE', r::text);
  r := ga_ws_part_label_image_set(p_prnt, 'parts/other/label-position/a.png', 'a.png', 'image/png', 100);
  PERFORM pg_temp.chk('G4 範例圖路徑不在該品號底下回 400', (r->>'status')::int = 400, r::text);
  r := ga_ws_part_label_image_set(p_prnt, img_prefix || 'a.png', 'a.png', 'image/png', 100);
  r2 := ga_ws_part_label_image_set(p_prnt, img_prefix || 'b.png', 'b.png', 'image/png', 100);
  PERFORM pg_temp.chk('G5 範例圖替換：兩次上傳只留 1 張有效圖', (r->>'ok')::boolean AND (r2->>'ok')::boolean AND (SELECT count(*) FROM ga_part_label_images WHERE part_id = p_prnt AND deleted_at IS NULL) = 1 AND (SELECT count(*) FROM ga_part_label_images WHERE part_id = p_prnt) = 2, NULL);
  r := ga_ws_part_label_image_clear(p_prnt);
  PERFORM pg_temp.chk('G6 移除範例圖', (r->>'ok')::boolean AND (r->'data'->>'removed')::int = 1, r::text);
  PERFORM pg_temp.as_user(u_m1);
  r := ga_ws_part_label_note_set(p_prnt, 'x', NULL);
  PERFORM pg_temp.chk('G7 沒有商品主檔管理權限的人不能寫（403）', (r->>'status')::int = 403, r::text);
  PERFORM pg_temp.as_user(u_ga);

  -- ================================================================ H. 品類旗標與 07 設施
  r := ga_ws_item_category_save(NULL, jsonb_build_object('mgmt_code', '07', 'code', 'ZZZB', 'name', '[GAB2]測試設施品類', 'label_spec', 'BIG', 'requires_brand', true, 'requires_warranty', true), NULL);
  PERFORM pg_temp.chk('H1 新增 07 品類並帶 4 個旗標', (r->>'ok')::boolean AND (r->'data'->>'requires_brand')::boolean AND (r->'data'->>'requires_warranty')::boolean AND NOT (r->'data'->>'requires_model')::boolean AND NOT (r->'data'->>'requires_serial_number')::boolean, r::text);
  r2 := ga_ws_item_category_save((r->'data'->>'id')::uuid, jsonb_build_object('requires_model', true, 'requires_brand', false), (r->'data'->>'updated_at')::timestamptz);
  PERFORM pg_temp.chk('H2 更新旗標（只改有傳的）', (r2->>'ok')::boolean AND (r2->'data'->>'requires_model')::boolean AND NOT (r2->'data'->>'requires_brand')::boolean AND (r2->'data'->>'requires_warranty')::boolean, r2::text);
  PERFORM pg_temp.chk('H3 07 有 SIGN／AIRC／CNTR／RENO，管理分類共 7 筆', (SELECT count(*) = 4 FROM ga_item_categories WHERE mgmt_code = '07' AND code IN ('SIGN', 'AIRC', 'CNTR', 'RENO')) AND (SELECT count(*) FROM ga_item_mgmt_categories) = 7, NULL);
  msg := pg_temp.err($e$DELETE FROM ga_item_mgmt_categories WHERE code = '07'$e$);
  PERFORM pg_temp.chk('H4 管理分類不能刪（訊息固定 7 筆）', msg LIKE '%固定的 7 筆%', msg);

  RAISE EXCEPTION 'GAB2_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
END $$;
