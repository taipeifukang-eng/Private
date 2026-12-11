-- 139 還原：依 monthly_status_fix_backups（patch='139'）把狀態與非整月原因改回原值，刪除補丁 139 的調整紀錄與備份。
-- 注意：套用後若有人再改過這 20 筆，還原會一併蓋掉。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE v_n integer;
BEGIN
  UPDATE public.monthly_staff_status m
     SET monthly_status = b.row_data->>'monthly_status', partial_month_reason = b.row_data->>'partial_month_reason'
    FROM public.monthly_status_fix_backups b WHERE b.patch = '139' AND b.row_id = m.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁139：正職到職狀態依原因更正（2026-12-11 使用者逐筆勾選）';
  DELETE FROM public.monthly_status_fix_backups WHERE patch = '139';
  RAISE NOTICE '139 已還原 % 筆', v_n;
END
$rb$;
COMMIT;
