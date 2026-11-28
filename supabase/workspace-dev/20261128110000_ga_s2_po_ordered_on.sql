-- 採購單「實際下訂日」（ordered_on，老闆 2026-11-28 問卷 ga-journey-s2，M-GA-S2 F1）：
--   1. ga_purchase_orders 新增 ordered_on（DATE，可空）；已下訂的舊單用下訂事件時間的台北日期回填。
--   2. 觸發器 ga_po_set_ordered_on：下訂時（ordered_at 由空變有值）寫 ordered_on＝交易內旗標 app.ga_po_ordered_on，沒有旗標＝今天（台北）；
--      任何路徑下訂都有 ordered_on。下訂事件時間戳 ordered_at 不動。
--   3. 新函式 ga_ws_po_place_order(id, expected, ordered_on, note)：驗實際下訂日（不可晚於今天、不可早於今天－60 天；可早於採購單建立日），
--      設旗標後呼叫既有 ga_ws_po_action(place_order)。ga_ws_po_action、ga_po_data、ga_ws_po_list 不改。
--   4. 改既有函式（完整新版）：ga_ws_po_receive（到貨日不可早於下訂日改用 ordered_on；其餘含 GAIB1-S3 加掛逐字保留）、
--      ga_ws_po_price_history（下訂日取 ordered_on、排序同、多回 backfilled）。
--   沒有新增權限碼、沒有授權給任何角色。可重複執行。還原：20261128110000_ga_s2_po_ordered_on.rollback.sql（已有補登資料時中止）。
DO $$
DECLARE d text;
BEGIN
  IF to_regclass('public.ga_purchase_orders') IS NULL OR to_regprocedure('public.ga_ws_po_action(uuid,text,timestamp with time zone,text)') IS NULL
     OR to_regprocedure('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)') IS NULL OR to_regprocedure('public.ga_ws_po_price_history(uuid,integer)') IS NULL
     OR to_regprocedure('public.ga_po_err(integer,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請先套用採購單與到貨（M7M8 B4 33、34）';
  END IF;
  IF to_regprocedure('public.ga_ib1_po_header_ext(uuid,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請先套用 ga-improve-b1（含稅單價與調整列，02-ga-improve-b1-po-tax-adjust）';
  END IF;
  d := pg_get_functiondef('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)'::regprocedure);
  IF d NOT LIKE '%DATE_BEFORE_ORDER%' OR d NOT LIKE '%GAIB1-S3%' THEN
    RAISE EXCEPTION 'ga_ws_po_receive 現行定義與預期原版不同（找不到 DATE_BEFORE_ORDER 或 GAIB1-S3 標記），為避免覆蓋被改過的函式而中止；請先用 pg_get_functiondef 比對';
  END IF;
  d := pg_get_functiondef('public.ga_ws_po_price_history(uuid,integer)'::regprocedure);
  IF d NOT LIKE '%ordered_date%' OR d NOT LIKE '%po_price_history_limit%' THEN
    RAISE EXCEPTION 'ga_ws_po_price_history 現行定義與預期原版不同，為避免覆蓋被改過的函式而中止；請先用 pg_get_functiondef 比對';
  END IF;
END $$;

ALTER TABLE public.ga_purchase_orders ADD COLUMN IF NOT EXISTS ordered_on date;
UPDATE public.ga_purchase_orders SET ordered_on = (ordered_at AT TIME ZONE 'Asia/Taipei')::date WHERE ordered_at IS NOT NULL AND ordered_on IS NULL;

CREATE OR REPLACE FUNCTION public.ga_po_set_ordered_on() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF OLD.ordered_at IS NULL AND NEW.ordered_at IS NOT NULL THEN
    NEW.ordered_on := COALESCE(NULLIF(current_setting('app.ga_po_ordered_on', true), '')::date, (now() AT TIME ZONE 'Asia/Taipei')::date);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_ga_purchase_orders_ordered_on ON public.ga_purchase_orders;
CREATE TRIGGER trg_ga_purchase_orders_ordered_on BEFORE UPDATE OF ordered_at ON public.ga_purchase_orders
  FOR EACH ROW EXECUTE FUNCTION public.ga_po_set_ordered_on();
REVOKE ALL ON FUNCTION public.ga_po_set_ordered_on() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ga_ws_po_place_order(p_id uuid, p_expected_updated_at timestamptz, p_ordered_on date DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_on date := COALESCE(p_ordered_on, (now() AT TIME ZONE 'Asia/Taipei')::date);
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  -- 實際下訂日（補登，選填）：不可晚於今天、不可早於今天－60 天；可以早於採購單建立日（先買後登）。不檢查採購單建立日。
  IF v_on > v_today THEN RETURN public.ga_po_err(422, 'ORDERED_ON_FUTURE', '實際下訂日不可晚於今天'); END IF;
  IF v_on < v_today - 60 THEN RETURN public.ga_po_err(422, 'ORDERED_ON_TOO_OLD', '實際下訂日不可早於 60 天前（' || to_char(v_today - 60, 'YYYY-MM-DD') || ' 以後才可補登）'); END IF;
  -- 權限、狀態、版本、核准門檻、檢查全部沿用 ga_ws_po_action；觸發器 ga_po_set_ordered_on 讀這個交易內旗標寫入 ordered_on（事件時間戳不動）。
  PERFORM set_config('app.ga_po_ordered_on', v_on::text, true);
  v_res := public.ga_ws_po_action(p_id, 'place_order', p_expected_updated_at, p_note);
  PERFORM set_config('app.ga_po_ordered_on', '', true);
  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.ga_ws_po_place_order(uuid, timestamptz, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_po_place_order(uuid, timestamptz, date, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.ga_ws_po_receive(p_po_id uuid, p_header jsonb, p_lines jsonb, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_num constant text := '^[0-9]+(\.[0-9]{1,4})?$';
  v_uid uuid := auth.uid();
  v_perm jsonb;
  v_key text := ga_normalize_optional_text(p_key);
  v_hash text;
  v_header jsonb := COALESCE(p_header, '{}'::jsonb);
  v_prev public.ga_purchase_receipts%ROWTYPE;
  v_po public.ga_purchase_orders%ROWTYPE;
  v_today date := public.ga_po_today();
  v_date date;
  v_txt text;
  v_dn text;
  v_note text;
  v_rid uuid;
  v_rno text;
  v_line jsonb;
  v_no integer := 0;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_item public.ga_purchase_order_items%ROWTYPE;
  v_part public.ga_parts%ROWTYPE;
  v_rpart public.ga_parts%ROWTYPE;
  v_iid uuid;
  v_deliv numeric;
  v_acc numeric;
  v_remain numeric;
  v_ratio numeric;
  v_acc_base numeric;
  v_reason text;
  v_chg text;
  v_loc uuid;
  v_utype text;
  v_tpl uuid;
  v_res jsonb;
  v_riid uuid;
  v_txid uuid;
  v_occ timestamptz;
  v_k integer;
  v_price numeric;
  v_new_status text;
  v_summary jsonb := '[]'::jsonb;
  v_reqs uuid[] := ARRAY[]::uuid[];
  v_r uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_perm := public.ga_po_perm_error(v_uid);
  IF v_perm IS NOT NULL THEN RETURN v_perm; END IF;
  IF v_key IS NULL OR length(v_key) > 64 THEN RETURN public.ga_po_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼（最長 64 字），請重新整理畫面後再送出'); END IF;
  IF jsonb_typeof(v_header) <> 'object' THEN RETURN public.ga_po_err(400, 'HEADER_INVALID', '到貨資料格式錯誤'); END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN RETURN public.ga_po_err(400, 'LINES_REQUIRED', '請至少登錄一個品項的到貨'); END IF;
  IF jsonb_array_length(p_lines) > 50 THEN RETURN public.ga_po_err(400, 'TOO_MANY_ITEMS', '一次最多登錄 50 個品項'); END IF;
  v_hash := md5(jsonb_build_object('po', p_po_id, 'h', v_header, 'l', p_lines)::text);
  BEGIN
    SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這張採購單'); END IF;
    -- 重送（同識別）：鎖住採購單後再查，併發的同識別請求會依序拿到同一份結果。
    SELECT * INTO v_prev FROM public.ga_purchase_receipts WHERE idempotency_key = v_key;
    IF FOUND THEN
      IF v_prev.payload_hash = v_hash AND v_prev.po_id = p_po_id THEN
        RETURN jsonb_build_object('ok', true, 'status', 200, 'idempotent_replay', true, 'data', public.ga_po_receipt_data(v_prev.id), 'po', public.ga_po_data(p_po_id));
      END IF;
      RETURN public.ga_po_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一筆不同內容的到貨使用，請重新整理畫面後再送出');
    END IF;
    IF v_po.status NOT IN ('ORDERED', 'PARTIALLY_RECEIVED') THEN
      RETURN public.ga_po_err(409, 'INVALID_STATE', CASE v_po.status WHEN 'RECEIVED' THEN '這張採購單已經全部到貨，不能再登錄到貨' WHEN 'CLOSED' THEN '這張採購單已結案，不能再登錄到貨'
        WHEN 'CANCELED' THEN '這張採購單已取消，不能登錄到貨' ELSE '目前狀態是「' || public.ga_po_status_label(v_po.status) || '」，還沒有下訂，不能登錄到貨' END, jsonb_build_object('current_status', v_po.status));
    END IF;
    -- 到貨日（台北，不可未來，不可早於下訂日）
    v_txt := ga_normalize_optional_text(v_header->>'received_date');
    IF v_txt IS NULL THEN v_date := v_today;
    ELSE
      IF v_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN PERFORM public.ga_po_raise(400, 'DATE_INVALID', '到貨日期格式錯誤（YYYY-MM-DD）'); END IF;
      BEGIN v_date := v_txt::date; EXCEPTION WHEN OTHERS THEN PERFORM public.ga_po_raise(400, 'DATE_INVALID', '到貨日期不存在'); END;
      IF v_date > v_today THEN PERFORM public.ga_po_raise(400, 'FUTURE_DATE', '到貨日期不可晚於今天'); END IF;
      -- 實際下訂日（補登可早於採購單建立日）；舊單沒有 ordered_on 時退回下訂事件時間的台北日期。
      IF COALESCE(v_po.ordered_on, (v_po.ordered_at AT TIME ZONE 'Asia/Taipei')::date) IS NOT NULL
         AND v_date < COALESCE(v_po.ordered_on, (v_po.ordered_at AT TIME ZONE 'Asia/Taipei')::date) THEN
        PERFORM public.ga_po_raise(422, 'DATE_BEFORE_ORDER', '到貨日期不可早於下訂日（' || to_char(COALESCE(v_po.ordered_on, (v_po.ordered_at AT TIME ZONE 'Asia/Taipei')::date), 'YYYY-MM-DD') || '）');
      END IF;
    END IF;
    v_dn := ga_normalize_optional_text(v_header->>'delivery_note_no');
    IF v_dn IS NOT NULL AND length(v_dn) > 60 THEN PERFORM public.ga_po_raise(400, 'DELIVERY_NOTE_TOO_LONG', '送貨單號不可超過 60 字'); END IF;
    v_note := ga_normalize_optional_text(v_header->>'notes');
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN PERFORM public.ga_po_raise(400, 'NOTES_TOO_LONG', '備註不可超過 500 字'); END IF;
    v_rno := public.ga_next_receipt_no();
    INSERT INTO public.ga_purchase_receipts (receipt_no, po_id, received_date, delivery_note_no, notes, idempotency_key, payload_hash, created_by)
    VALUES (v_rno, p_po_id, v_date, v_dn, v_note, v_key, v_hash, v_uid) RETURNING id INTO v_rid;
    v_occ := CASE WHEN v_date = v_today THEN NULL ELSE ((v_date::timestamp + time '12:00') AT TIME ZONE 'Asia/Taipei') END;
    -- 內部流程旗標：ga_ws_inv_post 只在這個旗標存在時才接受參考單據（交易內有效）。
    PERFORM set_config('app.ga_inv_internal_post', 'true', true);

    FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      v_no := v_no + 1;
      IF jsonb_typeof(v_line) <> 'object' THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列格式錯誤'); END IF;
      v_txt := ga_normalize_optional_text(v_line->>'po_item_id');
      IF v_txt IS NULL OR v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列缺少品項'); END IF;
      v_iid := v_txt::uuid;
      IF v_iid = ANY (v_seen) THEN PERFORM public.ga_po_raise(400, 'DUPLICATE_ITEM', '同一個品項在這次到貨中重複出現，請合併成一列'); END IF;
      v_seen := array_append(v_seen, v_iid);
      SELECT * INTO v_item FROM public.ga_purchase_order_items WHERE id = v_iid AND po_id = p_po_id FOR UPDATE;
      IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'ITEM_NOT_FOUND', '第 ' || v_no || ' 列的品項不屬於這張採購單'); END IF;
      -- 數量
      v_txt := ga_normalize_optional_text(v_line->>'delivered_qty');
      IF v_txt IS NULL OR v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '「' || v_item.item_name || '」的到貨量必須大於 0，最多 4 位小數'); END IF;
      v_deliv := v_txt::numeric;
      IF v_deliv <= 0 THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '「' || v_item.item_name || '」的到貨量必須大於 0，最多 4 位小數'); END IF;
      v_txt := ga_normalize_optional_text(v_line->>'accepted_qty');
      IF v_txt IS NULL THEN v_acc := v_deliv;
      ELSE
        IF v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '「' || v_item.item_name || '」的驗入量必須是 0 以上的數字，最多 4 位小數'); END IF;
        v_acc := v_txt::numeric;
      END IF;
      IF v_acc > v_deliv THEN PERFORM public.ga_po_raise(400, 'ACCEPTED_EXCEEDS_DELIVERED', '「' || v_item.item_name || '」的驗入量（' || public.ga_po_fmt(v_acc) || '）不可大於到貨量（' || public.ga_po_fmt(v_deliv) || '）'); END IF;
      v_remain := v_item.quantity - v_item.received_qty;
      IF v_deliv > v_remain THEN
        PERFORM public.ga_po_raise(409, 'OVER_RECEIVE', '「' || v_item.item_name || '」的到貨量 ' || public.ga_po_fmt(v_deliv) || ' 超過剩餘可收量 ' || public.ga_po_fmt(v_remain) || '（訂購 ' || public.ga_po_fmt(v_item.quantity) || '、已驗入 ' || public.ga_po_fmt(v_item.received_qty) || '）',
          jsonb_build_object('po_item_id', v_iid, 'remaining', v_remain));
      END IF;
      -- 原因：只有破損或拒收（驗入量小於到貨量）要填；分批到貨（到貨量小於剩餘可收量）不用填（2026-11-16 驗收決定）
      v_reason := ga_normalize_optional_text(v_line->>'reason');
      IF v_reason IS NOT NULL AND length(v_reason) > 200 THEN PERFORM public.ga_po_raise(400, 'REASON_TOO_LONG', '原因不可超過 200 字'); END IF;
      IF v_acc < v_deliv AND v_reason IS NULL THEN
        PERFORM public.ga_po_raise(400, 'REASON_REQUIRED', '「' || v_item.item_name || '」有破損或拒收（驗入量小於到貨量），必須填寫原因');
      END IF;
      v_chg := ga_normalize_optional_text(v_line->>'change_reason');
      IF v_chg IS NOT NULL AND length(v_chg) > 200 THEN PERFORM public.ga_po_raise(400, 'REASON_TOO_LONG', '變更原因不可超過 200 字'); END IF;
      v_ratio := v_item.quantity_base / v_item.quantity;
      v_acc_base := round(v_acc * v_ratio, 4);
      v_loc := NULL; v_rpart := NULL; v_utype := NULL; v_txid := NULL;

      IF v_item.fulfil_mode = 'STOCK' THEN
        -- 收貨位置：預設採購單收貨位置，要改須填變更原因
        v_txt := ga_normalize_optional_text(v_line->>'location_id');
        IF v_txt IS NOT NULL AND v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列的收貨位置格式錯誤'); END IF;
        v_loc := COALESCE(v_txt::uuid, v_po.receiving_location_id);
        IF v_loc IS NULL THEN PERFORM public.ga_po_raise(422, 'RECEIVING_LOCATION_REQUIRED', '「' || v_item.item_name || '」要入庫存，請選擇收貨位置'); END IF;
        PERFORM public.ga_po_check_location(v_loc);
        IF v_loc IS DISTINCT FROM v_po.receiving_location_id AND v_chg IS NULL THEN
          PERFORM public.ga_po_raise(400, 'CHANGE_REASON_REQUIRED', '「' || v_item.item_name || '」改了收貨位置（與採購單不同），必須填寫變更原因');
        END IF;
        -- 收到的料件：預設採購單的料件，改收替代料須填變更原因
        v_txt := ga_normalize_optional_text(v_line->>'received_part_id');
        IF v_txt IS NOT NULL AND v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列的收到料件格式錯誤'); END IF;
        SELECT * INTO v_rpart FROM public.ga_parts WHERE id = COALESCE(v_txt::uuid, v_item.part_id) AND deleted_at IS NULL;
        IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'PART_NOT_FOUND', '「' || v_item.item_name || '」收到的料件不存在或已被刪除'); END IF;
        IF NOT v_rpart.is_active THEN PERFORM public.ga_po_raise(409, 'PART_INACTIVE', '料件「' || v_rpart.name || '」已停用，不能驗入'); END IF;
        IF v_rpart.id IS DISTINCT FROM v_item.part_id AND v_chg IS NULL THEN
          PERFORM public.ga_po_raise(400, 'CHANGE_REASON_REQUIRED', '「' || v_item.item_name || '」改收了替代料件（與採購單不同），必須填寫變更原因');
        END IF;
        v_utype := public.ga_po_unit_type(v_rpart.id, v_item.unit);
        IF v_utype IS NULL THEN
          PERFORM public.ga_po_raise(422, 'SUBSTITUTE_UNIT_MISMATCH', '料件「' || v_rpart.name || '」沒有「' || v_item.unit || '」這個單位（基本單位 ' || v_rpart.base_unit || COALESCE('、採購單位 ' || v_rpart.purchase_unit, '') || '），不能用來驗入這個品項');
        END IF;
        -- 驗入的基本單位量用「實際入帳料件」現在的換算率，與庫存過帳一致（不用開單當時的換算比）。
        v_acc_base := round(v_acc * CASE v_utype WHEN 'PURCHASE' THEN v_rpart.purchase_to_base_rate ELSE 1 END, 4);
      ELSE
        IF ga_normalize_optional_text(v_line->>'location_id') IS NOT NULL OR ga_normalize_optional_text(v_line->>'received_part_id') IS NOT NULL THEN
          PERFORM public.ga_po_raise(400, 'LINE_INVALID', '「' || v_item.item_name || '」不入庫存，不能指定收貨位置或收到的料件');
        END IF;
        IF v_item.fulfil_mode = 'DIRECT_ASSET' AND v_acc_base <> trunc(v_acc_base) THEN
          PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_INTEGER', '「' || v_item.item_name || '」要直接建立設備，驗入量換算成基本單位後必須是整數');
        END IF;
        IF v_item.fulfil_mode = 'DIRECT_ASSET' AND v_acc_base > 200 THEN
          PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_LIMIT', '「' || v_item.item_name || '」單次直接建立設備最多 200 台，請分次登錄到貨');
        END IF;
      END IF;

      INSERT INTO public.ga_purchase_receipt_items (receipt_id, po_item_id, delivered_qty, accepted_qty, rejected_qty, accepted_base, reason, received_part_id, location_id, change_reason)
      VALUES (v_rid, v_iid, v_deliv, v_acc, v_deliv - v_acc, v_acc_base, v_reason, v_rpart.id, v_loc, v_chg) RETURNING id INTO v_riid;

      IF v_item.fulfil_mode = 'STOCK' AND v_acc > 0 THEN
        v_res := public.ga_ws_inv_post('RECEIPT', v_loc, v_rpart.id, v_acc, v_utype, '採購到貨驗入：' || v_rno, v_note,
          v_key || ':RC:' || v_iid::text, v_occ, 'GA_PURCHASE_ORDER', p_po_id,
          jsonb_build_object('po_no', v_po.po_no, 'receipt_no', v_rno, 'po_item_id', v_iid, 'receipt_item_id', v_riid));
        IF (v_res->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION '%', v_res::text USING ERRCODE = 'GA001'; END IF;
        v_txid := (v_res->'data'->>'transaction_id')::uuid;
        UPDATE public.ga_purchase_receipt_items SET inventory_transaction_id = v_txid WHERE id = v_riid;
      ELSIF v_item.fulfil_mode = 'DIRECT_ASSET' AND v_acc_base > 0 THEN
        SELECT COALESCE(v_item.equipment_template_id, p.equipment_template_id) INTO v_tpl FROM (SELECT 1) x LEFT JOIN public.ga_parts p ON p.id = v_item.part_id;
        IF v_tpl IS NULL THEN PERFORM public.ga_po_raise(422, 'TEMPLATE_REQUIRED', '「' || v_item.item_name || '」要直接建立設備，請先在採購單品項選設備型號（料件沒有對應型號）'); END IF;
        v_price := round(v_item.unit_price / v_ratio, 2);
        FOR v_k IN 1..v_acc_base::integer LOOP
          PERFORM public.ga_po_make_equipment(v_tpl, v_item.target_store_id, NULL, v_date, v_price, p_po_id, v_iid, v_riid, NULL, v_item.request_id);
        END LOOP;
      END IF;

      UPDATE public.ga_purchase_order_items SET received_qty = received_qty + v_acc WHERE id = v_iid;
      IF v_acc > 0 AND v_item.request_id IS NOT NULL AND NOT (v_item.request_id = ANY (v_reqs)) THEN v_reqs := array_append(v_reqs, v_item.request_id); END IF;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('po_item_id', v_iid, 'item_name', v_item.item_name, 'delivered_qty', v_deliv, 'accepted_qty', v_acc,
        'fulfil_mode', v_item.fulfil_mode, 'reason', v_reason, 'change_reason', v_chg));
    END LOOP;
    PERFORM set_config('app.ga_inv_internal_post', 'false', true);

    IF NOT EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND received_qty < quantity) THEN v_new_status := 'RECEIVED';
    ELSIF EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND received_qty > 0) THEN v_new_status := 'PARTIALLY_RECEIVED';
    ELSE v_new_status := v_po.status; END IF;
    UPDATE public.ga_purchase_orders SET status = v_new_status, updated_by = v_uid WHERE id = p_po_id;
    PERFORM public.ga_po_event(p_po_id, 'receive', v_po.status, v_new_status, v_uid, v_note,
      jsonb_build_object('receipt_id', v_rid, 'receipt_no', v_rno, 'received_date', v_date, 'delivery_note_no', v_dn, 'lines', v_summary));
    FOR v_r IN SELECT x FROM unnest(v_reqs) x ORDER BY x LOOP
      PERFORM public.ga_po_request_timeline(v_r, 'PURCHASE_ORDER_RECEIVED', '採購單 ' || v_po.po_no || ' 到貨驗入（' || v_rno || '）', NULL,
        jsonb_build_object('po_id', p_po_id, 'po_no', v_po.po_no, 'receipt_no', v_rno), v_uid);
    END LOOP;
    PERFORM public.ga_ib1_receive_ext(p_po_id, v_rid, v_uid); -- GAIB1-S3
    RETURN jsonb_build_object('ok', true, 'status', 201, 'idempotent_replay', false, 'data', public.ga_po_receipt_data(v_rid), 'po', public.ga_po_data(p_po_id));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_po_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.ga_ws_po_receive(uuid, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_po_receive(uuid, jsonb, jsonb, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.ga_ws_po_price_history(p_part_id uuid, p_limit integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_limit integer;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_po_can_view(v_uid) THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '沒有查看採購單的權限'); END IF;
  IF p_part_id IS NULL THEN RETURN public.ga_po_err(400, 'PART_REQUIRED', '請指定料件'); END IF;
  v_limit := LEAST(GREATEST(COALESCE(p_limit, public.ga_wf_num('po_price_history_limit', 5)::integer), 1), 20);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'po_id', t.po_id, 'po_no', t.po_no, 'ordered_date', t.ordered_date, 'backfilled', t.backfilled, 'vendor_name', t.vendor_name, 'unit_price', t.unit_price,
      'quantity', t.quantity, 'unit', t.unit, 'status', t.status) ORDER BY t.ordered_date DESC, t.ordered_at DESC, t.po_no DESC), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT o.id AS po_id, o.po_no, o.ordered_at, COALESCE(o.ordered_on, (o.ordered_at AT TIME ZONE 'Asia/Taipei')::date) AS ordered_date,
                 (o.ordered_on IS NOT NULL AND o.ordered_on <> (o.ordered_at AT TIME ZONE 'Asia/Taipei')::date) AS backfilled, o.vendor_name_snapshot AS vendor_name,
                 i.unit_price, i.quantity, i.unit, o.status
            FROM public.ga_purchase_order_items i JOIN public.ga_purchase_orders o ON o.id = i.po_id
           WHERE i.part_id = p_part_id AND o.status IN ('ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED') AND o.ordered_at IS NOT NULL
           ORDER BY COALESCE(o.ordered_on, (o.ordered_at AT TIME ZONE 'Asia/Taipei')::date) DESC, o.ordered_at DESC, o.po_no DESC, i.line_no LIMIT v_limit) t;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', v_rows, 'limit', v_limit);
END;
$function$;

REVOKE ALL ON FUNCTION public.ga_ws_po_price_history(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_po_price_history(uuid, integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
