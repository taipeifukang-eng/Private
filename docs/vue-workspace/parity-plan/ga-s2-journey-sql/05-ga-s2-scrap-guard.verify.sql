-- 05-ga-s2-scrap-guard 只讀驗證（設備報廢守門）：每列回 pass 或 fail，全部 pass 才算套用成功。只有 SELECT，沒有任何寫入。
SELECT '設備表有「不能直接改成報廢」守門觸發器' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_equipment_scrap_guard' AND tgrelid = 'public.ga_equipment'::regclass AND NOT tgisinternal) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '轉移單表有「進行中報廢單不能發起轉移」觸發器' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_asset_transfers_scrap_block' AND tgrelid = 'public.ga_asset_transfers'::regclass AND NOT tgisinternal) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '設備表有「待門市處理時不能恢復使用」與「進行中報廢單不能刪除、不能更正門市」觸發器' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_equipment_scrap_block_restore' AND tgrelid = 'public.ga_equipment'::regclass AND NOT tgisinternal)
    AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_equipment_scrap_block_delete' AND tgrelid = 'public.ga_equipment'::regclass AND NOT tgisinternal)
    AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_equipment_scrap_block_store_change' AND tgrelid = 'public.ga_equipment'::regclass AND NOT tgisinternal) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '守門函式放行沒有登入身分的呼叫（後台維護），其餘必須帶確認旗標與待確認報廢單' AS check_name,
  CASE WHEN to_regprocedure('public.ga_equipment_scrap_guard()') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_equipment_scrap_guard()'::regprocedure) LIKE '%auth.uid() IS NOT NULL%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_equipment_scrap_guard()'::regprocedure) LIKE '%app.ga_scrap_confirm%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_equipment_scrap_guard()'::regprocedure) LIKE '%PENDING_APPROVAL%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '守門函式不開放給登入者直接執行' AS check_name,
  CASE WHEN to_regprocedure('public.ga_equipment_scrap_guard()') IS NOT NULL
    AND NOT has_function_privilege('authenticated', 'public.ga_equipment_scrap_guard()', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_equipment_scrap_guard()', 'EXECUTE') THEN 'pass' ELSE 'fail' END AS result;
