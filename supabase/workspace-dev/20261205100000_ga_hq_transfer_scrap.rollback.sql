-- 還原 20261205100000_ga_hq_transfer_scrap.sql：9 個既有函式換回原版（套用 104 前 DEV 的定義）、移除新內部函式、恢復 99 的 HQ_EQUIPMENT_UNSUPPORTED 擋板、移除新欄位並把 store_id 欄位改回必填。
-- 已有總部或倉庫的轉移單、報廢單、PLACE_TRANSFER 異動紀錄時中止（不刪除任何資料）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE v text;
BEGIN
  -- 欄位已被前一次還原移除時（第二次執行）不需要再檢查，所以先確認欄位存在
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_asset_transfers' AND column_name = 'from_kind') THEN
    IF EXISTS (SELECT 1 FROM public.ga_asset_transfers WHERE from_kind <> 'STORE' OR to_kind <> 'STORE' OR from_store_id IS NULL OR to_store_id IS NULL) THEN
      RAISE EXCEPTION '還原中止：已有總部或倉庫的轉移單，還原會讓它們失去意義，請先確認不再需要並自行處理這些轉移單';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ga_equipment_scrap_orders WHERE store_id IS NULL) THEN
    RAISE EXCEPTION '還原中止：已有總部或倉庫設備的報廢單，請先確認不再需要並自行處理';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ga_asset_events WHERE event_type = 'PLACE_TRANSFER') THEN
    RAISE EXCEPTION '還原中止：已有 PLACE_TRANSFER 異動紀錄（異動紀錄不可刪除），不能還原事件類型限制';
  END IF;
  IF to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)');
    IF v IS NULL OR v NOT IN ('cb04418730c777f4408dddfc4d9184f1', '6aa1a78c19820e5a4de54e93422f84e3') THEN RAISE EXCEPTION 'ga_ws_transfer_create 新簽章的本文不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  ELSIF to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text)') IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_transfer_create';
  ELSE
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text)');
    IF v <> 'c0895e163e52bf74f326f4b9d13efa1b' THEN RAISE EXCEPTION 'ga_ws_transfer_create 不是原版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_handover(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('1a77fd84c4c9d42514ac182aba3d15ee', 'eca3688613770e65cdcfc134a99822e2') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_handover 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)');
  IF v IS NULL OR v NOT IN ('c9b96e563e92dce1ca2364382228cfec', '2989b9857209ab5f5bac55502faaa557') THEN RAISE EXCEPTION 'ga_ws_transfer_confirm_receive 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_correct_asset_store(text,uuid,uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('9f7d5794969be325f878d2c99c8cb844', '18736348049a1875e78dd5fab5a901bf') THEN RAISE EXCEPTION 'ga_ws_correct_asset_store 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_asset_move_preview(text,uuid)');
  IF v IS NULL OR v NOT IN ('3777875f5686fba3ed4a6bec5188f5ba', '19d65ef390bf47df91d9bed734ab5b35') THEN RAISE EXCEPTION 'ga_ws_asset_move_preview 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_candidates(text,uuid,integer)');
  IF v IS NULL OR v NOT IN ('8d02a7c92e7e8a9400d748258228f7fb', 'bd1b7b99d7e89b18517eb5c37fab5e62') THEN RAISE EXCEPTION 'ga_ws_scrap_candidates 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_save(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('2fb777307134514ab5d61642b31a6185', '00d5937995b53937fe974a1399ba9309') THEN RAISE EXCEPTION 'ga_ws_scrap_save 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_scrap_action(uuid,text,timestamp with time zone,text,jsonb)');
  IF v IS NULL OR v NOT IN ('566a78ce52f5462381cdbf629932b4d8', '634c27b4a6e29b84fd7ba5b6f1c0db92') THEN RAISE EXCEPTION 'ga_ws_scrap_action 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_cancel(uuid,text)');
  IF v IS NULL OR v NOT IN ('ef5a8cbad15e6437d06654ba6818d572', '8a208fe7e70fa885d39ea82dfbefe608') THEN RAISE EXCEPTION 'ga_ws_transfer_cancel 不是原版也不是 104 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

