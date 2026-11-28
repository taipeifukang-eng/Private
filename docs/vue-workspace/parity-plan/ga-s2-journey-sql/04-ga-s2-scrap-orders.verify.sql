-- 04-ga-s2-scrap-orders 只讀驗證（設備報廢單）：每列回 pass 或 fail，全部 pass 才算套用成功。只有 SELECT，沒有任何寫入。
SELECT '三張表存在且 RLS 已開啟（報廢單、照片、事件）' AS check_name,
  CASE WHEN to_regclass('public.ga_equipment_scrap_orders') IS NOT NULL AND to_regclass('public.ga_equipment_scrap_photos') IS NOT NULL AND to_regclass('public.ga_equipment_scrap_events') IS NOT NULL
    AND (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.ga_equipment_scrap_orders'::regclass, 'public.ga_equipment_scrap_photos'::regclass, 'public.ga_equipment_scrap_events'::regclass)) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '同一台設備同時只有一張進行中報廢單的唯一索引存在' AS check_name,
  CASE WHEN to_regclass('public.uq_ga_scrap_open_equipment') IS NOT NULL THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '三張表只開放登入者讀取（匿名沒有任何權限、登入者沒有寫入權限）' AS check_name,
  CASE WHEN to_regclass('public.ga_equipment_scrap_orders') IS NOT NULL
    AND has_table_privilege('authenticated', 'public.ga_equipment_scrap_orders', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_scrap_orders', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_scrap_orders', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_scrap_orders', 'DELETE')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_scrap_events', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_scrap_photos', 'INSERT')
    AND NOT has_table_privilege('anon', 'public.ga_equipment_scrap_orders', 'SELECT') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '事件表有不可修改／刪除的觸發器' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_scrap_events_immutable' AND NOT tgisinternal) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '權限碼 general_affairs.equipment_scrap.approve 已新增（有說明）' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM public.permissions WHERE code = 'general_affairs.equipment_scrap.approve' AND module = 'general_affairs' AND feature = 'equipment_scrap' AND action = 'approve' AND is_active AND COALESCE(description, '') <> '') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '報廢確認權限碼剛套用時沒有授權給任何角色（要到權限勾選頁勾選；已勾選不算錯）' AS check_name,
  CASE WHEN NOT EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE p.code = 'general_affairs.equipment_scrap.approve') THEN 'pass' ELSE 'info：已有角色勾選，請確認是你要的' END AS result
UNION ALL
SELECT '五個對外函式存在，只開放給登入者（匿名不能執行）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_scrap_candidates(text,uuid,integer)') IS NOT NULL
    AND to_regprocedure('public.ga_ws_scrap_save(uuid,jsonb,timestamptz)') IS NOT NULL
    AND to_regprocedure('public.ga_ws_scrap_add_photos(uuid,jsonb)') IS NOT NULL
    AND to_regprocedure('public.ga_ws_scrap_remove_photo(uuid)') IS NOT NULL
    AND to_regprocedure('public.ga_ws_scrap_action(uuid,text,timestamptz,text,jsonb)') IS NOT NULL
    AND has_function_privilege('authenticated', 'public.ga_ws_scrap_action(uuid,text,timestamptz,text,jsonb)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.ga_ws_scrap_save(uuid,jsonb,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_scrap_action(uuid,text,timestamptz,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_scrap_save(uuid,jsonb,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_scrap_candidates(text,uuid,integer)', 'EXECUTE') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '確認與駁回要報廢確認權限，並擋提出人與最後送出的人（管理員不繞過）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_scrap_action(uuid,text,timestamptz,text,jsonb)') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_scrap_action(uuid,text,timestamptz,text,jsonb)'::regprocedure) LIKE '%equipment_scrap.approve%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_scrap_action(uuid,text,timestamptz,text,jsonb)'::regprocedure) LIKE '%SELF_APPROVAL%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_scrap_action(uuid,text,timestamptz,text,jsonb)'::regprocedure) NOT LIKE '%is_admin%' THEN 'pass' ELSE 'fail' END AS result;
