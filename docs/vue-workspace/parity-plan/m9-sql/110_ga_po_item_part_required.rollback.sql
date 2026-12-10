-- 還原 110_ga_po_item_part_required.sql（換回原版文字；不動既有資料）。
-- 還原 20261206120000_ga_po_item_part_required.sql：把兩個函式的 PART_REQUIRED 檢查換回原版文字。已存在的資料不受影響。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $do$
DECLARE
  v text; v_def text;
  v_old1 text := $o$IF v_mode = 'STOCK' AND v_pid IS NULL THEN PERFORM public.ga_po_raise(422, 'STOCK_NEEDS_PART', '第 ' || v_no || ' 項要入總部庫存，必須選擇料件（自由品名請選「只登錄到貨」）'); END IF;$o$;
  v_new1 text := $o$IF v_mode IN ('STOCK', 'DIRECT_ASSET') AND v_pid IS NULL THEN PERFORM public.ga_po_raise(422, 'PART_REQUIRED', '第 ' || v_no || ' 項要' || CASE WHEN v_mode = 'STOCK' THEN '入總部庫存' ELSE '到貨直接建設備' END || '，必須選擇商品主檔的品號（只有「只登錄到貨」的品項，例如運費、安裝費，可以只填自由品名）'); END IF;$o$;
  v_old2 text := $o$v_gross := public.ga_po_item_gross_unit_price_base(p_po_item_id);$o$;
  v_new2 text := $o$IF v_item.part_id IS NULL THEN PERFORM public.ga_po_raise(422, 'PART_REQUIRED', '「' || COALESCE(v_item.item_name, v_t.name) || '」這個採購品項沒有選商品主檔品號，不能建設備卡。請把採購單這一項改選品號後再到貨'); END IF;
  v_gross := public.ga_po_item_gross_unit_price_base(p_po_item_id);$o$;
BEGIN
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_po_items_apply(uuid,jsonb)');
  IF v IS NULL OR v NOT IN ('501cc400ec825ae3ba547b1350c76e25','4e39e6aa6a90bb36db342dc35005a8f1') THEN RAISE EXCEPTION 'ga_po_items_apply 不是原版也不是 110 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)');
  IF v IS NULL OR v NOT IN ('07a6af9eaf57653ab13c6e0df47a4cd1','e0e56e3e2cbc914f979fb49bf2bbdabd') THEN RAISE EXCEPTION 'ga_po_make_equipment 不是 100 版也不是 110 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  v_def := pg_get_functiondef('public.ga_po_items_apply(uuid,jsonb)'::regprocedure);
  IF position(v_new1 IN v_def) > 0 THEN EXECUTE replace(v_def, v_new1, v_old1); END IF;
  v_def := pg_get_functiondef('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)'::regprocedure);
  IF position(v_new2 IN v_def) > 0 THEN EXECUTE replace(v_def, v_new2, v_old2); END IF;
END $do$;
REVOKE ALL ON FUNCTION public.ga_po_make_equipment(uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_po_make_equipment(uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid, uuid) TO service_role;
COMMIT;
