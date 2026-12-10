-- DEV 遷移（對應正式區 m9-sql/128_ga_b2_opening_label_todo.sql）。補丁 128：期初建檔匯入（ga_ws_property_opening_import）的倉庫卡也要出貼標待辦（2026-12-10 使用者決定，推翻 D17 補充「期初倉庫卡不出待辦」）。
-- 規則（onboarding 初始狀態）：標籤規格 NONE → COMPLETED；保管在庫存位置（holder = 'WAREHOUSE'）→ NEEDS_EQUIPMENT_PHOTO；有門市 → NEEDS_EQUIPMENT_PHOTO；其餘（總部使用單位、無門市也非倉庫）→ COMPLETED。
-- 做法：字串替換，不整支重寫函式。讀 pg_get_functiondef，舊片段必須恰好出現一次才替換；新片段已存在 → 不動（可重複執行）；兩者都不是 → 中止、不改任何東西。
-- 前置：115（期初建檔 v3）已套用。與 120 的關係：115 版與 120 版的函式都含這一段，所以可在 120 之前或之後套用。
--   若在 128 之後才套 120，120 必須已改成含同樣規則（否則 120 會把 128 蓋回舊規則；120 的 md5 守衛也會因函式本文不同而中止）——由下一階段處理。
-- 備份：替換前把原函式定義存進 ga_m7m8_function_backups（鍵 ga_b2_128:<簽章>，已有備份保留最初那份）。還原用反向字串替換（見 .rollback.sql）。
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;

DO $patch$
DECLARE
  v_oid oid := to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)');
  v_def text;
  v_old constant text := $o$onboarding = CASE WHEN c.label_spec = 'NONE' OR o.store_id IS NULL THEN 'COMPLETED' ELSE 'NEEDS_EQUIPMENT_PHOTO' END$o$;
  v_new constant text := $n$onboarding = CASE WHEN c.label_spec = 'NONE' THEN 'COMPLETED' WHEN o.holder = 'WAREHOUSE' OR o.store_id IS NOT NULL THEN 'NEEDS_EQUIPMENT_PHOTO' ELSE 'COMPLETED' END$n$;
  n_old integer; n_new integer;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: ga_ws_property_opening_import 不存在（需先套用 115）';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  n_old := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  n_new := (length(v_def) - length(replace(v_def, v_new, ''))) / length(v_new);
  IF n_new = 1 AND n_old = 0 THEN
    RAISE NOTICE '128 已套用過，不動';
    RETURN;
  END IF;
  IF n_old <> 1 OR n_new <> 0 THEN
    RAISE EXCEPTION '函式本文不是預期的 115／120 版本（舊片段 % 處、新片段 % 處，應為 1 與 0），已中止、未改任何東西', n_old, n_new;
  END IF;
  INSERT INTO public.ga_m7m8_function_backups (name, definition)
  VALUES ('ga_b2_128:ga_ws_property_opening_import(jsonb,text,text,boolean)', v_def)
  ON CONFLICT (name) DO NOTHING;
  EXECUTE replace(v_def, v_old, v_new);
END $patch$;

COMMIT;
