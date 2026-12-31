-- 驗證補丁 177（唯讀）：7 張表都在且 RLS 開、無 policy、一般角色無權限、service_role 可讀寫；15 支函式只授權 service_role；2027-01 目標已建。
-- 所有布林欄位應為 true。
SELECT t.name AS table_name,
       to_regclass('public.' || t.name) IS NOT NULL AS table_ok,
       (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t.name)) AS rls_on,
       (SELECT count(*) = 0 FROM pg_policy WHERE polrelid = to_regclass('public.' || t.name)) AS no_policy,
       NOT has_table_privilege('authenticated', 'public.' || t.name, 'SELECT,INSERT,UPDATE,DELETE') AS authenticated_no_access,
       NOT has_table_privilege('anon', 'public.' || t.name, 'SELECT,INSERT,UPDATE,DELETE') AS anon_no_access,
       has_table_privilege('service_role', 'public.' || t.name, 'SELECT,INSERT,UPDATE,DELETE') AS service_role_ok
FROM (VALUES ('inventory_rotation_members'), ('inventory_rotation_store_assignments'), ('inventory_rotation_targets'), ('inventory_rotation_support_days'), ('inventory_rotation_sessions'), ('inventory_rotation_day_notes'), ('inventory_rotation_events')) AS t(name);
SELECT f.sig AS function_sig,
       to_regprocedure('public.' || f.sig) IS NOT NULL AS fn_exists,
       has_function_privilege('service_role', to_regprocedure('public.' || f.sig), 'EXECUTE') AS service_role_ok,
       NOT has_function_privilege('authenticated', to_regprocedure('public.' || f.sig), 'EXECUTE') AS authenticated_no_exec,
       NOT has_function_privilege('anon', to_regprocedure('public.' || f.sig), 'EXECUTE') AS anon_no_exec
FROM (VALUES ('workspace_inv_rotation_day_note_save(uuid,uuid,date,text,integer)'), ('workspace_inv_rotation_session_change(uuid,uuid,text,integer,jsonb)'), ('workspace_inv_rotation_session_create(uuid,uuid,uuid,date,text)'), ('workspace_inv_rotation_support_decide(uuid,uuid,text,text,integer)'), ('workspace_inv_rotation_support_save(uuid,uuid,date,numeric,text,text)'), ('workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer)'), ('workspace_inv_rotation_assign_stores(uuid,uuid,uuid[],date,boolean)'), ('workspace_inv_rotation_member_save(uuid,uuid,boolean,date,date,integer)'), ('workspace_inv_rotation_need_self(uuid,uuid,text)'), ('workspace_inv_rotation_event(uuid,text,text,text,jsonb)'), ('workspace_inv_rotation_today()'), ('workspace_inv_rotation_can(uuid,text)'), ('workspace_inv_rotation_has(uuid,text)'), ('workspace_inv_rotation_check_support()'), ('workspace_inv_rotation_check_assignment()')) AS f(sig);
SELECT EXISTS (SELECT 1 FROM public.inventory_rotation_targets WHERE effective_month = DATE '2027-01-01') AS target_2027_01_ok;
