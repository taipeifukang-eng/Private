-- 總務整併第二批 M2「建卡改由品號帶出、入庫即建卡」（正式區補丁 113，只寫未套用，等使用者逐次同意；DEV 對應 supabase/workspace-dev/20261207110000_ga_b2_card_from_part.sql；前置：112 已套用；計畫 ga-consolidation-batch2-plan.md 第 2.2 節 M2、第 5.2 節；使用者定稿 D10、D12、D13、D15）。
-- 白話：
--   1. ga_validate_equipment 整支重寫：品類、必填旗標、卡號都由 part_id -> ga_parts -> ga_item_categories 帶出；品牌型號先用卡、沒有再用品號的值（新增時寫回卡）再檢查；新增且卡號空時用「購置日（沒有就台北今日）」呼叫 ga_next_card_no 取新卡號（品類 4 碼 + 日期 8 碼 + 流水 3 碼）。
--     序號必填：庫存中（IN_STOCK）的卡可先不填，離開倉庫前要補。part_id 為空時略過品類檢查、也不取號（第三批才加「新設備必有品號」關卡）。不再讀舊設備分類與範本。
--   2. 新 ga_po_make_card（以品號建卡，內部函式，只有 service_role）：卡掛倉庫位置（IN_STOCK）或門市（ACTIVE）；財產編號用 PO 原品項含稅單價＋實收品號的品類判斷，批次鍵仍是 PO_ITEM；寫 CARD_CREATED 事件。
--   3. ga_ws_po_receive 整支改寫：要建卡的行（品類 01、02、06、07，或 03/04/05 含稅單價達門檻／資訊儲存）每件一張卡、掛收貨位置、狀態 IN_STOCK、不入數量庫存（inventory_transaction_id 為空）；其餘行維持數量入庫。
--     DIRECT_ASSET 改義為「到貨直送門市」只許卡品項（新錯誤碼 DIRECT_NOT_CARD）；替代品放寬到卡品項；到貨列新增選填 serials（序號陣列）；回傳新增 cards_created。
--   4. ga_ws_po_dispatch 保留簽章，固定回 409 DISPATCH_RETIRED。ga_ws_po_receipt_void：建卡行一律不可作廢（RECEIPT_ASSET_CREATED，改訊息；已建卡的進貨第三批再支援「卡沒動過可作廢」）。
--   5. ga_po_check_ready、ga_po_items_apply：拿掉設備型號（TEMPLATE_*、SERIAL_REQUIRED_DIRECT），DIRECT_ASSET 不是卡品項就擋 DIRECT_NOT_CARD。ga_po_data、ga_po_dispatch_data、ga_ws_po_receipts_get、ga_po_receipt_data：拿掉範本欄位，新增 needs_card、card_count，卡清單多 status／property_no 等欄位。
--   6. ga_po_serial_conflict 改以品號判斷「同型號」（同品號，或同品牌＋型號）：參數由範本 id 改成品號 id（先 DROP 再建，簽章型別不變）；ga_ws_onboarding_set_serial 同步改用品號。
--   7. ga_ws_inv_post：01、02、06、07 品號手動 RECEIPT 擋 CARD_PART_NO_QTY（系統內部流程不受限）；ga_ws_inv_add_location_parts 同擋。
--   8. 轉移：ga_ws_transfer_confirm_receive 轉到倉庫 ACTIVE -> IN_STOCK、從 IN_STOCK 轉到門市／部門 -> ACTIVE；D10（使用者定稿）：設施（管理分類 07）的設備卡轉移單目的地只能是門市——ga_ws_transfer_create 回 400 FACILITY_STORE_ONLY「設施只能轉到門市」，資料庫另有 BEFORE INSERT 觸發器 trg_ga_asset_transfers_facility_card_store_only 當最後防線。入庫建卡掛倉庫、需求單出庫轉門市不受此限。
--   9. 報廢：ga_scrap_equipment_problem、ga_ws_scrap_candidates 讓「庫存中」（IN_STOCK）的卡也能開報廢單（原本只有 ACTIVE；倉庫卡退回後是 IN_STOCK，不放寬就無法報廢）。
--   盤點核准（ga_ws_stocktake_transition）只把 ACTIVE 改成 SPARE／TEMPORARILY_STOPPED，本來就不會動 IN_STOCK，所以不用改。
-- 不動：ga_po_make_equipment（暫留，最後一支 M8 才刪）、ga_next_equipment_asset_code、舊設備分類／範本表與欄位。不新增權限碼。
-- 守衛：被替換的函式本文 md5 必須是前一版或本版，否則整支中止、不改任何東西；先備份在 ga_m7m8_function_backups（鍵 ga_b2:<簽章>）。可重複執行。
-- 套用前請先唯讀核對正式區 18 個函式現行 md5（見 112-113_precheck.readonly.sql）。本補丁不呼叫新的 has_permission 判斷，不受正式區 has_permission 語意差異影響。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：需要已套用 M1／補丁 112（卡號函式、旗標、IN_STOCK）與 110（採購品項必須選品號）。
DO $pre$
BEGIN
  IF to_regprocedure('public.ga_next_card_no(uuid,date)') IS NULL OR to_regprocedure('public.ga_part_needs_card(uuid,numeric)') IS NULL OR to_regclass('public.ga_card_no_seq') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 112（ga_b2_foundation）';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name = 'requires_serial_number') THEN
    RAISE EXCEPTION 'Missing prerequisite: 品類必填旗標欄位不存在（112）';
  END IF;
  IF position('IN_STOCK' IN pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'ga_equipment_status_check' AND conrelid = 'public.ga_equipment'::regclass))) = 0 THEN
    RAISE EXCEPTION 'Missing prerequisite: 設備狀態還不允許 IN_STOCK（112）';
  END IF;
  IF to_regprocedure('public.ga_assign_equipment_property(uuid,text,uuid,integer,numeric,numeric,text,text)') IS NULL OR to_regprocedure('public.ga_po_item_gross_unit_price_base(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 財產編號或含稅單價函式不存在（99～101、B1）';
  END IF;
END $pre$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」或「本版」，否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE v text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_equipment()');
  IF v IS NULL OR v NOT IN ('ac4c6113f8cd603242fb36de087ae042', '70f630d0c388569ce1aab7cff2dffb24') THEN RAISE EXCEPTION 'ga_validate_equipment 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_check_ready(uuid)');
  IF v IS NULL OR v NOT IN ('e88c2e65d47ea9298e6df0f9b3a5538a', 'ae4341da3ce57deae4549253c1f25d88') THEN RAISE EXCEPTION 'ga_po_check_ready 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_items_apply(uuid,jsonb)');
  IF v IS NULL OR v NOT IN ('4e39e6aa6a90bb36db342dc35005a8f1', '41cfc546deb8c244aae9653432ae029e') THEN RAISE EXCEPTION 'ga_po_items_apply 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_data(uuid)');
  IF v IS NULL OR v NOT IN ('5b0ee697a01384f3280c559880e5fd36', '6e9fb2b032cd3ba78ba0a15c4766d7e2') THEN RAISE EXCEPTION 'ga_po_data 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_dispatch_data(uuid)');
  IF v IS NULL OR v NOT IN ('ab14017738450d91307a24fd84571a00', '256b402674dd82ed54ba795d6cd320c5') THEN RAISE EXCEPTION 'ga_po_dispatch_data 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_receipts_get(uuid)');
  IF v IS NULL OR v NOT IN ('b73352121b25549d2add2000ebc075b2', '6ec5f8dccf0b225f285ea62f705cd39a') THEN RAISE EXCEPTION 'ga_ws_po_receipts_get 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_receipt_data(uuid)');
  IF v IS NULL OR v NOT IN ('201860ae666b27dbcdc1632b8bed820e', '463d50c2471ba506dd41fa894237bdff') THEN RAISE EXCEPTION 'ga_po_receipt_data 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_serial_conflict(uuid,text,uuid)');
  IF v IS NULL OR v NOT IN ('1dbb9eb1f0137c827db7e07dccfe8147', '990f548fd62972d421aa9b7734d0960d') THEN RAISE EXCEPTION 'ga_po_serial_conflict 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_onboarding_set_serial(uuid,text,text)');
  IF v IS NULL OR v NOT IN ('752330a171d8fb039c15ac93792e7a4a', '6751ac802c2b81b72b83076485f59d0e') THEN RAISE EXCEPTION 'ga_ws_onboarding_set_serial 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)');
  IF v IS NULL OR v NOT IN ('ff0bec8ce6a88e32659e7968033fe965', 'd9ea5a184fd0f068eca66e8bf426f972') THEN RAISE EXCEPTION 'ga_ws_po_receive 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_dispatch(uuid,uuid,numeric,uuid,text,uuid,jsonb,text,text)');
  IF v IS NULL OR v NOT IN ('7f6ad0cab4ceca09fe8126b007b1dad3', '33f33652404460db8b6bba7546220077') THEN RAISE EXCEPTION 'ga_ws_po_dispatch 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_receipt_void(uuid,uuid,text,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('541552c68eca440f55ba8e05ecf88d06', '876a793ab5716d9ed7c17e7b37ef9a2b') THEN RAISE EXCEPTION 'ga_ws_po_receipt_void 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_inv_post(text,uuid,uuid,numeric,text,text,text,text,timestamp with time zone,text,uuid,jsonb)');
  IF v IS NULL OR v NOT IN ('d3c174eee2a32e74f8e10330e0edd544', 'ebeb8fa6c11fd41c28c01014bad1bc96') THEN RAISE EXCEPTION 'ga_ws_inv_post 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_inv_add_location_parts(uuid,jsonb)');
  IF v IS NULL OR v NOT IN ('771d45d3fbaba6b2bdbd2b6daadbdbbc', '5c600eefbe8be0bf619e742cbfe20ad9') THEN RAISE EXCEPTION 'ga_ws_inv_add_location_parts 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('2989b9857209ab5f5bac55502faaa557', '777201d8f4cbe35f41bf8ffc63bbc388') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_receive 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)');
  IF v IS NULL OR v NOT IN ('6aa1a78c19820e5a4de54e93422f84e3', 'aec5baa93adf4f1b5cb979cc2a687f7b') THEN RAISE EXCEPTION 'ga_ws_transfer_create 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_scrap_equipment_problem(uuid,uuid)');
  IF v IS NULL OR v NOT IN ('e015f98cbdd180677717c683e1b930bd', 'd2f4f214ceb2ee71b97e16b31273d0a2') THEN RAISE EXCEPTION 'ga_scrap_equipment_problem 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_candidates(text,uuid,integer)');
  IF v IS NULL OR v NOT IN ('bd1b7b99d7e89b18517eb5c37fab5e62', '06d609b824db7e3d5fe1769e67e37e19') THEN RAISE EXCEPTION 'ga_ws_scrap_candidates 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $guard$;

