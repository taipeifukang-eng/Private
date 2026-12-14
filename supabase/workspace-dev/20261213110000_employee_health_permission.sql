-- 員工主檔健檢頁：新權限碼 employees.health_check（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/150_employee_health_permission.sql）。
-- 規格：docs/vue-workspace/parity-plan/employee-health-spec.md。白話：
--   1. 新增權限碼 employees.health_check（員工主檔健檢：查看、標記不再提醒、批次更新職位／正兼職／藥師）。
--   2. DEV 只授權給系統管理員角色（admin）方便測試；其他角色不授權，要在權限勾選頁自行勾選。
-- 可重複執行。還原：20261213110000_employee_health_permission.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('employee', 'health_check', 'employees.health_check', 'check', '員工主檔健檢：查看員工主檔與每月名單、異動對不上的項目，可標記不再提醒，並可依已確認的名單批次更新主檔的職位、正兼職、藥師身分')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT r.id, p.id, true
FROM public.roles r CROSS JOIN public.permissions p
WHERE r.code = 'admin' AND p.code = 'employees.health_check'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_allowed = true;

COMMIT;
