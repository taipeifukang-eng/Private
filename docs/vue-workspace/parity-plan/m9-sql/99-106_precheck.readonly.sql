-- 正式區 99~106 套用前唯讀核對（只有 SELECT）。2026-12-05 在正式區執行：全部 ok 為 true（10 個被替換函式皆為原版 md5）。
WITH fn(label, sig, expect) AS (VALUES
 ('100 ga_po_make_equipment', 'public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)', '882da03d24ab79fcfd3fe274c9c45656'),
 ('104 ga_ws_transfer_create(舊簽章)', 'public.ga_ws_transfer_create(text,uuid,uuid,text,text)', 'c0895e163e52bf74f326f4b9d13efa1b'),
 ('104 ga_ws_transfer_confirm_handover', 'public.ga_ws_transfer_confirm_handover(uuid,text,jsonb)', '1a77fd84c4c9d42514ac182aba3d15ee'),
 ('104 ga_ws_transfer_confirm_receive', 'public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)', 'c9b96e563e92dce1ca2364382228cfec'),
 ('104 ga_ws_correct_asset_store', 'public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)', '9f7d5794969be325f878d2c99c8cb844'),
 ('104 ga_ws_asset_move_preview', 'public.ga_ws_asset_move_preview(text,uuid)', '3777875f5686fba3ed4a6bec5188f5ba'),
 ('104 ga_ws_scrap_candidates', 'public.ga_ws_scrap_candidates(text,uuid,integer)', '8d02a7c92e7e8a9400d748258228f7fb'),
 ('104 ga_ws_scrap_save', 'public.ga_ws_scrap_save(uuid,jsonb,timestamp with time zone)', '2fb777307134514ab5d61642b31a6185'),
 ('104 ga_ws_scrap_action', 'public.ga_ws_scrap_action(uuid,text,timestamp with time zone,text,jsonb)', '566a78ce52f5462381cdbf629932b4d8'),
 ('104 ga_ws_transfer_cancel', 'public.ga_ws_transfer_cancel(uuid,text)', 'ef5a8cbad15e6437d06654ba6818d572')
)
SELECT 'md5' AS kind, label AS item,
  CASE WHEN to_regprocedure(sig) IS NULL THEN 'MISSING' ELSE (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure(sig)) END AS actual,
  expect,
  (to_regprocedure(sig) IS NOT NULL AND (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure(sig)) = expect) AS ok
FROM fn
UNION ALL
SELECT 'table', t, CASE WHEN to_regclass('public.'||t) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regclass('public.'||t) IS NOT NULL
FROM unnest(ARRAY['organization_units','organization_memberships','store_employees','store_managers','stores','profiles','ga_inventory_locations','ga_inventory_balances','ga_inventory_transactions','ga_asset_transfers','ga_asset_events','ga_equipment_scrap_orders','ga_purchase_order_items','ga_parts','ga_part_categories','ga_equipment','ga_equipment_categories','ga_workflow_settings','permissions','role_permissions','roles','user_roles']) t
UNION ALL
SELECT 'func', s, CASE WHEN to_regprocedure(s) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regprocedure(s) IS NOT NULL
FROM unnest(ARRAY['public.ga_wf_num(text,numeric)','public.ga_ws_actor_name(uuid)','public.ga_validate_equipment()','public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)','public.has_permission(uuid,character varying)','public.ga_inv_map_error(text,text)','public.ga_post_inventory_transaction(text,uuid,uuid,numeric,text,text,text,text,uuid,text,timestamptz,jsonb)','public.ga_scrap_event(uuid,text,text,text,uuid,text,jsonb)','public.ga_scrap_equipment_problem(uuid,uuid)','public.ga_ws_lock_asset(text,uuid)','public.ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)','public.ga_next_equipment_asset_code(uuid,date)']) s
UNION ALL
SELECT 'regproc', 'current_user_has_permission', CASE WHEN to_regproc('public.current_user_has_permission') IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regproc('public.current_user_has_permission') IS NOT NULL
UNION ALL
SELECT 'strguard', '99 ga_validate_equipment 預期字串', CASE WHEN position('IF NOT ga_is_store_active(NEW.store_id) THEN' IN pg_get_functiondef('public.ga_validate_equipment()'::regprocedure))>0 THEN 'found' ELSE 'NOT FOUND' END, 'found',
  position('IF NOT ga_is_store_active(NEW.store_id) THEN' IN pg_get_functiondef('public.ga_validate_equipment()'::regprocedure))>0
UNION ALL
SELECT 'strguard', '99 ga_ws_update_part_guarded 白名單字串', CASE WHEN position('''image_path'',''equipment_template_id'']' IN pg_get_functiondef('public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)'::regprocedure))>0 THEN 'found' ELSE 'NOT FOUND' END, 'found',
  position('''image_path'',''equipment_template_id'']' IN pg_get_functiondef('public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)'::regprocedure))>0
UNION ALL
SELECT 'notyet', '新表 '||t||' 尚未存在', CASE WHEN to_regclass('public.'||t) IS NULL THEN 'absent' ELSE 'EXISTS' END, 'absent', to_regclass('public.'||t) IS NULL
FROM unnest(ARRAY['ga_item_mgmt_categories','ga_item_categories','ga_asset_classes','ga_property_batches','ga_property_events','ga_stocktake_plans','ga_stocktake_card_todos','ga_property_import_batches']) t
UNION ALL
SELECT 'notyet', 'ga_equipment 新欄位尚未存在', (SELECT string_agg(column_name, ',') FROM information_schema.columns WHERE table_schema='public' AND table_name='ga_equipment' AND column_name IN ('property_no','property_type','custodian_employee_id','registration_status')), 'null',
  NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='ga_equipment' AND column_name IN ('property_no','property_type','custodian_employee_id','registration_status'))
UNION ALL
SELECT 'collision', '新權限碼已存在的', (SELECT coalesce(string_agg(code::text, ','), '') FROM permissions WHERE code::text LIKE 'general_affairs.item_master.%' OR code::text LIKE 'general_affairs.property.%' OR code::text LIKE 'general_affairs.stocktake.%' OR code::text LIKE 'general_affairs.handover.%' OR code::text LIKE 'general_affairs.custody.%'), '', NOT EXISTS (SELECT 1 FROM permissions WHERE code::text LIKE 'general_affairs.item_master.%' OR code::text LIKE 'general_affairs.property.%' OR code::text LIKE 'general_affairs.stocktake.%' OR code::text LIKE 'general_affairs.handover.%' OR code::text LIKE 'general_affairs.custody.%')
UNION ALL
SELECT 'collision', 'ga_workflow_settings 門檻 key 已存在的', (SELECT coalesce(string_agg(key::text, ','), '') FROM ga_workflow_settings WHERE key::text LIKE 'property_%'), '', NOT EXISTS (SELECT 1 FROM ga_workflow_settings WHERE key::text LIKE 'property_%')
UNION ALL
SELECT 'collision', 'admin 角色存在', (SELECT count(*)::text FROM roles WHERE code = 'admin'), '1', (SELECT count(*) FROM roles WHERE code = 'admin') = 1
UNION ALL
SELECT 'count', '設備總筆數（含軟刪）', (SELECT count(*)::text FROM ga_equipment), '-', true
UNION ALL
SELECT 'count', '設備未刪除筆數', (SELECT count(*)::text FROM ga_equipment WHERE deleted_at IS NULL), '-', true
UNION ALL
SELECT 'count', '料件總數 / 未刪除', (SELECT count(*)::text || ' / ' || count(*) FILTER (WHERE deleted_at IS NULL)::text FROM ga_parts), '-', true
UNION ALL
SELECT 'count', '料件代碼已符合新品號格式的', (SELECT count(*)::text FROM ga_parts WHERE part_code ~ '^[0-9]{2}[A-Z]{4}[0-9]{3}$'), '-', true
UNION ALL
SELECT 'count', '轉移單 / 報廢單 筆數', (SELECT count(*)::text FROM ga_asset_transfers) || ' / ' || (SELECT count(*)::text FROM ga_equipment_scrap_orders), '-', true
UNION ALL
SELECT 'count', '採購品項 DIRECT_ASSET 筆數', (SELECT count(*)::text FROM ga_purchase_order_items WHERE fulfil_mode = 'DIRECT_ASSET'), '-', true
UNION ALL
SELECT 'count', '總部組織單位 FK-HQ', (SELECT count(*)::text FROM organization_units WHERE code = 'FK-HQ'), '1', true;

