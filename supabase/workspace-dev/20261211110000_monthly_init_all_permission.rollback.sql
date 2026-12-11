-- 還原 20261211110000_monthly_init_all_permission.sql：刪除授權與權限碼（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'monthly.status.init_all');
DELETE FROM public.permissions WHERE code = 'monthly.status.init_all';
COMMIT;
