-- 還原 M4（期初建檔 v3）：把 ga_ws_property_opening_import、ga_ws_import_assets 換回備份的前一版（107 版、111 版）。
-- 函式現行本文不是前一版或本版就中止。可重複還原。注意：前一版期初建檔要用舊設備分類與預設料件分類「期初建檔設備」，M8 刪除舊分類表之後就不能還原。
-- 已經用 v3 建好的卡（卡號是品類碼格式、可能是 IN_STOCK）不會被動到；舊版函式不認識 IN_STOCK 狀態與新卡號，還原後請不要再用舊版匯入。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rb$
DECLARE v text; d text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)');
  IF v IS NULL OR v NOT IN ('f02654efd316ea5161fa69dbe276a6d9', 'b7260399c35c43530ef6f19c9c25e8f2') THEN RAISE EXCEPTION 'ga_ws_property_opening_import 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'b7260399c35c43530ef6f19c9c25e8f2' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_property_opening_import(jsonb,text,text,boolean)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_property_opening_import 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_import_assets(jsonb,text,text,boolean)');
  IF v IS NULL OR v NOT IN ('bf9705a97af961975f2401f668553d35', 'c148310de2575b8a4a1bf66bed3b4555') THEN RAISE EXCEPTION 'ga_ws_import_assets 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'c148310de2575b8a4a1bf66bed3b4555' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_import_assets(jsonb,text,text,boolean)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_import_assets 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;

COMMIT;
