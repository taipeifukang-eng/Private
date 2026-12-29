-- 還原藥師服務保證金權限碼（DEV）：刪除四個 DEV 測試角色（含成員紀錄與授權）與四個權限碼的所有授權（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.user_roles WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_pg_view', 'vue_workspace_pg_edit', 'vue_workspace_pg_confirm', 'vue_workspace_pg_admin'));
DELETE FROM public.role_permissions WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_pg_view', 'vue_workspace_pg_edit', 'vue_workspace_pg_confirm', 'vue_workspace_pg_admin'));
DELETE FROM public.roles WHERE code IN ('vue_workspace_pg_view', 'vue_workspace_pg_edit', 'vue_workspace_pg_confirm', 'vue_workspace_pg_admin');
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('pharmacist.guarantee.view', 'pharmacist.guarantee.edit', 'pharmacist.guarantee.confirm', 'pharmacist.guarantee.admin'));
DELETE FROM public.permissions WHERE code IN ('pharmacist.guarantee.view', 'pharmacist.guarantee.edit', 'pharmacist.guarantee.confirm', 'pharmacist.guarantee.admin');
COMMIT;
