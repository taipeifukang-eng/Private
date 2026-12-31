-- M9 正式區補丁 176「盤點輪盤權限碼」（2026-12-28 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261228100000_inventory_rotation_permissions.sql（權限碼段落逐字相同；DEV 版多建兩個測試角色，正式區不建）。
-- 白話：新增三個權限碼 inventory.rotation.plan（排程、登錄）、kpi_own（看自己 KPI、登記支援日）、kpi_manage（主管）。
--   **不授權給任何角色（包含管理員）**：套用後由使用者在權限勾選頁自行勾給指定角色。
-- 可重複執行。預檢（唯讀）：.precheck.readonly.sql。驗證（唯讀）：.verify.sql。還原：.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('inventory', 'rotation', 'inventory.rotation.plan', 'plan', '盤點輪盤：看自己的月曆、排程、改期、取消、登錄盤點結果'),
  ('inventory', 'rotation', 'inventory.rotation.kpi_own', 'kpi_own', '盤點輪盤：看自己的 KPI、登記支援日'),
  ('inventory', 'rotation', 'inventory.rotation.kpi_manage', 'kpi_manage', '盤點輪盤：看全部人員、設定盤點人員／責任門市／目標、替任何人排程、核可支援日、標記收尾場（含排程與個人 KPI）')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

COMMIT;
