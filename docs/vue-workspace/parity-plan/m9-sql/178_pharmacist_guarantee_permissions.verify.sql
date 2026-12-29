-- 驗證補丁 178（唯讀）：四個權限碼存在、啟用。正式區套用後 holder_roles 應全部為 0（持有者由使用者在權限勾選頁指派）；DEV 有測試角色，各為 1。
SELECT p.code, p.module, p.feature, p.action, p.is_active,
       (SELECT count(*) FROM public.role_permissions rp WHERE rp.permission_id = p.id AND rp.is_allowed) AS holder_roles
FROM public.permissions p WHERE p.code IN ('pharmacist.guarantee.view', 'pharmacist.guarantee.edit', 'pharmacist.guarantee.confirm', 'pharmacist.guarantee.admin') ORDER BY p.code;
