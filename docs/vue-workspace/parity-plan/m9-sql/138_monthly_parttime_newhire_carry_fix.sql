-- 138 兼職「到職」狀態被每月初始化一路往後抄的資料修正（2026-12-11 使用者決定：全部修正，含已確認月份）
-- 原因：舊版 initializeMonthlyStatus 從上月複製名單時，只把區塊 3 重設為整月在職；兼職（區塊 5／6）的 new_hire 因此每個月都被抄下去。
--       程式修正在 lib/monthly-staff/carry-forward.ts（到職／調入／復職／升職帶到下個月一律改成整月在職）。
-- 範圍（正式區 2026-12-11 唯讀查得 36 筆、13 人）：兼職、狀態 new_hire、到職日月份早於該月，且該員有更早月份的到職異動、該月沒有到職異動。
-- 動作：狀態改成 full_month；抄來的非整月原因「入職」清空。區塊由觸發器重算，唯讀試算全部維持原區塊（5→5、6→6），獎金計算不變。
-- 每筆寫入 monthly_staff_adjustment_log（標籤「補丁138」）；改動前整列備份到 monthly_status_fix_backups，rollback 依備份還原。
-- 守衛：要改的筆數必須正好 36；已套用過（備份 36 筆且已無候選）就不動。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.monthly_status_fix_backups (
  patch text NOT NULL,
  row_id uuid NOT NULL,
  row_data jsonb NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (patch, row_id)
);
ALTER TABLE public.monthly_status_fix_backups ENABLE ROW LEVEL SECURITY;

DO $fix$
DECLARE
  v_expected constant integer := 36;
  v_label constant text := '補丁138：兼職到職狀態沿用修正（2026-12-11）';
  v_n integer;
  v_done integer;
BEGIN
  CREATE TEMP TABLE _p138 ON COMMIT DROP AS
  SELECT m.id FROM public.monthly_staff_status m
  WHERE m.monthly_status = 'new_hire' AND m.employment_type = 'part_time'
    AND to_char((m.start_date AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM') < m.year_month
    AND EXISTS (SELECT 1 FROM public.employee_movement_history h
                WHERE upper(btrim(h.employee_code)) = upper(btrim(m.employee_code)) AND h.movement_type = 'onboarding'
                  AND to_char((h.movement_date AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM') < m.year_month)
    AND NOT EXISTS (SELECT 1 FROM public.employee_movement_history h
                WHERE upper(btrim(h.employee_code)) = upper(btrim(m.employee_code)) AND h.movement_type = 'onboarding'
                  AND to_char((h.movement_date AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM') = m.year_month);
  SELECT count(*) INTO v_n FROM _p138;
  SELECT count(*) INTO v_done FROM public.monthly_status_fix_backups WHERE patch = '138';

  IF v_n = 0 AND v_done = v_expected THEN
    RAISE NOTICE '138 已套用過（備份 % 筆、已無待修正資料），不動', v_done;
    RETURN;
  END IF;
  IF v_n <> v_expected OR v_done <> 0 THEN
    RAISE EXCEPTION '138 預期修正 % 筆，實際 % 筆（既有備份 % 筆），資料與核對時不同，已中止、未做任何修改', v_expected, v_n, v_done;
  END IF;

  INSERT INTO public.monthly_status_fix_backups (patch, row_id, row_data)
  SELECT '138', m.id, to_jsonb(m) FROM public.monthly_staff_status m WHERE m.id IN (SELECT id FROM _p138);

  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'monthly_status', 'new_hire', 'full_month', v_label
  FROM public.monthly_staff_status m WHERE m.id IN (SELECT id FROM _p138);
  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'partial_month_reason', m.partial_month_reason, NULL, v_label
  FROM public.monthly_staff_status m WHERE m.id IN (SELECT id FROM _p138) AND m.partial_month_reason = '入職';

  UPDATE public.monthly_staff_status m
     SET monthly_status = 'full_month',
         partial_month_reason = CASE WHEN m.partial_month_reason = '入職' THEN NULL ELSE m.partial_month_reason END
   WHERE m.id IN (SELECT id FROM _p138);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> v_expected THEN RAISE EXCEPTION '138 實際更新 % 筆，預期 %，已中止', v_n, v_expected; END IF;
  RAISE NOTICE '138 已修正 % 筆', v_n;
END
$fix$;

COMMIT;
