-- 還原藥師服務保證金資料表、函式與儲存桶（可重複執行）。
-- 注意：合約、確認名單、退款、稽核等表內所有資料會一併消失；要保留請先備份。儲存桶內有檔案時保留儲存桶（先用 Storage API 清檔再重跑）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_pg_contract_insert(uuid,jsonb,text,uuid,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_approval_ok(jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_add_month(text,integer);
DROP FUNCTION IF EXISTS public.workspace_pg_is_month(text);
DROP FUNCTION IF EXISTS public.workspace_pg_commit(uuid,text,uuid,text,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_lock(uuid,integer);
DROP FUNCTION IF EXISTS public.workspace_pg_import(uuid,integer,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_refund_step(uuid,integer,uuid,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_month_unlock(uuid,integer,text,text);
DROP FUNCTION IF EXISTS public.workspace_pg_month_confirm(uuid,integer,text,jsonb,integer,integer);
DROP FUNCTION IF EXISTS public.workspace_pg_adjust_delete(uuid,integer,uuid);
DROP FUNCTION IF EXISTS public.workspace_pg_adjust_save(uuid,integer,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_contract_void(uuid,integer,uuid,text);
DROP FUNCTION IF EXISTS public.workspace_pg_contract_reopen(uuid,integer,uuid,text);
DROP FUNCTION IF EXISTS public.workspace_pg_contract_end(uuid,integer,uuid,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_contract_update(uuid,integer,uuid,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_contract_create(uuid,integer,jsonb);
DROP FUNCTION IF EXISTS public.workspace_pg_rate_delete(uuid,integer,uuid);
DROP FUNCTION IF EXISTS public.workspace_pg_rate_save(uuid,integer,jsonb);
DROP TABLE IF EXISTS public.pharmacist_guarantee_events;
DROP TABLE IF EXISTS public.pharmacist_guarantee_refunds;
DROP TABLE IF EXISTS public.pharmacist_guarantee_adjustments;
DROP TABLE IF EXISTS public.pharmacist_guarantee_lines;
DROP TABLE IF EXISTS public.pharmacist_guarantee_runs;
DROP TABLE IF EXISTS public.pharmacist_guarantee_contracts;
DROP TABLE IF EXISTS public.pharmacist_guarantee_rates;
DROP TABLE IF EXISTS public.pharmacist_guarantee_state;
DO $bucket$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'pharmacist-guarantee-files') THEN
    PERFORM set_config('storage.allow_delete_query', 'true', true);
    DELETE FROM storage.buckets WHERE id = 'pharmacist-guarantee-files';
  ELSE
    RAISE NOTICE '儲存桶 pharmacist-guarantee-files 內還有檔案，保留';
  END IF;
END $bucket$;
COMMIT;
