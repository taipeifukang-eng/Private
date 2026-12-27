-- 還原補丁 175：拿掉 60 秒設定，回到網站預設的 8 秒。不動任何資料。
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER FUNCTION public.employee_purchase_replace_month(jsonb, jsonb) RESET statement_timeout;
NOTIFY pgrst, 'reload schema';
COMMIT;
