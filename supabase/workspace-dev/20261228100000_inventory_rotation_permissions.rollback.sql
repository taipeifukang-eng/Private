-- 還原盤點輪盤權限碼（DEV）：刪除兩個 DEV 測試角色（含成員紀錄與授權）與三個權限碼的所有授權（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.user_roles WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_invrot_member', 'vue_workspace_invrot_manager'));
DELETE FROM public.role_permissions WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_invrot_member', 'vue_workspace_invrot_manager'));
DELETE FROM public.roles WHERE code IN ('vue_workspace_invrot_member', 'vue_workspace_invrot_manager');
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('inventory.rotation.plan', 'inventory.rotation.kpi_own', 'inventory.rotation.kpi_manage'));
DELETE FROM public.permissions WHERE code IN ('inventory.rotation.plan', 'inventory.rotation.kpi_own', 'inventory.rotation.kpi_manage');
COMMIT;
