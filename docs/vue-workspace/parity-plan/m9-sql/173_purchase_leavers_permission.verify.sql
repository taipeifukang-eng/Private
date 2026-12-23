-- 驗證補丁 173（唯讀）：權限碼存在且啟用；剛套用時 holder_roles 應為 0。
SELECT p.code, p.module, p.feature, p.action, p.is_active,
       (SELECT count(*) FROM public.role_permissions rp WHERE rp.permission_id = p.id AND rp.is_allowed) AS holder_roles
FROM public.permissions p WHERE p.code = 'employee_purchase.leavers';
