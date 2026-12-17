-- 還原補丁 163：刪除名單預覽函式（可重複執行）。函式不寫任何資料，刪除沒有資料影響。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_roster_preview_month(uuid,text,uuid,boolean);
COMMIT;
