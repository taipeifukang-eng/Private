-- 唯讀預檢（補丁 169，只有 SELECT）：permissions／role_permissions 都在；兩個權限碼尚未存在（已存在代表補丁已套過）。
SELECT to_regclass('public.permissions') IS NOT NULL AS has_permissions, to_regclass('public.role_permissions') IS NOT NULL AS has_role_permissions,
       EXISTS(SELECT 1 FROM public.permissions WHERE code = 'organization.supervisor_pnl.view') AS view_already_applied,
       EXISTS(SELECT 1 FROM public.permissions WHERE code = 'organization.supervisor_pnl.manage') AS manage_already_applied;
SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'permissions' ORDER BY ordinal_position;
