-- 01-ga-vendor-registry 只讀驗證（廠商統編官方查核）：每列回 pass 或 fail，全部 pass 才算套用成功。只有 SELECT，沒有任何寫入。
SELECT '廠商資料表有 8 個查核欄位' AS check_name,
  CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_vendors'
             AND column_name IN ('registry_status', 'registry_checked_at', 'registry_source', 'registry_name', 'registry_address', 'registry_hq_tax_id', 'registry_hq_name', 'registry_status_desc')) = 8 THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '守門觸發器存在（登入者不能直接寫查核欄位）' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ga_vendors'::regclass AND tgname = 'trg_ga_vendors_zz_registry_guard' AND NOT tgisinternal) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '寫入查核結果函式只開放 service_role（登入者與匿名不能執行）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_vendor_registry_apply(uuid,jsonb,text)') IS NOT NULL
    AND has_function_privilege('service_role', 'public.ga_vendor_registry_apply(uuid,jsonb,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.ga_vendor_registry_apply(uuid,jsonb,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_vendor_registry_apply(uuid,jsonb,text)', 'EXECUTE') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '廠商儲存函式已改為檢查碼錯誤擋下（TAX_CHECKSUM_INVALID），原有統編唯一規則仍在' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)'::regprocedure) LIKE '%TAX_CHECKSUM_INVALID%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)'::regprocedure) LIKE '%TAX_ID_DUPLICATE%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)'::regprocedure) NOT LIKE '%registry_%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '廠商 JSON 含查核欄位（精簡版只有 registry_status、registry_checked_at）' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_vd_json(public.ga_vendors,boolean)'::regprocedure) LIKE '%''registry_status''%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_vd_json(public.ga_vendors,boolean)'::regprocedure) LIKE '%''registry_name''%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '廠商列表函式每列多 registry_status' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_vendor_list(jsonb,integer,integer)'::regprocedure) LIKE '%''registry_status''%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '買受人公司儲存函式已加統編檢查碼擋下' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)'::regprocedure) LIKE '%TAX_CHECKSUM_INVALID%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '查核欄位合法值檢查條件存在（ga_vendors_registry_check）' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_vendors_registry_check' AND conrelid = 'public.ga_vendors'::regclass) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '寫入查核結果函式是 SECURITY DEFINER 且固定 search_path' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.ga_vendor_registry_apply(uuid,jsonb,text)'::regprocedure AND prosecdef AND COALESCE(array_to_string(proconfig, ','), '') LIKE '%search_path%') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '廠商儲存函式保留既有銀行欄位處理（bank_name）' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)'::regprocedure) LIKE '%bank_name%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '廠商 JSON 保留既有銀行欄位（bank_account_name）' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_vd_json(public.ga_vendors,boolean)'::regprocedure) LIKE '%bank_account_name%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '買受人公司儲存函式保留既有啟用中統編重複規則（DUPLICATE_TAX_ID）' AS check_name,
  CASE WHEN (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)'::regprocedure) LIKE '%DUPLICATE_TAX_ID%' THEN 'pass' ELSE 'fail' END AS result;
