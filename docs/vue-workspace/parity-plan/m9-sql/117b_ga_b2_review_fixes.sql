-- 總務整併第二批「審查修正」追加補丁 117b（正式區補丁，只寫未套用，等使用者同意；編號用 117b 而不是新編號，因為 118 已定為最後一支 M8 刪除補丁、順序必須在 117 之後 118 之前；對應 DEV 20261207155000_ga_b2_review_fixes.sql；還原檔 117b_ga_b2_review_fixes.rollback.sql；驗證檔 117b_ga_b2_review_fixes.verify.sql；前置核對 116-118_precheck.readonly.sql）。
-- 時間戳插在 M6（20261207150000）與 M8（20261207160000）之間；前置：112～117 已套用。
-- 白話：
--   1. D11 設施權限落到資料庫：facility.view／manage 只能看／管管理分類 07 的設備卡。新增 ga_ws_facility_ok、ga_ws_equipment_manage_ok、ga_equipment_facility_rls、ga_part_is_facility；
--      ga_equipment 加兩條政策（設施查看／管理者讀、改 07 卡）；設備轉移單的建立、取消、確認交出、確認收到改成「設備管理，或設施管理且這張是 07 卡」；
--      轉移預覽（ga_ws_asset_move_preview）、未結單預覽（ga_ws_asset_open_orders）設施查看者也能看 07 卡。其他設備卡仍然只認設備權限。
--   2. 序號：驗證器 ga_validate_equipment 對 SCRAPPED／RETIRED 不再要求序號（倉庫卡沒序號也能核准報廢）；
--      ga_ws_transfer_create 與 ga_ws_transfer_confirm_receive 對「庫存中卡轉門市／部門」先檢查序號，缺就回 422 SERIAL_REQUIRED 白話訊息（不再丟原始例外讓整支 500）。
--   3. 卡品號數量護欄：ga_ws_inv_post 的 CARD_PART_NO_QTY 從只擋 RECEIPT 擴大到 RECEIPT 與 ADJUST_IN（系統內部流程有旗標，不受影響）。
--   4. 需求單選卡出庫冪等：ga_ws_req_card_issue 同一個防重複識別碼重送時，比對這次的卡清單與原出庫單是否相同，不同回 409 IDEMPOTENCY_CONFLICT（原本回 200 並顯示舊單）。
--   5. 卡號用完（CARD_NO_LIMIT）：ga_po_catch 把它對應成 409 白話訊息（原本是 500 UNKNOWN_ERROR）。
--   6. 驗收建卡死結：ga_ws_po_receive 建卡前先依「品類＋取得日期」排序預先取鎖（同一交易可重入），兩張同時驗收、品類順序相反的採購單不再互卡。
--   7. 卡號取號效能：ga_equipment.asset_code 加 text_pattern_ops 索引，取號的前綴掃描走索引。
--   8. 07 設施品類中文名稱對齊規格：空調→冷氣空調、櫃台→櫃台貨架、裝潢整修→裝潢工程（只改仍是舊種子名稱的列）。
-- 守衛：被改的函式用「唯一位置字串取代」，找不到或出現多次就整支中止；每支改前先備份到 ga_m7m8_function_backups（鍵 ga_b2f:<簽章>）。可重複執行（已改過的位置略過）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regprocedure('public.ga_equipment_is_facility(uuid)') IS NULL OR to_regclass('public.ga_card_issues') IS NULL OR to_regprocedure('public.ga_next_card_no(uuid,date)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 112～115（卡號、設施卡判斷、選卡出庫）';
  END IF;
  IF to_regclass('public.ga_part_target_compatibilities') IS NULL OR position('PART' IN pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'ga_part_target_compatibilities_target_type_check' AND conrelid = 'public.ga_part_target_compatibilities'::regclass))) = 0 THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 117（相容性併入品號）';
  END IF;
  IF to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)') IS NULL OR position('FACILITY_STORE_ONLY' IN (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)'))) = 0 THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 116（設施併入設備卡）';
  END IF;
END $pre$;

-- 修補工具（只在這個連線有效）：依「標記，舊字串，新字串」三個一組做唯一位置取代。
CREATE OR REPLACE FUNCTION pg_temp.ga_b2f_patch(p_sig text, p_triples text[])
RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  d text;
  i integer;
  mk text;
  o text;
  n text;
  cnt integer;
