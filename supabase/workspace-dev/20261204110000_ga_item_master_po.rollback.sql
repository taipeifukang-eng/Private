-- 還原 20261204110000_ga_item_master_po.sql：把 ga_po_make_equipment 換回 20261112120000_m7m8_b4_receipt_dispatch.sql 的版本（不寫品號、財產編號與含稅取得金額）。
-- 已建立的設備與其財產編號不受影響。不還原 ga_ws_property_change_judgement 的修正（那是 bug 修正，換回去會讓「只改類別」路徑再次報錯）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.ga_po_make_equipment(
  p_template_id uuid, p_store_id uuid, p_serial text, p_receipt_date date, p_unit_price numeric,
  p_po_id uuid, p_po_item_id uuid, p_receipt_item_id uuid, p_dispatch_id uuid, p_request_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_t public.ga_equipment_templates%ROWTYPE;
  v_c public.ga_equipment_categories%ROWTYPE;
  v_po public.ga_purchase_orders%ROWTYPE;
  v_vname text;
  v_months integer;
  v_id uuid;
  v_serial text := ga_normalize_optional_text(p_serial);
BEGIN
  SELECT * INTO v_t FROM public.ga_equipment_templates WHERE id = p_template_id AND deleted_at IS NULL AND is_active;
  IF NOT FOUND THEN PERFORM public.ga_po_raise(422, 'TEMPLATE_INVALID', '設備型號不存在或已停用，請改選其他型號'); END IF;
  SELECT * INTO v_c FROM public.ga_equipment_categories WHERE id = v_t.category_id;
  IF v_c.requires_brand AND ga_normalize_optional_text(v_t.brand) IS NULL THEN PERFORM public.ga_po_raise(422, 'TEMPLATE_INCOMPLETE', '設備型號「' || v_t.name || '」沒有品牌，但這個分類要求品牌，請先到設備型號補齊'); END IF;
  IF v_c.requires_model AND ga_normalize_optional_text(v_t.model) IS NULL THEN PERFORM public.ga_po_raise(422, 'TEMPLATE_INCOMPLETE', '設備型號「' || v_t.name || '」沒有型號，但這個分類要求型號，請先到設備型號補齊'); END IF;
  IF v_c.requires_serial_number AND v_serial IS NULL THEN PERFORM public.ga_po_raise(422, 'SERIAL_REQUIRED', '設備型號「' || v_t.name || '」的分類要求填寫序號，配發時請填序號'); END IF;
  -- 資產編號：舊版規則要求分類有「第二層分類代碼」。無法取號就明講，不要讓整批以資料庫原文失敗。
  BEGIN
    PERFORM public.ga_equipment_level2_category_code(v_t.category_id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.ga_po_raise(422, 'ASSET_CODE_UNAVAILABLE', '設備型號「' || v_t.name || '」的分類無法產生資產編號（' || SQLERRM || '），請先到設備分類補齊第二層分類代碼');
  END;
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id;
  SELECT COALESCE(v_po.vendor_name_snapshot, (SELECT name FROM public.ga_vendors WHERE id = v_po.vendor_id)) INTO v_vname;
  v_months := CASE WHEN COALESCE(v_t.default_warranty_months, 0) > 0 THEN v_t.default_warranty_months END;
  INSERT INTO public.ga_equipment (store_id, category_id, template_id, name, brand, model, serial_number, status, purpose, specs, purchased_at, purchase_amount,
                                   has_warranty, warranty_start_date, warranty_end_date, notes, vendor_id, vendor_name_snapshot,
                                   source_purchase_order_id, source_po_item_id, source_receipt_item_id, source_dispatch_id, source_request_id)
  VALUES (p_store_id, v_t.category_id, v_t.id, v_t.name, v_t.brand, v_t.model, v_serial, 'ACTIVE', v_t.description, COALESCE(v_t.specs, '{}'::jsonb), p_receipt_date, p_unit_price,
          v_months IS NOT NULL, p_receipt_date, CASE WHEN v_months IS NOT NULL THEN (p_receipt_date + make_interval(months => v_months))::date END,
          '採購單 ' || v_po.po_no || ' 驗入建立；購價為未稅單價', v_po.vendor_id, v_vname,
          p_po_id, p_po_item_id, p_receipt_item_id, p_dispatch_id, p_request_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.ga_po_make_equipment(uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_po_make_equipment(uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid, uuid) TO service_role;
DROP FUNCTION IF EXISTS public.ga_ws_equipment_set_asset_class(uuid, text, timestamptz);

-- DEV 專用：測試清除函式換回原樣（拿掉財產事件的清除步驟）
DO $$
DECLARE
  v_def text;
  v_old text := 'EXECUTE ''DELETE FROM public.ga_equipment WHERE source_purchase_order_id = ANY ($1)'' USING v_po;';
  v_new text := 'EXECUTE ''ALTER TABLE public.ga_property_events DISABLE TRIGGER trg_ga_property_events_immutable''; '
    || 'EXECUTE ''DELETE FROM public.ga_property_events WHERE equipment_id IN (SELECT id FROM public.ga_equipment WHERE source_purchase_order_id = ANY ($1))'' USING v_po; '
    || 'EXECUTE ''ALTER TABLE public.ga_property_events ENABLE TRIGGER trg_ga_property_events_immutable''; ' || v_old;
BEGIN
  IF to_regprocedure('public.ga_dev_cleanup_m7m8_purchasing(text)') IS NULL THEN RETURN; END IF;
  v_def := pg_get_functiondef('public.ga_dev_cleanup_m7m8_purchasing(text)'::regprocedure);
  IF position(v_new IN v_def) > 0 THEN EXECUTE replace(v_def, v_new, v_old); END IF;
END $$;

DROP FUNCTION IF EXISTS public.ga_dev_cleanup_property_events(uuid[]);

COMMIT;
