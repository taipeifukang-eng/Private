-- 補丁 172（DEV 20261222100000）的 DEV 整合驗證：工單列／詳情／摘要與採購單明細顯示店名簡稱（沒有簡稱退回 store_name）、工單列表關鍵字搜得到簡稱；期初建檔新建料件依品類帶單位、既有品號單位不變。
-- 全程在同一個交易內，最後用例外把結果帶出，一定整筆回滾，不留任何資料。執行：node scripts/check-ga-store-name-units-dev.cjs（有環境守衛，只連 DEV）。
CREATE TEMP TABLE t_res (n serial, item text, ok boolean, detail text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.chk(p_item text, p_ok boolean, p_detail text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_res (item, ok, detail) VALUES (p_item, COALESCE(p_ok, false), p_detail)
$$;
CREATE OR REPLACE FUNCTION pg_temp.login(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
END $$;

DO $$
DECLARE
  u uuid; v_role uuid; s_short uuid; s_empty uuid; s_null uuid; s record; w uuid; po uuid; r jsonb; base jsonb;
  v_key text := 'ga172-' || md5(random()::text); v_store text; v_code text; v_unit text; v_n integer;
BEGIN
  SELECT id INTO u FROM profiles ORDER BY id LIMIT 1;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('ga172_tmp', '[GA172]暫時角色', 'tmp', true, false) RETURNING id INTO v_role;
  INSERT INTO role_permissions (role_id, permission_id, is_allowed)
    SELECT v_role, id, true FROM permissions WHERE code IN ('general_affairs.property.manage', 'general_affairs.work_order.view_all');
  DELETE FROM user_roles WHERE user_id = u;
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u, v_role, true);

  -- ---------------------------------------------------------------- 店名
  INSERT INTO stores (store_code, store_name, short_name, is_active) VALUES ('GA172A', 'GA172 公司抬頭甲', 'GA172甲店', true) RETURNING id INTO s_short;
  INSERT INTO stores (store_code, store_name, short_name, is_active) VALUES ('GA172B', 'GA172 公司抬頭乙', '', true) RETURNING id INTO s_empty;
  INSERT INTO stores (store_code, store_name, short_name, is_active) VALUES ('GA172C', 'GA172 公司抬頭丙', NULL, true) RETURNING id INTO s_null;
  INSERT INTO ga_purchase_orders (po_no) VALUES ('GA172-PO') RETURNING id INTO po;
  v_n := 0;
  FOR s IN SELECT * FROM (VALUES (s_short, 'GA172甲店', '有簡稱顯示簡稱'), (s_empty, 'GA172 公司抬頭乙', '簡稱空字串退回 store_name'), (s_null, 'GA172 公司抬頭丙', '沒有簡稱（NULL）退回 store_name')) AS t(id, expected, label) LOOP
    v_n := v_n + 1;
    INSERT INTO maintenance_requests (store_id, title, description, reported_by, reporter_name, status, priority)
      VALUES (s.id, '[GA172]工單', 'GA172', u, 'GA172', 'UNACCEPTED', 'normal') RETURNING id INTO w;
    PERFORM pg_temp.chk('工單列 ga_wo_row：' || s.label, ga_wo_row(w, false)->>'store_name' = s.expected, ga_wo_row(w, false)->>'store_name');
    PERFORM pg_temp.login(u);
    r := ga_ws_wo_list(jsonb_build_object('store_id', s.id), 1, 20);
    PERFORM pg_temp.chk('工單列表 ga_ws_wo_list：' || s.label, r#>>'{data,rows,0,store_name}' = s.expected, r::text);
    r := ga_ws_wo_list(jsonb_build_object('store_id', s.id, 'q', s.expected), 1, 20);
    PERFORM pg_temp.chk('工單列表用畫面上的店名搜尋得到：' || s.label, r#>>'{data,total}' = '1', r::text);
    r := ga_ws_wo_get(w);
    PERFORM pg_temp.chk('工單詳情 ga_ws_wo_get：' || s.label, r#>>'{data,work_order,store_name}' = s.expected, r::text);
    r := ga_ws_wo_summary('{}'::jsonb);
    PERFORM pg_temp.chk('各門市摘要 ga_ws_wo_summary：' || s.label,
      (SELECT x->>'store_name' = s.expected AND (x->>'total')::integer = 1 FROM jsonb_array_elements(r#>'{data,stores}') x WHERE x->>'store_id' = s.id::text), left(r::text, 300));
    INSERT INTO ga_purchase_order_items (po_id, line_no, item_name, unit, quantity, quantity_base, fulfil_mode, target_store_id)
      VALUES (po, v_n, '[GA172]品項', '個', 1, 1, 'NO_STOCK', s.id);
    PERFORM pg_temp.chk('採購單明細 ga_po_data.target_store_name：' || s.label, ga_po_data(po)#>>ARRAY['items', (v_n - 1)::text, 'target_store_name'] = s.expected, ga_po_data(po)#>>ARRAY['items', (v_n - 1)::text, 'target_store_name']);
  END LOOP;

  r := ga_ws_wo_list(jsonb_build_object('store_id', s_short, 'q', 'GA172 公司抬頭甲'), 1, 20);
  PERFORM pg_temp.chk('有簡稱的門市用公司抬頭仍搜得到', r#>>'{data,total}' = '1', r::text);
  r := ga_ws_wo_list(jsonb_build_object('q', 'GA172甲店'), 1, 20);
  PERFORM pg_temp.chk('只用簡稱關鍵字（不指定門市）找到該門市工單', r#>>'{data,total}' = '1' AND r#>>'{data,rows,0,store_id}' = s_short::text, r::text);

  -- ---------------------------------------------------------------- 期初建檔單位
  UPDATE ga_item_categories SET requires_brand = false, requires_model = false, requires_serial_number = false WHERE code IN ('SCIS', 'COMP');
  SELECT store_code INTO v_store FROM stores WHERE id = s_short;
  base := jsonb_build_object('asset_class_code', '71', 'acquired_at', '2025-03-04', 'amount_gross', 90000, 'amount_net', 80000, 'useful_life_years', 5, 'store_code', v_store, 'brand', 'GA172', 'model', 'U1');
  r := ga_ws_property_opening_import(jsonb_build_array(
         base || '{"row_no":2,"name":"[GA172]剪刀","item_category_code":"SCIS"}', base || '{"row_no":3,"name":"[GA172]電腦","item_category_code":"COMP"}'), 'ga172.xlsx', v_key, false);
  PERFORM pg_temp.chk('期初建檔匯入成功', (r->>'ok')::boolean AND (r#>>'{data,committed}')::boolean, left(r::text, 400));
  SELECT base_unit INTO v_unit FROM ga_parts WHERE name = '[GA172]剪刀';
  PERFORM pg_temp.chk('SCIS 新建料件單位為「把」', v_unit = '把', v_unit);
  SELECT base_unit INTO v_unit FROM ga_parts WHERE name = '[GA172]電腦';
  PERFORM pg_temp.chk('COMP 新建料件單位為「台」', v_unit = '台', v_unit);
  -- 既有品號：先把單位改成與品類預設不同的值，再用品號匯入一次
  UPDATE ga_parts SET base_unit = '組' WHERE name = '[GA172]剪刀' RETURNING part_code INTO v_code;
  r := ga_ws_property_opening_import(jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GA172]剪刀', 'part_code', v_code)), 'ga172b.xlsx', v_key || '-b', false);
  PERFORM pg_temp.chk('用既有品號匯入成功', (r->>'ok')::boolean AND (r#>>'{data,committed}')::boolean, left(r::text, 400));
  SELECT base_unit INTO v_unit FROM ga_parts WHERE part_code = v_code;
  PERFORM pg_temp.chk('既有品號單位不變、沒有多建料件', v_unit = '組' AND (SELECT count(*) FROM ga_parts WHERE name = '[GA172]剪刀') = 1, v_unit);

  RAISE EXCEPTION 'GA172_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 400) END) ORDER BY n) FROM t_res);
END $$;
