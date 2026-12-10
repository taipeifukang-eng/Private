-- 正式區 116～118 套用前唯讀核對（只有 SELECT；以 BEGIN READ ONLY … ROLLBACK 包起來執行）。
-- 預期值是 DEV 在 99～115 之後這些函式的本文 md5（2026-12-06 於 DEV 取得）。116 與 117 的函式在 112～115 都沒被動過；118 的 'ga_category_table_name／ga_category_before_write／ga_ws_category_usage' 預期是 116 套用後的版本、
-- 7 個範本 RPC 預期是 117 套用後的「已停用」版（所以 116、117 還沒套用時，這幾列 ok=false 是正常的，套用 116、117 後再核對 118）。
-- 正式區套用前必須實測：任何一列 ok 為 false 且不是上述情況，就先查原因，不要硬套（補丁的 md5 守衛也會整支中止）。
-- 116～118 之後重跑：函式已是新版時對應的列會顯示 ok=false（那是「已套用」，不是錯誤），請改看各補丁的 .verify.sql。
-- 118 的資料前置（正式區 2026-12-06 已手動清理）：ga_equipment_categories、ga_equipment_templates、ga_asset_code_sequences 必須 0 筆、OPENING-EQUIP 未被引用、設備卡／品號／採購品項／配發單沒有舊分類或舊型號值，不符 118 會中止；ga_parts 本身不要求 0 筆（使用者 2026-12-09 決定）。
-- 118 前置也要求 117b 已套用（見 prereq 列）。DEV 專用函式 ga_dev_cleanup_m7m8_purchasing 正式區沒有也算 ok（optional）。
WITH fn(label, sig, expect, optional) AS (VALUES
 ('116 ga_category_before_write', 'public.ga_category_before_write()', '58da2de91f28897bb1674c3ecb832f7c', false),
 ('116 ga_category_table_name', 'public.ga_category_table_name(ga_category_kind)', '849d9bfac718b5973002c610aa07ace4', false),
 ('116 ga_resource_attachment_can_read', 'public.ga_resource_attachment_can_read(text,uuid)', '5983577266c262d0234609e224d3b468', false),
 ('116 ga_resource_attachment_can_manage', 'public.ga_resource_attachment_can_manage(text,uuid)', '0720165ac9513c31c0b1a607c227d951', false),
 ('116 ga_revoke_asset_qr_on_terminal_status', 'public.ga_revoke_asset_qr_on_terminal_status()', '990a9925dc6d6592fc03f1cc60e1d048', false),
 ('116 ga_wo_row', 'public.ga_wo_row(uuid,boolean)', '4bbc7ebb2fdf5b66e21bcfdd1ae12c5c', false),
 ('116 ga_ws_asset_maintenance_history', 'public.ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)', '1bb573384f78f6a4a5c7acb728864ebf', false),
 ('116 ga_ws_asset_repair_summary', 'public.ga_ws_asset_repair_summary(text,uuid,text,integer,integer)', '679aeaca607b511ee9e824b84669a82e', false),
 ('116 ga_ws_asset_move_open_requests', 'public.ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)', 'c4bfe51d6b7a7f74009a44a8b39a8e0a', false),
 ('116 ga_ws_asset_move_preview', 'public.ga_ws_asset_move_preview(text,uuid)', '19d65ef390bf47df91d9bed734ab5b35', false),
 ('116 ga_ws_asset_unlinked_work_orders', 'public.ga_ws_asset_unlinked_work_orders(text,uuid,uuid)', 'c6c588a8df07e70debe02014e13705af', false),
 ('116 ga_ws_open_order_count', 'public.ga_ws_open_order_count(text,uuid)', '1f13f8b84d5cf98171ec5b84d1dd1609', false),
 ('116 ga_ws_lock_asset', 'public.ga_ws_lock_asset(text,uuid)', 'd54b57b7652a9ec96e7b332972125ae3', false),
 ('116 ga_ws_category_usage', 'public.ga_ws_category_usage(ga_category_kind,uuid)', 'ab9d7870510d99cbba64bf242c155f85', false),
 ('116 ga_ws_correct_asset_store', 'public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)', '18736348049a1875e78dd5fab5a901bf', false),
 ('116 ga_ws_restore_asset', 'public.ga_ws_restore_asset(text,uuid,text,timestamp with time zone)', 'ee1441249daf6d118feb816f0d635358', false),
 ('116 ga_ws_onboarding_list', 'public.ga_ws_onboarding_list(text[],text,uuid,text,integer,integer)', '1e18f56fb447aacde3909069397f61b5', false),
 ('116 ga_ws_onboarding_progress', 'public.ga_ws_onboarding_progress(uuid,boolean)', '89ca6500324a67182fd3ea6bd88d830a', false),
 ('116 ga_ws_review_onboarding', 'public.ga_ws_review_onboarding(text,uuid,text,text)', '3242536c1c850cec1995f9cf100853ce', false),
 ('116 ga_ws_submit_onboarding_photo', 'public.ga_ws_submit_onboarding_photo(text,uuid,text,text,text,text,bigint)', 'aa30e432c18b361d6947eba7cad91bc0', false),
 ('116 ga_ws_req_create', 'public.ga_ws_req_create(jsonb,text)', '3b669ebc032d03f22987556d85896b35', false),
 ('116 ga_ws_transfer_create', 'public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', 'aec5baa93adf4f1b5cb979cc2a687f7b', false),
 ('116 ga_ws_transfer_confirm_receive', 'public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)', '777201d8f4cbe35f41bf8ffc63bbc388', false),
 ('116 ga_validate_facility', 'public.ga_validate_facility()', 'c5f1ae30953a98433ed5c20976ed3690', false),
 ('117 ga_validate_part_target_compatibility', 'public.ga_validate_part_target_compatibility()', 'aa2533bdc8c2bed85a17f52411461ade', false),
 ('117 ga_ws_replace_target_compat', 'public.ga_ws_replace_target_compat(text,uuid,uuid[],text)', '6cdd4854d2e0eff7bca97aa3797dcb29', false),
 ('117 ga_soft_delete_part', 'public.ga_soft_delete_part(uuid,text)', '3ec180c3861431b60d4e7a61f6af7c46', false),
 ('117 ga_ws_delete_part', 'public.ga_ws_delete_part(uuid,text)', '787238d3c804d3cd719ed5ce2648209d', false),
 ('117 ga_validate_part', 'public.ga_validate_part()', '0f93817339fc1c643debb0355601cbd2', false),
 ('117 ga_ws_update_part_guarded', 'public.ga_ws_update_part_guarded(uuid,jsonb,timestamp with time zone)', 'f7a97dea226d453e906fb97c2b48b4dc', false),
 ('117 ga_ws_save_template', 'public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)', 'efcad5e1dfed085dfb26d3d1710d0d3c', false),
 ('117 ga_ws_delete_template', 'public.ga_ws_delete_template(text,uuid,text)', '9ac8d1827b08c8283ee0ef7333616b18', false),
 ('117 ga_ws_link_equipment_to_template', 'public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)', '459e96df20eb4536989ec04ed960990f', false),
 ('117 ga_soft_delete_equipment_template', 'public.ga_soft_delete_equipment_template(uuid,text)', '118698ce2a4179a20e281e2f0a04f9b7', false),
 ('117 ga_ws_template_label_note_set', 'public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)', '724cf0d4a54937b87db4e5058921a2a7', false),
 ('117 ga_ws_template_label_image_set', 'public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)', '276c53c6e839048be567186cc0464846', false),
 ('117 ga_ws_template_label_image_clear', 'public.ga_ws_template_label_image_clear(uuid)', '5ada40f907dd49966b5ffa4248f4fbdc', false),
 ('118 ga_category_table_name（116 版）', 'public.ga_category_table_name(ga_category_kind)', '350cec3580f168ff8e2e2b35e9e6042a', false),
 ('118 ga_category_before_write（116 版）', 'public.ga_category_before_write()', '51047018a50f03e33bb27c3822c9705f', false),
 ('118 ga_ws_category_usage（116 版）', 'public.ga_ws_category_usage(ga_category_kind,uuid)', '0faf0b1db026fd6251333bc5170539d2', false),
 ('118 ga_ws_set_category_active', 'public.ga_ws_set_category_active(ga_category_kind,uuid,boolean,timestamp with time zone)', '2bcf6f96e8e4a5ef493f639b65c9a5ec', false),
 ('118 ga_ws_delete_category', 'public.ga_ws_delete_category(ga_category_kind,uuid)', '62943c9ec39dce63036f71202cdbdcf8', false),
 ('118 ga_po_make_card（10 參數版；125 套用後沒有這版就略過）', 'public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)', '0ed2ec94f3fe252f2261070ea41a6e42', true),
 ('118 ga_po_make_card（12 參數版，125 套用後才有；沒有就略過）', 'public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)', '0959146ab1ea29e2738635a79d251829', true),
 ('118 ga_dev_cleanup_m7m8_purchasing（DEV 專用；正式區沒有就略過）', 'public.ga_dev_cleanup_m7m8_purchasing(text)', 'ba9120d3f1aa6ee576a5686de890bbf2', true),
 ('118 刪除 ga_next_equipment_asset_code', 'public.ga_next_equipment_asset_code(uuid,date)', '3476df975fd1bc4512bb931597548d5e', false),
 ('118 刪除 ga_equipment_level2_category_code', 'public.ga_equipment_level2_category_code(uuid)', '4de4ef83b41ae3886f90a91c601fbd96', false),
 ('118 刪除 ga_po_make_equipment', 'public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)', 'e0e56e3e2cbc914f979fb49bf2bbdabd', false),
 ('118 刪除 ga_validate_equipment_template', 'public.ga_validate_equipment_template()', 'a9b8e38b785bf792770d8deae97abcba', false),
 ('118 刪除 ga_validate_part_compatibility', 'public.ga_validate_part_compatibility()', '83d6b19d27961b46bc91fbfb36d7a1d1', false),
 ('118 刪除 ga_soft_delete_part_compatibility', 'public.ga_soft_delete_part_compatibility(uuid,text)', '4005f319282a4b3c32b940bc00c7f460', false),
 ('118 刪除 ga_is_active_equipment_category', 'public.ga_is_active_equipment_category(uuid)', 'faa980a37fb5b48314e0e7b72ae0aea1', false),
 ('118 刪除 ga_is_active_part_category', 'public.ga_is_active_part_category(uuid)', 'c2d3f2a702aff9ab8d2e2bb769c74b09', false),
 ('118 刪除 ga_parts_check_equipment_template', 'public.ga_parts_check_equipment_template()', '355bf9c5fcf25d8580518f582d8f65ff', false),
 ('118 刪除 ga_ws_save_template（117 停用版）', 'public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)', 'ec63793cc05fb5b4622e04ff84074ae5', false),
 ('118 刪除 ga_ws_delete_template（117 停用版）', 'public.ga_ws_delete_template(text,uuid,text)', 'ec63793cc05fb5b4622e04ff84074ae5', false),
 ('118 刪除 ga_ws_link_equipment_to_template（117 停用版）', 'public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)', 'ec63793cc05fb5b4622e04ff84074ae5', false),
 ('118 刪除 ga_soft_delete_equipment_template（117 停用版）', 'public.ga_soft_delete_equipment_template(uuid,text)', 'ec63793cc05fb5b4622e04ff84074ae5', false),
 ('118 刪除 ga_ws_template_label_note_set（117 停用版）', 'public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)', 'ec63793cc05fb5b4622e04ff84074ae5', false),
 ('118 刪除 ga_ws_template_label_image_set（117 停用版）', 'public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)', 'ec63793cc05fb5b4622e04ff84074ae5', false),
 ('118 刪除 ga_ws_template_label_image_clear（117 停用版）', 'public.ga_ws_template_label_image_clear(uuid)', 'ec63793cc05fb5b4622e04ff84074ae5', false)
)
SELECT 'md5' AS kind, label AS item,
  CASE WHEN to_regprocedure(sig) IS NULL THEN (CASE WHEN optional THEN 'MISSING（可略過）' ELSE 'MISSING' END) ELSE (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)) END AS actual,
  expect,
  ((to_regprocedure(sig) IS NULL AND optional) OR (to_regprocedure(sig) IS NOT NULL AND (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)) = expect)) AS ok
