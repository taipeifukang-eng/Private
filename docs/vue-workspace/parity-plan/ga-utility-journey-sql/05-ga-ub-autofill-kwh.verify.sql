-- 05-ga-ub-autofill-kwh 只讀驗證（水電帳單電費度數必填、自動帶入、報表度數）：每列回 pass 或 fail，全部 pass 才算套用成功。只有 SELECT，沒有任何寫入。
SELECT '帳單儲存函式已含電費度數必填（KWH_REQUIRED）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)'::regprocedure) LIKE '%KWH_REQUIRED%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '帳單儲存函式原有規則仍在（計費期間、重複檢查、已繳確認）' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)'::regprocedure) LIKE '%PERIOD_REQUIRED%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)'::regprocedure) LIKE '%DUPLICATE_BILL%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)'::regprocedure) LIKE '%PAID_CHANGE_CONFIRM_REQUIRED%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '繳費單位下拉函式多回 tax_id' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_ub_payees()') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_ub_payees()'::regprocedure) LIKE '%''tax_id''%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '月季年報表與年度逐月函式多回度數加總與未填筆數' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_ub_report(text,integer,text)'::regprocedure) LIKE '%electricity_kwh_missing%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_ub_year_matrix(integer)'::regprocedure) LIKE '%electricity_kwh_missing%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '自動帶入函式存在、唯讀（STABLE）、SECURITY DEFINER' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_ub_autofill(jsonb,uuid)') IS NOT NULL
    AND (SELECT count(*) FROM pg_proc WHERE oid = 'public.ga_ws_ub_autofill(jsonb,uuid)'::regprocedure AND provolatile = 's' AND prosecdef) = 1 THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '自動帶入函式只開放給登入者（匿名與 PUBLIC 不能執行）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_ub_autofill(jsonb,uuid)') IS NOT NULL
    AND has_function_privilege('authenticated', 'public.ga_ws_ub_autofill(jsonb,uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_ub_autofill(jsonb,uuid)', 'EXECUTE') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '沒有新增資料表（本次只改函式）' AS check_name,
  CASE WHEN to_regclass('public.ga_ub_autofill') IS NULL THEN 'pass' ELSE 'fail' END AS result;
