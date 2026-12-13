-- Rollback of 20261213100000_employee_health.sql：刪兩支函式與兩張表（不再提醒標記與批次更新紀錄會消失）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_employee_health(text);
DROP FUNCTION IF EXISTS public.workspace_employee_health_fix(uuid,text,jsonb);
DROP TABLE IF EXISTS public.employee_health_fix_log;
DROP TABLE IF EXISTS public.employee_health_acks;
COMMIT;