FROM fn
UNION ALL
SELECT 'prereq', '112～115 已套用（卡號函式、建卡函式、選卡出庫、設施卡判斷函式存在）',
  CASE WHEN to_regprocedure('public.ga_next_card_no(uuid,date)') IS NOT NULL AND (to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NOT NULL OR to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)') IS NOT NULL)
        AND to_regprocedure('public.ga_ws_req_card_issue(uuid,jsonb,text,text,text)') IS NOT NULL AND to_regprocedure('public.ga_equipment_is_facility(uuid)') IS NOT NULL THEN 'present' ELSE 'MISSING' END, 'present',
  to_regprocedure('public.ga_next_card_no(uuid,date)') IS NOT NULL AND (to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NOT NULL OR to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)') IS NOT NULL)
        AND to_regprocedure('public.ga_ws_req_card_issue(uuid,jsonb,text,text,text)') IS NOT NULL AND to_regprocedure('public.ga_equipment_is_facility(uuid)') IS NOT NULL
UNION ALL
SELECT 'prereq', '品號保固月數與貼標說明欄位、品類保固旗標存在（112）',
  CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'ga_parts' AND column_name IN ('default_warranty_months', 'label_position_note')) OR (table_name = 'ga_item_categories' AND column_name = 'requires_warranty'))) = 3 THEN 'present' ELSE 'MISSING' END, 'present',
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'ga_parts' AND column_name IN ('default_warranty_months', 'label_position_note')) OR (table_name = 'ga_item_categories' AND column_name = 'requires_warranty'))) = 3
UNION ALL
SELECT 'prereq', '117b 已套用（ga_part_is_facility 存在、idx_ga_equipment_asset_code_prefix 存在；118 沒套 117b 會中止）',
  CASE WHEN to_regprocedure('public.ga_part_is_facility(uuid)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'ga_equipment' AND indexname = 'idx_ga_equipment_asset_code_prefix') THEN 'present' ELSE 'MISSING' END, 'present',
  to_regprocedure('public.ga_part_is_facility(uuid)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'ga_equipment' AND indexname = 'idx_ga_equipment_asset_code_prefix')
UNION ALL
SELECT 'notyet', '116 尚未套用：ga_service_requests.facility_id 還在', CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_service_requests' AND column_name = 'facility_id') THEN 'present' ELSE 'absent' END, 'present',
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_service_requests' AND column_name = 'facility_id')
UNION ALL
SELECT 'notyet', '117 尚未套用：ga_ws_save_template 還沒停用', CASE WHEN COALESCE((SELECT position('TEMPLATE_RETIRED' IN prosrc) > 0 FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)')), false) THEN 'RETIRED' ELSE 'active' END, 'active',
  NOT COALESCE((SELECT position('TEMPLATE_RETIRED' IN prosrc) > 0 FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)')), false)
UNION ALL
SELECT 'count', '116 資料前置：需求單指向設施（預期 0；116 套用前才有 facility_id 欄位可查）',
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_service_requests' AND column_name = 'facility_id')
       THEN (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_service_requests where facility_id is not null or resource_type = ''FACILITY''', false, true, '')))[1]::text ELSE 'n/a' END, '0',
  true
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '116 資料前置：資產類型 FACILITY 的異動事件' AS item, ((SELECT count(*)::text FROM ga_asset_events WHERE asset_type = 'FACILITY'))::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '116 資料前置：資產類型 FACILITY 的轉移單' AS item, ((SELECT count(*)::text FROM ga_asset_transfers WHERE asset_type = 'FACILITY'))::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '116 資料前置：資產類型 FACILITY 的搬移紀錄' AS item, ((SELECT count(*)::text FROM ga_asset_transfer_moved_requests WHERE asset_type = 'FACILITY'))::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '116 資料前置：FACILITY 附件紀錄' AS item, ((SELECT count(*)::text FROM ga_resource_attachments WHERE resource_type = 'FACILITY'))::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '117 資料前置：相容性表不是 PART 的資料' AS item, ((SELECT count(*)::text FROM ga_part_target_compatibilities WHERE target_type <> 'PART'))::text AS v) s
UNION ALL SELECT 'count', '舊設施表筆數（設施、設施分類、設施範本；正式區預期設施 0）', (SELECT count(*)::text FROM ga_facilities) || ' / ' || (SELECT count(*)::text FROM ga_facility_categories) || ' / ' || (SELECT count(*)::text FROM ga_facility_templates), '0 / - / -', true
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：ga_equipment_categories（預期 0）' AS item, (CASE WHEN to_regclass('public.ga_equipment_categories') IS NULL THEN 'dropped' ELSE (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_equipment_categories', false, true, '')))[1]::text END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：ga_equipment_templates（預期 0）' AS item, (CASE WHEN to_regclass('public.ga_equipment_templates') IS NULL THEN 'dropped' ELSE (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_equipment_templates', false, true, '')))[1]::text END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：ga_asset_code_sequences（預期 0）' AS item, (CASE WHEN to_regclass('public.ga_asset_code_sequences') IS NULL THEN 'dropped' ELSE (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_asset_code_sequences', false, true, '')))[1]::text END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：ga_parts.category_id 有值的品號（預期 0；ga_parts 本身有幾筆都可以）' AS item, (CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'category_id') THEN (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_parts where category_id is not null', false, true, '')))[1]::text ELSE 'dropped' END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：ga_parts.equipment_template_id 有值的品號（預期 0）' AS item, (CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'equipment_template_id') THEN (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_parts where equipment_template_id is not null', false, true, '')))[1]::text ELSE 'dropped' END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：未刪除設備卡帶舊 category_id 或 template_id（預期 0）' AS item, (CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'category_id') THEN (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_equipment where deleted_at is null and (category_id is not null or template_id is not null)', false, true, '')))[1]::text ELSE 'dropped' END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：採購品項帶舊 equipment_template_id（預期 0）' AS item, (CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_purchase_order_items' AND column_name = 'equipment_template_id') THEN (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_purchase_order_items where equipment_template_id is not null', false, true, '')))[1]::text ELSE 'dropped' END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：配發單帶舊 equipment_template_id（預期 0）' AS item, (CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_stock_dispatches' AND column_name = 'equipment_template_id') THEN (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_stock_dispatches where equipment_template_id is not null', false, true, '')))[1]::text ELSE 'dropped' END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：ga_part_categories 除了 OPENING-EQUIP 的筆數（預期 0）' AS item, (CASE WHEN to_regclass('public.ga_part_categories') IS NULL THEN 'dropped' ELSE (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_part_categories where code <> ''OPENING-EQUIP''', false, true, '')))[1]::text END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '118 資料前置：OPENING-EQUIP 被品號引用的筆數（預期 0）' AS item, (CASE WHEN to_regclass('public.ga_part_categories') IS NULL THEN 'dropped' ELSE (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_parts p join public.ga_part_categories c on c.id = p.category_id where c.code = ''OPENING-EQUIP''', false, true, '')))[1]::text END)::text AS v) s
UNION ALL SELECT 'count', s.item, s.v, '0', s.v IN ('0', 'dropped', 'n/a') FROM (SELECT '設備未刪除筆數（正式區預期 0）' AS item, ((SELECT count(*)::text FROM ga_equipment WHERE deleted_at IS NULL))::text AS v) s
UNION ALL SELECT 'info', '118 前置：持有 facility_category.view／manage 的角色（M8 不再自動補 item_master 權限；請看名單決定要不要另外給）',
  COALESCE((SELECT string_agg(r.code || ':' || p.code, ', ' ORDER BY r.code, p.code) FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE rp.is_allowed AND p.code IN ('general_affairs.facility_category.view', 'general_affairs.facility_category.manage')), '（沒有角色持有）'), '由使用者決定', true;
