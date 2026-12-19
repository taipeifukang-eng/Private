-- 驗證補丁 169（唯讀）：兩個權限碼存在、啟用，且預設沒有任何角色持有（持有者由使用者在權限勾選頁指派；管理員不自動通過）。
SELECT p.code, p.module, p.feature, p.action, p.is_active,
       (SELECT count(*) FROM public.role_permissions rp WHERE rp.permission_id = p.id AND rp.is_allowed) AS holder_roles
FROM public.permissions p WHERE p.code IN ('organization.supervisor_pnl.view', 'organization.supervisor_pnl.manage') ORDER BY p.code;
