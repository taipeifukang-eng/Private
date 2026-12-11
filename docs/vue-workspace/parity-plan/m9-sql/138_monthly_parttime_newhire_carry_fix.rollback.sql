-- 138 還原：依 monthly_status_fix_backups（patch='138'）把狀態與非整月原因改回原值，刪除補丁 138 寫的調整紀錄與備份。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE v_n integer;
BEGIN
  IF to_regclass('public.monthly_status_fix_backups') IS NULL THEN RAISE NOTICE '138 沒有備份表，不動'; RETURN; END IF;
  UPDATE public.monthly_staff_status m
     SET monthly_status = b.row_data->>'monthly_status',
         partial_month_reason = b.row_data->>'partial_month_reason'
    FROM public.monthly_status_fix_backups b
   WHERE b.patch = '138' AND b.row_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁138：兼職到職狀態沿用修正（2026-12-11）';
  DELETE FROM public.monthly_status_fix_backups WHERE patch = '138';
  RAISE NOTICE '138 已還原 % 筆', v_n;
END
$rb$;
COMMIT;
