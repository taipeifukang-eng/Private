-- 驗證補丁 174（唯讀，只看函式與執行權限，不讀購買資料）：每欄都應為 true。
SELECT has_function_privilege('authenticated', 'public.employee_purchase_month_groups(text)', 'EXECUTE') AS groups_login_ok,
       NOT has_function_privilege('anon', 'public.employee_purchase_month_groups(text)', 'EXECUTE') AS groups_anon_blocked,
       has_function_privilege('service_role', 'public.employee_purchase_replace_month(jsonb,jsonb)', 'EXECUTE') AS replace_server_ok,
       NOT has_function_privilege('authenticated', 'public.employee_purchase_replace_month(jsonb,jsonb)', 'EXECUTE')
         AND NOT has_function_privilege('anon', 'public.employee_purchase_replace_month(jsonb,jsonb)', 'EXECUTE') AS replace_users_blocked;
