-- 正式區 99~106 套用前唯讀核對（只有 SELECT）。2026-12-05 在正式區執行：全部 ok 為 true（10 個被替換函式皆為原版 md5）。
WITH fn(label, sig, expect) AS (VALUES
 ('100 ga_po_make_equipment', 'public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)', '882da03d24ab79fcfd3fe274c9c45656'),
 ('104 ga_ws_transfer_create(舊簽章)', 'public.ga_ws_transfer_create(text,uuid,uuid,text,text)', 'c0895e163e52bf74f326f4b9d13efa1b'),
 ('104 ga_ws_transfer_confirm_handover', 'public.ga_ws_transfer_confirm_handover(uuid,text,jsonb)', '1a77fd84c4c9d42514ac182aba3d15ee'),
 ('104 ga_ws_transfer_confirm_receive', 'public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)', 'c9b96e563e92dce1ca2364382228cfec'),
 ('104 ga_ws_correct_asset_store', 'public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)', '9f7d5794969be325f878d2c99c8cb844'),
 ('104 ga_ws_asset_move_preview', 'public.ga_ws_asset_move_preview(text,uuid)', '3777875f5686fba3ed4a6bec5188f5ba'),
 ('104 ga_ws_scrap_candidates', 'public.ga_ws_scrap_candidates(text,uuid,integer)', '8d02a7c92e7e8a9400d748258228f7fb'),
 ('104 ga_ws_scrap_save', 'public.ga_ws_scrap_save(uuid,jsonb,timestamp with time zone)', '2fb777307134514ab5d61642b31a6185'),
 ('104 ga_ws_scrap_action', 'public.ga_ws_scrap_action(uuid,text,timestamp with time zone,text,jsonb)', '566a78ce52f5462381cdbf629932b4d8'),
 ('104 ga_ws_transfer_cancel', 'public.ga_ws_transfer_cancel(uuid,text)', 'ef5a8cbad15e6437d06654ba6818d572')
)
SELECT 'md5' AS kind, label AS item,
  CASE WHEN to_regprocedure(sig) IS NULL THEN 'MISSING' ELSE (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure(sig)) END AS actual,
  expect,
  (to_regprocedure(sig) IS NOT NULL AND (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure(sig)) = expect) AS ok
FROM fn
UNION ALL
SELECT 'table', t, CASE WHEN to_regclass('public.'||t) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regclass('public.'||t) IS NOT NULL
FROM unnest(ARRAY['organization_units','organization_memberships','store_employees','store_managers','stores','profiles','ga_inventory_locations','ga_inventory_balances','ga_inventory_transactions','ga_asset_transfers','ga_asset_events','ga_equipment_scrap_orders','ga_purchase_order_items','ga_parts','ga_part_categories','ga_equipment','ga_equipment_categories','ga_workflow_settings','permissions','role_permissions','roles','user_roles']) t
UNION ALL
SELECT 'func', s, CASE WHEN to_regprocedure(s) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regprocedure(s) IS NOT NULL
FROM unnest(ARRAY['public.ga_wf_num(text,numeric)','public.ga_ws_actor_name(uuid)','public.ga_validate_equipment()','public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)','public.has_permission(uuid,character varying)','public.ga_inv_map_error(text,text)','public.ga_post_inventory_transaction(text,uuid,uuid,numeric,text,text,text,text,uuid,text,timestamptz,jsonb)','public.ga_scrap_event(uuid,text,text,text,uuid,text,jsonb)','public.ga_scrap_equipment_problem(uuid,uuid)','public.ga_ws_lock_asset(text,uuid)','public.ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)','public.ga_next_equipment_asset_code(uuid,date)']) s
UNION ALL
SELECT 'regproc', 'current_user_has_permission', CASE WHEN to_regproc('public.current_user_has_permission') IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regproc('public.current_user_has_permission') IS NOT NULL
UNION ALL
SELECT 'strguard', '99 ga_validate_equipment 預期字串', CASE WHEN position('IF NOT ga_is_store_active(NEW.store_id) THEN' IN pg_get_functiondef('public.ga_validate_equipment()'::regprocedure))>0 THEN 'found' ELSE 'NOT FOUND' END, 'found',
  position('IF NOT ga_is_store_active(NEW.store_id) THEN' IN pg_get_functiondef('public.ga_validate_equipment()'::regprocedure))>0
