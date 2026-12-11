-- Rollback of 20261211100000_monthly_bulk_init.sql：刪兩支函式、執行紀錄表（歷史紀錄會消失）與唯一索引。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz);
DROP FUNCTION IF EXISTS public.workspace_roster_recompute_month_all(uuid,text,boolean);
DROP TABLE IF EXISTS public.monthly_init_runs;
DROP INDEX IF EXISTS public.monthly_staff_status_store_month_code_type_uk;
DROP INDEX IF EXISTS public.monthly_staff_status_store_month_code_uk;
COMMIT;
