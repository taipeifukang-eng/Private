-- 唯讀預檢（補丁 174）：前置表都在；兩支函式尚未存在（已存在代表套過）。
SELECT to_regclass('public.employee_purchase_sales') IS NOT NULL AND to_regclass('public.employee_purchase_import_batches') IS NOT NULL
         AND to_regclass('public.store_employees') IS NOT NULL AND to_regclass('public.monthly_staff_status') IS NOT NULL
         AND to_regclass('public.employee_movement_history') IS NOT NULL AS tables_ok,
       to_regprocedure('public.employee_purchase_month_groups(text)') IS NOT NULL AS groups_exists,
       to_regprocedure('public.employee_purchase_replace_month(jsonb,jsonb)') IS NOT NULL AS replace_exists;
