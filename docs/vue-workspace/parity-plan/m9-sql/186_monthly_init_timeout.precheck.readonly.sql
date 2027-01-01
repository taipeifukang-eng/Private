-- 唯讀預檢（補丁 186）：兩列的 function_ok 都應為 true；current_config 是目前設定；role_config 是網站連線的預設時限。
SELECT f.name,
       to_regprocedure(f.name) IS NOT NULL AS function_ok,
       (SELECT array_to_string(proconfig, ' | ') FROM pg_proc WHERE oid = to_regprocedure(f.name)) AS current_config,
       (SELECT array_to_string(rolconfig, ' | ') FROM pg_roles WHERE rolname = 'authenticator') AS role_config
FROM (VALUES ('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz)'), ('public.workspace_roster_recompute_month_all(uuid,text,boolean)')) AS f(name);
