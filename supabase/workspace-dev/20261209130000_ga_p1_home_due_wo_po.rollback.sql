-- 還原 20261209130000_ga_p1_home_due_wo_po.sql（首頁摘要整合）：用備份（ga_m7m8_function_backups，鍵 ga_p1h:）把 ga_hm_counts、ga_ws_home_summary、ga_ws_home_badges 換回原樣；沒有備份就中止。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN SELECT name, definition FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1h:%' ORDER BY name LOOP
    EXECUTE r.definition;
    v_n := v_n + 1;
  END LOOP;
  IF v_n = 0 AND EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ga_hm_counts', 'ga_ws_home_summary', 'ga_ws_home_badges') AND position('GAP1H' IN prosrc) > 0) THEN
    RAISE EXCEPTION '還原中止：函式含 GAP1H 但找不到備份（ga_p1h:）';
  END IF;
END $rb$;
DELETE FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1h:%';
COMMIT;