-- 【順序註記】正式區順序 109→118→128→119→…→125：120 套用前 128 已套用，ga_ws_property_opening_import 的現行 md5 會是「115 版套 128 後」d135c2bf…（本核對的 ok 兩者都接受）；120 的 md5 守衛同樣接受 b7260399…（115 版）與 d135c2bf…（115 版套 128 後）。
-- ==== 120（第一期 B 組：DPOS 貨號、歷史價含稅別與 3 筆、採購列表請款燈號）套用前唯讀核對（只有 SELECT；與上面的核對分開執行，同樣用 BEGIN READ ONLY … ROLLBACK 包起來）====
-- 預期值是 DEV 在第二批 112～117b 之後這 6 個函式的本文 md5（2026-12-08 於 DEV 取得，忽略 CR）。正式區套用 120 前必須實測：
--   任何一列 ok 為 false，就先查原因，不要硬套（補丁的 md5 守衛也會整支中止）。120 套用後重跑，這些列會顯示 ok=false（已是新版，請改看 120_ga_p1b_dpos_price_light.verify.sql）。
--   前置：112～117b 已套用（ga_parts.label_position_note 存在）；採購單有 price_mode（ga_improve_b1）；ga_pay_po_claimed／ga_pay_unclaimed_po_ids 存在。
WITH fn(label, sig, expect) AS (VALUES
 ('120 ga_ws_po_list', 'public.ga_ws_po_list(jsonb,integer,integer)', '7bb08ddbb6f4a50d43d7537bceeb36a4'),
 ('120 ga_ws_po_price_history', 'public.ga_ws_po_price_history(uuid,integer)', '03cfa7591eccc6b2be0f950757ecc87f'),
 ('120 ga_ws_po_settings_get', 'public.ga_ws_po_settings_get()', '4d5e02a33778e964f969ab79282ee63f'),
 ('120 ga_po_data', 'public.ga_po_data(uuid)', '6e9fb2b032cd3ba78ba0a15c4766d7e2'),
 ('120 ga_ws_update_part_guarded', 'public.ga_ws_update_part_guarded(uuid,jsonb,timestamp with time zone)', '1a5e1a314b9aa0a742d919a25d155fbd'),
 ('120 ga_ws_property_opening_import', 'public.ga_ws_property_opening_import(jsonb,text,text,boolean)', 'b7260399c35c43530ef6f19c9c25e8f2')
)
SELECT 'md5' AS kind, fn.label AS item, COALESCE(md5(replace(p.prosrc, E'\r', '')), '(函式不存在)') AS got, fn.expect AS expect, COALESCE(md5(replace(p.prosrc, E'\r', '')) = fn.expect OR (fn.label = '120 ga_ws_property_opening_import' AND md5(replace(p.prosrc, E'\r', '')) = 'd135c2bfa5465be0ec80e284978407b4'), false) AS ok
  FROM fn LEFT JOIN pg_proc p ON p.oid = to_regprocedure(fn.sig)
UNION ALL SELECT 'prereq', '120 前置：ga_parts.label_position_note 存在（112～117b 已套用）', (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'label_position_note'), '1', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'label_position_note')
UNION ALL SELECT 'prereq', '120 前置：採購單有 price_mode、稅率欄位', (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_purchase_orders' AND column_name IN ('price_mode', 'tax_rate')), '2', (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_purchase_orders' AND column_name IN ('price_mode', 'tax_rate')) = 2
UNION ALL SELECT 'prereq', '120 前置：請款累計與驗入函式存在', (to_regprocedure('public.ga_pay_po_claimed(uuid,uuid,text)') IS NOT NULL AND to_regprocedure('public.ga_pay_unclaimed_po_ids(numeric)') IS NOT NULL AND to_regprocedure('public.ga_ib1_receipt_calc(uuid)') IS NOT NULL)::text, 'true', to_regprocedure('public.ga_pay_po_claimed(uuid,uuid,text)') IS NOT NULL AND to_regprocedure('public.ga_pay_unclaimed_po_ids(numeric)') IS NOT NULL AND to_regprocedure('public.ga_ib1_receipt_calc(uuid)') IS NOT NULL
UNION ALL SELECT 'notyet', '120 尚未存在：ga_parts.dpos_code', (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'dpos_code'), '0', NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'dpos_code')
UNION ALL SELECT 'notyet', '120 尚未存在：三個新函式', (SELECT count(*)::text FROM unnest(ARRAY['public.ga_ws_part_dpos_dup(text,uuid)', 'public.ga_pay_po_light_map(uuid[],numeric)', 'public.ga_ws_po_pay_light(uuid)']) s WHERE to_regprocedure(s) IS NOT NULL), '0', NOT EXISTS (SELECT 1 FROM unnest(ARRAY['public.ga_ws_part_dpos_dup(text,uuid)', 'public.ga_pay_po_light_map(uuid[],numeric)', 'public.ga_ws_po_pay_light(uuid)']) s WHERE to_regprocedure(s) IS NOT NULL)
UNION ALL SELECT 'info', '120 歷史價筆數設定 po_price_history_limit（值｜修改人｜修改紀錄筆數；值 5 且沒有修改人與紀錄的，套用 120 會改成 3；被改過的保留）', (SELECT COALESCE(string_agg(s.value_num::text || '｜' || COALESCE(s.updated_by::text, '無') || '｜' || (SELECT count(*)::text FROM ga_workflow_setting_events e WHERE e.setting_key = s.key), ', '), '（沒有這筆設定）') FROM ga_workflow_settings s WHERE s.key = 'po_price_history_limit'), '-', true
UNION ALL SELECT 'count', '採購單筆數（含已下訂以上）', (SELECT count(*)::text FROM ga_purchase_orders) || ' / ' || (SELECT count(*)::text FROM ga_purchase_orders WHERE status IN ('ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED')), '-', true
UNION ALL SELECT 'count', '請款單筆數（含退回補件者；退回補件狀態由 121 才有，120 時應為 0）', (SELECT count(*)::text FROM ga_payment_requests) || ' / ' || (SELECT count(*)::text FROM ga_payment_requests WHERE status = 'RETURNED'), '-', true;

-- ==== 119（A 組）==== 總務第一期 A 組 設備與財產金額遮罩：套用前唯讀核對（只有 SELECT；本區塊是獨立的一句查詢，可單獨執行）。
-- 預期：「前置」列 ok 全 true；「尚未套用」列 ok 全 true（套用後會變 false，那是「已套用」不是錯誤，改看 119 verify）；
--       「會被勾到」「不會被勾到」兩類列只是名單，ok 恆為 true，請使用者逐一確認；特別留意「不會被勾到」裡有沒有該看金額的會計／總務角色。
-- 兩個被替換函式只用「預期字串」守衛（不比整函式 md5，避免與其他組同時替換同一函式互相覆蓋）：「含預期字串」兩列必須 ok=true 才能套用；套用後這兩列會變 false（已改成權限控制），那是「已套用」不是錯誤，改看 119 verify。
-- 前兩列只列出函式現行 md5 供留存（expect 為 '-'）。
WITH fn(label, sig, expect) AS (VALUES
 ('119 ga_ws_req_issuable_cards（114 版）', 'public.ga_ws_req_issuable_cards(uuid,uuid,uuid,integer)', '-'),
 ('119 ga_po_dispatch_data（113 版）', 'public.ga_po_dispatch_data(uuid)', '-')
)
SELECT 'prereq' AS kind, '前置：' || label AS item,
       COALESCE((SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)), 'MISSING') AS actual,
       '存在' AS expect,
       to_regprocedure(sig) IS NOT NULL AS ok
  FROM fn
