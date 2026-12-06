-- M9 正式區補丁 106：盤點後續（盤虧報廢草稿與盤盈補建卡待辦）（DEV 已實跑：supabase/workspace-dev/20261205120000_ga_stocktake_followup.sql；正式區尚未套用，等使用者同意）。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md 第 10 節第 4 點。
-- 前置：102_ga_stocktake.sql 與 104_ga_hq_transfer_scrap.sql 必須已套用（盤點資料表與函式、內部函式 ga_scrap_create_draft）。
-- 白話：
--   1. 盤點核准（ga_ws_stocktake_transition 的 approve）之後：
--      a. 盤虧（判定不在）或處理方式為「轉報廢」的設備，自動呼叫 ga_scrap_create_draft 建立報廢單草稿（一台設備一張，原因帶盤點計畫號與計畫名稱，來源 STOCKTAKE＋計畫 id）。總務到報廢單確認後才送出；已報廢、非使用中或已有進行中報廢單的設備會略過，並把原因記在該項目的套用結果與核准事件。
--      b. 盤盈且清冊外（沒有設備卡）的項目，寫入新表 ga_stocktake_card_todos（補建卡待辦）：計畫、盤點項目、名稱、地點、掃到的資訊、狀態 OPEN／DONE／CANCELLED、完成時連結的設備 id。
--   2. 盤虧設備的預設處理方式由「待查」改為「轉報廢」（ga_stocktake_default_disposition；複盤時仍可改成待查或不處理，明確選了就照選的）。
--   3. 新增兩個使用者函式：ga_ws_stocktake_card_todo_complete（期初建檔建好設備後，把待辦結案並連結設備；要財產管理權限）、ga_ws_stocktake_card_todo_cancel（取消待辦，要填原因；盤點管理或財產管理權限）。盤點事件新增 CARD_TODO_DONE／CARD_TODO_CANCELED 兩種類型。
-- 不動：asset_code 取號、ga_asset_code_sequences、ga_next_equipment_asset_code、ga_ws_po_receive、ga_ws_po_dispatch。
-- 守衛：替換的 2 個既有函式（ga_ws_stocktake_transition、ga_stocktake_default_disposition）本文（忽略 CR）md5 必須是原版或已是 106 版，否則中止、不改任何東西。不改任何資料列。可重複執行。
-- 還原：106_ga_stocktake_followup.rollback.sql（已有補建卡待辦或相關事件時中止，不刪任何資料）。驗證（唯讀）：106_ga_stocktake_followup.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ===================================================================== 0. 前置與守衛
DO $$
DECLARE v text;
BEGIN
  IF to_regclass('public.ga_stocktake_plans') IS NULL OR to_regclass('public.ga_stocktake_items') IS NULL OR to_regclass('public.ga_stocktake_events') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少盤點資料表，請先套用 102_ga_stocktake';
  END IF;
  IF to_regprocedure('public.ga_scrap_create_draft(uuid[],text,uuid,text,uuid,text,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_scrap_create_draft，請先套用 104_ga_hq_transfer_scrap';
  END IF;
  IF to_regprocedure('public.has_permission(uuid,character varying)') IS NULL OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL OR to_regprocedure('public.ga_stocktake_err(text,text)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少權限判斷、操作人名稱或盤點錯誤對應函式';
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_stocktake_transition(uuid,text,text,boolean)');
  IF v IS NULL OR v NOT IN ('7b0144ca86f85b0db245baa3a0f1de3f', 'd4d0e1146f976bedac5f74bf257c7981') THEN RAISE EXCEPTION 'ga_ws_stocktake_transition 不是原版也不是 106 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_stocktake_default_disposition(text,boolean,text[])');
  IF v IS NULL OR v NOT IN ('c24337f86659c9f14b7afa35a3d8f3b0', '075745a307798afc5821621047a4b566') THEN RAISE EXCEPTION 'ga_stocktake_default_disposition 不是原版也不是 106 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

-- ===================================================================== 1. 補建卡待辦資料表
CREATE TABLE IF NOT EXISTS public.ga_stocktake_card_todos (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id            uuid NOT NULL REFERENCES public.ga_stocktake_plans(id) ON DELETE CASCADE,
  item_id            uuid REFERENCES public.ga_stocktake_items(id) ON DELETE SET NULL,
  item_name          text NOT NULL CHECK (btrim(item_name) <> ''),
  place_text         text,
  scan_info          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status             text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE', 'CANCELLED')),
  equipment_id       uuid REFERENCES public.ga_equipment(id) ON DELETE SET NULL,
  done_at            timestamptz,
  done_by            uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  done_by_name       text,
  canceled_at        timestamptz,
  canceled_by        uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  canceled_by_name   text,
  canceled_reason    text CHECK (canceled_reason IS NULL OR char_length(canceled_reason) <= 300),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_stocktake_card_todos_state CHECK (
    (status = 'OPEN' AND done_at IS NULL AND canceled_at IS NULL)
    OR (status = 'DONE' AND done_at IS NOT NULL AND canceled_at IS NULL)
    OR (status = 'CANCELLED' AND canceled_at IS NOT NULL AND canceled_reason IS NOT NULL AND done_at IS NULL))
);
COMMENT ON TABLE public.ga_stocktake_card_todos IS '盤點後續：盤盈（清冊外）項目的補建卡待辦。OPEN 待處理 → DONE（期初建檔建好設備後自動結案，equipment_id 指向新設備）或 CANCELLED（要填原因）';
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_stocktake_card_todos_item ON public.ga_stocktake_card_todos (item_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_stocktake_card_todos_equipment ON public.ga_stocktake_card_todos (equipment_id) WHERE equipment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_card_todos_plan ON public.ga_stocktake_card_todos (plan_id);
CREATE INDEX IF NOT EXISTS idx_ga_stocktake_card_todos_open ON public.ga_stocktake_card_todos (created_at) WHERE status = 'OPEN';
ALTER TABLE public.ga_stocktake_card_todos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_stocktake_card_todos FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_stocktake_card_todos TO service_role;

-- 盤點事件新增兩種類型（找出現行的事件類型檢查，換成含新類型的版本；已含新類型就略過）
DO $$
DECLARE v_name text;
BEGIN
  SELECT conname INTO v_name FROM pg_constraint
   WHERE conrelid = 'public.ga_stocktake_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%SURPLUS_ADDED%' AND pg_get_constraintdef(oid) NOT LIKE '%CARD_TODO_DONE%';
  IF v_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.ga_stocktake_events DROP CONSTRAINT %I', v_name);
    ALTER TABLE public.ga_stocktake_events ADD CONSTRAINT ga_stocktake_events_event_type_check
      CHECK (event_type IN ('CREATED', 'UNIT_DONE', 'UNIT_REOPENED', 'RECOUNT_STARTED', 'REOPENED', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELED', 'ITEM_APPLIED', 'SURPLUS_ADDED', 'CARD_TODO_DONE', 'CARD_TODO_CANCELED'));
  END IF;
END $$;

-- ===================================================================== 2. 盤虧設備的預設處理方式改為「轉報廢」
CREATE OR REPLACE FUNCTION public.ga_stocktake_default_disposition(p_kind text, p_has_equipment boolean, p_tags text[]) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT CASE
    WHEN p_tags && ARRAY['UNCOUNTED'] THEN 'NONE'
    WHEN p_kind = 'QUANTITY' THEN CASE WHEN cardinality(p_tags) > 0 THEN 'ADJUST_QTY' ELSE 'NONE' END
    WHEN p_kind = 'SURPLUS' THEN CASE WHEN p_has_equipment THEN 'NONE' ELSE 'ADD_CARD' END
    WHEN p_tags && ARRAY['MISSING'] THEN 'SCRAP'
    WHEN p_tags && ARRAY['MISMATCH', 'IDLE', 'DAMAGED'] THEN 'UPDATE_RECORD'
    ELSE 'NONE'
  END
$fn$;

-- ===================================================================== 3. 核准：盤虧建報廢單草稿、盤盈補建卡待辦（以 DEV 與 102 現行定義為底，只多了 scrap／card 區塊與回傳欄位）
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
  v_scrap jsonb;
  v_scrap_made integer := 0;
  v_scrap_skip integer := 0;
  v_cards integer := 0;
  v_reason text;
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
      ELSIF v_disp = 'SCRAP' THEN
        v_follow_scrap := v_follow_scrap + 1;
        -- 盤虧（判定不在）或判定報廢的設備：核准後自動建立報廢單草稿（原因帶盤點計畫號），總務確認後才送出。已報廢、非使用中或已有進行中單的設備會略過並記錄原因。
        IF i.equipment_id IS NOT NULL AND i.item_kind IN ('EQUIPMENT', 'SURPLUS') AND NOT (v_tags && ARRAY['UNCOUNTED']) THEN
          v_reason := left('盤點計畫 ' || pl.plan_no || '（' || pl.name || '）' || CASE WHEN 'MISSING' = ANY (v_tags) THEN '盤虧：盤點時找不到這件設備' ELSE '判定報廢' END || COALESCE('；' || i.review_note, ''), 500);
          v_scrap := public.ga_scrap_create_draft(ARRAY[i.equipment_id], v_reason, v_uid, 'STOCKTAKE', pl.id);
          v_scrap_made := v_scrap_made + jsonb_array_length(v_scrap->'created');
          v_scrap_skip := v_scrap_skip + jsonb_array_length(v_scrap->'skipped');
          v_after := jsonb_build_object('scrap_drafts', v_scrap->'created', 'scrap_skipped', v_scrap->'skipped');
        END IF;
      ELSIF v_disp = 'INVESTIGATE' THEN v_follow_invest := v_follow_invest + 1;
      ELSIF v_disp = 'ADD_CARD' THEN
        v_follow_card := v_follow_card + 1;
        -- 盤盈且清冊外（沒有設備）的項目：列為「補建卡待辦」，之後由總務在期初建檔單筆新增建立，建好後待辦自動結案。
        IF i.item_kind = 'SURPLUS' AND i.equipment_id IS NULL THEN
          INSERT INTO public.ga_stocktake_card_todos (plan_id, item_id, item_name, place_text, scan_info)
          VALUES (pl.id, i.id, i.item_name,
                  NULLIF(concat_ws(' / ', (SELECT label FROM public.ga_stocktake_units WHERE id = i.unit_id), i.actual_location_text), ''),
                  jsonb_strip_nulls(jsonb_build_object('brand_model', i.brand_model, 'serial_number', i.serial_number, 'note', i.count_note, 'review_note', i.review_note,
                                                       'counted_by_name', i.counted_by_name, 'counted_at', i.counted_at)))
          ON CONFLICT (item_id) DO NOTHING;
          IF FOUND THEN v_cards := v_cards + 1; v_after := jsonb_build_object('card_todo', true); END IF;
        END IF;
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
            jsonb_build_object('items_applied', v_applied, 'stock_adjusted', v_adjusted, 'follow_scrap', v_follow_scrap, 'follow_investigate', v_follow_invest, 'follow_add_card', v_follow_card,
                               'scrap_drafts', v_scrap_made, 'scrap_skipped', v_scrap_skip, 'card_todos', v_cards));
    v_to := 'CLOSED';
  ELSE
    RAISE EXCEPTION 'BAD_REQUEST: 不支援的操作';
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', pl.id, 'status', v_to, 'items_applied', v_applied, 'stock_adjusted', v_adjusted,
    'follow_scrap', v_follow_scrap, 'follow_investigate', v_follow_invest, 'follow_add_card', v_follow_card,
    'scrap_drafts', v_scrap_made, 'scrap_skipped', v_scrap_skip, 'card_todos', v_cards));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- ===================================================================== 4. 補建卡待辦：結案與取消
-- 結案：期初建檔單筆新增建好設備後呼叫。設備必須是待辦建立之後新建的、尚未連結其他待辦；要財產管理權限（與期初建檔相同）。
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_card_todo_complete(p_todo_id uuid, p_equipment_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_actor text;
  t public.ga_stocktake_card_todos%ROWTYPE;
  e public.ga_equipment%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RAISE EXCEPTION 'PERMISSION_DENIED: 沒有財產管理權限，不能結案補建卡待辦'; END IF;
  v_actor := ga_ws_actor_name(v_uid);
  SELECT * INTO t FROM public.ga_stocktake_card_todos WHERE id = p_todo_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到補建卡待辦'; END IF;
  IF t.status <> 'OPEN' THEN RAISE EXCEPTION 'STATE_CONFLICT: 這筆待辦已經%', CASE WHEN t.status = 'DONE' THEN '完成了' ELSE '取消了' END; END IF;
  SELECT * INTO e FROM public.ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到要連結的設備'; END IF;
  IF e.created_at < t.created_at THEN RAISE EXCEPTION 'BAD_REQUEST: 只能連結待辦建立之後新建的設備'; END IF;
  IF EXISTS (SELECT 1 FROM public.ga_stocktake_card_todos x WHERE x.equipment_id = e.id) THEN RAISE EXCEPTION 'BAD_REQUEST: 這件設備已經連結到別的補建卡待辦'; END IF;
  UPDATE public.ga_stocktake_card_todos SET status = 'DONE', equipment_id = e.id, done_at = now(), done_by = v_uid, done_by_name = v_actor, updated_at = now() WHERE id = t.id;
  INSERT INTO public.ga_stocktake_events (plan_id, item_id, equipment_id, event_type, actor_id, actor_name, payload)
  VALUES (t.plan_id, t.item_id, e.id, 'CARD_TODO_DONE', v_uid, v_actor, jsonb_build_object('todo_id', t.id, 'item_name', t.item_name, 'asset_code', e.asset_code));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'DONE', 'equipment_id', e.id, 'asset_code', e.asset_code));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- 取消：要填原因（300 字內）；盤點管理或財產管理權限都可以。
CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_card_todo_cancel(p_todo_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_actor text;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  t public.ga_stocktake_card_todos%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  IF NOT (has_permission(v_uid, 'general_affairs.stocktake.manage') OR has_permission(v_uid, 'general_affairs.property.manage')) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: 沒有盤點管理或財產管理權限，不能取消補建卡待辦';
  END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'BAD_REQUEST: 取消請填原因'; END IF;
  IF char_length(v_reason) > 300 THEN RAISE EXCEPTION 'BAD_REQUEST: 原因請在 300 字內'; END IF;
  v_actor := ga_ws_actor_name(v_uid);
  SELECT * INTO t FROM public.ga_stocktake_card_todos WHERE id = p_todo_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: 找不到補建卡待辦'; END IF;
  IF t.status <> 'OPEN' THEN RAISE EXCEPTION 'STATE_CONFLICT: 這筆待辦已經%', CASE WHEN t.status = 'DONE' THEN '完成了' ELSE '取消了' END; END IF;
  UPDATE public.ga_stocktake_card_todos SET status = 'CANCELLED', canceled_at = now(), canceled_by = v_uid, canceled_by_name = v_actor, canceled_reason = v_reason, updated_at = now() WHERE id = t.id;
  INSERT INTO public.ga_stocktake_events (plan_id, item_id, event_type, actor_id, actor_name, note, payload)
  VALUES (t.plan_id, t.item_id, 'CARD_TODO_CANCELED', v_uid, v_actor, v_reason, jsonb_build_object('todo_id', t.id, 'item_name', t.item_name));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', t.id, 'status', 'CANCELLED'));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $fn$;

-- ===================================================================== 5. 權限
REVOKE ALL ON FUNCTION public.ga_ws_stocktake_card_todo_complete(uuid, uuid), public.ga_ws_stocktake_card_todo_cancel(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_stocktake_card_todo_complete(uuid, uuid), public.ga_ws_stocktake_card_todo_cancel(uuid, text) TO authenticated, service_role;

COMMIT;
