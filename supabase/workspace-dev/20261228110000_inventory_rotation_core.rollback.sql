-- 還原盤點輪盤資料表與函式（可重複執行）：只刪本功能新建的 7 張表與 15 支函式。
-- 注意：表內所有資料（盤點人員、責任門市、目標、支援日、場次、原因、操作紀錄）會一併消失；要保留請先備份。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TABLE IF EXISTS public.inventory_rotation_events;
DROP TABLE IF EXISTS public.inventory_rotation_day_notes;
DROP TABLE IF EXISTS public.inventory_rotation_sessions;
DROP TABLE IF EXISTS public.inventory_rotation_support_days;
DROP TABLE IF EXISTS public.inventory_rotation_targets;
DROP TABLE IF EXISTS public.inventory_rotation_store_assignments;
DROP TABLE IF EXISTS public.inventory_rotation_members;
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_day_note_save(uuid,uuid,date,text,integer);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_session_change(uuid,uuid,text,integer,jsonb);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_session_create(uuid,uuid,uuid,date,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_support_decide(uuid,uuid,text,text,integer);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_support_save(uuid,uuid,date,numeric,text,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_assign_stores(uuid,uuid,uuid[],date,boolean);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_member_save(uuid,uuid,boolean,date,date,integer);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_need_self(uuid,uuid,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_event(uuid,text,text,text,jsonb);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_today();
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_can(uuid,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_has(uuid,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_check_support();
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_check_assignment();
COMMIT;
