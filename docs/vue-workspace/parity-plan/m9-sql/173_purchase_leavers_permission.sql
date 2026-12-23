-- M9 正式區補丁 173「離職前員購權限碼」（2026-12-23 寫好；套用要使用者逐次同意）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261223100000_purchase_leavers_permission.sql（內容相同）。
-- 白話：新增一個權限碼 employee_purchase.leavers，不授權給任何角色（含管理員），套用後由使用者在權限設定自行勾選。不改任何既有資料。
-- 可重複執行。預檢（唯讀）：.precheck.readonly.sql。驗證（唯讀）：.verify.sql。還原：.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('organization', 'employee_purchase_leavers', 'employee_purchase.leavers', 'access', '員工購物「離職前員購」分頁：查看離職人員的員購金額、明細並匯出（需同時有員工購物的查看權限）')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

COMMIT;
