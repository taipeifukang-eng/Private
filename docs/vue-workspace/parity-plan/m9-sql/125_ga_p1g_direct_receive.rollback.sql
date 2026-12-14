-- 正式區補丁 125 還原（總務第一期第二批 G 組；只寫未套用）。內容與 DEV 還原檔 supabase/workspace-dev/20261209120000_ga_p1g_direct_receive.rollback.sql 相同。
-- 白話：函式還原成備份（ga_m7m8_function_backups 鍵 ga_p1g:，缺一個整支中止）、刪新函式與觸發器、設備卡 confirm_id、確認表、部門收貨人表與採購單出貨對象欄位；待確認的卡先轉使用中。
-- 守衛：若有送往總部部門的品項（舊結構放不下）整支中止，請先把那些品項改成門市或總部倉庫。確認表與收貨人資料還原後會消失（確認紀錄仍留在採購單操作紀錄事件內）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1g:%';
  IF n < 12 THEN RAISE EXCEPTION '找不到完整的函式備份（ga_p1g: 只有 % 筆，需要 12 筆），已中止、未做任何修改', n; END IF;
  -- 118 之後 ga_equipment 已沒有 category_id：備份若是 118 之前、會寫 category_id 的舊版 ga_po_make_card，還原會建出壞函式，所以中止。
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'category_id')
     AND EXISTS (SELECT 1 FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1g:ga_po_make_card%' AND position('inventory_location_id, category_id, name' IN definition) > 0) THEN
    RAISE EXCEPTION 'ga_equipment 已沒有 category_id 欄位，但 ga_po_make_card 的備份是 118 之前、會寫 category_id 的舊版，還原會建出壞函式，已中止、未做任何修改（請先還原 118，或改用 118 改寫後的 10 參數版 md5 b3134fca…）';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ga_purchase_order_items i WHERE i.fulfil_mode = 'DIRECT_ASSET' AND i.target_store_id IS NULL) THEN
    RAISE EXCEPTION '有直送部門或沿用單頭部門的採購單品項，舊結構放不下，請先改成門市或總部倉庫再還原，已中止、未做任何修改';
  END IF;
END $guard$;

-- 先拿掉設備卡編輯守衛，才能把待確認的卡放行。
DROP TRIGGER IF EXISTS trg_ga_p1g_guard_edit ON public.ga_equipment;
-- 待確認的卡先放行（轉使用中），避免還原後卡永遠停在庫存中。
UPDATE public.ga_equipment SET status = 'ACTIVE'
 WHERE confirm_id IS NOT NULL AND status = 'IN_STOCK' AND deleted_at IS NULL AND (store_id IS NOT NULL OR use_department_id IS NOT NULL)
   AND (store_id IS NULL OR EXISTS (SELECT 1 FROM public.stores s WHERE s.id = ga_equipment.store_id AND s.is_active));

-- 觸發器
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_asset_transfers;
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_equipment_scrap_orders;
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_card_issue_items;
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_stocktake_items;
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_handover_items;
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_custody_handover_items;
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_custody_holding_items;

-- 先刪新簽章的 ga_po_make_card，再還原舊簽章。
DROP FUNCTION IF EXISTS public.ga_po_make_card(uuid, uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid, uuid, uuid);

-- 還原被替換的函式
DO $restore$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT name, definition FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1g:%' ORDER BY name LOOP
    EXECUTE r.definition;
  END LOOP;
END $restore$;
DO $acl$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('ga_po_make_card', 'ga_po_data', 'ga_po_receipt_data', 'ga_po_items_apply', 'ga_po_header_apply', 'ga_po_check_ready', 'ga_scrap_equipment_problem') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('ga_ws_po_receive', 'ga_ws_transfer_create', 'ga_ws_stocktake_create', 'ga_ws_handover_create') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
END $acl$;

