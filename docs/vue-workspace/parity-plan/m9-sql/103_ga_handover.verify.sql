-- 唯讀驗證 103_ga_handover.sql（只有 SELECT）。每列 ok 應為 true。
SELECT '8 張新表都存在' AS item, (SELECT count(*) = 8 FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN
  ('ga_handover_orders','ga_handover_items','ga_custody_handovers','ga_custody_handover_items','ga_custody_holdings','ga_custody_holding_items','ga_handover_events','ga_custody_events')) AS ok
UNION ALL SELECT '新表都開了 RLS 且 authenticated 沒有直接權限', (SELECT bool_and(relrowsecurity) FROM pg_class WHERE relname IN
  ('ga_handover_orders','ga_handover_items','ga_custody_handovers','ga_custody_handover_items','ga_custody_holdings','ga_custody_holding_items','ga_handover_events','ga_custody_events'))
  AND NOT has_table_privilege('authenticated', 'public.ga_handover_orders', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.ga_custody_holdings', 'SELECT')
UNION ALL SELECT '11 個交接函式存在', (SELECT count(*) = 11 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN
  ('ga_ws_handover_create','ga_ws_handover_check','ga_ws_handover_sign','ga_ws_handover_close','ga_ws_handover_cancel','ga_ws_custody_handover_create','ga_ws_custody_handover_update','ga_ws_custody_handover_sign','ga_ws_custody_handover_close','ga_ws_custody_handover_cancel','ga_ws_custody_holding_transfer'))
UNION ALL SELECT '使用者函式 anon 不可執行、authenticated 可執行', NOT has_function_privilege('anon', 'public.ga_ws_handover_sign(uuid,text)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.ga_ws_handover_sign(uuid,text)', 'EXECUTE')
UNION ALL SELECT '內部函式 authenticated 不可執行', NOT has_function_privilege('authenticated', 'public.ga_handover_user_can_sign(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.ga_handover_log(text,uuid,text,uuid,text,jsonb)', 'EXECUTE')
UNION ALL SELECT '同門市只能有一張進行中的店長交接單（唯一索引）', to_regclass('public.uq_ga_handover_orders_open_store') IS NOT NULL
UNION ALL SELECT '同一人只能有一張進行中的設備交接單（唯一索引）', to_regclass('public.uq_ga_custody_handovers_open_employee') IS NOT NULL
UNION ALL SELECT '歷程與保管人事件不可修改刪除（觸發器）', (SELECT count(*) = 2 FROM pg_trigger WHERE tgname IN ('trg_ga_handover_events_immutable','trg_ga_custody_events_immutable') AND NOT tgisinternal)
UNION ALL SELECT '保管人檢視含 GA_HOLDING', position('GA_HOLDING' IN pg_get_viewdef('public.ga_equipment_custody_v'::regclass)) > 0
UNION ALL SELECT '保管人檢視仍只給 service_role', has_table_privilege('service_role', 'public.ga_equipment_custody_v', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.ga_equipment_custody_v', 'SELECT')
UNION ALL SELECT '簽名格式檢查（只收圖片 data URL）', public.ga_handover_signature_ok('data:image/png;base64,iVBORw0KGgo=') AND NOT public.ga_handover_signature_ok('not-an-image') AND NOT public.ga_handover_signature_ok(NULL)
UNION ALL SELECT '交接權限碼仍在（由 99 建立）', (SELECT count(*) = 2 FROM public.permissions WHERE code IN ('general_affairs.handover.manage','general_affairs.handover.sign') AND is_active)
UNION ALL SELECT '建單挑人函式只給伺服端', to_regprocedure('public.ga_custody_held_employees(text,integer)') IS NOT NULL AND has_function_privilege('service_role', 'public.ga_custody_held_employees(text,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.ga_custody_held_employees(text,integer)', 'EXECUTE')
UNION ALL SELECT '被保護的函式沒被刪（ga_ws_po_receive、ga_ws_po_dispatch、asset_code 取號仍在）', EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ga_ws_po_receive') AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'ga_ws_po_dispatch')
  AND to_regprocedure('public.ga_next_equipment_asset_code(uuid,date)') IS NOT NULL;
