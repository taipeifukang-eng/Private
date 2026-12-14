-- 第二批 G 組 DEV 專用：清除 GAP1G 測試資料（只放 DEV，不寫正式區補丁）。
-- 為什麼另做一支：同時在跑的其他測試套件會用預設標記（[自動測試]M7M8 T%）全域清除；G 組測試的採購單備註、品號、廠商、庫存位置名稱帶 GAP1G- 標記，
-- 並用這支只清自己的（標記一定要以 GAP1G- 開頭）。會一起清除這些採購單建出的設備卡與其事件、進貨單與確認單；部門收貨人與測試帳號由測試自己的 teardown 清。
CREATE OR REPLACE FUNCTION public.ga_dev_cleanup_gap1g(p_marker text DEFAULT 'GAP1G-%')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_po uuid[];
  v_eq uuid[];
  v_n_po integer := 0;
  v_n_eq integer := 0;
  v_n_vendor integer := 0;
  v_n_part integer := 0;
  v_n_loc integer := 0;
BEGIN
  IF p_marker IS NULL OR left(p_marker, 6) <> 'GAP1G-' THEN RAISE EXCEPTION '只能清除帶 GAP1G- 標記的測試資料'; END IF;
  SELECT COALESCE(array_agg(DISTINCT o.id), '{}') INTO v_po FROM public.ga_purchase_orders o
   WHERE o.notes LIKE p_marker OR o.vendor_name_snapshot LIKE p_marker
      OR EXISTS (SELECT 1 FROM public.ga_vendors v WHERE v.id = o.vendor_id AND v.name LIKE p_marker)
      OR EXISTS (SELECT 1 FROM public.ga_purchase_order_items i WHERE i.po_id = o.id AND i.item_name LIKE p_marker);
  SELECT COALESCE(array_agg(e.id), '{}') INTO v_eq FROM public.ga_equipment e
   WHERE e.source_purchase_order_id = ANY (v_po) OR e.name LIKE p_marker;
  IF cardinality(v_eq) > 0 THEN
    DELETE FROM public.ga_resource_attachments WHERE resource_id = ANY (v_eq);
    IF to_regclass('public.ga_property_events') IS NOT NULL THEN
      ALTER TABLE public.ga_property_events DISABLE TRIGGER trg_ga_property_events_immutable;
      DELETE FROM public.ga_property_events WHERE equipment_id = ANY (v_eq);
      ALTER TABLE public.ga_property_events ENABLE TRIGGER trg_ga_property_events_immutable;
    END IF;
    IF to_regclass('public.ga_equipment_serial_events') IS NOT NULL THEN DELETE FROM public.ga_equipment_serial_events WHERE equipment_id = ANY (v_eq); END IF;
    DELETE FROM public.ga_asset_events WHERE asset_id = ANY (v_eq);
    DELETE FROM public.ga_asset_transfers WHERE asset_id = ANY (v_eq);
    DELETE FROM public.ga_equipment_scrap_orders WHERE equipment_id = ANY (v_eq);
    DELETE FROM public.ga_card_issue_items WHERE equipment_id = ANY (v_eq);
    DELETE FROM public.ga_handover_items WHERE equipment_id = ANY (v_eq);
    DELETE FROM public.ga_stocktake_items WHERE equipment_id = ANY (v_eq);
    DELETE FROM public.ga_equipment WHERE id = ANY (v_eq);
    GET DIAGNOSTICS v_n_eq = ROW_COUNT;
  END IF;
  IF cardinality(v_po) > 0 THEN
    DELETE FROM public.ga_purchase_receipt_items WHERE receipt_id IN (SELECT id FROM public.ga_purchase_receipts WHERE po_id = ANY (v_po));
    DELETE FROM public.ga_purchase_receipts WHERE po_id = ANY (v_po);
    ALTER TABLE public.ga_purchase_order_events DISABLE TRIGGER trg_ga_po_events_immutable;
    DELETE FROM public.ga_purchase_orders WHERE id = ANY (v_po);
    GET DIAGNOSTICS v_n_po = ROW_COUNT;
    ALTER TABLE public.ga_purchase_order_events ENABLE TRIGGER trg_ga_po_events_immutable;
  END IF;
  DELETE FROM public.ga_vendors v WHERE v.name LIKE p_marker AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders o WHERE o.vendor_id = v.id);
  GET DIAGNOSTICS v_n_vendor = ROW_COUNT;
  DELETE FROM public.ga_parts p WHERE p.name LIKE p_marker AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_order_items i WHERE i.part_id = p.id) AND NOT EXISTS (SELECT 1 FROM public.ga_equipment e WHERE e.part_id = p.id);
  GET DIAGNOSTICS v_n_part = ROW_COUNT;
  DELETE FROM public.ga_inventory_locations l WHERE l.name LIKE p_marker AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders o WHERE o.receiving_location_id = l.id);
  GET DIAGNOSTICS v_n_loc = ROW_COUNT;
  RETURN jsonb_build_object('purchase_orders', v_n_po, 'equipment', v_n_eq, 'vendors', v_n_vendor, 'parts', v_n_part, 'locations', v_n_loc);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_dev_cleanup_gap1g(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_dev_cleanup_gap1g(text) TO service_role;