-- 備份前一版函式定義（只在現行是前一版時備份；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_validate_equipment()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_validate_equipment()') AND md5(replace(p.prosrc, E'\r', '')) IN ('ac4c6113f8cd603242fb36de087ae042')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_po_check_ready(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_check_ready(uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('e88c2e65d47ea9298e6df0f9b3a5538a')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_po_items_apply(uuid,jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_items_apply(uuid,jsonb)') AND md5(replace(p.prosrc, E'\r', '')) IN ('4e39e6aa6a90bb36db342dc35005a8f1')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_po_data(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_data(uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('5b0ee697a01384f3280c559880e5fd36')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_po_dispatch_data(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_dispatch_data(uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('ab14017738450d91307a24fd84571a00')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_po_receipts_get(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_po_receipts_get(uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('b73352121b25549d2add2000ebc075b2')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_po_receipt_data(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_receipt_data(uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('201860ae666b27dbcdc1632b8bed820e')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_po_serial_conflict(uuid,text,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_serial_conflict(uuid,text,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('1dbb9eb1f0137c827db7e07dccfe8147')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_onboarding_set_serial(uuid,text,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_onboarding_set_serial(uuid,text,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('752330a171d8fb039c15ac93792e7a4a')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_po_receive(uuid,jsonb,jsonb,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('ff0bec8ce6a88e32659e7968033fe965')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_po_dispatch(uuid,uuid,numeric,uuid,text,uuid,jsonb,text,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_po_dispatch(uuid,uuid,numeric,uuid,text,uuid,jsonb,text,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('7f6ad0cab4ceca09fe8126b007b1dad3')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_po_receipt_void(uuid,uuid,text,text,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_po_receipt_void(uuid,uuid,text,text,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('541552c68eca440f55ba8e05ecf88d06')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_inv_post(text,uuid,uuid,numeric,text,text,text,text,timestamp with time zone,text,uuid,jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_inv_post(text,uuid,uuid,numeric,text,text,text,text,timestamp with time zone,text,uuid,jsonb)') AND md5(replace(p.prosrc, E'\r', '')) IN ('d3c174eee2a32e74f8e10330e0edd544')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_inv_add_location_parts(uuid,jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_inv_add_location_parts(uuid,jsonb)') AND md5(replace(p.prosrc, E'\r', '')) IN ('771d45d3fbaba6b2bdbd2b6daadbdbbc')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_transfer_confirm_receive(uuid,text,jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)') AND md5(replace(p.prosrc, E'\r', '')) IN ('2989b9857209ab5f5bac55502faaa557')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('6aa1a78c19820e5a4de54e93422f84e3')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_scrap_equipment_problem(uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_scrap_equipment_problem(uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('e015f98cbdd180677717c683e1b930bd')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_scrap_candidates(text,uuid,integer)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_scrap_candidates(text,uuid,integer)') AND md5(replace(p.prosrc, E'\r', '')) IN ('bd1b7b99d7e89b18517eb5c37fab5e62')
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ga_validate_equipment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_part ga_parts%ROWTYPE;
  v_cat ga_item_categories%ROWTYPE;
  v_brand TEXT;
  v_model TEXT;
BEGIN
  NEW.name := btrim(NEW.name);
  NEW.asset_code := ga_normalize_optional_text(NEW.asset_code);
  NEW.barcode := ga_normalize_optional_text(NEW.barcode);
  NEW.brand := ga_normalize_optional_text(NEW.brand);
  NEW.model := ga_normalize_optional_text(NEW.model);
  NEW.serial_number := ga_normalize_optional_text(NEW.serial_number);
  NEW.area := ga_normalize_optional_text(NEW.area);
  NEW.location_detail := ga_normalize_optional_text(NEW.location_detail);
  NEW.purpose := ga_normalize_optional_text(NEW.purpose);
  NEW.notes := ga_normalize_optional_text(NEW.notes);
  NEW.image_path := ga_normalize_optional_text(NEW.image_path);
  NEW.deletion_reason := ga_normalize_optional_text(NEW.deletion_reason);

  IF NEW.name IS NULL OR NEW.name = '' THEN
    RAISE EXCEPTION '請輸入設備名稱';
  END IF;

  IF NEW.store_id IS NOT NULL AND NOT ga_is_store_active(NEW.store_id) THEN
    RAISE EXCEPTION '設備所屬門市必須存在且啟用';
  END IF;

  -- 第二批：品類、必填旗標與卡號都由品號帶出（part_id -> ga_parts -> ga_item_categories）。
  -- part_id 為空時只略過品類相關檢查、也不取卡號（「新設備必有品號」關卡是第三批）。
  IF NEW.part_id IS NOT NULL THEN
    SELECT * INTO v_part FROM ga_parts WHERE id = NEW.part_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '設備卡的品號不存在';
    END IF;
    IF v_part.item_category_id IS NOT NULL THEN
      SELECT * INTO v_cat FROM ga_item_categories WHERE id = v_part.item_category_id;
    END IF;
    -- 品牌、型號：卡上沒填就用品號的值（新增時寫回卡上），再用品類旗標檢查。
    v_brand := COALESCE(NEW.brand, ga_normalize_optional_text(v_part.brand));
    v_model := COALESCE(NEW.model, ga_normalize_optional_text(v_part.model));
    IF TG_OP = 'INSERT' THEN
      NEW.brand := v_brand;
      NEW.model := v_model;
    END IF;
    IF v_cat.id IS NOT NULL THEN
      IF v_cat.requires_brand AND v_brand IS NULL THEN
        RAISE EXCEPTION '此品類要求填寫品牌（請在品號或設備卡補上）';
      END IF;
      IF v_cat.requires_model AND v_model IS NULL THEN
        RAISE EXCEPTION '此品類要求填寫型號（請在品號或設備卡補上）';
      END IF;
      -- 序號：庫存中（IN_STOCK，掛在倉庫）的卡可以先不填，離開倉庫（轉門市、出庫）前要補。
      IF v_cat.requires_serial_number AND NEW.serial_number IS NULL AND NEW.status IS DISTINCT FROM 'IN_STOCK' THEN
        RAISE EXCEPTION '此品類要求填寫序號';
      END IF;
    END IF;
  END IF;

  IF NEW.purchase_amount IS NOT NULL AND NEW.purchase_amount < 0 THEN
    RAISE EXCEPTION '購買金額不可為負數';
  END IF;

  IF jsonb_typeof(NEW.specs) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION '設備 specs 必須是 JSON object';
  END IF;

  IF NEW.has_warranty = false AND NEW.warranty_end_date IS NOT NULL THEN
    RAISE EXCEPTION '無保固時 warranty_end_date 必須為 NULL';
  END IF;

  IF NEW.image_path IS NOT NULL AND (
    NEW.image_path ~* '^[a-z][a-z0-9+.-]*:'
    OR NEW.image_path ~ '\\'
    OR NEW.image_path ~ '(^|/)\.\.(/|$)'
    OR NEW.image_path ~ '^/'
  ) THEN
    RAISE EXCEPTION '設備 image_path 僅可保存安全的相對 Storage Path';
  END IF;

  -- 新卡號：品類英文 4 碼 + 取得日期 YYYYMMDD + 流水 3 碼；取得日期用購置日，沒有就用台北今日。
  IF TG_OP = 'INSERT' AND NEW.asset_code IS NULL AND v_cat.id IS NOT NULL THEN
    NEW.asset_code := ga_next_card_no(v_cat.id, COALESCE(NEW.purchased_at, (now() AT TIME ZONE 'Asia/Taipei')::date));
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_by := auth.uid();
    NEW.updated_by := auth.uid();
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.created_at := OLD.created_at;
    NEW.created_by := OLD.created_by;
    NEW.updated_at := NOW();
    NEW.updated_by := auth.uid();
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_check_ready(p_po_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_po public.ga_purchase_orders%ROWTYPE;
  v_it record;
  v_r uuid;
  v_req public.ga_service_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id;
  IF NOT EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id) THEN PERFORM public.ga_po_raise(400, 'ITEMS_REQUIRED', '請至少加入一個品項'); END IF;
  IF v_po.vendor_id IS NULL THEN PERFORM public.ga_po_raise(422, 'VENDOR_REQUIRED', '請先選擇供應商'); END IF;
  PERFORM public.ga_po_check_vendor(v_po.vendor_id);
  FOR v_it IN SELECT i.*, p.is_active AS part_active, p.deleted_at AS part_deleted
                FROM public.ga_purchase_order_items i LEFT JOIN public.ga_parts p ON p.id = i.part_id WHERE i.po_id = p_po_id ORDER BY i.line_no LOOP
    IF v_it.unit_price <= 0 THEN PERFORM public.ga_po_raise(422, 'PRICE_REQUIRED', '第 ' || v_it.line_no || ' 項還沒有填單價（單價要大於 0）'); END IF;
    IF v_it.part_id IS NOT NULL AND (v_it.part_deleted IS NOT NULL OR NOT v_it.part_active) THEN
      PERFORM public.ga_po_raise(409, 'PART_INACTIVE', '第 ' || v_it.line_no || ' 項的料件已停用或刪除，請修改品項');
    END IF;
    IF v_it.fulfil_mode = 'STOCK' AND v_po.receiving_location_id IS NULL THEN
      PERFORM public.ga_po_raise(422, 'RECEIVING_LOCATION_REQUIRED', '有品項要入總部庫存，請先選擇收貨位置');
    END IF;
    IF v_it.fulfil_mode = 'DIRECT_ASSET' THEN
      IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_it.target_store_id AND is_active) THEN
        PERFORM public.ga_po_raise(422, 'TARGET_STORE_INVALID', '第 ' || v_it.line_no || ' 項送往的門市已停用');
      END IF;
      -- 到貨直送門市只許要建卡的品項（01、02、06、07，或 03/04/05 單價達門檻／資訊儲存）。
      IF NOT public.ga_part_needs_card(v_it.part_id, public.ga_po_item_gross_unit_price_base(v_it.id)) THEN
        PERFORM public.ga_po_raise(422, 'DIRECT_NOT_CARD', '第 ' || v_it.line_no || ' 項不需要建設備卡，不能選「到貨直送門市」，請改為入總部庫存');
      END IF;
    END IF;
  END LOOP;
  IF v_po.receiving_location_id IS NOT NULL THEN PERFORM public.ga_po_check_location(v_po.receiving_location_id); END IF;
  FOR v_r IN SELECT DISTINCT request_id FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND request_id IS NOT NULL ORDER BY 1 LOOP
    SELECT * INTO v_req FROM public.ga_service_requests WHERE id = v_r;
    IF NOT FOUND OR v_req.deleted_at IS NOT NULL OR v_req.main_status IN ('COMPLETED', 'REJECTED', 'CANCELED') THEN
      PERFORM public.ga_po_raise(409, 'REQUEST_CLOSED', '連到的需求單' || COALESCE('（' || v_req.request_no || '）', '') || '已結案、駁回、取消或刪除，請修改品項');
    END IF;
    PERFORM public.ga_po_check_request_limit(p_po_id, v_r);
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_items_apply(p_po_id uuid, p_items jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_num constant text := '^[0-9]+(\.[0-9]{1,4})?$';
  v_no integer := 0;
  v_item jsonb;
  v_pid uuid;
  v_rid uuid;
  v_sid uuid;
  v_nid uuid;
  v_part public.ga_parts%ROWTYPE;
  v_req public.ga_service_requests%ROWTYPE;
  v_name text;
  v_spec text;
  v_unit text;
  v_mode text;
  v_qty numeric;
  v_base numeric;
  v_price numeric;
  v_txt text;
  v_over text;
  v_note text;
  v_rids uuid[] := ARRAY[]::uuid[];
  v_r uuid;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN PERFORM public.ga_po_raise(400, 'ITEMS_INVALID', '品項必須是清單'); END IF;
  IF jsonb_array_length(p_items) = 0 THEN PERFORM public.ga_po_raise(400, 'ITEMS_REQUIRED', '請至少加入一個品項'); END IF;
  IF jsonb_array_length(p_items) > 50 THEN PERFORM public.ga_po_raise(400, 'TOO_MANY_ITEMS', '一張採購單最多 50 個品項'); END IF;
  DELETE FROM public.ga_purchase_order_items WHERE po_id = p_po_id;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_no := v_no + 1;
    v_pid := NULL; v_rid := NULL; v_sid := NULL; v_part := NULL;
    IF jsonb_typeof(v_item) <> 'object' THEN PERFORM public.ga_po_raise(400, 'ITEM_INVALID', '第 ' || v_no || ' 項格式錯誤'); END IF;
    -- 料件
    v_txt := ga_normalize_optional_text(v_item->>'part_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'ITEM_INVALID', '第 ' || v_no || ' 項的料件格式錯誤'); END IF;
      v_pid := v_txt::uuid;
      SELECT * INTO v_part FROM public.ga_parts WHERE id = v_pid AND deleted_at IS NULL;
      IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'PART_NOT_FOUND', '第 ' || v_no || ' 項的料件不存在或已被刪除'); END IF;
      IF NOT v_part.is_active THEN PERFORM public.ga_po_raise(409, 'PART_INACTIVE', '第 ' || v_no || ' 項的料件「' || v_part.name || '」已停用'); END IF;
    END IF;
    -- 名稱、規格、單位
    v_name := ga_normalize_optional_text(v_item->>'item_name');
    IF v_name IS NULL AND v_pid IS NOT NULL THEN v_name := v_part.name; END IF;
    IF v_name IS NULL THEN PERFORM public.ga_po_raise(400, 'ITEM_NAME_REQUIRED', '第 ' || v_no || ' 項請選擇料件或填寫品名'); END IF;
    IF length(v_name) > 200 THEN PERFORM public.ga_po_raise(400, 'ITEM_NAME_TOO_LONG', '第 ' || v_no || ' 項品名不可超過 200 字'); END IF;
    v_spec := ga_normalize_optional_text(v_item->>'spec');
    IF v_spec IS NOT NULL AND length(v_spec) > 200 THEN PERFORM public.ga_po_raise(400, 'SPEC_TOO_LONG', '第 ' || v_no || ' 項規格不可超過 200 字'); END IF;
    v_unit := ga_normalize_optional_text(v_item->>'unit');
    IF v_pid IS NOT NULL THEN
      IF v_unit IS NULL THEN v_unit := v_part.base_unit; END IF;
      IF v_unit <> v_part.base_unit AND NOT (v_part.purchase_unit IS NOT NULL AND v_unit = v_part.purchase_unit AND v_part.purchase_to_base_rate > 0) THEN
        PERFORM public.ga_po_raise(422, 'INVALID_UNIT', '第 ' || v_no || ' 項的單位只能是料件的基本單位「' || v_part.base_unit || '」' || COALESCE('或採購單位「' || v_part.purchase_unit || '」', ''));
      END IF;
    ELSE
      IF v_unit IS NULL THEN v_unit := '個'; END IF;
      IF length(v_unit) > 20 THEN PERFORM public.ga_po_raise(400, 'UNIT_TOO_LONG', '第 ' || v_no || ' 項單位不可超過 20 字'); END IF;
    END IF;
    -- 數量與單價
    v_txt := ga_normalize_optional_text(v_item->>'quantity');
    IF v_txt IS NULL OR v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '第 ' || v_no || ' 項數量必須大於 0，最多 4 位小數'); END IF;
    v_qty := v_txt::numeric;
    IF v_qty <= 0 OR v_qty > 999999999 THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '第 ' || v_no || ' 項數量必須大於 0，最多 4 位小數'); END IF;
    v_txt := ga_normalize_optional_text(COALESCE(v_item->>'unit_price', '0'));
    IF v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_PRICE', '第 ' || v_no || ' 項單價必須是 0 以上的數字，最多 4 位小數'); END IF;
    v_price := v_txt::numeric;
    IF v_price > 99999999 THEN PERFORM public.ga_po_raise(400, 'INVALID_PRICE', '第 ' || v_no || ' 項單價過大'); END IF;
    v_base := v_qty;
    IF v_pid IS NOT NULL AND v_unit <> v_part.base_unit THEN v_base := round(v_qty * v_part.purchase_to_base_rate, 4); END IF;
    -- 處理方式
    v_mode := COALESCE(ga_normalize_optional_text(v_item->>'fulfil_mode'), CASE WHEN v_pid IS NOT NULL THEN 'STOCK' ELSE 'NO_STOCK' END);
    IF v_mode NOT IN ('STOCK', 'DIRECT_ASSET', 'NO_STOCK') THEN PERFORM public.ga_po_raise(400, 'INVALID_FULFIL_MODE', '第 ' || v_no || ' 項的處理方式錯誤'); END IF;
    IF v_mode IN ('STOCK', 'DIRECT_ASSET') AND v_pid IS NULL THEN PERFORM public.ga_po_raise(422, 'PART_REQUIRED', '第 ' || v_no || ' 項要' || CASE WHEN v_mode = 'STOCK' THEN '入總部庫存' ELSE '到貨直送門市' END || '，必須選擇商品主檔的品號（只有「只登錄到貨」的品項，例如運費、安裝費，可以只填自由品名）'); END IF;
    IF v_mode = 'DIRECT_ASSET' THEN
      v_txt := ga_normalize_optional_text(v_item->>'target_store_id');
      IF v_txt IS NULL OR v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'TARGET_STORE_REQUIRED', '第 ' || v_no || ' 項要到貨直送門市，請選擇送往的門市'); END IF;
      v_sid := v_txt::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_sid AND is_active) THEN PERFORM public.ga_po_raise(422, 'TARGET_STORE_INVALID', '第 ' || v_no || ' 項送往的門市不存在或已停用'); END IF;
      IF v_base <> trunc(v_base) THEN PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_INTEGER', '第 ' || v_no || ' 項要建設備卡，數量（換算基本單位後）必須是整數'); END IF;
    END IF;
    -- 需求單連結
    v_txt := ga_normalize_optional_text(v_item->>'request_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'ITEM_INVALID', '第 ' || v_no || ' 項的需求單格式錯誤'); END IF;
      v_rid := v_txt::uuid;
      SELECT * INTO v_req FROM public.ga_service_requests WHERE id = v_rid AND deleted_at IS NULL;
      IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'REQUEST_NOT_FOUND', '第 ' || v_no || ' 項連到的需求單不存在或已被刪除'); END IF;
      IF v_req.main_status IN ('COMPLETED', 'REJECTED', 'CANCELED') THEN PERFORM public.ga_po_raise(409, 'REQUEST_CLOSED', '第 ' || v_no || ' 項連到的需求單（' || v_req.request_no || '）已結案、駁回或取消，不能再開採購單'); END IF;
      IF v_req.request_type = 'REPAIR' THEN PERFORM public.ga_po_raise(422, 'REPAIR_NOT_PURCHASE', '第 ' || v_no || ' 項連到的需求單（' || v_req.request_no || '）是維修單，不能走採購'); END IF;
      IF v_req.part_id IS NOT NULL AND v_pid IS NOT NULL AND v_req.part_id <> v_pid THEN
        PERFORM public.ga_po_raise(422, 'REQUEST_PART_MISMATCH', '第 ' || v_no || ' 項的料件和需求單（' || v_req.request_no || '）指定的料件不同');
      END IF;
      IF NOT (v_rid = ANY (v_rids)) THEN v_rids := array_append(v_rids, v_rid); END IF;
    END IF;
    v_over := ga_normalize_optional_text(v_item->>'over_request_reason');
    IF v_over IS NOT NULL AND length(v_over) > 200 THEN PERFORM public.ga_po_raise(400, 'REASON_TOO_LONG', '第 ' || v_no || ' 項超量原因不可超過 200 字'); END IF;
    v_note := ga_normalize_optional_text(v_item->>'notes');
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN PERFORM public.ga_po_raise(400, 'NOTES_TOO_LONG', '第 ' || v_no || ' 項備註不可超過 500 字'); END IF;
    INSERT INTO public.ga_purchase_order_items (po_id, line_no, part_id, item_name, spec, unit, quantity, quantity_base, unit_price, line_amount, request_id,
                                                fulfil_mode, target_store_id, over_request_reason, notes)
    VALUES (p_po_id, v_no, v_pid, v_name, v_spec, v_unit, v_qty, v_base, v_price, round(v_qty * v_price), v_rid,
            v_mode, v_sid, v_over, v_note)
    RETURNING id INTO v_nid;
    PERFORM public.ga_ib1_item_incl(p_po_id, v_no); -- GAIB1-S3
    -- 到貨直送門市只許要建卡的品項（含稅單價判斷；03/04/05 單價不到門檻就是數量庫存，不能直送）。
    IF v_mode = 'DIRECT_ASSET' AND NOT public.ga_part_needs_card(v_pid, public.ga_po_item_gross_unit_price_base(v_nid)) THEN
      PERFORM public.ga_po_raise(422, 'DIRECT_NOT_CARD', '第 ' || v_no || ' 項「' || v_name || '」不需要建設備卡（品類或單價未達建卡條件），不能選「到貨直送門市」，請改為入總部庫存');
    END IF;
  END LOOP;
  -- 需求量加總（依需求單排序取鎖，避免死結）
  FOR v_r IN SELECT x FROM unnest(v_rids) x ORDER BY x LOOP
    PERFORM public.ga_po_check_request_limit(p_po_id, v_r);
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_data(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_billing boolean := public.ga_po_can_vendor(v_uid);
  v_po public.ga_purchase_orders%ROWTYPE;
  v_obj jsonb;
  v_vend public.ga_vendors%ROWTYPE;
  v_items jsonb;
  v_events jsonb;
BEGIN
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_obj := to_jsonb(v_po) - 'create_key' - 'create_hash' - 'vendor_tax_id_snapshot' - 'vendor_payment_terms_snapshot';
  IF v_po.vendor_id IS NOT NULL THEN SELECT * INTO v_vend FROM public.ga_vendors WHERE id = v_po.vendor_id; END IF;
  v_obj := v_obj || jsonb_build_object(
    'status_label', public.ga_po_status_label(v_po.status),
    'vendor_name', COALESCE(v_po.vendor_name_snapshot, v_vend.name),
    'vendor_current_name', v_vend.name,
    'vendor_current_status', v_vend.status,
    'vendor_billing_visible', v_billing,
    -- 已下訂用下訂當時的快照，草稿階段顯示廠商目前資料；兩者都只給有廠商檢視或管理權限者。
    'vendor_tax_id', CASE WHEN v_billing THEN CASE WHEN v_po.ordered_at IS NOT NULL THEN v_po.vendor_tax_id_snapshot ELSE v_vend.tax_id END END,
    'vendor_payment_terms', CASE WHEN v_billing THEN CASE WHEN v_po.ordered_at IS NOT NULL THEN v_po.vendor_payment_terms_snapshot ELSE v_vend.payment_terms END END,
    'source_request_no', (SELECT request_no FROM public.ga_service_requests WHERE id = v_po.source_request_id),
    'receiving_location_name', (SELECT name FROM public.ga_inventory_locations WHERE id = v_po.receiving_location_id),
    'created_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.created_by),
    'submitted_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.submitted_by),
    'approved_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.approved_by),
    'ordered_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.ordered_by));
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', i.id, 'line_no', i.line_no, 'part_id', i.part_id, 'part_name', p.name, 'item_name', i.item_name, 'spec', i.spec, 'unit', i.unit,
      'quantity', i.quantity, 'quantity_base', i.quantity_base, 'base_unit', p.base_unit, 'unit_price', i.unit_price, 'line_amount', i.line_amount, 'unit_price_gross', i.unit_price_gross, 'line_gross', i.line_gross, /* GAIB1-S3 */
      'request_id', i.request_id, 'request_no', r.request_no, 'fulfil_mode', i.fulfil_mode, 'target_store_id', i.target_store_id, 'target_store_name', s.store_name,
      'needs_card', public.ga_part_needs_card(i.part_id, public.ga_po_item_gross_unit_price_base(i.id)), 'over_request_reason', i.over_request_reason,
      'received_qty', i.received_qty, 'dispatched_qty', i.dispatched_qty, 'notes', i.notes) ORDER BY i.line_no), '[]'::jsonb)
    INTO v_items
    FROM public.ga_purchase_order_items i
    LEFT JOIN public.ga_parts p ON p.id = i.part_id
    LEFT JOIN public.ga_service_requests r ON r.id = i.request_id
    LEFT JOIN public.stores s ON s.id = i.target_store_id
   WHERE i.po_id = p_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', e.id, 'event_type', e.event_type, 'from_status', e.from_status, 'to_status', e.to_status, 'actor_id', e.actor_id,
      'actor_name', (SELECT full_name FROM public.profiles WHERE id = e.actor_id), 'note', e.note, 'payload', e.payload, 'created_at', e.created_at) ORDER BY e.created_at, e.id), '[]'::jsonb)
    INTO v_events FROM public.ga_purchase_order_events e WHERE e.po_id = p_id;
  RETURN v_obj || public.ga_ib1_po_data_ext(p_id) /* GAIB1-S2 */ || jsonb_build_object('items', v_items, 'events', v_events);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_dispatch_data(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_d public.ga_stock_dispatches%ROWTYPE;
BEGIN
  SELECT * INTO v_d FROM public.ga_stock_dispatches WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN (to_jsonb(v_d) - 'idempotency_key' - 'payload_hash') || jsonb_build_object(
    'store_name', (SELECT COALESCE(short_name, store_name) FROM public.stores WHERE id = v_d.store_id),
    'part_name', (SELECT name FROM public.ga_parts WHERE id = v_d.part_id),
    'created_by_name', (SELECT full_name FROM public.profiles WHERE id = v_d.created_by),
    'equipment', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'asset_code', e.asset_code, 'name', e.name, 'serial_number', e.serial_number,
                           'onboarding_status', e.onboarding_status, 'warranty_start_date', e.warranty_start_date, 'warranty_end_date', e.warranty_end_date,
                           'source_receipt_item_id', e.source_receipt_item_id, 'purchase_amount', e.purchase_amount) ORDER BY e.asset_code NULLS LAST, e.created_at, e.id), '[]'::jsonb)
                    FROM public.ga_equipment e WHERE e.source_dispatch_id = v_d.id));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_po_receipts_get(p_po_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_po_can_view(v_uid) THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '沒有查看採購單的權限'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders WHERE id = p_po_id) THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這張採購單'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'receipts', (SELECT COALESCE(jsonb_agg(public.ga_po_receipt_data(r.id) ORDER BY r.received_date, r.created_at, r.id), '[]'::jsonb) FROM public.ga_purchase_receipts r WHERE r.po_id = p_po_id),
    'dispatches', (SELECT COALESCE(jsonb_agg(public.ga_po_dispatch_data(d.id) ORDER BY d.created_at, d.id), '[]'::jsonb)
                     FROM public.ga_stock_dispatches d JOIN public.ga_purchase_order_items i ON i.id = d.po_item_id WHERE i.po_id = p_po_id),
    'items', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'po_item_id', i.id, 'line_no', i.line_no, 'item_name', i.item_name, 'unit', i.unit, 'fulfil_mode', i.fulfil_mode, 'quantity', i.quantity,
                'received_qty', i.received_qty, 'remaining_qty', i.quantity - i.received_qty,
                'received_base', COALESCE((SELECT sum(ri.accepted_base) FROM public.ga_purchase_receipt_items ri WHERE ri.po_item_id = i.id AND ri.inventory_transaction_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_receipts vr WHERE vr.id = ri.receipt_id AND vr.voided_at IS NOT NULL)), 0),
                'dispatched_base', i.dispatched_qty,
                'dispatchable_base', 0,
                'card_count', (SELECT count(*) FROM public.ga_equipment e WHERE e.source_po_item_id = i.id AND e.deleted_at IS NULL),
                'needs_card', public.ga_part_needs_card(i.part_id, public.ga_po_item_gross_unit_price_base(i.id))) ORDER BY i.line_no), '[]'::jsonb)
                FROM public.ga_purchase_order_items i WHERE i.po_id = p_po_id)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_receipt_data(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_r public.ga_purchase_receipts%ROWTYPE;
  v_items jsonb;
BEGIN
  SELECT * INTO v_r FROM public.ga_purchase_receipts WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', ri.id, 'po_item_id', ri.po_item_id, 'line_no', i.line_no, 'item_name', i.item_name, 'unit', i.unit, 'fulfil_mode', i.fulfil_mode,
      'delivered_qty', ri.delivered_qty, 'accepted_qty', ri.accepted_qty, 'rejected_qty', ri.rejected_qty, 'accepted_base', ri.accepted_base,
      'reason', ri.reason, 'received_part_id', ri.received_part_id, 'received_part_name', rp.name, 'location_id', ri.location_id, 'location_name', l.name,
      'change_reason', ri.change_reason, 'inventory_transaction_id', ri.inventory_transaction_id, 'dispatched_qty', ri.dispatched_qty,
      'equipment', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'asset_code', e.asset_code, 'name', e.name, 'store_id', e.store_id, 'serial_number', e.serial_number,
                                    'onboarding_status', e.onboarding_status, 'warranty_start_date', e.warranty_start_date,
                                    'status', e.status, 'inventory_location_id', e.inventory_location_id, 'property_type', e.property_type, 'property_no', e.property_no) ORDER BY e.asset_code NULLS LAST, e.created_at, e.id), '[]'::jsonb)
                      FROM public.ga_equipment e WHERE e.source_receipt_item_id = ri.id AND e.source_dispatch_id IS NULL AND e.deleted_at IS NULL)
    ) ORDER BY i.line_no), '[]'::jsonb)
    INTO v_items
    FROM public.ga_purchase_receipt_items ri
    JOIN public.ga_purchase_order_items i ON i.id = ri.po_item_id
    LEFT JOIN public.ga_parts rp ON rp.id = ri.received_part_id
    LEFT JOIN public.ga_inventory_locations l ON l.id = ri.location_id
   WHERE ri.receipt_id = p_id;
  RETURN (to_jsonb(v_r) - 'idempotency_key' - 'payload_hash' - 'void_key') || jsonb_build_object(
    'created_by_name', (SELECT full_name FROM public.profiles WHERE id = v_r.created_by), 'items', v_items) || public.ga_ib1_receipt_data_ext(p_id); -- GAIB1-S3
