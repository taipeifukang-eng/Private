-- 還原補丁 173：刪除權限碼與其授權（使用者已勾選的授權會一併刪除）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'employee_purchase.leavers');
DELETE FROM public.permissions WHERE code = 'employee_purchase.leavers';
COMMIT;
