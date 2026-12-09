-- 總務整併第二批 M5／M6（補丁 116、117）的 DEV 整合驗證：全程在同一個交易內，最後用例外把結果帶出來，所以一定整筆回滾，不留任何資料。
-- 執行：node scripts/check-ga-b2-card-no-dev.cjs GAB2.facility-merge.sql（有環境守衛，只連 DEV）。
-- 內容：設施併入後 FACILITY 資產類型一律被擋（轉移、搬移預覽、貼標待辦、需求單）、舊設施表不能新增、原本設備的報修與歷史查詢仍可用；
--      相容性只留 PART（主設備品號 -> 適用耗材品號）的新增／替換／版本衝突／各種錯誤、品號刪除連帶軟刪相容性；
--      品類勾必填保固時品號必填保固月數（新增與修改）、品號可改欄位清單、7 個範本 RPC 回 410 已停用。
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
  u_ga uuid; s1 uuid; c_prnt uuid; c_papr uuid;
  perm uuid; role_ga uuid; pcode text;
  r jsonb; r2 jsonb; msg text; v_n integer; eid uuid;
  p_main uuid; p_c1 uuid; p_c2 uuid; p_c3 uuid; p_w uuid; p_w2 uuid; cat_w uuid; v_ver text; v_upd timestamptz;
