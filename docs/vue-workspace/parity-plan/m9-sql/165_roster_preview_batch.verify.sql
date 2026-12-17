-- 驗證補丁 165（唯讀）：函式存在、SECURITY DEFINER、search_path 固定、只有 service_role 能執行；163 的函式沒被動到；初始化函式仍是補丁 144 版。
SELECT p.prosecdef AS security_definer, p.proconfig AS config, pg_get_function_result(p.oid) AS result_type,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_ok,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_ok,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_ok,
       md5(replace(p.prosrc, chr(13), '')) AS fn_md5,
       (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)')) = '24696fce644e3fac6b30f421343aab78' AS init_fn_still_144,
       to_regprocedure('public.workspace_roster_preview_month(uuid,text,uuid,boolean)') IS NOT NULL AS preview_month_fn_still_there
FROM pg_proc p WHERE p.oid = to_regprocedure('public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean)');
