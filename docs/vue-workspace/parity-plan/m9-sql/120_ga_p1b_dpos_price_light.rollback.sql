-- 還原正式區補丁 120_ga_p1b_dpos_price_light（對應 DEV 20261208110000_ga_p1b_dpos_price_light.rollback.sql）：6 個函式換回備份 ga_p1b:<簽章>；刪新函式與索引；歷史價筆數設定改回 5（只動沒被改過的）；dpos_code 欄位沒有資料才刪。
-- 把 6 個被替換的函式換回備份（ga_m7m8_function_backups 鍵 ga_p1b:<簽章>）的前一版；刪掉新函式與索引、檢查條件；
-- 歷史價筆數設定值若還是「沒被人改過的 3」就改回 5；ga_parts.dpos_code 欄位「沒有任何資料才刪」，已有資料就保留欄位（只印提示，避免遺失使用者填的貨號）。
-- 找不到備份就中止、不改任何東西。可重複還原（備份用完才刪，第二次還原會略過函式、只做其餘清理）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rb$
DECLARE r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1b:%')
     AND to_regprocedure('public.ga_pay_po_light_map(uuid[],numeric)') IS NOT NULL THEN
    RAISE EXCEPTION '找不到 ga_p1b 的函式備份，無法還原，已中止';
  END IF;
  FOR r IN SELECT name, definition FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1b:%' ORDER BY name LOOP
    EXECUTE r.definition;
  END LOOP;
END $rb$;

DROP FUNCTION IF EXISTS public.ga_ws_po_pay_light(uuid);
DROP FUNCTION IF EXISTS public.ga_pay_po_light_map(uuid[], numeric);
DROP FUNCTION IF EXISTS public.ga_ws_part_dpos_dup(text, uuid);
DROP INDEX IF EXISTS public.idx_ga_parts_dpos_code;

UPDATE public.ga_workflow_settings SET value_num = 5
 WHERE key = 'po_price_history_limit' AND value_num = 3 AND updated_by IS NULL
   AND NOT EXISTS (SELECT 1 FROM public.ga_workflow_setting_events e WHERE e.setting_key = 'po_price_history_limit');

DO $c$
BEGIN
  ALTER TABLE public.ga_parts DROP CONSTRAINT IF EXISTS ga_parts_dpos_code_check;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'dpos_code') THEN
    IF EXISTS (SELECT 1 FROM public.ga_parts WHERE dpos_code IS NOT NULL) THEN
      RAISE NOTICE 'ga_parts.dpos_code 已有資料，保留欄位不刪（只拿掉檢查條件與索引）';
    ELSE
      ALTER TABLE public.ga_parts DROP COLUMN dpos_code;
    END IF;
  END IF;
END $c$;

DELETE FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1b:%';

COMMIT;