BEGIN
  -- ================================================================ 準備
  SELECT id INTO u_ga FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO s1 FROM stores WHERE is_active ORDER BY store_code LIMIT 1;
  SELECT id INTO c_prnt FROM ga_item_categories WHERE code = 'PRNT';
  SELECT id INTO c_papr FROM ga_item_categories WHERE code = 'PAPR';
  IF u_ga IS NULL OR s1 IS NULL OR c_prnt IS NULL OR c_papr IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有帳號、門市與品類', false, format('u_ga=%s s1=%s prnt=%s papr=%s', u_ga, s1, c_prnt, c_papr));
    RAISE EXCEPTION 'GAB2_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gab2_fm', '[GAB2]總務', 'tmp', true, false) RETURNING id INTO role_ga;
  FOR pcode IN SELECT unnest(ARRAY['general_affairs.part.view', 'general_affairs.part.manage', 'general_affairs.equipment.manage', 'general_affairs.item_master.manage',
                                  'general_affairs.request.create', 'general_affairs.request.manage', 'general_affairs.inventory_transaction.manage']) LOOP
    SELECT id INTO perm FROM permissions WHERE permissions.code = pcode;
    IF perm IS NOT NULL THEN INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (role_ga, perm, true) ON CONFLICT DO NOTHING; END IF;
  END LOOP;
  DELETE FROM user_roles WHERE user_id = u_ga;
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_ga, role_ga, true);
  PERFORM pg_temp.as_user(u_ga);
  PERFORM pg_temp.chk('準備：測試帳號與角色已建立（交易內，回滾）', true, NULL);
  eid := pg_temp.mkeq(pg_temp.mkpart('PRNT', '[GAB2M5]印表機'), s1, NULL, 'ACTIVE', DATE '2026-12-06');

  -- ================================================================ A. M5 設施併入
  PERFORM pg_temp.chk('A1 ga_service_requests.facility_id 已移除', NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ga_service_requests' AND column_name = 'facility_id'), NULL);
  r := ga_ws_transfer_create('FACILITY', eid, s1, '測試', NULL, 'STORE');
  PERFORM pg_temp.chk('A2 轉移單資產類型 FACILITY 回 400 資產類型錯誤', (r->>'status')::int = 400 AND r->>'error' LIKE '資產類型錯誤%', r::text);
  r := ga_ws_asset_move_preview('FACILITY', eid);
  PERFORM pg_temp.chk('A3 搬移預覽資產類型 FACILITY 回 400', (r->>'status')::int = 400, r::text);
  r := ga_ws_asset_move_preview('EQUIPMENT', eid);
  PERFORM pg_temp.chk('A4 設備搬移預覽照常可用', (r->>'ok')::boolean, r::text);
  r := ga_ws_onboarding_list(ARRAY['NEEDS_EQUIPMENT_PHOTO'], 'FACILITY', NULL, NULL, 10, 0);
  PERFORM pg_temp.chk('A5 貼標待辦資產類型 FACILITY 回 400', (r->>'status')::int = 400, r::text);
  r := ga_ws_onboarding_list(ARRAY['NEEDS_EQUIPMENT_PHOTO', 'NEEDS_LABEL_PHOTO', 'PENDING_GA_REVIEW', 'COMPLETED'], NULL, NULL, NULL, 10, 0);
  PERFORM pg_temp.chk('A6 貼標待辦清單照常可用（不含設施）', (r->>'ok')::boolean AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'data'->'rows') x WHERE x->>'asset_type' <> 'EQUIPMENT'), left(r::text, 300));
  r := ga_ws_onboarding_progress(NULL, true);
  PERFORM pg_temp.chk('A7 貼標進度照常可用，facility 區塊固定為 0', (r->>'ok')::boolean AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'data'->'stores') x WHERE (x->'facility'->>'total')::int <> 0), left(r::text, 300));
  r := ga_ws_asset_repair_summary('EQUIPMENT', NULL, NULL, 10, 0);
  PERFORM pg_temp.chk('A8 報修統計（設備）可用', (r->>'ok')::boolean, left(r::text, 300));
  r := ga_ws_asset_repair_summary('FACILITY', NULL, NULL, 10, 0);
  PERFORM pg_temp.chk('A9 報修統計資產類型 FACILITY 回 400', (r->>'status')::int = 400, r::text);
  r := ga_ws_asset_maintenance_history(NULL, NULL, NULL, NULL, NULL, NULL, NULL, 10, 0);
  PERFORM pg_temp.chk('A10 維修紀錄查詢（不指定類型）可用', (r->>'ok')::boolean, left(r::text, 300));
  r := ga_ws_req_create(jsonb_build_object('store_id', s1, 'request_type', 'REPAIR', 'title', '[GAB2M5]設施報修', 'description', '測試', 'resource_type', 'FACILITY'), NULL);
  PERFORM pg_temp.chk('A11 需求單 resource_type = FACILITY 回 400 FACILITY_RETIRED', (r->>'status')::int = 400 AND r->>'code' = 'FACILITY_RETIRED', r::text);
  r := ga_ws_req_create(jsonb_build_object('store_id', s1, 'request_type', 'REPAIR', 'title', '[GAB2M5]設備報修', 'description', '測試', 'resource_type', 'EQUIPMENT', 'equipment_id', eid), NULL);
  PERFORM pg_temp.chk('A12 設備報修照常建立', (r->>'ok')::boolean, left(r::text, 300));
  r2 := ga_ws_asset_move_preview('EQUIPMENT', eid);
  PERFORM pg_temp.chk('A13 搬移預覽看得到這張設備報修', (r2->'data'->>'moving_count')::int = 1, left(r2::text, 300));
  msg := pg_temp.err($e$INSERT INTO ga_facilities (store_id, name) VALUES ((SELECT id FROM stores LIMIT 1), '[GAB2M5]設施')$e$);
  PERFORM pg_temp.chk('A14 舊設施表不能新增', msg LIKE '%舊設施表不再新增%', msg);
  msg := pg_temp.err($e$INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, event_type) VALUES ('FACILITY', gen_random_uuid(), 'x', 'STORE_CORRECTION')$e$);
  PERFORM pg_temp.chk('A15 異動事件不能再寫 FACILITY', msg IS NOT NULL, msg);
  msg := pg_temp.err($e$INSERT INTO ga_resource_attachments (resource_type, resource_id, purpose, storage_bucket, storage_path, file_name, content_type, size_bytes) VALUES ('FACILITY', gen_random_uuid(), 'PRIMARY_IMAGE', 'general-affairs-attachments', 'facility/x/primary_image/a.png', 'a.png', 'image/png', 1)$e$);
  PERFORM pg_temp.chk('A16 附件不能再掛 FACILITY', msg IS NOT NULL, msg);
  PERFORM pg_temp.chk('A17 設施只能轉門市的觸發器與函式仍在（D10）', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_asset_transfers_facility_card_store_only') AND (SELECT position('FACILITY_STORE_ONLY' IN prosrc) > 0 FROM pg_proc WHERE proname = 'ga_ws_transfer_create'), NULL);
  PERFORM pg_temp.chk('A18 ga_wo_row 仍保留 facility_id、facility_name 兩個鍵（值為 null）', (SELECT position('''facility_id'', NULL::uuid' IN prosrc) > 0 FROM pg_proc WHERE proname = 'ga_wo_row'), NULL);

  -- ================================================================ B. M6 相容性只留 PART
  p_main := pg_temp.mkpart('PRNT', '[GAB2M6]主設備');
  p_c1 := pg_temp.mkpart('PAPR', '[GAB2M6]耗材一');
  p_c2 := pg_temp.mkpart('PAPR', '[GAB2M6]耗材二');
  p_c3 := pg_temp.mkpart('PAPR', '[GAB2M6]耗材三');
  r := ga_ws_replace_target_compat('PART', p_main, ARRAY[p_c1, p_c2], NULL);
  PERFORM pg_temp.chk('B1 設定適用耗材兩個：新增 2、移除 0', (r->>'ok')::boolean AND (r->'data'->>'added')::int = 2 AND (r->'data'->>'removed')::int = 0, r::text);
  v_ver := r->'data'->>'version';
  r := ga_ws_replace_target_compat('PART', p_main, ARRAY[p_c1, p_c2], v_ver);
  PERFORM pg_temp.chk('B2 內容沒變再存一次：新增 0、移除 0', (r->>'ok')::boolean AND (r->'data'->>'added')::int = 0 AND (r->'data'->>'removed')::int = 0, r::text);
  r := ga_ws_replace_target_compat('PART', p_main, ARRAY[p_c1], 'stale-version');
  PERFORM pg_temp.chk('B3 版本不符回 409 STALE', (r->>'status')::int = 409 AND r->>'code' = 'STALE', r::text);
  r := ga_ws_replace_target_compat('PART', p_main, ARRAY[p_c1, p_c3], v_ver);
  PERFORM pg_temp.chk('B4 換成耗材一＋三：新增 1、移除 1', (r->>'ok')::boolean AND (r->'data'->>'added')::int = 1 AND (r->'data'->>'removed')::int = 1, r::text);
  r := ga_ws_replace_target_compat('EQUIPMENT', p_main, ARRAY[p_c1], NULL);
  PERFORM pg_temp.chk('B5 target_type 不是 PART 回 400', (r->>'status')::int = 400, r::text);
  r := ga_ws_replace_target_compat('PART', p_main, ARRAY[p_main], NULL);
  PERFORM pg_temp.chk('B6 主設備品號不能同時是自己的耗材（400）', (r->>'status')::int = 400, r::text);
  r := ga_ws_replace_target_compat('PART', p_main, ARRAY[gen_random_uuid()], NULL);
  PERFORM pg_temp.chk('B7 耗材清單有不存在的品號回 400', (r->>'status')::int = 400, r::text);
  r := ga_ws_replace_target_compat('PART', gen_random_uuid(), ARRAY[p_c1], NULL);
  PERFORM pg_temp.chk('B8 主設備品號不存在回 404', (r->>'status')::int = 404, r::text);
  msg := pg_temp.err(format($e$INSERT INTO ga_part_target_compatibilities (target_type, target_id, part_id) VALUES ('FACILITY', %L, %L)$e$, p_main, p_c1));
  PERFORM pg_temp.chk('B9 直接寫入非 PART 的相容性被約束擋下', msg IS NOT NULL, msg);
  PERFORM pg_temp.as_user(NULL);
  r := ga_ws_replace_target_compat('PART', p_main, ARRAY[p_c1], NULL);
  PERFORM pg_temp.chk('B10 沒登入不能改（401）', (r->>'status')::int = 401, r::text);
  PERFORM pg_temp.as_user(u_ga);
  r := ga_ws_delete_part(p_c1, '測試刪除耗材');
  PERFORM pg_temp.chk('B11 刪除耗材品號連帶軟刪 1 筆相容性', (r->>'ok')::boolean AND (r->'data'->>'deleted_compatibilities')::int = 1, r::text);
  r := ga_ws_delete_part(p_main, '測試刪除主設備');
  PERFORM pg_temp.chk('B12 刪除主設備品號連帶軟刪 1 筆相容性（耗材三）', (r->>'ok')::boolean AND (r->'data'->>'deleted_compatibilities')::int = 1, r::text);
  PERFORM pg_temp.chk('B13 這兩個品號底下沒有未刪除的相容性', NOT EXISTS (SELECT 1 FROM ga_part_target_compatibilities WHERE deleted_at IS NULL AND (target_id IN (p_main, p_c1) OR part_id IN (p_main, p_c1))), NULL);

  -- 軟刪除用的交易內旗標（正式環境每個 RPC 是獨立交易；測試全在同一交易，要手動清掉）。
  PERFORM set_config('app.ga_soft_delete_part', 'false', true);
  PERFORM set_config('app.ga_soft_delete_inventory_location_part', 'false', true);

  -- ================================================================ C. 品類必填保固 -> 品號必填保固月數
  r := ga_ws_item_category_save(NULL, jsonb_build_object('mgmt_code', '07', 'code', 'ZZZW', 'name', '[GAB2M6]必填保固品類', 'label_spec', 'BIG', 'requires_warranty', true), NULL);
  PERFORM pg_temp.chk('C1 建立勾必填保固的品類', (r->>'ok')::boolean, r::text);
  cat_w := (r->'data'->>'id')::uuid;
  msg := pg_temp.err(format($e$INSERT INTO ga_parts (name, part_code, base_unit, item_category_id) VALUES ('[GAB2M6]無保固', ga_next_part_code(%L), '個', %L)$e$, cat_w, cat_w));
  PERFORM pg_temp.chk('C2 品類要保固、品號沒填保固月數：新增被擋（WARRANTY_REQUIRED）', msg LIKE 'WARRANTY_REQUIRED:%', msg);
  p_w := pg_temp.mkpart('ZZZW', '[GAB2M6]有保固', NULL, NULL, 12);
  PERFORM pg_temp.chk('C3 填了保固月數就能新增', p_w IS NOT NULL, NULL);
  SELECT updated_at INTO v_upd FROM ga_parts WHERE id = p_w;
  r := ga_ws_update_part_guarded(p_w, jsonb_build_object('default_warranty_months', NULL), v_upd);
  PERFORM pg_temp.chk('C4 把保固月數清空：422 WARRANTY_REQUIRED', (r->>'status')::int = 422 AND r->>'code' = 'WARRANTY_REQUIRED', r::text);
  r := ga_ws_update_part_guarded(p_w, jsonb_build_object('default_warranty_months', 24, 'label_position_note', '機身背面'), v_upd);
  PERFORM pg_temp.chk('C5 改保固月數與貼標說明可以', (r->>'ok')::boolean AND (r->'data'->>'default_warranty_months')::int = 24, r::text);
  SELECT updated_at INTO v_upd FROM ga_parts WHERE id = p_w;
  r := ga_ws_update_part_guarded(p_w, jsonb_build_object('equipment_template_id', NULL), v_upd);
  PERFORM pg_temp.chk('C6 equipment_template_id 不能再改（400 不可修改的欄位）', (r->>'status')::int = 400 AND r->>'error' LIKE '不可修改的欄位%', r::text);
  r := ga_ws_update_part_guarded(p_w, jsonb_build_object('category_id', NULL), v_upd);
  PERFORM pg_temp.chk('C7 category_id（舊料件分類）不能再改', (r->>'status')::int = 400, r::text);
  p_w2 := pg_temp.mkpart('PAPR', '[GAB2M6]一般品號');
  PERFORM pg_temp.chk('C8 一般品類的品號不填保固月數照常新增', p_w2 IS NOT NULL, NULL);
  msg := pg_temp.err(format($e$UPDATE ga_parts SET is_active = false WHERE id = %L$e$, p_w));
  PERFORM pg_temp.chk('C9 其他欄位修改（停用）不受保固檢查影響', msg IS NULL, msg);

  -- ================================================================ D. 範本 RPC 已停用（117 回 410；M8（118）之後函式已刪除，兩種狀態都算通過）
  IF to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)') IS NULL THEN
    PERFORM pg_temp.chk('D1 ga_ws_save_template 已於 M8 刪除（函式不存在）', true, NULL);
  ELSE
    r := ga_ws_save_template('equipment', NULL, '{}'::jsonb, NULL, NULL, NULL);
    PERFORM pg_temp.chk('D1 ga_ws_save_template 回 410', (r->>'status')::int = 410 AND r->>'code' = 'TEMPLATE_RETIRED', r::text);
  END IF;
  IF to_regprocedure('public.ga_ws_delete_template(text,uuid,text)') IS NULL THEN
    PERFORM pg_temp.chk('D2 ga_ws_delete_template 已於 M8 刪除（函式不存在）', true, NULL);
  ELSE
    r := ga_ws_delete_template('equipment', gen_random_uuid(), '測試');
    PERFORM pg_temp.chk('D2 ga_ws_delete_template 回 410', (r->>'status')::int = 410, r::text);
  END IF;
  IF to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)') IS NULL THEN
    PERFORM pg_temp.chk('D3 ga_ws_template_label_note_set 已於 M8 刪除（函式不存在）', true, NULL);
  ELSE
    r := ga_ws_template_label_note_set(gen_random_uuid(), '測試', NULL);
    PERFORM pg_temp.chk('D3 ga_ws_template_label_note_set 回 410', (r->>'status')::int = 410, r::text);
  END IF;
  IF to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)') IS NULL THEN
    PERFORM pg_temp.chk('D4 ga_ws_link_equipment_to_template 已於 M8 刪除（函式不存在）', true, NULL);
  ELSE
    r := ga_ws_link_equipment_to_template(gen_random_uuid(), '[]'::jsonb, NULL);
    PERFORM pg_temp.chk('D4 ga_ws_link_equipment_to_template 回 410', (r->>'status')::int = 410, r::text);
  END IF;
  IF to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)') IS NULL THEN
    PERFORM pg_temp.chk('D5 ga_soft_delete_equipment_template 已於 M8 刪除（函式不存在）', true, NULL);
  ELSE
    r := ga_soft_delete_equipment_template(gen_random_uuid(), '測試');
    PERFORM pg_temp.chk('D5 ga_soft_delete_equipment_template 回 410', (r->>'status')::int = 410, r::text);
  END IF;

  RAISE EXCEPTION 'GAB2_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
END $$;
