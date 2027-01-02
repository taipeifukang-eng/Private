-- 還原補丁 189：刪除匯入紀錄表（紀錄會一併刪除），不影響門市統計資料。要先退回程式，否則匯入會一律被擋。可重複執行；執行要使用者逐次同意。
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TABLE IF EXISTS public.store_stats_import_logs;

NOTIFY pgrst, 'reload schema';
COMMIT;
