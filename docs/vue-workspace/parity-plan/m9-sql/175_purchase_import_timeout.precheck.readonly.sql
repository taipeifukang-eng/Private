-- 唯讀預檢（補丁 175）：函式存在；current_config 是目前設定（未套過為 null）；role_config 是網站連線的預設時限。
SELECT to_regprocedure('public.employee_purchase_replace_month(jsonb,jsonb)') IS NOT NULL AS function_ok,
       (SELECT array_to_string(proconfig, ' | ') FROM pg_proc WHERE oid = to_regprocedure('public.employee_purchase_replace_month(jsonb,jsonb)')) AS current_config,
       (SELECT array_to_string(rolconfig, ' | ') FROM pg_roles WHERE rolname = 'authenticator') AS role_config;
