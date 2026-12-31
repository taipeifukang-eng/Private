-- 盤點輪盤 1A 權限碼（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/176_inventory_rotation_permissions.sql）。
-- 規格：docs/vue-workspace/parity-plan/inventory-rotation-1a-plan.md 第 1 節。白話：
--   1. 新增三個權限碼 inventory.rotation.plan／kpi_own／kpi_manage。管理員不會自動通過，要在權限勾選頁勾。
--   2. DEV 只建兩個測試專用角色，不授權給 admin 或任何既有角色：
--        vue_workspace_invrot_member（plan＋kpi_own）、vue_workspace_invrot_manager（kpi_manage）
--      角色代碼已確認不在 tests/fixtures/role-matrix.json、roles 表既有代碼內；正式區不建。
-- 可重複執行。還原：20261228100000_inventory_rotation_permissions.rollback.sql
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

-- DEV 專用測試角色。已存在就只更新名稱並重設授權，不碰其他角色。
DO $dev$
DECLARE
  v_def jsonb := jsonb_build_object(
    'vue_workspace_invrot_member', jsonb_build_object('name', '測試 盤點輪盤 盤點人員', 'codes', jsonb_build_array('inventory.rotation.plan', 'inventory.rotation.kpi_own')),
    'vue_workspace_invrot_manager', jsonb_build_object('name', '測試 盤點輪盤 主管', 'codes', jsonb_build_array('inventory.rotation.kpi_manage')));
  v_code text;
  v_role_id uuid;
BEGIN
  FOR v_code IN SELECT jsonb_object_keys(v_def) LOOP
    INSERT INTO public.roles (code, name, description, is_active, is_system)
    VALUES (v_code, v_def -> v_code ->> 'name', '盤點輪盤 DEV 測試角色（正式區不建）', true, false)
    ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, is_active = true
    RETURNING id INTO v_role_id;
    DELETE FROM public.role_permissions WHERE role_id = v_role_id;
    INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
    SELECT v_role_id, p.id, true FROM public.permissions p WHERE p.code IN (SELECT jsonb_array_elements_text(v_def -> v_code -> 'codes'));
  END LOOP;
END $dev$;

COMMIT;
