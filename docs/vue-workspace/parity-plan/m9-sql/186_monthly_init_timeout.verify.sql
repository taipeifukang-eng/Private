-- 驗證補丁 186（唯讀）：應有兩列，每個 _ok 欄都是 true。
SELECT f.name,
       COALESCE('statement_timeout=110s' = ANY (p.proconfig), false) AS timeout_ok,
       EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS search_path_kept,
       COALESCE(has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'), false) AS privileges_ok
FROM (VALUES ('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz)'), ('public.workspace_roster_recompute_month_all(uuid,text,boolean)')) AS f(name)
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.name);
