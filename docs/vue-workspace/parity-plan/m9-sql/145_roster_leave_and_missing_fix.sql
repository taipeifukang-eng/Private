-- 正式區補丁 145：補郭巧萱缺漏名單、補陳若詠／王冠真留停復職異動、刪 0 天留停名單（2026-12-11 使用者確認）
-- 白話：
--   1. FK1256 郭巧萱（0032）7/20 到職，名單缺 2026-07、2026-09 兩列 → 以 8 月列為範本補上
--      7 月＝入職 12 天（07/20到職）、9 月＝整月 30 天；等級沿用 8 月「未過階行政」（10/17 才過階）。
--      兩個月份都已確認，補的列一併標為已確認（送審、確認人與時間沿用同店同月其他列）。
--   2. FK1067 陳若詠補 2025-12-22 留停異動（0017）；FK0378 王冠真補 2025-11-23 留停、2026-01-19 復職異動（0041B）。
--      異動觸發器會改主檔狀態，同交易內依備份還原（陳若詠 0017 已離職、0035 在職；王冠真在職）。
--   3. 刪除 0 天的留停名單：陳若詠 0017 2026-01、王冠真 0041B 2025-12（留停未復職不列名單）。
--   4. 四個門市月份的 total_employees／confirmed_count 依實際列數重算。
-- 不動：業績、獎金、交通費等欄位（新列業績為 0；刪除的兩列業績本來就是 0，守衛會檢查）。
-- 備份：_m9_backup_145_mss、_m9_backup_145_employee、_m9_backup_145_summary。還原檔 145_*.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public._m9_backup_145_mss AS
  SELECT * FROM public.monthly_staff_status
  WHERE id IN ('a47e43f1-b3ce-4e2c-9855-b5e0c4103eb0','dfe03ad8-979d-4c09-9940-3aab7f504e70');
CREATE TABLE public._m9_backup_145_employee AS
  SELECT * FROM public.store_employees WHERE employee_code IN ('FK1067','FK0378','FK1256');
CREATE TABLE public._m9_backup_145_summary AS
  SELECT x.* FROM public.monthly_store_summary x JOIN public.stores s ON s.id=x.store_id
  WHERE (s.store_code, x.year_month) IN (('0032','2026-07'),('0032','2026-09'),('0017','2026-01'),('0041B','2025-12'));
ALTER TABLE public._m9_backup_145_mss ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._m9_backup_145_employee ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._m9_backup_145_summary ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._m9_backup_145_mss, public._m9_backup_145_employee, public._m9_backup_145_summary FROM anon, authenticated;

DO $$
DECLARE n int; s0032 uuid; s0017 uuid; s0041b uuid; actor uuid := 'cdc187e8-0f82-46b7-8247-5782d1dcc259';
  tpl public.monthly_staff_status%ROWTYPE; m07 record; m09 record;
