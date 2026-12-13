-- 正式區補丁 150「員工主檔健檢權限碼」（2026-12-13 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261213110000_employee_health_permission.sql，但**不授權給任何角色**：
-- 套用後由使用者在權限勾選頁，自行把 employees.health_check 勾給指定角色（例如總部人資）。
-- 規格：docs/vue-workspace/parity-plan/employee-health-spec.md。has_permission 對不存在的權限碼只會回 false、不會報錯，但要先有權限碼才能在勾選頁指派；建議在資料層補丁 151 之前套用。
-- 正式區 has_permission 語意：不檢查 roles.is_active；本補丁只新增權限碼，不受影響。
-- 可重複執行。預檢（唯讀）：150_employee_health_permission.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('employee', 'health_check', 'employees.health_check', 'check', '員工主檔健檢：查看員工主檔與每月名單、異動對不上的項目，可標記不再提醒，並可依已確認的名單批次更新主檔的職位、正兼職、藥師身分')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

COMMIT;
