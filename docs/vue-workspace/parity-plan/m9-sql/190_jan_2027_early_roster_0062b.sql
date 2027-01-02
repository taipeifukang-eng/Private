-- M9 正式區補丁 190「刪除 0062B 2027-01 提早手動新增的 1 列（FK1164）」。使用者 2027-01-02 同意，只限這一列。
-- 備份：_m9_backup_190_mss。還原：190_jan_2027_early_roster_0062b.rollback.sql。任一條件不符就整筆取消。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE v_id uuid := '16b216d5-e164-4564-a56d-ad5cc4038cec'; n int;
BEGIN
  PERFORM 1 FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id
    WHERE m.id = v_id AND s.store_code = '0062B' AND m.employee_code = 'FK1164' AND m.year_month = '2027-01'
      AND m.status = 'draft' AND m.is_manually_added AND m.updated_at = '2027-01-01T05:13:03.675046+00:00' FOR UPDATE OF m;
  IF NOT FOUND THEN RAISE EXCEPTION '0062B FK1164 2027-01 名單列不存在或已被修改，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_performance_details WHERE staff_status_id = v_id)
     OR EXISTS (SELECT 1 FROM public.employee_purchase_sales WHERE matched_staff_status_id = v_id)
     OR EXISTS (SELECT 1 FROM public.monthly_staff_recheck WHERE monthly_staff_status_id = v_id)
     OR EXISTS (SELECT 1 FROM public.monthly_staff_adjustment_log WHERE monthly_staff_status_id = v_id)
     OR EXISTS (SELECT 1 FROM public.monthly_transport_pending WHERE merged_status_id = v_id) THEN
    RAISE EXCEPTION '有其他資料參照這一列，已中止';
  END IF;
  CREATE TABLE public._m9_backup_190_mss AS SELECT * FROM public.monthly_staff_status WHERE id = v_id;
  ALTER TABLE public._m9_backup_190_mss ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_190_mss FROM PUBLIC, anon, authenticated;
  DELETE FROM public.monthly_staff_status WHERE id = v_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION '預期刪 1 列，實際 % 列，已中止', n; END IF;
END $$;
COMMIT;
