-- M9 正式區補丁 108：總務交接「唯讀」權限（DEV 對應 supabase/workspace-dev/20261206100000_ga_handover_view.sql；正式區 2026-12-06 經使用者同意已套用，verify 6 項全 ok）。
-- 總務交接「唯讀」權限 general_affairs.handover.view（2026-12-06 使用者決定）。
-- 白話：人資主管只需要「看」店長交接單、人員設備交接單、總務暫管清單與進度，不能建單、簽名登記、結案、取消或轉給新人。
--   那些寫入動作仍只認 general_affairs.handover.manage（店長點收簽名仍是 handover.sign）。
-- 讀取權限在 Next API 層（service_role 讀、依使用者權限集合過濾）判斷，資料庫的 ga_ws_* 函式全是寫入類、仍只認 manage，所以本檔「不替換任何函式」，只新增權限碼並授權給管理員角色。
-- 可重複執行。還原：108_ga_handover_view.rollback.sql。驗證（唯讀）：108_ga_handover_view.verify.sql。
-- 正式區語意：has_permission 不檢查 roles.is_active、沒有 admin 放行；Next API 層用使用者的權限集合判斷，授權只靠 role_permissions（本檔只給 admin 角色，其他角色由使用者在權限勾選頁自行勾）。
-- 前置：99 已套用（需要 handover.manage 存在）；103 之後或之前都可套用，不依賴 103，也不碰 103 的函式（所以沒有 md5 守衛要比對；verify 會確認 103 的寫入函式仍是 manage 守門、沒被動到）。套用順序：107 之後。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE code = 'general_affairs.handover.manage') THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 general_affairs.handover.manage，請先套用 99_ga_item_master_foundation';
  END IF;
END $$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('general_affairs', 'handover', 'general_affairs.handover.view', 'view', '可查看店長交接單、人員設備交接單與總務暫管清單（進度、內容、列印），不能建單、簽名登記、結案或轉給新人')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

-- 預設只給管理員角色（roles.code = 'admin'），同 99 的做法。
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT r.id, p.id, true FROM public.roles r CROSS JOIN public.permissions p
WHERE r.code = 'admin' AND p.code = 'general_affairs.handover.view'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_allowed = true;

COMMIT;