-- 還原 9 個既有函式為原版（原版 = 套用 104 前 DEV 的定義）
DROP FUNCTION IF EXISTS public.ga_ws_transfer_create(text, uuid, uuid, text, text, text, uuid, uuid, uuid);
CREATE OR REPLACE FUNCTION public.ga_ws_transfer_create(p_type text, p_asset_id uuid, p_to_store_id uuid, p_reason text, p_note text DEFAULT NULL::text)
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
  v_from uuid;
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
  v_a := ga_ws_lock_asset(p_type, p_asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  v_status := v_a->>'status';
  IF (p_type = 'EQUIPMENT' AND v_status = 'SCRAPPED') OR (p_type = 'FACILITY' AND v_status = 'RETIRED') OR (v_a->>'qr_revoked_at') IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '已報廢或已作廢 QR 的資產不能轉移，請先恢復使用');
  END IF;
  v_from := (v_a->>'store_id')::uuid;
  IF p_to_store_id IS NULL OR NOT ga_is_store_active(p_to_store_id) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市'); END IF;
  IF p_to_store_id = v_from THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入門市與目前所屬門市相同'); END IF;
  IF EXISTS (SELECT 1 FROM ga_asset_transfers WHERE asset_type = p_type AND asset_id = p_asset_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_TRANSFER', 'error', '這項資產已有進行中的轉移單');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_asset_id);
  v_no := 'AT' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('ga_asset_transfer_no_seq')::text, 4, '0');
  INSERT INTO ga_asset_transfers (id, transfer_no, asset_type, asset_id, asset_name, asset_code, from_store_id, to_store_id, reason, note,
                                  open_request_count, requested_by, requested_by_name)
  VALUES (v_id, v_no, p_type, p_asset_id, v_a->>'name', v_a->>'code', v_from, p_to_store_id, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid));
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, note,
                               open_request_count, actor_id, actor_name)
  VALUES (p_type, p_asset_id, v_a->>'name', v_a->>'code', 'TRANSFER_REQUESTED', v_from, p_to_store_id, v_id, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object(
    'id', v_id, 'transfer_no', v_no, 'status', 'PENDING_HANDOVER', 'open_count', (v_counts->>'open_count')::integer));
