-- 唯讀驗證 102_ga_stocktake.sql（只有 SELECT）。每列 ok 應為 true。
SELECT '盤點四張表存在' AS item, (SELECT count(*) = 4 FROM pg_class WHERE relname IN ('ga_stocktake_plans','ga_stocktake_units','ga_stocktake_items','ga_stocktake_events') AND relkind = 'r') AS ok
UNION ALL SELECT '盤點表都開了 RLS', (SELECT bool_and(relrowsecurity) FROM pg_class WHERE relname IN ('ga_stocktake_plans','ga_stocktake_units','ga_stocktake_items','ga_stocktake_events'))
UNION ALL SELECT '盤點表不開放 authenticated 直接存取', NOT has_table_privilege('authenticated','public.ga_stocktake_items','SELECT') AND NOT has_table_privilege('authenticated','public.ga_stocktake_plans','INSERT')
UNION ALL SELECT '同計畫同設備只一筆（唯一索引）', to_regclass('public.uq_ga_stocktake_items_plan_equipment') IS NOT NULL
UNION ALL SELECT '六個使用者端函式可被 authenticated 執行', has_function_privilege('authenticated','public.ga_ws_stocktake_create(jsonb)','EXECUTE') AND has_function_privilege('authenticated','public.ga_ws_stocktake_mark(uuid,jsonb)','EXECUTE')
  AND has_function_privilege('authenticated','public.ga_ws_stocktake_add_surplus(uuid,uuid,jsonb)','EXECUTE') AND has_function_privilege('authenticated','public.ga_ws_stocktake_unit_done(uuid,boolean,boolean)','EXECUTE')
  AND has_function_privilege('authenticated','public.ga_ws_stocktake_review(uuid,jsonb)','EXECUTE') AND has_function_privilege('authenticated','public.ga_ws_stocktake_transition(uuid,text,text,boolean)','EXECUTE')
UNION ALL SELECT '內部函式只有 service_role 可執行', NOT has_function_privilege('authenticated','public.ga_stocktake_summary(uuid)','EXECUTE') AND has_function_privilege('service_role','public.ga_stocktake_summary(uuid)','EXECUTE')
UNION ALL SELECT '匿名不能執行任何盤點函式', NOT has_function_privilege('anon','public.ga_ws_stocktake_create(jsonb)','EXECUTE')
UNION ALL SELECT '盤點權限碼 4 個', (SELECT count(*) = 4 FROM public.permissions WHERE code IN ('general_affairs.stocktake.view','general_affairs.stocktake.manage','general_affairs.stocktake.count','general_affairs.stocktake.approve') AND is_active)
UNION ALL SELECT '預設處理方式：數量差異→調整庫存、盤虧→待查', public.ga_stocktake_default_disposition('QUANTITY', false, ARRAY['MISSING']) = 'ADJUST_QTY' AND public.ga_stocktake_default_disposition('EQUIPMENT', true, ARRAY['MISSING']) = 'INVESTIGATE' AND public.ga_stocktake_default_disposition('EQUIPMENT', true, ARRAY['UNCOUNTED']) = 'NONE'
UNION ALL SELECT '既有 asset_code 取號函式仍在', to_regprocedure('public.ga_next_equipment_asset_code(uuid,date)') IS NOT NULL AND to_regclass('public.ga_asset_code_sequences') IS NOT NULL;
