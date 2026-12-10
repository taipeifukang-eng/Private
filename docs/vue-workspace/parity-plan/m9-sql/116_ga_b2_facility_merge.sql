-- 總務整併第二批 M5「設施併入設備卡」（正式區補丁 116，只寫未套用，等使用者同意；對應 DEV 20261207140000_ga_b2_facility_merge.sql；還原檔 116_ga_b2_facility_merge.rollback.sql；驗證檔 116_ga_b2_facility_merge.verify.sql；計畫 ga-consolidation-batch2-plan.md 第 2.2 節 M5；使用者定稿 D3、D9、D10、D11；前置 112、113）。
-- 2026-12-10 正式區套用前發現：正式區的 ga_resource_attachment_can_read／can_manage 只差空白行（部署時空白行被去掉），邏輯與 DEV 原版相同，所以守衛與備份另外接受正式區 md5 cafff944…／9fed2ce6…。
-- 白話：設施併入設備卡（管理分類 07）之後，把「設施」這個獨立資產類型從資料庫收掉。舊設施三張表（ga_facilities、ga_facility_categories、ga_facility_templates）與其中資料保留，只是停止新增（批次 3 才 DROP）。
--   1. 需求單 ga_service_requests：移除 facility_id 欄位（連同外鍵與索引）；resource_type 不再允許 FACILITY；報修標的檢查改成只認設備卡。
--   2. ga_asset_events、ga_asset_transfers、ga_asset_transfer_moved_requests 的 asset_type 只剩 EQUIPMENT；ga_resource_attachments 的 resource_type 拿掉 FACILITY；移除 ga_asset_transfers_facility_store_only 約束（D10：改由 M2 的 trg_ga_asset_transfers_facility_card_store_only 觸發器與 ga_ws_transfer_create 依「卡的品號屬管理分類 07」判斷，設施卡轉移單 to_kind 必須是 STORE，訊息「設施只能轉到門市」；入庫建卡掛倉庫、需求單出庫轉門市不受此限）。
--   3. 移除設施專屬觸發器 trg_ga_resource_attachments_facility_onboarding_sync（函式本身保留，批次 3 一起刪）。
--   4. 舊設施三表停止寫入：移除 ga_facilities_insert、ga_facility_categories_insert、ga_facility_templates_manage 三個政策；ga_validate_facility 直接拒絕新增；ga_category_before_write、ga_category_table_name 不再支援 facility。
--   5. 25 個函式整支替換、去掉 FACILITY 分支（資產類型參數 p_type 傳 FACILITY 一律回 400「資產類型錯誤」；ga_wo_row 的 facility_id／facility_name 仍保留為 null 的鍵、ga_ws_onboarding_progress 的 facility 區塊仍保留為 0，方便前端過渡）：見下方 md5 守衛清單。ga_ws_req_create 傳 resource_type=FACILITY 或 facility_id 回 400 FACILITY_RETIRED。
-- 守衛：資料庫裡不能還有 FACILITY 的需求單、事件、轉移單、搬移紀錄、附件（否則整支中止，不改任何東西）。被替換函式 md5 必須是前一版或本版。先備份在 ga_m7m8_function_backups（鍵 ga_b2m5:<簽章>）。可重複執行。不新增權限碼。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：需要已套用 112、113（卡號函式、設施卡判斷函式、IN_STOCK）。
DO $pre$
BEGIN
  IF to_regprocedure('public.ga_next_card_no(uuid,date)') IS NULL OR to_regprocedure('public.ga_equipment_is_facility(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 112（ga_b2_foundation）與 113（ga_b2_card_from_part）';
  END IF;
  IF to_regclass('public.ga_facilities') IS NULL OR to_regclass('public.ga_facility_categories') IS NULL OR to_regclass('public.ga_facility_templates') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 舊設施三張表不存在';
  END IF;
END $pre$;

-- 資料守衛：這些資料如果還有 FACILITY，收緊約束或移除欄位會失敗或遺失資料，先中止（請先處理資料）。
DO $data$
DECLARE v_n integer;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_service_requests' AND column_name = 'facility_id') THEN
    EXECUTE 'SELECT count(*) FROM public.ga_service_requests WHERE facility_id IS NOT NULL OR resource_type = ''FACILITY''' INTO v_n;
    IF v_n > 0 THEN RAISE EXCEPTION '還有 % 張需求單指向設施（facility_id 或 resource_type = FACILITY），已中止、未做任何修改', v_n; END IF;
  END IF;
  SELECT count(*) INTO v_n FROM public.ga_asset_events WHERE asset_type = 'FACILITY';
  IF v_n > 0 THEN RAISE EXCEPTION '還有 % 筆設施異動事件，已中止、未做任何修改', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.ga_asset_transfers WHERE asset_type = 'FACILITY';
  IF v_n > 0 THEN RAISE EXCEPTION '還有 % 張設施轉移單，已中止、未做任何修改', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.ga_asset_transfer_moved_requests WHERE asset_type = 'FACILITY';
  IF v_n > 0 THEN RAISE EXCEPTION '還有 % 筆設施搬移紀錄，已中止、未做任何修改', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.ga_resource_attachments WHERE resource_type = 'FACILITY';
  IF v_n > 0 THEN RAISE EXCEPTION '還有 % 筆設施附件，已中止、未做任何修改', v_n; END IF;
END $data$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」或「本版」，否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE v text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_before_write()');
  IF v IS NULL OR v NOT IN ('58da2de91f28897bb1674c3ecb832f7c', '51047018a50f03e33bb27c3822c9705f') THEN RAISE EXCEPTION 'ga_category_before_write 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_table_name(ga_category_kind)');
  IF v IS NULL OR v NOT IN ('849d9bfac718b5973002c610aa07ace4', '350cec3580f168ff8e2e2b35e9e6042a') THEN RAISE EXCEPTION 'ga_category_table_name 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_resource_attachment_can_read(text,uuid)');
  IF v IS NULL OR v NOT IN ('5983577266c262d0234609e224d3b468', 'cafff9444cc039fcc73a8486ad9d26a9', '05a6288c320aef2aa1111f7478690edc') THEN RAISE EXCEPTION 'ga_resource_attachment_can_read 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_resource_attachment_can_manage(text,uuid)');
  IF v IS NULL OR v NOT IN ('0720165ac9513c31c0b1a607c227d951', '9fed2ce6962082dbd994d34eacb0ce70', 'f5857edbcd1692fa7fb61fe00c088696') THEN RAISE EXCEPTION 'ga_resource_attachment_can_manage 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_revoke_asset_qr_on_terminal_status()');
  IF v IS NULL OR v NOT IN ('990a9925dc6d6592fc03f1cc60e1d048', '18961074e0ae2e7dae163dfcd4f0a03b') THEN RAISE EXCEPTION 'ga_revoke_asset_qr_on_terminal_status 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_wo_row(uuid,boolean)');
  IF v IS NULL OR v NOT IN ('4bbc7ebb2fdf5b66e21bcfdd1ae12c5c', '6c7167ee1e3ded197f654dcdb8f3c501') THEN RAISE EXCEPTION 'ga_wo_row 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)');
  IF v IS NULL OR v NOT IN ('1bb573384f78f6a4a5c7acb728864ebf', '3dbe44de2b40379f9a3b545c311d59c3') THEN RAISE EXCEPTION 'ga_ws_asset_maintenance_history 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_repair_summary(text,uuid,text,integer,integer)');
  IF v IS NULL OR v NOT IN ('679aeaca607b511ee9e824b84669a82e', '404b606abd9d2fa8c380cbf76cc44845') THEN RAISE EXCEPTION 'ga_ws_asset_repair_summary 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)');
  IF v IS NULL OR v NOT IN ('c4bfe51d6b7a7f74009a44a8b39a8e0a', 'de1fc0489d93cdc4fbc7bf589e6f9745') THEN RAISE EXCEPTION 'ga_ws_asset_move_open_requests 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_move_preview(text,uuid)');
  IF v IS NULL OR v NOT IN ('19d65ef390bf47df91d9bed734ab5b35', '91f2a6a876d151a1dec99e90bf8337d0') THEN RAISE EXCEPTION 'ga_ws_asset_move_preview 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_unlinked_work_orders(text,uuid,uuid)');
  IF v IS NULL OR v NOT IN ('c6c588a8df07e70debe02014e13705af', 'a31f9f08018124a654b5f7baa30ab4be') THEN RAISE EXCEPTION 'ga_ws_asset_unlinked_work_orders 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_open_order_count(text,uuid)');
  IF v IS NULL OR v NOT IN ('1f13f8b84d5cf98171ec5b84d1dd1609', '5e2b4c85cc5cce2f6192e76910e78ecd') THEN RAISE EXCEPTION 'ga_ws_open_order_count 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_lock_asset(text,uuid)');
  IF v IS NULL OR v NOT IN ('d54b57b7652a9ec96e7b332972125ae3', 'b1bd1be9f8503a92ebf8e87ed6aa7b60') THEN RAISE EXCEPTION 'ga_ws_lock_asset 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_category_usage(ga_category_kind,uuid)');
  IF v IS NULL OR v NOT IN ('ab9d7870510d99cbba64bf242c155f85', '0faf0b1db026fd6251333bc5170539d2') THEN RAISE EXCEPTION 'ga_ws_category_usage 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('18736348049a1875e78dd5fab5a901bf', '3d97f6d3504a8e44e9f9f316a82cde35') THEN RAISE EXCEPTION 'ga_ws_correct_asset_store 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_restore_asset(text,uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('ee1441249daf6d118feb816f0d635358', '8943b2b7f0691685935cd9b52e1bac7f') THEN RAISE EXCEPTION 'ga_ws_restore_asset 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_onboarding_list(text[],text,uuid,text,integer,integer)');
  IF v IS NULL OR v NOT IN ('1e18f56fb447aacde3909069397f61b5', 'ff05e1b09eac7594968a55f2b6e086bf') THEN RAISE EXCEPTION 'ga_ws_onboarding_list 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_onboarding_progress(uuid,boolean)');
  IF v IS NULL OR v NOT IN ('89ca6500324a67182fd3ea6bd88d830a', '82a30de5e66a97064ccb0dce97447d6a') THEN RAISE EXCEPTION 'ga_ws_onboarding_progress 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_review_onboarding(text,uuid,text,text)');
  IF v IS NULL OR v NOT IN ('3242536c1c850cec1995f9cf100853ce', 'bd5b47cb47d902b939c856068ceeb4a3') THEN RAISE EXCEPTION 'ga_ws_review_onboarding 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_submit_onboarding_photo(text,uuid,text,text,text,text,bigint)');
  IF v IS NULL OR v NOT IN ('aa30e432c18b361d6947eba7cad91bc0', '7a7bb9f61b416c678eff325d715c4a5e') THEN RAISE EXCEPTION 'ga_ws_submit_onboarding_photo 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_req_create(jsonb,text)');
  IF v IS NULL OR v NOT IN ('3b669ebc032d03f22987556d85896b35', 'bdce86f162111ed203e197f2452f824f') THEN RAISE EXCEPTION 'ga_ws_req_create 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)');
  IF v IS NULL OR v NOT IN ('aec5baa93adf4f1b5cb979cc2a687f7b', '20bf3b680c02fca247a22b21f753a6b5') THEN RAISE EXCEPTION 'ga_ws_transfer_create 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('777201d8f4cbe35f41bf8ffc63bbc388', 'cc8da47921c79de64b9d5af87ef9849e') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_receive 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_facility()');
  IF v IS NULL OR v NOT IN ('c5f1ae30953a98433ed5c20976ed3690', 'b3663e40a75236297b6f6f8db744e2f3') THEN RAISE EXCEPTION 'ga_validate_facility 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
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
SELECT 'ga_b2m5:ga_category_before_write()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_category_before_write()') AND md5(replace(p.prosrc, E'\r', '')) IN ('58da2de91f28897bb1674c3ecb832f7c')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_category_table_name(ga_category_kind)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_category_table_name(ga_category_kind)') AND md5(replace(p.prosrc, E'\r', '')) IN ('849d9bfac718b5973002c610aa07ace4')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_resource_attachment_can_read(text,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_resource_attachment_can_read(text,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('5983577266c262d0234609e224d3b468', 'cafff9444cc039fcc73a8486ad9d26a9')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_resource_attachment_can_manage(text,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_resource_attachment_can_manage(text,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('0720165ac9513c31c0b1a607c227d951', '9fed2ce6962082dbd994d34eacb0ce70')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_revoke_asset_qr_on_terminal_status()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_revoke_asset_qr_on_terminal_status()') AND md5(replace(p.prosrc, E'\r', '')) IN ('990a9925dc6d6592fc03f1cc60e1d048')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_wo_row(uuid,boolean)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_wo_row(uuid,boolean)') AND md5(replace(p.prosrc, E'\r', '')) IN ('4bbc7ebb2fdf5b66e21bcfdd1ae12c5c')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)') AND md5(replace(p.prosrc, E'\r', '')) IN ('1bb573384f78f6a4a5c7acb728864ebf')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_asset_repair_summary(text,uuid,text,integer,integer)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_asset_repair_summary(text,uuid,text,integer,integer)') AND md5(replace(p.prosrc, E'\r', '')) IN ('679aeaca607b511ee9e824b84669a82e')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('c4bfe51d6b7a7f74009a44a8b39a8e0a')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_asset_move_preview(text,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_asset_move_preview(text,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('19d65ef390bf47df91d9bed734ab5b35')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_asset_unlinked_work_orders(text,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_asset_unlinked_work_orders(text,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('c6c588a8df07e70debe02014e13705af')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_open_order_count(text,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_open_order_count(text,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('1f13f8b84d5cf98171ec5b84d1dd1609')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_lock_asset(text,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_lock_asset(text,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('d54b57b7652a9ec96e7b332972125ae3')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_category_usage(ga_category_kind,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_category_usage(ga_category_kind,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('ab9d7870510d99cbba64bf242c155f85')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('18736348049a1875e78dd5fab5a901bf')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_restore_asset(text,uuid,text,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_restore_asset(text,uuid,text,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('ee1441249daf6d118feb816f0d635358')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_onboarding_list(text[],text,uuid,text,integer,integer)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_onboarding_list(text[],text,uuid,text,integer,integer)') AND md5(replace(p.prosrc, E'\r', '')) IN ('1e18f56fb447aacde3909069397f61b5')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_onboarding_progress(uuid,boolean)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_onboarding_progress(uuid,boolean)') AND md5(replace(p.prosrc, E'\r', '')) IN ('89ca6500324a67182fd3ea6bd88d830a')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_review_onboarding(text,uuid,text,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_review_onboarding(text,uuid,text,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('3242536c1c850cec1995f9cf100853ce')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_submit_onboarding_photo(text,uuid,text,text,text,text,bigint)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_submit_onboarding_photo(text,uuid,text,text,text,text,bigint)') AND md5(replace(p.prosrc, E'\r', '')) IN ('aa30e432c18b361d6947eba7cad91bc0')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_req_create(jsonb,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_req_create(jsonb,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('3b669ebc032d03f22987556d85896b35')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('aec5baa93adf4f1b5cb979cc2a687f7b')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_ws_transfer_confirm_receive(uuid,text,jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)') AND md5(replace(p.prosrc, E'\r', '')) IN ('777201d8f4cbe35f41bf8ffc63bbc388')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m5:ga_validate_facility()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_validate_facility()') AND md5(replace(p.prosrc, E'\r', '')) IN ('c5f1ae30953a98433ed5c20976ed3690')
ON CONFLICT (name) DO NOTHING;

-- 1. 設施專屬附件觸發器
DROP TRIGGER IF EXISTS trg_ga_resource_attachments_facility_onboarding_sync ON public.ga_resource_attachments;

-- 2. 需求單：拿掉 facility_id
ALTER TABLE public.ga_service_requests DROP CONSTRAINT IF EXISTS ga_service_requests_repair_optional_resource_check;
ALTER TABLE public.ga_service_requests DROP CONSTRAINT IF EXISTS ga_service_requests_resource_type_check;
DROP INDEX IF EXISTS public.idx_ga_service_requests_facility;
ALTER TABLE public.ga_service_requests DROP COLUMN IF EXISTS facility_id;
ALTER TABLE public.ga_service_requests ADD CONSTRAINT ga_service_requests_resource_type_check
  CHECK (resource_type IS NULL OR resource_type = ANY (ARRAY['EQUIPMENT'::text, 'PART'::text, 'GENERAL_SUPPLY'::text, 'OTHER_PURCHASE'::text]));
ALTER TABLE public.ga_service_requests ADD CONSTRAINT ga_service_requests_repair_optional_resource_check
  CHECK (request_type <> 'REPAIR' OR (resource_type IS NULL AND equipment_id IS NULL) OR resource_type = 'EQUIPMENT');

-- 3. 資產類型只剩 EQUIPMENT
ALTER TABLE public.ga_asset_events DROP CONSTRAINT IF EXISTS ga_asset_events_asset_type_check;
ALTER TABLE public.ga_asset_events ADD CONSTRAINT ga_asset_events_asset_type_check CHECK (asset_type = 'EQUIPMENT'::text);
ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_asset_type_check;
ALTER TABLE public.ga_asset_transfers ADD CONSTRAINT ga_asset_transfers_asset_type_check CHECK (asset_type = 'EQUIPMENT'::text);
ALTER TABLE public.ga_asset_transfer_moved_requests DROP CONSTRAINT IF EXISTS ga_asset_transfer_moved_requests_asset_type_check;
ALTER TABLE public.ga_asset_transfer_moved_requests ADD CONSTRAINT ga_asset_transfer_moved_requests_asset_type_check CHECK (asset_type = 'EQUIPMENT'::text);
ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_facility_store_only;
ALTER TABLE public.ga_resource_attachments DROP CONSTRAINT IF EXISTS ga_resource_attachments_resource_type_check;
ALTER TABLE public.ga_resource_attachments ADD CONSTRAINT ga_resource_attachments_resource_type_check
  CHECK (resource_type = ANY (ARRAY['EQUIPMENT'::text, 'PART'::text, 'MAINTENANCE_REQUEST'::text, 'MAINTENANCE_UPDATE'::text, 'SERVICE_REQUEST'::text, 'SERVICE_REQUEST_COMMENT'::text, 'UTILITY_BILL'::text, 'PURCHASE_INVOICE'::text, 'PURCHASE_RECEIPT'::text]));

-- 4. 舊設施三表停止新增（讀取政策與既有資料不動）
DROP POLICY IF EXISTS ga_facilities_insert ON public.ga_facilities;
DROP POLICY IF EXISTS ga_facility_categories_insert ON public.ga_facility_categories;
DROP POLICY IF EXISTS ga_facility_templates_manage ON public.ga_facility_templates;

CREATE OR REPLACE FUNCTION public.ga_category_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kind ga_category_kind;
BEGIN
  IF TG_TABLE_NAME = 'ga_equipment_categories' THEN
    v_kind := 'equipment';
  ELSIF TG_TABLE_NAME = 'ga_part_categories' THEN
    v_kind := 'part';
  ELSE
    RAISE EXCEPTION 'Unsupported category trigger table: %', TG_TABLE_NAME;
  END IF;

  NEW.name := btrim(NEW.name);
  NEW.code := upper(btrim(NEW.code));

  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := NOW();
  END IF;

  IF TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
    PERFORM ga_validate_category_tree(v_kind, NEW.id, NEW.parent_id);
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_category_table_name(p_kind ga_category_kind)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
BEGIN
  CASE p_kind
    WHEN 'equipment' THEN RETURN 'ga_equipment_categories';
    WHEN 'part' THEN RETURN 'ga_part_categories';
    ELSE RAISE EXCEPTION 'Unsupported general affairs category kind: %', p_kind;
  END CASE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_resource_attachment_can_read(p_resource_type text, p_resource_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_resource_type = 'SERVICE_REQUEST_COMMENT' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.ga_service_request_comments comment
      JOIN public.ga_service_requests request ON request.id = comment.request_id
      WHERE comment.id = p_resource_id
        AND comment.deleted_at IS NULL
        AND request.deleted_at IS NULL
        AND (
          public.current_user_has_permission('general_affairs.request.view_all')
          OR public.current_user_has_permission('general_affairs.request.manage')
          OR (
            comment.visibility = 'PUBLIC'
            AND public.current_user_has_permission('general_affairs.request.view_own_store')
            AND EXISTS (
              SELECT 1
              FROM public.store_managers sm
              WHERE sm.store_id = request.store_id
                AND sm.user_id = auth.uid()
            )
          )
        )
    );
  END IF;

  IF p_resource_type = 'SERVICE_REQUEST' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.ga_service_requests request
      WHERE request.id = p_resource_id
        AND request.deleted_at IS NULL
        AND (
          public.current_user_has_permission('general_affairs.request.view_all')
          OR public.current_user_has_permission('general_affairs.request.manage')
          OR (
            public.current_user_has_permission('general_affairs.request.view_own_store')
            AND EXISTS (
              SELECT 1
              FROM public.store_managers sm
              WHERE sm.store_id = request.store_id
                AND sm.user_id = auth.uid()
            )
          )
        )
    );
  END IF;

  IF p_resource_type = 'EQUIPMENT' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.ga_equipment e
      WHERE e.id = p_resource_id
        AND e.deleted_at IS NULL
        AND (
          public.current_user_has_permission('general_affairs.equipment.view')
          OR public.current_user_has_permission('general_affairs.equipment.manage')
          OR EXISTS (
            SELECT 1 FROM public.store_managers sm
            WHERE sm.store_id = e.store_id
              AND sm.user_id = auth.uid()
          )
        )
    );
  END IF;

  IF p_resource_type = 'PART' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.ga_parts p
      WHERE p.id = p_resource_id
        AND p.deleted_at IS NULL
        AND (
          public.current_user_has_permission('general_affairs.part.view')
          OR public.current_user_has_permission('general_affairs.part.manage')
          OR (
            p.is_active = true
            AND EXISTS (
              SELECT 1
              FROM public.store_managers sm
              WHERE sm.user_id = auth.uid()
            )
          )
        )
    );
  END IF;

  IF p_resource_type = 'MAINTENANCE_REQUEST' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.maintenance_requests mr
      WHERE mr.id = p_resource_id
        AND (
          public.current_user_has_permission('general_affairs.maintenance_request.view_all')
          OR public.current_user_has_permission('general_affairs.maintenance_request.update')
          OR public.current_user_has_permission('general_affairs.work_order.view_all')
          OR public.current_user_has_permission('general_affairs.work_order.update')
          OR public.current_user_has_permission('general_affairs.work_order.manage')
          OR public.current_user_has_permission('cross_dept.maintenance.view_all')
          OR public.current_user_has_permission('cross_dept.maintenance.update')
          OR mr.reported_by = auth.uid()
          OR EXISTS (
            SELECT 1
            FROM public.store_managers sm
            WHERE sm.store_id = mr.store_id
              AND sm.user_id = auth.uid()
              AND (
                public.current_user_has_permission('general_affairs.maintenance_request.create')
                OR public.current_user_has_permission('general_affairs.maintenance_request.view_own_store')
                OR public.current_user_has_permission('general_affairs.work_order.view_own_store')
                OR public.current_user_has_permission('cross_dept.maintenance.submit')
              )
          )
        )
    );
  END IF;

  IF p_resource_type = 'MAINTENANCE_UPDATE' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.maintenance_updates mu
      WHERE mu.id = p_resource_id
        AND (
          COALESCE(mu.visibility, 'PUBLIC') = 'PUBLIC'
          OR public.current_user_has_permission('general_affairs.maintenance_request.view_all')
          OR public.current_user_has_permission('general_affairs.maintenance_request.update')
          OR public.current_user_has_permission('general_affairs.work_order.view_all')
          OR public.current_user_has_permission('general_affairs.work_order.update')
          OR public.current_user_has_permission('general_affairs.work_order.manage')
          OR public.current_user_has_permission('cross_dept.maintenance.view_all')
          OR public.current_user_has_permission('cross_dept.maintenance.update')
        )
    );
  END IF;

  

  

  

  IF p_resource_type = 'PURCHASE_INVOICE' THEN
    RETURN (public.current_user_has_permission('general_affairs.purchase_payment.view') OR public.current_user_has_permission('general_affairs.purchase_payment.manage'))
      AND EXISTS (SELECT 1 FROM public.ga_purchase_invoices pi WHERE pi.id = p_resource_id);
  END IF;

  IF p_resource_type = 'PURCHASE_RECEIPT' THEN
    RETURN (public.current_user_has_permission('general_affairs.purchase_payment.view') OR public.current_user_has_permission('general_affairs.purchase_payment.manage'))
      AND EXISTS (SELECT 1 FROM public.ga_purchase_receipts pr WHERE pr.id = p_resource_id);
  END IF;

  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_resource_attachment_can_manage(p_resource_type text, p_resource_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_resource_type = 'EQUIPMENT' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.ga_equipment e
      WHERE e.id = p_resource_id
        AND e.deleted_at IS NULL
        AND (
          public.current_user_has_permission('general_affairs.equipment.manage')
          OR (
            e.onboarding_status IN ('NEEDS_EQUIPMENT_PHOTO', 'NEEDS_LABEL_PHOTO')
            AND EXISTS (
              SELECT 1
              FROM public.store_managers sm
              WHERE sm.store_id = e.store_id
                AND sm.user_id = auth.uid()
            )
          )
        )
    );
  END IF;

  IF p_resource_type = 'PART' THEN
    RETURN public.current_user_has_permission('general_affairs.part.manage')
      AND EXISTS (
        SELECT 1 FROM public.ga_parts p
        WHERE p.id = p_resource_id
          AND p.deleted_at IS NULL
      );
  END IF;

  IF p_resource_type = 'MAINTENANCE_REQUEST' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.maintenance_requests mr
      WHERE mr.id = p_resource_id
        AND (
          public.current_user_has_permission('general_affairs.maintenance_request.update')
          OR public.current_user_has_permission('general_affairs.work_order.update')
          OR public.current_user_has_permission('general_affairs.work_order.manage')
          OR public.current_user_has_permission('cross_dept.maintenance.update')
          OR mr.reported_by = auth.uid()
          OR (
            (
              public.current_user_has_permission('general_affairs.maintenance_request.create')
              OR public.current_user_has_permission('cross_dept.maintenance.submit')
            )
            AND EXISTS (
              SELECT 1
              FROM public.store_managers sm
              WHERE sm.store_id = mr.store_id
                AND sm.user_id = auth.uid()
            )
          )
        )
    );
  END IF;

  IF p_resource_type = 'MAINTENANCE_UPDATE' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.maintenance_updates mu
      WHERE mu.id = p_resource_id
        AND (
          public.current_user_has_permission('general_affairs.maintenance_request.update')
          OR public.current_user_has_permission('general_affairs.work_order.update')
          OR public.current_user_has_permission('general_affairs.work_order.manage')
          OR public.current_user_has_permission('cross_dept.maintenance.update')
          OR mu.updated_by = auth.uid()
        )
    );
  END IF;

  IF p_resource_type = 'SERVICE_REQUEST' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.ga_service_requests sr
      WHERE sr.id = p_resource_id
        AND sr.deleted_at IS NULL
        AND (
          public.current_user_has_permission('general_affairs.request.manage')
          OR sr.created_by = auth.uid()
          OR EXISTS (
            SELECT 1
            FROM public.store_managers sm
            WHERE sm.store_id = sr.store_id
              AND sm.user_id = auth.uid()
          )
        )
    );
  END IF;

  IF p_resource_type = 'SERVICE_REQUEST_COMMENT' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.ga_service_request_comments comment
      JOIN public.ga_service_requests request ON request.id = comment.request_id
      WHERE comment.id = p_resource_id
        AND comment.deleted_at IS NULL
        AND request.deleted_at IS NULL
        AND (
          public.current_user_has_permission('general_affairs.request.comment_all')
          OR public.current_user_has_permission('general_affairs.request.manage')
          OR (
            comment.visibility = 'PUBLIC'
            AND comment.created_by = auth.uid()
          )
        )
    );
  END IF;

  

  

  

  

  

  IF p_resource_type = 'UTILITY_BILL' THEN
    RETURN public.current_user_has_permission('general_affairs.utility_bill.manage')
      AND EXISTS (SELECT 1 FROM public.ga_utility_bills b WHERE b.id = p_resource_id AND b.deleted_at IS NULL);
  END IF;

  

  

  

  IF p_resource_type = 'PURCHASE_INVOICE' THEN
    RETURN public.current_user_has_permission('general_affairs.purchase_payment.manage')
      AND EXISTS (SELECT 1 FROM public.ga_purchase_invoices pi WHERE pi.id = p_resource_id AND pi.status = 'ACTIVE');
  END IF;

  IF p_resource_type = 'PURCHASE_RECEIPT' THEN
    RETURN public.current_user_has_permission('general_affairs.purchase_payment.manage')
      AND EXISTS (SELECT 1 FROM public.ga_purchase_receipts pr WHERE pr.id = p_resource_id AND pr.voided_at IS NULL);
  END IF;

  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_revoke_asset_qr_on_terminal_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.qr_token_revoked_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'ga_equipment' AND NEW.status::text = 'SCRAPPED' THEN
    NEW.qr_token_revoked_at := NOW();
  ELSIF NEW.deleted_at IS NOT NULL THEN
    NEW.qr_token_revoked_at := NOW();
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_wo_row(p_id uuid, p_ga boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id', m.id, 'wo_no', public.ga_wo_no(m.id), 'store_id', m.store_id, 'store_code', s.store_code, 'store_name', s.store_name,
    'title', m.title, 'description', m.description, 'status', m.status, 'status_label', public.ga_wo_status_label(m.status),
    'progress_stage', m.progress_stage, 'stage_label', public.ga_wo_stage_label(m.progress_stage), 'priority', m.priority,
    'reported_by', m.reported_by, 'reporter_name', m.reporter_name, 'reported_at', m.reported_at, 'contact_name', m.contact_name, 'contact_phone', m.contact_phone,
    'issue_type', m.issue_type, 'resource_type', m.resource_type, 'category_id', m.category_id, 'category_name', c.name,
    'source', CASE WHEN m.ga_service_request_id IS NULL THEN 'LEGACY' ELSE 'REQUEST' END,
    'ga_service_request_id', m.ga_service_request_id, 'request_no', r.request_no, 'request_status', r.main_status, 'request_public_progress', r.public_progress,
    'request_resource_type', r.resource_type, 'equipment_id', r.equipment_id, 'facility_id', NULL::uuid,
    'equipment_name', (SELECT e.name FROM public.ga_equipment e WHERE e.id = r.equipment_id), 'facility_name', NULL::text,
    'focus', public.ga_wo_focus(m.status, m.progress_stage),
    'accepted_at', m.accepted_at, 'completed_at', m.completed_at, 'completion_requested_at', m.completion_requested_at, 'unresolved_reason', m.unresolved_reason,
    'completion_method', m.completion_method,
    'completion_method_label', CASE m.completion_method WHEN 'STORE_CONFIRMED' THEN '門市確認完成' WHEN 'ADMIN_FORCE_CLOSED' THEN '強制結案' ELSE NULL END,
    'created_at', m.created_at, 'updated_at', m.updated_at
  ) || CASE WHEN p_ga THEN jsonb_build_object('assignee_id', m.assignee_id, 'assignee_name', m.assignee_name, 'handling_method', m.handling_method, 'vendor_id', m.vendor_id,
    'accepted_by', m.accepted_by, 'completed_by', m.completed_by) ELSE '{}'::jsonb END
  FROM public.maintenance_requests m
  JOIN public.stores s ON s.id = m.store_id
  LEFT JOIN public.maintenance_categories c ON c.id = m.category_id
  LEFT JOIN public.ga_service_requests r ON r.id = m.ga_service_request_id AND r.deleted_at IS NULL
  WHERE m.id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_asset_maintenance_history(p_type text DEFAULT NULL::text, p_asset_id uuid DEFAULT NULL::uuid, p_store_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_search text DEFAULT NULL::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_full boolean;
  v_mine uuid[];
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_q text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_total integer;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type IS NOT NULL AND p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  v_full := ga_ws_history_scope(v_uid, p_type);
  SELECT COALESCE(array_agg(DISTINCT store_id), ARRAY[]::uuid[]) INTO v_mine FROM store_managers WHERE user_id = v_uid;
  IF NOT v_full AND array_length(v_mine, 1) IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有查看維修紀錄的權限'); END IF;

  WITH base AS (
    SELECT sr.id, sr.request_no, sr.title, sr.main_status, sr.public_progress, sr.created_at, sr.completed_at, sr.store_id,
           'EQUIPMENT'::text AS asset_type,
           sr.equipment_id AS asset_id,
           e.name AS asset_name, e.asset_code AS asset_code,
           mr.id AS wo_id, mr.status AS wo_status, mr.progress_stage AS wo_stage, mr.assignee_name AS wo_assignee
      FROM ga_service_requests sr
      LEFT JOIN ga_equipment e ON e.id = sr.equipment_id
      LEFT JOIN maintenance_requests mr ON mr.id = sr.maintenance_request_id
     WHERE sr.deleted_at IS NULL AND sr.request_type = 'REPAIR' AND sr.equipment_id IS NOT NULL
       AND (p_asset_id IS NULL OR sr.equipment_id = p_asset_id)
       AND (p_store_id IS NULL OR sr.store_id = p_store_id OR e.store_id = p_store_id)
       AND (v_full OR sr.store_id = ANY(v_mine) OR e.store_id = ANY(v_mine))
       AND (p_status IS NULL OR p_status = ''
            OR (p_status = 'OPEN' AND sr.main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED'))
            OR (p_status = 'CLOSED' AND sr.main_status IN ('COMPLETED', 'REJECTED', 'CANCELED'))
            OR sr.main_status = p_status)
       AND (p_from IS NULL OR (sr.created_at AT TIME ZONE 'Asia/Taipei')::date >= p_from)
       AND (p_to IS NULL OR (sr.created_at AT TIME ZONE 'Asia/Taipei')::date <= p_to)
       AND (v_q IS NULL OR position(v_q IN lower(sr.request_no || ' ' || sr.title || ' ' || COALESCE(e.name, '') || ' ' || COALESCE(e.asset_code, ''))) > 0)
  ), counted AS (SELECT count(*)::integer AS n FROM base),
  paged AS (SELECT * FROM base ORDER BY created_at DESC, id LIMIT v_limit OFFSET v_offset)
  SELECT (SELECT n FROM counted),
         COALESCE(jsonb_agg(jsonb_build_object(
           'id', p.id, 'request_no', p.request_no, 'title', p.title, 'main_status', p.main_status, 'public_progress', p.public_progress,
           'created_at', p.created_at, 'completed_at', p.completed_at, 'asset_type', p.asset_type, 'asset_id', p.asset_id,
           'asset_name', p.asset_name, 'asset_code', p.asset_code, 'store_id', p.store_id, 'store_code', s.store_code, 'store_name', COALESCE(s.short_name, s.store_name),
           'work_order', CASE WHEN p.wo_id IS NULL THEN NULL ELSE jsonb_build_object('id', p.wo_id, 'status', p.wo_status, 'progress_stage', p.wo_stage,
                                                                                     'assignee_name', CASE WHEN v_full THEN p.wo_assignee END) END)
           ORDER BY p.created_at DESC, p.id), '[]'::jsonb)
    INTO v_total, v_rows
    FROM paged p LEFT JOIN stores s ON s.id = p.store_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_asset_repair_summary(p_type text, p_store_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_full boolean;
  v_mine uuid[];
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_q text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_total integer;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  v_full := ga_ws_history_scope(v_uid, p_type);
  SELECT COALESCE(array_agg(DISTINCT store_id), ARRAY[]::uuid[]) INTO v_mine FROM store_managers WHERE user_id = v_uid;
  IF NOT v_full AND array_length(v_mine, 1) IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有查看維修紀錄的權限'); END IF;

  WITH agg AS (
    SELECT sr.equipment_id AS asset_id,
           count(*)::integer AS repair_count,
           count(*) FILTER (WHERE sr.main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED'))::integer AS open_count,
           max(sr.created_at) AS last_reported_at
      FROM ga_service_requests sr
      LEFT JOIN ga_equipment ce ON ce.id = sr.equipment_id AND p_type = 'EQUIPMENT'
     WHERE sr.deleted_at IS NULL AND sr.request_type = 'REPAIR'
       AND sr.equipment_id IS NOT NULL
       AND (p_store_id IS NULL OR sr.store_id = p_store_id OR ce.store_id = p_store_id)
       AND (v_full OR sr.store_id = ANY(v_mine) OR ce.store_id = ANY(v_mine))
     GROUP BY sr.equipment_id
  ), base AS (
    SELECT g.asset_id, g.repair_count, g.open_count, g.last_reported_at,
           e.name AS asset_name, e.asset_code AS asset_code, e.store_id AS store_id
      FROM agg g LEFT JOIN ga_equipment e ON e.id = g.asset_id AND p_type = 'EQUIPMENT'
     WHERE (v_q IS NULL OR position(v_q IN lower(COALESCE(e.name, '') || ' ' || COALESCE(e.asset_code, ''))) > 0)
  ), counted AS (SELECT count(*)::integer AS n FROM base),
  paged AS (SELECT * FROM base ORDER BY repair_count DESC, last_reported_at DESC, asset_id LIMIT v_limit OFFSET v_offset)
  SELECT (SELECT n FROM counted),
         COALESCE(jsonb_agg(jsonb_build_object(
           'asset_id', p.asset_id, 'asset_name', p.asset_name, 'asset_code', p.asset_code, 'store_id', p.store_id,
           'store_code', s.store_code, 'store_name', COALESCE(s.short_name, s.store_name),
           'repair_count', p.repair_count, 'open_count', p.open_count, 'last_reported_at', p.last_reported_at)
           ORDER BY p.repair_count DESC, p.last_reported_at DESC, p.asset_id), '[]'::jsonb)
    INTO v_total, v_rows
    FROM paged p LEFT JOIN stores s ON s.id = p.store_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_asset_move_open_requests(p_type text, p_asset_id uuid, p_from uuid, p_to uuid, p_transfer_id uuid, p_event_id uuid, p_actor uuid, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_from_name text;
  v_to_name text;
  v_title text;
  v_desc text;
  v_req record;
  v_wo record;
  v_nreq integer := 0;
  v_nwo integer := 0;
  v_nun integer := 0;
  v_tr_no text;
BEGIN
  SELECT COALESCE(NULLIF(btrim(short_name), ''), store_name) INTO v_from_name FROM public.stores WHERE id = p_from;
  SELECT COALESCE(NULLIF(btrim(short_name), ''), store_name) INTO v_to_name FROM public.stores WHERE id = p_to;
  IF p_transfer_id IS NOT NULL THEN SELECT transfer_no INTO v_tr_no FROM public.ga_asset_transfers WHERE id = p_transfer_id; END IF;
  v_title := CASE WHEN p_mode = 'CORRECTION' THEN '因設備所屬門市更正，由 ' || COALESCE(v_from_name, '原門市') || ' 轉到 ' || COALESCE(v_to_name, '新門市')
                  ELSE '因設備轉移，由 ' || COALESCE(v_from_name, 'A 店') || ' 轉到 ' || COALESCE(v_to_name, 'B 店') END;
  v_desc := CASE WHEN p_mode = 'CORRECTION' THEN '總務更正設備所屬門市，進行中的維修單一併轉到新門市，由新門市店長接手。'
                 ELSE '設備轉移' || COALESCE('（轉移單 ' || v_tr_no || '）', '') || '完成，進行中的維修單一併轉到新門市，由新門市店長接手。' END;

  FOR v_req IN
    SELECT sr.id, sr.request_no, sr.title, sr.main_status, sr.maintenance_request_id
      FROM public.ga_service_requests sr
     WHERE sr.deleted_at IS NULL
       AND sr.request_type = 'REPAIR'
       AND sr.main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED')
       AND sr.store_id = p_from
       AND (p_type = 'EQUIPMENT' AND sr.equipment_id = p_asset_id)
     ORDER BY sr.created_at, sr.id
       FOR UPDATE
  LOOP
    UPDATE public.ga_service_requests SET store_id = p_to WHERE id = v_req.id;
    INSERT INTO public.ga_asset_transfer_moved_requests (transfer_id, asset_event_id, asset_type, asset_id, kind, request_id, from_store_id, to_store_id, moved, doc_no, doc_title, doc_status)
    VALUES (p_transfer_id, p_event_id, p_type, p_asset_id, 'REQUEST', v_req.id, p_from, p_to, true, v_req.request_no, v_req.title, v_req.main_status);
    PERFORM public.ga_rq_event(v_req.id, 'ASSET_STORE_MOVED', v_req.main_status, v_req.main_status, 'PUBLIC', v_title, v_desc,
      jsonb_build_object('from_store_id', p_from, 'to_store_id', p_to, 'transfer_id', p_transfer_id, 'asset_event_id', p_event_id, 'mode', p_mode), p_actor, false);
    v_nreq := v_nreq + 1;
    IF v_req.maintenance_request_id IS NOT NULL THEN
      SELECT mr.id, mr.title, mr.status INTO v_wo FROM public.maintenance_requests mr WHERE mr.id = v_req.maintenance_request_id FOR UPDATE;
      IF FOUND THEN
        UPDATE public.maintenance_requests SET store_id = p_to WHERE id = v_wo.id;
        INSERT INTO public.ga_asset_transfer_moved_requests (transfer_id, asset_event_id, asset_type, asset_id, kind, request_id, work_order_id, from_store_id, to_store_id, moved, doc_no, doc_title, doc_status)
        VALUES (p_transfer_id, p_event_id, p_type, p_asset_id, 'WORK_ORDER', v_req.id, v_wo.id, p_from, p_to, true, v_req.request_no, v_wo.title, v_wo.status);
        INSERT INTO public.maintenance_ticket_events (ticket_id, event_type, previous_status, new_status, description, visibility, created_by, metadata)
        VALUES (v_wo.id, 'STORE_MOVED', v_wo.status, v_wo.status, v_title, 'PUBLIC', p_actor,
          jsonb_build_object('from_store_id', p_from, 'to_store_id', p_to, 'transfer_id', p_transfer_id, 'ga_service_request_id', v_req.id));
        v_nwo := v_nwo + 1;
      END IF;
    END IF;
  END LOOP;

  -- 沒連到需求單的舊式工單：不搬，只列清單請總務人工處理
  INSERT INTO public.ga_asset_transfer_moved_requests (transfer_id, asset_event_id, asset_type, asset_id, kind, work_order_id, from_store_id, to_store_id, moved, doc_title, doc_status)
  SELECT p_transfer_id, p_event_id, p_type, p_asset_id, 'UNLINKED_WORK_ORDER', (e->>'work_order_id')::uuid, p_from, p_to, false, e->>'title', e->>'status'
    FROM jsonb_array_elements(public.ga_ws_asset_unlinked_work_orders(p_type, p_asset_id, p_from)) e;
  GET DIAGNOSTICS v_nun = ROW_COUNT;

  RETURN jsonb_build_object('moved_request_count', v_nreq, 'moved_work_order_count', v_nwo, 'unlinked_work_order_count', v_nun);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_asset_move_preview(p_type text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_store uuid;
  v_moving jsonb;
  v_staying jsonb;
  v_unlinked jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT (has_permission(v_uid, ga_ws_asset_manage_code(p_type)) OR has_permission(v_uid, ga_ws_asset_view_code(p_type))) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有查看權限');
  END IF;
  SELECT store_id INTO v_store FROM public.ga_equipment WHERE id = p_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  -- 總部或倉庫的設備沒有門市：沒有需要跟著搬的門市單，回傳空清單。
  IF v_store IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('moving', '[]'::jsonb, 'moving_count', 0, 'staying', '[]'::jsonb, 'staying_count', 0, 'unlinked_work_orders', '[]'::jsonb, 'unlinked_count', 0));
  END IF;
  WITH o AS (
    SELECT sr.id, sr.request_no, sr.title, sr.main_status, sr.request_type, sr.maintenance_request_id
      FROM public.ga_service_requests sr
     WHERE sr.deleted_at IS NULL AND sr.main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED') AND sr.store_id = v_store
       AND sr.equipment_id = p_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('request_id', id, 'request_no', request_no, 'title', title, 'main_status', main_status, 'has_work_order', maintenance_request_id IS NOT NULL) ORDER BY request_no) FILTER (WHERE request_type = 'REPAIR'), '[]'::jsonb),
         COALESCE(jsonb_agg(jsonb_build_object('request_id', id, 'request_no', request_no, 'title', title, 'main_status', main_status, 'request_type', request_type) ORDER BY request_no) FILTER (WHERE request_type <> 'REPAIR'), '[]'::jsonb)
    INTO v_moving, v_staying FROM o;
  v_unlinked := public.ga_ws_asset_unlinked_work_orders(p_type, p_id, v_store);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'moving', v_moving, 'moving_count', jsonb_array_length(v_moving),
    'staying', v_staying, 'staying_count', jsonb_array_length(v_staying),
    'unlinked_work_orders', v_unlinked, 'unlinked_count', jsonb_array_length(v_unlinked)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_asset_unlinked_work_orders(p_type text, p_asset_id uuid, p_store_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH a AS (
    SELECT (SELECT jsonb_build_object('code', asset_code, 'name', name) FROM public.ga_equipment WHERE id = p_asset_id) AS j
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('work_order_id', mr.id, 'title', mr.title, 'status', mr.status, 'reported_at', mr.reported_at) ORDER BY mr.reported_at, mr.id), '[]'::jsonb)
    FROM public.maintenance_requests mr, a
   WHERE mr.ga_service_request_id IS NULL
     AND mr.store_id = p_store_id
     AND mr.status <> 'COMPLETED'
     AND (mr.resource_type IS NULL OR lower(mr.resource_type) = lower(p_type))
     AND (
       (char_length(COALESCE(a.j->>'code', '')) >= 3 AND position(lower(a.j->>'code') IN lower(COALESCE(mr.title, '') || ' ' || COALESCE(mr.description, ''))) > 0)
       OR (char_length(COALESCE(a.j->>'name', '')) >= 2 AND position(lower(a.j->>'name') IN lower(COALESCE(mr.title, '') || ' ' || COALESCE(mr.description, ''))) > 0)
     )
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_open_order_count(p_type text, p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'open_count', COALESCE(count(*) FILTER (WHERE t.open_sr OR t.open_wo), 0),
    'open_requests', COALESCE(count(*) FILTER (WHERE t.open_sr), 0),
    'open_work_orders', COALESCE(count(*) FILTER (WHERE t.open_wo), 0))
  FROM (
    SELECT sr.main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED') AS open_sr,
           COALESCE(mr.status <> 'COMPLETED', false) AS open_wo
      FROM ga_service_requests sr
      LEFT JOIN maintenance_requests mr ON mr.id = sr.maintenance_request_id
     WHERE sr.deleted_at IS NULL
       AND (p_type = 'EQUIPMENT' AND sr.equipment_id = p_id)
  ) t
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_lock_asset(p_type text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r jsonb;
BEGIN
  IF p_type = 'EQUIPMENT' THEN
    SELECT jsonb_build_object('store_id', store_id, 'name', name, 'code', asset_code, 'status', status,
             'deleted_at', deleted_at, 'updated_at', updated_at, 'qr_revoked_at', qr_token_revoked_at)
      INTO r FROM ga_equipment WHERE id = p_id FOR UPDATE;
  END IF;
  RETURN r;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_category_usage(p_kind ga_category_kind, p_category_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_table text;
  v_view text;
  v_manage text;
  v_ids uuid[];
  v_children_total integer := 0;
  v_children_active integer := 0;
  v_items_total integer := 0;
  v_items_active integer := 0;
  v_a integer;
  v_b integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入');
  END IF;
  IF p_kind = 'facility' THEN
    RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'FACILITY_CATEGORY_RETIRED', 'error', '設施分類已停用，設施已併入設備清冊（管理分類 07）');
  END IF;
  v_table := ga_category_table_name(p_kind);
  v_view := CASE p_kind WHEN 'equipment' THEN 'general_affairs.equipment_category.view'
                        ELSE 'general_affairs.part_category.view' END;
  v_manage := replace(v_view, '.view', '.manage');
  IF NOT (has_permission(v_uid, v_view) OR has_permission(v_uid, v_manage)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有分類查看權限');
  END IF;

  EXECUTE format('SELECT count(*)::integer FROM %I WHERE id = $1 AND deleted_at IS NULL', v_table)
    INTO v_a USING p_category_id;
  IF v_a = 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到分類');
  END IF;

  EXECUTE format('SELECT count(*)::integer FROM %I WHERE parent_id = $1 AND deleted_at IS NULL', v_table)
    INTO v_children_total USING p_category_id;
  EXECUTE format($q$
    WITH RECURSIVE d AS (
      SELECT id, is_active FROM %1$I WHERE parent_id = $1 AND deleted_at IS NULL
      UNION ALL
      SELECT c.id, c.is_active FROM %1$I c JOIN d ON c.parent_id = d.id WHERE c.deleted_at IS NULL
    ) SELECT count(*) FILTER (WHERE is_active)::integer, COALESCE(array_agg(id), ARRAY[]::uuid[]) FROM d
  $q$, v_table) INTO v_children_active, v_ids USING p_category_id;
  v_ids := array_append(v_ids, p_category_id);

  IF p_kind = 'part' THEN
    SELECT count(*)::integer, count(*) FILTER (WHERE is_active)::integer INTO v_a, v_b
      FROM ga_parts WHERE category_id = ANY(v_ids) AND deleted_at IS NULL;
    v_items_total := v_a; v_items_active := v_b;
  ELSIF p_kind = 'equipment' THEN
    SELECT count(*)::integer INTO v_a FROM ga_equipment WHERE category_id = ANY(v_ids) AND deleted_at IS NULL;
    SELECT count(*)::integer, count(*) FILTER (WHERE is_active)::integer INTO v_b, v_items_active
      FROM ga_equipment_templates WHERE category_id = ANY(v_ids) AND deleted_at IS NULL;
    v_items_total := v_a + v_b; v_items_active := v_a + v_items_active;
  END IF;

  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'children_total', v_children_total,
    'children_active', v_children_active,
    'items_total', v_items_total,
    'items_active', v_items_active));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_correct_asset_store(p_type text, p_id uuid, p_to_store_id uuid, p_reason text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_a jsonb;
  v_from uuid;
  v_counts jsonb;
  v_updated timestamptz;
  v_event uuid;
  v_moved jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限');
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入更正原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '更正原因不可超過 200 字'); END IF;
  v_a := ga_ws_lock_asset(p_type, p_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  IF p_expected_updated_at IS NOT NULL AND (v_a->>'updated_at')::timestamptz IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這筆資料已被其他人修改，請重新載入後再操作');
  END IF;
  v_from := (v_a->>'store_id')::uuid;
  IF p_type = 'EQUIPMENT' AND v_from IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '總部或倉庫的設備沒有所屬門市，要換地點請發起轉移單');
  END IF;
  IF p_to_store_id IS NULL OR NOT ga_is_store_active(p_to_store_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市');
  END IF;
  IF p_to_store_id = v_from THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '新門市與目前所屬門市相同'); END IF;
  IF EXISTS (SELECT 1 FROM ga_asset_transfers WHERE asset_type = p_type AND asset_id = p_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產有進行中的轉移單，請先完成或取消轉移單');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_id);

  UPDATE ga_equipment SET store_id = p_to_store_id WHERE id = p_id RETURNING updated_at INTO v_updated;
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, reason, open_request_count, actor_id, actor_name)
  VALUES (p_type, p_id, v_a->>'name', v_a->>'code', 'STORE_CORRECTION', v_from, p_to_store_id, v_reason, (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid))
  RETURNING id INTO v_event;
  -- 第 4 批 G27（D21）：更正所屬門市也帶走進行中的維修單。
  v_moved := ga_ws_asset_move_open_requests(p_type, p_id, v_from, p_to_store_id, NULL, v_event, v_uid, 'CORRECTION');
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'from_store_id', v_from, 'to_store_id', p_to_store_id, 'open_count', (v_counts->>'open_count')::integer, 'updated_at', v_updated,
    'moved_request_count', (v_moved->>'moved_request_count')::integer, 'unlinked_work_order_count', (v_moved->>'unlinked_work_order_count')::integer));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_restore_asset(p_type text, p_id uuid, p_reason text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_a jsonb;
  v_updated timestamptz;
  v_terminal text := 'SCRAPPED';
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限');
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入恢復原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '恢復原因不可超過 200 字'); END IF;
  v_a := ga_ws_lock_asset(p_type, p_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料，或已刪除（已刪除的資產不能恢復）'); END IF;
  IF p_expected_updated_at IS NOT NULL AND (v_a->>'updated_at')::timestamptz IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這筆資料已被其他人修改，請重新載入後再操作');
  END IF;
  IF v_a->>'status' <> v_terminal AND (v_a->>'qr_revoked_at') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產目前不需要恢復（QR 仍有效）');
  END IF;
  UPDATE ga_equipment SET status = 'ACTIVE', qr_token_revoked_at = NULL WHERE id = p_id RETURNING updated_at INTO v_updated;
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, reason, note, actor_id, actor_name)
  VALUES (p_type, p_id, v_a->>'name', v_a->>'code', 'QR_RESTORED', (v_a->>'store_id')::uuid, (v_a->>'store_id')::uuid, v_reason,
          '原狀態 ' || (v_a->>'status') || ' 改為 ACTIVE，QR 沿用原標籤', v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('status', 'ACTIVE', 'updated_at', v_updated));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_onboarding_list(p_statuses text[], p_asset_type text DEFAULT NULL::text, p_store_id uuid DEFAULT NULL::uuid, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_full_eq boolean;
  v_mine uuid[];
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_q text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_rows jsonb;
  v_total integer;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_asset_type IS NOT NULL AND p_asset_type <> 'EQUIPMENT' THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤');
  END IF;
  IF p_statuses IS NULL OR array_length(p_statuses, 1) IS NULL
     OR EXISTS (SELECT 1 FROM unnest(p_statuses) s WHERE s NOT IN ('NEEDS_EQUIPMENT_PHOTO', 'NEEDS_LABEL_PHOTO', 'PENDING_GA_REVIEW', 'COMPLETED')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '狀態參數錯誤');
  END IF;
  v_full_eq := has_permission(v_uid, 'general_affairs.equipment.manage') OR has_permission(v_uid, 'general_affairs.equipment.view')
            OR has_permission(v_uid, 'general_affairs.request.manage') OR has_permission(v_uid, 'general_affairs.request.view_all') OR has_permission(v_uid, 'store.manage');
  SELECT COALESCE(array_agg(DISTINCT store_id), ARRAY[]::uuid[]) INTO v_mine FROM store_managers WHERE user_id = v_uid;

  WITH base AS (
    SELECT 'EQUIPMENT'::text AS asset_type, e.id, e.store_id, e.name, e.asset_code AS code, e.area, e.location_detail, e.onboarding_status,
           e.onboarding_requires_primary_photo AS req_primary, e.onboarding_requires_label_photo AS req_label, e.onboarding_review_note AS review_note, e.updated_at
      FROM ga_equipment e
     WHERE e.deleted_at IS NULL AND e.status <> 'SCRAPPED' AND e.onboarding_status = ANY(p_statuses)
       AND (p_asset_type IS NULL OR p_asset_type = 'EQUIPMENT')
       AND (v_full_eq OR e.store_id = ANY(v_mine))
       AND (p_store_id IS NULL OR e.store_id = p_store_id)
       AND (v_q IS NULL OR position(v_q IN lower(e.name || ' ' || COALESCE(e.asset_code, ''))) > 0)
  ), counted AS (SELECT count(*)::integer AS n FROM base),
  paged AS (SELECT * FROM base ORDER BY updated_at DESC, id LIMIT v_limit OFFSET v_offset)
  SELECT (SELECT n FROM counted),
         COALESCE(jsonb_agg(jsonb_build_object(
           'asset_type', p.asset_type, 'id', p.id, 'store_id', p.store_id, 'store_code', s.store_code, 'store_name', COALESCE(s.short_name, s.store_name),
           'name', p.name, 'code', p.code, 'area', p.area, 'location_detail', p.location_detail, 'onboarding_status', p.onboarding_status,
           'requires_primary_photo', p.req_primary, 'requires_label_photo', p.req_label, 'review_note', p.review_note, 'updated_at', p.updated_at)
           ORDER BY p.updated_at DESC, p.id), '[]'::jsonb)
    INTO v_total, v_rows
    FROM paged p LEFT JOIN stores s ON s.id = p.store_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_limit, 'offset', v_offset));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_onboarding_progress(p_store_id uuid DEFAULT NULL::uuid, p_include_empty boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_full boolean;
  v_mine uuid[];
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  v_full := has_permission(v_uid, 'general_affairs.equipment.manage') OR has_permission(v_uid, 'general_affairs.equipment.view')
         OR has_permission(v_uid, 'general_affairs.facility.manage') OR has_permission(v_uid, 'general_affairs.facility.view');
  SELECT COALESCE(array_agg(DISTINCT store_id), ARRAY[]::uuid[]) INTO v_mine FROM store_managers WHERE user_id = v_uid;
  IF NOT v_full AND array_length(v_mine, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有查看上線貼標進度的權限');
  END IF;

  WITH a AS (
    SELECT 'EQUIPMENT'::text AS t, store_id, onboarding_status AS st, updated_at FROM ga_equipment WHERE deleted_at IS NULL AND status <> 'SCRAPPED'
  ), agg AS (
    SELECT store_id,
      count(*) FILTER (WHERE t = 'EQUIPMENT') AS eq_total,
      count(*) FILTER (WHERE t = 'EQUIPMENT' AND st = 'NEEDS_EQUIPMENT_PHOTO') AS eq_needs_photo,
      count(*) FILTER (WHERE t = 'EQUIPMENT' AND st = 'NEEDS_LABEL_PHOTO') AS eq_needs_label,
      count(*) FILTER (WHERE t = 'EQUIPMENT' AND st = 'PENDING_GA_REVIEW') AS eq_pending_review,
      count(*) FILTER (WHERE t = 'EQUIPMENT' AND st = 'COMPLETED') AS eq_completed,
      0::bigint AS fac_total,
      0::bigint AS fac_needs_photo,
      0::bigint AS fac_needs_label,
      0::bigint AS fac_pending_review,
      0::bigint AS fac_completed,
      min(updated_at) FILTER (WHERE st <> 'COMPLETED') AS oldest_open_at
    FROM a GROUP BY store_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'store_id', s.id, 'store_code', s.store_code, 'store_name', COALESCE(s.short_name, s.store_name),
      'equipment', jsonb_build_object('total', COALESCE(g.eq_total, 0), 'needs_photo', COALESCE(g.eq_needs_photo, 0), 'needs_label', COALESCE(g.eq_needs_label, 0),
                                      'pending_review', COALESCE(g.eq_pending_review, 0), 'completed', COALESCE(g.eq_completed, 0)),
      'facility', jsonb_build_object('total', COALESCE(g.fac_total, 0), 'needs_photo', COALESCE(g.fac_needs_photo, 0), 'needs_label', COALESCE(g.fac_needs_label, 0),
                                     'pending_review', COALESCE(g.fac_pending_review, 0), 'completed', COALESCE(g.fac_completed, 0)),
      'total', COALESCE(g.eq_total, 0) + COALESCE(g.fac_total, 0),
      'completed', COALESCE(g.eq_completed, 0) + COALESCE(g.fac_completed, 0),
      'completion_rate', CASE WHEN COALESCE(g.eq_total, 0) + COALESCE(g.fac_total, 0) = 0 THEN NULL
                              ELSE round(100.0 * (COALESCE(g.eq_completed, 0) + COALESCE(g.fac_completed, 0)) / (COALESCE(g.eq_total, 0) + COALESCE(g.fac_total, 0)), 1) END,
      'oldest_open_at', g.oldest_open_at) ORDER BY s.store_code), '[]'::jsonb)
    INTO v_rows
    FROM stores s LEFT JOIN agg g ON g.store_id = s.id
   WHERE s.is_active
     AND (v_full OR s.id = ANY(v_mine))
     AND (p_store_id IS NULL OR s.id = p_store_id)
     AND (COALESCE(p_include_empty, true) OR g.store_id IS NOT NULL);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('stores', v_rows));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_review_onboarding(p_type text, p_id uuid, p_action text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_status text;
  v_next text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限');
  END IF;
  IF p_action NOT IN ('approve', 'reject') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '複核動作錯誤'); END IF;
  IF p_action = 'reject' AND v_note IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '退回重拍時必須填寫原因'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '複核說明不可超過 500 字'); END IF;
  SELECT onboarding_status INTO v_status FROM ga_equipment WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
  IF v_status IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  IF v_status <> 'PENDING_GA_REVIEW' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '目前不是待總務複核狀態，請重新載入');
  END IF;
  v_next := CASE p_action WHEN 'approve' THEN 'COMPLETED' ELSE 'NEEDS_EQUIPMENT_PHOTO' END;
  UPDATE ga_equipment SET onboarding_status = v_next,
         onboarding_requires_primary_photo = (p_action = 'reject'), onboarding_requires_label_photo = (p_action = 'reject'),
         onboarding_review_note = CASE p_action WHEN 'approve' THEN COALESCE(v_note, '照片正確，完成建檔。') ELSE v_note END,
         onboarding_reviewed_at = now(), onboarding_reviewed_by = v_uid WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('onboarding_status', v_next));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_submit_onboarding_photo(p_type text, p_id uuid, p_purpose text, p_path text, p_file_name text, p_content_type text, p_size_bytes bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_store uuid;
  v_status text;
  v_manage boolean;
  v_member boolean;
  v_new text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF p_purpose NOT IN ('PRIMARY_IMAGE', 'LABEL_POSITION_IMAGE') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '照片用途錯誤'); END IF;
  IF p_content_type IS NULL OR p_content_type NOT LIKE 'image/%' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '僅支援圖片'); END IF;
  SELECT store_id, onboarding_status INTO v_store, v_status FROM ga_equipment WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
  IF v_store IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  v_manage := has_permission(v_uid, 'general_affairs.equipment.manage');
  v_member := EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND store_id = v_store);
  IF NOT (v_manage OR v_member) THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只能處理自己管理門市的照片任務'); END IF;
  IF p_path IS NULL OR left(p_path, length(lower(p_type) || '/' || p_id::text || '/' || lower(p_purpose) || '/')) <> lower(p_type) || '/' || p_id::text || '/' || lower(p_purpose) || '/' THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '檔案路徑不屬於這項資產');
  END IF;
  IF p_purpose = 'PRIMARY_IMAGE' AND v_status <> 'NEEDS_EQUIPMENT_PHOTO' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '目前不需要補設備／設施照片，請重新載入');
  END IF;
  IF p_purpose = 'LABEL_POSITION_IMAGE' AND v_status <> 'NEEDS_LABEL_PHOTO' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '目前不需要補貼標位置照片，請重新載入');
  END IF;
  IF p_purpose = 'PRIMARY_IMAGE' THEN
    -- 重新上傳：舊的主圖降為一般圖（同一資源同用途只能有一張主圖），舊檔不刪
    UPDATE ga_resource_attachments SET is_primary = false
     WHERE resource_type = p_type AND resource_id = p_id AND purpose = 'PRIMARY_IMAGE' AND is_primary AND deleted_at IS NULL;
  END IF;
  INSERT INTO ga_resource_attachments (resource_type, resource_id, purpose, storage_bucket, storage_path, file_name, content_type, size_bytes, is_primary, metadata)
  VALUES (p_type, p_id, p_purpose, 'general-affairs-attachments', p_path, left(COALESCE(NULLIF(btrim(p_file_name), ''), 'photo'), 200),
          lower(p_content_type), p_size_bytes, p_purpose = 'PRIMARY_IMAGE', jsonb_build_object('source', 'onboarding_task'));
  UPDATE ga_equipment SET onboarding_requires_primary_photo = CASE WHEN p_purpose = 'PRIMARY_IMAGE' THEN false ELSE onboarding_requires_primary_photo END,
                          onboarding_requires_label_photo = CASE WHEN p_purpose = 'LABEL_POSITION_IMAGE' THEN false ELSE onboarding_requires_label_photo END
   WHERE id = p_id;
  PERFORM ga_sync_equipment_onboarding_status(p_id);
  SELECT onboarding_status INTO v_new FROM ga_equipment WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('onboarding_status', v_new));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_req_create(p_payload jsonb, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_store uuid;
  v_any boolean;
  v_id uuid;
  v_no text;
  v_key text := ga_normalize_optional_text(p_key);
  v_exist public.ga_service_requests%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_rep_txt text := NULLIF(btrim(COALESCE(p_payload->>'reported_on', '')), '');
  v_reported date;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.request.create') THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有建立總務需求單權限'); END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RETURN public.ga_rq_err(400, 'PAYLOAD_INVALID', '送出的內容格式錯誤'); END IF;
  BEGIN
    v_store := (p_payload->>'store_id')::uuid;
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_err(400, 'STORE_REQUIRED', '請選擇門市');
  END;
  IF v_store IS NULL OR NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_store) THEN RETURN public.ga_rq_err(400, 'STORE_REQUIRED', '請選擇門市'); END IF;
  v_any := has_permission(v_uid, 'general_affairs.request.manage') OR has_permission(v_uid, 'store.manage') OR has_permission(v_uid, 'employee.manage');
  IF NOT v_any AND NOT public.ga_rq_is_store_member(v_uid, v_store) THEN RETURN public.ga_rq_err(403, 'STORE_SCOPE', '只能替自己管理的門市建立需求單'); END IF;
  -- 實際提出日（補登用，選填）：沒填＝今天（台北）；不可晚於今天、不可早於今天－60 天。
  IF v_rep_txt IS NULL THEN
    v_reported := v_today;
  ELSE
    IF v_rep_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN public.ga_rq_err(400, 'REPORTED_ON_INVALID', '實際提出日格式錯誤（YYYY-MM-DD）'); END IF;
    BEGIN v_reported := v_rep_txt::date; EXCEPTION WHEN OTHERS THEN RETURN public.ga_rq_err(400, 'REPORTED_ON_INVALID', '實際提出日不存在'); END;
    IF v_reported > v_today THEN RETURN public.ga_rq_err(422, 'REPORTED_ON_FUTURE', '實際提出日不可晚於今天'); END IF;
    IF v_reported < v_today - 60 THEN RETURN public.ga_rq_err(422, 'REPORTED_ON_TOO_OLD', '實際提出日不可早於 60 天前（' || to_char(v_today - 60, 'YYYY-MM-DD') || ' 以後才可補登）'); END IF;
  END IF;
  IF NULLIF(p_payload->>'resource_type', '') = 'FACILITY' OR NULLIF(p_payload->>'facility_id', '') IS NOT NULL THEN
    RETURN public.ga_rq_err(400, 'FACILITY_RETIRED', '設施已併入設備清冊，請改選設備卡（管理分類 07）');
  END IF;
  BEGIN
    -- 同一個固定識別 30 分鐘內只建一張（防連點重複送出）。
    IF v_key IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('ga_req_create:' || v_uid::text || ':' || v_key, 0));
      SELECT * INTO v_exist FROM public.ga_service_requests r
       WHERE r.created_by = v_uid AND r.created_at > now() - interval '30 minutes' AND r.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM public.ga_service_request_events e WHERE e.request_id = r.id AND e.event_type = 'REQUEST_CREATED' AND e.metadata->>'idempotency_key' = v_key)
       LIMIT 1;
      IF FOUND THEN RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', true, 'data', jsonb_build_object('id', v_exist.id, 'request_no', v_exist.request_no, 'main_status', v_exist.main_status)); END IF;
    END IF;
    INSERT INTO public.ga_service_requests (store_id, created_by, created_by_name, request_type, title, description, resource_type, equipment_id, part_id,
      desired_quantity, desired_unit, desired_spec, impact_description, temporary_workaround, contact_name, contact_phone, main_status, public_progress, reported_on)
    VALUES (v_store, v_uid, (SELECT full_name FROM public.profiles WHERE id = v_uid), p_payload->>'request_type', p_payload->>'title', p_payload->>'description',
      NULLIF(p_payload->>'resource_type', ''), NULLIF(p_payload->>'equipment_id', '')::uuid, NULLIF(p_payload->>'part_id', '')::uuid,
      NULLIF(p_payload->>'desired_quantity', '')::numeric, NULLIF(p_payload->>'desired_unit', ''), NULLIF(p_payload->>'desired_spec', ''),
      NULLIF(p_payload->>'impact_description', ''), NULLIF(p_payload->>'temporary_workaround', ''), NULLIF(p_payload->>'contact_name', ''), NULLIF(p_payload->>'contact_phone', ''),
      'PENDING_INTAKE', '門市已送出需求，等待總務受理。', v_reported)
    RETURNING id, request_no INTO v_id, v_no;
    -- 歷程仍記真正的建單時間（事件 created_at 不動）；實際提出日與是否補登寫進事件內容。
    UPDATE public.ga_service_request_events
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('reported_on', to_char(v_reported, 'YYYY-MM-DD'), 'backfilled', v_reported <> v_today)
                      || CASE WHEN v_key IS NOT NULL THEN jsonb_build_object('idempotency_key', v_key) ELSE '{}'::jsonb END
     WHERE request_id = v_id AND event_type = 'REQUEST_CREATED';
    RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_id, 'request_no', v_no, 'main_status', 'PENDING_INTAKE'));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
  END;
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
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤（設施已併入設備，請用設備卡發起設備轉移單）'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限');
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入轉移原因'); END IF;
  IF char_length(v_reason) > 200 OR char_length(COALESCE(v_note, '')) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉移原因不可超過 200 字、備註不可超過 500 字');
  END IF;
  IF v_to_kind NOT IN ('STORE', 'DEPARTMENT', 'WAREHOUSE') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入地點類型錯誤'); END IF;
  -- 第二批 D10：管理分類 07 的設備卡（設施）也只能轉到門市（入庫建卡掛倉庫、需求單出庫轉門市不受此限）。
  IF p_type = 'EQUIPMENT' AND v_to_kind <> 'STORE' AND public.ga_equipment_is_facility(p_asset_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'FACILITY_STORE_ONLY', 'error', '設施只能轉到門市');
  END IF;
  v_a := ga_ws_lock_asset(p_type, p_asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  v_status := v_a->>'status';
  IF v_status = 'SCRAPPED' OR (v_a->>'qr_revoked_at') IS NOT NULL THEN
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
  IF (v_a->>'qr_revoked_at') IS NOT NULL OR v_a->>'status' = 'SCRAPPED' THEN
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
  END IF;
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

CREATE OR REPLACE FUNCTION public.ga_validate_facility()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_soft_delete BOOLEAN := COALESCE(current_setting('app.ga_soft_delete_facility', true), '') = 'true';
BEGIN
  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION '設施已併入設備清冊（管理分類 07），舊設施表不再新增，請改用期初建檔或設備清冊新增';
  END IF;
  NEW.name := btrim(NEW.name);
  NEW.facility_code := upper(ga_normalize_optional_text(NEW.facility_code));
  NEW.area := ga_normalize_optional_text(NEW.area);
  NEW.location_detail := ga_normalize_optional_text(NEW.location_detail);
  NEW.unit := ga_normalize_optional_text(NEW.unit);
  NEW.description := ga_normalize_optional_text(NEW.description);
  NEW.image_path := ga_normalize_optional_text(NEW.image_path);
  NEW.notes := ga_normalize_optional_text(NEW.notes);

  IF NEW.name IS NULL OR NEW.name = '' THEN
    RAISE EXCEPTION '請輸入設施名稱';
  END IF;

  IF NOT ga_is_store_active(NEW.store_id) THEN
    RAISE EXCEPTION '設施所屬門市必須存在且啟用';
  END IF;

  -- C13：新增或換分類時，分類必須啟用、未刪除且祖先路徑有效；分類沒換（例如分類被停用後）允許修改其他欄位。
  IF (TG_OP = 'INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id)
     AND NOT ga_is_active_facility_category(NEW.category_id) THEN
    RAISE EXCEPTION '設施分類必須啟用、未刪除且祖先路徑有效';
  END IF;

  IF jsonb_typeof(NEW.specs) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION '設施 specs 必須是 JSON object';
  END IF;

  IF (NEW.quantity IS NULL AND NEW.unit IS NOT NULL)
    OR (NEW.quantity IS NOT NULL AND (NEW.quantity <= 0 OR NEW.unit IS NULL)) THEN
    RAISE EXCEPTION 'quantity 與 unit 必須一起填寫，且 quantity 必須大於 0';
  END IF;

  IF NEW.image_path IS NOT NULL AND (
    NEW.image_path ~* '^[a-z][a-z0-9+.-]*:'
    OR NEW.image_path ~ E'\\\\'
    OR NEW.image_path ~ '(^|/)\.\.(/|$)'
    OR NEW.image_path ~ '^/'
  ) THEN
    RAISE EXCEPTION '設施 image_path 僅可保存安全的相對 Storage Path';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := NOW();
    NEW.created_by := auth.uid();
    NEW.updated_at := NOW();
    NEW.updated_by := auth.uid();
    NEW.deleted_at := NULL;
    NEW.deleted_by := NULL;
    NEW.deletion_reason := NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.created_at := OLD.created_at;
    NEW.created_by := OLD.created_by;
    NEW.updated_at := NOW();
    NEW.updated_by := auth.uid();

    IF v_is_soft_delete THEN
      IF OLD.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION '此設施已被刪除';
      END IF;
      IF NEW.deleted_at IS NULL OR NEW.deleted_by IS NULL OR NEW.deletion_reason IS NULL THEN
        RAISE EXCEPTION 'soft delete 必須設定 deleted_at、deleted_by 與 deletion_reason';
      END IF;
    ELSIF OLD.deleted_at IS NULL THEN
      NEW.deleted_at := NULL;
      NEW.deleted_by := NULL;
      NEW.deletion_reason := NULL;
    ELSE
      NEW.deleted_at := OLD.deleted_at;
      NEW.deleted_by := OLD.deleted_by;
      NEW.deletion_reason := OLD.deletion_reason;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;


COMMIT;
