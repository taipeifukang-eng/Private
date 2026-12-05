-- 總部與倉庫設備轉移報廢（104）的 DEV 整合驗證：全程在同一個交易內，最後用例外把結果帶出來，所以一定整筆回滾，不留任何資料。
-- 執行：node scripts/check-ga-hq-transfer-scrap-dev.cjs（有環境守衛，只連 DEV）。
-- 作法：借用 DEV 既有的幾個 profiles，在交易內臨時給它們角色、權限、店長名單與測試設備（全部回滾），用 auth.uid() 模擬登入後直接呼叫 ga_ws_* 函式。
CREATE TEMP TABLE t_res (n serial, item text, ok boolean, detail text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.chk(p_item text, p_ok boolean, p_detail text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_res (item, ok, detail) VALUES (p_item, COALESCE(p_ok, false), p_detail)
$$;
CREATE OR REPLACE FUNCTION pg_temp.as_user(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN '' ELSE jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
END $$;

DO $$
DECLARE
  u_ga uuid; u_appr uuid; u_m1 uuid; u_m2 uuid; u_none uuid;
  s1 uuid; s2 uuid; d1 uuid; l1 uuid; l2 uuid; e1 uuid; cat uuid;
  perm_manage uuid; perm_appr uuid; perm_fac uuid; role_ga uuid; role_appr uuid;
  eq_store uuid; eq_hq uuid; eq_a uuid; eq_b uuid; eq_c uuid; eq_d uuid;
  r jsonb; r2 jsonb; t_id uuid; o_id uuid; ev record; q record; v_n record;
  v_photo text; v_n2 record;
BEGIN
  -- ---------------------------------------------------------------- 準備
  SELECT id INTO u_ga FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO u_appr FROM profiles ORDER BY id OFFSET 1 LIMIT 1;
  SELECT id INTO u_m1 FROM profiles ORDER BY id OFFSET 2 LIMIT 1;
  SELECT id INTO u_m2 FROM profiles ORDER BY id OFFSET 3 LIMIT 1;
  SELECT id INTO u_none FROM profiles ORDER BY id OFFSET 4 LIMIT 1;
  SELECT id INTO s1 FROM stores WHERE is_active ORDER BY store_code LIMIT 1;
  SELECT id INTO s2 FROM stores WHERE is_active AND id <> s1 ORDER BY store_code LIMIT 1;
  SELECT id INTO l1 FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active ORDER BY code LIMIT 1;
  SELECT id INTO l2 FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active AND id <> l1 ORDER BY code LIMIT 1;
  SELECT id INTO e1 FROM store_employees WHERE is_active ORDER BY id LIMIT 1;
  SELECT id INTO cat FROM ga_equipment_categories
   WHERE deleted_at IS NULL AND is_active AND NOT requires_brand AND NOT requires_model AND NOT requires_serial_number AND ga_category_has_active_path('equipment', id) ORDER BY id LIMIT 1;
  IF u_ga IS NULL OR u_appr IS NULL OR u_m1 IS NULL OR u_m2 IS NULL OR u_none IS NULL OR s1 IS NULL OR s2 IS NULL OR l1 IS NULL OR l2 IS NULL OR e1 IS NULL OR cat IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有足夠的帳號、門市、庫存位置、員工與分類', false, format('u_ga=%s appr=%s m1=%s m2=%s none=%s s1=%s s2=%s l1=%s l2=%s e1=%s cat=%s', u_ga, u_appr, u_m1, u_m2, u_none, s1, s2, l1, l2, e1, cat));
    RAISE EXCEPTION 'GAXC_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  INSERT INTO organization_units (code, name, type, status) VALUES ('GAXC-D1', '[GAXC]測試部', 'department', 'active') RETURNING id INTO d1;
  SELECT id INTO perm_manage FROM permissions WHERE code = 'general_affairs.equipment.manage';
  SELECT id INTO perm_appr FROM permissions WHERE code = 'general_affairs.equipment_scrap.approve';
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gaxc_ga', '[GAXC]總務', 'tmp', true, false) RETURNING id INTO role_ga;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gaxc_appr', '[GAXC]報廢確認', 'tmp', true, false) RETURNING id INTO role_appr;
  SELECT id INTO perm_fac FROM permissions WHERE code = 'general_affairs.facility.manage';
  INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm_manage, true), (role_appr, perm_appr, true);
  IF perm_fac IS NOT NULL THEN INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm_fac, true); END IF;
  DELETE FROM user_roles WHERE user_id IN (u_ga, u_appr, u_m1, u_m2, u_none);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_ga, role_ga, true), (u_appr, role_appr, true);
  DELETE FROM store_managers WHERE user_id IN (u_ga, u_appr, u_m1, u_m2, u_none);
  INSERT INTO store_managers (user_id, store_id, role_type, is_primary) VALUES (u_m1, s1, 'store_manager', true), (u_m2, s2, 'store_manager', true);
  PERFORM pg_temp.chk('準備：測試帳號、角色、店長名單與測試單位已建立（交易內，回滾）', true, NULL);


  SELECT id INTO perm_fac FROM permissions WHERE code = 'general_affairs.property.manage';
  IF perm_fac IS NOT NULL THEN INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm_fac, true); END IF;

  -- ---------------------------------------------------------------- 一、總部設備 → 門市 → 倉庫 → 報廢
  INSERT INTO ga_equipment (store_id, use_department_id, custodian_employee_id, category_id, name, brand, model) VALUES (NULL, d1, e1, cat, '[GAXC]總部設備', 'B', 'M') RETURNING id INTO eq_hq;
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_create('EQUIPMENT', eq_hq, s1, '配發到門市', NULL, 'STORE');
  PERFORM pg_temp.chk('總部設備→門市：發起成功', (r->>'ok')::boolean, r::text);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.chk('總部設備→門市：總務確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_m1);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('總部設備→門市：店長確認收到', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('到了門市：只剩 store_id', (SELECT store_id = s1 AND use_department_id IS NULL AND custodian_employee_id IS NULL AND inventory_location_id IS NULL FROM ga_equipment WHERE id = eq_hq), NULL);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_create('EQUIPMENT', eq_hq, NULL, '退回倉庫', NULL, 'WAREHOUSE', NULL, NULL, l1);
  PERFORM pg_temp.chk('門市→倉庫：發起成功', (r->>'ok')::boolean, r::text);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.as_user(u_m1);
  PERFORM pg_temp.chk('門市→倉庫：店長確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('門市→倉庫：總務確認收到', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('回到倉庫：只剩庫存位置', (SELECT store_id IS NULL AND inventory_location_id = l1 FROM ga_equipment WHERE id = eq_hq), NULL);
  PERFORM pg_temp.chk('整趟共 2 筆完成的位置異動事件', (SELECT count(*) FROM ga_asset_events WHERE asset_id = eq_hq AND event_type IN ('PLACE_TRANSFER', 'STORE_TRANSFER')) >= 2, NULL);
  r := ga_ws_scrap_save(NULL, jsonb_build_object('equipment_id', eq_hq, 'reason', '跨功能整合：倉庫設備報廢', 'disposal_method', 'DISCARD'), NULL);
  PERFORM pg_temp.chk('倉庫設備：建立報廢單成功', (r->>'ok')::boolean, r::text);
  o_id := (r->'data'->>'id')::uuid;
  r := ga_ws_transfer_create('EQUIPMENT', eq_hq, s1, '報廢中想轉移', NULL, 'STORE');
  PERFORM pg_temp.chk('有進行中報廢單：不能發起轉移（OPEN_SCRAP）', r->>'status' = '409' AND r->>'code' = 'OPEN_SCRAP', r::text);
  PERFORM pg_temp.chk('總務送出報廢單', (ga_ws_scrap_action(o_id, 'submit', NULL, NULL, NULL)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_appr);
  r := ga_ws_scrap_action(o_id, 'approve', NULL, '同意', NULL);
  PERFORM pg_temp.chk('另一人確認：設備報廢', (r->>'ok')::boolean, r::text);

  -- ---------------------------------------------------------------- 二、草稿件改成不編號：財產編號作廢清空
  SELECT * INTO v_n FROM ga_next_property_no('SINGLE', gen_random_uuid(), 'LEDGER', '71', 1);
  INSERT INTO ga_equipment (store_id, category_id, name, brand, model, asset_class_code) VALUES (s1, cat, '[GAXC]待編號', 'B', 'M', '71') RETURNING id INTO eq_a;
  PERFORM set_config('app.ga_property_renumber', 'on', true);
  UPDATE ga_equipment SET property_type = 'LEDGER', property_no = v_n.property_no, property_serial = v_n.property_serial, property_sub = v_n.property_sub, property_batch_id = v_n.property_batch_id WHERE id = eq_a;
  PERFORM set_config('app.ga_property_renumber', 'off', true);
  PERFORM pg_temp.chk('準備：草稿件有財產編號', (SELECT registration_status = 'DRAFT' AND property_no IS NOT NULL FROM ga_equipment WHERE id = eq_a), NULL);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_property_change_judgement(eq_a, 'NONE', '價值低不需編號', false, NULL);
  PERFORM pg_temp.chk('改成不編號：成功', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('改成不編號：編號、流水、子編碼、批次都清空', (SELECT property_type = 'NONE' AND property_no IS NULL AND property_serial IS NULL AND property_sub IS NULL AND property_batch_id IS NULL FROM ga_equipment WHERE id = eq_a), NULL);
  PERFORM pg_temp.chk('改成不編號：留下 PROPERTY_NO_VOIDED 事件記載舊編號', EXISTS (SELECT 1 FROM ga_property_events WHERE equipment_id = eq_a AND event_type = 'PROPERTY_NO_VOIDED' AND voided_property_no = v_n.property_no), NULL);
  PERFORM pg_temp.chk('改成不編號：JUDGEMENT_CHANGED 事件記載作廢編號', EXISTS (SELECT 1 FROM ga_property_events WHERE equipment_id = eq_a AND event_type = 'JUDGEMENT_CHANGED' AND voided_property_no = v_n.property_no), NULL);
  RAISE EXCEPTION 'GAXC_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
END $$;
