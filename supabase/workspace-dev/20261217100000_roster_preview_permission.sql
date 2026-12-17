-- 員工管理名單預覽：新權限碼 employees.roster_preview（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/162_roster_preview_permission.sql）。
-- 規格：docs/vue-workspace/parity-plan/roster-preview-spec.md。白話：
--   1. 新增權限碼 employees.roster_preview（預覽還沒初始化月份的門市與總部人員名單）。
--   2. DEV 只授權給系統管理員角色（admin）方便測試；其他角色不授權，要在權限勾選頁自行勾選。
-- 可重複執行。還原：20261217100000_roster_preview_permission.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('employee', 'roster_preview', 'employees.roster_preview', 'view', '員工管理名單預覽：預覽還沒初始化月份的門市與總部人員名單')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT r.id, p.id, true
FROM public.roles r CROSS JOIN public.permissions p
WHERE r.code = 'admin' AND p.code = 'employees.roster_preview'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_allowed = true;

COMMIT;
