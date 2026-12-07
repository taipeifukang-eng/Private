-- 還原「總務整併第二批審查修正」（DEV 20261207155000_ga_b2_review_fixes.sql／正式區 117b）：
-- 刪掉 ga_equipment 的兩條設施政策與 4 個判斷函式、索引，並把被改的函式換回備份（ga_m7m8_function_backups 鍵 ga_b2f:<簽章>）的前一版。
-- 找不到備份的函式就中止、不改任何東西。可重複還原（備份用完才刪，第二次還原會因備份不在而略過函式、只做其餘清理）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS ga_equipment_facility_read ON public.ga_equipment;
DROP POLICY IF EXISTS ga_equipment_facility_update ON public.ga_equipment;

DO $rb$
DECLARE r record;
BEGIN
  FOR r IN SELECT name, definition FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_b2f:%' ORDER BY name LOOP
    EXECUTE r.definition;
  END LOOP;
END $rb$;

DROP FUNCTION IF EXISTS public.ga_equipment_facility_rls(uuid, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_equipment_manage_ok(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_ws_facility_ok(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.ga_part_is_facility(uuid);
DROP INDEX IF EXISTS public.idx_ga_equipment_asset_code_prefix;
DELETE FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_b2f:%';

COMMIT;
