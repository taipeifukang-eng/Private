-- 還原補丁 151：刪兩支函式與兩張表（**不再提醒標記與批次更新紀錄會消失**；要保留請先自行備份這兩張表）。可重複執行。
-- 注意：已經由「依名單更新主檔」改過的 store_employees 值不會被還原；要還原請依 employee_health_fix_log 的 old_value 逐欄處理（先備份該表再執行本檔）。
-- 權限碼 employees.health_check 屬補丁 150，請用 150 的 rollback。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_employee_health(text);
DROP FUNCTION IF EXISTS public.workspace_employee_health_fix(uuid,text,jsonb);
DROP TABLE IF EXISTS public.employee_health_fix_log;
DROP TABLE IF EXISTS public.employee_health_acks;
COMMIT;
