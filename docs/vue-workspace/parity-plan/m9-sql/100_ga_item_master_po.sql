-- M9 正式區補丁 100：採購建卡接上品號與財產編號（DEV 已實跑：supabase/workspace-dev/20261204110000_ga_item_master_po.sql；正式區尚未套用，等使用者同意）。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md。
-- 前置：99_ga_item_master_foundation.sql 必須已套用（缺函式或欄位就中止）。
-- 白話：只替換一個函式 ga_po_make_equipment（簽章不變；到貨直接建設備與配發兩條路徑共用，所以不動 ga_ws_po_receive、ga_ws_po_dispatch）。
--   1. 建設備時寫入 part_id（採購品項的料件）、acquisition_amount_net（未稅單價）、acquisition_amount_gross（採購品項換算成每基本單位的含稅單價，不含運費與調整分攤）。
--   2. 建卡後呼叫 ga_assign_equipment_property 判斷：含稅單價 >= 80,000 且耐用 >= 2 年列帳（1）；>= 20,000 列管（8）；資訊儲存設備至少列管；其餘不編財產編號。
--      同一採購品項共用流水，訂購數量（基本單位）>= 2 用 3 碼子編碼；需要財產編號卻沒有資產分類碼時回 422 ASSET_CLASS_REQUIRED（中文說明）。
--   3. 資產編號 asset_code 仍由 ga_validate_equipment 觸發器依原規則產生，完全不動；新建設備建檔狀態為 DRAFT（到「建檔確認」勾選後才鎖定）。
-- 守衛：函式本文（忽略 CR）md5 必須是原版（882da03d24ab79fcfd3fe274c9c45656，即 34-b4 的版本）或已是 100 版（07a6af9eaf57653ab13c6e0df47a4cd1），否則中止、不改任何東西。不改任何資料列。可重複執行。
-- 還原：100_ga_item_master_po.rollback.sql。驗證（唯讀）：100_ga_item_master_po.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE v text;
BEGIN
  IF to_regprocedure('public.ga_assign_equipment_property(uuid,text,uuid,integer,numeric,numeric,text,text)') IS NULL
     OR to_regprocedure('public.ga_po_item_gross_unit_price_base(uuid)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：請先套用 99_ga_item_master_foundation.sql';
  END IF;
  IF to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION 'Missing function ga_po_make_equipment'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)');
  IF v NOT IN ('882da03d24ab79fcfd3fe274c9c45656','07a6af9eaf57653ab13c6e0df47a4cd1') THEN RAISE EXCEPTION 'ga_po_make_equipment 不是原版也不是 100 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ga_po_make_equipment(
  p_template_id uuid, p_store_id uuid, p_serial text, p_receipt_date date, p_unit_price numeric,
  p_po_id uuid, p_po_item_id uuid, p_receipt_item_id uuid, p_dispatch_id uuid, p_request_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_t public.ga_equipment_templates%ROWTYPE;
  v_c public.ga_equipment_categories%ROWTYPE;
  v_po public.ga_purchase_orders%ROWTYPE;
  v_item public.ga_purchase_order_items%ROWTYPE;
  v_vname text;
  v_months integer;
  v_id uuid;
  v_serial text := ga_normalize_optional_text(p_serial);
  v_gross numeric;
  v_qty integer;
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
  -- 商品主檔：採購品項的料件、含稅取得金額（每基本單位含稅單價；不含運費與調整分攤）
  SELECT * INTO v_item FROM public.ga_purchase_order_items WHERE id = p_po_item_id;
  v_gross := public.ga_po_item_gross_unit_price_base(p_po_item_id);
  IF v_gross IS NULL THEN v_gross := p_unit_price * (1 + public.ga_wf_num('po_tax_rate', 0.05)); END IF;
  v_gross := round(v_gross, 2);
  INSERT INTO public.ga_equipment (store_id, category_id, template_id, name, brand, model, serial_number, status, purpose, specs, purchased_at, purchase_amount,
                                   has_warranty, warranty_start_date, warranty_end_date, notes, vendor_id, vendor_name_snapshot,
                                   source_purchase_order_id, source_po_item_id, source_receipt_item_id, source_dispatch_id, source_request_id,
                                   part_id, acquisition_amount_net, acquisition_amount_gross)
  VALUES (p_store_id, v_t.category_id, v_t.id, v_t.name, v_t.brand, v_t.model, v_serial, 'ACTIVE', v_t.description, COALESCE(v_t.specs, '{}'::jsonb), p_receipt_date, p_unit_price,
          v_months IS NOT NULL, p_receipt_date, CASE WHEN v_months IS NOT NULL THEN (p_receipt_date + make_interval(months => v_months))::date END,
          '採購單 ' || v_po.po_no || ' 驗入建立；購價為未稅單價', v_po.vendor_id, v_vname,
          p_po_id, p_po_item_id, p_receipt_item_id, p_dispatch_id, p_request_id,
          v_item.part_id, p_unit_price, v_gross)
  RETURNING id INTO v_id;
  -- 財產編號：同一採購品項為同一批（共用流水），批次數量 = 該品項訂購數量換算成基本單位（無條件進位，至少 1）。
  v_qty := GREATEST(1, ceil(COALESCE(v_item.quantity_base, 1))::integer);
  BEGIN
    PERFORM public.ga_assign_equipment_property(v_id, 'PO_ITEM', COALESCE(p_po_item_id, gen_random_uuid()), v_qty, v_gross, NULL, NULL, NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'ASSET_CLASS_REQUIRED%' THEN
      IF v_item.part_id IS NULL THEN
        PERFORM public.ga_po_raise(422, 'ASSET_CLASS_REQUIRED', '「' || COALESCE(v_item.item_name, v_t.name) || '」單價達列帳或列管門檻，需要財產編號，但這個採購品項沒有選料件（自由品名拿不到資產分類碼）。請把採購單這一項改選已指定品類的料件後再到貨');
      END IF;
      PERFORM public.ga_po_raise(422, 'ASSET_CLASS_REQUIRED', '「' || COALESCE(v_item.item_name, v_t.name) || '」單價達列帳或列管門檻（或屬資訊儲存設備），需要財產編號，但還沒有資產分類碼。請先到「商品主檔設定」為這個品類設定預設資產分類碼，並確認料件已指定品類');
    END IF;
    RAISE;
  END;
  RETURN v_id;
END;
$$;

-- 財產事件類型加入 ASSET_CLASS_SET（選資產分類碼留事件）。事件表建立時的內嵌 CHECK 約束名稱不一定固定，用內容找出來換掉；已含新類型就略過。
DO $$
DECLARE v_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ga_property_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%ASSET_CLASS_SET%') THEN RETURN; END IF;
  FOR v_name IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.ga_property_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%JUDGEMENT_CHANGED%' LOOP
    EXECUTE format('ALTER TABLE public.ga_property_events DROP CONSTRAINT %I', v_name);
  END LOOP;
  ALTER TABLE public.ga_property_events ADD CONSTRAINT ga_property_events_event_type_check CHECK (event_type IN ('JUDGEMENT_CHANGED', 'PROPERTY_NO_VOIDED', 'PROPERTY_NO_ISSUED', 'INSTALL_CHANGED', 'REGISTRATION_CONFIRMED', 'ASSET_CLASS_SET'));
END $$;

REVOKE ALL ON FUNCTION public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid) TO service_role;
-- 設備詳情「選資產分類碼」：只限還沒產生財產編號、且尚未建檔確認的設備（編號內含分類碼，已產生就要走改判斷重新產生新號）。需要財產管理權限。
CREATE OR REPLACE FUNCTION public.ga_ws_equipment_set_asset_class(p_equipment_id uuid, p_class text, p_expected_updated_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  e ga_equipment%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有財產管理權限'); END IF;
  IF p_class IS NULL OR NOT EXISTS (SELECT 1 FROM ga_asset_classes WHERE code = p_class AND is_active) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇有效的資產分類碼');
  END IF;
  SELECT * INTO e FROM ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到設備'); END IF;
  IF p_expected_updated_at IS NOT NULL AND e.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這件設備已被其他人修改，請重新載入後再儲存');
  END IF;
  IF e.registration_status = 'CONFIRMED' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CONFIRMED_LOCKED', 'error', '這件設備的建檔已確認，不能直接修改，請改走異動流程');
  END IF;
  IF e.property_no IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'PROPERTY_NO_ISSUED', 'error', '財產編號已經產生，分類碼不能直接改；若分類碼選錯，請用「改判斷」重新產生新編號');
  END IF;
  UPDATE ga_equipment SET asset_class_code = p_class WHERE id = e.id;
  INSERT INTO ga_property_events (equipment_id, event_type, from_value, to_value, actor_id, actor_name)
  VALUES (e.id, 'ASSET_CLASS_SET', e.asset_class_code, p_class, v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT to_jsonb(x) FROM (SELECT id, asset_class_code, property_type, property_no, updated_at FROM ga_equipment WHERE id = e.id) x));
END $fn$;
REVOKE ALL ON FUNCTION public.ga_ws_equipment_set_asset_class(uuid, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_equipment_set_asset_class(uuid, text, timestamptz) TO authenticated, service_role;

-- 基礎線函式修正：ga_ws_property_change_judgement 在「只改類別、不重新產號」的路徑會因 v_n 記錄還沒指定而報 record "v_n" is not assigned yet。
-- 把事件紀錄裡的 CASE WHEN v_issue THEN v_n.property_no END 改成直接讀設備目前的財產編號（需要新號時它就是新號）。找不到預期字串就中止。
DO $$
DECLARE
  v_def text;
  v_old text := 'CASE WHEN v_issue THEN v_n.property_no END';
  v_new text := 'CASE WHEN v_issue THEN (SELECT x.property_no FROM ga_equipment x WHERE x.id = e.id) END';
BEGIN
  v_def := pg_get_functiondef('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)'::regprocedure);
  IF position(v_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'ga_ws_property_change_judgement 找不到預期字串，中止（避免改壞）'; END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $$;

COMMIT;
