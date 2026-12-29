-- 還原主管工作安排資料庫（DEV）：只移除本功能的函式、五張表、三個權限碼與三個 DEV 測試角色。可重複執行。
-- 注意：工作圈、成員、專案、工作與異動紀錄會一併刪除，有真實資料時先備份。
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.work_planner_task_create(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.work_planner_task_update(uuid, uuid, int, jsonb, text);
DROP FUNCTION IF EXISTS public.work_planner_task_status(uuid, uuid, int, text, text);
DROP FUNCTION IF EXISTS public.work_planner_task_return(uuid, uuid, int, text);
DROP FUNCTION IF EXISTS public.work_planner_task_delete(uuid, uuid, int);
DROP FUNCTION IF EXISTS public.work_planner_task_restore(uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_project_save(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.work_planner_project_archive(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.work_planner_circle_save(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.work_planner_member_add(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_member_remove(uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_member_sort(uuid, uuid, uuid[]);
DROP FUNCTION IF EXISTS public.work_planner_fields(jsonb, jsonb, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_log(uuid, uuid, uuid, text, jsonb, text);
DROP FUNCTION IF EXISTS public.work_planner_task_lock(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.work_planner_enter(uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_is_member(uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_date(text);
DROP FUNCTION IF EXISTS public.work_planner_trim(text);
DROP FUNCTION IF EXISTS public.work_planner_fail(text);

DROP TABLE IF EXISTS public.work_planner_events;
DROP TABLE IF EXISTS public.work_planner_tasks;
DROP TABLE IF EXISTS public.work_planner_projects;
DROP TABLE IF EXISTS public.work_planner_members;
DROP TABLE IF EXISTS public.work_planner_circles;

DELETE FROM public.user_roles WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_planner_view', 'vue_workspace_planner_edit', 'vue_workspace_planner_manage'));
DELETE FROM public.role_permissions WHERE role_id IN (SELECT id FROM public.roles WHERE code IN ('vue_workspace_planner_view', 'vue_workspace_planner_edit', 'vue_workspace_planner_manage'));
DELETE FROM public.roles WHERE code IN ('vue_workspace_planner_view', 'vue_workspace_planner_edit', 'vue_workspace_planner_manage');
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('work_planner.board.view', 'work_planner.board.edit', 'work_planner.board.manage'));
DELETE FROM public.permissions WHERE code IN ('work_planner.board.view', 'work_planner.board.edit', 'work_planner.board.manage');

NOTIFY pgrst, 'reload schema';
COMMIT;
