-- 第一期 B 組（補丁 120）DPOS 貨號的 DEV 整合驗證：期初建檔匯入 dpos_code（新品號寫入、補空不覆蓋、不同值警告）、重複提示函式、品號白名單。
-- 全程在同一個交易內，最後用例外整筆回滾，不留任何資料。執行：node scripts/check-ga-p1b-dpos-import-dev.cjs（有環境守衛，只連 DEV）。
-- 以「使用者身分」呼叫：SET LOCAL ROLE authenticated，並用 request.jwt.claims 模擬登入；權限用交易內臨時角色授予。
CREATE TEMP TABLE t_res (n serial, item text, ok boolean, detail text) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION pg_temp.chk(p_item text, p_ok boolean, p_detail text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_res (item, ok, detail) VALUES (p_item, COALESCE(p_ok, false), p_detail)
$$;
CREATE OR REPLACE FUNCTION pg_temp.imp(p_uid uuid, p_rows jsonb, p_key text, p_dry boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE j jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN '' ELSE jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
  SET LOCAL ROLE authenticated;
  j := public.ga_ws_property_opening_import(p_rows, 'gap1b.xlsx', p_key, p_dry);
  RESET ROLE;
  RETURN j;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.as_user(p_uid uuid, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE j jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN '' ELSE jsonb_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO j;
  RESET ROLE;
  RETURN j;
END $$;

DO $$
DECLARE
  u_prop uuid; u_none uuid; role_prop uuid;
  v_store text; v_cat text; v_cat_id uuid;
  base jsonb; r jsonb; v_p_empty uuid; v_p_old uuid; v_code_empty text; v_code_old text; v_dpos text; v_new_code text;
  v_p_a uuid; v_p_b uuid; v_p_del uuid; v_src text;
BEGIN
  SELECT id INTO u_prop FROM profiles ORDER BY id LIMIT 1;
  SELECT id INTO u_none FROM profiles ORDER BY id OFFSET 1 LIMIT 1;
  SELECT store_code INTO v_store FROM stores WHERE is_active AND store_code IS NOT NULL ORDER BY store_code LIMIT 1;
  SELECT code, id INTO v_cat, v_cat_id FROM ga_item_categories WHERE is_active AND mgmt_code IN ('01', '02', '06') ORDER BY code LIMIT 1;
  UPDATE ga_item_categories SET requires_brand = false, requires_model = false, requires_serial_number = false, requires_warranty = false WHERE code = v_cat;
  IF u_prop IS NULL OR u_none IS NULL OR v_store IS NULL OR v_cat IS NULL THEN
    PERFORM pg_temp.chk('準備：DEV 有足夠的帳號、門市、品類', false, format('prop=%s none=%s store=%s cat=%s', u_prop, u_none, v_store, v_cat));
    RAISE EXCEPTION 'GAP1B_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 300) END) ORDER BY n) FROM t_res);
  END IF;
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('gap1b_prop', '[GAP1B]財產與料件管理', 'tmp', true, false) RETURNING id INTO role_prop;
  INSERT INTO role_permissions (role_id, permission_id, is_allowed)
    SELECT role_prop, id, true FROM permissions WHERE code IN ('general_affairs.property.manage', 'general_affairs.part.manage', 'general_affairs.part.view');
  DELETE FROM user_roles WHERE user_id IN (u_prop, u_none);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (u_prop, role_prop, true);
  PERFORM pg_temp.chk('準備：測試帳號與臨時角色已建立（交易內，回滾）', true, NULL);

  -- 靜態檢查：函式本文每個 UPDATE／DELETE 都要有 WHERE（模擬 safeupdate）
  SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_src FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)');
  PERFORM pg_temp.chk('匯入函式本文沒有缺 WHERE 的 UPDATE／DELETE（safeupdate）',
    (SELECT count(*) FROM unnest(string_to_array(v_src, ';')) s WHERE s ~* '^\s*(UPDATE|DELETE\s+FROM)\s' AND s !~* '\mWHERE\M') = 0, NULL);

  -- 既有品號：一個沒有 DPOS、一個已有 DPOS
  v_code_empty := ga_next_part_code(v_cat_id);
  INSERT INTO ga_parts (name, base_unit, item_category_id, part_code, part_code_assigned_at) VALUES ('[GAP1B]舊品號無貨號', '台', v_cat_id, v_code_empty, now()) RETURNING id INTO v_p_empty;
  v_code_old := ga_next_part_code(v_cat_id);
  INSERT INTO ga_parts (name, base_unit, item_category_id, part_code, part_code_assigned_at, dpos_code) VALUES ('[GAP1B]舊品號有貨號', '台', v_cat_id, v_code_old, now(), 'DP-OLD') RETURNING id INTO v_p_old;

  base := jsonb_build_object('asset_class_code', '71', 'acquired_at', '2025-03-04', 'amount_gross', 90000, 'amount_net', 80000, 'useful_life_years', 5, 'store_code', v_store, 'brand', 'GAP1B', 'model', 'G1');

  -- ---------------------------------------------------------------- 資料庫約束
  BEGIN
    UPDATE ga_parts SET dpos_code = ' DP-X' WHERE id = v_p_empty;
    PERFORM pg_temp.chk('資料庫擋掉前後有空白的 DPOS 貨號', false, '沒有被擋');
  EXCEPTION WHEN check_violation THEN PERFORM pg_temp.chk('資料庫擋掉前後有空白的 DPOS 貨號', true, NULL);
  END;
  BEGIN
    UPDATE ga_parts SET dpos_code = '' WHERE id = v_p_empty;
    PERFORM pg_temp.chk('資料庫擋掉空字串的 DPOS 貨號（空白要存 NULL）', false, '沒有被擋');
  EXCEPTION WHEN check_violation THEN PERFORM pg_temp.chk('資料庫擋掉空字串的 DPOS 貨號（空白要存 NULL）', true, NULL);
  END;
  BEGIN
    UPDATE ga_parts SET dpos_code = repeat('A', 61) WHERE id = v_p_empty;
    PERFORM pg_temp.chk('資料庫擋掉超過 60 字的 DPOS 貨號', false, '沒有被擋');
  EXCEPTION WHEN check_violation THEN PERFORM pg_temp.chk('資料庫擋掉超過 60 字的 DPOS 貨號', true, NULL);
  END;
  UPDATE ga_parts SET dpos_code = repeat('A', 60) WHERE id = v_p_empty;
  UPDATE ga_parts SET dpos_code = NULL WHERE id = v_p_empty;
  PERFORM pg_temp.chk('60 字與 NULL 可以存', (SELECT dpos_code IS NULL FROM ga_parts WHERE id = v_p_empty), NULL);

  -- ---------------------------------------------------------------- 匯入：欄位辨識與權限
  r := pg_temp.imp(u_none, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]無權限', 'part_code', v_code_empty, 'dpos_code', 'DP-1')), NULL, true);
  PERFORM pg_temp.chk('沒有財產管理權限仍回 403（不因新欄位改變）', (r->>'status') = '403', r::text);

  -- 舊範本：完全沒有 dpos_code 這個鍵，照常預檢通過、回傳有 warnings（空陣列）
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]舊範本', 'part_code', v_code_empty)), NULL, true);
  PERFORM pg_temp.chk('舊範本（沒有 dpos_code 欄）：預檢通過、warnings 是空陣列', jsonb_array_length(r#>'{data,errors}') = 0 AND jsonb_array_length(r#>'{data,warnings}') = 0, r::text);

  -- 預檢（dry run）不寫入：主檔 DPOS 還是空的
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]預檢補空', 'part_code', v_code_empty, 'dpos_code', 'DP-FILL')), NULL, true);
  PERFORM pg_temp.chk('預檢不寫入：主檔 DPOS 貨號仍是空的', (SELECT dpos_code IS NULL FROM ga_parts WHERE id = v_p_empty) AND jsonb_array_length(r#>'{data,errors}') = 0, r::text);

  -- 正式匯入：主檔是空的 → 補上；沒有警告
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]補空', 'part_code', v_code_empty, 'dpos_code', '  DP-FILL  ')), 'gap1b-fill-' || md5(random()::text), false);
  PERFORM pg_temp.chk('已有品號且主檔 DPOS 為空：補上本列貨號（去前後空白）、沒有警告',
    (r#>>'{data,committed}')::boolean AND (SELECT dpos_code = 'DP-FILL' FROM ga_parts WHERE id = v_p_empty) AND jsonb_array_length(r#>'{data,warnings}') = 0, r::text);

  -- 已有 DPOS 且不同：維持原值並警告（預檢與正式匯入都警告）
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 7, 'name', '[GAP1B]不同值', 'part_code', v_code_old, 'dpos_code', 'DP-NEW')), NULL, true);
  PERFORM pg_temp.chk('已有不同的 DPOS：預檢回警告（列號、原值、本列值、維持原值），該列仍通過',
    jsonb_array_length(r#>'{data,errors}') = 0 AND jsonb_array_length(r#>'{data,warnings}') = 1
    AND (r#>>'{data,warnings,0,row_no}') = '7' AND (r#>>'{data,warnings,0,message}') LIKE '%DP-OLD%' AND (r#>>'{data,warnings,0,message}') LIKE '%DP-NEW%' AND (r#>>'{data,warnings,0,message}') LIKE '%維持原值%'
    AND (r#>>'{data,rows,0,dpos_warning}') IS NOT NULL, r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]不同值正式', 'part_code', v_code_old, 'dpos_code', 'DP-NEW')), 'gap1b-diff-' || md5(random()::text), false);
  PERFORM pg_temp.chk('已有不同的 DPOS：正式匯入不覆蓋（仍是原值）、仍成功建卡、回警告',
    (r#>>'{data,committed}')::boolean AND (SELECT dpos_code = 'DP-OLD' FROM ga_parts WHERE id = v_p_old) AND jsonb_array_length(r#>'{data,warnings}') = 1, r::text);

  -- 同貨號只差大小寫：不算不同、不警告
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]大小寫', 'part_code', v_code_old, 'dpos_code', 'dp-old')), NULL, true);
  PERFORM pg_temp.chk('只差大小寫視為相同貨號：不警告', jsonb_array_length(r#>'{data,warnings}') = 0, r::text);
  -- 本列沒填貨號：不動主檔、不警告
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]沒填', 'part_code', v_code_old)), 'gap1b-none-' || md5(random()::text), false);
  PERFORM pg_temp.chk('本列沒填貨號：主檔原值不動、不警告', (r#>>'{data,committed}')::boolean AND (SELECT dpos_code = 'DP-OLD' FROM ga_parts WHERE id = v_p_old) AND jsonb_array_length(r#>'{data,warnings}') = 0, r::text);

  -- 新品號：同批一併寫入
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]全新品號', 'item_category_code', v_cat, 'dpos_code', 'DP-BRANDNEW')), 'gap1b-new-' || md5(random()::text), false);
  v_new_code := r#>>'{data,rows,0,part_code}';
  PERFORM pg_temp.chk('新品號：建立時一併寫入 DPOS 貨號', (r#>>'{data,committed}')::boolean AND (r#>>'{data,rows,0,part_created}')::boolean
    AND (SELECT dpos_code = 'DP-BRANDNEW' FROM ga_parts WHERE part_code = v_new_code), r::text);
  -- 兩列共用同一個新品號但貨號不同：第一個有填的貨號為準，第二列警告
  r := pg_temp.imp(u_prop, jsonb_build_array(
        base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]共用品號', 'item_category_code', v_cat, 'dpos_code', 'DP-SHARE-1'),
        base || jsonb_build_object('row_no', 3, 'name', '[GAP1B]共用品號', 'item_category_code', v_cat, 'dpos_code', 'DP-SHARE-2')), 'gap1b-share-' || md5(random()::text), false);
  PERFORM pg_temp.chk('同批共用新品號、貨號不同：以第一列為準，第二列警告',
    (r#>>'{data,committed}')::boolean AND jsonb_array_length(r#>'{data,warnings}') = 1 AND (r#>>'{data,warnings,0,row_no}') = '3'
    AND (SELECT count(*) = 1 FROM ga_parts WHERE name = '[GAP1B]共用品號' AND dpos_code = 'DP-SHARE-1'), r::text);

  -- 長度：60 字可以、61 字該列報錯
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]六十字', 'part_code', v_code_empty, 'dpos_code', repeat('Z', 60))), NULL, true);
  PERFORM pg_temp.chk('DPOS 貨號 60 字：通過', jsonb_array_length(r#>'{data,errors}') = 0, r::text);
  r := pg_temp.imp(u_prop, jsonb_build_array(base || jsonb_build_object('row_no', 2, 'name', '[GAP1B]六十一字', 'part_code', v_code_empty, 'dpos_code', repeat('Z', 61))), NULL, true);
  PERFORM pg_temp.chk('DPOS 貨號 61 字：該列報錯（白話）', (r#>>'{data,errors,0,error}') = 'DPOS 貨號最多 60 個字' AND (r#>>'{data,errors,0,row_no}') = '2', r::text);

  -- ---------------------------------------------------------------- 重複提示函式
  v_dpos := 'DP-DUP-' || substr(md5(random()::text), 1, 6);
  INSERT INTO ga_parts (name, base_unit, item_category_id, part_code, part_code_assigned_at, dpos_code) VALUES ('[GAP1B]重複A', '台', v_cat_id, ga_next_part_code(v_cat_id), now(), v_dpos) RETURNING id INTO v_p_a;
  INSERT INTO ga_parts (name, base_unit, item_category_id, part_code, part_code_assigned_at, dpos_code) VALUES ('[GAP1B]重複B', '台', v_cat_id, ga_next_part_code(v_cat_id), now(), upper(v_dpos)) RETURNING id INTO v_p_b;
  PERFORM pg_temp.chk('DPOS 不限制唯一：兩個品號可以用同一個貨號（大小寫不同也行）', true, NULL);
  INSERT INTO ga_parts (name, base_unit, item_category_id, part_code, part_code_assigned_at, dpos_code) VALUES ('[GAP1B]重複已刪', '台', v_cat_id, ga_next_part_code(v_cat_id), now(), v_dpos) RETURNING id INTO v_p_del;
  -- 軟刪除必須一起設 deleted_at、deleted_by、deletion_reason（新增時觸發器會清掉這三欄，且要先設 app.ga_soft_delete_part）
  PERFORM set_config('app.ga_soft_delete_part', 'true', true);
  UPDATE ga_parts SET deleted_at = now(), deleted_by = u_prop, deletion_reason = 'GAP1B 測試' WHERE id = v_p_del;
  PERFORM set_config('app.ga_soft_delete_part', '', true);
  r := pg_temp.as_user(u_prop, format($q$SELECT public.ga_ws_part_dpos_dup(%L, NULL)$q$, lower(v_dpos)));
  PERFORM pg_temp.chk('重複提示：不分大小寫找到兩個品號、不含已刪除者', (r->>'ok')::boolean AND jsonb_array_length(r->'data') = 2 AND NOT (r->'data') @> jsonb_build_array(jsonb_build_object('id', v_p_del)), r::text);
  r := pg_temp.as_user(u_prop, format($q$SELECT public.ga_ws_part_dpos_dup(%L, %L::uuid)$q$, v_dpos, v_p_a));
  PERFORM pg_temp.chk('重複提示：排除自己後只剩另一個', jsonb_array_length(r->'data') = 1 AND (r#>>'{data,0,id}') = v_p_b::text AND (r#>>'{data,0,name}') = '[GAP1B]重複B', r::text);
  r := pg_temp.as_user(u_prop, $q$SELECT public.ga_ws_part_dpos_dup('   ', NULL)$q$);
  PERFORM pg_temp.chk('重複提示：空白貨號回空清單', (r->>'ok')::boolean AND jsonb_array_length(r->'data') = 0, r::text);
  r := pg_temp.as_user(u_none, format($q$SELECT public.ga_ws_part_dpos_dup(%L, NULL)$q$, v_dpos));
  PERFORM pg_temp.chk('重複提示：沒有料件查看權限回 403', (r->>'status') = '403', r::text);
  r := pg_temp.as_user(NULL, format($q$SELECT public.ga_ws_part_dpos_dup(%L, NULL)$q$, v_dpos));
  PERFORM pg_temp.chk('重複提示：未登入回 401', (r->>'status') = '401', r::text);

  -- ---------------------------------------------------------------- 品號白名單（與單位欄位同時修改）
  r := pg_temp.as_user(u_prop, format($q$SELECT public.ga_ws_update_part_guarded(%L::uuid, %L::jsonb, NULL)$q$, v_p_a, '{"dpos_code":"DP-GUARD","specification":"規格甲"}'));
  PERFORM pg_temp.chk('ga_ws_update_part_guarded 接受 dpos_code', (r->>'ok')::boolean AND (SELECT dpos_code = 'DP-GUARD' FROM ga_parts WHERE id = v_p_a), r::text);
  r := pg_temp.as_user(u_prop, format($q$SELECT public.ga_ws_update_part_guarded(%L::uuid, %L::jsonb, NULL)$q$, v_p_a, '{"dpos_code":"  "}'));
  PERFORM pg_temp.chk('ga_ws_update_part_guarded 收到空白貨號被資料庫檢查條件擋下（API 先把空白轉 NULL）', NOT (r->>'ok')::boolean AND (r->>'status') = '422', r::text);

  RAISE EXCEPTION 'GAP1B_RESULT:%', (SELECT jsonb_agg(jsonb_build_object('item', item, 'ok', ok, 'detail', CASE WHEN ok THEN NULL ELSE left(detail, 400) END) ORDER BY n) FROM t_res);
END $$;
