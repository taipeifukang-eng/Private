-- 還原補丁 176：刪除三個權限碼的所有授權與權限碼（可重複執行）。
-- 注意：會一併刪除使用者已在權限勾選頁勾選的授權；套用前請先備份 role_permissions 這三個權限的列。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('inventory.rotation.plan', 'inventory.rotation.kpi_own', 'inventory.rotation.kpi_manage'));
DELETE FROM public.permissions WHERE code IN ('inventory.rotation.plan', 'inventory.rotation.kpi_own', 'inventory.rotation.kpi_manage');
COMMIT;
