-- 正式區補丁 155：補兩位已離職者主檔、停用 4 筆重複主檔（2026-12-13 使用者在「沒主檔與重複主檔勾選清單」逐筆確認）
-- 清單：https://claude.ai/artifact/Ld1WqnXCwCWG44staay5xs
-- 白話：
--   1. FKF01505 楊易（0015B 兼職助理，2026-04-07 到職、06-23 離職）補一筆已離職主檔。
--   2. FKF04507 李怡靜（0045 新人，06-01 到職、06-20 離職）補一筆已離職主檔。
--   3. FK1289 蔡燕芬兩筆一模一樣的總部主檔，停用 8dd67198 那筆（保留 b5aa18fd）。
--   4. FK1143 江昀希停用 0057B 那筆（8/1 已調 0055B），0055B 那筆補到職日 2026-05-01（留停狀態不變）。
--   5. FK0425 王秉翔停用 0020 那筆（近 12 個月都在 0021）。
--   6. FK0855 王品涵停用 0019 那筆（2 月起都在 0048）。
--   停用的寫法比照調店：is_active=false、employment_status='resigned'（江昀希另記最後異動＝2026-08-01 調店）。
--   7. 補丁 136 停用的 0050 FK0888 蕭雅文、FK1293 胡仕杰兩筆主檔，狀態由 active 改 resigned（停用卻標在職，使用者同意一併改）。
--   FK0482 陳寬祐雙店長兩筆保留（使用者決定），不在本補丁。不動名單與異動。
-- 備份 _m9_backup_155_employee；還原檔 155_*.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TABLE public._m9_backup_155_employee AS
  SELECT * FROM public.store_employees WHERE id IN (
    '8dd67198-b7a8-48ae-89e4-8f7b6b003114','e4c8b5e8-277d-4dce-8e54-d9a0439db7d9','cade1793-31d3-4667-8da1-e81d98130625',
    '5a43f263-ab36-47d6-affa-c6161476c123','d418b299-84d1-40c7-bc7d-20183a5c70e1',
    '5cb46094-46f8-48d9-96d0-f506d9e30b98','bbf384a8-2e31-482f-a6a9-a4ab7490a5a7');
ALTER TABLE public._m9_backup_155_employee ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._m9_backup_155_employee FROM anon, authenticated;
DO $$
DECLARE n int; s15b uuid; s45 uuid;
BEGIN
  SELECT id INTO s15b FROM public.stores WHERE store_code='0015B';
  SELECT id INTO s45 FROM public.stores WHERE store_code='0045';
  IF s15b IS NULL OR s45 IS NULL THEN RAISE EXCEPTION '找不到門市，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.store_employees WHERE employee_code IN ('FKF01505','FKF04507')) THEN RAISE EXCEPTION '楊易或李怡靜已有主檔，已中止'; END IF;
  -- 守衛：要停用／修改的 5 筆都還是查核時的在職狀態
  IF (SELECT count(*) FROM public._m9_backup_155_employee WHERE is_active) <> 5 OR (SELECT count(*) FROM public._m9_backup_155_employee WHERE NOT is_active AND employment_status='active' AND employee_code IN ('FK0888','FK1293')) <> 2 THEN RAISE EXCEPTION '要處理的 5 筆主檔不全是在職，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_employees WHERE id='b5aa18fd-fed8-4ee9-9d36-f67931038e3a' AND employee_code='FK1289' AND is_active) THEN RAISE EXCEPTION '蔡燕芬要保留的那筆已不是在職，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.id='e4c8b5e8-277d-4dce-8e54-d9a0439db7d9' AND s.store_code='0057B' AND e.employee_code='FK1143') THEN RAISE EXCEPTION '江昀希 0057B 主檔不符，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.id='cade1793-31d3-4667-8da1-e81d98130625' AND s.store_code='0055B' AND e.employee_code='FK1143' AND e.start_date IS NULL) THEN RAISE EXCEPTION '江昀希 0055B 主檔不符，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.id='5a43f263-ab36-47d6-affa-c6161476c123' AND s.store_code='0020' AND e.employee_code='FK0425') THEN RAISE EXCEPTION '王秉翔 0020 主檔不符，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.id='d418b299-84d1-40c7-bc7d-20183a5c70e1' AND s.store_code='0019' AND e.employee_code='FK0855') THEN RAISE EXCEPTION '王品涵 0019 主檔不符，已中止'; END IF;

  -- 1、2 補已離職主檔
  INSERT INTO public.store_employees (id, store_id, employee_code, employee_name, position, current_position, employment_type, is_pharmacist,
    is_active, employment_status, staff_type, start_date, last_movement_date, last_movement_type)
  VALUES
   ('15500000-0000-4000-8000-000000001505', s15b, 'FKF01505', '楊易', '兼職助理', '兼職助理', 'part_time', false, false, 'resigned', 'store', '2026-04-07', '2026-06-23', 'resignation'),
   ('15500000-0000-4000-8000-000000004507', s45, 'FKF04507', '李怡靜', '新人', '新人', 'full_time', false, false, 'resigned', 'store', '2026-06-01', '2026-06-20', 'resignation');

  -- 3、5、6 停用重複主檔
  UPDATE public.store_employees SET is_active=false, employment_status='resigned'
  WHERE id IN ('8dd67198-b7a8-48ae-89e4-8f7b6b003114','5a43f263-ab36-47d6-affa-c6161476c123','d418b299-84d1-40c7-bc7d-20183a5c70e1');
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>3 THEN RAISE EXCEPTION '停用預期 3 筆，實際 % 筆，已中止', n; END IF;
  -- 4 江昀希
  UPDATE public.store_employees SET is_active=false, employment_status='resigned', last_movement_date='2026-08-01', last_movement_type='store_transfer'
  WHERE id='e4c8b5e8-277d-4dce-8e54-d9a0439db7d9';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION '江昀希 0057B 停用預期 1 筆，已中止'; END IF;
  UPDATE public.store_employees SET start_date='2026-05-01' WHERE id='cade1793-31d3-4667-8da1-e81d98130625';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION '江昀希 0055B 補到職日預期 1 筆，已中止'; END IF;

  -- 7 補丁 136 兩筆狀態改離職
  UPDATE public.store_employees SET employment_status='resigned'
  WHERE id IN ('5cb46094-46f8-48d9-96d0-f506d9e30b98','bbf384a8-2e31-482f-a6a9-a4ab7490a5a7') AND NOT is_active AND employment_status='active';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>2 THEN RAISE EXCEPTION '136 兩筆改離職預期 2 筆，實際 % 筆，已中止', n; END IF;

  -- 事後檢查：這幾位都只剩 1 筆在職（或留停）主檔；陳寬祐不在範圍
  IF EXISTS (SELECT 1 FROM public.store_employees WHERE employee_code IN ('FK1289','FK1143','FK0425','FK0855') AND is_active GROUP BY employee_code HAVING count(*)<>1) THEN RAISE EXCEPTION '處理後仍有人不是剛好 1 筆在職主檔，已中止'; END IF;
END $$;
COMMIT;
