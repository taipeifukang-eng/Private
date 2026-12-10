-- 唯讀驗證 119_ga_p1a_cost_mask.sql（只有 SELECT）。共 17 列，每列 ok 應為 true。套用後請立即執行（第 4 列比對的是「套用當下」的授權名單，日後使用者手動多勾的角色會讓它變 false，屬正常）。
SELECT '1 權限 general_affairs.asset_cost.view 存在且啟用' AS item,
       EXISTS (SELECT 1 FROM public.permissions WHERE code = 'general_affairs.asset_cost.view' AND module = 'general_affairs' AND feature = 'asset_cost' AND action = 'view' AND is_active) AS ok
UNION ALL SELECT '2 admin 角色已授權', EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id JOIN public.permissions p ON p.id = rp.permission_id WHERE r.code = 'admin' AND p.code = 'general_affairs.asset_cost.view' AND rp.is_allowed)
UNION ALL SELECT '3 持有 equipment.manage 或 property.manage 的角色都已授權', NOT EXISTS (
  SELECT 1 FROM public.roles r WHERE EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id AND rp.is_allowed AND p.code IN ('general_affairs.equipment.manage', 'general_affairs.property.manage'))
    AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id AND rp.is_allowed AND p.code = 'general_affairs.asset_cost.view'))
UNION ALL SELECT '4 沒有只有 view 的角色被誤授權（授權名單只有 admin 與 manage 角色）', NOT EXISTS (
  SELECT 1 FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id JOIN public.permissions p ON p.id = rp.permission_id
   WHERE p.code = 'general_affairs.asset_cost.view' AND rp.is_allowed AND r.code <> 'admin'
     AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp2 JOIN public.permissions p2 ON p2.id = rp2.permission_id WHERE rp2.role_id = r.id AND rp2.is_allowed AND p2.code IN ('general_affairs.equipment.manage', 'general_affairs.property.manage')))
UNION ALL SELECT '5 authenticated 讀不到 purchase_amount', NOT has_column_privilege('authenticated', 'public.ga_equipment', 'purchase_amount', 'SELECT')
UNION ALL SELECT '6 authenticated 讀不到 acquisition_amount_gross', NOT has_column_privilege('authenticated', 'public.ga_equipment', 'acquisition_amount_gross', 'SELECT')
UNION ALL SELECT '7 authenticated 讀不到 acquisition_amount_net', NOT has_column_privilege('authenticated', 'public.ga_equipment', 'acquisition_amount_net', 'SELECT')
UNION ALL SELECT '8 anon 三個金額欄都讀不到', NOT has_column_privilege('anon', 'public.ga_equipment', 'purchase_amount', 'SELECT') AND NOT has_column_privilege('anon', 'public.ga_equipment', 'acquisition_amount_gross', 'SELECT') AND NOT has_column_privilege('anon', 'public.ga_equipment', 'acquisition_amount_net', 'SELECT')
UNION ALL SELECT '9 authenticated 沒有整表 SELECT（改為逐欄）', NOT has_table_privilege('authenticated', 'public.ga_equipment', 'SELECT')
UNION ALL SELECT '10 authenticated 其餘欄位全部可讀（沒有漏授權）', NOT EXISTS (
  SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.ga_equipment'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname NOT IN ('purchase_amount', 'acquisition_amount_gross', 'acquisition_amount_net') AND NOT has_column_privilege('authenticated', 'public.ga_equipment', a.attname, 'SELECT'))
UNION ALL SELECT '11 service_role 整表仍可讀', has_table_privilege('service_role', 'public.ga_equipment', 'SELECT')
UNION ALL SELECT '12 authenticated 仍可寫金額欄（寫入授權沒被動到）', has_column_privilege('authenticated', 'public.ga_equipment', 'purchase_amount', 'UPDATE')
UNION ALL SELECT '13 ga_ws_equipment_cost 存在、anon 不可執行、authenticated 可執行', to_regprocedure('public.ga_ws_equipment_cost(uuid[])') IS NOT NULL
   AND NOT has_function_privilege('anon', 'public.ga_ws_equipment_cost(uuid[])', 'EXECUTE') AND has_function_privilege('authenticated', 'public.ga_ws_equipment_cost(uuid[])', 'EXECUTE')
UNION ALL SELECT '14 ga_can_see_asset_cost 存在、anon 不可執行', to_regprocedure('public.ga_can_see_asset_cost()') IS NOT NULL AND NOT has_function_privilege('anon', 'public.ga_can_see_asset_cost()', 'EXECUTE')
UNION ALL SELECT '15 ga_equipment_sync_select_grants 存在、authenticated 不可執行', to_regprocedure('public.ga_equipment_sync_select_grants()') IS NOT NULL AND NOT has_function_privilege('authenticated', 'public.ga_equipment_sync_select_grants()', 'EXECUTE')
UNION ALL SELECT '16 ga_ws_req_issuable_cards 的 price_gross 受權限控制', EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ga_ws_req_issuable_cards' AND position('ga_can_see_asset_cost' IN p.prosrc) > 0 AND position('''price_gross'', o.acquisition_amount_gross, ''location_id''' IN p.prosrc) = 0)
UNION ALL SELECT '17 ga_po_dispatch_data 的 purchase_amount 受權限控制', EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_dispatch_data(uuid)') AND position('ga_can_see_asset_cost' IN p.prosrc) > 0 AND position('''purchase_amount'', e.purchase_amount) ORDER BY' IN p.prosrc) = 0);
