-- 還原 20261213110000_employee_health_permission.sql：刪除授權與權限碼（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'employees.health_check');
DELETE FROM public.permissions WHERE code = 'employees.health_check';
COMMIT;
