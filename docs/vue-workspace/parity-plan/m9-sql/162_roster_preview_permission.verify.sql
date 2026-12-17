-- 驗證補丁 162（唯讀）：權限碼存在、啟用，且預設沒有任何角色持有（持有者由使用者在權限勾選頁指派；管理員由程式判斷自動可看）。
SELECT p.code, p.module, p.feature, p.action, p.is_active,
       (SELECT count(*) FROM public.role_permissions rp WHERE rp.permission_id = p.id AND rp.is_allowed) AS holder_roles
FROM public.permissions p WHERE p.code = 'employees.roster_preview';
