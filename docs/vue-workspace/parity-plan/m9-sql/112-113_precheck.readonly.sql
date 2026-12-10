-- 正式區 112～113 套用前唯讀核對（只有 SELECT；以 BEGIN READ ONLY … ROLLBACK 包起來執行）。
-- 預期值是 DEV 在 99～111 之後的函式本文 md5（2026-12-06 於 DEV 取得）；正式區套用同一組補丁後理論上一致，套用前必須實測：任何一列 ok 為 false，就先查原因，不要硬套（補丁的 md5 守衛也會整支中止）。
-- 112、113 之間、之後都可以重跑：函式已是新版時對應的列會顯示 ok=false（那是「已套用」，不是錯誤），請改看各補丁的 .verify.sql。
WITH fn(label, sig, expect) AS (VALUES
 ('112 ga_ws_item_category_save', 'public.ga_ws_item_category_save(uuid,jsonb,timestamp with time zone)', '08003a7415ffb2ffc3a53b02eaca2da1'),
 ('112 ga_item_needs_card(4)', 'public.ga_item_needs_card(text,numeric,boolean,numeric)', '367aaf329df1905d34ac99f62e42684b'),
 ('112 ga_item_mgmt_guard', 'public.ga_item_mgmt_guard()', '52b9eae9d5b498e96bb8395e1f05eb4f'),
 ('113 ga_validate_equipment', 'public.ga_validate_equipment()', 'ac4c6113f8cd603242fb36de087ae042'),
 ('113 ga_po_check_ready', 'public.ga_po_check_ready(uuid)', 'e88c2e65d47ea9298e6df0f9b3a5538a'),
 ('113 ga_po_items_apply（110 版）', 'public.ga_po_items_apply(uuid,jsonb)', '4e39e6aa6a90bb36db342dc35005a8f1'),
 ('113 ga_po_data', 'public.ga_po_data(uuid)', '5b0ee697a01384f3280c559880e5fd36'),
 ('113 ga_po_dispatch_data', 'public.ga_po_dispatch_data(uuid)', 'ab14017738450d91307a24fd84571a00'),
 ('113 ga_ws_po_receipts_get', 'public.ga_ws_po_receipts_get(uuid)', 'b73352121b25549d2add2000ebc075b2'),
 ('113 ga_po_receipt_data', 'public.ga_po_receipt_data(uuid)', '201860ae666b27dbcdc1632b8bed820e'),
 ('113 ga_po_serial_conflict', 'public.ga_po_serial_conflict(uuid,text,uuid)', '1dbb9eb1f0137c827db7e07dccfe8147'),
 ('113 ga_ws_onboarding_set_serial', 'public.ga_ws_onboarding_set_serial(uuid,text,text)', '752330a171d8fb039c15ac93792e7a4a'),
 ('113 ga_ws_po_receive', 'public.ga_ws_po_receive(uuid,jsonb,jsonb,text)', 'ff0bec8ce6a88e32659e7968033fe965'),
 ('113 ga_ws_po_dispatch', 'public.ga_ws_po_dispatch(uuid,uuid,numeric,uuid,text,uuid,jsonb,text,text)', '7f6ad0cab4ceca09fe8126b007b1dad3'),
 ('113 ga_ws_po_receipt_void', 'public.ga_ws_po_receipt_void(uuid,uuid,text,text,timestamp with time zone)', '541552c68eca440f55ba8e05ecf88d06'),
 ('113 ga_ws_inv_post', 'public.ga_ws_inv_post(text,uuid,uuid,numeric,text,text,text,text,timestamp with time zone,text,uuid,jsonb)', 'd3c174eee2a32e74f8e10330e0edd544'),
 ('113 ga_ws_inv_add_location_parts', 'public.ga_ws_inv_add_location_parts(uuid,jsonb)', '771d45d3fbaba6b2bdbd2b6daadbdbbc'),
 ('113 ga_ws_transfer_confirm_receive（104 版）', 'public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)', '2989b9857209ab5f5bac55502faaa557'),
 ('113 ga_ws_transfer_create（104 版 9 參數）', 'public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', '6aa1a78c19820e5a4de54e93422f84e3'),
 ('113 ga_scrap_equipment_problem（104 版）', 'public.ga_scrap_equipment_problem(uuid,uuid)', 'e015f98cbdd180677717c683e1b930bd'),
 ('113 ga_ws_scrap_candidates（104 版）', 'public.ga_ws_scrap_candidates(text,uuid,integer)', 'bd1b7b99d7e89b18517eb5c37fab5e62')
)
SELECT 'md5' AS kind, label AS item,
  CASE WHEN to_regprocedure(sig) IS NULL THEN 'MISSING' ELSE (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)) END AS actual,
  expect,
  (to_regprocedure(sig) IS NOT NULL AND (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)) = expect) AS ok
