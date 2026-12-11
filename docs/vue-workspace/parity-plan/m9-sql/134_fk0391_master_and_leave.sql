-- 正式區補丁 134：FK0391 林品妤補員工主檔與 2025-12-01 留職停薪異動（2026-12-11 使用者要求補留停但頁面補不進去）
-- 白話：她在正式區沒有任何員工主檔，只有一筆 2026-05-31 在 0019 富康活力華興藥局登錄的離職異動，
--   所以異動頁檢查「找不到可查看的員工主檔」擋下。此補丁：
--   1. 建一筆 0019 的門市人員主檔（已離職、停用，職位店長（使用者 2026-12-11 提供），最後異動＝2026-05-31 離職）。
--   2. 補 2025-12-01 留職停薪異動（地點 0019，建立者同離職異動）。
--   3. 異動觸發器會把主檔狀態改成「留停」，同交易內改回「離職」（她 5/31 已離職）。
--   不動任何月結名單（她在所有月份名單都沒有列）。
-- 守衛：主檔必須不存在、留停異動必須不存在、離職異動必須仍是原本那筆，否則整支中止。
-- 還原：131 式的 rollback 檔 134_fk0391_master_and_leave.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE n int; sid uuid;
BEGIN
  SELECT id INTO sid FROM public.stores WHERE store_code='0019';
  IF sid IS NULL THEN RAISE EXCEPTION '找不到門市 0019，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.store_employees WHERE employee_code='FK0391') THEN RAISE EXCEPTION 'FK0391 已有主檔，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.employee_movement_history WHERE employee_code='FK0391' AND movement_type='leave_without_pay') THEN RAISE EXCEPTION 'FK0391 已有留停異動，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employee_movement_history WHERE id='bde09970-889a-4bb4-aa6c-3f8cdd165f5a' AND employee_code='FK0391' AND movement_type='resignation' AND movement_date='2026-05-31' AND store_id=sid) THEN RAISE EXCEPTION 'FK0391 離職異動與查核時不同，已中止'; END IF;

  INSERT INTO public.store_employees (id, store_id, employee_code, employee_name, position, current_position, employment_type, is_pharmacist, is_active, employment_status, staff_type, last_movement_date, last_movement_type)
  VALUES ('13400000-0000-4000-8000-000000000391', sid, 'FK0391', '林品妤', '店長', '店長', 'full_time', false, false, 'resigned', 'store', '2026-05-31', 'resignation');

  INSERT INTO public.employee_movement_history (id, employee_code, employee_name, store_id, movement_type, movement_date, old_value, new_value, notes, created_by)
  VALUES ('13400000-0000-4000-8000-000000001201', 'FK0391', '林品妤', sid, 'leave_without_pay', '2025-12-01', 'active', 'leave_without_pay', NULL, 'cdc187e8-0f82-46b7-8247-5782d1dcc259');

  -- 觸發器會把狀態改成 leave_without_pay、最後異動改成留停；她已於 5/31 離職，改回
  UPDATE public.store_employees SET employment_status='resigned', is_active=false, last_movement_date='2026-05-31', last_movement_type='resignation'
  WHERE id='13400000-0000-4000-8000-000000000391';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION '主檔狀態改回預期 1 列，實際 % 列，已中止', n; END IF;
  IF (SELECT count(*) FROM public.store_employees WHERE employee_code='FK0391') <> 1 THEN RAISE EXCEPTION 'FK0391 主檔不是剛好 1 列，已中止'; END IF;
END $$;
COMMIT;
