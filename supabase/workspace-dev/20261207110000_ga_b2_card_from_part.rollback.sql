-- 還原 M2（DEV）：把 18 個函式換回備份的前一版（ga_po_serial_conflict 先 DROP 再還原並補權限），刪除 ga_po_make_card、ga_equipment_is_facility、轉移設施觸發器。
-- 已有「庫存中」的卡或建卡事件就中止，不刪任何資料；函式現行本文不是前一版或本版也中止。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 安全檢查：已有「庫存中」的卡或建卡事件時，換回舊函式會讓舊流程無法處理它們，不還原。
DO $rbpre$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_equipment WHERE status = 'IN_STOCK') THEN RAISE EXCEPTION '已有狀態為「庫存中」的設備卡，不能還原 113，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_asset_events WHERE event_type IN ('CARD_CREATED', 'CARD_ISSUED')) THEN RAISE EXCEPTION '已有建卡／出庫事件，不能還原 113，已中止'; END IF;
END $rbpre$;
DROP TRIGGER IF EXISTS trg_ga_asset_transfers_facility_card_store_only ON public.ga_asset_transfers;

DO $rb$
DECLARE v text; d text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_equipment()');
  IF v IS NULL OR v NOT IN ('ac4c6113f8cd603242fb36de087ae042', '70f630d0c388569ce1aab7cff2dffb24') THEN RAISE EXCEPTION 'ga_validate_equipment 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '70f630d0c388569ce1aab7cff2dffb24' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_validate_equipment()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_validate_equipment 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_check_ready(uuid)');
  IF v IS NULL OR v NOT IN ('e88c2e65d47ea9298e6df0f9b3a5538a', 'ae4341da3ce57deae4549253c1f25d88') THEN RAISE EXCEPTION 'ga_po_check_ready 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ae4341da3ce57deae4549253c1f25d88' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_po_check_ready(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_check_ready 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_items_apply(uuid,jsonb)');
  IF v IS NULL OR v NOT IN ('4e39e6aa6a90bb36db342dc35005a8f1', '41cfc546deb8c244aae9653432ae029e') THEN RAISE EXCEPTION 'ga_po_items_apply 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '41cfc546deb8c244aae9653432ae029e' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_po_items_apply(uuid,jsonb)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_items_apply 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_data(uuid)');
  IF v IS NULL OR v NOT IN ('5b0ee697a01384f3280c559880e5fd36', '6e9fb2b032cd3ba78ba0a15c4766d7e2') THEN RAISE EXCEPTION 'ga_po_data 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '6e9fb2b032cd3ba78ba0a15c4766d7e2' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_po_data(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_data 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_dispatch_data(uuid)');
  IF v IS NULL OR v NOT IN ('ab14017738450d91307a24fd84571a00', '256b402674dd82ed54ba795d6cd320c5') THEN RAISE EXCEPTION 'ga_po_dispatch_data 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '256b402674dd82ed54ba795d6cd320c5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_po_dispatch_data(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_dispatch_data 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_receipts_get(uuid)');
  IF v IS NULL OR v NOT IN ('b73352121b25549d2add2000ebc075b2', '6ec5f8dccf0b225f285ea62f705cd39a') THEN RAISE EXCEPTION 'ga_ws_po_receipts_get 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '6ec5f8dccf0b225f285ea62f705cd39a' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_po_receipts_get(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_po_receipts_get 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_receipt_data(uuid)');
  IF v IS NULL OR v NOT IN ('201860ae666b27dbcdc1632b8bed820e', '463d50c2471ba506dd41fa894237bdff') THEN RAISE EXCEPTION 'ga_po_receipt_data 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '463d50c2471ba506dd41fa894237bdff' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_po_receipt_data(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_receipt_data 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_serial_conflict(uuid,text,uuid)');
  IF v IS NULL OR v NOT IN ('1dbb9eb1f0137c827db7e07dccfe8147', '990f548fd62972d421aa9b7734d0960d') THEN RAISE EXCEPTION 'ga_po_serial_conflict 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '990f548fd62972d421aa9b7734d0960d' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_po_serial_conflict(uuid,text,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_serial_conflict 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    DROP FUNCTION public.ga_po_serial_conflict(uuid,text,uuid);
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_onboarding_set_serial(uuid,text,text)');
  IF v IS NULL OR v NOT IN ('752330a171d8fb039c15ac93792e7a4a', '6751ac802c2b81b72b83076485f59d0e') THEN RAISE EXCEPTION 'ga_ws_onboarding_set_serial 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '6751ac802c2b81b72b83076485f59d0e' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_onboarding_set_serial(uuid,text,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_onboarding_set_serial 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)');
  IF v IS NULL OR v NOT IN ('ff0bec8ce6a88e32659e7968033fe965', 'd9ea5a184fd0f068eca66e8bf426f972') THEN RAISE EXCEPTION 'ga_ws_po_receive 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'd9ea5a184fd0f068eca66e8bf426f972' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_po_receive(uuid,jsonb,jsonb,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_po_receive 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_dispatch(uuid,uuid,numeric,uuid,text,uuid,jsonb,text,text)');
  IF v IS NULL OR v NOT IN ('7f6ad0cab4ceca09fe8126b007b1dad3', '33f33652404460db8b6bba7546220077') THEN RAISE EXCEPTION 'ga_ws_po_dispatch 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '33f33652404460db8b6bba7546220077' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_po_dispatch(uuid,uuid,numeric,uuid,text,uuid,jsonb,text,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_po_dispatch 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_po_receipt_void(uuid,uuid,text,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('541552c68eca440f55ba8e05ecf88d06', '876a793ab5716d9ed7c17e7b37ef9a2b') THEN RAISE EXCEPTION 'ga_ws_po_receipt_void 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '876a793ab5716d9ed7c17e7b37ef9a2b' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_po_receipt_void(uuid,uuid,text,text,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_po_receipt_void 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_inv_post(text,uuid,uuid,numeric,text,text,text,text,timestamp with time zone,text,uuid,jsonb)');
  IF v IS NULL OR v NOT IN ('d3c174eee2a32e74f8e10330e0edd544', 'ebeb8fa6c11fd41c28c01014bad1bc96') THEN RAISE EXCEPTION 'ga_ws_inv_post 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ebeb8fa6c11fd41c28c01014bad1bc96' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_inv_post(text,uuid,uuid,numeric,text,text,text,text,timestamp with time zone,text,uuid,jsonb)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_inv_post 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_inv_add_location_parts(uuid,jsonb)');
  IF v IS NULL OR v NOT IN ('771d45d3fbaba6b2bdbd2b6daadbdbbc', '5c600eefbe8be0bf619e742cbfe20ad9') THEN RAISE EXCEPTION 'ga_ws_inv_add_location_parts 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '5c600eefbe8be0bf619e742cbfe20ad9' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_inv_add_location_parts(uuid,jsonb)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_inv_add_location_parts 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('2989b9857209ab5f5bac55502faaa557', '777201d8f4cbe35f41bf8ffc63bbc388') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_receive 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '777201d8f4cbe35f41bf8ffc63bbc388' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_transfer_confirm_receive(uuid,text,jsonb)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_transfer_confirm_receive 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)');
  IF v IS NULL OR v NOT IN ('6aa1a78c19820e5a4de54e93422f84e3', 'aec5baa93adf4f1b5cb979cc2a687f7b') THEN RAISE EXCEPTION 'ga_ws_transfer_create 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'aec5baa93adf4f1b5cb979cc2a687f7b' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_transfer_create 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_scrap_equipment_problem(uuid,uuid)');
  IF v IS NULL OR v NOT IN ('e015f98cbdd180677717c683e1b930bd', 'd2f4f214ceb2ee71b97e16b31273d0a2') THEN RAISE EXCEPTION 'ga_scrap_equipment_problem 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'd2f4f214ceb2ee71b97e16b31273d0a2' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_scrap_equipment_problem(uuid,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_scrap_equipment_problem 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_candidates(text,uuid,integer)');
  IF v IS NULL OR v NOT IN ('bd1b7b99d7e89b18517eb5c37fab5e62', '06d609b824db7e3d5fe1769e67e37e19') THEN RAISE EXCEPTION 'ga_ws_scrap_candidates 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '06d609b824db7e3d5fe1769e67e37e19' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2:ga_ws_scrap_candidates(text,uuid,integer)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_scrap_candidates 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;

REVOKE ALL ON FUNCTION public.ga_po_serial_conflict(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_po_serial_conflict(uuid, text, uuid) TO service_role;
DROP FUNCTION IF EXISTS public.ga_transfer_facility_guard();
DROP FUNCTION IF EXISTS public.ga_equipment_is_facility(uuid);
DROP FUNCTION IF EXISTS public.ga_po_make_card(uuid, uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid);
COMMIT;
