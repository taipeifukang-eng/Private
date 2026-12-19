-- 驗證補丁 170（唯讀）：6 張表都在且 RLS 開、無 policy、一般角色無權限、service_role 可讀寫；9 支函式（含內部輔助 open_year、sig）只授權 service_role。全部應為 true。
SELECT t.name AS table_name,
       to_regclass('public.' || t.name) IS NOT NULL AS table_ok,
       (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t.name)) AS rls_on,
       (SELECT count(*) = 0 FROM pg_policy WHERE polrelid = to_regclass('public.' || t.name)) AS no_policy,
       NOT has_table_privilege('authenticated', 'public.' || t.name, 'SELECT') AS authenticated_no_select,
       NOT has_table_privilege('anon', 'public.' || t.name, 'SELECT') AS anon_no_select,
       has_table_privilege('service_role', 'public.' || t.name, 'SELECT,INSERT,UPDATE,DELETE') AS service_role_ok
FROM (VALUES ('supervisor_pnl_years'), ('supervisor_pnl_template'), ('supervisor_pnl_store_months'), ('supervisor_pnl_uploads'), ('supervisor_pnl_locks'), ('supervisor_pnl_store_aliases')) AS t(name);
SELECT f.sig AS function_sig,
       to_regprocedure('public.' || f.sig) IS NOT NULL AS fn_exists,
       COALESCE((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.' || f.sig)), false) AS security_definer,
       has_function_privilege('service_role', to_regprocedure('public.' || f.sig), 'EXECUTE') AS service_role_ok,
       NOT has_function_privilege('authenticated', to_regprocedure('public.' || f.sig), 'EXECUTE') AS authenticated_no_exec,
       NOT has_function_privilege('anon', to_regprocedure('public.' || f.sig), 'EXECUTE') AS anon_no_exec
FROM (VALUES ('workspace_supervisor_pnl_open_year(integer,integer)'), ('workspace_supervisor_pnl_sig(jsonb,jsonb,text)'),
             ('workspace_supervisor_pnl_import_hq(uuid,integer,jsonb,jsonb)'), ('workspace_supervisor_pnl_import_sup(uuid,integer,text,jsonb,jsonb)'),
             ('workspace_supervisor_pnl_save(uuid,integer,integer,jsonb)'), ('workspace_supervisor_pnl_template(uuid,integer,integer,jsonb)'),
             ('workspace_supervisor_pnl_lock(uuid,integer,integer,jsonb)'), ('workspace_supervisor_pnl_unlock(uuid,integer,text)'),
             ('workspace_supervisor_pnl_alias(uuid,text,uuid)')) AS f(sig);
SELECT a.alias, a.store_id, s.short_name FROM public.supervisor_pnl_store_aliases a LEFT JOIN public.stores s ON s.id = a.store_id WHERE a.alias = '千鎂';
