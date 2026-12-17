-- 還原 20261217110000_roster_preview：刪除名單預覽函式（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_roster_preview_month(uuid,text,uuid,boolean);
COMMIT;
