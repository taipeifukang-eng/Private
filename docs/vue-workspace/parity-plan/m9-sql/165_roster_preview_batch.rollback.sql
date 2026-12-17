-- 還原補丁 165：刪除名單預覽分批函式（可重複執行）。函式不寫任何資料，刪除沒有資料影響；補丁 163 的函式不受影響。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean);
COMMIT;
