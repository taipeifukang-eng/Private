-- 驗證補丁 163（唯讀）：函式存在、SECURITY DEFINER、search_path 固定、只有 service_role 能執行。
SELECT p.prosecdef AS security_definer, p.proconfig AS config, pg_get_function_result(p.oid) AS result_type,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_ok,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_ok,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_ok,
       md5(replace(p.prosrc, chr(13), '')) AS fn_md5
FROM pg_proc p WHERE p.oid = to_regprocedure('public.workspace_roster_preview_month(uuid,text,uuid,boolean)');
