-- 還原 M3（需求單選卡出庫）：把 ga_ws_req_stock_issue、ga_ws_wo_issue_part 換回備份的前一版，刪除新函式與兩張出庫單表。
-- 已有出庫單或 CARD_ISSUED 事件就中止，不刪任何資料；函式現行本文不是前一版或本版也中止。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rbpre$
BEGIN
  IF to_regclass('public.ga_card_issues') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ga_card_issues) THEN RAISE EXCEPTION '已有選卡出庫單，不能還原 114，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_asset_events WHERE event_type = 'CARD_ISSUED') THEN RAISE EXCEPTION '已有卡出庫事件，不能還原 114，已中止'; END IF;
END $rbpre$;

DO $rb$
DECLARE v text; d text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_req_stock_issue(uuid,uuid,uuid,numeric,text,text,text,text,text)');
  IF v IS NULL OR v NOT IN ('398f5f8d27af744a3c6cc030ad7d1f98', '2b8d7aa438df2761c49b36867969febf') THEN RAISE EXCEPTION 'ga_ws_req_stock_issue 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '2b8d7aa438df2761c49b36867969febf' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_req_stock_issue(uuid,uuid,uuid,numeric,text,text,text,text,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_req_stock_issue 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_wo_issue_part(uuid,uuid,uuid,numeric,text,text,text,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('b8d25b6c6634ffe22e795b6d52f835d3', 'c658c590cf0e43219c7e5bfa3ac15d87') THEN RAISE EXCEPTION 'ga_ws_wo_issue_part 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'c658c590cf0e43219c7e5bfa3ac15d87' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_wo_issue_part(uuid,uuid,uuid,numeric,text,text,text,text,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_wo_issue_part 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;

DROP FUNCTION IF EXISTS public.ga_ws_req_card_issue(uuid, jsonb, text, text, text);
DROP FUNCTION IF EXISTS public.ga_ws_req_issue_pools(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_ws_req_issuable_cards(uuid, uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.ga_part_is_card_only(uuid);
DROP FUNCTION IF EXISTS public.ga_next_card_issue_no();
DROP TABLE IF EXISTS public.ga_card_issue_items;
DROP TABLE IF EXISTS public.ga_card_issues;

COMMIT;
