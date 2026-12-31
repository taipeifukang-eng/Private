-- 唯讀預檢（補丁 185，只有 SELECT）：1A 前置齊全（前四欄 true）；本補丁尚未套用（already_applied 應為 0）。
-- in_scope_found／excluded_found 是正式區找得到的門市數（應為 46、3）；missing_codes 是找不到的代碼。
WITH w(code) AS (SELECT unnest(ARRAY['0002','0003','0004','0005B','0007','0008','0009B','0010','0012','0014','0015B','0017','0018','0019','0020','0021','0022B','0023B','0024B','0025','0026B','0027','0028B','0029B','0030','0031B','0032','0033B','0034','0035','0036','0037B','0038','0039','0040','0041B','0042','0043','0044B','0045','0047','0048','0050','0051','0052','0053','0011','0046','0049']))
SELECT to_regclass('public.inventory_rotation_sessions') IS NOT NULL AS has_1a_tables,
       to_regprocedure('public.workspace_inv_rotation_need_self(uuid,uuid,text)') IS NOT NULL AS has_1a_functions,
       EXISTS (SELECT 1 FROM public.permissions WHERE code = 'inventory.rotation.kpi_manage') AS has_1a_permissions,
       to_regclass('public.stores') IS NOT NULL AS has_stores,
       (SELECT count(*) FROM public.permissions WHERE code = 'inventory.rotation.import')
         + (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('inventory_rotation_stock', 'inventory_rotation_cycles', 'inventory_rotation_imports')) AS already_applied,
       (SELECT count(*) FROM public.stores WHERE store_code IN ('0002','0003','0004','0005B','0007','0008','0009B','0010','0012','0014','0015B','0017','0018','0019','0020','0021','0022B','0023B','0024B','0025','0026B','0027','0028B','0029B','0030','0031B','0032','0033B','0034','0035','0036','0037B','0038','0039','0040','0041B','0042','0043','0044B','0045','0047','0048','0050','0051','0052','0053')) AS in_scope_found,
       (SELECT count(*) FROM public.stores WHERE store_code IN ('0011','0046','0049')) AS excluded_found,
       (SELECT string_agg(w.code, ',' ORDER BY w.code) FROM w WHERE NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.store_code = w.code)) AS missing_codes;
