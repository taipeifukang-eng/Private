-- 正式區補丁 162「員工管理名單預覽權限碼」（2026-12-17 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261217100000_roster_preview_permission.sql，但**不授權給任何角色**：
-- 套用後由使用者在權限勾選頁，自行把 employees.roster_preview 勾給指定角色（管理員由 API 判斷自動可看）。
-- 規格：docs/vue-workspace/parity-plan/roster-preview-spec.md（第 10 題）。has_permission 對不存在的權限碼只會回 false、不會報錯，但要先有權限碼才能在勾選頁指派；建議在資料層補丁 163 之前套用。
-- 正式區 has_permission 語意：不檢查 roles.is_active；本補丁只新增權限碼，不受影響。
-- 可重複執行。預檢（唯讀）：162_roster_preview_permission.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('employee', 'roster_preview', 'employees.roster_preview', 'view', '員工管理名單預覽：預覽還沒初始化月份的門市與總部人員名單')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

COMMIT;