UNION ALL
SELECT 'strguard', '99 ga_ws_update_part_guarded 白名單字串', CASE WHEN position('''image_path'',''equipment_template_id'']' IN pg_get_functiondef('public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)'::regprocedure))>0 THEN 'found' ELSE 'NOT FOUND' END, 'found',
  position('''image_path'',''equipment_template_id'']' IN pg_get_functiondef('public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)'::regprocedure))>0
UNION ALL
SELECT 'notyet', '新表 '||t||' 尚未存在', CASE WHEN to_regclass('public.'||t) IS NULL THEN 'absent' ELSE 'EXISTS' END, 'absent', to_regclass('public.'||t) IS NULL
FROM unnest(ARRAY['ga_item_mgmt_categories','ga_item_categories','ga_asset_classes','ga_property_batches','ga_property_events','ga_stocktake_plans','ga_stocktake_card_todos','ga_property_import_batches']) t
UNION ALL
SELECT 'notyet', 'ga_equipment 新欄位尚未存在', (SELECT string_agg(column_name, ',') FROM information_schema.columns WHERE table_schema='public' AND table_name='ga_equipment' AND column_name IN ('property_no','property_type','custodian_employee_id','registration_status')), 'null',
  NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='ga_equipment' AND column_name IN ('property_no','property_type','custodian_employee_id','registration_status'))
UNION ALL
SELECT 'collision', '新權限碼已存在的', (SELECT coalesce(string_agg(code::text, ','), '') FROM permissions WHERE code::text LIKE 'general_affairs.item_master.%' OR code::text LIKE 'general_affairs.property.%' OR code::text LIKE 'general_affairs.stocktake.%' OR code::text LIKE 'general_affairs.handover.%' OR code::text LIKE 'general_affairs.custody.%'), '', NOT EXISTS (SELECT 1 FROM permissions WHERE code::text LIKE 'general_affairs.item_master.%' OR code::text LIKE 'general_affairs.property.%' OR code::text LIKE 'general_affairs.stocktake.%' OR code::text LIKE 'general_affairs.handover.%' OR code::text LIKE 'general_affairs.custody.%')
UNION ALL
SELECT 'collision', 'ga_workflow_settings 門檻 key 已存在的', (SELECT coalesce(string_agg(key::text, ','), '') FROM ga_workflow_settings WHERE key::text LIKE 'property_%'), '', NOT EXISTS (SELECT 1 FROM ga_workflow_settings WHERE key::text LIKE 'property_%')
UNION ALL
SELECT 'collision', 'admin 角色存在', (SELECT count(*)::text FROM roles WHERE code = 'admin'), '1', (SELECT count(*) FROM roles WHERE code = 'admin') = 1
UNION ALL
SELECT 'count', '設備總筆數（含軟刪）', (SELECT count(*)::text FROM ga_equipment), '-', true
UNION ALL
SELECT 'count', '設備未刪除筆數', (SELECT count(*)::text FROM ga_equipment WHERE deleted_at IS NULL), '-', true
UNION ALL
SELECT 'count', '料件總數 / 未刪除', (SELECT count(*)::text || ' / ' || count(*) FILTER (WHERE deleted_at IS NULL)::text FROM ga_parts), '-', true
UNION ALL
SELECT 'count', '料件代碼已符合新品號格式的', (SELECT count(*)::text FROM ga_parts WHERE part_code ~ '^[0-9]{2}[A-Z]{4}[0-9]{3}$'), '-', true
UNION ALL
SELECT 'count', '轉移單 / 報廢單 筆數', (SELECT count(*)::text FROM ga_asset_transfers) || ' / ' || (SELECT count(*)::text FROM ga_equipment_scrap_orders), '-', true
UNION ALL
SELECT 'count', '採購品項 DIRECT_ASSET 筆數', (SELECT count(*)::text FROM ga_purchase_order_items WHERE fulfil_mode = 'DIRECT_ASSET'), '-', true
UNION ALL
SELECT 'count', '總部組織單位 FK-HQ', (SELECT count(*)::text FROM organization_units WHERE code = 'FK-HQ'), '1', true;