END;
$function$;
CREATE OR REPLACE FUNCTION public.ga_ws_transfer_confirm_handover(p_transfer_id uuid, p_note text DEFAULT NULL::text, p_photos jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  t ga_asset_transfers%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註不可超過 500 字'); END IF;
  SELECT * INTO t FROM ga_asset_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到轉移單'); END IF;
  IF NOT EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND role_type = 'store_manager' AND store_id = t.from_store_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有轉出門市的店長可以確認交出');
  END IF;
  IF t.status <> 'PENDING_HANDOVER' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張轉移單目前不是「待交出」狀態，請重新載入');
  END IF;
  UPDATE ga_asset_transfers SET status = 'PENDING_RECEIVE', handover_by = v_uid, handover_by_name = ga_ws_actor_name(v_uid),
         handover_at = now(), handover_note = v_note, updated_at = now() WHERE id = p_transfer_id;
  PERFORM ga_ws_transfer_add_photos(p_transfer_id, 'HANDOVER', p_photos);
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, note, actor_id, actor_name)
  VALUES (t.asset_type, t.asset_id, t.asset_name, t.asset_code, 'TRANSFER_HANDED_OVER', t.from_store_id, t.to_store_id, t.id, v_note, v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'PENDING_RECEIVE'));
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
  v_counts jsonb;
  v_event uuid;
  v_moved jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註不可超過 500 字'); END IF;
  SELECT * INTO t FROM ga_asset_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到轉移單'); END IF;
  IF NOT EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND role_type = 'store_manager' AND store_id = t.to_store_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有轉入門市的店長可以確認收到');
  END IF;
  IF t.status <> 'PENDING_RECEIVE' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張轉移單目前不是「待收到」狀態（A 店還沒確認交出，或已處理過），請重新載入');
  END IF;
  v_a := ga_ws_lock_asset(t.asset_type, t.asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產已被刪除，請通知總務取消轉移單');
  END IF;
  IF (v_a->>'store_id')::uuid <> t.from_store_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產的所屬門市已被更正，請通知總務取消並重新發起');
  END IF;
  IF NOT ga_is_store_active(t.to_store_id) THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '轉入門市已停用'); END IF;
  IF (v_a->>'qr_revoked_at') IS NOT NULL OR (t.asset_type = 'EQUIPMENT' AND v_a->>'status' = 'SCRAPPED') OR (t.asset_type = 'FACILITY' AND v_a->>'status' = 'RETIRED') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產已報廢／作廢，不能再轉移，請通知總務取消轉移單');
  END IF;
  v_counts := ga_ws_open_order_count(t.asset_type, t.asset_id);
  IF t.asset_type = 'EQUIPMENT' THEN UPDATE ga_equipment SET store_id = t.to_store_id WHERE id = t.asset_id;
  ELSE UPDATE ga_facilities SET store_id = t.to_store_id WHERE id = t.asset_id; END IF;
  UPDATE ga_asset_transfers SET status = 'COMPLETED', received_by = v_uid, received_by_name = ga_ws_actor_name(v_uid),
         received_at = now(), receive_note = v_note, updated_at = now() WHERE id = p_transfer_id;
  PERFORM ga_ws_transfer_add_photos(p_transfer_id, 'RECEIVE', p_photos);
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, note, open_request_count, actor_id, actor_name)
  VALUES (t.asset_type, t.asset_id, t.asset_name, t.asset_code, 'STORE_TRANSFER', t.from_store_id, t.to_store_id, t.id, t.reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid))
  RETURNING id INTO v_event;
  -- 第 4 批 G27（D20、D21）：同一交易內把這項資產的「維修類未結案需求單及其工單」一起轉到新門市（其他類型不搬、舊式工單只列清單）。
  v_moved := ga_ws_asset_move_open_requests(t.asset_type, t.asset_id, t.from_store_id, t.to_store_id, t.id, v_event, v_uid, 'TRANSFER');
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'COMPLETED', 'to_store_id', t.to_store_id,
    'moved_request_count', (v_moved->>'moved_request_count')::integer, 'unlinked_work_order_count', (v_moved->>'unlinked_work_order_count')::integer));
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
  IF p_type NOT IN ('EQUIPMENT', 'FACILITY') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', CASE p_type WHEN 'EQUIPMENT' THEN '沒有設備管理權限' ELSE '沒有設施管理權限' END);
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入更正原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '更正原因不可超過 200 字'); END IF;
  v_a := ga_ws_lock_asset(p_type, p_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  IF p_expected_updated_at IS NOT NULL AND (v_a->>'updated_at')::timestamptz IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這筆資料已被其他人修改，請重新載入後再操作');
  END IF;
  v_from := (v_a->>'store_id')::uuid;
  IF p_to_store_id IS NULL OR NOT ga_is_store_active(p_to_store_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市');
  END IF;
  IF p_to_store_id = v_from THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '新門市與目前所屬門市相同'); END IF;
  IF EXISTS (SELECT 1 FROM ga_asset_transfers WHERE asset_type = p_type AND asset_id = p_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這項資產有進行中的轉移單，請先完成或取消轉移單');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_id);

  IF p_type = 'EQUIPMENT' THEN
    UPDATE ga_equipment SET store_id = p_to_store_id WHERE id = p_id RETURNING updated_at INTO v_updated;
  ELSE
    UPDATE ga_facilities SET store_id = p_to_store_id WHERE id = p_id RETURNING updated_at INTO v_updated;
  END IF;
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
  IF p_type NOT IN ('EQUIPMENT', 'FACILITY') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤'); END IF;
  IF NOT (has_permission(v_uid, ga_ws_asset_manage_code(p_type)) OR has_permission(v_uid, ga_ws_asset_view_code(p_type))) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有查看權限');
  END IF;
  IF p_type = 'EQUIPMENT' THEN SELECT store_id INTO v_store FROM public.ga_equipment WHERE id = p_id AND deleted_at IS NULL;
  ELSE SELECT store_id INTO v_store FROM public.ga_facilities WHERE id = p_id AND deleted_at IS NULL; END IF;
  IF v_store IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  WITH o AS (
    SELECT sr.id, sr.request_no, sr.title, sr.main_status, sr.request_type, sr.maintenance_request_id
      FROM public.ga_service_requests sr
     WHERE sr.deleted_at IS NULL AND sr.main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED') AND sr.store_id = v_store
       AND ((p_type = 'EQUIPMENT' AND sr.equipment_id = p_id) OR (p_type = 'FACILITY' AND sr.facility_id = p_id))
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
             'store_code', s.store_code, 'store_name', COALESCE(NULLIF(s.short_name, ''), s.store_name), 'brand', e.brand, 'model', e.model) AS x
      FROM ga_equipment e JOIN stores s ON s.id = e.store_id
     WHERE e.deleted_at IS NULL AND e.status = 'ACTIVE'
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

CREATE OR REPLACE FUNCTION public.ga_ws_scrap_save(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_payload->>'reason', '')), '');
  v_method text := NULLIF(btrim(COALESCE(p_payload->>'disposal_method', '')), '');
  v_eq uuid;
  v_repl uuid;
  v_req uuid;
  v_problem text;
  o ga_equipment_scrap_orders%ROWTYPE;
  e record;
  v_no text;
  v_id uuid := gen_random_uuid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資料格式錯誤'); END IF;
  BEGIN
    v_eq := NULLIF(p_payload->>'equipment_id', '')::uuid;
    v_repl := NULLIF(p_payload->>'replacement_equipment_id', '')::uuid;
    v_req := NULLIF(p_payload->>'request_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '設備、取代設備或需求單的格式錯誤');
  END;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請填寫報廢原因'); END IF;
  IF char_length(v_reason) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '報廢原因不可超過 500 字'); END IF;
  IF v_method IS NULL OR v_method NOT IN ('DISCARD', 'RECYCLE', 'SELL', 'DONATE', 'RETURN_VENDOR') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇處置方式');
  END IF;
  IF v_repl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ga_equipment WHERE id = v_repl AND deleted_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到取代的新設備');
  END IF;
  IF v_req IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ga_service_requests WHERE id = v_req AND deleted_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到相關需求單');
  END IF;

  IF p_id IS NULL THEN
    IF v_eq IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇要報廢的設備'); END IF;
    IF v_repl IS NOT NULL AND v_repl = v_eq THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取代的新設備不可以是同一台'); END IF;
    SELECT id, name, asset_code, store_id INTO e FROM ga_equipment WHERE id = v_eq FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到這台設備'); END IF;
    v_problem := ga_scrap_equipment_problem(v_eq, NULL);
    IF v_problem IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', CASE WHEN v_problem LIKE '%進行中的報廢單%' THEN 'ALREADY_OPEN' ELSE 'EQUIPMENT_NOT_ELIGIBLE' END, 'error', v_problem);
    END IF;
    v_no := 'ES' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('ga_equipment_scrap_no_seq')::text, 4, '0');
    BEGIN
      INSERT INTO ga_equipment_scrap_orders (id, scrap_no, equipment_id, equipment_name, equipment_code, store_id, reason, disposal_method, replacement_equipment_id, request_id, created_by, created_by_name)
      VALUES (v_id, v_no, v_eq, e.name, e.asset_code, e.store_id, v_reason, v_method, v_repl, v_req, v_uid, ga_ws_actor_name(v_uid));
    EXCEPTION WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ALREADY_OPEN', 'error', '這台設備已經有進行中的報廢單');
    END;
    PERFORM ga_scrap_event(v_id, 'CREATED', NULL, 'DRAFT', v_uid, v_reason, jsonb_build_object('disposal_method', v_method, 'equipment_id', v_eq));
    SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = v_id;
    RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at));
  END IF;

  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到報廢單'); END IF;
  IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單已被其他人處理過，請重新載入');
  END IF;
  IF o.status <> 'DRAFT' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '只有草稿（含被駁回退回的單）可以修改，請重新載入'); END IF;
  v_eq := COALESCE(v_eq, o.equipment_id);
  IF v_repl IS NOT NULL AND v_repl = v_eq THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取代的新設備不可以是同一台'); END IF;
  IF v_eq <> o.equipment_id THEN
    SELECT id, name, asset_code, store_id INTO e FROM ga_equipment WHERE id = v_eq FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到這台設備'); END IF;
    v_problem := ga_scrap_equipment_problem(v_eq, p_id);
    IF v_problem IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', CASE WHEN v_problem LIKE '%進行中的報廢單%' THEN 'ALREADY_OPEN' ELSE 'EQUIPMENT_NOT_ELIGIBLE' END, 'error', v_problem);
    END IF;
    BEGIN
      UPDATE ga_equipment_scrap_orders SET equipment_id = v_eq, equipment_name = e.name, equipment_code = e.asset_code, store_id = e.store_id WHERE id = p_id;
    EXCEPTION WHEN unique_violation THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ALREADY_OPEN', 'error', '這台設備已經有進行中的報廢單');
    END;
  END IF;
  UPDATE ga_equipment_scrap_orders SET reason = v_reason, disposal_method = v_method, replacement_equipment_id = v_repl, request_id = v_req WHERE id = p_id;
  PERFORM ga_scrap_event(p_id, 'UPDATED', 'DRAFT', 'DRAFT', v_uid, v_reason, jsonb_build_object('disposal_method', v_method, 'equipment_id', v_eq));
  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_scrap_action(p_id uuid, p_action text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_note text DEFAULT NULL::text, p_photos jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  o ga_equipment_scrap_orders%ROWTYPE;
  e record;
  v_member boolean;
  v_manage boolean;
  v_has_mgr boolean;
  v_prefix text;
  v_n integer;
  p jsonb;
  v_problem text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_action NOT IN ('submit', 'cancel', 'approve', 'reject', 'report_disposal') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '動作錯誤'); END IF;
  IF char_length(COALESCE(v_note, '')) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '原因或備註不可超過 500 字'); END IF;
  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到報廢單'); END IF;
  v_manage := has_permission(v_uid, 'general_affairs.equipment.manage');

  -- 權限（先判斷，再判斷版本與狀態，避免沒權限的人從錯誤訊息探到單的狀態）
  IF p_action IN ('submit', 'cancel') AND NOT v_manage THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  IF p_action IN ('approve', 'reject') THEN
    IF NOT has_permission(v_uid, 'general_affairs.equipment_scrap.approve') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備報廢確認權限'); END IF;
    IF o.created_by = v_uid OR o.submitted_by = v_uid THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'SELF_APPROVAL', 'error', '您是這張單的提出人或最後送出的人，不能自己確認或駁回，請由其他持有「設備報廢確認」權限的人處理');
    END IF;
  END IF;
  IF p_action = 'report_disposal' THEN
    v_member := EXISTS (SELECT 1 FROM store_managers WHERE user_id = v_uid AND store_id = o.store_id);
    IF NOT (v_member OR v_manage) THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有該門市店長或總務可以回報已處理'); END IF;
  END IF;

  IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單已被其他人處理過，請重新載入');
  END IF;

  IF p_action = 'submit' THEN
    IF o.status <> 'DRAFT' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是草稿，請重新載入'); END IF;
    v_problem := ga_scrap_equipment_problem(o.equipment_id, o.id);
    IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_NOT_ELIGIBLE', 'error', v_problem); END IF;
    UPDATE ga_equipment_scrap_orders SET status = 'PENDING_APPROVAL', submitted_by = v_uid, submitted_at = now() WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'SUBMITTED', 'DRAFT', 'PENDING_APPROVAL', v_uid, v_note);

  ELSIF p_action = 'cancel' THEN
    IF o.status NOT IN ('DRAFT', 'PENDING_APPROVAL') THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單已經不能撤回，請重新載入'); END IF;
    IF o.status = 'PENDING_APPROVAL' AND v_note IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '撤回已送出的單必須填寫原因'); END IF;
    UPDATE ga_equipment_scrap_orders SET status = 'CANCELED', canceled_by = v_uid, canceled_by_name = ga_ws_actor_name(v_uid), canceled_at = now(), canceled_reason = v_note WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'WITHDRAWN', o.status, 'CANCELED', v_uid, v_note);

  ELSIF p_action = 'reject' THEN
    IF o.status <> 'PENDING_APPROVAL' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是「待確認」，請重新載入'); END IF;
    IF v_note IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '駁回必須填寫原因'); END IF;
    UPDATE ga_equipment_scrap_orders SET status = 'DRAFT', last_reject_by = v_uid, last_reject_by_name = ga_ws_actor_name(v_uid), last_reject_at = now(), last_reject_reason = v_note, submitted_by = NULL, submitted_at = NULL WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'REJECTED', 'PENDING_APPROVAL', 'DRAFT', v_uid, v_note);

  ELSIF p_action = 'approve' THEN
    IF o.status <> 'PENDING_APPROVAL' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是「待確認」，請重新載入'); END IF;
    SELECT id, status, deleted_at INTO e FROM ga_equipment WHERE id = o.equipment_id FOR UPDATE;
    IF NOT FOUND OR e.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_NOT_ELIGIBLE', 'error', '找不到這台設備（可能已被刪除），無法確認報廢'); END IF;
    IF e.status = 'SCRAPPED' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_NOT_ELIGIBLE', 'error', '這台設備已經是報廢狀態'); END IF;
    SELECT transfer_no INTO v_problem FROM ga_asset_transfers WHERE asset_type = 'EQUIPMENT' AND asset_id = o.equipment_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') LIMIT 1;
    IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_TRANSFER', 'error', format('這台設備有進行中的轉移單 %s，請先取消轉移單', v_problem)); END IF;
    BEGIN
      PERFORM set_config('app.ga_scrap_confirm', 'on', true);
      UPDATE ga_equipment SET status = 'SCRAPPED', updated_by = v_uid WHERE id = o.equipment_id;
      PERFORM set_config('app.ga_scrap_confirm', '', true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.ga_scrap_confirm', '', true);
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'EQUIPMENT_UPDATE_BLOCKED',
        'error', '設備所屬分類或門市已停用，或資料不符規則，請先處理後再確認（' || SQLERRM || '）');
    END;
    UPDATE ga_equipment_scrap_orders SET status = 'WAITING_DISPOSAL', approved_by = v_uid, approved_by_name = ga_ws_actor_name(v_uid), approved_at = now(), approved_note = v_note WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'APPROVED', 'PENDING_APPROVAL', 'WAITING_DISPOSAL', v_uid, v_note, jsonb_build_object('equipment_id', o.equipment_id));

  ELSIF p_action = 'report_disposal' THEN
    IF o.status <> 'WAITING_DISPOSAL' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張單目前不是「待門市處理」，請重新載入'); END IF;
    IF p_photos IS NULL OR jsonb_typeof(p_photos) <> 'array' OR jsonb_array_length(p_photos) = 0 THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請至少上傳 1 張處理照片');
    END IF;
    IF jsonb_array_length(p_photos) > 3 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '處理照片最多 3 張'); END IF;
    v_prefix := 'equipment-scraps/' || o.id::text || '/disposal/';
    FOR p IN SELECT * FROM jsonb_array_elements(p_photos) LOOP
      IF left(COALESCE(p->>'path', ''), length(v_prefix)) <> v_prefix THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '照片路徑不屬於這張報廢單'); END IF;
      IF NOT EXISTS (SELECT 1 FROM storage.objects so WHERE so.bucket_id = 'general-affairs-attachments' AND so.name = p->>'path') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '照片尚未上傳完成，請重新上傳'); END IF;
      IF COALESCE(p->>'content_type', '') NOT LIKE 'image/%' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '只收圖片'); END IF;
    END LOOP;
    FOR p IN SELECT * FROM jsonb_array_elements(p_photos) LOOP
      INSERT INTO ga_equipment_scrap_photos (order_id, step, storage_path, file_name, content_type, size_bytes, uploaded_by)
      VALUES (o.id, 'DISPOSAL', p->>'path', left(COALESCE(NULLIF(btrim(p->>'file_name'), ''), 'photo'), 200), lower(p->>'content_type'), COALESCE(NULLIF(p->>'size_bytes', '')::bigint, 1), v_uid);
    END LOOP;
    v_has_mgr := EXISTS (SELECT 1 FROM store_managers WHERE store_id = o.store_id);
    UPDATE ga_equipment_scrap_orders
       SET status = 'CLOSED', disposed_by = v_uid, disposed_by_name = ga_ws_actor_name(v_uid), disposed_at = now(), disposed_note = v_note,
           disposed_by_proxy = NOT v_member, closed_at = now()
     WHERE id = p_id;
    PERFORM ga_scrap_event(p_id, 'DISPOSAL_REPORTED', 'WAITING_DISPOSAL', 'CLOSED', v_uid, v_note, jsonb_build_object('proxy', NOT v_member, 'photo_count', jsonb_array_length(p_photos), 'store_has_managers', v_has_mgr));
    PERFORM ga_scrap_event(p_id, 'CLOSED', 'WAITING_DISPOSAL', 'CLOSED', v_uid, NULL);
  END IF;

  SELECT * INTO o FROM ga_equipment_scrap_orders WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'scrap_no', o.scrap_no, 'status', o.status, 'updated_at', o.updated_at, 'disposed_by_proxy', o.disposed_by_proxy));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_transfer_cancel(p_transfer_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  t ga_asset_transfers%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入取消原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取消原因不可超過 200 字'); END IF;
  SELECT * INTO t FROM ga_asset_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到轉移單'); END IF;
  IF NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有取消轉移單的權限');
  END IF;
  IF t.status NOT IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這張轉移單已完成或已取消，請重新載入');
  END IF;
  UPDATE ga_asset_transfers SET status = 'CANCELLED', cancelled_by = v_uid, cancelled_by_name = ga_ws_actor_name(v_uid),
         cancelled_at = now(), cancel_reason = v_reason, updated_at = now() WHERE id = p_transfer_id;
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, actor_id, actor_name)
  VALUES (t.asset_type, t.asset_id, t.asset_name, t.asset_code, 'TRANSFER_CANCELLED', t.from_store_id, t.to_store_id, t.id, v_reason, v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'CANCELLED'));
