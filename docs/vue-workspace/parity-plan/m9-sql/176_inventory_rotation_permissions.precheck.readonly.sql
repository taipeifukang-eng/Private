-- 唯讀預檢（補丁 176，只有 SELECT）：permissions／role_permissions／roles 都在；三個權限碼尚未存在（already_applied 應為 0）。
SELECT to_regclass('public.permissions') IS NOT NULL AS has_permissions, to_regclass('public.role_permissions') IS NOT NULL AS has_role_permissions, to_regclass('public.roles') IS NOT NULL AS has_roles,
       (SELECT count(*) FROM public.permissions WHERE code IN ('inventory.rotation.plan', 'inventory.rotation.kpi_own', 'inventory.rotation.kpi_manage')) AS already_applied;
