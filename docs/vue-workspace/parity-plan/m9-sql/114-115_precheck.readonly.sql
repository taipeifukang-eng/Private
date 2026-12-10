-- 正式區 114～115 套用前唯讀核對（只有 SELECT；以 BEGIN READ ONLY … ROLLBACK 包起來執行）。
-- 預期值是 DEV 在 99～111 之後這 4 個函式的本文 md5（2026-12-06 於 DEV 取得；112、113 不會動這 4 個函式，所以 112 之前、之後都能核對）；正式區套用前必須實測：任何一列 ok 為 false，就先查原因，不要硬套（補丁的 md5 守衛也會整支中止）。
-- 114、115 之後重跑：函式已是新版時對應的列會顯示 ok=false（那是「已套用」，不是錯誤），請改看各補丁的 .verify.sql。
-- 前置：114、115 都需要 112、113 已套用（'prereq' 列顯示 present 才可以套用 114、115）。
WITH fn(label, sig, expect) AS (VALUES
 ('114 ga_ws_req_stock_issue', 'public.ga_ws_req_stock_issue(uuid,uuid,uuid,numeric,text,text,text,text,text)', '398f5f8d27af744a3c6cc030ad7d1f98'),
 ('114 ga_ws_wo_issue_part', 'public.ga_ws_wo_issue_part(uuid,uuid,uuid,numeric,text,text,text,text,timestamp with time zone)', 'b8d25b6c6634ffe22e795b6d52f835d3'),
 ('115 ga_ws_property_opening_import（107 版）', 'public.ga_ws_property_opening_import(jsonb,text,text,boolean)', 'f02654efd316ea5161fa69dbe276a6d9'),
 ('115 ga_ws_import_assets（111 版）', 'public.ga_ws_import_assets(jsonb,text,text,boolean)', 'bf9705a97af961975f2401f668553d35')
)
SELECT 'md5' AS kind, label AS item,
  CASE WHEN to_regprocedure(sig) IS NULL THEN 'MISSING' ELSE (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)) END AS actual,
  expect,
  (to_regprocedure(sig) IS NOT NULL AND (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_proc WHERE oid = to_regprocedure(sig)) = expect) AS ok
FROM fn
UNION ALL
SELECT 'prereq', '112、113 已套用（卡號函式、建卡函式存在）', CASE WHEN to_regprocedure('public.ga_next_card_no(uuid,date)') IS NOT NULL AND to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NOT NULL THEN 'present' ELSE 'MISSING' END, 'present',
  to_regprocedure('public.ga_next_card_no(uuid,date)') IS NOT NULL AND to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NOT NULL
UNION ALL
SELECT 'table', t, CASE WHEN to_regclass('public.' || t) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regclass('public.' || t) IS NOT NULL
FROM unnest(ARRAY['ga_service_requests', 'ga_part_fulfillments', 'ga_part_fulfillment_documents', 'ga_equipment', 'ga_asset_events', 'ga_m7m8_function_backups']) t
UNION ALL
SELECT 'notyet', '新物件 ' || t || ' 尚未存在', CASE WHEN to_regclass('public.' || t) IS NULL THEN 'absent' ELSE 'EXISTS' END, 'absent', to_regclass('public.' || t) IS NULL
FROM unnest(ARRAY['ga_card_issues', 'ga_card_issue_items']) t
UNION ALL
SELECT 'notyet', '新函式 ' || s || ' 尚未存在', CASE WHEN to_regprocedure(s) IS NULL THEN 'absent' ELSE 'EXISTS' END, 'absent', to_regprocedure(s) IS NULL
FROM unnest(ARRAY['public.ga_ws_req_card_issue(uuid,jsonb,text,text,text)', 'public.ga_part_is_card_only(uuid)', 'public.ga_next_card_issue_no()']) s
UNION ALL
SELECT 'func', s, CASE WHEN to_regprocedure(s) IS NULL THEN 'MISSING' ELSE 'present' END, 'present', to_regprocedure(s) IS NOT NULL
FROM unnest(ARRAY['public.ga_scrap_equipment_problem(uuid,uuid)', 'public.ga_ful_recompute(uuid)', 'public.ga_rq_is_store_member(uuid,uuid)', 'public.ga_item_needs_card(text,numeric,boolean,numeric)', 'public.ga_assign_part_code(uuid,uuid)']) s
UNION ALL
SELECT 'count', '設備未刪除筆數（正式區預期 0）', (SELECT count(*)::text FROM ga_equipment WHERE deleted_at IS NULL), '0', true
UNION ALL
SELECT 'count', '期初建檔批次筆數', (SELECT count(*)::text FROM ga_property_import_batches), '-', true;
