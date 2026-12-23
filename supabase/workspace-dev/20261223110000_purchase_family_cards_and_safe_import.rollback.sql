-- 還原補丁 174：移除兩支新函式，不動任何資料。要先把程式退回舊版再執行，否則員工購物頁會讀不到資料。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.employee_purchase_month_groups(text);
DROP FUNCTION IF EXISTS public.employee_purchase_replace_month(jsonb, jsonb);
NOTIFY pgrst, 'reload schema';
COMMIT;
