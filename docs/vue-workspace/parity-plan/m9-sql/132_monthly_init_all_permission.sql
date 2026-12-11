-- 正式區補丁 132「全門市初始化權限碼」（2026-12-11 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 內容對應 DEV 遷移 supabase/workspace-dev/20261211110000_monthly_init_all_permission.sql，但**不授權給任何角色**：
-- 套用後由使用者在權限勾選頁，自行把 monthly.status.init_all 勾給指定角色（例如總部人資）。
-- 注意：建議先於「全門市初始化資料層」補丁之前套用（has_permission 對不存在的權限碼只會回 false、不會報錯，但先有權限碼才能在勾選頁指派）。
-- 資料層補丁（monthly_init_runs＋兩支函式）依賴補丁 98、30、80（workspace_staff_month_locked、workspace_apply_due_promotions、stores.source_store_id、calculated_block），資料層補丁的前置檢查必須確認它們存在、缺了就報錯。
-- 正式區 has_permission 語意：不檢查 roles.is_active；本補丁只新增權限碼，不受影響。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('monthly', 'status', 'monthly.status.init_all', 'init_all', '全門市初始化每月人員名單：總部可預覽並一次建立所有門市當月的人員名單（次月 1 號之後才能建立）、補漏掉的人，並可全門市依異動重算（只動草稿）；店長不再自行初始化')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

COMMIT;