END;
$function$;

DROP FUNCTION IF EXISTS public.ga_po_serial_conflict(uuid,text,uuid);
CREATE OR REPLACE FUNCTION public.ga_po_serial_conflict(p_part_id uuid, p_serial text, p_exclude_equipment_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- 以序號取交易鎖：兩個交易同時登錄同一序號時，後到的等前一個提交後才檢查，不會雙雙通過。
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_serial:' || upper(btrim(p_serial)), 0));
  -- 第二批：同品號，或同品牌＋同型號（品牌型號取品號的值）視為同型號。
  RETURN EXISTS (
    SELECT 1 FROM public.ga_equipment e, public.ga_parts p
     WHERE p.id = p_part_id AND e.deleted_at IS NULL AND upper(btrim(e.serial_number)) = upper(btrim(p_serial))
       AND (p_exclude_equipment_id IS NULL OR e.id <> p_exclude_equipment_id)
       AND (e.part_id = p.id
            OR (NULLIF(btrim(p.brand), '') IS NOT NULL AND NULLIF(btrim(p.model), '') IS NOT NULL
                AND upper(e.brand) = upper(btrim(p.brand)) AND upper(e.model) = upper(btrim(p.model)))));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_onboarding_set_serial(p_equipment_id uuid, p_serial text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_serial text := ga_normalize_optional_text(p_serial);
  v_reason text := ga_normalize_optional_text(p_reason);
  v_e public.ga_equipment%ROWTYPE;
  v_ok boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF v_serial IS NULL THEN RETURN public.ga_po_err(400, 'SERIAL_REQUIRED', '請輸入序號'); END IF;
  IF length(v_serial) > 100 THEN RETURN public.ga_po_err(400, 'SERIAL_TOO_LONG', '序號不可超過 100 字'); END IF;
  IF v_reason IS NOT NULL AND length(v_reason) > 200 THEN RETURN public.ga_po_err(400, 'REASON_TOO_LONG', '原因不可超過 200 字'); END IF;
  BEGIN
    SELECT * INTO v_e FROM public.ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這台設備'); END IF;
    v_ok := has_permission(v_uid, 'general_affairs.equipment.manage')
            OR EXISTS (SELECT 1 FROM public.store_managers WHERE user_id = v_uid AND store_id = v_e.store_id);
    IF NOT v_ok THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '只有這間門市的店長或擁有設備管理權限的人可以補填序號'); END IF;
    IF v_e.status IN ('SCRAPPED', 'RETIRED') THEN RETURN public.ga_po_err(409, 'INVALID_STATE', '這台設備已報廢或退役，不能補填序號'); END IF;
    IF v_e.serial_number IS NOT NULL AND upper(btrim(v_e.serial_number)) = upper(v_serial) THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', v_e.id, 'serial_number', v_e.serial_number, 'changed', false));
    END IF;
    IF v_e.serial_number IS NOT NULL AND v_reason IS NULL THEN
      RETURN public.ga_po_err(400, 'REASON_REQUIRED', '這台設備已有序號（' || v_e.serial_number || '），要修改必須填寫原因');
    END IF;
    IF v_e.part_id IS NOT NULL AND public.ga_po_serial_conflict(v_e.part_id, v_serial, v_e.id)
       OR EXISTS (SELECT 1 FROM public.ga_equipment x WHERE x.deleted_at IS NULL AND x.id <> v_e.id AND upper(btrim(x.serial_number)) = upper(v_serial)
                    AND v_e.brand IS NOT NULL AND v_e.model IS NOT NULL AND upper(x.brand) = upper(v_e.brand) AND upper(x.model) = upper(v_e.model)) THEN
      RETURN public.ga_po_err(409, 'SERIAL_DUPLICATE', '序號「' || v_serial || '」已被同型號的其他設備使用');
    END IF;
    UPDATE public.ga_equipment SET serial_number = v_serial WHERE id = v_e.id;
    INSERT INTO public.ga_equipment_serial_events (equipment_id, old_serial, new_serial, reason, actor_id) VALUES (v_e.id, v_e.serial_number, v_serial, v_reason, v_uid);
    RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', v_e.id, 'serial_number', v_serial, 'changed', true));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_po_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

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
  v_card boolean;
  v_gross numeric;
  v_ser jsonb;
  v_serial text;
  v_cards_total integer := 0;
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

      v_card := false; v_ser := NULL;
      IF v_item.fulfil_mode IN ('STOCK', 'DIRECT_ASSET') THEN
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
        ELSIF ga_normalize_optional_text(v_line->>'location_id') IS NOT NULL THEN
          PERFORM public.ga_po_raise(400, 'LINE_INVALID', '「' || v_item.item_name || '」是到貨直送門市，不能指定收貨位置');
        END IF;
        -- 收到的品號：預設採購單的品號，改收替代品須填變更原因（卡品項也可以改收替代品）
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
        -- 要不要建卡：實收品號的品類，加上 PO 原品項的含稅單價（03、04、05 依門檻；01、02、06、07 一律建卡）。
        v_gross := public.ga_po_item_gross_unit_price_base(v_iid);
        v_card := public.ga_part_needs_card(v_rpart.id, v_gross);
        IF v_item.fulfil_mode = 'DIRECT_ASSET' AND NOT v_card THEN
          PERFORM public.ga_po_raise(422, 'DIRECT_NOT_CARD', '「' || v_rpart.name || '」不需要建設備卡，不能到貨直送門市，請改為入總部庫存');
        END IF;
        IF v_card THEN
          IF v_acc_base <> trunc(v_acc_base) THEN
            PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_INTEGER', '「' || v_item.item_name || '」要建設備卡，驗入量換算成基本單位後必須是整數');
          END IF;
          IF v_acc_base > 200 THEN
            PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_LIMIT', '「' || v_item.item_name || '」單次最多建 200 張設備卡，請分次登錄到貨');
          END IF;
        END IF;
        -- 序號（選填；建卡才收；筆數不可超過卡數）
        v_ser := v_line->'serials';
        IF v_ser IS NOT NULL AND jsonb_typeof(v_ser) <> 'null' THEN
          IF NOT v_card THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '「' || v_item.item_name || '」不建設備卡，不能填序號'); END IF;
          IF jsonb_typeof(v_ser) <> 'array' THEN PERFORM public.ga_po_raise(400, 'SERIALS_INVALID', '「' || v_item.item_name || '」的序號清單格式錯誤'); END IF;
          IF jsonb_array_length(v_ser) > v_acc_base THEN PERFORM public.ga_po_raise(400, 'TOO_MANY_SERIALS', '「' || v_item.item_name || '」的序號筆數（' || jsonb_array_length(v_ser) || '）不可超過建卡張數（' || public.ga_po_fmt(v_acc_base) || '）'); END IF;
        END IF;
      ELSE
        IF ga_normalize_optional_text(v_line->>'location_id') IS NOT NULL OR ga_normalize_optional_text(v_line->>'received_part_id') IS NOT NULL THEN
          PERFORM public.ga_po_raise(400, 'LINE_INVALID', '「' || v_item.item_name || '」不入庫存，不能指定收貨位置或收到的料件');
        END IF;
      END IF;

      INSERT INTO public.ga_purchase_receipt_items (receipt_id, po_item_id, delivered_qty, accepted_qty, rejected_qty, accepted_base, reason, received_part_id, location_id, change_reason)
      VALUES (v_rid, v_iid, v_deliv, v_acc, v_deliv - v_acc, v_acc_base, v_reason, v_rpart.id, v_loc, v_chg) RETURNING id INTO v_riid;

      IF v_card AND v_acc_base > 0 THEN
        -- 入庫即建卡：每件一張卡。到貨直送門市的卡掛門市（使用中）；其餘掛收貨位置（庫存中），不入數量庫存。
        v_price := round(v_item.unit_price / v_ratio, 2);
        FOR v_k IN 1..v_acc_base::integer LOOP
          v_serial := CASE WHEN v_ser IS NOT NULL AND jsonb_typeof(v_ser) = 'array' THEN ga_normalize_optional_text(v_ser ->> (v_k - 1)) END;
          PERFORM public.ga_po_make_card(v_rpart.id, CASE WHEN v_item.fulfil_mode = 'DIRECT_ASSET' THEN v_item.target_store_id END,
            CASE WHEN v_item.fulfil_mode = 'STOCK' THEN v_loc END, v_serial, v_date, v_price, p_po_id, v_iid, v_riid, v_item.request_id);
        END LOOP;
        v_cards_total := v_cards_total + v_acc_base::integer;
      ELSIF v_item.fulfil_mode = 'STOCK' AND v_acc > 0 THEN
        v_res := public.ga_ws_inv_post('RECEIPT', v_loc, v_rpart.id, v_acc, v_utype, '採購到貨驗入：' || v_rno, v_note,
          v_key || ':RC:' || v_iid::text, v_occ, 'GA_PURCHASE_ORDER', p_po_id,
          jsonb_build_object('po_no', v_po.po_no, 'receipt_no', v_rno, 'po_item_id', v_iid, 'receipt_item_id', v_riid));
        IF (v_res->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION '%', v_res::text USING ERRCODE = 'GA001'; END IF;
        v_txid := (v_res->'data'->>'transaction_id')::uuid;
        UPDATE public.ga_purchase_receipt_items SET inventory_transaction_id = v_txid WHERE id = v_riid;
      END IF;

      UPDATE public.ga_purchase_order_items SET received_qty = received_qty + v_acc WHERE id = v_iid;
      IF v_acc > 0 AND v_item.request_id IS NOT NULL AND NOT (v_item.request_id = ANY (v_reqs)) THEN v_reqs := array_append(v_reqs, v_item.request_id); END IF;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('po_item_id', v_iid, 'item_name', v_item.item_name, 'delivered_qty', v_deliv, 'accepted_qty', v_acc,
        'fulfil_mode', v_item.fulfil_mode, 'reason', v_reason, 'change_reason', v_chg, 'cards_created', CASE WHEN v_card THEN v_acc_base ELSE 0 END));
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
    RETURN jsonb_build_object('ok', true, 'status', 201, 'idempotent_replay', false, 'cards_created', v_cards_total, 'data', public.ga_po_receipt_data(v_rid), 'po', public.ga_po_data(p_po_id));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_po_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_po_dispatch(p_po_item_id uuid, p_store_id uuid, p_quantity numeric, p_template_id uuid, p_template_reason text, p_source_location_id uuid, p_serials jsonb, p_notes text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_perm jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_perm := public.ga_po_perm_error(v_uid);
  IF v_perm IS NOT NULL THEN RETURN v_perm; END IF;
  -- 第二批：入庫即建卡（驗收時每件一張卡，掛倉庫位置）、需求單出庫選卡轉到門市，不再有「配發成設備」。簽章保留，第三批刪除。
  RETURN public.ga_po_err(409, 'DISPATCH_RETIRED', '「配發成設備」已停用：設備卡在採購驗收時就會建立（掛在倉庫），要送到門市請用需求單的「選卡出庫」或設備轉移單');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_po_receipt_void(p_po_id uuid, p_receipt_id uuid, p_reason text, p_key text, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_perm jsonb;
  v_key text := nullif(btrim(COALESCE(p_key, '')), '');
  v_reason text := nullif(btrim(COALESCE(p_reason, '')), '');
  v_po public.ga_purchase_orders%ROWTYPE;
  r public.ga_purchase_receipts%ROWTYPE;
  v_ri record;
  v_codes text;
  v_bal numeric;
  v_res jsonb;
  v_new_status text;
  v_summary jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_perm := public.ga_po_perm_error(v_uid);
  IF v_perm IS NOT NULL THEN RETURN v_perm; END IF;
  IF v_key IS NULL OR length(v_key) > 64 THEN RETURN public.ga_po_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼（最長 64 字），請重新整理畫面後再送出'); END IF;
  IF p_expected_updated_at IS NULL THEN RETURN public.ga_po_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入畫面'); END IF;
  IF v_reason IS NULL THEN RETURN public.ga_po_err(400, 'REASON_REQUIRED', '作廢進貨必須填寫原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN public.ga_po_err(400, 'REASON_TOO_LONG', '原因不可超過 200 字'); END IF;
  BEGIN
    PERFORM public.ga_pay_lock_po(p_po_id);
    SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這張採購單'); END IF;
    SELECT * INTO r FROM public.ga_purchase_receipts WHERE id = p_receipt_id AND po_id = p_po_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_po_err(404, 'RECEIPT_NOT_FOUND', '找不到這張進貨單，或它不屬於這張採購單'); END IF;
    -- 重送（同識別）：回上次的結果。
    IF r.void_key IS NOT NULL AND r.void_key = v_key THEN
      -- 同一識別、原因也相同才算重送；原因不同代表這是另一個操作，不能回上次的結果（與作廢發票一致）
      IF r.void_reason IS DISTINCT FROM v_reason THEN RETURN public.ga_po_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一個不同內容的作廢使用，請重新整理畫面後再送出'); END IF;
      RETURN jsonb_build_object('ok', true, 'status', 200, 'idempotent_replay', true, 'data', public.ga_po_receipt_data(r.id), 'po', public.ga_po_data(p_po_id));
    END IF;
    IF r.voided_at IS NOT NULL THEN RETURN public.ga_po_err(409, 'ALREADY_VOIDED', '這張進貨單已經作廢了'); END IF;
    IF r.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_po_err(409, 'STALE', '這張進貨單剛被其他人修改，請重新載入後再操作'); END IF;
    IF v_po.status IN ('CLOSED', 'CANCELED') THEN
      RETURN public.ga_po_err(409, 'INVALID_STATE', CASE v_po.status WHEN 'CLOSED' THEN '這張採購單已結案，不能作廢進貨；要更正請先請總務處理' ELSE '這張採購單已取消，不能作廢進貨' END, jsonb_build_object('current_status', v_po.status));
    END IF;
    IF v_po.status NOT IN ('ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED') THEN
      RETURN public.ga_po_err(409, 'INVALID_STATE', '目前狀態是「' || public.ga_po_status_label(v_po.status) || '」，沒有可作廢的進貨', jsonb_build_object('current_status', v_po.status));
    END IF;
    -- 被有效請款單引用
    SELECT string_agg(DISTINCT q.pr_no, '、') INTO v_codes
      FROM public.ga_payment_request_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id WHERE l.receipt_id = r.id AND q.status <> 'VOID';
    IF v_codes IS NOT NULL THEN
      RETURN public.ga_po_err(409, 'RECEIPT_CLAIMED', '這筆進貨已被請款單 ' || v_codes || ' 使用，請先作廢或退回該請款單', jsonb_build_object('payment_request_nos', v_codes));
    END IF;
    -- 連結有效發票
    SELECT string_agg(DISTINCT COALESCE(NULLIF(btrim(i.invoice_no), ''), '（無號碼）'), '、') INTO v_codes
      FROM public.ga_purchase_invoice_receipts ir JOIN public.ga_purchase_invoices i ON i.id = ir.invoice_id WHERE ir.receipt_id = r.id AND i.status = 'ACTIVE';
    IF v_codes IS NOT NULL THEN
      RETURN public.ga_po_err(409, 'RECEIPT_HAS_INVOICE', '這筆進貨連結了發票 ' || v_codes || '，請先到發票頁作廢該發票或解除連結', jsonb_build_object('invoice_nos', v_codes));
    END IF;
    -- 已配發成設備、直接建立設備、沖回後庫存不可為負（即使這個位置允許負庫存）
    FOR v_ri IN SELECT ri.*, i.item_name, i.fulfil_mode FROM public.ga_purchase_receipt_items ri JOIN public.ga_purchase_order_items i ON i.id = ri.po_item_id WHERE ri.receipt_id = r.id ORDER BY i.line_no, ri.id LOOP
      IF v_ri.dispatched_qty > 0 THEN
        RETURN public.ga_po_err(409, 'RECEIPT_DISPATCHED', '「' || v_ri.item_name || '」已配發成設備，這筆進貨不能作廢，請走設備報廢', jsonb_build_object('po_item_id', v_ri.po_item_id));
      END IF;
      IF (v_ri.fulfil_mode = 'DIRECT_ASSET' AND v_ri.accepted_qty > 0) OR EXISTS (SELECT 1 FROM public.ga_equipment e WHERE e.source_receipt_item_id = v_ri.id) THEN
        RETURN public.ga_po_err(409, 'RECEIPT_ASSET_CREATED', '「' || v_ri.item_name || '」在驗入時已建立設備卡，這筆進貨不能作廢；卡有問題請走設備轉移單退回倉庫或設備報廢', jsonb_build_object('po_item_id', v_ri.po_item_id));
      END IF;
      IF v_ri.inventory_transaction_id IS NOT NULL AND v_ri.accepted_base > 0 THEN
        -- 先鎖庫存列再檢查，檢查到沖回之間不會有人同時出庫把餘額用掉
        SELECT COALESCE(sum(b.q), 0) INTO v_bal FROM (SELECT x.quantity_base AS q FROM public.ga_inventory_balances x WHERE x.location_id = v_ri.location_id AND x.part_id = v_ri.received_part_id FOR UPDATE) b;
        IF v_bal < v_ri.accepted_base THEN
          RETURN public.ga_po_err(409, 'STOCK_INSUFFICIENT', '「' || v_ri.item_name || '」這筆進貨入的庫存已被其他單據用掉一部分（目前庫存 ' || public.ga_po_fmt(v_bal) || '、要沖回 ' || public.ga_po_fmt(v_ri.accepted_base)
            || '），沖回會變成負庫存，不能作廢', jsonb_build_object('po_item_id', v_ri.po_item_id, 'balance', v_bal, 'needed', v_ri.accepted_base));
        END IF;
      END IF;
    END LOOP;

    -- 效果：沖回庫存（反向庫存交易）、扣回驗入量
    PERFORM set_config('app.ga_inv_internal_post', 'true', true);
    FOR v_ri IN SELECT ri.*, i.item_name FROM public.ga_purchase_receipt_items ri JOIN public.ga_purchase_order_items i ON i.id = ri.po_item_id WHERE ri.receipt_id = r.id ORDER BY i.line_no, ri.id LOOP
      IF v_ri.inventory_transaction_id IS NOT NULL AND v_ri.accepted_base > 0 THEN
        v_res := public.ga_ws_inv_post('ISSUE', v_ri.location_id, v_ri.received_part_id, v_ri.accepted_base, 'BASE', '作廢進貨沖回：' || r.receipt_no || '（' || v_reason || '）', v_reason,
          v_key || ':VOID:' || v_ri.id::text, NULL, 'GA_PURCHASE_ORDER', p_po_id,
          jsonb_build_object('po_no', v_po.po_no, 'receipt_no', r.receipt_no, 'po_item_id', v_ri.po_item_id, 'receipt_item_id', v_ri.id, 'void', true));
        IF (v_res->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION '%', v_res::text USING ERRCODE = 'GA001'; END IF;
      END IF;
      UPDATE public.ga_purchase_order_items SET received_qty = received_qty - v_ri.accepted_qty WHERE id = v_ri.po_item_id;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('po_item_id', v_ri.po_item_id, 'item_name', v_ri.item_name, 'accepted_qty', v_ri.accepted_qty, 'accepted_base', v_ri.accepted_base));
    END LOOP;
    PERFORM set_config('app.ga_inv_internal_post', 'false', true);

    -- 重算採購單狀態（沒有任何驗入 → ORDERED；有品項還沒收滿 → PARTIALLY_RECEIVED；全收滿 → RECEIVED）
    IF NOT EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND received_qty > 0) THEN v_new_status := 'ORDERED';
    ELSIF EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND received_qty < quantity) THEN v_new_status := 'PARTIALLY_RECEIVED';
    ELSE v_new_status := 'RECEIVED'; END IF;
    UPDATE public.ga_purchase_orders SET status = v_new_status, updated_by = v_uid WHERE id = p_po_id;
    UPDATE public.ga_purchase_receipts SET voided_at = now(), voided_by = v_uid, void_reason = v_reason, void_key = v_key, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = r.id;
    PERFORM public.ga_ib1_receipt_void_ext(p_po_id, r.id, v_reason, v_uid); -- GAIB1-S3
    PERFORM public.ga_po_event(p_po_id, 'receipt_void', v_po.status, v_new_status, v_uid, v_reason,
      jsonb_build_object('receipt_id', r.id, 'receipt_no', r.receipt_no, 'lines', v_summary));
    RETURN jsonb_build_object('ok', true, 'status', 200, 'idempotent_replay', false, 'data', public.ga_po_receipt_data(r.id), 'po', public.ga_po_data(p_po_id));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_po_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_inv_post(p_transaction_type text, p_location_id uuid, p_part_id uuid, p_quantity numeric, p_input_unit_type text, p_reason text, p_notes text, p_idempotency_key text, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_reference_type text DEFAULT NULL::text, p_reference_id uuid DEFAULT NULL::uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_key text := ga_normalize_optional_text(p_idempotency_key);
  v_can_post boolean;
  v_can_part boolean;
  v_prev_at timestamptz;
  v_r record;
  v_last timestamptz;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'code', 'AUTH_REQUIRED', 'error', '請先登入'); END IF;
  v_can_post := has_permission(v_uid, 'general_affairs.inventory_transaction.manage');
  v_can_part := has_permission(v_uid, 'general_affairs.part.view') OR has_permission(v_uid, 'general_affairs.part.manage');
  IF NOT v_can_post OR NOT v_can_part THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', CASE WHEN NOT v_can_post THEN 'PERMISSION_DENIED' ELSE 'PART_VIEW_REQUIRED' END,
      'missing', to_jsonb(array_remove(ARRAY[CASE WHEN NOT v_can_post THEN 'transaction.manage' END, CASE WHEN NOT v_can_part THEN 'part.view' END], NULL)),
      'error', '過帳需要「庫存交易管理」與「料件查看」兩個權限，您缺少：' || concat_ws('、', CASE WHEN NOT v_can_post THEN '庫存交易管理' END, CASE WHEN NOT v_can_part THEN '料件查看' END));
  END IF;
  IF v_key IS NULL OR length(v_key) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'IDEMPOTENCY_KEY_REQUIRED', 'error', '缺少防重複識別碼，請重新整理畫面後再送出');
  END IF;
  IF p_occurred_at IS NOT NULL AND p_occurred_at > now() + interval '1 minute' THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'FUTURE_OCCURRED_AT', 'error', '發生時間不可晚於現在');
  END IF;
  -- 審查補強：參考單據（類型、編號、附加資料）只能由調撥等資料庫內部流程帶入，登入者直接呼叫不能偽造「調撥來源」的流水。
  -- 內部流程在同一個交易內先設定 app.ga_inv_internal_post；這個設定無法由前端 RPC 設定。
  -- 注意：過帳核心 ga_post_inventory_transaction 在舊版就開放給已登入者（舊版畫面直接呼叫），本包裝無法也不改變這一點。
  IF (p_reference_type IS NOT NULL OR p_reference_id IS NOT NULL OR (p_metadata IS NOT NULL AND p_metadata <> '{}'::jsonb))
     AND COALESCE(current_setting('app.ga_inv_internal_post', true), '') <> 'true' THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'REFERENCE_NOT_ALLOWED', 'error', '參考單據只能由調撥等系統流程寫入，不能手動帶入');
  END IF;

  -- 第二批：01、02、06、07 的品號是「每件一張設備卡」，不能手動用數量入庫（採購驗收會直接建卡；期初請用期初建檔）。系統內部流程（驗收、調撥、作廢沖回）不受限。
  IF p_transaction_type = 'RECEIPT' AND COALESCE(current_setting('app.ga_inv_internal_post', true), '') <> 'true' AND EXISTS (
       SELECT 1 FROM public.ga_parts p JOIN public.ga_item_categories c ON c.id = p.item_category_id WHERE p.id = p_part_id AND c.mgmt_code IN ('01', '02', '06', '07')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'CARD_PART_NO_QTY', 'error', '這個品號每件都要建設備卡，不能用數量入庫。請走採購單驗收（入庫即建卡）或期初建檔');
  END IF;

  -- 與核心相同的鎖（交易內可重入）：先鎖住這個位置與料件，才讀得到穩定的「上次異動時間」。
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_inventory_location_part:' || p_location_id::text || ':' || p_part_id::text, 0));
  SELECT last_transaction_at INTO v_prev_at FROM public.ga_inventory_balances WHERE location_id = p_location_id AND part_id = p_part_id;

  BEGIN
    SELECT * INTO v_r FROM public.ga_post_inventory_transaction(
      p_transaction_type, p_location_id, p_part_id, p_quantity, p_input_unit_type, p_reason, p_notes,
      p_reference_type, p_reference_id, v_key, p_occurred_at, COALESCE(p_metadata, '{}'::jsonb));
  EXCEPTION WHEN OTHERS THEN
    -- 子交易已回復核心的任何寫入；只回白話說明。
    RETURN public.ga_inv_map_error(SQLERRM, SQLSTATE);
  END;

  v_last := v_r.occurred_at;
  -- 補登舊日期的交易不可讓「最後異動時間」倒退（核心會把它設成該筆的發生時間）。
  IF NOT v_r.idempotent_replay AND v_prev_at IS NOT NULL AND v_prev_at > v_r.occurred_at THEN
    UPDATE public.ga_inventory_balances SET last_transaction_at = v_prev_at WHERE id = v_r.balance_id;
    v_last := v_prev_at;
  END IF;

  RETURN jsonb_build_object('ok', true, 'status', CASE WHEN v_r.idempotent_replay THEN 200 ELSE 201 END, 'data', jsonb_build_object(
    'transaction_id', v_r.transaction_id, 'transaction_no', v_r.transaction_no, 'transaction_type', v_r.transaction_type,
    'location_id', v_r.location_id, 'part_id', v_r.part_id, 'quantity_input', v_r.quantity_input, 'input_unit_type', v_r.input_unit_type,
    'unit_conversion_rate', v_r.unit_conversion_rate, 'quantity_base', v_r.quantity_base,
    'balance_before', v_r.balance_before, 'balance_after', v_r.balance_after, 'occurred_at', v_r.occurred_at, 'created_at', v_r.created_at,
    'balance_id', v_r.balance_id, 'balance_quantity_base', v_r.balance_quantity_base, 'balance_version', v_r.balance_version,
    'last_transaction_at', v_last, 'idempotent_replay', v_r.idempotent_replay));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_inv_add_location_parts(p_location_id uuid, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_loc public.ga_inventory_locations%ROWTYPE;
  v_item jsonb;
  v_idx integer := 0;
  v_part_name text := '';
  v_out jsonb := '[]'::jsonb;
  v_row jsonb;
  v_part_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.inventory_location.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有庫存位置管理權限');
  END IF;
  IF NOT (has_permission(v_uid, 'general_affairs.part.view') OR has_permission(v_uid, 'general_affairs.part.manage')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '缺少料件查看權限，因此無法新增位置料件設定');
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇要加入的料件');
  END IF;
  IF jsonb_array_length(p_items) > 100 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '一次最多加入 100 個料件'); END IF;
  SELECT * INTO v_loc FROM public.ga_inventory_locations WHERE id = p_location_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到庫存位置'); END IF;
  IF NOT v_loc.is_active THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這個位置已停用，不能新增料件設定'); END IF;

  BEGIN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
      v_idx := v_idx + 1;
      v_part_name := '';
      IF jsonb_typeof(v_item) <> 'object' THEN RAISE EXCEPTION '資料格式錯誤'; END IF;
      v_part_id := NULLIF(v_item->>'part_id', '')::uuid;
      IF v_part_id IS NULL THEN RAISE EXCEPTION '缺少料件'; END IF;
      SELECT name INTO v_part_name FROM public.ga_parts WHERE id = v_part_id;
      IF NOT FOUND THEN RAISE EXCEPTION '料件不存在'; END IF;
      IF EXISTS (SELECT 1 FROM public.ga_parts p JOIN public.ga_item_categories c ON c.id = p.item_category_id WHERE p.id = v_part_id AND c.mgmt_code IN ('01', '02', '06', '07')) THEN
        RAISE EXCEPTION 'CARD_PART_NO_QTY: 這個品號每件都要建設備卡，不能設定成位置的數量庫存料件';
      END IF;
      INSERT INTO public.ga_inventory_location_parts (location_id, part_id, is_active, safety_stock_qty, reorder_point_qty, maximum_stock_qty, preferred_issue_unit_type, notes)
      VALUES (p_location_id, v_part_id, COALESCE((v_item->>'is_active')::boolean, true),
              NULLIF(v_item->>'safety_stock_qty', '')::numeric, NULLIF(v_item->>'reorder_point_qty', '')::numeric, NULLIF(v_item->>'maximum_stock_qty', '')::numeric,
              NULLIF(btrim(COALESCE(v_item->>'preferred_issue_unit_type', '')), ''), v_item->>'notes')
      RETURNING to_jsonb(public.ga_inventory_location_parts.*) INTO v_row;
      v_out := v_out || jsonb_build_array(v_row);
    END LOOP;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'DUPLICATE_PART', 'error', format('第 %s 筆（%s）：這個位置已經設定過這個料件', v_idx, v_part_name));
    WHEN raise_exception THEN
      IF SQLERRM LIKE 'CARD_PART_NO_QTY:%' THEN
        RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'CARD_PART_NO_QTY', 'error', format('第 %s 筆（%s）：這個品號每件都要建設備卡，不能設定成位置的數量庫存料件', v_idx, v_part_name));
      END IF;
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', format('第 %s 筆%s：%s', v_idx, CASE WHEN v_part_name <> '' THEN '（' || v_part_name || '）' ELSE '' END, regexp_replace(SQLERRM, '^[A-Z0-9_]+:\s*', '')));
    WHEN invalid_text_representation OR datatype_mismatch OR invalid_parameter_value OR not_null_violation OR check_violation OR numeric_value_out_of_range THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', format('第 %s 筆%s：資料格式錯誤，請檢查數字與單位', v_idx, CASE WHEN v_part_name <> '' THEN '（' || v_part_name || '）' ELSE '' END));
  END;
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', v_out);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_transfer_confirm_receive(p_transfer_id uuid, p_note text DEFAULT NULL::text, p_photos jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  t ga_asset_transfers%ROWTYPE;
  v_a jsonb;
  v_eq record;
  v_counts jsonb;
  v_event uuid;
  v_moved jsonb := '{}'::jsonb;
  v_event_type text;
  v_changed boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註不可超過 500 字'); END IF;
  SELECT * INTO t FROM ga_asset_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到轉移單'); END IF;
  -- 轉入端是門市：只認該店店長；轉入端是總部或倉庫：由有設備管理權限的總務確認。
  IF t.to_kind = 'STORE' THEN
    IF NOT EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND role_type = 'store_manager' AND store_id = t.to_store_id) THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有轉入門市的店長可以確認收到');
    END IF;
  ELSIF NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '轉入端是總部或倉庫，只有有設備管理權限的總務可以確認收到');
  END IF;
  IF t.status <> 'PENDING_RECEIVE' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張轉移單目前不是「待收到」狀態（轉出端還沒確認交出，或已處理過），請重新載入');
  END IF;
  v_a := ga_ws_lock_asset(t.asset_type, t.asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產已被刪除，請通知總務取消轉移單');
  END IF;
  -- 發起後放置位置不能被改過（門市、使用單位、庫存位置都要跟發起當時一樣）
  IF t.asset_type = 'EQUIPMENT' THEN
    SELECT store_id, use_department_id, inventory_location_id INTO v_eq FROM ga_equipment WHERE id = t.asset_id;
    v_changed := v_eq.store_id IS DISTINCT FROM t.from_store_id
      OR (t.from_kind = 'STORE' AND (v_eq.use_department_id IS NOT NULL OR v_eq.inventory_location_id IS NOT NULL))
      OR (t.from_kind <> 'STORE' AND (v_eq.use_department_id IS DISTINCT FROM t.from_department_id OR v_eq.inventory_location_id IS DISTINCT FROM t.from_location_id));
  ELSE
    v_changed := (v_a->>'store_id')::uuid IS DISTINCT FROM t.from_store_id;
  END IF;
  IF v_changed THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', CASE WHEN t.from_kind = 'STORE' THEN '這項資產的所屬門市已被更正，請通知總務取消並重新發起' ELSE '這項資產的放置位置已被更正，請通知總務取消並重新發起' END);
  END IF;
  IF t.to_kind = 'STORE' AND NOT ga_is_store_active(t.to_store_id) THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '轉入門市已停用'); END IF;
  IF t.to_kind = 'DEPARTMENT' AND NOT EXISTS (SELECT 1 FROM organization_units WHERE id = t.to_department_id AND status = 'active') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '轉入的使用單位已停用，請通知總務取消並重新發起');
  END IF;
  IF t.to_kind = 'DEPARTMENT' AND t.to_custodian_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM store_employees WHERE id = t.to_custodian_id AND is_active) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '指定的保管人已不在職，請通知總務取消並重新發起');
  END IF;
  IF t.to_kind = 'WAREHOUSE' AND NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE id = t.to_location_id AND deleted_at IS NULL AND is_active) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '轉入的庫存位置已停用，請通知總務取消並重新發起');
  END IF;
  IF (v_a->>'qr_revoked_at') IS NOT NULL OR (t.asset_type = 'EQUIPMENT' AND v_a->>'status' = 'SCRAPPED') OR (t.asset_type = 'FACILITY' AND v_a->>'status' = 'RETIRED') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產已報廢／作廢，不能再轉移，請通知總務取消轉移單');
  END IF;
  v_counts := ga_ws_open_order_count(t.asset_type, t.asset_id);
  -- 依 ga_equipment_placement_check 設定欄位：門市＝只有 store_id；總部＝使用單位（＋保管員工）；倉庫＝庫存位置。其餘一律清空。
  IF t.asset_type = 'EQUIPMENT' THEN
    IF t.to_kind = 'STORE' THEN
      UPDATE ga_equipment SET store_id = t.to_store_id, use_department_id = NULL, inventory_location_id = NULL, custodian_employee_id = NULL,
             status = CASE WHEN status = 'IN_STOCK' THEN 'ACTIVE' ELSE status END WHERE id = t.asset_id;
    ELSIF t.to_kind = 'DEPARTMENT' THEN
      UPDATE ga_equipment SET store_id = NULL, use_department_id = t.to_department_id, inventory_location_id = NULL, custodian_employee_id = t.to_custodian_id,
             status = CASE WHEN status = 'IN_STOCK' THEN 'ACTIVE' ELSE status END WHERE id = t.asset_id;
    ELSE
      UPDATE ga_equipment SET store_id = NULL, use_department_id = NULL, inventory_location_id = t.to_location_id, custodian_employee_id = NULL,
             status = CASE WHEN status = 'ACTIVE' THEN 'IN_STOCK' ELSE status END WHERE id = t.asset_id;
    END IF;
  ELSE UPDATE ga_facilities SET store_id = t.to_store_id WHERE id = t.asset_id; END IF;
  UPDATE ga_asset_transfers SET status = 'COMPLETED', received_by = v_uid, received_by_name = ga_ws_actor_name(v_uid),
         received_at = now(), receive_note = v_note, updated_at = now() WHERE id = p_transfer_id;
  PERFORM ga_ws_transfer_add_photos(p_transfer_id, 'RECEIVE', p_photos);
  v_event_type := CASE WHEN t.from_kind = 'STORE' AND t.to_kind = 'STORE' THEN 'STORE_TRANSFER' ELSE 'PLACE_TRANSFER' END;
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, note, open_request_count, actor_id, actor_name, from_place, to_place)
  VALUES (t.asset_type, t.asset_id, t.asset_name, t.asset_code, v_event_type, t.from_store_id, t.to_store_id, t.id, t.reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid), t.from_place, t.to_place)
  RETURNING id INTO v_event;
  -- 第 4 批 G27（D20、D21）：門市對門市時，同一交易內把這項資產「維修類未結案需求單及其工單」一起轉到新門市（其他類型不搬、舊式工單只列清單）。
  -- 總部或倉庫沒有門市可以接手，不搬單。
  IF t.from_kind = 'STORE' AND t.to_kind = 'STORE' THEN
    v_moved := ga_ws_asset_move_open_requests(t.asset_type, t.asset_id, t.from_store_id, t.to_store_id, t.id, v_event, v_uid, 'TRANSFER');
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'COMPLETED', 'to_store_id', t.to_store_id, 'to_kind', t.to_kind, 'to_place', t.to_place,
    'moved_request_count', COALESCE((v_moved->>'moved_request_count')::integer, 0), 'unlinked_work_order_count', COALESCE((v_moved->>'unlinked_work_order_count')::integer, 0)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_transfer_create(p_type text, p_asset_id uuid, p_to_store_id uuid, p_reason text, p_note text DEFAULT NULL::text, p_to_kind text DEFAULT 'STORE'::text, p_to_department_id uuid DEFAULT NULL::uuid, p_to_custodian_id uuid DEFAULT NULL::uuid, p_to_location_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_a jsonb;
  v_eq record;
  v_from_kind text := 'STORE';
  v_from_store uuid;
  v_from_dept uuid;
  v_from_loc uuid;
  v_from_cust uuid;
  v_to_kind text := COALESCE(NULLIF(btrim(COALESCE(p_to_kind, '')), ''), 'STORE');
  v_to_store uuid;
  v_to_dept uuid;
  v_to_loc uuid;
  v_to_cust uuid;
  v_from_place text;
  v_to_place text;
  v_counts jsonb;
  v_id uuid := gen_random_uuid();
  v_no text;
  v_status text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type NOT IN ('EQUIPMENT', 'FACILITY') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', CASE p_type WHEN 'EQUIPMENT' THEN '沒有設備管理權限' ELSE '沒有設施管理權限' END);
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入轉移原因'); END IF;
  IF char_length(v_reason) > 200 OR char_length(COALESCE(v_note, '')) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉移原因不可超過 200 字、備註不可超過 500 字');
  END IF;
  IF v_to_kind NOT IN ('STORE', 'DEPARTMENT', 'WAREHOUSE') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入地點類型錯誤'); END IF;
  IF p_type = 'FACILITY' AND v_to_kind <> 'STORE' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '設施只能轉到門市'); END IF;
  -- 第二批 D10：管理分類 07 的設備卡（設施）也只能轉到門市（入庫建卡掛倉庫、需求單出庫轉門市不受此限）。
  IF p_type = 'EQUIPMENT' AND v_to_kind <> 'STORE' AND public.ga_equipment_is_facility(p_asset_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'FACILITY_STORE_ONLY', 'error', '設施只能轉到門市');
  END IF;
  v_a := ga_ws_lock_asset(p_type, p_asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  v_status := v_a->>'status';
  IF (p_type = 'EQUIPMENT' AND v_status = 'SCRAPPED') OR (p_type = 'FACILITY' AND v_status = 'RETIRED') OR (v_a->>'qr_revoked_at') IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '已報廢或已作廢 QR 的資產不能轉移，請先恢復使用');
  END IF;
  -- 轉出端（目前所在）：門市、總部使用單位，或倉庫（庫存位置）
  v_from_store := (v_a->>'store_id')::uuid;
  IF p_type = 'EQUIPMENT' THEN
    SELECT store_id, use_department_id, inventory_location_id, custodian_employee_id INTO v_eq FROM ga_equipment WHERE id = p_asset_id;
    v_from_store := v_eq.store_id;
    v_from_cust := v_eq.custodian_employee_id;
    IF v_eq.store_id IS NOT NULL THEN v_from_kind := 'STORE';
    ELSIF v_eq.use_department_id IS NOT NULL THEN v_from_kind := 'DEPARTMENT'; v_from_dept := v_eq.use_department_id; v_from_loc := v_eq.inventory_location_id;
    ELSE v_from_kind := 'WAREHOUSE'; v_from_loc := v_eq.inventory_location_id; END IF;
  END IF;
  -- 轉入端
  IF v_to_kind = 'STORE' THEN
    IF p_to_store_id IS NULL OR NOT ga_is_store_active(p_to_store_id) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市'); END IF;
    IF p_to_store_id = v_from_store THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入門市與目前所屬門市相同'); END IF;
    v_to_store := p_to_store_id;
  ELSIF v_to_kind = 'DEPARTMENT' THEN
    IF p_to_department_id IS NULL OR NOT EXISTS (SELECT 1 FROM organization_units WHERE id = p_to_department_id AND status = 'active') THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的使用單位');
    END IF;
    IF p_to_custodian_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM store_employees WHERE id = p_to_custodian_id AND is_active) THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到這位在職的保管人');
    END IF;
    IF v_eq.store_id IS NULL AND v_eq.use_department_id IS NOT DISTINCT FROM p_to_department_id AND v_eq.custodian_employee_id IS NOT DISTINCT FROM p_to_custodian_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入的使用單位與保管人跟目前相同');
    END IF;
    v_to_dept := p_to_department_id;
    v_to_cust := p_to_custodian_id;
  ELSE
    IF p_to_location_id IS NULL OR NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE id = p_to_location_id AND deleted_at IS NULL AND is_active) THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的庫存位置');
    END IF;
    IF v_eq.store_id IS NULL AND v_eq.use_department_id IS NULL AND v_eq.inventory_location_id IS NOT DISTINCT FROM p_to_location_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入的庫存位置跟目前相同');
    END IF;
    v_to_loc := p_to_location_id;
  END IF;
  IF EXISTS (SELECT 1 FROM ga_asset_transfers WHERE asset_type = p_type AND asset_id = p_asset_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_TRANSFER', 'error', '這項資產已有進行中的轉移單');
  END IF;
  IF p_type = 'EQUIPMENT' AND EXISTS (SELECT 1 FROM ga_equipment_scrap_orders WHERE equipment_id = p_asset_id AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_SCRAP', 'error', '這項資產有進行中的報廢單，請先處理');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_asset_id);
  v_from_place := ga_place_label(v_from_kind, v_from_store, v_from_dept, v_from_loc, CASE WHEN v_from_kind = 'DEPARTMENT' THEN v_from_cust END);
  v_to_place := ga_place_label(v_to_kind, v_to_store, v_to_dept, v_to_loc, v_to_cust);
  v_no := 'AT' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('ga_asset_transfer_no_seq')::text, 4, '0');
  INSERT INTO ga_asset_transfers (id, transfer_no, asset_type, asset_id, asset_name, asset_code, from_store_id, to_store_id, reason, note,
                                  open_request_count, requested_by, requested_by_name,
                                  from_kind, from_department_id, from_location_id, from_place, to_kind, to_department_id, to_location_id, to_custodian_id, to_place)
  VALUES (v_id, v_no, p_type, p_asset_id, v_a->>'name', v_a->>'code', v_from_store, v_to_store, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid),
          v_from_kind, v_from_dept, v_from_loc, v_from_place, v_to_kind, v_to_dept, v_to_loc, v_to_cust, v_to_place);
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, note,
                               open_request_count, actor_id, actor_name, from_place, to_place)
  VALUES (p_type, p_asset_id, v_a->>'name', v_a->>'code', 'TRANSFER_REQUESTED', v_from_store, v_to_store, v_id, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid), v_from_place, v_to_place);
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object(
    'id', v_id, 'transfer_no', v_no, 'status', 'PENDING_HANDOVER', 'open_count', (v_counts->>'open_count')::integer, 'from_place', v_from_place, 'to_place', v_to_place));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_scrap_equipment_problem(p_equipment uuid, p_ignore_order uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  e record;
  v_no text;
BEGIN
  SELECT id, status, deleted_at INTO e FROM ga_equipment WHERE id = p_equipment;
  IF NOT FOUND OR e.deleted_at IS NOT NULL THEN RETURN '找不到這台設備'; END IF;
  IF e.status = 'SCRAPPED' THEN RETURN '這台設備已經是報廢狀態'; END IF;
  IF e.status NOT IN ('ACTIVE', 'IN_STOCK') THEN RETURN '只有「使用中」或「庫存中」的設備可以開報廢單'; END IF;
  SELECT transfer_no INTO v_no FROM ga_asset_transfers WHERE asset_type = 'EQUIPMENT' AND asset_id = p_equipment AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') LIMIT 1;
  IF v_no IS NOT NULL THEN RETURN format('這台設備有進行中的轉移單 %s，請先取消轉移單', v_no); END IF;
  SELECT scrap_no INTO v_no FROM ga_equipment_scrap_orders
   WHERE equipment_id = p_equipment AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL') AND id IS DISTINCT FROM p_ignore_order LIMIT 1;
  IF v_no IS NOT NULL THEN RETURN format('這台設備已經有進行中的報廢單 %s', v_no); END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_scrap_candidates(p_q text DEFAULT NULL::text, p_store_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := NULLIF(btrim(COALESCE(p_q, '')), '');
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'store_code', x->>'name'), '[]'::jsonb) INTO v_rows FROM (
    SELECT jsonb_build_object('id', e.id, 'asset_code', e.asset_code, 'name', e.name, 'store_id', e.store_id,
             'store_code', s.store_code, 'store_name', COALESCE(NULLIF(s.short_name, ''), s.store_name), 'place', ga_equipment_place_label(e.id),
             'holder_kind', CASE WHEN e.store_id IS NOT NULL THEN 'STORE' WHEN e.use_department_id IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END,
             'brand', e.brand, 'model', e.model) AS x
      FROM ga_equipment e LEFT JOIN stores s ON s.id = e.store_id
     WHERE e.deleted_at IS NULL AND e.status IN ('ACTIVE', 'IN_STOCK')
       AND (p_store_id IS NULL OR e.store_id = p_store_id)
       AND (v_q IS NULL OR e.name ILIKE '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%' OR e.asset_code ILIKE '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
       AND NOT EXISTS (SELECT 1 FROM ga_equipment_scrap_orders o WHERE o.equipment_id = e.id AND o.status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL'))
       AND NOT EXISTS (SELECT 1 FROM ga_asset_transfers t WHERE t.asset_type = 'EQUIPMENT' AND t.asset_id = e.id AND t.status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE'))
     ORDER BY s.store_code, e.name
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50)
  ) q;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', v_rows);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_make_card(p_part_id uuid, p_store_id uuid, p_location_id uuid, p_serial text, p_receipt_date date, p_unit_price numeric, p_po_id uuid, p_po_item_id uuid, p_receipt_item_id uuid, p_request_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_part public.ga_parts%ROWTYPE;
  v_cat public.ga_item_categories%ROWTYPE;
  v_po public.ga_purchase_orders%ROWTYPE;
  v_item public.ga_purchase_order_items%ROWTYPE;
  v_vname text;
  v_months integer;
  v_id uuid;
  v_serial text := ga_normalize_optional_text(p_serial);
  v_gross numeric;
  v_qty integer;
  v_status text;
  v_code text;
  v_loc_name text;
BEGIN
  -- 只掛一個位置：門市（到貨直送門市，使用中）或倉庫位置（入庫即建卡，庫存中）。
  IF (p_store_id IS NULL) = (p_location_id IS NULL) THEN
    PERFORM public.ga_po_raise(500, 'CARD_PLACE_INVALID', '建設備卡必須指定門市或庫存位置其中一個');
  END IF;
  SELECT * INTO v_part FROM public.ga_parts WHERE id = p_part_id AND deleted_at IS NULL;
  IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'PART_NOT_FOUND', '要建卡的品號不存在或已被刪除'); END IF;
  IF v_part.item_category_id IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_CATEGORY_REQUIRED', '品號「' || v_part.name || '」還沒有指定品類，不能建設備卡（卡號要用品類英文碼）。請先到商品主檔指定品類');
  END IF;
  SELECT * INTO v_cat FROM public.ga_item_categories WHERE id = v_part.item_category_id;
  IF v_cat.requires_brand AND ga_normalize_optional_text(v_part.brand) IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_INCOMPLETE', '品號「' || v_part.name || '」沒有品牌，但品類「' || v_cat.name || '」要求品牌，請先到商品主檔補齊');
  END IF;
  IF v_cat.requires_model AND ga_normalize_optional_text(v_part.model) IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_INCOMPLETE', '品號「' || v_part.name || '」沒有型號，但品類「' || v_cat.name || '」要求型號，請先到商品主檔補齊');
  END IF;
  v_status := CASE WHEN p_store_id IS NULL THEN 'IN_STOCK' ELSE 'ACTIVE' END;
  IF v_cat.requires_serial_number AND v_serial IS NULL AND v_status <> 'IN_STOCK' THEN
    PERFORM public.ga_po_raise(422, 'SERIAL_REQUIRED', '品號「' || v_part.name || '」的品類要求填寫序號，直接送往門市的設備卡建立時必須填序號（請在到貨列填序號）');
  END IF;
  IF v_serial IS NOT NULL AND public.ga_po_serial_conflict(v_part.id, v_serial, NULL) THEN
    PERFORM public.ga_po_raise(409, 'SERIAL_DUPLICATE', '序號「' || v_serial || '」已被同型號的其他設備使用');
  END IF;
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id;
  SELECT COALESCE(v_po.vendor_name_snapshot, (SELECT name FROM public.ga_vendors WHERE id = v_po.vendor_id)) INTO v_vname;
  v_months := CASE WHEN COALESCE(v_part.default_warranty_months, 0) > 0 THEN v_part.default_warranty_months END;
  -- 財產編號判斷用 PO 原品項的含稅單價（每基本單位；不含運費與調整分攤）與「實收品號」的品類。
  SELECT * INTO v_item FROM public.ga_purchase_order_items WHERE id = p_po_item_id;
  v_gross := public.ga_po_item_gross_unit_price_base(p_po_item_id);
  IF v_gross IS NULL THEN v_gross := p_unit_price * (1 + public.ga_wf_num('po_tax_rate', 0.05)); END IF;
  v_gross := round(v_gross, 2);
  INSERT INTO public.ga_equipment (store_id, inventory_location_id, category_id, name, brand, model, serial_number, status, purpose, specs, purchased_at, purchase_amount,
                                   has_warranty, warranty_start_date, warranty_end_date, notes, vendor_id, vendor_name_snapshot,
                                   source_purchase_order_id, source_po_item_id, source_receipt_item_id, source_dispatch_id, source_request_id,
                                   part_id, acquisition_amount_net, acquisition_amount_gross)
  VALUES (p_store_id, p_location_id, NULL, v_part.name, ga_normalize_optional_text(v_part.brand), ga_normalize_optional_text(v_part.model), v_serial, v_status,
          v_part.description, COALESCE(v_part.specs, '{}'::jsonb), p_receipt_date, p_unit_price,
          v_months IS NOT NULL, CASE WHEN v_months IS NOT NULL THEN p_receipt_date END,
          CASE WHEN v_months IS NOT NULL THEN (p_receipt_date + make_interval(months => v_months))::date END,
          '採購單 ' || v_po.po_no || ' 驗入建卡；購價為未稅單價', v_po.vendor_id, v_vname,
          p_po_id, p_po_item_id, p_receipt_item_id, NULL, p_request_id,
          v_part.id, p_unit_price, v_gross)
  RETURNING id, asset_code INTO v_id, v_code;
  -- 財產編號：同一採購品項為同一批（共用流水），批次數量 = 該品項訂購數量換算成基本單位（無條件進位，至少 1）。
  v_qty := GREATEST(1, ceil(COALESCE(v_item.quantity_base, 1))::integer);
  BEGIN
    PERFORM public.ga_assign_equipment_property(v_id, 'PO_ITEM', COALESCE(p_po_item_id, gen_random_uuid()), v_qty, v_gross, NULL, NULL, NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'ASSET_CLASS_REQUIRED%' THEN
      PERFORM public.ga_po_raise(422, 'ASSET_CLASS_REQUIRED', '「' || v_part.name || '」單價達列帳或列管門檻（或屬資訊儲存設備、設施），需要財產編號，但品類「' || v_cat.name || '」還沒有資產分類碼。請先到「商品主檔設定」為這個品類設定預設資產分類碼');
    END IF;
    RAISE;
  END;
  IF p_location_id IS NOT NULL THEN SELECT name INTO v_loc_name FROM public.ga_inventory_locations WHERE id = p_location_id; END IF;
  INSERT INTO public.ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, to_store_id, reason, note, actor_id, actor_name, to_place)
  VALUES ('EQUIPMENT', v_id, v_part.name, v_code, 'CARD_CREATED', p_store_id, '採購驗收建卡', '採購單 ' || v_po.po_no, auth.uid(), ga_ws_actor_name(auth.uid()),
          COALESCE(v_loc_name, (SELECT COALESCE(short_name, store_name) FROM public.stores WHERE id = p_store_id)));
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_equipment_is_facility(p_equipment_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM ga_equipment e JOIN ga_parts p ON p.id = e.part_id JOIN ga_item_categories c ON c.id = p.item_category_id
                  WHERE e.id = p_equipment_id AND c.mgmt_code = '07')
$function$;

CREATE OR REPLACE FUNCTION public.ga_transfer_facility_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- 第二批 D10：設施（管理分類 07 的設備卡）轉移單的轉入地點只能是門市。這是資料庫最後防線；友善訊息由 ga_ws_transfer_create 回傳。
  IF NEW.asset_type = 'EQUIPMENT' AND NEW.to_kind IS DISTINCT FROM 'STORE' AND ga_equipment_is_facility(NEW.asset_id) THEN
    RAISE EXCEPTION 'FACILITY_STORE_ONLY: 設施只能轉到門市';
  END IF;
  RETURN NEW;
END;
$function$;


REVOKE ALL ON FUNCTION public.ga_po_make_card(uuid, uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_po_make_card(uuid, uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ga_po_serial_conflict(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_po_serial_conflict(uuid, text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ga_equipment_is_facility(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_equipment_is_facility(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ga_transfer_facility_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_transfer_facility_guard() TO service_role;
DROP TRIGGER IF EXISTS trg_ga_asset_transfers_facility_card_store_only ON public.ga_asset_transfers;
CREATE TRIGGER trg_ga_asset_transfers_facility_card_store_only BEFORE INSERT ON public.ga_asset_transfers FOR EACH ROW EXECUTE FUNCTION public.ga_transfer_facility_guard();

COMMIT;