BEGIN
  IF to_regprocedure(p_sig) IS NULL THEN RAISE EXCEPTION '找不到函式 %，已中止', p_sig; END IF;
  d := pg_get_functiondef(to_regprocedure(p_sig));
  INSERT INTO public.ga_m7m8_function_backups (name, definition) VALUES ('ga_b2f:' || p_sig, d) ON CONFLICT (name) DO NOTHING;
  i := 1;
  WHILE i <= array_length(p_triples, 1) LOOP
    mk := p_triples[i]; o := p_triples[i + 1]; n := p_triples[i + 2];
    IF position(mk IN d) = 0 THEN
      cnt := (length(d) - length(replace(d, o, ''))) / length(o);
      IF cnt <> 1 THEN RAISE EXCEPTION '函式 % 找不到唯一的修改位置（出現 % 次）：%，已中止、未做任何修改', p_sig, cnt, left(o, 80); END IF;
      d := replace(d, o, n);
    END IF;
    i := i + 3;
  END LOOP;
  EXECUTE d;
END $f$;

-- ===================================================================== 1. D11 設施權限落到資料庫（只能看／管 07 設備卡）
CREATE OR REPLACE FUNCTION public.ga_part_is_facility(p_part_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_part_id IS NOT NULL AND EXISTS (SELECT 1 FROM ga_parts p JOIN ga_item_categories c ON c.id = p.item_category_id WHERE p.id = p_part_id AND c.mgmt_code = '07')
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_facility_ok(p_uid uuid, p_asset_id uuid, p_manage boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_uid IS NOT NULL AND p_asset_id IS NOT NULL
     AND (has_permission(p_uid, 'general_affairs.facility.manage') OR (NOT COALESCE(p_manage, false) AND has_permission(p_uid, 'general_affairs.facility.view')))
     AND ga_equipment_is_facility(p_asset_id)
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_equipment_manage_ok(p_uid uuid, p_asset_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_uid IS NOT NULL AND (has_permission(p_uid, 'general_affairs.equipment.manage') OR ga_ws_facility_ok(p_uid, p_asset_id, true))
$function$;

-- 政策用：以列上的品號判斷（UPDATE 的 WITH CHECK 看的是新值，不能被改成非 07 品號後還留得住）。
CREATE OR REPLACE FUNCTION public.ga_equipment_facility_rls(p_part_id uuid, p_manage boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL AND ga_part_is_facility(p_part_id)
     AND (has_permission(auth.uid(), 'general_affairs.facility.manage') OR (NOT COALESCE(p_manage, false) AND has_permission(auth.uid(), 'general_affairs.facility.view')))
$function$;

REVOKE ALL ON FUNCTION public.ga_part_is_facility(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_facility_ok(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_equipment_manage_ok(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ga_equipment_facility_rls(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_part_is_facility(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ga_ws_facility_ok(uuid, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.ga_ws_equipment_manage_ok(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ga_equipment_facility_rls(uuid, boolean) TO authenticated, service_role;

DROP POLICY IF EXISTS ga_equipment_facility_read ON public.ga_equipment;
CREATE POLICY ga_equipment_facility_read ON public.ga_equipment FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND public.ga_equipment_facility_rls(part_id, false));
DROP POLICY IF EXISTS ga_equipment_facility_update ON public.ga_equipment;
CREATE POLICY ga_equipment_facility_update ON public.ga_equipment FOR UPDATE TO authenticated
  USING (deleted_at IS NULL AND public.ga_equipment_facility_rls(part_id, true))
  WITH CHECK (public.ga_equipment_facility_rls(part_id, true));

-- 設備轉移單：建立、取消、確認交出、確認收到。
SELECT pg_temp.ga_b2f_patch('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', ARRAY[
  $p$ga_ws_equipment_manage_ok(v_uid, p_asset_id)$p$,
  $p$IF NOT has_permission(v_uid, ga_ws_asset_manage_code(p_type)) THEN$p$,
  $p$IF NOT ga_ws_equipment_manage_ok(v_uid, p_asset_id) THEN$p$,
  $p$SERIAL_REQUIRED$p$,
  $p$  v_counts := ga_ws_open_order_count(p_type, p_asset_id);$p$,
  $p$  -- 審查修正：庫存中的卡轉到門市或部門會變「使用中」，品類要求序號就必須已填；先擋並回白話訊息（原本到店長收貨那一步才丟原始例外）。
  IF p_type = 'EQUIPMENT' AND v_status = 'IN_STOCK' AND v_to_kind IN ('STORE', 'DEPARTMENT') AND EXISTS (
       SELECT 1 FROM ga_equipment e JOIN ga_parts pp ON pp.id = e.part_id JOIN ga_item_categories cc ON cc.id = pp.item_category_id
        WHERE e.id = p_asset_id AND cc.requires_serial_number AND e.serial_number IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'SERIAL_REQUIRED', 'error', '此品類要求填寫序號，請先在設備卡補填序號，再轉出倉庫');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_asset_id);$p$
]);
SELECT pg_temp.ga_b2f_patch('public.ga_ws_transfer_confirm_receive(uuid,text,jsonb)', ARRAY[
  $p$ga_ws_equipment_manage_ok(v_uid, t.asset_id)$p$,
  $p$NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type))$p$,
  $p$NOT ga_ws_equipment_manage_ok(v_uid, t.asset_id)$p$,
  $p$SERIAL_REQUIRED$p$,
  $p$  v_counts := ga_ws_open_order_count(t.asset_type, t.asset_id);$p$,
  $p$  IF t.asset_type = 'EQUIPMENT' AND t.to_kind IN ('STORE', 'DEPARTMENT') AND (v_a->>'status') = 'IN_STOCK' AND EXISTS (
       SELECT 1 FROM ga_equipment e JOIN ga_parts pp ON pp.id = e.part_id JOIN ga_item_categories cc ON cc.id = pp.item_category_id
        WHERE e.id = t.asset_id AND cc.requires_serial_number AND e.serial_number IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'SERIAL_REQUIRED', 'error', '這張卡的品類要求填寫序號，請通知總務先補填序號再確認收到');
  END IF;
  v_counts := ga_ws_open_order_count(t.asset_type, t.asset_id);$p$
]);
SELECT pg_temp.ga_b2f_patch('public.ga_ws_transfer_confirm_handover(uuid,text,jsonb)', ARRAY[
  $p$ga_ws_equipment_manage_ok(v_uid, t.asset_id)$p$,
  $p$NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type))$p$,
  $p$NOT ga_ws_equipment_manage_ok(v_uid, t.asset_id)$p$
]);
SELECT pg_temp.ga_b2f_patch('public.ga_ws_transfer_cancel(uuid,text)', ARRAY[
  $p$ga_ws_equipment_manage_ok(v_uid, t.asset_id)$p$,
  $p$NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type))$p$,
  $p$NOT ga_ws_equipment_manage_ok(v_uid, t.asset_id)$p$
]);
-- 預覽：設施查看者也能看 07 卡的轉移預覽與未結單。
SELECT pg_temp.ga_b2f_patch('public.ga_ws_asset_move_preview(text,uuid)', ARRAY[
  $p$ga_ws_facility_ok(v_uid, p_id, false)$p$,
  $p$OR has_permission(v_uid, ga_ws_asset_view_code(p_type))) THEN$p$,
  $p$OR has_permission(v_uid, ga_ws_asset_view_code(p_type)) OR ga_ws_facility_ok(v_uid, p_id, false)) THEN$p$
]);
SELECT pg_temp.ga_b2f_patch('public.ga_ws_asset_open_orders(text,uuid)', ARRAY[
  $p$ga_ws_facility_ok(v_uid, p_id, false)$p$,
  $p$OR has_permission(v_uid, ga_ws_asset_view_code(p_type))) THEN$p$,
  $p$OR has_permission(v_uid, ga_ws_asset_view_code(p_type)) OR ga_ws_facility_ok(v_uid, p_id, false)) THEN$p$
]);

