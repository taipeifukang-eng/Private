-- 01-ga-s2-req-reported-on 只讀驗證（需求單實際提出日）：每列回 pass 或 fail，全部 pass 才算套用成功。只有 SELECT，沒有任何寫入。
SELECT 'ga_service_requests 有 reported_on（DATE）' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_service_requests' AND column_name = 'reported_on' AND data_type = 'date') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT 'reported_on 是 NOT NULL 且有預設值（今天台北）' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_service_requests' AND column_name = 'reported_on' AND is_nullable = 'NO' AND column_default IS NOT NULL) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '所有舊單都已回填（沒有空值）' AS check_name,
  CASE WHEN to_regclass('public.ga_service_requests') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_service_requests WHERE reported_on IS NULL) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '60 天以前建立的舊單，提出日都等於建單當天（台北），沒有被改成套用當天' AS check_name,
  CASE WHEN NOT EXISTS (SELECT 1 FROM public.ga_service_requests WHERE reported_on <> (created_at AT TIME ZONE 'Asia/Taipei')::date AND created_at < now() - interval '61 days') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '列表排序索引存在' AS check_name,
  CASE WHEN to_regclass('public.idx_ga_service_requests_reported') IS NOT NULL THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT 'ga_ws_req_create 已含實際提出日規則（REPORTED_ON_FUTURE、REPORTED_ON_TOO_OLD）且保留防重送' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_req_create(jsonb,text)') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_req_create(jsonb,text)'::regprocedure) LIKE '%REPORTED_ON_FUTURE%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_req_create(jsonb,text)'::regprocedure) LIKE '%REPORTED_ON_TOO_OLD%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_req_create(jsonb,text)'::regprocedure) LIKE '%ga_req_create:%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT 'ga_ws_req_create 只開放給登入者（匿名不能執行）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_req_create(jsonb,text)') IS NOT NULL
    AND has_function_privilege('authenticated', 'public.ga_ws_req_create(jsonb,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.ga_ws_req_create(jsonb,text)', 'EXECUTE') THEN 'pass' ELSE 'fail' END AS result;
