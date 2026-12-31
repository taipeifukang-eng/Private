-- 驗證補丁 176（唯讀）：三個權限碼存在、啟用；正式區套用後預設沒有任何角色持有（holder_roles 應為 0；DEV 有測試角色所以大於 0）。
SELECT p.code, p.module, p.feature, p.action, p.is_active,
       (SELECT count(*) FROM public.role_permissions rp WHERE rp.permission_id = p.id AND rp.is_allowed) AS holder_roles
FROM public.permissions p WHERE p.code IN ('inventory.rotation.plan', 'inventory.rotation.kpi_own', 'inventory.rotation.kpi_manage') ORDER BY p.code;
