-- DEV 還原（＝正式區補丁 189 的 rollback）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TABLE IF EXISTS public.store_stats_import_logs;

NOTIFY pgrst, 'reload schema';
COMMIT;
