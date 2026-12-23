-- 還原離職前員購權限碼（DEV）：刪除授權與權限碼。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'employee_purchase.leavers');
DELETE FROM public.permissions WHERE code = 'employee_purchase.leavers';
COMMIT;
