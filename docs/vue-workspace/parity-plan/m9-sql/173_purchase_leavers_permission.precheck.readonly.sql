-- 唯讀預檢（補丁 173）：前置表都在；權限碼尚未存在（已存在代表套過）。
SELECT to_regclass('public.permissions') IS NOT NULL AS has_permissions, to_regclass('public.role_permissions') IS NOT NULL AS has_role_permissions,
       EXISTS(SELECT 1 FROM public.permissions WHERE code = 'employee_purchase.leavers') AS already_applied;
