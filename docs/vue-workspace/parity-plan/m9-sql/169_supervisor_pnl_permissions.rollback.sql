-- 還原補丁 169：刪除兩個權限碼的所有授權與權限碼（可重複執行）。
-- 注意：會一併刪除使用者已在權限勾選頁勾選的授權；套用前請先備份 role_permissions 這兩個權限的列。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('organization.supervisor_pnl.view', 'organization.supervisor_pnl.manage'));
DELETE FROM public.permissions WHERE code IN ('organization.supervisor_pnl.view', 'organization.supervisor_pnl.manage');
COMMIT;
