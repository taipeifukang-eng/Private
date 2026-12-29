-- M9 正式區補丁 178「藥師服務保證金權限碼」（2026-12-28 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261228130000_pharmacist_guarantee_permissions.sql（權限碼段落逐字相同；DEV 版多建四個測試角色，正式區不建）。
-- 規格：docs/vue-workspace/parity-plan/pharmacist-guarantee-spec.md 第 2 節。白話：
--   新增四個權限碼 pharmacist.guarantee.view／edit／confirm／admin（後三者各含檢視，彼此不互含）。
--   **不授權給任何角色（包含管理員）**：套用後由使用者在權限勾選頁自行勾；管理員不會自動通過。
-- 可重複執行。預檢（唯讀）：178_pharmacist_guarantee_permissions.precheck.readonly.sql。驗證（唯讀）：.verify.sql。還原：.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.view', 'view', '藥師服務保證金：檢視與匯出'),
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.edit', 'edit', '藥師服務保證金：合約、改約、終止、退款、補發扣回、上傳檔案（含檢視）'),
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.confirm', 'confirm', '藥師服務保證金：確認每月名單（含檢視）'),
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.admin', 'admin', '藥師服務保證金：解除鎖定、金額表、匯入舊資料（含檢視）')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

COMMIT;
