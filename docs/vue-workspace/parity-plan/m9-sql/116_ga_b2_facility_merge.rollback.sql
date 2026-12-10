-- 還原 M5（設施併入設備卡；DEV 20261207140000_ga_b2_facility_merge.sql／正式區 116）。
-- 還原 M5（設施併入）：補回 ga_service_requests.facility_id、放寬 asset_type／resource_type 約束、補回設施附件觸發器與三個新增政策，並把函式換回備份的前一版。
-- facility_id 的資料不會回來（套用 M5 前它必須是空的）。函式現行本文不是前一版或本版就中止。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rbpre$
BEGIN
  IF to_regclass('public.ga_facilities') IS NULL THEN RAISE EXCEPTION '舊設施表不存在，無法還原 M5，已中止'; END IF;
END $rbpre$;

-- 還原結構（先補欄位，再換回會用到 facility_id 的舊函式）。facility_id 的資料不會回來（套用 M5 前必須是空的）。
ALTER TABLE public.ga_service_requests ADD COLUMN IF NOT EXISTS facility_id uuid;
DO $rbfk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_service_requests_facility_id_fkey' AND conrelid = 'public.ga_service_requests'::regclass) THEN
    ALTER TABLE public.ga_service_requests ADD CONSTRAINT ga_service_requests_facility_id_fkey FOREIGN KEY (facility_id) REFERENCES public.ga_facilities(id);
  END IF;
END $rbfk$;
CREATE INDEX IF NOT EXISTS idx_ga_service_requests_facility ON public.ga_service_requests USING btree (facility_id) WHERE ((deleted_at IS NULL) AND (facility_id IS NOT NULL));
ALTER TABLE public.ga_service_requests DROP CONSTRAINT IF EXISTS ga_service_requests_repair_optional_resource_check;
ALTER TABLE public.ga_service_requests DROP CONSTRAINT IF EXISTS ga_service_requests_resource_type_check;
ALTER TABLE public.ga_service_requests ADD CONSTRAINT ga_service_requests_resource_type_check
  CHECK ((resource_type IS NULL) OR (resource_type = ANY (ARRAY['EQUIPMENT'::text, 'FACILITY'::text, 'PART'::text, 'GENERAL_SUPPLY'::text, 'OTHER_PURCHASE'::text])));
ALTER TABLE public.ga_service_requests ADD CONSTRAINT ga_service_requests_repair_optional_resource_check
  CHECK ((request_type <> 'REPAIR'::text) OR ((NOT ((equipment_id IS NOT NULL) AND (facility_id IS NOT NULL))) AND (((resource_type IS NULL) AND (equipment_id IS NULL) AND (facility_id IS NULL)) OR ((resource_type = 'EQUIPMENT'::text) AND (facility_id IS NULL)) OR ((resource_type = 'FACILITY'::text) AND (equipment_id IS NULL)))));
ALTER TABLE public.ga_asset_events DROP CONSTRAINT IF EXISTS ga_asset_events_asset_type_check;
ALTER TABLE public.ga_asset_events ADD CONSTRAINT ga_asset_events_asset_type_check CHECK (asset_type = ANY (ARRAY['EQUIPMENT'::text, 'FACILITY'::text]));
ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_asset_type_check;
ALTER TABLE public.ga_asset_transfers ADD CONSTRAINT ga_asset_transfers_asset_type_check CHECK (asset_type = ANY (ARRAY['EQUIPMENT'::text, 'FACILITY'::text]));
ALTER TABLE public.ga_asset_transfer_moved_requests DROP CONSTRAINT IF EXISTS ga_asset_transfer_moved_requests_asset_type_check;
ALTER TABLE public.ga_asset_transfer_moved_requests ADD CONSTRAINT ga_asset_transfer_moved_requests_asset_type_check CHECK (asset_type = ANY (ARRAY['EQUIPMENT'::text, 'FACILITY'::text]));
ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_facility_store_only;
ALTER TABLE public.ga_asset_transfers ADD CONSTRAINT ga_asset_transfers_facility_store_only CHECK ((asset_type = 'EQUIPMENT'::text) OR ((from_kind = 'STORE'::text) AND (to_kind = 'STORE'::text)));
ALTER TABLE public.ga_resource_attachments DROP CONSTRAINT IF EXISTS ga_resource_attachments_resource_type_check;
ALTER TABLE public.ga_resource_attachments ADD CONSTRAINT ga_resource_attachments_resource_type_check
  CHECK (resource_type = ANY (ARRAY['EQUIPMENT'::text, 'FACILITY'::text, 'PART'::text, 'MAINTENANCE_REQUEST'::text, 'MAINTENANCE_UPDATE'::text, 'SERVICE_REQUEST'::text, 'SERVICE_REQUEST_COMMENT'::text, 'UTILITY_BILL'::text, 'PURCHASE_INVOICE'::text, 'PURCHASE_RECEIPT'::text]));
