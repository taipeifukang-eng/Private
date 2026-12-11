-- 驗證補丁 132（唯讀）：權限碼存在，且預設沒有任何角色持有。
SELECT p.code, p.description,
       (SELECT count(*) FROM public.role_permissions rp WHERE rp.permission_id = p.id AND rp.is_allowed) AS holder_roles
FROM public.permissions p WHERE p.code = 'monthly.status.init_all';