-- 新函式
DROP FUNCTION IF EXISTS public.ga_ws_po_confirm_list(jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_po_confirm(uuid[], text);
DROP FUNCTION IF EXISTS public.ga_ws_po_confirm_report(uuid, text);
DROP FUNCTION IF EXISTS public.ga_ws_po_confirm_proxy(uuid[], text);
DROP FUNCTION IF EXISTS public.ga_ws_po_confirm_release(uuid, text, text);
DROP FUNCTION IF EXISTS public.ga_ws_po_receive_preview(uuid, date, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_home_receive_count();
DROP FUNCTION IF EXISTS public.ga_pay_po_unconfirmed(uuid);
DROP FUNCTION IF EXISTS public.ga_ws_po_dept_confirmers(uuid);
DROP FUNCTION IF EXISTS public.ga_ws_dept_receivers_set(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.ga_ws_po_units();
DROP FUNCTION IF EXISTS public.ga_ws_po_is_confirmer();
DROP FUNCTION IF EXISTS public.ga_ws_po_user_options(text);
DROP FUNCTION IF EXISTS public.ga_po_confirmations_of_po(uuid);
DROP FUNCTION IF EXISTS public.ga_po_confirmations_of_receipt(uuid);
DROP FUNCTION IF EXISTS public.ga_po_confirm_json(uuid);
DROP FUNCTION IF EXISTS public.ga_po_confirm_release_cards(uuid);
DROP FUNCTION IF EXISTS public.ga_po_confirm_get_or_create(uuid, uuid, text, uuid, uuid, date, uuid);
DROP FUNCTION IF EXISTS public.ga_po_is_confirmer(uuid);
DROP FUNCTION IF EXISTS public.ga_po_can_confirm(uuid, text, uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_po_unit_confirmers(uuid);
DROP FUNCTION IF EXISTS public.ga_po_dest_label(text, uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_po_item_dest(uuid);
DROP FUNCTION IF EXISTS public.ga_guard_pending_card();
DROP FUNCTION IF EXISTS public.ga_assert_card_confirmed(uuid[], text);
DROP FUNCTION IF EXISTS public.ga_guard_pending_card_edit();
DROP FUNCTION IF EXISTS public.ga_card_pending_confirm(uuid);
DROP FUNCTION IF EXISTS public.ga_workdays_left(date, date);
DROP FUNCTION IF EXISTS public.ga_calendar_missing(date, date);
DROP FUNCTION IF EXISTS public.ga_workdays_between(date, date);
DROP FUNCTION IF EXISTS public.ga_add_workdays(date, integer);
DROP FUNCTION IF EXISTS public.ga_is_workday(date);
DROP FUNCTION IF EXISTS public.ga_calendar_year_ready(integer);

-- 資料表與欄位
DROP INDEX IF EXISTS public.idx_ga_equipment_confirm;
ALTER TABLE public.ga_equipment DROP COLUMN IF EXISTS confirm_id;
DROP TABLE IF EXISTS public.ga_po_delivery_confirmations;
DROP TABLE IF EXISTS public.ga_dept_receivers;
ALTER TABLE public.ga_purchase_order_items DROP CONSTRAINT IF EXISTS ga_purchase_order_items_direct_store_check;
ALTER TABLE public.ga_purchase_order_items ADD CONSTRAINT ga_purchase_order_items_direct_store_check CHECK ((fulfil_mode <> 'DIRECT_ASSET'::text) OR (target_store_id IS NOT NULL));
ALTER TABLE public.ga_purchase_order_items DROP CONSTRAINT IF EXISTS ga_purchase_order_items_dest_check;
ALTER TABLE public.ga_purchase_orders DROP CONSTRAINT IF EXISTS ga_purchase_orders_dest_check;
DROP INDEX IF EXISTS public.idx_ga_po_items_dest_unit;
ALTER TABLE public.ga_purchase_order_items DROP COLUMN IF EXISTS dest_type, DROP COLUMN IF EXISTS dest_store_id, DROP COLUMN IF EXISTS dest_unit_id;
ALTER TABLE public.ga_purchase_orders DROP COLUMN IF EXISTS dest_type, DROP COLUMN IF EXISTS dest_store_id, DROP COLUMN IF EXISTS dest_unit_id;

DELETE FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1g:%';
SELECT public.ga_equipment_sync_select_grants();
COMMIT;
