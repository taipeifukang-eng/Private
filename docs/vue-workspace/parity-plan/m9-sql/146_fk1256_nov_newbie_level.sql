-- 正式區補丁 146：FK1256 郭巧萱 2026-11 名單等級「一階新人」改「過階行政」（2026-12-11 使用者確認）
-- 白話：她 10/17 已過階，10 月名單是「過階行政」，11 月誤填「一階新人」。只改這一個欄位，其他不動。
-- 還原：146_fk1256_nov_newbie_level.rollback.sql 改回「一階新人」。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE n int;
BEGIN
  UPDATE public.monthly_staff_status SET newbie_level='過階行政'
  WHERE id='720a9b02-ceae-4a03-a25a-552059461e3c' AND employee_code='FK1256' AND year_month='2026-11' AND newbie_level='一階新人';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION '預期改 1 列，實際 % 列（可能已被改過），已中止', n; END IF;
END $$;
COMMIT;
