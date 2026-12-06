-- 唯讀驗證 107_ga_opening_import_2000.sql（只有 SELECT）。每列 ok 應為 true。
SELECT '期初建檔匯入函式存在' AS item, to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)') IS NOT NULL AS ok
UNION ALL SELECT '函式是 107 版（2,000 列集合運算版）', COALESCE((SELECT md5(replace(prosrc,E'\r','')) = 'f02654efd316ea5161fa69dbe276a6d9' FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)')), false)
UNION ALL SELECT '上限是 2,000 列', position('c_max_rows CONSTANT integer := 2000' IN pg_get_functiondef('public.ga_ws_property_opening_import(jsonb,text,text,boolean)'::regprocedure)) > 0
UNION ALL SELECT '單列數量上限 999', position('c_max_qty CONSTANT integer := 999' IN pg_get_functiondef('public.ga_ws_property_opening_import(jsonb,text,text,boolean)'::regprocedure)) > 0
UNION ALL SELECT '仍檢查財產管理權限', position('general_affairs.property.manage' IN pg_get_functiondef('public.ga_ws_property_opening_import(jsonb,text,text,boolean)'::regprocedure)) > 0
UNION ALL SELECT '仍是整段撤回的預檢寫法（P0A01）', position('P0A01' IN pg_get_functiondef('public.ga_ws_property_opening_import(jsonb,text,text,boolean)'::regprocedure)) > 0
UNION ALL SELECT '已登入使用者可執行、匿名不行', has_function_privilege('authenticated','public.ga_ws_property_opening_import(jsonb,text,text,boolean)','EXECUTE') AND NOT has_function_privilege('anon','public.ga_ws_property_opening_import(jsonb,text,text,boolean)','EXECUTE')
UNION ALL SELECT '修改草稿函式仍在', to_regprocedure('public.ga_ws_property_register_update(uuid,jsonb,timestamp with time zone)') IS NOT NULL
UNION ALL SELECT 'ga_validate_equipment 取號呼叫仍在（沒被改壞）', position('ga_next_equipment_asset_code(NEW.category_id, NEW.purchased_at)' IN pg_get_functiondef('public.ga_validate_equipment()'::regprocedure)) > 0
UNION ALL SELECT '財產編號、設備卡號序號表仍在', to_regclass('public.ga_property_serials') IS NOT NULL AND to_regclass('public.ga_asset_code_sequences') IS NOT NULL AND to_regclass('public.ga_item_part_seq') IS NOT NULL;
