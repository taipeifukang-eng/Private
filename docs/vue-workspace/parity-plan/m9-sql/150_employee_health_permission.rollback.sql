-- 還原補丁 150：刪除 employees.health_check 的所有授權與權限碼（可重複執行）。
-- 注意：會一併刪除使用者已在權限勾選頁勾選的 employees.health_check 授權；套用前請先備份 role_permissions 該權限的列。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'employees.health_check');
DELETE FROM public.permissions WHERE code = 'employees.health_check';
COMMIT;
