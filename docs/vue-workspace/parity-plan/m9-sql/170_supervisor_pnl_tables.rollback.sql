-- 還原各督導損益表資料表與函式（DEV）：刪除 9 支函式與 6 張表（可重複執行）。
-- 注意：表內所有資料（總部目標、督導預算、點選、上傳與鎖定紀錄、範本、別名）會一併消失；要保留請先備份。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_alias(uuid,text,uuid);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_unlock(uuid,integer,text);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_lock(uuid,integer,integer,jsonb);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_template(uuid,integer,integer,jsonb);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_save(uuid,integer,integer,jsonb);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_import_sup(uuid,integer,text,jsonb,jsonb);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_import_hq(uuid,integer,jsonb,jsonb);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_sig(jsonb,jsonb,text);
DROP FUNCTION IF EXISTS public.workspace_supervisor_pnl_open_year(integer,integer);
DROP TABLE IF EXISTS public.supervisor_pnl_store_aliases;
DROP TABLE IF EXISTS public.supervisor_pnl_locks;
DROP TABLE IF EXISTS public.supervisor_pnl_uploads;
DROP TABLE IF EXISTS public.supervisor_pnl_store_months;
DROP TABLE IF EXISTS public.supervisor_pnl_template;
DROP TABLE IF EXISTS public.supervisor_pnl_years;
COMMIT;
