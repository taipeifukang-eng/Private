-- 驗證補丁 175（唯讀）：每欄都應為 true。
SELECT 'statement_timeout=60s' = ANY (proconfig) AS timeout_ok,
       EXISTS (SELECT 1 FROM unnest(proconfig) c WHERE c LIKE 'search_path=%') AS search_path_kept,
       has_function_privilege('service_role', oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', oid, 'EXECUTE') AND NOT has_function_privilege('anon', oid, 'EXECUTE') AS privileges_ok
FROM pg_proc WHERE oid = to_regprocedure('public.employee_purchase_replace_month(jsonb,jsonb)');
