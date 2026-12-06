-- M9 正式區補丁 110：採購品項必須選品號（DEV 對應 supabase/workspace-dev/20261206120000_ga_po_item_part_required.sql；只寫未套用，等使用者同意）。
-- 套用前請先唯讀核對正式區 ga_po_items_apply 與 ga_po_make_equipment 現行 md5：ga_po_items_apply 必須是 501cc400…（DEV B1 含稅版）、ga_po_make_equipment 必須是 100 版 07a6af9e…（或已是 110 版）。不符時整支中止、不改任何東西。
-- 正式區語意：本補丁不呼叫 has_permission，不受 roles.is_active 與 admin 放行差異影響。
-- 總務整併 A4：採購品項必須選品號（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/110_ga_po_item_part_required.sql）。
-- 規則：到貨方式是「入總部庫存」或「到貨直接建設備」的品項一定要選商品主檔品號（part_id）；只有「只登錄到貨」（NO_STOCK）可以只填自由品名（運費、安裝費等）。
-- 改兩個函式（用字串替換，簽章不變）：
--   1. ga_po_items_apply：DIRECT_ASSET 沒有料件時一併擋下（原本只擋 STOCK），訊息白話（錯誤碼 PART_REQUIRED）。
--   2. ga_po_make_equipment：建卡時採購品項沒有品號就擋下（舊資料保護；錯誤碼 PART_REQUIRED）。
-- md5 守衛：函式本文（忽略 CR）必須是原版或已是 110 版，否則中止、不改任何東西。可重複執行。還原：20261206120000_ga_po_item_part_required.rollback.sql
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
  IF position(v_new1 IN v_def) = 0 THEN
    IF position(v_old1 IN v_def) = 0 THEN RAISE EXCEPTION 'ga_po_items_apply 找不到預期字串，中止'; END IF;
    EXECUTE replace(v_def, v_old1, v_new1);
  END IF;
  v_def := pg_get_functiondef('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)'::regprocedure);
  IF position(v_new2 IN v_def) = 0 THEN
    IF position(v_old2 IN v_def) = 0 THEN RAISE EXCEPTION 'ga_po_make_equipment 找不到預期字串，中止'; END IF;
    EXECUTE replace(v_def, v_old2, v_new2);
  END IF;
END $do$;

REVOKE ALL ON FUNCTION public.ga_po_make_equipment(uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_po_make_equipment(uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid, uuid) TO service_role;
COMMIT;
