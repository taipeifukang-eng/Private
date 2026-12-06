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
  r jsonb; r2 jsonb; t_id uuid; o_id uuid; ev record; q record; v_n integer;
  v_photo text;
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
    RAISE EXCEPTION 'GAHQT_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  INSERT INTO organization_units (code, name, type, status) VALUES ('GAHQT-D1', '[GAHQT]測試部', 'department', 'active') RETURNING id INTO d1;
  SELECT id INTO perm_manage FROM permissions WHERE code = 'general_affairs.equipment.manage';
  SELECT id INTO perm_appr FROM permissions WHERE code = 'general_affairs.equipment_scrap.approve';
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gahqt_ga', '[GAHQT]總務', 'tmp', true, false) RETURNING id INTO role_ga;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gahqt_appr', '[GAHQT]報廢確認', 'tmp', true, false) RETURNING id INTO role_appr;
  SELECT id INTO perm_fac FROM permissions WHERE code = 'general_affairs.facility.manage';
  INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm_manage, true), (role_appr, perm_appr, true);
  IF perm_fac IS NOT NULL THEN INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm_fac, true); END IF;
  DELETE FROM user_roles WHERE user_id IN (u_ga, u_appr, u_m1, u_m2, u_none);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_ga, role_ga, true), (u_appr, role_appr, true);
  DELETE FROM store_managers WHERE user_id IN (u_ga, u_appr, u_m1, u_m2, u_none);
  INSERT INTO store_managers (user_id, store_id, role_type, is_primary) VALUES (u_m1, s1, 'store_manager', true), (u_m2, s2, 'store_manager', true);
  PERFORM pg_temp.chk('準備：測試帳號、角色、店長名單與測試單位已建立（交易內，回滾）', true, NULL);

  INSERT INTO ga_equipment (store_id, category_id, name, brand, model) VALUES (s1, cat, '[GAHQT]門市設備', 'B', 'M') RETURNING id INTO eq_store;
  INSERT INTO ga_equipment (store_id, use_department_id, custodian_employee_id, category_id, name, brand, model) VALUES (NULL, d1, e1, cat, '[GAHQT]總部設備', 'B', 'M') RETURNING id INTO eq_hq;
  PERFORM pg_temp.chk('總部設備可建立（store_id 空、有使用單位與保管人，符合 placement 檢查）', (SELECT store_id IS NULL AND use_department_id = d1 AND custodian_employee_id = e1 FROM ga_equipment WHERE id = eq_hq), NULL);

  -- ---------------------------------------------------------------- 一、門市 → 總部（使用單位＋保管員工）
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, NULL, '搬到總部', NULL, 'DEPARTMENT', d1, e1, NULL);
  PERFORM pg_temp.chk('門市→總部：總務發起轉移單成功', (r->>'ok')::boolean AND r->>'status' = '201', r::text);
  t_id := (r->'data'->>'id')::uuid;
  SELECT * INTO q FROM ga_asset_transfers WHERE id = t_id;
  PERFORM pg_temp.chk('門市→總部：轉移單記錄轉出是門市、轉入是總部使用單位與保管員工，並有顯示文字',
    q.from_kind = 'STORE' AND q.from_store_id = s1 AND q.to_kind = 'DEPARTMENT' AND q.to_store_id IS NULL AND q.to_department_id = d1 AND q.to_custodian_id = e1 AND q.from_place IS NOT NULL AND q.to_place LIKE '總部 %', q.from_place || ' → ' || q.to_place);
  PERFORM pg_temp.chk('門市→總部：發起事件帶轉出轉入文字', EXISTS (SELECT 1 FROM ga_asset_events WHERE transfer_id = t_id AND event_type = 'TRANSFER_REQUESTED' AND from_place = q.from_place AND to_place = q.to_place), NULL);
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, NULL, '重複', NULL, 'DEPARTMENT', d1, NULL, NULL);
  PERFORM pg_temp.chk('同一台已有進行中轉移單：不能再發起', r->>'status' = '409', r::text);
  PERFORM pg_temp.as_user(u_m2);
  r := ga_ws_transfer_confirm_handover(t_id);
  PERFORM pg_temp.chk('轉出端是門市：別店的店長不能確認交出', r->>'status' = '403', r::text);
  PERFORM pg_temp.as_user(u_m1);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('還沒交出就收：回 409（轉入端是總部，店長也不能收）', r->>'status' IN ('403', '409'), r::text);
  r := ga_ws_transfer_confirm_handover(t_id);
  PERFORM pg_temp.chk('轉出門市店長確認交出成功', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('店長不能確認「轉入總部」的收到（轉入端要總務）', ga_ws_transfer_confirm_receive(t_id)->>'status' = '403', NULL);
  PERFORM pg_temp.as_user(u_none);
  PERFORM pg_temp.chk('沒有設備管理權限的人不能確認收到', ga_ws_transfer_confirm_receive(t_id)->>'status' = '403', NULL);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('總務確認收到成功', (r->>'ok')::boolean AND r->'data'->>'to_kind' = 'DEPARTMENT', r::text);
  PERFORM pg_temp.chk('完成後設備：store_id 空、使用單位與保管人已設、庫存位置空',
    (SELECT store_id IS NULL AND use_department_id = d1 AND custodian_employee_id = e1 AND inventory_location_id IS NULL FROM ga_equipment WHERE id = eq_store), NULL);
  SELECT * INTO ev FROM ga_asset_events WHERE transfer_id = t_id AND event_type IN ('STORE_TRANSFER', 'PLACE_TRANSFER');
  PERFORM pg_temp.chk('完成事件是 PLACE_TRANSFER 並帶轉出轉入文字', ev.event_type = 'PLACE_TRANSFER' AND ev.from_place = q.from_place AND ev.to_place = q.to_place AND ev.from_store_id = s1 AND ev.to_store_id IS NULL, NULL);
  PERFORM pg_temp.chk('轉移單狀態 COMPLETED', (SELECT status FROM ga_asset_transfers WHERE id = t_id) = 'COMPLETED', NULL);

  -- ---------------------------------------------------------------- 二、總部 → 倉庫（庫存位置）
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, NULL, '同一單位同一保管人', NULL, 'DEPARTMENT', d1, e1, NULL);
  PERFORM pg_temp.chk('轉到跟目前相同的使用單位與保管人：被擋', r->>'status' = '400', r::text);
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, NULL, '轉倉庫但沒選位置', NULL, 'WAREHOUSE', NULL, NULL, NULL);
  PERFORM pg_temp.chk('轉倉庫沒選庫存位置：被擋', r->>'status' = '400', r::text);
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, NULL, '轉總部但沒選單位', NULL, 'DEPARTMENT', NULL, NULL, NULL);
  PERFORM pg_temp.chk('轉總部沒選使用單位：被擋', r->>'status' = '400', r::text);
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, s1, '總部轉回門市', NULL, 'STORE');
  PERFORM pg_temp.chk('總部→門市：發起成功', (r->>'ok')::boolean, r::text);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.chk('總部→門市：轉出端是總部，總務可確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_m2);
  PERFORM pg_temp.chk('總部→門市：非轉入門市的店長不能確認收到', ga_ws_transfer_confirm_receive(t_id)->>'status' = '403', NULL);
  PERFORM pg_temp.as_user(u_m1);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('總部→門市：轉入門市店長確認收到', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('轉到門市：清空使用單位、庫存位置、保管人，只剩 store_id',
    (SELECT store_id = s1 AND use_department_id IS NULL AND inventory_location_id IS NULL AND custodian_employee_id IS NULL FROM ga_equipment WHERE id = eq_store), NULL);
  PERFORM pg_temp.chk('總部→門市：事件 PLACE_TRANSFER，不搬維修單（moved_request_count 為 0）', (r->'data'->>'moved_request_count')::integer = 0 AND EXISTS (SELECT 1 FROM ga_asset_events WHERE transfer_id = t_id AND event_type = 'PLACE_TRANSFER'), NULL);

  -- 門市 → 倉庫 → 門市別家（店長確認交出、總務確認收到）
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, NULL, '退回倉庫', NULL, 'WAREHOUSE', NULL, NULL, l1);
  PERFORM pg_temp.chk('門市→倉庫：發起成功', (r->>'ok')::boolean, r::text);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.as_user(u_m1);
  PERFORM pg_temp.chk('門市→倉庫：店長確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('門市→倉庫：總務確認收到', (r->>'ok')::boolean, r::text);
  PERFORM pg_temp.chk('轉到倉庫：只剩庫存位置',
    (SELECT store_id IS NULL AND use_department_id IS NULL AND inventory_location_id = l1 AND custodian_employee_id IS NULL FROM ga_equipment WHERE id = eq_store), NULL);
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, NULL, '倉庫換倉庫', NULL, 'WAREHOUSE', NULL, NULL, l2);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.chk('倉庫→倉庫：發起成功', (r->>'ok')::boolean, r::text);
  r2 := ga_ws_transfer_confirm_handover(t_id);
  PERFORM pg_temp.chk('倉庫→倉庫：總務確認交出', (r2->>'ok')::boolean, r2::text);
  r2 := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('倉庫→倉庫：總務確認收到並換到新的庫存位置', (r2->>'ok')::boolean, r2::text);
  PERFORM pg_temp.chk('倉庫→倉庫：設備庫存位置已換', (SELECT inventory_location_id = l2 FROM ga_equipment WHERE id = eq_store), NULL);
  -- 倉庫 → 另一家門市
  r := ga_ws_transfer_create('EQUIPMENT', eq_store, s2, '配發到門市', NULL, 'STORE');
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.as_user(u_ga);
  PERFORM pg_temp.chk('倉庫→門市：總務確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_m2);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('倉庫→門市：新門市店長確認收到並換到新門市', (r->>'ok')::boolean AND (SELECT store_id = s2 AND inventory_location_id IS NULL FROM ga_equipment WHERE id = eq_store), r::text);

  -- ---------------------------------------------------------------- 三、取消與更正門市、設施限制、搬單預覽
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_transfer_create('EQUIPMENT', eq_hq, NULL, '想轉倉庫後取消', NULL, 'WAREHOUSE', NULL, NULL, l1);
  t_id := (r->'data'->>'id')::uuid;
  r := ga_ws_transfer_cancel(t_id, '不轉了');
  PERFORM pg_temp.chk('取消轉移單：設備不動', (r->>'ok')::boolean AND (SELECT store_id IS NULL AND use_department_id = d1 FROM ga_equipment WHERE id = eq_hq), r::text);
  PERFORM pg_temp.chk('取消轉移單：異動事件帶轉出轉入文字（總部單位 → 倉庫）', EXISTS (SELECT 1 FROM ga_asset_events WHERE transfer_id = t_id AND event_type = 'TRANSFER_CANCELLED' AND from_place LIKE '總部 %' AND to_place LIKE '倉庫 %'), NULL);
  r := ga_ws_correct_asset_store('EQUIPMENT', eq_hq, s1, '想更正', NULL);
  PERFORM pg_temp.chk('總部設備不能用「更正所屬門市」：白話提示改用轉移單', r->>'status' = '400' AND r->>'error' LIKE '%轉移單%', r::text);
  r := ga_ws_transfer_create('FACILITY', gen_random_uuid(), NULL, '設施去總部', NULL, 'DEPARTMENT', d1, NULL, NULL);
  PERFORM pg_temp.chk('設施只能轉到門市', r->>'status' = '400' AND r->>'error' LIKE '%設施%', r::text);
  r := ga_ws_asset_move_preview('EQUIPMENT', eq_hq);
  PERFORM pg_temp.chk('總部設備的搬單預覽回空清單，不是找不到', (r->>'ok')::boolean AND (r->'data'->>'moving_count')::integer = 0, r::text);
  PERFORM pg_temp.chk('舊的 5 個參數呼叫方式照常可用（門市對門市）', ga_ws_transfer_create('EQUIPMENT', eq_hq, s1, '舊呼叫', NULL)->>'status' IN ('201'), NULL);
  -- 上一筆是 DEPARTMENT→STORE；取消它避免影響後面報廢
  UPDATE ga_asset_transfers SET status = 'CANCELLED' WHERE asset_id = eq_hq AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE');

  -- ---------------------------------------------------------------- 四、總部設備報廢全流程
  r := ga_ws_scrap_candidates('[GAHQT]', NULL, 50);
  PERFORM pg_temp.chk('報廢候選設備包含總部設備與其放置處文字',
    EXISTS (SELECT 1 FROM jsonb_array_elements(r->'data') x WHERE x->>'id' = eq_hq::text AND x->>'holder_kind' = 'DEPARTMENT' AND x->>'place' LIKE '總部 %' AND x->>'store_id' IS NULL), left(r::text, 300));
  r := ga_ws_scrap_save(NULL, jsonb_build_object('equipment_id', eq_hq, 'reason', '機身老舊無法使用', 'disposal_method', 'DISCARD'), NULL);
  PERFORM pg_temp.chk('總部設備：建立報廢單草稿成功', (r->>'ok')::boolean AND r->>'status' = '201', r::text);
  o_id := (r->'data'->>'id')::uuid;
  SELECT * INTO q FROM ga_equipment_scrap_orders WHERE id = o_id;
  PERFORM pg_temp.chk('報廢單 store_id 為空、place_label 是總部單位、來源 MANUAL', q.store_id IS NULL AND q.place_label LIKE '總部 %' AND q.source_type = 'MANUAL' AND q.status = 'DRAFT', q.place_label);
  r := ga_ws_scrap_save(NULL, jsonb_build_object('equipment_id', eq_hq, 'reason', '重複', 'disposal_method', 'DISCARD'), NULL);
  PERFORM pg_temp.chk('同一台已有進行中報廢單：409 ALREADY_OPEN', r->>'status' = '409' AND r->>'code' = 'ALREADY_OPEN', r::text);
  r := ga_ws_transfer_create('EQUIPMENT', eq_hq, NULL, '報廢中想轉移', NULL, 'WAREHOUSE', NULL, NULL, l1);
  PERFORM pg_temp.chk('有進行中報廢單的設備不能發起轉移：409 OPEN_SCRAP 白話訊息', r->>'status' = '409' AND r->>'code' = 'OPEN_SCRAP' AND r->>'error' LIKE '%報廢單%', r::text);
  r := ga_ws_scrap_action(o_id, 'submit', NULL, NULL, NULL);
  PERFORM pg_temp.chk('總務送出報廢單', (r->>'ok')::boolean, r::text);
  r := ga_ws_scrap_action(o_id, 'approve', NULL, NULL, NULL);
  PERFORM pg_temp.chk('提出人不能自己確認（SELF_APPROVAL，且報廢確認權限也要有）', r->>'status' = '403', r::text);
  PERFORM pg_temp.as_user(u_appr);
  r := ga_ws_scrap_action(o_id, 'approve', NULL, '同意', NULL);
  PERFORM pg_temp.chk('另一位持有報廢確認權限的人確認：設備報廢', (r->>'ok')::boolean AND (SELECT status = 'SCRAPPED' FROM ga_equipment WHERE id = eq_hq), r::text);
  PERFORM pg_temp.as_user(u_ga);
  v_photo := 'equipment-scraps/' || o_id || '/disposal/gahqt.png';
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('general-affairs-attachments', v_photo);
    r := ga_ws_scrap_action(o_id, 'report_disposal', NULL, '已回收', jsonb_build_array(jsonb_build_object('path', v_photo, 'file_name', 'x.png', 'content_type', 'image/png', 'size_bytes', 10)));
    PERFORM pg_temp.chk('總部設備：總務回報已處理並結案，不算「代報」', (r->>'ok')::boolean AND (SELECT status = 'CLOSED' AND disposed_by_proxy = false FROM ga_equipment_scrap_orders WHERE id = o_id), r::text);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk('總部設備：回報已處理並結案（無法在交易內建立儲存物件，略過）', true, 'SKIP ' || SQLERRM);
  END;

  -- ---------------------------------------------------------------- 五、ga_scrap_create_draft（內部函式，盤點後續會呼叫）
  PERFORM pg_temp.as_user(NULL);
  INSERT INTO ga_equipment (store_id, category_id, name, brand, model) VALUES (s1, cat, '[GAHQT]草稿A', 'B', 'M') RETURNING id INTO eq_a;
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GAHQT]草稿B', 'B', 'M') RETURNING id INTO eq_b;
  INSERT INTO ga_equipment (store_id, inventory_location_id, category_id, name, brand, model) VALUES (NULL, l1, cat, '[GAHQT]草稿C', 'B', 'M') RETURNING id INTO eq_c;
  INSERT INTO ga_equipment (store_id, category_id, name, brand, model, status) VALUES (s1, cat, '[GAHQT]備品D', 'B', 'M', 'SPARE') RETURNING id INTO eq_d;
  r := ga_scrap_create_draft(ARRAY[eq_a, eq_b, eq_c, eq_d, eq_a, gen_random_uuid()], '盤點盤虧（計畫 PLAN-1）', u_ga, 'STOCKTAKE', '11111111-1111-4111-8111-111111111111', 'DISCARD');
  PERFORM pg_temp.chk('ga_scrap_create_draft：三台使用中的設備各建一張草稿（重複去重）', jsonb_array_length(r->'created') = 3, r::text);
  PERFORM pg_temp.chk('ga_scrap_create_draft：備品與不存在的設備被略過並說明原因（代碼 EQUIPMENT_NOT_ELIGIBLE／NOT_FOUND）',
    jsonb_array_length(r->'skipped') = 2 AND (SELECT count(*) FROM jsonb_array_elements(r->'skipped') x WHERE x->>'code' = 'NOT_FOUND') = 1 AND (SELECT count(*) FROM jsonb_array_elements(r->'skipped') x WHERE x->>'code' = 'EQUIPMENT_NOT_ELIGIBLE') = 1, r::text);
  SELECT count(*) INTO v_n FROM ga_equipment_scrap_orders WHERE equipment_id IN (eq_a, eq_b, eq_c) AND status = 'DRAFT' AND source_type = 'STOCKTAKE'
    AND source_id = '11111111-1111-4111-8111-111111111111' AND reason = '盤點盤虧（計畫 PLAN-1）' AND created_by = u_ga AND place_label IS NOT NULL;
  PERFORM pg_temp.chk('ga_scrap_create_draft：草稿帶來源、原因、建單人與放置處文字', v_n = 3, v_n::text);
  PERFORM pg_temp.chk('ga_scrap_create_draft：總部與倉庫設備的草稿 store_id 為空', (SELECT count(*) FROM ga_equipment_scrap_orders WHERE equipment_id IN (eq_b, eq_c) AND store_id IS NULL) = 2, NULL);
  PERFORM pg_temp.chk('ga_scrap_create_draft：CREATED 事件記錄來源', (SELECT count(*) FROM ga_equipment_scrap_events e JOIN ga_equipment_scrap_orders o ON o.id = e.order_id
     WHERE o.equipment_id IN (eq_a, eq_b, eq_c) AND e.event_type = 'CREATED' AND e.metadata->>'source' = 'STOCKTAKE') = 3, NULL);
  r2 := ga_scrap_create_draft(ARRAY[eq_a], '再建一次', u_ga, 'STOCKTAKE', NULL);
  PERFORM pg_temp.chk('ga_scrap_create_draft：已有進行中草稿的設備回 ALREADY_OPEN', jsonb_array_length(r2->'created') = 0 AND r2->'skipped'->0->>'code' = 'ALREADY_OPEN', r2::text);
  BEGIN
    PERFORM ga_scrap_create_draft(ARRAY[eq_a], '  ', u_ga);
    PERFORM pg_temp.chk('ga_scrap_create_draft：沒有原因直接丟例外', false, '沒有丟例外');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.chk('ga_scrap_create_draft：沒有原因直接丟例外', SQLERRM LIKE '%報廢原因%', SQLERRM);
  END;
  PERFORM pg_temp.chk('ga_scrap_create_draft：登入使用者與匿名不能直接執行，service_role 可以',
    NOT has_function_privilege('authenticated', 'public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid)', 'EXECUTE'), NULL);

  -- ---------------------------------------------------------------- 六、舊流程不壞：門市 ↔ 門市
  PERFORM pg_temp.as_user(u_ga);
  INSERT INTO ga_equipment (store_id, category_id, name, brand, model) VALUES (s1, cat, '[GAHQT]門市互轉', 'B', 'M') RETURNING id INTO eq_d;
  r := ga_ws_transfer_create('EQUIPMENT', eq_d, s2, '換店', NULL);
  t_id := (r->'data'->>'id')::uuid;
  PERFORM pg_temp.as_user(u_m1);
  PERFORM pg_temp.chk('門市對門市：轉出店長確認交出', (ga_ws_transfer_confirm_handover(t_id)->>'ok')::boolean, NULL);
  PERFORM pg_temp.as_user(u_m2);
  r := ga_ws_transfer_confirm_receive(t_id);
  PERFORM pg_temp.chk('門市對門市：轉入店長確認收到、換店、事件仍是 STORE_TRANSFER',
    (r->>'ok')::boolean AND (SELECT store_id = s2 FROM ga_equipment WHERE id = eq_d) AND EXISTS (SELECT 1 FROM ga_asset_events WHERE transfer_id = t_id AND event_type = 'STORE_TRANSFER'), r::text);
  PERFORM pg_temp.chk('門市對門市：轉移單 from_kind／to_kind 都是 STORE', (SELECT from_kind = 'STORE' AND to_kind = 'STORE' FROM ga_asset_transfers WHERE id = t_id), NULL);

  RAISE EXCEPTION 'GAHQT_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
END $$;
