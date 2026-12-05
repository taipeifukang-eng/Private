-- 唯讀驗證 105_ga_property_none_void.sql（只有 SELECT）。每列 ok 應為 true。
SELECT '改判斷函式存在' AS item, to_regprocedure('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)') IS NOT NULL AS ok
UNION ALL SELECT '改判斷函式是 105 版', COALESCE((SELECT md5(replace(prosrc,E'\r','')) = 'b46606ae6719dfdf39dbe20957a6cd39' FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)')), false)
UNION ALL SELECT '不編號時作廢舊號的邏輯在', position('v_void := ' IN pg_get_functiondef('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)'::regprocedure)) > 0
UNION ALL SELECT '已確認仍擋下', position('CONFIRMED_LOCKED' IN pg_get_functiondef('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)'::regprocedure)) > 0
UNION ALL SELECT '已登入使用者可執行、匿名不行', has_function_privilege('authenticated','public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)','EXECUTE') AND NOT has_function_privilege('anon','public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)','EXECUTE')
UNION ALL SELECT '沒有「建檔確認前、不編號卻有編號」的件', NOT EXISTS (SELECT 1 FROM public.ga_equipment WHERE deleted_at IS NULL AND registration_status = 'DRAFT' AND property_type = 'NONE' AND property_no IS NOT NULL)
UNION ALL SELECT 'ga_validate_equipment 取號呼叫仍在（沒被改壞）', position('ga_next_equipment_asset_code(NEW.category_id, NEW.purchased_at)' IN pg_get_functiondef('public.ga_validate_equipment()'::regprocedure)) > 0;
