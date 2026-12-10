-- DEV 還原（對應正式區 128 rollback）。還原補丁 128：把期初建檔匯入的貼標待辦規則換回「標籤規格 NONE 或沒有門市 → COMPLETED」。
-- 用反向字串替換（新片段恰好一處才換回），所以即使 128 之後又套了含同規則的新版函式也能還原；已是舊規則 → 不動（可重複還原）。
-- 還原後清掉備份 ga_b2_128:<簽章>。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rb$
DECLARE
  v_oid oid := to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)');
  v_def text;
  v_old constant text := $o$onboarding = CASE WHEN c.label_spec = 'NONE' OR o.store_id IS NULL THEN 'COMPLETED' ELSE 'NEEDS_EQUIPMENT_PHOTO' END$o$;
  v_new constant text := $n$onboarding = CASE WHEN c.label_spec = 'NONE' THEN 'COMPLETED' WHEN o.holder = 'WAREHOUSE' OR o.store_id IS NOT NULL THEN 'NEEDS_EQUIPMENT_PHOTO' ELSE 'COMPLETED' END$n$;
  n_old integer; n_new integer;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'ga_ws_property_opening_import 不存在，無法還原';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  n_old := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  n_new := (length(v_def) - length(replace(v_def, v_new, ''))) / length(v_new);
  IF n_old = 1 AND n_new = 0 THEN
    RAISE NOTICE '已是舊規則，不動';
  ELSIF n_new = 1 AND n_old = 0 THEN
    EXECUTE replace(v_def, v_new, v_old);
  ELSE
    RAISE EXCEPTION '函式本文不是預期版本（舊片段 % 處、新片段 % 處），已中止、未改任何東西', n_old, n_new;
  END IF;
END $rb$;

DELETE FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2_128:ga_ws_property_opening_import(jsonb,text,text,boolean)';

COMMIT;