-- ===================================================================== 2. 序號：報廢、停用不再要求序號
SELECT pg_temp.ga_b2f_patch('public.ga_validate_equipment()', ARRAY[
  $p$NEW.status NOT IN ('IN_STOCK', 'SCRAPPED', 'RETIRED')$p$,
  $p$NEW.status IS DISTINCT FROM 'IN_STOCK'$p$,
  $p$(NEW.status IS NULL OR NEW.status NOT IN ('IN_STOCK', 'SCRAPPED', 'RETIRED'))$p$
]);

-- ===================================================================== 3. 卡品號數量護欄擴大到 ADJUST_IN
SELECT pg_temp.ga_b2f_patch('public.ga_ws_inv_post(text,uuid,uuid,numeric,text,text,text,text,timestamp with time zone,text,uuid,jsonb)', ARRAY[
  $p$IN ('RECEIPT', 'ADJUST_IN')$p$,
  $p$p_transaction_type = 'RECEIPT' AND COALESCE(current_setting('app.ga_inv_internal_post', true), '') <> 'true' AND EXISTS ($p$,
  $p$upper(btrim(COALESCE(p_transaction_type, ''))) IN ('RECEIPT', 'ADJUST_IN') AND COALESCE(current_setting('app.ga_inv_internal_post', true), '') <> 'true' AND EXISTS ($p$
]);

-- ===================================================================== 4. 選卡出庫冪等：同識別碼不同卡清單回 409
SELECT pg_temp.ga_b2f_patch('public.ga_ws_req_card_issue(uuid,jsonb,text,text,text)', ARRAY[
  $p$IDEMPOTENCY_CONFLICT$p$,
  $p$    v_replay := FOUND;$p$,
  $p$    v_replay := FOUND;
    IF v_replay AND (SELECT COALESCE(array_agg(i.equipment_id ORDER BY i.equipment_id), ARRAY[]::uuid[]) FROM public.ga_card_issue_items i WHERE i.issue_id = v_issue.id)
                    IS DISTINCT FROM (SELECT COALESCE(array_agg(x ORDER BY x), ARRAY[]::uuid[]) FROM unnest(v_ids) x) THEN
      RETURN public.ga_rq_err(409, 'IDEMPOTENCY_CONFLICT', '這個防重複識別碼已用在另一次出庫（卡清單不同），請重新整理畫面後再送出');
    END IF;$p$
]);

-- ===================================================================== 5. 卡號用完的白話訊息
SELECT pg_temp.ga_b2f_patch('public.ga_po_catch(text,text)', ARRAY[
  $p$CARD_NO_LIMIT$p$,
  $p$  IF p_sqlstate = '23505' THEN$p$,
  $p$  IF p_message LIKE 'CARD_NO_LIMIT:%' THEN RETURN public.ga_po_err(409, 'CARD_NO_LIMIT', regexp_replace(p_message, '^CARD_NO_LIMIT:\s*', '')); END IF;
  IF p_sqlstate = '23505' THEN$p$
]);

-- ===================================================================== 6. 驗收建卡：依「品類＋取得日期」排序預先取鎖
SELECT pg_temp.ga_b2f_patch('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)', ARRAY[
  $p$v_txt IN SELECT DISTINCT c.code$p$,
  $p$    PERFORM set_config('app.ga_inv_internal_post', 'true', true);$p$,
  $p$    PERFORM set_config('app.ga_inv_internal_post', 'true', true);
    -- 審查修正：建卡前依「品類＋取得日期」排序預先取鎖（與 ga_next_card_no 的鎖同一把、同一交易可重入），避免兩張同時驗收、品類順序相反的採購單互卡死結。
    FOR v_txt IN SELECT DISTINCT c.code || to_char(COALESCE(v_date, v_today), 'YYYYMMDD') 
                    FROM public.ga_purchase_order_items i JOIN public.ga_parts pp ON pp.id = i.part_id JOIN public.ga_item_categories c ON c.id = pp.item_category_id
                   WHERE i.po_id = p_po_id ORDER BY 1 LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('ga_card:' || v_txt, 0));
    END LOOP;$p$
]);

-- ===================================================================== 7. 卡號取號的前綴掃描走索引
CREATE INDEX IF NOT EXISTS idx_ga_equipment_asset_code_prefix ON public.ga_equipment (asset_code text_pattern_ops);

-- ===================================================================== 8. 07 設施品類中文名稱對齊規格（冷氣空調、櫃台貨架、裝潢工程）
-- 只改仍是舊種子名稱的列（使用者已自行改名的不動）；英文碼、標籤、資產分類碼不變。
UPDATE public.ga_item_categories SET name = '冷氣空調' WHERE code = 'AIRC' AND mgmt_code = '07' AND name = '空調';
UPDATE public.ga_item_categories SET name = '櫃台貨架' WHERE code = 'CNTR' AND mgmt_code = '07' AND name = '櫃台';
UPDATE public.ga_item_categories SET name = '裝潢工程' WHERE code = 'RENO' AND mgmt_code = '07' AND name = '裝潢整修';

COMMIT;
