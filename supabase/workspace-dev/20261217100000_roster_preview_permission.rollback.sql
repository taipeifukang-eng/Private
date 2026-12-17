-- 還原 20261217100000_roster_preview_permission.sql：刪除授權與權限碼（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'employees.roster_preview');
DELETE FROM public.permissions WHERE code = 'employees.roster_preview';
COMMIT;
