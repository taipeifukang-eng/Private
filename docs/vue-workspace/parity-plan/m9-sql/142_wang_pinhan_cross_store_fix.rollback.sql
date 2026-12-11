-- 142 還原：依 monthly_status_fix_backups（patch='142'）把兩列狀態改回原值，刪除補丁 142 的調整紀錄與備份。
-- 注意：套用後若有人再改過這兩列的狀態，還原會一併蓋掉。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE v_n integer := 0;
BEGIN
  IF to_regclass('public.monthly_status_fix_backups') IS NULL THEN RAISE NOTICE '142 沒有備份表，不動'; RETURN; END IF;
  UPDATE public.monthly_staff_status m
     SET monthly_status = b.row_data->>'monthly_status'
    FROM public.monthly_status_fix_backups b WHERE b.patch = '142' AND b.row_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁142：王品涵跨店支援更正（2026-12-11 規格 X1）';
  DELETE FROM public.monthly_status_fix_backups WHERE patch = '142';
  RAISE NOTICE '142 已還原 % 筆', v_n;
END
$rb$;
COMMIT;