UNION ALL SELECT 'prereq', '前置：ga_ws_req_issuable_cards 含預期字串（price_gross 在卡片內）',
       (SELECT count(*)::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ga_ws_req_issuable_cards' AND position('''price_gross'', o.acquisition_amount_gross, ''location_id''' IN p.prosrc) > 0 AND position('''blocked_reason'', o.blocked_reason) ORDER BY o.rn)' IN p.prosrc) > 0), '1', EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ga_ws_req_issuable_cards' AND position('''price_gross'', o.acquisition_amount_gross, ''location_id''' IN p.prosrc) > 0 AND position('''blocked_reason'', o.blocked_reason) ORDER BY o.rn)' IN p.prosrc) > 0)
UNION ALL SELECT 'prereq', '前置：ga_po_dispatch_data 含預期字串（purchase_amount 在卡片內）',
       (SELECT count(*)::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_dispatch_data(uuid)') AND position('''purchase_amount'', e.purchase_amount) ORDER BY e.asset_code NULLS LAST' IN p.prosrc) > 0), '1', EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_dispatch_data(uuid)') AND position('''purchase_amount'', e.purchase_amount) ORDER BY e.asset_code NULLS LAST' IN p.prosrc) > 0)
UNION ALL SELECT 'prereq', '前置：ga_equipment 三個金額欄存在（purchase_amount、acquisition_amount_gross、acquisition_amount_net）',
       (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name IN ('purchase_amount', 'acquisition_amount_gross', 'acquisition_amount_net')), '3',
       (SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name IN ('purchase_amount', 'acquisition_amount_gross', 'acquisition_amount_net'))
UNION ALL SELECT 'prereq', '前置：ga_equipment_facility_rls、store_managers 存在', '-', '存在', to_regprocedure('public.ga_equipment_facility_rls(uuid,boolean)') IS NOT NULL AND to_regclass('public.store_managers') IS NOT NULL
UNION ALL SELECT 'notyet', '尚未套用：權限碼 general_affairs.asset_cost.view 還不存在', (SELECT count(*)::text FROM public.permissions WHERE code = 'general_affairs.asset_cost.view'), '0', NOT EXISTS (SELECT 1 FROM public.permissions WHERE code = 'general_affairs.asset_cost.view')
UNION ALL SELECT 'notyet', '尚未套用：authenticated 目前可讀金額欄（還沒鎖）', has_column_privilege('authenticated', 'public.ga_equipment', 'purchase_amount', 'SELECT')::text, 'true', has_column_privilege('authenticated', 'public.ga_equipment', 'purchase_amount', 'SELECT')
UNION ALL SELECT 'notyet', '尚未套用：新函式還不存在（ga_ws_equipment_cost／ga_can_see_asset_cost／ga_equipment_sync_select_grants）',
       (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ga_ws_equipment_cost', 'ga_can_see_asset_cost', 'ga_equipment_sync_select_grants')), '0',
       NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ga_ws_equipment_cost', 'ga_can_see_asset_cost', 'ga_equipment_sync_select_grants'))
UNION ALL SELECT 'grant', '會被勾到：admin 角色（' || (SELECT count(*)::text FROM public.roles WHERE code = 'admin') || ' 個）', (SELECT COALESCE(string_agg(code::text, ','), '') FROM public.roles WHERE code = 'admin'), '-', true
UNION ALL SELECT 'grant', '會被勾到：持有 equipment.manage 或 property.manage 的角色（建議名單）',
       (SELECT COALESCE(string_agg(DISTINCT r.code::text, ',' ORDER BY r.code::text), '') FROM public.roles r JOIN public.role_permissions rp ON rp.role_id = r.id AND rp.is_allowed JOIN public.permissions p ON p.id = rp.permission_id AND p.code IN ('general_affairs.equipment.manage', 'general_affairs.property.manage') WHERE r.code <> 'admin'), '請使用者確認', true
UNION ALL SELECT 'nogrant', '不會被勾到：持有 equipment.view／facility.view／facility.manage／property.view 但沒有 manage 的角色（要看金額的請自行補勾，例如會計）',
       (SELECT COALESCE(string_agg(DISTINCT r.code::text, ',' ORDER BY r.code::text), '') FROM public.roles r JOIN public.role_permissions rp ON rp.role_id = r.id AND rp.is_allowed JOIN public.permissions p ON p.id = rp.permission_id AND p.code IN ('general_affairs.equipment.view', 'general_affairs.facility.view', 'general_affairs.facility.manage', 'general_affairs.property.view')
         WHERE r.code <> 'admin' AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp2 JOIN public.permissions p2 ON p2.id = rp2.permission_id WHERE rp2.role_id = r.id AND rp2.is_allowed AND p2.code IN ('general_affairs.equipment.manage', 'general_affairs.property.manage'))), '請使用者確認', true
UNION ALL SELECT 'risk', '風險：非 SECURITY DEFINER 且原始碼引用金額欄的函式（鎖欄位後會 permission denied；預期 0 個，有就先改再套用）', (SELECT COALESCE(string_agg(p.proname::text, ','), '') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef = false AND p.prokind = 'f' AND (p.prosrc LIKE '%purchase_amount%' OR p.prosrc LIKE '%acquisition_amount%')), '空白（0 個）', NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef = false AND p.prokind = 'f' AND (p.prosrc LIKE '%purchase_amount%' OR p.prosrc LIKE '%acquisition_amount%'))
UNION ALL SELECT 'risk', '風險：引用 ga_equipment 的檢視表（列出全部供留存，DEV 只有 ga_equipment_custody_v 且不含金額欄；ok 只看「有沒有檢視表引用金額欄」，預期沒有）', (SELECT COALESCE(string_agg(DISTINCT c.relname::text, ','), '') FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class c ON c.oid = rw.ev_class WHERE d.refobjid = 'public.ga_equipment'::regclass AND c.oid <> 'public.ga_equipment'::regclass AND c.relkind IN ('v', 'm')), '沒有引用金額欄的檢視表', NOT EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class c ON c.oid = rw.ev_class WHERE d.refobjid = 'public.ga_equipment'::regclass AND c.oid <> 'public.ga_equipment'::regclass AND c.relkind IN ('v', 'm') AND (pg_get_viewdef(c.oid) LIKE '%purchase_amount%' OR pg_get_viewdef(c.oid) LIKE '%acquisition_amount%'))
UNION ALL SELECT 'nogrant', '不會被勾到（管理員後備）：持有管理員類角色代碼（system_admin、admin_role、full_admin、full_admin_role、dev_full_admin、owner、owner_role）但不是 admin 的角色（資料庫語意沒有管理員後備，套用後會看不到金額，請決定是否補勾）', (SELECT COALESCE(string_agg(r.code::text, ',' ORDER BY r.code::text), '') FROM public.roles r WHERE r.code IN ('system_admin', 'admin_role', 'full_admin', 'full_admin_role', 'dev_full_admin', 'owner', 'owner_role') AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp2 JOIN public.permissions p2 ON p2.id = rp2.permission_id WHERE rp2.role_id = r.id AND rp2.is_allowed AND p2.code IN ('general_affairs.equipment.manage', 'general_affairs.property.manage'))), '請使用者確認', true
UNION ALL SELECT 'nogrant', '不會被勾到（只靠 profiles.role）：profiles.role = admin 但沒有任何 admin 角色指派的人數（套用後金額消失，請決定是否指派角色）', (SELECT count(*)::text FROM public.profiles pr WHERE pr.role::text = 'admin' AND NOT EXISTS (SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id WHERE ur.user_id = pr.id AND r.code = 'admin')), '請使用者確認', true
UNION ALL SELECT 'count', '設備未刪除筆數（鎖欄位前後不變）', (SELECT count(*)::text FROM public.ga_equipment WHERE deleted_at IS NULL), '-', true;

-- ==== 122（第一期 D 組：閉店門市帳單不擋、門市統編歷史、歇業提醒）套用前唯讀核對（只有 SELECT；與上面的核對分開執行，同樣用 BEGIN READ ONLY … ROLLBACK 包起來）====
-- 預期值是 DEV 在第二批 112～117b 之後這 4 個函式的前一版本文 md5（2026-12-08 於 DEV 取得，忽略 CR）。正式區套用 122 前必須實測：
--   任何一列 ok 為 false，就先查原因，不要硬套（補丁的 md5 守衛也會整支中止）。122 套用後重跑，這些列會顯示 ok=false（已是新版，請改看 122_ga_p1d_store_tax_history.verify.sql）。
--   前置：ga_buyer_company_stores／ga_buyer_company_store_events／ga_utility_bills／store_relocation_history／workspace_store_requests 存在；統編檢查碼函式存在。
WITH fn(label, sig, expect) AS (VALUES
 ('122 ga_ws_ub_save', 'public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)', 'bc9961eb413574da453617c0b7bb7483'),
 ('122 ga_ws_ub_stores', 'public.ga_ws_ub_stores()', 'cc6b39ac21e7477d21de51a2e2238114'),
 ('122 ga_ub_json', 'public.ga_ub_json(uuid)', 'ee4a2584d8dfdde77998dd4f662d262f'),
 ('122 workspace_store_mutate', 'public.workspace_store_mutate(uuid,uuid,text,jsonb,text)', '8c969f2df7e1c95e6cb74cde41eebc26')
)
SELECT 'md5' AS kind, fn.label AS item, COALESCE(md5(replace(p.prosrc, E'\r', '')), '(函式不存在)') AS got, fn.expect AS expect, COALESCE(md5(replace(p.prosrc, E'\r', '')) = fn.expect, false) AS ok
  FROM fn LEFT JOIN pg_proc p ON p.oid = to_regprocedure(fn.sig)
UNION ALL SELECT 'prereq', '122 前置：五個資料表都存在', (SELECT count(*)::text FROM unnest(ARRAY['public.ga_buyer_company_stores', 'public.ga_buyer_company_store_events', 'public.ga_utility_bills', 'public.store_relocation_history', 'public.workspace_store_requests']) s WHERE to_regclass(s) IS NOT NULL), '5', (SELECT count(*) FROM unnest(ARRAY['public.ga_buyer_company_stores', 'public.ga_buyer_company_store_events', 'public.ga_utility_bills', 'public.store_relocation_history', 'public.workspace_store_requests']) s WHERE to_regclass(s) IS NOT NULL) = 5
UNION ALL SELECT 'prereq', '122 前置：統編檢查碼、買受人解析、台北今天函式存在', (to_regprocedure('public.ga_vd_tax_checksum_ok(text)') IS NOT NULL AND to_regprocedure('public.ga_ub_effective_buyer(uuid)') IS NOT NULL AND to_regprocedure('public.ga_ub_resolve_buyer(uuid,text,text,text,uuid)') IS NOT NULL AND to_regprocedure('public.ga_po_today()') IS NOT NULL)::text, 'true', (to_regprocedure('public.ga_vd_tax_checksum_ok(text)') IS NOT NULL AND to_regprocedure('public.ga_ub_effective_buyer(uuid)') IS NOT NULL AND to_regprocedure('public.ga_ub_resolve_buyer(uuid,text,text,text,uuid)') IS NOT NULL AND to_regprocedure('public.ga_po_today()') IS NOT NULL)
UNION ALL SELECT 'notyet', '122 尚未存在：ga_store_tax_ids 表', COALESCE(to_regclass('public.ga_store_tax_ids')::text, '(不存在)'), '(不存在)', to_regclass('public.ga_store_tax_ids') IS NULL
UNION ALL SELECT 'notyet', '122 尚未存在：搬遷紀錄統編欄、帳單歇業評估欄', (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'store_relocation_history' AND column_name IN ('old_tax_id', 'new_tax_id')) OR (table_name = 'ga_utility_bills' AND column_name LIKE 'dissolved\_%'))), '0', NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'store_relocation_history' AND column_name IN ('old_tax_id', 'new_tax_id')) OR (table_name = 'ga_utility_bills' AND column_name LIKE 'dissolved\_%')))
UNION ALL SELECT 'count', '門市數（全部｜已閉店）', (SELECT count(*)::text || '｜' || count(*) FILTER (WHERE is_active IS NOT TRUE) FROM public.stores), '資訊', true
UNION ALL SELECT 'count', '買受人對照筆數／對照變更事件筆數（回填來源）', (SELECT count(*) FROM public.ga_buyer_company_stores) || '／' || (SELECT count(*) FROM public.ga_buyer_company_store_events), '資訊', true
UNION ALL SELECT 'count', '已閉店門市掛的未刪除水電帳單筆數（套用後這些門市要有統編歷史才能再新增帳單）', (SELECT count(*)::text FROM public.ga_utility_bills b JOIN public.stores s ON s.id = b.store_id WHERE b.deleted_at IS NULL AND s.is_active IS NOT TRUE), '資訊', true
UNION ALL SELECT 'count', '搬遷紀錄筆數（目前都沒有統編欄；舊統編要靠補登）', (SELECT count(*)::text FROM public.store_relocation_history), '資訊', true;

-- ==== 121（第一期 C 組：請款六狀態、使用單位與費用類別）套用前唯讀核對（只有 SELECT；與上面的核對分開執行，同樣用 BEGIN READ ONLY … ROLLBACK 包起來）====
-- 預期值是 DEV 在第二批 112～117b 之後、121 之前這 40 個函式的前一版本文 md5（2026-12-08 於 DEV 取得，忽略 CR）。正式區套用 121 前必須實測：
--   任何一列 ok 為 false，就先查原因，不要硬套（補丁的 md5 守衛也會整支中止，並指出哪支函式不同）。121 套用後重跑，這些 md5 列會顯示 ok=false（已是新版，請改看 121_ga_p1c_payment_six_status.verify.sql）。
--   前置：請款單、兩張請款明細表、事件表存在；門市與組織單位表存在；ga_rq_raise、ga_pay_uuid、ga_pay_txt 存在；尚未套用：沒有 PENDING_SIGN 狀態與費用類別表。
--   「現況筆數」讓你看清楚轉換影響：現有 SUBMITTED 筆數＝套用後 PENDING_SIGN 的筆數（上線後再由人手動推進到已送財會），水電已標已繳帳單數轉換前後不變。
WITH fn(label, sig, expect) AS (VALUES
 ('121 ga_apply_due_payment_requests', 'public.ga_apply_due_payment_requests(date,uuid[])', '47ceabf3ad6894f0195dc5381ce06d09'),
 ('121 ga_hm_counts', 'public.ga_hm_counts()', '2672e7e9d186cb106e7dafe19aa277ec'),
 ('121 ga_ws_home_summary', 'public.ga_ws_home_summary()', '1cd3887a5e453bdee25a7d45ba57d5e5'),
 ('121 ga_ib1_pay_buyer_freeze', 'public.ga_ib1_pay_buyer_freeze()', '9763e887b1eb9417886e24adedf0a35c'),
 ('121 ga_ib1_payee_guard', 'public.ga_ib1_payee_guard()', '00f99b9381d3b57e4f002926df8b531d'),
 ('121 ga_ib1_prepay_close_guard', 'public.ga_ib1_prepay_close_guard(uuid)', 'bb6a4c832b7911104f25c21fad0171e3'),
 ('121 ga_ib1_prepay_overview', 'public.ga_ib1_prepay_overview(uuid)', '63224562b419ff8fb8e3f6e3b8c02574'),
 ('121 ga_pay_po_prepay_balance', 'public.ga_pay_po_prepay_balance(uuid)', '5715072c2fef5e17d7ef84cf0d31a786'),
 ('121 ga_pay_prepay_apply', 'public.ga_pay_prepay_apply(uuid)', '0bc70c57764c48c46ffe3ec47d006776'),
 ('121 ga_pay_prepay_balance', 'public.ga_pay_prepay_balance(uuid)', '7fc1da9cdc4b578a794313b55311a761'),
 ('121 ga_ib1_prepay_guard', 'public.ga_ib1_prepay_guard()', '2839b7149edbd9da13dc6c1427520b7d'),
 ('121 ga_ib1_prepay_sync', 'public.ga_ib1_prepay_sync()', '8d4a0a1584104ee7009e7ccbc0c337ac'),
 ('121 ga_ib1_pay_set_buyer', 'public.ga_ib1_pay_set_buyer(uuid,jsonb)', '5edf0fa20166a87f0fc3b2332568caa0'),
 ('121 ga_ib1_pay_set_payee', 'public.ga_ib1_pay_set_payee(uuid,jsonb)', 'ce32dcb5888dea93897f65a86e729ae9'),
 ('121 ga_ib1_prepay_set_amount', 'public.ga_ib1_prepay_set_amount(uuid,jsonb)', '50f16c613b863c150c212fce36e38407'),
 ('121 ga_pay_ub_attachment_last_guard', 'public.ga_pay_ub_attachment_last_guard()', '2eb2f81eec03cf43a0fd3fdce69ffbde'),
 ('121 ga_pay_ub_bill_lock_check', 'public.ga_pay_ub_bill_lock_check(ga_utility_bills,ga_utility_bills)', '9c607b547c7a919e26e1bea7458bec76'),
 ('121 ga_ub_json_ext', 'public.ga_ub_json_ext(uuid)', '6eb490007f74ffade66d9b861c525d07'),
 ('121 ga_ub_scan_bill_state', 'public.ga_ub_scan_bill_state(uuid)', '6778e45aa81537aa5285404bbf50fe45'),
 ('121 ga_ws_buyer_store_reapply', 'public.ga_ws_buyer_store_reapply(uuid,uuid[],date,boolean)', '833ea803b3eb39e0d74dcd5b88bbeb6a'),
 ('121 ga_ub_draft_buyer_check', 'public.ga_ub_draft_buyer_check(uuid,uuid)', '2a3172a3b0f2f9c2fe9a4d555f56f769'),
 ('121 ga_pay_stale_draft_ids', 'public.ga_pay_stale_draft_ids()', 'ca4b72561d69a413ee034b6d9f2cf79d'),
 ('121 ga_ws_pay_request_cancel_auto_pay', 'public.ga_ws_pay_request_cancel_auto_pay(uuid,text,text,timestamp with time zone)', '88daa48b65fce248fcc90d36f53c7d9e'),
 ('121 ga_ws_pay_prepay_settle', 'public.ga_ws_pay_prepay_settle(uuid,numeric,text,text,timestamp with time zone)', '29fa600d44b405614c7a2fc5c9b7dab7'),
 ('121 ga_ws_pay_request_update', 'public.ga_ws_pay_request_update(uuid,jsonb,timestamp with time zone)', '053c3387e4a95ab2a982f336db35f438'),
 ('121 ga_ws_pay_ub_update', 'public.ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)', '5b8172873b6a078428ddb261972ddf12'),
 ('121 ga_ws_pay_export_ub', 'public.ga_ws_pay_export_ub(jsonb)', '50d8325059fcabf8e64d2af80f53eb12'),
 ('121 ga_ws_pay_export', 'public.ga_ws_pay_export(jsonb)', 'e358c11d61bf98af6709247f55731d4c'),
 ('121 ga_ws_pay_request_list', 'public.ga_ws_pay_request_list(jsonb,integer,integer)', 'a0c5562ef2ac8dc66dbf1f3a251892e4'),
 ('121 ga_pay_request_json', 'public.ga_pay_request_json(uuid,boolean,boolean,boolean)', '5969e0ff45ca53d2b9f2af2b9f31896e'),
 ('121 ga_pay_ub_json_ext', 'public.ga_pay_ub_json_ext(uuid,boolean)', 'd03e2f20c7335d566f32f5522ce7fdfd'),
 ('121 ga_pay_ub_apply_bills', 'public.ga_pay_ub_apply_bills(uuid,uuid,date,uuid[])', 'cbc291dcbe9babb418868fd0e070bdd9'),
 ('121 ga_pay_apply_lines', 'public.ga_pay_apply_lines(uuid,uuid,jsonb)', '059fb58220e63d52037c15c2c7eca7bb'),
 ('121 ga_pay_ub_lines_guard', 'public.ga_pay_ub_lines_guard()', '76bd6eadc90f3fa82c530ed05c586c2f'),
 ('121 ga_pay_ub_guard', 'public.ga_pay_ub_guard()', '3addb1e2160faa0e149a746755611f9c'),
 ('121 ga_pay_request_guard', 'public.ga_pay_request_guard()', 'e1b0aeea23b5b1bc0476baf900e769c7'),
 ('121 ga_pay_request_lines_guard', 'public.ga_pay_request_lines_guard()', 'd95f3e98ff0aa1f8de1753fc6b281e6f'),
 ('121 ga_pay_ub_sync', 'public.ga_pay_ub_sync()', '69e0839314965c8741a349509b73018d'),
 ('121 ga_ws_pay_request_action', 'public.ga_ws_pay_request_action(uuid,text,jsonb,text,timestamp with time zone)', '5a5d6cc23e2fbd62f89b3b65d7ab22b2'),
 ('121 ga_ws_pay_my_reimbursements', 'public.ga_ws_pay_my_reimbursements(integer,integer)', 'c8fb39e3d9315a38d7e6099d7b67a23f'),
 ('121 ga_pay_po_claimed（不替換，額度占用函式；md5 不同要先人工確認仍只排除 VOID）', 'public.ga_pay_po_claimed(uuid,uuid,text)', '0c676e5d25f9cfe94b1901442e0d3b03')
)
SELECT 'md5' AS kind, fn.label AS item, COALESCE(md5(replace(p.prosrc, E'\r', '')), '(函式不存在)') AS got, fn.expect AS expect, COALESCE(md5(replace(p.prosrc, E'\r', '')) = fn.expect, false) AS ok
  FROM fn LEFT JOIN pg_proc p ON p.oid = to_regprocedure(fn.sig)
UNION ALL SELECT 'scan', '121 盲點掃描：public 內其他函式含舊的 SUBMITTED 字面值並碰請款單者（預期 0 個；有就要人工評估是否也要改）', (SELECT count(*)::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND position($$'SUBMITTED'$$ IN p.prosrc) > 0 AND position('ga_payment_request' IN p.prosrc) > 0 AND position('GAP1C' IN p.prosrc) = 0), '0',
       NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND position($$'SUBMITTED'$$ IN p.prosrc) > 0 AND position('ga_payment_request' IN p.prosrc) > 0 AND position('GAP1C' IN p.prosrc) = 0)
UNION ALL SELECT 'prereq', '121 前置：請款單、請款明細、水電請款明細、事件表都存在', (SELECT count(*)::text FROM unnest(ARRAY['public.ga_payment_requests', 'public.ga_payment_request_lines', 'public.ga_payment_request_bill_lines', 'public.ga_payment_request_events']) t WHERE to_regclass(t) IS NOT NULL), '4',
       (SELECT count(*) = 4 FROM unnest(ARRAY['public.ga_payment_requests', 'public.ga_payment_request_lines', 'public.ga_payment_request_bill_lines', 'public.ga_payment_request_events']) t WHERE to_regclass(t) IS NOT NULL)
UNION ALL SELECT 'prereq', '121 前置：門市、組織單位、採購明細表存在；ga_rq_raise、ga_pay_uuid、ga_pay_txt 存在', '-', '存在',
       to_regclass('public.stores') IS NOT NULL AND to_regclass('public.organization_units') IS NOT NULL AND to_regclass('public.ga_purchase_order_items') IS NOT NULL AND to_regprocedure('public.ga_rq_raise(integer,text,text,jsonb)') IS NOT NULL
       AND to_regprocedure('public.ga_pay_uuid(text,text,boolean)') IS NOT NULL AND to_regprocedure('public.ga_pay_txt(jsonb,text,integer,text)') IS NOT NULL
UNION ALL SELECT 'prereq', '121 前置：請款單狀態都在舊四種之內（沒有無法辨識的狀態）', (SELECT count(*)::text FROM public.ga_payment_requests WHERE status NOT IN ('DRAFT', 'SUBMITTED', 'PAID', 'VOID')), '0',
       NOT EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE status NOT IN ('DRAFT', 'SUBMITTED', 'PAID', 'VOID'))
UNION ALL SELECT 'notyet', '121 尚未套用：狀態檢查還是舊四種', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'ga_payment_requests_status_check' AND conrelid = 'public.ga_payment_requests'::regclass), '含 SUBMITTED、不含 PENDING_SIGN',
       COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%SUBMITTED%' AND pg_get_constraintdef(oid) NOT LIKE '%PENDING_SIGN%' FROM pg_constraint WHERE conname = 'ga_payment_requests_status_check' AND conrelid = 'public.ga_payment_requests'::regclass), false)
UNION ALL SELECT 'notyet', '121 尚未存在：費用類別表與請款明細的使用單位欄位', COALESCE(to_regclass('public.ga_expense_categories')::text, '(不存在)'), '(不存在)',
       to_regclass('public.ga_expense_categories') IS NULL AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_payment_request_lines' AND column_name = 'usage_unit_id')
UNION ALL SELECT 'count', '請款單各狀態筆數（SUBMITTED 會在套用時轉成 PENDING_SIGN）', COALESCE((SELECT string_agg(status || '=' || n, '、' ORDER BY status) FROM (SELECT status, count(*) AS n FROM public.ga_payment_requests GROUP BY status) x), '（沒有請款單）'), '資訊', true
UNION ALL SELECT 'count', '請款單總筆數｜金額合計（轉換前後必須相等）', (SELECT count(*) || '｜' || COALESCE(sum(amount_total), 0) FROM public.ga_payment_requests), '資訊', true
UNION ALL SELECT 'count', '水電帳單被請款單自動標已繳的筆數 paid_by_pr_id（轉換前後必須相等）', (SELECT count(*)::text FROM public.ga_utility_bills WHERE paid_by_pr_id IS NOT NULL), '資訊', true
UNION ALL SELECT 'count', '預付款請款單筆數（送出後的預付款餘額範圍改為待送簽、已送財會、已付款）', (SELECT count(*)::text FROM public.ga_payment_requests WHERE pay_kind = 'PREPAY'), '資訊', true
UNION ALL SELECT 'count', '已設定付款日、待自動付款的 SUBMITTED 單（套用後要先推進到已送財會才會自動付款）', (SELECT count(*)::text FROM public.ga_payment_requests WHERE status = 'SUBMITTED' AND NOT auto_pay_off), '資訊', true;

-- ==== 123（E 組：到期提醒看板與耐用年限）套用前唯讀核對（只有 SELECT；本區塊是獨立的一句查詢，與上面的核對分開執行，同樣用 BEGIN READ ONLY … ROLLBACK 包起來）====
-- 123 沒有替換任何既有函式，所以沒有 md5 版本清單；這裡核對前置、確認尚未套用，並列出「套用時會被勾到的角色」與上線初期的資料量，讓使用者先看過。
--   ① 會被勾到的角色（看＝持有廠商或設備查看／管理；標＝持有廠商或設備管理；admin 一律勾）：請確認名單合理；套用前提醒同日確認各角色已勾入口開關（service_center.access）。
--   ② 「套用建議年限後會立刻變成已逾期的台數」：預估若依 5.1.9 建議值（02 藥盤／藥匙／收納盒／垃圾桶 3 年、05 拱門 5 年；只計目前沒有任何年數的設備）填入品類預設，會有幾台立刻逾期。建議值預設不套用，使用者確認後才套。
SELECT 'prereq' AS kind, '123 前置：設備、廠商、品類、品號表與年限／合約欄位存在' AS item, '-' AS actual, '存在' AS expect,
       to_regclass('public.ga_equipment') IS NOT NULL AND to_regclass('public.ga_vendors') IS NOT NULL AND to_regclass('public.ga_item_categories') IS NOT NULL AND to_regclass('public.ga_parts') IS NOT NULL
       AND (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'ga_equipment' AND column_name IN ('deleted_at', 'useful_life_years', 'purchased_at', 'has_warranty', 'warranty_end_date', 'part_id'))
            OR (table_name = 'ga_vendors' AND column_name IN ('contract_end_date', 'contract_required', 'status')) OR (table_name = 'ga_item_categories' AND column_name = 'default_useful_life_years'))) = 10 AS ok
UNION ALL SELECT 'prereq', '123 前置：ga_po_today、ga_vd_contract_due、ga_vd_can_view／manage、ga_rq_err／catch 存在', '-', '存在',
       to_regprocedure('public.ga_po_today()') IS NOT NULL AND to_regprocedure('public.ga_vd_contract_due(text,boolean,date)') IS NOT NULL AND to_regprocedure('public.ga_vd_can_view(uuid)') IS NOT NULL
       AND to_regprocedure('public.ga_vd_can_manage(uuid)') IS NOT NULL AND to_regprocedure('public.ga_rq_err(integer,text,text,jsonb)') IS NOT NULL AND to_regprocedure('public.ga_rq_catch(text,text)') IS NOT NULL
UNION ALL SELECT 'prereq', '123 前置：舊 ga_vd_contract_due 仍是 30 天（本補丁不替換它）', '-', '含 + 30',
       COALESCE((SELECT position('+ 30' IN prosrc) > 0 FROM pg_proc WHERE oid = to_regprocedure('public.ga_vd_contract_due(text,boolean,date)')), false)
UNION ALL SELECT 'prereq', '123 前置：商品主檔管理權限碼 item_master.manage 與入口開關 service_center.access 存在（批次填預設年數與店長路徑用）', '-', '存在',
       (SELECT count(*) FROM public.permissions WHERE code IN ('general_affairs.item_master.manage', 'general_affairs.service_center.access')) = 2
UNION ALL SELECT 'prereq', '123 前置：設備金額欄位仍鎖住（121 之前的 119 已套用；清冊函式不讀金額）', '-', '登入者讀不到 purchase_amount',
       NOT has_column_privilege('authenticated', 'public.ga_equipment', 'purchase_amount', 'SELECT')
UNION ALL SELECT 'notyet', '123 尚未套用：沒有 due_board 權限與四張新表', (SELECT count(*)::text FROM public.permissions WHERE code LIKE 'general_affairs.due_board.%') || '／' || (SELECT count(*)::text FROM unnest(ARRAY['public.ga_due_reminder_states', 'public.ga_due_reminder_notes', 'public.ga_due_reminder_events', 'public.ga_due_life_default_log']) t WHERE to_regclass(t) IS NOT NULL), '0／0',
       NOT EXISTS (SELECT 1 FROM public.permissions WHERE code LIKE 'general_affairs.due_board.%') AND to_regclass('public.ga_due_reminder_states') IS NULL
UNION ALL SELECT 'count', '套用時會被勾到「看到期提醒」的角色（admin 與持有廠商或設備查看／管理）', COALESCE((SELECT string_agg(r.code, '、' ORDER BY r.code) FROM public.roles r WHERE r.code = 'admin' OR EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id AND rp.is_allowed AND p.code IN ('general_affairs.vendor.view', 'general_affairs.vendor.manage', 'general_affairs.equipment.view', 'general_affairs.equipment.manage'))), '（沒有）'), '請使用者確認', true
UNION ALL SELECT 'count', '套用時會被勾到「標示處理狀態」的角色（admin 與持有廠商或設備管理）', COALESCE((SELECT string_agg(r.code, '、' ORDER BY r.code) FROM public.roles r WHERE r.code = 'admin' OR EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id AND rp.is_allowed AND p.code IN ('general_affairs.vendor.manage', 'general_affairs.equipment.manage'))), '（沒有）'), '請使用者確認', true
UNION ALL SELECT 'count', '現行首頁「30 天內到期合約」筆數（上線初期新看板的合約格必須等於它）', (SELECT count(*)::text FROM public.ga_vendors v WHERE public.ga_vd_contract_due(v.status, v.contract_required, v.contract_end_date)), '資訊', true
UNION ALL SELECT 'count', '合約已逾期筆數（不設下限，上線第一天都會在看板）', (SELECT count(*)::text FROM public.ga_vendors v WHERE v.status = 'active' AND COALESCE(v.contract_required, false) AND v.contract_end_date IS NOT NULL AND v.contract_end_date < public.ga_po_today()), '資訊', true
UNION ALL SELECT 'count', '設備狀況（未退役未報廢｜有保固日｜有取得日｜單件已填年數｜已逾期的保固）', (SELECT count(*) || '｜' || count(*) FILTER (WHERE has_warranty AND warranty_end_date IS NOT NULL) || '｜' || count(*) FILTER (WHERE purchased_at IS NOT NULL) || '｜' || count(*) FILTER (WHERE COALESCE(useful_life_years, 0) > 0) || '｜' || count(*) FILTER (WHERE has_warranty AND warranty_end_date < public.ga_po_today()) FROM public.ga_equipment WHERE deleted_at IS NULL AND status NOT IN ('RETIRED', 'SCRAPPED')), '資訊', true
UNION ALL SELECT 'count', '目前已能算出年限到期日的設備數（有取得日，且單件或品類有年數）｜其中已逾期｜90 天內到期', (SELECT count(*) FILTER (WHERE d.due IS NOT NULL) || '｜' || count(*) FILTER (WHERE d.due < public.ga_po_today()) || '｜' || count(*) FILTER (WHERE d.due >= public.ga_po_today() AND d.due <= public.ga_po_today() + 90)
       FROM public.ga_equipment e LEFT JOIN public.ga_parts p ON p.id = e.part_id LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
       CROSS JOIN LATERAL (SELECT (CASE WHEN e.purchased_at IS NOT NULL AND NULLIF(COALESCE(e.useful_life_years, c.default_useful_life_years), 0) IS NOT NULL
                                        THEN (e.purchased_at + make_interval(months => round(NULLIF(COALESCE(e.useful_life_years, c.default_useful_life_years), 0) * 12)::integer))::date END) AS due) d
       WHERE e.deleted_at IS NULL AND e.status NOT IN ('RETIRED', 'SCRAPPED')), '資訊', true
UNION ALL SELECT 'count', '「未設年限」台數（沒有年數｜有年數但沒取得日）：上線初期會很多，屬預期', (SELECT count(*) FILTER (WHERE y IS NULL) || '｜' || count(*) FILTER (WHERE y IS NOT NULL AND purchased_at IS NULL)
       FROM (SELECT e.purchased_at, NULLIF(COALESCE(e.useful_life_years, c.default_useful_life_years), 0) AS y FROM public.ga_equipment e LEFT JOIN public.ga_parts p ON p.id = e.part_id LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
              WHERE e.deleted_at IS NULL AND e.status NOT IN ('RETIRED', 'SCRAPPED')) x), '資訊', true
UNION ALL SELECT 'count', '預估：依建議年限填入品類預設後，會立刻變成「已逾期」的設備台數（只計目前沒有任何年數的設備；建議值預設不套用）', (SELECT count(*)::text
       FROM public.ga_equipment e JOIN public.ga_parts p ON p.id = e.part_id JOIN public.ga_item_categories c ON c.id = p.item_category_id
       JOIN (VALUES ('02', 'TRAY', 3::numeric), ('02', 'SPON', 3::numeric), ('02', 'BOXS', 3::numeric), ('02', 'BINS', 3::numeric), ('05', 'ARCH', 5::numeric)) AS s(mgmt, code, yrs) ON s.mgmt = c.mgmt_code AND s.code = c.code
       WHERE e.deleted_at IS NULL AND e.status NOT IN ('RETIRED', 'SCRAPPED') AND c.default_useful_life_years IS NULL AND COALESCE(e.useful_life_years, 0) = 0 AND e.purchased_at IS NOT NULL
         AND (e.purchased_at + make_interval(months => round(s.yrs * 12)::integer))::date < public.ga_po_today()), '資訊（請使用者看過再決定是否套用）', true
UNION ALL SELECT 'count', '品類預設耐用年數現況（已填／未填／總數）與已填的品類（01 電腦與電器、07 設施已有 3 年，建議值不覆蓋）', (SELECT count(*) FILTER (WHERE default_useful_life_years IS NOT NULL) || '／' || count(*) FILTER (WHERE default_useful_life_years IS NULL) || '／' || count(*) FROM public.ga_item_categories WHERE is_active), '資訊', true;

-- ==== 124（F 組：工單維修金額與轉請款）套用前唯讀核對（只有 SELECT；本區塊是獨立的一句查詢，與上面的核對分開執行，同樣用 BEGIN READ ONLY … ROLLBACK 包起來）====
-- 預期：「前置」列 ok 全 true；「尚未套用」列 ok 全 true（套用後會變 false，那是「已套用」不是錯誤，改看 124 verify）；「會被勾到」「不會被勾到」只是名單，ok 恆為 true，請使用者逐一確認。
-- 「md5」列：19 個被替換函式的現行本文 md5（去掉 CR 後再算）必須等於 DEV 傾印值（expect 欄）；整函式與局部替換一律守衛，不符就會讓補丁整支中止（不會改任何東西）。
-- 「基準」列：套用前的請款單筆數與金額、已完成工單數，套用後（verify 資訊列）用來核對「既有資料沒被動到」。
WITH fn(nm, sig, expect, whole) AS (VALUES
 ('ga_wo_row', 'public.ga_wo_row(uuid,boolean)', '21ca34d465d780922102e06e03c086c7', true),
 ('ga_ws_wo_list', 'public.ga_ws_wo_list(jsonb,integer,integer)', '58e934aaede463dd505cb6271b2ccdf6', true),
 ('ga_ws_wo_get', 'public.ga_ws_wo_get(uuid)', 'cdfdf5029068df41917a2c2239478578', true),
 ('ga_ws_wo_create_legacy', 'public.ga_ws_wo_create_legacy(jsonb,text)', 'f0cd323245e248787329950e7961c3df', true),
 ('ga_ws_req_create', 'public.ga_ws_req_create(jsonb,text)', 'a162c0b63661e482e1fd2c16b9f6d437', true),
 ('ga_ws_req_accept', 'public.ga_ws_req_accept(uuid,timestamp with time zone,text,text,uuid,text,text)', 'c220d4b5314930882e4109eabf43d993', true),
 ('ga_ws_asset_maintenance_history', 'public.ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)', '20c7af460812d2c55a0d2d4e43f52771', true),
 ('ga_ws_pay_request_update', 'public.ga_ws_pay_request_update(uuid,jsonb,timestamp with time zone)', '98e06aa3ec10ad57d17e0db777038273', true),
 ('ga_ws_pay_request_action', 'public.ga_ws_pay_request_action(uuid,text,jsonb,text,timestamp with time zone)', '9b65bc0dbb8387d6b62366afc4ee8ef5', true),
 ('ga_ws_pay_request_list', 'public.ga_ws_pay_request_list(jsonb,integer,integer)', '8788059f238a4a159beb979945d570a7', true),
 ('ga_pay_request_json', 'public.ga_pay_request_json(uuid,boolean,boolean,boolean)', '9494ece97c00f9facdc0e777217ca897', true),
 ('ga_p1c_apply_dims', 'public.ga_p1c_apply_dims(uuid,jsonb,boolean)', '4720cdae5f9d14ef61803b3636aeef8f', true),
 ('ga_p1c_check_dimensions', 'public.ga_p1c_check_dimensions(uuid)', '8174af44d0a8e3011538b6102c0062ea', true),
 ('ga_p1c_snapshot_labels', 'public.ga_p1c_snapshot_labels(uuid)', '20efec2bfcb2cc413a0f599a5afc25c7', true),
 ('ga_p1c_stash_dims', 'public.ga_p1c_stash_dims(uuid)', '625d2af0dbcae5a094dceb91d9daf31c', true),
 ('ga_p1c_req_unit_labels', 'public.ga_p1c_req_unit_labels(uuid)', '01187f3caada27e16c4307e09578c21d', true),
 ('ga_p1c_req_category_names', 'public.ga_p1c_req_category_names(uuid)', 'aa3222cf3a7c7b7c614f01884db1efe0', true),
 ('ga_p1c_dim_filter_ok', 'public.ga_p1c_dim_filter_ok(uuid,jsonb)', '626700aa4ef6d2c44ec95f90ae58925f', true),
 ('ga_pay_lines_source_guard', 'public.ga_pay_lines_source_guard()', '013f2c5a891b20fe7edccc281205a21d', true)
)
SELECT 'md5' AS kind, '前置：' || nm AS item,
       COALESCE((SELECT md5(replace(pg_get_functiondef(to_regprocedure(sig)), E'\r', ''))), 'MISSING') AS actual, expect,
       CASE WHEN to_regprocedure(sig) IS NULL THEN false WHEN whole THEN md5(replace(pg_get_functiondef(to_regprocedure(sig)), E'\r', '')) = expect ELSE true END AS ok
  FROM fn
UNION ALL SELECT 'prereq', '前置：第一批 119～122 已套用（費用類別表、水電請款明細表、C 組使用單位函式、六狀態）', '-', '存在',
       to_regclass('public.ga_expense_categories') IS NOT NULL AND to_regclass('public.ga_payment_request_bill_lines') IS NOT NULL AND to_regprocedure('public.ga_p1c_check_dimensions(uuid)') IS NOT NULL
       AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ga_payment_requests'::regclass AND conname = 'ga_payment_requests_status_check' AND pg_get_constraintdef(oid) LIKE '%PENDING_SIGN%')
UNION ALL SELECT 'prereq', '前置：費用類別有「維修」（REPAIR）', (SELECT count(*)::text FROM public.ga_expense_categories WHERE code = 'REPAIR'), '1', EXISTS (SELECT 1 FROM public.ga_expense_categories WHERE code = 'REPAIR')
UNION ALL SELECT 'prereq', '前置：買受人預設函式、函式備份表存在', '-', '存在', to_regprocedure('public.ga_ib1_buyer_default_id()') IS NOT NULL AND to_regprocedure('public.ga_ub_store_buyer(uuid)') IS NOT NULL AND to_regclass('public.ga_m7m8_function_backups') IS NOT NULL
UNION ALL SELECT 'prereq', '前置：請款事件類型約束仍是現有 13 種（本補丁不動它）', '-', '13 種', (SELECT pg_get_constraintdef(oid) LIKE '%''create''%' AND pg_get_constraintdef(oid) LIKE '%''update''%' AND pg_get_constraintdef(oid) LIKE '%''submit''%' AND pg_get_constraintdef(oid) LIKE '%''send_finance''%' AND pg_get_constraintdef(oid) LIKE '%''return''%' AND pg_get_constraintdef(oid) LIKE '%''resubmit''%' AND pg_get_constraintdef(oid) LIKE '%''mark_paid''%' AND pg_get_constraintdef(oid) LIKE '%''void''%' AND pg_get_constraintdef(oid) LIKE '%''note''%' AND pg_get_constraintdef(oid) LIKE '%''refresh_bank''%' AND pg_get_constraintdef(oid) LIKE '%''set_dimensions''%' AND pg_get_constraintdef(oid) LIKE '%''prepay_refund''%' AND pg_get_constraintdef(oid) LIKE '%''cancel_auto_pay''%' FROM pg_constraint WHERE conrelid = 'public.ga_payment_request_events'::regclass AND conname = 'ga_payment_request_events_type_check')
UNION ALL SELECT 'notyet', '尚未套用：權限碼 work_order_cost 還不存在', (SELECT count(*)::text FROM public.permissions WHERE code LIKE 'general_affairs.work_order_cost.%'), '0', NOT EXISTS (SELECT 1 FROM public.permissions WHERE code LIKE 'general_affairs.work_order_cost.%')
UNION ALL SELECT 'notyet', '尚未套用：四張新表與五個新欄位還不存在', (SELECT count(*)::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('ga_work_order_cost_heads', 'ga_work_order_fees', 'ga_work_order_cost_events', 'ga_payment_request_wo_lines')), '0',
       NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('ga_work_order_cost_heads', 'ga_work_order_fees', 'ga_work_order_cost_events', 'ga_payment_request_wo_lines')) AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'maintenance_requests' AND column_name IN ('expected_done_date', 'cost_claim_locked'))
UNION ALL SELECT 'grant', '會被勾到：admin 角色（' || (SELECT count(*)::text FROM public.roles WHERE code = 'admin') || ' 個）', (SELECT COALESCE(string_agg(code::text, ','), '') FROM public.roles WHERE code = 'admin'), '-', true
UNION ALL SELECT 'grant', '會被勾到：持有 work_order.manage 或 purchase_payment.manage 的角色（請確認就是總務與請款承辦）',
       (SELECT COALESCE(string_agg(DISTINCT r.code::text, ',' ORDER BY r.code::text), '') FROM public.roles r JOIN public.role_permissions rp ON rp.role_id = r.id AND rp.is_allowed JOIN public.permissions p ON p.id = rp.permission_id AND p.code IN ('general_affairs.work_order.manage', 'general_affairs.purchase_payment.manage') WHERE r.code <> 'admin'), '請使用者確認', true
UNION ALL SELECT 'nogrant', '不會被勾到：持有 work_order.update／view_all／view_own_store 或 purchase_payment.view 但沒有上述 manage 的角色（店長、督導、只讀會計；要看金額的請自行補勾）',
       (SELECT COALESCE(string_agg(DISTINCT r.code::text, ',' ORDER BY r.code::text), '') FROM public.roles r JOIN public.role_permissions rp ON rp.role_id = r.id AND rp.is_allowed JOIN public.permissions p ON p.id = rp.permission_id AND p.code IN ('general_affairs.work_order.update', 'general_affairs.work_order.view_all', 'general_affairs.work_order.view_own_store', 'general_affairs.purchase_payment.view')
         WHERE r.code <> 'admin' AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp2 JOIN public.permissions p2 ON p2.id = rp2.permission_id WHERE rp2.role_id = r.id AND rp2.is_allowed AND p2.code IN ('general_affairs.work_order.manage', 'general_affairs.purchase_payment.manage'))), '請使用者確認', true
UNION ALL SELECT 'count', '基準：已完成工單數（套用後全部標為舊工單，只能補金額、不能轉請款）', (SELECT count(*)::text FROM public.maintenance_requests WHERE status = 'COMPLETED'), '-', true
UNION ALL SELECT 'count', '基準：各來源請款單筆數與金額（套用前後應相同）', (SELECT COALESCE(string_agg(source || ' ' || n || ' 張 ' || total, '；' ORDER BY source), '無') FROM (SELECT source, count(*) AS n, COALESCE(sum(amount_total), 0) AS total FROM public.ga_payment_requests GROUP BY source) s), '-', true
UNION ALL SELECT 'count', '基準：工單總數與已有承辦廠商的工單數（廠商欄位原本在總務端，套用後改跟金額權限走）', (SELECT count(*)::text || ' ／ ' || count(*) FILTER (WHERE vendor_id IS NOT NULL)::text FROM public.maintenance_requests), '-', true;

-- 【順序註記】118 先於 125 套用：10 參數版 ga_po_make_card 已被 118 改寫（不再寫 category_id），現行 md5 會是 b3134fca…（本核對的 ok 與 125 的 md5 守衛都接受 0ed2ec94…／b3134fca…）。
-- ==== 125（G 組：採購直送門市／部門確認收貨＋總務代確認）套用前唯讀核對（只有 SELECT；本區塊是獨立的一句查詢，與上面的核對分開執行，同樣用 BEGIN READ ONLY … ROLLBACK 包起來）====
-- 預期：「md5」列 12 個被替換函式的現行本文 md5（去掉 CR 後）必須等於 expect（DEV 前一版）；不符補丁整支中止，不會改任何東西。「前置」列 ok 全 true；「尚未套用」列 ok 全 true（套用後會變 false，那是已套用，改看 125 verify）。
-- 「info」列：直送品項數（舊單會回填成指定門市）、門市名單的店長數與其中有「進入總務服務中心」開關的帳號數（沒勾的店長套用後看不到待收貨，請先決定哪些店長要勾）、已發布的假日年曆年度（沒有今年與明年請先匯入）。
WITH fn(nm, sig, expect) AS (VALUES
 ('ga_ws_po_receive', 'public.ga_ws_po_receive(uuid,jsonb,jsonb,text)', '47076bf69ef85292bd18b522d0226ccf'),
 ('ga_po_make_card', 'public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)', '0ed2ec94f3fe252f2261070ea41a6e42'),
 ('ga_po_items_apply', 'public.ga_po_items_apply(uuid,jsonb)', '41cfc546deb8c244aae9653432ae029e'),
 ('ga_po_header_apply', 'public.ga_po_header_apply(uuid,jsonb)', '25f9fa14bf4feec2c8c97a1f77101c33'),
 ('ga_po_check_ready', 'public.ga_po_check_ready(uuid)', 'ae4341da3ce57deae4549253c1f25d88'),
 ('ga_po_data', 'public.ga_po_data(uuid)', 'c41bc25e1c5ebbf8d73f481de7635a55'),
 ('ga_po_receipt_data', 'public.ga_po_receipt_data(uuid)', '463d50c2471ba506dd41fa894237bdff'),
 ('ga_ws_transfer_create', 'public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', 'afe6f1d2a47e218e4815b4d1c7447c67'),
 ('ga_scrap_equipment_problem', 'public.ga_scrap_equipment_problem(uuid,uuid)', 'd2f4f214ceb2ee71b97e16b31273d0a2'),
 ('ga_ws_stocktake_create', 'public.ga_ws_stocktake_create(jsonb)', 'c6c821865519f75b63304e5b9dc8fcc5'),
 ('ga_ws_handover_create', 'public.ga_ws_handover_create(uuid,uuid,uuid,text)', '6492715cf3cd1d7d843582c062ec4a04'),
 ('ga_p1c_line_dims', 'public.ga_p1c_line_dims(text,uuid,text,uuid,text,jsonb,uuid)', '6287267ca2eb957cfb29b1ef9c858f4a')
)
SELECT 'md5' AS kind, '前置：' || nm AS item, COALESCE((SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)), 'MISSING') AS actual, expect,
       COALESCE((SELECT md5(replace(prosrc, E'\r', '')) = expect OR (nm = 'ga_po_make_card' AND md5(replace(prosrc, E'\r', '')) = 'b3134fcad471df475767943e059331eb') FROM pg_proc WHERE oid = to_regprocedure(sig)), false) AS ok
  FROM fn
UNION ALL SELECT 'prereq', '前置：123（E 組）與 124（F 組）已套用', '-', '存在', to_regclass('public.ga_due_reminder_states') IS NOT NULL AND to_regclass('public.ga_work_order_fees') IS NOT NULL
UNION ALL SELECT 'prereq', '前置：採購單、進貨單、設備卡、組織年曆、門市名單、組織主管指派、請款明細、函式備份表存在', '-', '存在',
       to_regclass('public.ga_purchase_orders') IS NOT NULL AND to_regclass('public.ga_purchase_receipts') IS NOT NULL AND to_regclass('public.ga_equipment') IS NOT NULL AND to_regclass('public.organization_calendar_holidays') IS NOT NULL
       AND to_regclass('public.organization_calendar_holiday_imports') IS NOT NULL AND to_regclass('public.store_managers') IS NOT NULL AND to_regclass('public.organization_manager_assignments') IS NOT NULL
       AND to_regclass('public.ga_payment_request_lines') IS NOT NULL AND to_regclass('public.ga_m7m8_function_backups') IS NOT NULL
UNION ALL SELECT 'prereq', '前置：舊 10 參數的 ga_po_make_card 存在（本補丁會換成 12 參數）', '-', '存在', to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NOT NULL
UNION ALL SELECT 'notyet', '尚未套用：確認表、部門收貨人表、設備卡 confirm_id、出貨對象欄位都還不存在', (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('confirm_id', 'dest_type') AND table_name IN ('ga_equipment', 'ga_purchase_orders', 'ga_purchase_order_items')), '0',
       to_regclass('public.ga_po_delivery_confirmations') IS NULL AND to_regclass('public.ga_dept_receivers') IS NULL
       AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('confirm_id', 'dest_type') AND table_name IN ('ga_equipment', 'ga_purchase_orders', 'ga_purchase_order_items'))
UNION ALL SELECT 'info', '直送品項筆數（套用後回填成指定門市；沒有送往部門的舊單）', (SELECT count(*)::text FROM public.ga_purchase_order_items WHERE fulfil_mode = 'DIRECT_ASSET'), '-', true
UNION ALL SELECT 'info', '門市名單的店長身分筆數／有「進入總務服務中心」開關的店長帳號數（沒勾的店長看不到待收貨）', (SELECT count(*)::text FROM public.store_managers WHERE role_type = 'store_manager') || '／'
       || (SELECT count(DISTINCT m.user_id)::text FROM public.store_managers m JOIN public.user_roles ur ON ur.user_id = m.user_id AND ur.is_active JOIN public.role_permissions rp ON rp.role_id = ur.role_id AND rp.is_allowed JOIN public.permissions p ON p.id = rp.permission_id
            WHERE m.role_type = 'store_manager' AND p.code = 'general_affairs.service_center.access'), '-', true
UNION ALL SELECT 'info', '已發布假日年曆的年度（沒有今年與明年請先到組織行事曆匯入並發布，否則 5 個工作天只扣週六日）', COALESCE((SELECT string_agg(calendar_year::text, '、' ORDER BY calendar_year) FROM public.organization_calendar_holiday_imports WHERE status = 'published'), '（沒有）'), '-', true
UNION ALL SELECT 'info', '持有採購評估管理（可代確認、放行異常）的角色（請確認就是總務）', (SELECT COALESCE(string_agg(DISTINCT r.code::text, ',' ORDER BY r.code::text), '') FROM public.roles r JOIN public.role_permissions rp ON rp.role_id = r.id AND rp.is_allowed JOIN public.permissions p ON p.id = rp.permission_id WHERE p.code = 'general_affairs.purchase_review.manage'), '-', true;

-- ==== 147（第二批首頁整合：到期提醒、工單、收貨確認三組一次疊加）套用前唯讀核對（只有 SELECT；獨立一句查詢，同樣用 BEGIN READ ONLY … ROLLBACK 包起來）====
-- 預期：「md5」列 3 支首頁函式的現行本文 md5（去掉 CR 後）必須等於 expect（第一批 GAP1C 版本，即補丁 121 寫入的版本）；不符補丁整支中止、不會改任何東西。「前置」列 ok 全 true（須先套用 123、124、125）。「尚未套用」ok 為 true（套用後變 false 屬正常，改看 147 verify）。
WITH fn(nm, sig, expect) AS (VALUES
 ('ga_hm_counts', 'public.ga_hm_counts()', '3925e012e1f55eb33de6fd7f63548eff'),
 ('ga_ws_home_summary', 'public.ga_ws_home_summary()', '3be7801c7ae0f7e12afc393fd794e1ec'),
 ('ga_ws_home_badges', 'public.ga_ws_home_badges()', '91217bdcd421a1e5d4fd75b8934708bf')
)
SELECT 'md5' AS kind, '前置：' || nm AS item, COALESCE((SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)), 'MISSING') AS actual, expect,
       COALESCE((SELECT md5(replace(prosrc, E'\r', '')) = expect FROM pg_proc WHERE oid = to_regprocedure(sig)), false) AS ok
  FROM fn
UNION ALL SELECT 'prereq', '前置：123（E）、124（F）、125（G）的函式都已存在', '-', '11 個',
       (SELECT count(*) = 11 FROM unnest(ARRAY['public.ga_due_scope()', 'public.ga_due_items(integer)', 'public.ga_wo_can_update(uuid)', 'public.ga_wo_cost_manage(uuid)', 'public.ga_wo_cost_side(uuid)', 'public.ga_wo_cost_state(uuid)',
         'public.ga_wo_claimable_rows(uuid[],uuid,uuid,text,integer)', 'public.ga_pay_can_manage(uuid)', 'public.ga_po_is_confirmer(uuid)', 'public.ga_ws_home_receive_count()', 'public.ga_po_today()']) s WHERE to_regprocedure(s) IS NOT NULL)
UNION ALL SELECT 'notyet', '尚未套用：三支函式都還沒有 GAP1H 標記', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ga_hm_counts', 'ga_ws_home_summary', 'ga_ws_home_badges') AND position('GAP1H' IN prosrc) > 0), '0',
       NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ga_hm_counts', 'ga_ws_home_summary', 'ga_ws_home_badges') AND position('GAP1H' IN prosrc) > 0)
UNION ALL SELECT 'info', '函式備份表裡已有的 ga_p1h: 備份（0 表示第一次套用）', (SELECT count(*)::text FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1h:%'), '-', true;
