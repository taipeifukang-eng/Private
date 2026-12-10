-- 還原 D 組「閉店門市帳單不擋、門市統編歷史、歇業提醒」（對應 20261208130000_ga_p1d_store_tax_history.sql／正式區補丁 122）：
--   把 ga_ws_ub_save、ga_ws_ub_stores、ga_ub_json、workspace_store_mutate 換回備份的前一版，移除新函式、觸發器、統編歷史表、新欄位。
-- 資料保護：若已有資料會被刪掉（歇業評估紀錄、搬遷紀錄的統編、手動補登或搬遷產生的統編歷史），預設中止；確定要丟掉才在同一個交易先執行 SET LOCAL ga.p1d_force_rollback = 'on'。
-- 函式現行本文不是前一版或本版就中止。可重複還原。已被閉店門市帳單使用的買受人／帳單本身不會被刪除（只清歇業評估欄位）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rb$
DECLARE v text; d text; n bigint;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)');
  IF v IS NULL OR v NOT IN ('bc9961eb413574da453617c0b7bb7483', '3707827cfe105ee05244893150dc7687') THEN RAISE EXCEPTION 'ga_ws_ub_save 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_ub_stores()');
  IF v IS NULL OR v NOT IN ('cc6b39ac21e7477d21de51a2e2238114', '88d8174c584194c0e0fb1d8dcf5fb920') THEN RAISE EXCEPTION 'ga_ws_ub_stores 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ub_json(uuid)');
  IF v IS NULL OR v NOT IN ('ee4a2584d8dfdde77998dd4f662d262f', '6aa20bb78b80d2bb08dfa41593612865') THEN RAISE EXCEPTION 'ga_ub_json 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.workspace_store_mutate(uuid,uuid,text,jsonb,text)');
  IF v IS NULL OR v NOT IN ('8c969f2df7e1c95e6cb74cde41eebc26', 'f6e1af05e468269575758193ccf1cb6c', '0b758088b672daaa66ca0228101d65b0') THEN RAISE EXCEPTION 'workspace_store_mutate 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF coalesce(current_setting('ga.p1d_force_rollback', true), '') <> 'on' THEN
    SELECT (SELECT count(*) FROM public.ga_utility_bills WHERE dissolved_check_status IS NOT NULL OR dissolved_ack_by IS NOT NULL)
         + (SELECT count(*) FROM public.store_relocation_history WHERE old_tax_id IS NOT NULL OR new_tax_id IS NOT NULL)
         + (SELECT count(*) FROM public.ga_store_tax_ids WHERE source <> 'BUYER_MAP') INTO n;
    IF n > 0 THEN RAISE EXCEPTION '還原會刪掉 % 筆統編歷史／歇業評估資料；確定要丟掉再先執行 SET LOCAL ga.p1d_force_rollback = ''on''', n; END IF;
  END IF;
  IF (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)')) = '3707827cfe105ee05244893150dc7687' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_p1d:ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_ub_save 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  IF (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_ub_stores()')) = '88d8174c584194c0e0fb1d8dcf5fb920' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_p1d:ga_ws_ub_stores()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_ub_stores 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  IF (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure('public.ga_ub_json(uuid)')) = '6aa20bb78b80d2bb08dfa41593612865' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_p1d:ga_ub_json(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ub_json 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  IF (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure('public.workspace_store_mutate(uuid,uuid,text,jsonb,text)')) IN ('f6e1af05e468269575758193ccf1cb6c', '0b758088b672daaa66ca0228101d65b0') THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_p1d:workspace_store_mutate(uuid,uuid,text,jsonb,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 workspace_store_mutate 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;

DROP TRIGGER IF EXISTS trg_ga_store_tax_sync ON public.ga_buyer_company_stores;
DROP FUNCTION IF EXISTS public.ga_ws_store_tax_history(uuid);
DROP FUNCTION IF EXISTS public.ga_ws_store_tax_add(uuid, jsonb);
DROP FUNCTION IF EXISTS public.workspace_store_tax_ids(uuid);
DROP FUNCTION IF EXISTS public.workspace_store_buyer_by_tax(text);
DROP FUNCTION IF EXISTS public.ga_store_tax_sync_from_map();
DROP FUNCTION IF EXISTS public.ga_store_tax_add_core(uuid, text, date, date, text, uuid);
DROP FUNCTION IF EXISTS public.ga_store_tax_apply_relocation(uuid, text, uuid, date, uuid, text);
DROP FUNCTION IF EXISTS public.ga_store_tax_apply_history(uuid, text, text, date, uuid);
DROP FUNCTION IF EXISTS public.ga_store_tax_current(uuid);
DROP FUNCTION IF EXISTS public.ga_store_tax_clean(text, text);
DROP FUNCTION IF EXISTS public.ga_ub_dissolved_json(uuid);
DROP TABLE IF EXISTS public.ga_store_tax_ids;
ALTER TABLE public.ga_utility_bills DROP CONSTRAINT IF EXISTS ga_utility_bills_dissolved_status_check;
ALTER TABLE public.ga_utility_bills DROP COLUMN IF EXISTS dissolved_check_status, DROP COLUMN IF EXISTS dissolved_check_summary, DROP COLUMN IF EXISTS dissolved_checked_at,
  DROP COLUMN IF EXISTS dissolved_ack_by, DROP COLUMN IF EXISTS dissolved_ack_at, DROP COLUMN IF EXISTS dissolved_ack_tax_id;
ALTER TABLE public.store_relocation_history DROP CONSTRAINT IF EXISTS store_relocation_history_tax_check;
ALTER TABLE public.store_relocation_history DROP COLUMN IF EXISTS old_tax_id, DROP COLUMN IF EXISTS new_tax_id;

COMMIT;