BEGIN
  SELECT id INTO s0032 FROM public.stores WHERE store_code='0032';
  SELECT id INTO s0017 FROM public.stores WHERE store_code='0017';
  SELECT id INTO s0041b FROM public.stores WHERE store_code='0041B';
  IF s0032 IS NULL OR s0017 IS NULL OR s0041b IS NULL THEN RAISE EXCEPTION '找不到門市，已中止'; END IF;

  -- 守衛
  IF (SELECT count(*) FROM public._m9_backup_145_mss WHERE monthly_status='leave_of_absence' AND coalesce(work_days,0)=0
        AND coalesce(sales_amount,0)=0 AND coalesce(transaction_count,0)=0) <> 2 THEN RAISE EXCEPTION '要刪的兩列 0 天留停名單與查核時不同，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE employee_code='FK1256' AND year_month IN ('2026-07','2026-09')) THEN RAISE EXCEPTION '郭巧萱 7 或 9 月已有名單，已中止'; END IF;
  SELECT * INTO tpl FROM public.monthly_staff_status WHERE id='751f6341-af32-4995-9f97-8cd8526ba2c6' AND employee_code='FK1256' AND year_month='2026-08' AND store_id=s0032;
  IF tpl.id IS NULL THEN RAISE EXCEPTION '找不到郭巧萱 8 月範本列，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.employee_movement_history WHERE employee_code='FK0378') THEN RAISE EXCEPTION '王冠真已有異動，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.employee_movement_history WHERE employee_code='FK1067' AND movement_type='leave_without_pay') THEN RAISE EXCEPTION '陳若詠已有留停異動，已中止'; END IF;
  IF (SELECT count(*) FROM public._m9_backup_145_employee) <> 4 THEN RAISE EXCEPTION '三人主檔不是預期 4 筆，已中止'; END IF;
  SELECT DISTINCT status, submitted_at, submitted_by, confirmed_at, confirmed_by INTO m07 FROM public.monthly_staff_status WHERE store_id=s0032 AND year_month='2026-07';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 OR m07.status<>'confirmed' THEN RAISE EXCEPTION '0032 2026-07 確認狀態不一致，已中止'; END IF;
  SELECT DISTINCT status, submitted_at, submitted_by, confirmed_at, confirmed_by INTO m09 FROM public.monthly_staff_status WHERE store_id=s0032 AND year_month='2026-09';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 OR m09.status<>'confirmed' THEN RAISE EXCEPTION '0032 2026-09 確認狀態不一致，已中止'; END IF;

  -- 1. 郭巧萱 7、9 月
  INSERT INTO public.monthly_staff_status (id, year_month, store_id, employee_code, employee_name, position, employment_type, is_pharmacist,
    monthly_status, work_days, total_days_in_month, partial_month_reason, partial_month_days, partial_month_notes, newbie_level,
    is_manually_added, start_date, status, submitted_at, submitted_by, confirmed_at, confirmed_by, notes)
  VALUES
   ('14500000-0000-4000-8000-000000202607', '2026-07', s0032, 'FK1256', tpl.employee_name, tpl.position, tpl.employment_type, tpl.is_pharmacist,
    'new_hire', 12, 31, '入職', 12, '07/20到職', tpl.newbie_level, true, tpl.start_date, 'confirmed', m07.submitted_at, m07.submitted_by, m07.confirmed_at, m07.confirmed_by, ''),
   ('14500000-0000-4000-8000-000000202609', '2026-09', s0032, 'FK1256', tpl.employee_name, tpl.position, tpl.employment_type, tpl.is_pharmacist,
    'full_month', 30, 30, NULL, 30, NULL, tpl.newbie_level, true, tpl.start_date, 'confirmed', m09.submitted_at, m09.submitted_by, m09.confirmed_at, m09.confirmed_by, '');

  -- 2. 異動
  INSERT INTO public.employee_movement_history (id, employee_code, employee_name, store_id, movement_type, movement_date, old_value, new_value, notes, created_by)
  VALUES
   ('14500000-0000-4000-8000-000000001067', 'FK1067', '陳若詠', s0017, 'leave_without_pay', '2025-12-22', 'active', 'leave_without_pay', NULL, actor),
   ('14500000-0000-4000-8000-000000000378', 'FK0378', '王冠真', s0041b, 'leave_without_pay', '2025-11-23', 'active', 'leave_without_pay', NULL, actor),
   ('14500000-0000-4000-8000-000000010378', 'FK0378', '王冠真', s0041b, 'return_to_work', '2026-01-19', 'leave_without_pay', 'active', NULL, actor);

  -- 觸發器改了主檔狀態，依備份還原
  UPDATE public.store_employees e SET employment_status=b.employment_status, is_active=b.is_active,
    last_movement_date=b.last_movement_date, last_movement_type=b.last_movement_type, position=b.position, current_position=b.current_position
  FROM public._m9_backup_145_employee b WHERE b.id=e.id;
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>4 THEN RAISE EXCEPTION '主檔還原預期 4 列，實際 % 列，已中止', n; END IF;

  -- 3. 刪 0 天留停名單
  DELETE FROM public.monthly_staff_status WHERE id IN ('a47e43f1-b3ce-4e2c-9855-b5e0c4103eb0','dfe03ad8-979d-4c09-9940-3aab7f504e70');
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>2 THEN RAISE EXCEPTION '刪除預期 2 列，實際 % 列，已中止', n; END IF;

  -- 4. 彙總重算
  UPDATE public.monthly_store_summary x SET
    total_employees=(SELECT count(*) FROM public.monthly_staff_status m WHERE m.store_id=x.store_id AND m.year_month=x.year_month),
    confirmed_count=(SELECT count(*) FROM public.monthly_staff_status m WHERE m.store_id=x.store_id AND m.year_month=x.year_month AND m.status='confirmed')
  FROM public._m9_backup_145_summary b WHERE b.id=x.id;
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>4 THEN RAISE EXCEPTION '彙總重算預期 4 列，實際 % 列，已中止', n; END IF;
END $$;
COMMIT;