DROP TRIGGER IF EXISTS trg_ga_resource_attachments_facility_onboarding_sync ON public.ga_resource_attachments;
CREATE TRIGGER trg_ga_resource_attachments_facility_onboarding_sync AFTER INSERT OR DELETE OR UPDATE OF resource_type, resource_id, purpose, content_type, deleted_at ON public.ga_resource_attachments FOR EACH ROW EXECUTE FUNCTION ga_resource_attachment_sync_facility_onboarding();
DROP POLICY IF EXISTS ga_facilities_insert ON public.ga_facilities;
CREATE POLICY ga_facilities_insert ON public.ga_facilities FOR INSERT TO authenticated WITH CHECK (current_user_has_permission('general_affairs.facility.manage'::character varying));
DROP POLICY IF EXISTS ga_facility_categories_insert ON public.ga_facility_categories;
CREATE POLICY ga_facility_categories_insert ON public.ga_facility_categories FOR INSERT TO authenticated WITH CHECK (has_permission(auth.uid(), 'general_affairs.facility_category.manage'::character varying));
DROP POLICY IF EXISTS ga_facility_templates_manage ON public.ga_facility_templates;
CREATE POLICY ga_facility_templates_manage ON public.ga_facility_templates FOR ALL TO authenticated USING (current_user_has_permission('general_affairs.facility.manage'::character varying)) WITH CHECK (current_user_has_permission('general_affairs.facility.manage'::character varying));

