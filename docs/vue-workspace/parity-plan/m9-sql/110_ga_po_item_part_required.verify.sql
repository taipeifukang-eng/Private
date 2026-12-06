-- 唯讀驗證 110_ga_po_item_part_required.sql（只有 SELECT）。每列 ok 應為 true。
SELECT 'ga_po_items_apply 是 110 版' AS item, COALESCE((SELECT md5(replace(prosrc,E'\r','')) = '4e39e6aa6a90bb36db342dc35005a8f1' FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_items_apply(uuid,jsonb)')), false) AS ok
UNION ALL SELECT 'ga_po_make_equipment 是 110 版', COALESCE((SELECT md5(replace(prosrc,E'\r','')) = 'e0e56e3e2cbc914f979fb49bf2bbdabd' FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)')), false)
UNION ALL SELECT '入庫與直建設備都要品號（含 PART_REQUIRED）', COALESCE((SELECT position('PART_REQUIRED' IN prosrc) > 0 AND position('DIRECT_ASSET' IN prosrc) > 0 FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_items_apply(uuid,jsonb)')), false)
UNION ALL SELECT 'make_equipment 只有 service_role 可執行', NOT has_function_privilege('authenticated', 'public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)', 'EXECUTE');
