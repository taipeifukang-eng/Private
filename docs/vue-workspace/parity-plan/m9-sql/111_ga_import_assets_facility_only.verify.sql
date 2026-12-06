-- 唯讀驗證 111_ga_import_assets_facility_only.sql（只有 SELECT）。每列 ok 應為 true。
SELECT '匯入函式存在' AS item, to_regprocedure('public.ga_ws_import_assets(jsonb,text,text,boolean)') IS NOT NULL AS ok
UNION ALL SELECT '函式是 111 版', COALESCE((SELECT md5(replace(prosrc,E'\r','')) = 'bf9705a97af961975f2401f668553d35' FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_import_assets(jsonb,text,text,boolean)')), false)
UNION ALL SELECT '設備列會報「請改用期初建檔匯入」', position('設備請改用期初建檔匯入' IN pg_get_functiondef('public.ga_ws_import_assets(jsonb,text,text,boolean)'::regprocedure)) > 0
UNION ALL SELECT '仍檢查設施管理權限', position('general_affairs.facility.manage' IN pg_get_functiondef('public.ga_ws_import_assets(jsonb,text,text,boolean)'::regprocedure)) > 0
UNION ALL SELECT '已登入使用者可執行、匿名不行', has_function_privilege('authenticated','public.ga_ws_import_assets(jsonb,text,text,boolean)','EXECUTE') AND NOT has_function_privilege('anon','public.ga_ws_import_assets(jsonb,text,text,boolean)','EXECUTE')
UNION ALL SELECT '匯入批次表仍在', to_regclass('public.ga_asset_import_batches') IS NOT NULL;
