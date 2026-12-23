-- 離職前員購：新權限碼 employee_purchase.leavers（DEV；正式區對應補丁 173，內容相同）。不授權任何角色，管理員不自動通過。可重複執行。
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
