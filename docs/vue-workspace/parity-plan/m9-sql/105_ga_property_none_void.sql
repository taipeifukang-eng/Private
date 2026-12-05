-- M9 正式區補丁 105：判斷改成「不編號」時作廢舊財產編號（DEV 已實跑：supabase/workspace-dev/20261205110000_ga_property_none_void.sql；正式區尚未套用，等使用者同意）。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md 第 10 節第 2 點。
-- 前置：99、100、101 必須已套用。
-- 白話：只替換 ga_ws_property_change_judgement（簽章不變）。改成不編號（NONE）時，已有的財產編號在同一交易內作廢（寫 PROPERTY_NO_VOIDED 事件）並清空編號、流水、子編碼與批次；只限建檔確認前（DRAFT），已確認（CONFIRMED）一律擋、要走異動流程。另把現有「DRAFT 且不編號卻有編號」的件整理掉（作廢並留事件，已確認的不動）。
-- 守衛：函式本文（忽略 CR）md5 必須是 101 套用後的版本（f59e10f31595e8b5ec624fe831203fff）或已是 105 版（b46606ae6719dfdf39dbe20957a6cd39），否則中止、不改任何東西。套用前請先唯讀核對正式區現行 md5（DEV 已確認相同；正式區本次沒有連線）。不動 asset_code 取號、ga_ws_po_receive、ga_ws_po_dispatch。可重複執行。
-- 還原：105_ga_property_none_void.rollback.sql。驗證（唯讀）：105_ga_property_none_void.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE v text;
BEGIN
  IF to_regprocedure('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.ga_property_events_immutable()') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：請先套用 99、100、101';
  END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_ws_property_change_judgement(uuid,text,text,boolean,timestamp with time zone)');
  IF v NOT IN ('f59e10f31595e8b5ec624fe831203fff','b46606ae6719dfdf39dbe20957a6cd39') THEN RAISE EXCEPTION 'ga_ws_property_change_judgement 不是 101 版也不是 105 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ga_ws_property_change_judgement(p_equipment_id uuid, p_new_type text, p_reason text, p_regenerate boolean DEFAULT false, p_expected_updated_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  e ga_equipment%ROWTYPE;
  v_old_no text;
  v_n record;
  v_issue boolean := false;
  v_void boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有財產管理權限'); END IF;
  IF p_new_type NOT IN ('LEDGER', 'CONTROL', 'NONE') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '判斷結果只能是列帳、列管或不編號'); END IF;
  IF v_reason IS NULL OR char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請填寫改判斷原因（200 字內）'); END IF;
  SELECT * INTO e FROM ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到設備'); END IF;
  IF p_expected_updated_at IS NOT NULL AND e.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這件設備已被其他人修改，請重新載入後再儲存');
  END IF;
  IF e.registration_status = 'CONFIRMED' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CONFIRMED_LOCKED', 'error', '這件設備的建檔已確認，不能直接改判斷，請改走異動流程');
  END IF;
  -- 改成不編號（NONE）時，已有的財產編號一定作廢（不論有沒有勾重新產號）；財產目錄不會再出現「不編號卻有編號」的件
  v_void := e.property_no IS NOT NULL AND (p_regenerate OR p_new_type = 'NONE');
  IF e.property_type = p_new_type AND NOT v_void THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '判斷結果沒有變');
  END IF;
  v_old_no := e.property_no;
  v_issue := p_new_type <> 'NONE' AND (e.property_no IS NULL OR p_regenerate);
  IF v_issue AND e.asset_class_code IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'ASSET_CLASS_REQUIRED', 'error', '需要財產編號但沒有資產分類碼，請先選擇資產分類碼');
  END IF;
  IF v_void THEN
    PERFORM set_config('app.ga_property_renumber', 'on', true);
    INSERT INTO ga_property_events (equipment_id, event_type, from_value, voided_property_no, reason, actor_id, actor_name)
    VALUES (e.id, 'PROPERTY_NO_VOIDED', e.property_type, v_old_no, v_reason, v_uid, ga_ws_actor_name(v_uid));
    UPDATE ga_equipment SET property_no = NULL, property_serial = NULL, property_sub = NULL, property_batch_id = NULL WHERE id = e.id;
  END IF;
  IF v_issue THEN
    SELECT * INTO v_n FROM ga_next_property_no('SINGLE', gen_random_uuid(), p_new_type, e.asset_class_code, 1);
    UPDATE ga_equipment SET property_type = p_new_type, property_no = v_n.property_no, property_serial = v_n.property_serial,
           property_sub = v_n.property_sub, property_batch_id = v_n.property_batch_id WHERE id = e.id;
    INSERT INTO ga_property_events (equipment_id, event_type, to_value, new_property_no, reason, actor_id, actor_name)
    VALUES (e.id, 'PROPERTY_NO_ISSUED', p_new_type, v_n.property_no, v_reason, v_uid, ga_ws_actor_name(v_uid));
  ELSE
    UPDATE ga_equipment SET property_type = p_new_type WHERE id = e.id;
  END IF;
  INSERT INTO ga_property_events (equipment_id, event_type, from_value, to_value, reason, voided_property_no, new_property_no, actor_id, actor_name)
  VALUES (e.id, 'JUDGEMENT_CHANGED', e.property_type, p_new_type, v_reason, CASE WHEN v_void THEN v_old_no END,
          CASE WHEN v_issue THEN (SELECT x.property_no FROM ga_equipment x WHERE x.id = e.id) END, v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT to_jsonb(x) FROM (SELECT id, property_type, property_no, asset_class_code, updated_at FROM ga_equipment WHERE id = e.id) x));
END $fn$;

-- 資料整理：建檔確認前（DRAFT）卻是「不編號但有編號」的件，編號一律作廢並留事件（已確認的不動，要走異動流程）。
DO $$
DECLARE r record;
BEGIN
  PERFORM set_config('app.ga_property_renumber', 'on', true);
  FOR r IN SELECT id, property_type, property_no FROM public.ga_equipment WHERE deleted_at IS NULL AND registration_status = 'DRAFT' AND property_type = 'NONE' AND property_no IS NOT NULL LOOP
    INSERT INTO public.ga_property_events (equipment_id, event_type, from_value, voided_property_no, reason)
    VALUES (r.id, 'PROPERTY_NO_VOIDED', r.property_type, r.property_no, '判斷為不編號，財產編號作廢（資料整理）');
    UPDATE public.ga_equipment SET property_no = NULL, property_serial = NULL, property_sub = NULL, property_batch_id = NULL WHERE id = r.id;
  END LOOP;
END $$;
COMMIT;
