-- 還原 20261205120000_ga_stocktake_followup.sql：換回盤點核准與預設處理方式的原版函式、移除補建卡待辦函式與資料表、事件類型檢查換回舊版。
-- 已有補建卡待辦資料或 CARD_TODO_* 事件時中止、不刪任何資料；核准時已建立的報廢單草稿不會被還原（那是報廢單的資料，請到報廢單處理）。
-- 注意：還原後盤虧設備的預設處理方式變回「待查」。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE v_n bigint; v_md text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v_md FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_stocktake_transition(uuid,text,text,boolean)');
  IF v_md IS NULL OR v_md NOT IN ('7b0144ca86f85b0db245baa3a0f1de3f', 'd4d0e1146f976bedac5f74bf257c7981') THEN RAISE EXCEPTION 'ga_ws_stocktake_transition 不是原版也不是 106 版（目前 md5 = %），可能已被後續補丁修改，還原已中止、未做任何修改', v_md; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v_md FROM pg_proc WHERE oid = to_regprocedure('public.ga_stocktake_default_disposition(text,boolean,text[])');
  IF v_md IS NULL OR v_md NOT IN ('c24337f86659c9f14b7afa35a3d8f3b0', '075745a307798afc5821621047a4b566') THEN RAISE EXCEPTION 'ga_stocktake_default_disposition 不是原版也不是 106 版（目前 md5 = %），可能已被後續補丁修改，還原已中止、未做任何修改', v_md; END IF;
  IF to_regclass('public.ga_stocktake_card_todos') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.ga_stocktake_card_todos' INTO v_n;
    IF v_n > 0 THEN RAISE EXCEPTION '已有補建卡待辦資料，不能還原（還原會刪除這些資料），已中止、未做任何修改'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ga_stocktake_events WHERE event_type IN ('CARD_TODO_DONE', 'CARD_TODO_CANCELED')) THEN
    RAISE EXCEPTION '已有補建卡待辦的事件紀錄，不能還原，已中止、未做任何修改';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_card_todo_complete(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_card_todo_cancel(uuid, text);
DROP TABLE IF EXISTS public.ga_stocktake_card_todos;
DO $$
DECLARE v_name text;
BEGIN
  SELECT conname INTO v_name FROM pg_constraint WHERE conrelid = 'public.ga_stocktake_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%CARD_TODO_DONE%';
  IF v_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.ga_stocktake_events DROP CONSTRAINT %I', v_name);
    ALTER TABLE public.ga_stocktake_events ADD CONSTRAINT ga_stocktake_events_event_type_check
      CHECK (event_type IN ('CREATED', 'UNIT_DONE', 'UNIT_REOPENED', 'RECOUNT_STARTED', 'REOPENED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELED', 'ITEM_APPLIED', 'SURPLUS_ADDED'));
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public.ga_stocktake_default_disposition(p_kind text, p_has_equipment boolean, p_tags text[]) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT CASE
    WHEN p_tags && ARRAY['UNCOUNTED'] THEN 'NONE'
    WHEN p_kind = 'QUANTITY' THEN CASE WHEN cardinality(p_tags) > 0 THEN 'ADJUST_QTY' ELSE 'NONE' END
    WHEN p_kind = 'SURPLUS' THEN CASE WHEN p_has_equipment THEN 'NONE' ELSE 'ADD_CARD' END
    WHEN p_tags && ARRAY['MISSING'] THEN 'INVESTIGATE'
    WHEN p_tags && ARRAY['MISMATCH', 'IDLE', 'DAMAGED'] THEN 'UPDATE_RECORD'
    ELSE 'NONE'
  END
$fn$;

CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_transition(p_plan_id uuid, p_action text, p_note text DEFAULT NULL, p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_actor text;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  pl public.ga_stocktake_plans%ROWTYPE;
  v_to text;
  v_open integer;
  v_unit_open integer;
  i public.ga_stocktake_items%ROWTYPE;
  e public.ga_equipment%ROWTYPE;
  v_tags text[];
  v_disp text;
  v_final_qty numeric;
  v_delta numeric;
  v_live numeric;
  v_err jsonb;
  v_tx record;
  v_applied integer := 0;
  v_adjusted integer := 0;
  v_follow_scrap integer := 0;
  v_follow_invest integer := 0;
  v_follow_card integer := 0;
  v_new_status text;
  v_before jsonb;
  v_after jsonb;
  v_need_stock boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  v_actor := ga_ws_actor_name(v_uid);
  SELECT * INTO pl FROM public.ga_stocktake_plans WHERE id = p_plan_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到盤點計畫'; END IF;
  IF char_length(COALESCE(v_note, '')) > 300 THEN RAISE EXCEPTION 'BAD_REQUEST: 說明請在 300 字內'; END IF;

  IF p_action IN ('start_recount', 'reopen', 'submit', 'cancel') AND NOT has_permission(v_uid, 'general_affairs.stocktake.manage') THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: 沒有盤點管理權限';
  END IF;
  IF p_action IN ('approve', 'reject') AND NOT has_permission(v_uid, 'general_affairs.stocktake.approve') THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: 沒有核准盤點的權限';
  END IF;

  IF p_action = 'start_recount' THEN
    IF pl.status <> 'COUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有初盤中的盤點可以結束初盤'; END IF;
    SELECT count(*) INTO v_open FROM public.ga_stocktake_items i2 WHERE i2.plan_id = pl.id AND i2.item_kind <> 'SURPLUS'
      AND ((i2.item_kind = 'QUANTITY' AND i2.counted_qty IS NULL) OR (i2.item_kind = 'EQUIPMENT' AND i2.count_result IS NULL));
    SELECT count(*) INTO v_unit_open FROM public.ga_stocktake_units WHERE plan_id = pl.id AND count_done_at IS NULL;
    IF (v_open > 0 OR v_unit_open > 0) AND NOT p_force THEN
      RAISE EXCEPTION 'UNCOUNTED_ITEMS: 還有 % 個單位沒回報完成、% 項沒有盤；確定要結束初盤請勾選「仍要結束」', v_unit_open, v_open;
    END IF;
    UPDATE public.ga_stocktake_plans SET status = 'RECOUNTING', recount_started_at = now(), updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note, payload)
    VALUES (pl.id, 'RECOUNT_STARTED', 'COUNTING', 'RECOUNTING', v_uid, v_actor, v_note, jsonb_build_object('uncounted', v_open, 'units_open', v_unit_open));
    v_to := 'RECOUNTING';
  ELSIF p_action = 'reopen' THEN
    IF pl.status <> 'RECOUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有複盤中的盤點可以退回初盤'; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'COUNTING', updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note) VALUES (pl.id, 'REOPENED', 'RECOUNTING', 'COUNTING', v_uid, v_actor, v_note);
    v_to := 'COUNTING';
  ELSIF p_action = 'submit' THEN
    IF pl.status <> 'RECOUNTING' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有複盤中的盤點可以送審'; END IF;
    SELECT count(*) INTO v_open FROM public.ga_stocktake_items i2 WHERE i2.plan_id = pl.id AND i2.item_kind <> 'SURPLUS'
      AND ((i2.item_kind = 'QUANTITY' AND COALESCE(i2.recount_qty, i2.counted_qty) IS NULL) OR (i2.item_kind = 'EQUIPMENT' AND COALESCE(i2.recount_result, i2.count_result) IS NULL));
    IF v_open > 0 AND NOT p_force THEN RAISE EXCEPTION 'UNCOUNTED_ITEMS: 還有 % 項沒有盤點結果；未盤的項目送審後不會做任何處理，確定要送審請勾選「仍要送審」', v_open; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'PENDING_APPROVAL', submitted_by_name = v_actor, submitted_at = now(), updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note, payload)
    VALUES (pl.id, 'SUBMITTED', 'RECOUNTING', 'PENDING_APPROVAL', v_uid, v_actor, v_note, jsonb_build_object('uncounted', v_open));
    v_to := 'PENDING_APPROVAL';
  ELSIF p_action = 'reject' THEN
    IF pl.status <> 'PENDING_APPROVAL' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有待核准的盤點可以駁回'; END IF;
    IF v_note IS NULL THEN RAISE EXCEPTION 'BAD_REQUEST: 駁回請填原因'; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'RECOUNTING', last_reject_by_name = v_actor, last_reject_at = now(), last_reject_reason = v_note, updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note) VALUES (pl.id, 'REJECTED', 'PENDING_APPROVAL', 'RECOUNTING', v_uid, v_actor, v_note);
    v_to := 'RECOUNTING';
  ELSIF p_action = 'cancel' THEN
    IF pl.status NOT IN ('COUNTING', 'RECOUNTING', 'PENDING_APPROVAL') THEN RAISE EXCEPTION 'STATE_CONFLICT: 這份盤點已經結案或取消'; END IF;
    IF v_note IS NULL THEN RAISE EXCEPTION 'BAD_REQUEST: 取消請填原因'; END IF;
    UPDATE public.ga_stocktake_plans SET status = 'CANCELED', canceled_by_name = v_actor, canceled_at = now(), canceled_reason = v_note, updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note) VALUES (pl.id, 'CANCELED', pl.status, 'CANCELED', v_uid, v_actor, v_note);
    v_to := 'CANCELED';
  ELSIF p_action = 'approve' THEN
    IF pl.status <> 'PENDING_APPROVAL' THEN RAISE EXCEPTION 'STATE_CONFLICT: 只有待核准的盤點可以核准'; END IF;
    -- 有數量品項要調整庫存時，核准人要有庫存交易管理與料件查看（沿用既有庫存過帳規則）。
    SELECT EXISTS (SELECT 1 FROM public.ga_stocktake_items x WHERE x.plan_id = pl.id AND x.item_kind = 'QUANTITY'
      AND COALESCE(x.disposition, public.ga_stocktake_default_disposition(x.item_kind, x.equipment_id IS NOT NULL, public.ga_stocktake_item_tags(x))) = 'ADJUST_QTY') INTO v_need_stock;
    IF v_need_stock AND NOT (has_permission(v_uid, 'general_affairs.inventory_transaction.manage')
        AND (has_permission(v_uid, 'general_affairs.part.view') OR has_permission(v_uid, 'general_affairs.part.manage'))) THEN
      RAISE EXCEPTION 'NO_STOCK_PERMISSION: 這份盤點有庫存數量要調整，核准人需要「庫存交易管理」與「料件查看」權限，請洽管理員或請有權限的人核准';
    END IF;
    FOR i IN SELECT * FROM public.ga_stocktake_items WHERE plan_id = pl.id ORDER BY created_at, id FOR UPDATE LOOP
      v_tags := public.ga_stocktake_item_tags(i);
      v_disp := COALESCE(i.disposition, public.ga_stocktake_default_disposition(i.item_kind, i.equipment_id IS NOT NULL, v_tags));
      v_before := NULL; v_after := NULL;
      IF v_disp = 'ADJUST_QTY' AND i.item_kind = 'QUANTITY' AND NOT (v_tags && ARRAY['UNCOUNTED']) THEN
        v_final_qty := COALESCE(i.recount_qty, i.counted_qty);
        -- 以核准當下的即時餘額為基準（鎖住該位置＋料件的餘額列），盤點期間有進出貨也不會重複或少算。
        SELECT COALESCE(sum(b.quantity_base), 0) INTO v_live FROM public.ga_inventory_balances b WHERE b.location_id = i.inventory_location_id AND b.part_id = i.part_id;
        PERFORM 1 FROM public.ga_inventory_balances b WHERE b.location_id = i.inventory_location_id AND b.part_id = i.part_id FOR UPDATE;
        v_delta := v_final_qty - v_live;
        IF v_delta <> 0 THEN
          BEGIN
            SELECT * INTO v_tx FROM public.ga_post_inventory_transaction(CASE WHEN v_delta > 0 THEN 'ADJUST_IN' ELSE 'ADJUST_OUT' END, i.inventory_location_id, i.part_id, abs(v_delta), 'BASE',
              '盤點調整 ' || pl.plan_no, pl.name, 'STOCKTAKE', pl.id, 'stocktake:' || i.id::text, now(), jsonb_build_object('stocktake_plan_no', pl.plan_no, 'stocktake_item_id', i.id, 'snapshot_qty', i.system_qty, 'live_qty', v_live));
          EXCEPTION WHEN OTHERS THEN
            v_err := public.ga_inv_map_error(SQLERRM, SQLSTATE);
            RAISE EXCEPTION 'STATE_CONFLICT: 「%」（%）庫存調整失敗：%', i.item_name, COALESCE(i.snap_location, '-'), COALESCE(v_err->>'error', SQLERRM);
          END;
          v_adjusted := v_adjusted + 1;
          v_after := jsonb_build_object('transaction_no', v_tx.transaction_no, 'delta', v_delta, 'balance_after', v_tx.balance_after, 'snapshot_qty', i.system_qty, 'live_qty', v_live);
        END IF;
      ELSIF v_disp = 'UPDATE_RECORD' AND i.item_kind = 'EQUIPMENT' AND i.equipment_id IS NOT NULL AND NOT (v_tags && ARRAY['UNCOUNTED', 'MISSING']) THEN
        SELECT * INTO e FROM public.ga_equipment WHERE id = i.equipment_id AND deleted_at IS NULL FOR UPDATE;
        IF FOUND THEN
          v_before := jsonb_build_object('status', e.status, 'location_detail', e.location_detail);
          v_new_status := e.status;
          IF e.status = 'ACTIVE' AND 'DAMAGED' = ANY (v_tags) THEN v_new_status := 'TEMPORARILY_STOPPED';
          ELSIF e.status = 'ACTIVE' AND 'IDLE' = ANY (v_tags) THEN v_new_status := 'SPARE'; END IF;
          UPDATE public.ga_equipment SET status = v_new_status,
            location_detail = CASE WHEN i.location_mismatch AND i.actual_location_text IS NOT NULL THEN left(i.actual_location_text, 200) ELSE location_detail END,
            updated_by = v_uid
          WHERE id = e.id;
          v_after := jsonb_build_object('status', v_new_status, 'location_detail', CASE WHEN i.location_mismatch AND i.actual_location_text IS NOT NULL THEN left(i.actual_location_text, 200) ELSE e.location_detail END,
                                        'custodian_note', i.actual_custodian_text, 'label_missing', i.label_missing);
        END IF;
      ELSIF v_disp = 'SCRAP' THEN v_follow_scrap := v_follow_scrap + 1;
      ELSIF v_disp = 'INVESTIGATE' THEN v_follow_invest := v_follow_invest + 1;
      ELSIF v_disp = 'ADD_CARD' THEN v_follow_card := v_follow_card + 1;
      END IF;
      UPDATE public.ga_stocktake_items SET applied_at = now(), apply_result = jsonb_build_object('disposition', v_disp, 'tags', to_jsonb(v_tags), 'before', v_before, 'after', v_after), updated_at = now() WHERE id = i.id;
      IF v_disp <> 'NONE' OR cardinality(v_tags) > 0 THEN
        INSERT INTO public.ga_stocktake_events (plan_id, item_id, equipment_id, event_type, actor_id, actor_name, note, payload)
        VALUES (pl.id, i.id, i.equipment_id, 'ITEM_APPLIED', v_uid, v_actor, i.review_note, jsonb_build_object('disposition', v_disp, 'tags', to_jsonb(v_tags), 'item_name', i.item_name, 'before', v_before, 'after', v_after));
        v_applied := v_applied + 1;
      END IF;
    END LOOP;
    UPDATE public.ga_stocktake_plans SET status = 'CLOSED', approved_by_name = v_actor, approved_at = now(), approved_note = v_note, closed_at = now(), updated_at = now() WHERE id = pl.id;
    INSERT INTO public.ga_stocktake_events (plan_id, event_type, from_status, to_status, actor_id, actor_name, note, payload)
    VALUES (pl.id, 'APPROVED', 'PENDING_APPROVAL', 'CLOSED', v_uid, v_actor, v_note,
            jsonb_build_object('items_applied', v_applied, 'stock_adjusted', v_adjusted, 'follow_scrap', v_follow_scrap, 'follow_investigate', v_follow_invest, 'follow_add_card', v_follow_card));
    v_to := 'CLOSED';
  ELSE
    RAISE EXCEPTION 'BAD_REQUEST: 不支援的操作';
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', pl.id, 'status', v_to, 'items_applied', v_applied, 'stock_adjusted', v_adjusted,
    'follow_scrap', v_follow_scrap, 'follow_investigate', v_follow_invest, 'follow_add_card', v_follow_card));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

COMMIT;
