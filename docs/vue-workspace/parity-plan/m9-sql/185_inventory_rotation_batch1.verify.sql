-- 驗證補丁 185（唯讀，單一查詢）：每一列 ok 都應為 true。detail 只供人工核對
-- （正式區套用後 holder_roles 應為 0，DEV 有測試角色所以大於 0；列入／不列入門市數正式區應為 46／3）。
WITH t(name) AS (VALUES ('inventory_rotation_store_settings'), ('inventory_rotation_stock'), ('inventory_rotation_stock_syncs'), ('inventory_rotation_cycles'), ('inventory_rotation_imports'), ('inventory_rotation_import_items'), ('inventory_rotation_session_slots'), ('inventory_rotation_maps'), ('inventory_rotation_location_links'), ('inventory_rotation_milestones')),
f(sig) AS (VALUES ('workspace_inv_rotation_stock_ingest(uuid,text,jsonb,boolean)'), ('workspace_inv_rotation_progress_summary()'), ('workspace_inv_rotation_store_progress(uuid)'), ('workspace_inv_rotation_location_items(uuid,text)'), ('workspace_inv_rotation_scope_save(uuid,uuid,boolean,text,integer)'), ('workspace_inv_rotation_restart_cycle(uuid,uuid,uuid,text)'), ('workspace_inv_rotation_slots_save(uuid,uuid,text[],integer)'), ('workspace_inv_rotation_import_save(uuid,uuid,integer,jsonb,jsonb)'), ('workspace_inv_rotation_milestone_save(uuid,date,numeric,numeric,integer)'), ('workspace_inv_rotation_import_void(uuid,uuid,integer,text)'), ('workspace_inv_rotation_map_import(text,jsonb,jsonb)'), ('workspace_inv_rotation_items(uuid,uuid)'), ('workspace_inv_rotation_recount(uuid)'), ('workspace_inv_rotation_key_ok(text)'), ('workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer,integer)'), ('workspace_inv_rotation_can(uuid,text)'), ('workspace_inv_rotation_session_change(uuid,uuid,text,integer,jsonb)'))
SELECT 'table ' || t.name AS item,
       COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.' || t.name)), false)
       AND (SELECT count(*) = 0 FROM pg_policy WHERE polrelid = to_regclass('public.' || t.name))
       AND NOT has_table_privilege('authenticated', to_regclass('public.' || t.name), 'SELECT,INSERT,UPDATE,DELETE')
       AND NOT has_table_privilege('anon', to_regclass('public.' || t.name), 'SELECT,INSERT,UPDATE,DELETE')
       AND has_table_privilege('service_role', to_regclass('public.' || t.name), 'SELECT,INSERT,UPDATE,DELETE') AS ok,
       NULL::text AS detail
  FROM t
UNION ALL
SELECT 'function ' || f.sig,
       COALESCE(has_function_privilege('service_role', to_regprocedure('public.' || f.sig), 'EXECUTE')
       AND NOT has_function_privilege('authenticated', to_regprocedure('public.' || f.sig), 'EXECUTE')
       AND NOT has_function_privilege('anon', to_regprocedure('public.' || f.sig), 'EXECUTE'), false), NULL
  FROM f
UNION ALL SELECT '舊的 target_save 已移除', to_regprocedure('public.workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer)') IS NULL, NULL
UNION ALL SELECT '人工登錄限主管', position('只有主管可以人工登錄' IN pg_get_functiondef('public.workspace_inv_rotation_session_change(uuid,uuid,text,integer,jsonb)'::regprocedure)) > 0, NULL
UNION ALL SELECT '目標欄位已換', (SELECT count(*) FILTER (WHERE column_name IN ('outing_days_per_week', 'daily_min_items', 'daily_goal_items')) = 3 AND count(*) FILTER (WHERE column_name IN ('outing_days', 'avg_items')) = 0
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inventory_rotation_targets'), NULL
UNION ALL SELECT '場次有 cycle_id', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inventory_rotation_sessions' AND column_name = 'cycle_id'), NULL
UNION ALL SELECT '匯入權限碼', EXISTS (SELECT 1 FROM public.permissions WHERE code = 'inventory.rotation.import' AND is_active),
  'holder_roles=' || (SELECT count(*) FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE p.code = 'inventory.rotation.import' AND rp.is_allowed)
UNION ALL SELECT '里程碑 2027-01～06', (SELECT count(*) = 6 FROM public.inventory_rotation_milestones WHERE month BETWEEN DATE '2027-01-01' AND DATE '2027-06-01'), NULL
UNION ALL SELECT '列入輪盤設定', EXISTS (SELECT 1 FROM public.inventory_rotation_store_settings WHERE in_scope),
  '列入=' || (SELECT count(*) FROM public.inventory_rotation_store_settings WHERE in_scope) || '，不列入=' || (SELECT count(*) FROM public.inventory_rotation_store_settings WHERE NOT in_scope);
