-- 02-ga-s2-po-ordered-on 只讀驗證（採購單實際下訂日）：每列回 pass 或 fail，全部 pass 才算套用成功。只有 SELECT，沒有任何寫入。
SELECT 'ga_purchase_orders 有 ordered_on（DATE，可空）' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_purchase_orders' AND column_name = 'ordered_on' AND data_type = 'date' AND is_nullable = 'YES') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '已下訂的舊單都已回填 ordered_on' AS check_name,
  CASE WHEN to_regclass('public.ga_purchase_orders') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders WHERE ordered_at IS NOT NULL AND ordered_on IS NULL) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '下訂時自動寫 ordered_on 的觸發器存在' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_purchase_orders_ordered_on' AND tgrelid = 'public.ga_purchase_orders'::regclass AND NOT tgisinternal) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT 'ga_ws_po_place_order 存在，只開放給登入者（匿名不能執行）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_po_place_order(uuid,timestamp with time zone,date,text)') IS NOT NULL
    AND has_function_privilege('authenticated', 'public.ga_ws_po_place_order(uuid,timestamp with time zone,date,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_po_place_order(uuid,timestamp with time zone,date,text)', 'EXECUTE') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT 'ga_ws_po_receive 到貨日檢查已改用 ordered_on，且保留 DATE_BEFORE_ORDER 與 GAIB1-S3 加掛' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_po_receive(uuid,jsonb,jsonb,text)'::regprocedure) LIKE '%v_po.ordered_on%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_po_receive(uuid,jsonb,jsonb,text)'::regprocedure) LIKE '%DATE_BEFORE_ORDER%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_po_receive(uuid,jsonb,jsonb,text)'::regprocedure) LIKE '%GAIB1-S3%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT 'ga_ws_po_price_history 下訂日取 ordered_on 並回傳 backfilled' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_po_price_history(uuid,integer)') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_po_price_history(uuid,integer)'::regprocedure) LIKE '%o.ordered_on%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_po_price_history(uuid,integer)'::regprocedure) LIKE '%backfilled%' THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '沒有被改動的既有函式（ga_ws_po_action、ga_po_data、ga_ws_po_list）仍在' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_po_action(uuid,text,timestamp with time zone,text)') IS NOT NULL AND to_regprocedure('public.ga_po_data(uuid)') IS NOT NULL AND to_regprocedure('public.ga_ws_po_list(jsonb,integer,integer)') IS NOT NULL THEN 'pass' ELSE 'fail' END AS result;