END;
$function$;

REVOKE ALL ON FUNCTION public.ga_ws_transfer_create(text, uuid, uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ga_ws_transfer_cancel(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_cancel(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_create(text, uuid, uuid, text, text) TO authenticated;

DROP FUNCTION IF EXISTS public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_equipment_place_label(uuid);
DROP FUNCTION IF EXISTS public.ga_place_label(text, uuid, uuid, uuid, uuid);

-- 還原 99 的擋板
CREATE OR REPLACE FUNCTION public.ga_hq_equipment_unsupported() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $fn$
BEGIN
  IF TG_TABLE_NAME = 'ga_asset_transfers' AND NEW.from_store_id IS NULL THEN
    RAISE EXCEPTION 'HQ_EQUIPMENT_UNSUPPORTED: 總部或倉庫的設備目前不能開門市轉移單，請改用人員設備交接或盤點異動';
  ELSIF TG_TABLE_NAME = 'ga_equipment_scrap_orders' AND NEW.store_id IS NULL THEN
    RAISE EXCEPTION 'HQ_EQUIPMENT_UNSUPPORTED: 總部或倉庫的設備目前還不能開報廢單';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ga_asset_transfers_hq_unsupported ON public.ga_asset_transfers;
CREATE TRIGGER trg_ga_asset_transfers_hq_unsupported BEFORE INSERT ON public.ga_asset_transfers FOR EACH ROW EXECUTE FUNCTION public.ga_hq_equipment_unsupported();
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_orders_hq_unsupported ON public.ga_equipment_scrap_orders;
CREATE TRIGGER trg_ga_equipment_scrap_orders_hq_unsupported BEFORE INSERT ON public.ga_equipment_scrap_orders FOR EACH ROW EXECUTE FUNCTION public.ga_hq_equipment_unsupported();

-- 還原報廢單與轉移單欄位
ALTER TABLE public.ga_equipment_scrap_orders DROP CONSTRAINT IF EXISTS ga_scrap_orders_source_len;
ALTER TABLE public.ga_equipment_scrap_orders DROP COLUMN IF EXISTS place_label;
ALTER TABLE public.ga_equipment_scrap_orders DROP COLUMN IF EXISTS source_type;
ALTER TABLE public.ga_equipment_scrap_orders DROP COLUMN IF EXISTS source_id;
ALTER TABLE public.ga_equipment_scrap_orders ALTER COLUMN store_id SET NOT NULL;

ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_facility_store_only;
ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_to_shape;
ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_from_shape;
ALTER TABLE public.ga_asset_transfers DROP CONSTRAINT IF EXISTS ga_asset_transfers_kinds_check;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS from_kind;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS from_department_id;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS from_location_id;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS from_place;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS to_kind;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS to_department_id;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS to_location_id;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS to_custodian_id;
ALTER TABLE public.ga_asset_transfers DROP COLUMN IF EXISTS to_place;
ALTER TABLE public.ga_asset_transfers ALTER COLUMN from_store_id SET NOT NULL;
ALTER TABLE public.ga_asset_transfers ALTER COLUMN to_store_id SET NOT NULL;

DO $$
DECLARE v_name text; v_def text;
BEGIN
  SELECT conname, pg_get_constraintdef(oid) INTO v_name, v_def FROM pg_constraint
   WHERE conrelid = 'public.ga_asset_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%PLACE_TRANSFER%' LIMIT 1;
  IF v_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.ga_asset_events DROP CONSTRAINT %I', v_name);
    EXECUTE 'ALTER TABLE public.ga_asset_events ADD CONSTRAINT ga_asset_events_event_type_check ' || replace(v_def, ', ''PLACE_TRANSFER''::text', '');
  END IF;
END $$;
ALTER TABLE public.ga_asset_events DROP COLUMN IF EXISTS from_place;
ALTER TABLE public.ga_asset_events DROP COLUMN IF EXISTS to_place;

NOTIFY pgrst, 'reload schema';
COMMIT;
