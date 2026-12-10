-- 還原 M1「地基」（正式區）：把 3 個函式換回備份的前一版，刪除新函式與新表，移除 07 設施與 4 個品類、4 個旗標欄位、品號新欄位，狀態與事件類型 CHECK 還原。
-- 已有資料（IN_STOCK 卡、建卡事件、卡號流水、範例圖、勾了旗標、使用 07 的品號、category_id 為空的卡）就中止，不刪任何資料。備份表保留。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 安全檢查：已有資料就不還原（不刪任何資料）。
DO $rbpre$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_equipment WHERE status = 'IN_STOCK') THEN RAISE EXCEPTION '已有狀態為「庫存中」的設備卡，不能還原，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_asset_events WHERE event_type IN ('CARD_CREATED', 'CARD_ISSUED')) THEN RAISE EXCEPTION '已有建卡／出庫事件，不能還原，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_equipment WHERE category_id IS NULL) THEN RAISE EXCEPTION '已有沒有舊設備分類的設備卡，不能把分類改回必填，已中止'; END IF;
  IF to_regclass('public.ga_card_no_seq') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ga_card_no_seq) THEN RAISE EXCEPTION '卡號流水表已有資料，不能還原，已中止'; END IF;
  IF to_regclass('public.ga_part_label_images') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ga_part_label_images) THEN RAISE EXCEPTION '已有貼標範例圖資料，不能還原，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_parts WHERE default_warranty_months IS NOT NULL OR label_position_note IS NOT NULL) THEN RAISE EXCEPTION '已有品號填了預設保固月數或貼標說明，不能還原，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_item_categories WHERE requires_brand OR requires_model OR requires_serial_number OR requires_warranty) THEN RAISE EXCEPTION '已有品類勾了必填旗標，不能還原，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_parts p JOIN public.ga_item_categories c ON c.id = p.item_category_id WHERE c.mgmt_code = '07') THEN RAISE EXCEPTION '已有品號使用 07 設施品類，不能還原，已中止'; END IF;
END $rbpre$;

DO $rb$
DECLARE v text; d text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_item_category_save(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('08003a7415ffb2ffc3a53b02eaca2da1', '29da7e0577f5a1e38e30dba636b66ab8') THEN RAISE EXCEPTION 'ga_ws_item_category_save 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '29da7e0577f5a1e38e30dba636b66ab8' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_item_category_save(uuid,jsonb,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_item_category_save 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_item_needs_card(text,numeric,boolean,numeric)');
  IF v IS NULL OR v NOT IN ('367aaf329df1905d34ac99f62e42684b', '74923865c8ca05828dde025cfbcb0a9c') THEN RAISE EXCEPTION 'ga_item_needs_card 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '74923865c8ca05828dde025cfbcb0a9c' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_item_needs_card(text,numeric,boolean,numeric)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_item_needs_card 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_item_mgmt_guard()');
  IF v IS NULL OR v NOT IN ('52b9eae9d5b498e96bb8395e1f05eb4f', '0bc50345d32add4ae9d49fdf4233271a') THEN RAISE EXCEPTION 'ga_item_mgmt_guard 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '0bc50345d32add4ae9d49fdf4233271a' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_item_mgmt_guard()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_item_mgmt_guard 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;

DROP FUNCTION IF EXISTS public.ga_ws_part_label_image_clear(uuid);
DROP FUNCTION IF EXISTS public.ga_ws_part_label_image_set(uuid, text, text, text, bigint);
DROP FUNCTION IF EXISTS public.ga_ws_part_label_note_set(uuid, text, timestamptz);
DROP FUNCTION IF EXISTS public.ga_part_needs_card(uuid, numeric);
DROP FUNCTION IF EXISTS public.ga_next_card_no(uuid, date);
DROP TABLE IF EXISTS public.ga_part_label_images;
DROP TABLE IF EXISTS public.ga_card_no_seq;
ALTER TABLE public.ga_parts DROP CONSTRAINT IF EXISTS ga_parts_default_warranty_months_range;
ALTER TABLE public.ga_parts DROP CONSTRAINT IF EXISTS ga_parts_label_position_note_len;
ALTER TABLE public.ga_parts DROP COLUMN IF EXISTS default_warranty_months;
ALTER TABLE public.ga_parts DROP COLUMN IF EXISTS label_position_note;
ALTER TABLE public.ga_equipment DROP CONSTRAINT IF EXISTS ga_equipment_status_check;
ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_status_check CHECK (status = ANY (ARRAY['ACTIVE'::text, 'TEMPORARILY_STOPPED'::text, 'SPARE'::text, 'RETIRED'::text, 'SCRAPPED'::text]));
ALTER TABLE public.ga_asset_events DROP CONSTRAINT IF EXISTS ga_asset_events_event_type_check;
ALTER TABLE public.ga_asset_events ADD CONSTRAINT ga_asset_events_event_type_check CHECK (event_type = ANY (ARRAY['TRANSFER_REQUESTED'::text, 'TRANSFER_HANDED_OVER'::text, 'STORE_TRANSFER'::text, 'PLACE_TRANSFER'::text, 'TRANSFER_CANCELLED'::text, 'STORE_CORRECTION'::text, 'QR_RESTORED'::text]));
ALTER TABLE public.ga_equipment ALTER COLUMN category_id SET NOT NULL;
COMMENT ON COLUMN public.ga_equipment.category_id IS NULL;
DELETE FROM public.ga_item_categories WHERE mgmt_code = '07' AND code IN ('SIGN', 'AIRC', 'CNTR', 'RENO');
ALTER TABLE public.ga_item_categories DROP COLUMN IF EXISTS requires_brand;
ALTER TABLE public.ga_item_categories DROP COLUMN IF EXISTS requires_model;
ALTER TABLE public.ga_item_categories DROP COLUMN IF EXISTS requires_serial_number;
ALTER TABLE public.ga_item_categories DROP COLUMN IF EXISTS requires_warranty;
ALTER TABLE public.ga_item_mgmt_categories DISABLE TRIGGER trg_ga_item_mgmt_guard;
DELETE FROM public.ga_item_mgmt_categories WHERE code = '07';
ALTER TABLE public.ga_item_mgmt_categories ENABLE TRIGGER trg_ga_item_mgmt_guard;
COMMIT;
