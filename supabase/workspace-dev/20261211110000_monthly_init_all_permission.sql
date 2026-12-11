-- 全門市一鍵初始化：新權限碼 monthly.status.init_all（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/132_monthly_init_all_permission.sql）。
-- 規格：docs/vue-workspace/parity-plan/monthly-bulk-init-spec.md 第 5 節。白話：
--   1. 新增權限碼 monthly.status.init_all（全門市初始化每月人員名單）。
--   2. DEV 只授權給系統管理員角色（admin）方便測試；其他角色不授權，要在權限勾選頁自行勾選。
-- 可重複執行。還原：20261211110000_monthly_init_all_permission.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('monthly', 'status', 'monthly.status.init_all', 'init_all', '全門市初始化每月人員名單：總部可預覽並一次建立所有門市當月的人員名單（次月 1 號之後才能建立）、補漏掉的人，並可全門市依異動重算（只動草稿）；店長不再自行初始化')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT r.id, p.id, true
FROM public.roles r CROSS JOIN public.permissions p
WHERE r.code = 'admin' AND p.code = 'monthly.status.init_all'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_allowed = true;

COMMIT;
