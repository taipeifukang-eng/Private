-- 還原各督導損益表權限碼（DEV）：刪除兩個 DEV 測試角色（含成員紀錄與授權）與兩個權限碼的所有授權（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.user_roles WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_sppnl_manage', 'vue_workspace_sppnl_view'));
DELETE FROM public.role_permissions WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_sppnl_manage', 'vue_workspace_sppnl_view'));
DELETE FROM public.roles WHERE code IN ('vue_workspace_sppnl_manage', 'vue_workspace_sppnl_view');
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('organization.supervisor_pnl.view', 'organization.supervisor_pnl.manage'));
DELETE FROM public.permissions WHERE code IN ('organization.supervisor_pnl.view', 'organization.supervisor_pnl.manage');
COMMIT;