FROM fn
UNION ALL
SELECT 'table', t, CASE WHEN to_regclass('public.' || t) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regclass('public.' || t) IS NOT NULL
FROM unnest(ARRAY['ga_item_categories', 'ga_item_mgmt_categories', 'ga_parts', 'ga_equipment', 'ga_asset_events', 'ga_asset_transfers', 'ga_purchase_orders', 'ga_purchase_order_items', 'ga_purchase_receipt_items', 'ga_inventory_locations', 'ga_m7m8_function_backups']) t
UNION ALL
SELECT 'notyet', '新物件 ' || t || ' 尚未存在', CASE WHEN to_regclass('public.' || t) IS NULL THEN 'absent' ELSE 'EXISTS' END, 'absent', to_regclass('public.' || t) IS NULL
FROM unnest(ARRAY['ga_card_no_seq', 'ga_part_label_images']) t
UNION ALL
SELECT 'notyet', '新欄位 ga_item_categories.requires_* 尚未存在', COALESCE((SELECT string_agg(column_name, ',') FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name LIKE 'requires\_%'), 'none'), 'none',
  NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name LIKE 'requires\_%')
UNION ALL
SELECT 'collision', '07 設施品類代碼被其他管理分類佔用的', COALESCE((SELECT string_agg(code || '@' || mgmt_code, ',') FROM ga_item_categories WHERE code IN ('SIGN', 'AIRC', 'CNTR', 'RENO') AND mgmt_code <> '07'), 'none'), 'none',
  NOT EXISTS (SELECT 1 FROM ga_item_categories WHERE code IN ('SIGN', 'AIRC', 'CNTR', 'RENO') AND mgmt_code <> '07')
UNION ALL
SELECT 'collision', '管理分類 07 尚未存在', (SELECT count(*)::text FROM ga_item_mgmt_categories WHERE code = '07'), '0', NOT EXISTS (SELECT 1 FROM ga_item_mgmt_categories WHERE code = '07')
UNION ALL
SELECT 'func', s, CASE WHEN to_regprocedure(s) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regprocedure(s) IS NOT NULL
FROM unnest(ARRAY['public.ga_assign_equipment_property(uuid,text,uuid,integer,numeric,numeric,text,text)', 'public.ga_po_item_gross_unit_price_base(uuid)', 'public.ga_next_part_code(uuid)', 'public.ga_wf_num(text,numeric)', 'public.ga_ws_actor_name(uuid)', 'public.current_user_has_permission(character varying)']) s
UNION ALL
SELECT 'count', '設備未刪除筆數（正式區預期 0）', (SELECT count(*)::text FROM ga_equipment WHERE deleted_at IS NULL), '0', true
UNION ALL
SELECT 'count', '採購單／品號 筆數', (SELECT count(*)::text FROM ga_purchase_orders) || ' / ' || (SELECT count(*)::text FROM ga_parts), '-', true
UNION ALL
SELECT 'count', '設備狀態不在原 5 種的筆數（預期 0）', (SELECT count(*)::text FROM ga_equipment WHERE status NOT IN ('ACTIVE', 'TEMPORARILY_STOPPED', 'SPARE', 'RETIRED', 'SCRAPPED')), '0', NOT EXISTS (SELECT 1 FROM ga_equipment WHERE status NOT IN ('ACTIVE', 'TEMPORARILY_STOPPED', 'SPARE', 'RETIRED', 'SCRAPPED'));
