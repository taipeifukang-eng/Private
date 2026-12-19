-- M9 正式區補丁 169「各督導損益表權限碼」（2026-12-19 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261219100000_supervisor_pnl_permissions.sql（權限碼段落逐字相同；DEV 版多建兩個測試角色，正式區不建）。
-- 規格：docs/vue-workspace/parity-plan/supervisor-pnl-spec.md。白話：
--   新增兩個權限碼 organization.supervisor_pnl.view（看、匯出）、organization.supervisor_pnl.manage（上傳、補改、範本、點選、鎖定、解鎖；含檢視）。
--   **不授權給任何角色（包含管理員）**：套用後由使用者在權限勾選頁自行勾給指定角色；管理員不會自動通過。
-- 可重複執行。預檢（唯讀）：169_supervisor_pnl_permissions.precheck.readonly.sql。驗證（唯讀）：.verify.sql。還原：.rollback.sql。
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

COMMIT;
