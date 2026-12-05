-- 盤點後續（106：盤虧報廢草稿、盤盈補建卡待辦）的 DEV 整合驗證：全程在同一個交易內，最後用例外把結果帶出來，所以一定整筆回滾，不留任何資料。
-- 執行：node scripts/check-ga-stocktake-followup-dev.cjs（有環境守衛，只連 DEV）。
-- 作法：借用 DEV 既有的 profiles，在交易內臨時給角色與權限、建一個測試部門與測試設備，用 auth.uid() 模擬登入後直接呼叫 ga_ws_stocktake_* 函式。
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
  u_ga uuid; u_appr uuid; u_prop uuid; u_none uuid;
  d1 uuid; cat uuid; role_ga uuid; role_appr uuid; role_prop uuid;
  eq_a uuid; eq_b uuid; eq_c uuid; eq_d uuid; eq_e uuid; eq_f uuid; eq_new uuid; eq_new2 uuid;
  perm_sm uuid; perm_sa uuid; perm_pm uuid;
  r jsonb; v_plan uuid; unit_id uuid; plan_no text; v_n integer; o record; td record; td2 record; s1 uuid; s2 uuid; it_a uuid;
BEGIN
  SELECT id INTO u_ga FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO u_appr FROM profiles ORDER BY id OFFSET 1 LIMIT 1;
  SELECT id INTO u_prop FROM profiles ORDER BY id OFFSET 2 LIMIT 1;
  SELECT id INTO u_none FROM profiles ORDER BY id OFFSET 3 LIMIT 1;
  SELECT id INTO cat FROM ga_equipment_categories
   WHERE deleted_at IS NULL AND is_active AND NOT requires_brand AND NOT requires_model AND NOT requires_serial_number AND ga_category_has_active_path('equipment', id) ORDER BY id LIMIT 1;
  IF u_ga IS NULL OR u_appr IS NULL OR u_prop IS NULL OR u_none IS NULL OR cat IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有足夠的帳號與設備分類', false, format('ga=%s appr=%s prop=%s none=%s cat=%s', u_ga, u_appr, u_prop, u_none, cat));
    RAISE EXCEPTION 'GASTF_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  INSERT INTO organization_units (code, name, type, status) VALUES ('GASTF-D1', '[GASTF]測試部', 'department', 'active') RETURNING id INTO d1;
  SELECT id INTO perm_sm FROM permissions WHERE code = 'general_affairs.stocktake.manage';
  SELECT id INTO perm_sa FROM permissions WHERE code = 'general_affairs.stocktake.approve';
  SELECT id INTO perm_pm FROM permissions WHERE code = 'general_affairs.property.manage';
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gastf_ga', '[GASTF]盤點總務', 'tmp', true, false) RETURNING id INTO role_ga;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gastf_appr', '[GASTF]盤點核准', 'tmp', true, false) RETURNING id INTO role_appr;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gastf_prop', '[GASTF]財產管理', 'tmp', true, false) RETURNING id INTO role_prop;
  INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm_sm, true), (role_appr, perm_sa, true), (role_prop, perm_pm, true);
  DELETE FROM user_roles WHERE user_id IN (u_ga, u_appr, u_prop, u_none);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_ga, role_ga, true), (u_appr, role_appr, true), (u_prop, role_prop, true);
  PERFORM pg_temp.chk('準備：測試帳號、角色與測試部門已建立（交易內，回滾）', true, NULL);

  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GASTF]A 盤虧預設', 'B', 'M') RETURNING id INTO eq_a;
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GASTF]B 盤虧但選待查', 'B', 'M') RETURNING id INTO eq_b;
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GASTF]C 盤虧但選不處理', 'B', 'M') RETURNING id INTO eq_c;
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GASTF]D 盤虧已有進行中報廢單', 'B', 'M') RETURNING id INTO eq_d;
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GASTF]E 盤虧但設備已停用', 'B', 'M') RETURNING id INTO eq_e;
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model, created_at) VALUES (NULL, d1, cat, '[GASTF]F 在', 'B', 'M', now() - interval '1 day') RETURNING id INTO eq_f;
  UPDATE ga_equipment SET status = 'SPARE' WHERE id = eq_e;
  PERFORM ga_scrap_create_draft(ARRAY[eq_d], '先前手動開的單', u_ga, 'MANUAL');

  -- ---------------------------------------------------------------- 建計畫、記盤盈（初盤階段）
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_stocktake_create(jsonb_build_object('name', '[GASTF]後續測試', 'base_date', current_date, 'scopes', jsonb_build_array(jsonb_build_object('kind', 'DEPARTMENT', 'id', d1))));
  PERFORM pg_temp.chk('總務建立盤點計畫成功', (r->>'ok')::boolean, r::text);
  v_plan := (r->'data'->>'id')::uuid; plan_no := r->'data'->>'plan_no';
  SELECT u.id INTO unit_id FROM ga_stocktake_units u WHERE u.plan_id = v_plan;
  PERFORM pg_temp.chk('清冊快照包含 6 件測試設備', (SELECT count(*) FROM ga_stocktake_items i WHERE i.plan_id = v_plan) = 6, NULL);
  r := ga_ws_stocktake_add_surplus(v_plan, unit_id, jsonb_build_object('name', '[GASTF]清冊外印表機', 'note', '放在櫃台後面'));
  PERFORM pg_temp.chk('清冊外物品記為盤盈（1）', (r->>'ok')::boolean AND r->>'status' = '201', r::text);
  r := ga_ws_stocktake_add_surplus(v_plan, unit_id, jsonb_build_object('name', '[GASTF]清冊外碎紙機'));
  PERFORM pg_temp.chk('清冊外物品記為盤盈（2）', (r->>'ok')::boolean, r::text);
  -- 初盤與複盤結果直接寫入（這裡驗證的是核准後的後續，不是標記流程）
  UPDATE ga_stocktake_items SET count_result = CASE WHEN equipment_id = eq_f THEN 'PRESENT' ELSE 'ABSENT' END, counted_at = now() WHERE plan_id = v_plan AND item_kind = 'EQUIPMENT';
  UPDATE ga_stocktake_items SET disposition = 'INVESTIGATE' WHERE plan_id = v_plan AND equipment_id = eq_b;
  UPDATE ga_stocktake_items SET disposition = 'NONE' WHERE plan_id = v_plan AND equipment_id = eq_c;
  UPDATE ga_stocktake_plans SET status = 'PENDING_APPROVAL' WHERE id = v_plan;
  PERFORM pg_temp.chk('盤虧設備沒選處理方式時，預設是轉報廢', (SELECT public.ga_stocktake_default_disposition(i.item_kind, true, public.ga_stocktake_item_tags(i)) FROM ga_stocktake_items i WHERE i.plan_id = v_plan AND i.equipment_id = eq_a) = 'SCRAP', NULL);

  -- ---------------------------------------------------------------- 核准
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_stocktake_transition(v_plan, 'approve');
  PERFORM pg_temp.chk('沒有核准權限的人不能核准', r->>'status' = '403', r::text);
  PERFORM pg_temp.as_user(u_appr);
  r := ga_ws_stocktake_transition(v_plan, 'approve', '核准');
  PERFORM pg_temp.chk('主管核准成功並回報報廢草稿與補建卡待辦數量', (r->>'ok')::boolean AND r->'data'->>'status' = 'CLOSED', r::text);
  PERFORM pg_temp.chk('核准結果：建立 1 張報廢草稿（A）、略過 2 筆（D 已有進行中單、E 設備已停用）、2 筆補建卡待辦',
    (r->'data'->>'scrap_drafts')::int = 1 AND (r->'data'->>'scrap_skipped')::int = 2 AND (r->'data'->>'card_todos')::int = 2, (r->'data')::text);

  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE equipment_id = eq_a AND source_type = 'STOCKTAKE';
  PERFORM pg_temp.chk('A：產生報廢單草稿，來源是這份盤點（source_type／source_id）', o.id IS NOT NULL AND o.status = 'DRAFT' AND o.source_id = v_plan, row_to_json(o)::text);
  PERFORM pg_temp.chk('A：報廢原因帶盤點計畫號與計畫名稱，並說明是盤虧', o.reason LIKE '%' || plan_no || '%' AND o.reason LIKE '%[GASTF]後續測試%' AND o.reason LIKE '%盤虧%', o.reason);
  PERFORM pg_temp.chk('A：建單人是核准的主管，CREATED 事件記錄來源 STOCKTAKE 與計畫 id', o.created_by = u_appr AND EXISTS (SELECT 1 FROM ga_equipment_scrap_events e WHERE e.order_id = o.id AND e.event_type = 'CREATED' AND e.metadata->>'source' = 'STOCKTAKE' AND e.metadata->>'source_id' = v_plan::text), NULL);
  PERFORM pg_temp.chk('A：設備本身沒有被直接報廢（確認前仍是使用中）', (SELECT status FROM ga_equipment WHERE id = eq_a) = 'ACTIVE', NULL);
  PERFORM pg_temp.chk('B（選待查）、C（選不處理）、F（在）都沒有建報廢單', NOT EXISTS (SELECT 1 FROM ga_equipment_scrap_orders WHERE equipment_id IN (eq_b, eq_c, eq_f) AND source_type = 'STOCKTAKE'), NULL);
  PERFORM pg_temp.chk('D：原本就有進行中的報廢單，不重複建立（仍只有 1 張）', (SELECT count(*) FROM ga_equipment_scrap_orders WHERE equipment_id = eq_d) = 1, NULL);
  PERFORM pg_temp.chk('E：設備已停用，略過並把原因記在項目的套用結果', EXISTS (SELECT 1 FROM ga_stocktake_items i WHERE i.plan_id = v_plan AND i.equipment_id = eq_e AND jsonb_array_length(i.apply_result->'after'->'scrap_skipped') = 1) AND NOT EXISTS (SELECT 1 FROM ga_equipment_scrap_orders WHERE equipment_id = eq_e), NULL);
  PERFORM pg_temp.chk('A：項目的套用結果記錄報廢單號', EXISTS (SELECT 1 FROM ga_stocktake_items i WHERE i.plan_id = v_plan AND i.equipment_id = eq_a AND i.apply_result->'after'->'scrap_drafts'->0->>'scrap_no' = o.scrap_no), NULL);
  PERFORM pg_temp.chk('核准事件的內容含報廢草稿數與補建卡待辦數', EXISTS (SELECT 1 FROM ga_stocktake_events e WHERE e.plan_id = v_plan AND e.event_type = 'APPROVED' AND (e.payload->>'scrap_drafts')::int = 1 AND (e.payload->>'card_todos')::int = 2), NULL);

  -- ---------------------------------------------------------------- 補建卡待辦
  SELECT count(*) INTO v_n FROM ga_stocktake_card_todos WHERE plan_id = v_plan;
  PERFORM pg_temp.chk('兩筆清冊外盤盈各產生一筆補建卡待辦，狀態 OPEN', v_n = 2 AND (SELECT count(*) FROM ga_stocktake_card_todos WHERE plan_id = v_plan AND status = 'OPEN') = 2, NULL);
  SELECT * INTO td FROM ga_stocktake_card_todos WHERE plan_id = v_plan AND item_name = '[GASTF]清冊外印表機';
  PERFORM pg_temp.chk('待辦記錄名稱、地點（盤點單位）與掃到的資訊（備註、初盤人）', td.place_text LIKE '%[GASTF]測試部%' AND td.scan_info->>'note' = '放在櫃台後面' AND td.scan_info->>'counted_by_name' IS NOT NULL AND td.item_id IS NOT NULL, row_to_json(td)::text);
  SELECT * INTO td2 FROM ga_stocktake_card_todos WHERE plan_id = v_plan AND item_name = '[GASTF]清冊外碎紙機';
  PERFORM pg_temp.chk('盤點項目已套用補建卡處理（applied_at 有值）', (SELECT applied_at IS NOT NULL AND apply_result->'after'->>'card_todo' = 'true' FROM ga_stocktake_items WHERE id = td.item_id), NULL);

  -- 結案
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GASTF]新建的印表機', 'B', 'M') RETURNING id INTO eq_new;
  INSERT INTO ga_equipment (store_id, use_department_id, category_id, name, brand, model) VALUES (NULL, d1, cat, '[GASTF]新建的碎紙機', 'B', 'M') RETURNING id INTO eq_new2;
  PERFORM pg_temp.as_user(u_none);
  r := ga_ws_stocktake_card_todo_complete(td.id, eq_new);
  PERFORM pg_temp.chk('沒有財產管理權限不能結案待辦', r->>'status' = '403', r::text);
  PERFORM pg_temp.as_user(u_prop);
  r := ga_ws_stocktake_card_todo_complete(td.id, eq_f);
  PERFORM pg_temp.chk('不能連結待辦建立之前就存在的設備', r->>'status' = '400', r::text);
  r := ga_ws_stocktake_card_todo_complete(td.id, gen_random_uuid());
  PERFORM pg_temp.chk('找不到設備回 404', r->>'status' = '404', r::text);
  r := ga_ws_stocktake_card_todo_complete(td.id, eq_new);
  PERFORM pg_temp.chk('財產管理者結案成功，狀態 DONE 並連結設備', (r->>'ok')::boolean AND r->'data'->>'status' = 'DONE' AND (SELECT status = 'DONE' AND equipment_id = eq_new AND done_by_name IS NOT NULL AND done_at IS NOT NULL FROM ga_stocktake_card_todos WHERE id = td.id), r::text);
  PERFORM pg_temp.chk('結案寫入 CARD_TODO_DONE 事件並帶設備', EXISTS (SELECT 1 FROM ga_stocktake_events WHERE plan_id = v_plan AND event_type = 'CARD_TODO_DONE' AND equipment_id = eq_new), NULL);
  r := ga_ws_stocktake_card_todo_complete(td.id, eq_new);
  PERFORM pg_temp.chk('已結案的待辦不能再結案（409）', r->>'status' = '409', r::text);
  r := ga_ws_stocktake_card_todo_complete(td2.id, eq_new);
  PERFORM pg_temp.chk('同一件設備不能連結到兩筆待辦', r->>'status' = '400', r::text);

  -- 取消
  PERFORM pg_temp.as_user(u_none);
  r := ga_ws_stocktake_card_todo_cancel(td2.id, '不需要');
  PERFORM pg_temp.chk('沒有權限的人不能取消待辦', r->>'status' = '403', r::text);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_stocktake_card_todo_cancel(td2.id, '  ');
  PERFORM pg_temp.chk('取消沒填原因不行（400）', r->>'status' = '400', r::text);
  r := ga_ws_stocktake_card_todo_cancel(td2.id, repeat('字', 301));
  PERFORM pg_temp.chk('取消原因超過 300 字不行', r->>'status' = '400', r::text);
  r := ga_ws_stocktake_card_todo_cancel(td2.id, '這是舊物品，不用建卡');
  PERFORM pg_temp.chk('盤點管理者填原因取消成功', (r->>'ok')::boolean AND (SELECT status = 'CANCELLED' AND canceled_reason = '這是舊物品，不用建卡' AND canceled_by_name IS NOT NULL FROM ga_stocktake_card_todos WHERE id = td2.id), r::text);
  PERFORM pg_temp.chk('取消寫入 CARD_TODO_CANCELED 事件並帶原因', EXISTS (SELECT 1 FROM ga_stocktake_events WHERE plan_id = v_plan AND event_type = 'CARD_TODO_CANCELED' AND note = '這是舊物品，不用建卡'), NULL);
  r := ga_ws_stocktake_card_todo_cancel(td2.id, '再取消');
  PERFORM pg_temp.chk('已取消的待辦不能再取消', r->>'status' = '409', r::text);
  PERFORM pg_temp.as_user(u_prop);
  PERFORM pg_temp.chk('已取消的待辦不能再結案', ga_ws_stocktake_card_todo_complete(td2.id, eq_new2)->>'status' = '409', NULL);
  PERFORM pg_temp.chk('財產管理者（沒有盤點管理）也能取消待辦：已完成的不行（409）', ga_ws_stocktake_card_todo_cancel(td.id, '想取消')->>'status' = '409', NULL);

  -- ---------------------------------------------------------------- 權限與資料表
  PERFORM pg_temp.chk('補建卡待辦資料表：登入者、匿名不能直接存取', NOT has_table_privilege('authenticated', 'public.ga_stocktake_card_todos', 'SELECT') AND NOT has_table_privilege('anon', 'public.ga_stocktake_card_todos', 'INSERT'), NULL);
  BEGIN
    UPDATE ga_stocktake_card_todos SET status = 'DONE', done_at = NULL WHERE id = td2.id;
    PERFORM pg_temp.chk('待辦狀態檢查：DONE 沒有完成時間會被擋', false, '沒有丟例外');
  EXCEPTION WHEN check_violation THEN
    PERFORM pg_temp.chk('待辦狀態檢查：DONE 沒有完成時間會被擋', true, NULL);
  END;

  RAISE EXCEPTION 'GASTF_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
END $$;