DO $rb$
DECLARE v text; d text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_before_write()');
  IF v IS NULL OR v NOT IN ('58da2de91f28897bb1674c3ecb832f7c', '51047018a50f03e33bb27c3822c9705f') THEN RAISE EXCEPTION 'ga_category_before_write 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '51047018a50f03e33bb27c3822c9705f' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_category_before_write()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_category_before_write 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_table_name(ga_category_kind)');
  IF v IS NULL OR v NOT IN ('849d9bfac718b5973002c610aa07ace4', '350cec3580f168ff8e2e2b35e9e6042a') THEN RAISE EXCEPTION 'ga_category_table_name 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '350cec3580f168ff8e2e2b35e9e6042a' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_category_table_name(ga_category_kind)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_category_table_name 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_resource_attachment_can_read(text,uuid)');
  IF v IS NULL OR v NOT IN ('5983577266c262d0234609e224d3b468', '05a6288c320aef2aa1111f7478690edc') THEN RAISE EXCEPTION 'ga_resource_attachment_can_read 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '05a6288c320aef2aa1111f7478690edc' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_resource_attachment_can_read(text,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_resource_attachment_can_read 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_resource_attachment_can_manage(text,uuid)');
  IF v IS NULL OR v NOT IN ('0720165ac9513c31c0b1a607c227d951', 'f5857edbcd1692fa7fb61fe00c088696') THEN RAISE EXCEPTION 'ga_resource_attachment_can_manage 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'f5857edbcd1692fa7fb61fe00c088696' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_resource_attachment_can_manage(text,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_resource_attachment_can_manage 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_revoke_asset_qr_on_terminal_status()');
  IF v IS NULL OR v NOT IN ('990a9925dc6d6592fc03f1cc60e1d048', '18961074e0ae2e7dae163dfcd4f0a03b') THEN RAISE EXCEPTION 'ga_revoke_asset_qr_on_terminal_status 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '18961074e0ae2e7dae163dfcd4f0a03b' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_revoke_asset_qr_on_terminal_status()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_revoke_asset_qr_on_terminal_status 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_wo_row(uuid,boolean)');
  IF v IS NULL OR v NOT IN ('4bbc7ebb2fdf5b66e21bcfdd1ae12c5c', '6c7167ee1e3ded197f654dcdb8f3c501') THEN RAISE EXCEPTION 'ga_wo_row 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '6c7167ee1e3ded197f654dcdb8f3c501' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_wo_row(uuid,boolean)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_wo_row 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)');
  IF v IS NULL OR v NOT IN ('1bb573384f78f6a4a5c7acb728864ebf', '3dbe44de2b40379f9a3b545c311d59c3') THEN RAISE EXCEPTION 'ga_ws_asset_maintenance_history 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '3dbe44de2b40379f9a3b545c311d59c3' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_asset_maintenance_history 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_repair_summary(text,uuid,text,integer,integer)');
  IF v IS NULL OR v NOT IN ('679aeaca607b511ee9e824b84669a82e', '404b606abd9d2fa8c380cbf76cc44845') THEN RAISE EXCEPTION 'ga_ws_asset_repair_summary 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '404b606abd9d2fa8c380cbf76cc44845' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_asset_repair_summary(text,uuid,text,integer,integer)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_asset_repair_summary 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)');
  IF v IS NULL OR v NOT IN ('c4bfe51d6b7a7f74009a44a8b39a8e0a', 'de1fc0489d93cdc4fbc7bf589e6f9745') THEN RAISE EXCEPTION 'ga_ws_asset_move_open_requests 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'de1fc0489d93cdc4fbc7bf589e6f9745' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_asset_move_open_requests(text,uuid,uuid,uuid,uuid,uuid,uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_asset_move_open_requests 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_move_preview(text,uuid)');
  IF v IS NULL OR v NOT IN ('19d65ef390bf47df91d9bed734ab5b35', '91f2a6a876d151a1dec99e90bf8337d0') THEN RAISE EXCEPTION 'ga_ws_asset_move_preview 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '91f2a6a876d151a1dec99e90bf8337d0' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_asset_move_preview(text,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_asset_move_preview 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_unlinked_work_orders(text,uuid,uuid)');
  IF v IS NULL OR v NOT IN ('c6c588a8df07e70debe02014e13705af', 'a31f9f08018124a654b5f7baa30ab4be') THEN RAISE EXCEPTION 'ga_ws_asset_unlinked_work_orders 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'a31f9f08018124a654b5f7baa30ab4be' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_asset_unlinked_work_orders(text,uuid,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_asset_unlinked_work_orders 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_open_order_count(text,uuid)');
  IF v IS NULL OR v NOT IN ('1f13f8b84d5cf98171ec5b84d1dd1609', '5e2b4c85cc5cce2f6192e76910e78ecd') THEN RAISE EXCEPTION 'ga_ws_open_order_count 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '5e2b4c85cc5cce2f6192e76910e78ecd' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_open_order_count(text,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_open_order_count 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_lock_asset(text,uuid)');
  IF v IS NULL OR v NOT IN ('d54b57b7652a9ec96e7b332972125ae3', 'b1bd1be9f8503a92ebf8e87ed6aa7b60') THEN RAISE EXCEPTION 'ga_ws_lock_asset 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'b1bd1be9f8503a92ebf8e87ed6aa7b60' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_lock_asset(text,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_lock_asset 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_category_usage(ga_category_kind,uuid)');
  IF v IS NULL OR v NOT IN ('ab9d7870510d99cbba64bf242c155f85', '0faf0b1db026fd6251333bc5170539d2') THEN RAISE EXCEPTION 'ga_ws_category_usage 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '0faf0b1db026fd6251333bc5170539d2' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_category_usage(ga_category_kind,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_category_usage 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('18736348049a1875e78dd5fab5a901bf', '3d97f6d3504a8e44e9f9f316a82cde35') THEN RAISE EXCEPTION 'ga_ws_correct_asset_store 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '3d97f6d3504a8e44e9f9f316a82cde35' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_correct_asset_store 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_restore_asset(text,uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('ee1441249daf6d118feb816f0d635358', '8943b2b7f0691685935cd9b52e1bac7f') THEN RAISE EXCEPTION 'ga_ws_restore_asset 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '8943b2b7f0691685935cd9b52e1bac7f' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_restore_asset(text,uuid,text,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_restore_asset 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_onboarding_list(text[],text,uuid,text,integer,integer)');
  IF v IS NULL OR v NOT IN ('1e18f56fb447aacde3909069397f61b5', 'ff05e1b09eac7594968a55f2b6e086bf') THEN RAISE EXCEPTION 'ga_ws_onboarding_list 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ff05e1b09eac7594968a55f2b6e086bf' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_onboarding_list(text[],text,uuid,text,integer,integer)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_onboarding_list 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_onboarding_progress(uuid,boolean)');
  IF v IS NULL OR v NOT IN ('89ca6500324a67182fd3ea6bd88d830a', '82a30de5e66a97064ccb0dce97447d6a') THEN RAISE EXCEPTION 'ga_ws_onboarding_progress 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '82a30de5e66a97064ccb0dce97447d6a' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_onboarding_progress(uuid,boolean)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_onboarding_progress 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_review_onboarding(text,uuid,text,text)');
  IF v IS NULL OR v NOT IN ('3242536c1c850cec1995f9cf100853ce', 'bd5b47cb47d902b939c856068ceeb4a3') THEN RAISE EXCEPTION 'ga_ws_review_onboarding 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'bd5b47cb47d902b939c856068ceeb4a3' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_review_onboarding(text,uuid,text,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_review_onboarding 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_submit_onboarding_photo(text,uuid,text,text,text,text,bigint)');
  IF v IS NULL OR v NOT IN ('aa30e432c18b361d6947eba7cad91bc0', '7a7bb9f61b416c678eff325d715c4a5e') THEN RAISE EXCEPTION 'ga_ws_submit_onboarding_photo 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '7a7bb9f61b416c678eff325d715c4a5e' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_submit_onboarding_photo(text,uuid,text,text,text,text,bigint)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_submit_onboarding_photo 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_req_create(jsonb,text)');
  IF v IS NULL OR v NOT IN ('3b669ebc032d03f22987556d85896b35', 'bdce86f162111ed203e197f2452f824f') THEN RAISE EXCEPTION 'ga_ws_req_create 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'bdce86f162111ed203e197f2452f824f' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_req_create(jsonb,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_req_create 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)');
  IF v IS NULL OR v NOT IN ('aec5baa93adf4f1b5cb979cc2a687f7b', '20bf3b680c02fca247a22b21f753a6b5') THEN RAISE EXCEPTION 'ga_ws_transfer_create 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '20bf3b680c02fca247a22b21f753a6b5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_transfer_create 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('777201d8f4cbe35f41bf8ffc63bbc388', 'cc8da47921c79de64b9d5af87ef9849e') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_receive 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'cc8da47921c79de64b9d5af87ef9849e' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_ws_transfer_confirm_receive(uuid,text,jsonb)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_transfer_confirm_receive 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_facility()');
  IF v IS NULL OR v NOT IN ('c5f1ae30953a98433ed5c20976ed3690', 'b3663e40a75236297b6f6f8db744e2f3') THEN RAISE EXCEPTION 'ga_validate_facility 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'b3663e40a75236297b6f6f8db744e2f3' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m5:ga_validate_facility()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_validate_facility 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;


COMMIT;
