-- 各督導損益表：新權限碼 organization.supervisor_pnl.view／organization.supervisor_pnl.manage（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/169_supervisor_pnl_permissions.sql）。
-- 規格：docs/vue-workspace/parity-plan/supervisor-pnl-spec.md 第 2 節第 16 項。白話：
--   1. 新增兩個權限碼：view（看、匯出）、manage（上傳、補改、範本、點選、鎖定、解鎖；含檢視）。管理員不會自動通過，要在權限勾選頁勾。
--   2. DEV 只建兩個測試專用角色方便測試，不授權給 admin 或任何既有角色：
--        vue_workspace_sppnl_manage（只勾 manage，用來驗「manage 含檢視」）
--        vue_workspace_sppnl_view（只勾 view）
--      角色代碼已確認不在 tests/fixtures/role-matrix.json、roles 表既有代碼內；正式區不建這兩個角色。
-- 可重複執行。還原：20261219100000_supervisor_pnl_permissions.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('organization', 'supervisor_pnl', 'organization.supervisor_pnl.view', 'view', '各督導損益表：檢視與匯出（年度營業預算比對與定案版）'),
  ('organization', 'supervisor_pnl', 'organization.supervisor_pnl.manage', 'manage', '各督導損益表：上傳匯入、補改、統一費用範本、點選定案、鎖定與解鎖（含檢視）')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

-- DEV 專用測試角色（只勾單一碼）。已存在就只更新名稱並重設授權，不碰其他角色。
DO $dev$
DECLARE
  v_def jsonb := jsonb_build_object(
    'vue_workspace_sppnl_manage', jsonb_build_array('測試 督導損益表 管理', 'organization.supervisor_pnl.manage'),
    'vue_workspace_sppnl_view', jsonb_build_array('測試 督導損益表 檢視', 'organization.supervisor_pnl.view'));
  v_code text;
  v_role_id uuid;
BEGIN
  FOR v_code IN SELECT jsonb_object_keys(v_def) LOOP
    INSERT INTO public.roles (code, name, description, is_active, is_system)
    VALUES (v_code, v_def -> v_code ->> 0, '各督導損益表 DEV 測試角色（正式區不建）', true, false)
    ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, is_active = true
    RETURNING id INTO v_role_id;
    DELETE FROM public.role_permissions WHERE role_id = v_role_id;
    INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
    SELECT v_role_id, p.id, true FROM public.permissions p WHERE p.code = v_def -> v_code ->> 1;
  END LOOP;
END $dev$;

COMMIT;
