-- 唯讀驗證 101_ga_property_register.sql（只有 SELECT）。每列 ok 應為 true。
SELECT '匯入批次表存在且開了 RLS' AS item, COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.ga_property_import_batches')), false) AS ok
UNION ALL SELECT '匯入批次防重複唯一鍵', EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_property_import_batches_key')
UNION ALL SELECT '預設料件分類「期初建檔設備」存在', EXISTS (SELECT 1 FROM public.ga_part_categories WHERE code = 'OPENING-EQUIP' AND deleted_at IS NULL)
UNION ALL SELECT '期初建檔匯入函式存在', to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)') IS NOT NULL
UNION ALL SELECT '草稿修改函式存在', to_regprocedure('public.ga_ws_property_register_update(uuid,jsonb,timestamptz)') IS NOT NULL
UNION ALL SELECT '已登入使用者可執行匯入函式、匿名不行', has_function_privilege('authenticated','public.ga_ws_property_opening_import(jsonb,text,text,boolean)','EXECUTE') AND NOT has_function_privilege('anon','public.ga_ws_property_opening_import(jsonb,text,text,boolean)','EXECUTE')
UNION ALL SELECT '已登入使用者可執行草稿修改函式、匿名不行', has_function_privilege('authenticated','public.ga_ws_property_register_update(uuid,jsonb,timestamptz)','EXECUTE') AND NOT has_function_privilege('anon','public.ga_ws_property_register_update(uuid,jsonb,timestamptz)','EXECUTE')
UNION ALL SELECT '匯入函式驗權限（財產管理）', position('general_affairs.property.manage' IN pg_get_functiondef('public.ga_ws_property_opening_import(jsonb,text,text,boolean)'::regprocedure)) > 0
UNION ALL SELECT 'ga_validate_equipment 取號呼叫仍在（沒被改壞）', position('ga_next_equipment_asset_code(NEW.category_id, NEW.purchased_at)' IN pg_get_functiondef('public.ga_validate_equipment()'::regprocedure)) > 0
UNION ALL SELECT '既有 asset_code 取號函式與序號表仍在', to_regprocedure('public.ga_next_equipment_asset_code(uuid,date)') IS NOT NULL AND to_regclass('public.ga_asset_code_sequences') IS NOT NULL;
