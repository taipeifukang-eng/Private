-- 還原補丁 186：拿掉 110 秒設定，回到網站預設的時間上限。不動任何資料。
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) RESET statement_timeout;
ALTER FUNCTION public.workspace_roster_recompute_month_all(uuid,text,boolean) RESET statement_timeout;
NOTIFY pgrst, 'reload schema';
COMMIT;
