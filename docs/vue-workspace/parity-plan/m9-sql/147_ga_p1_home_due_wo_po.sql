-- 總務第一期第二批「首頁摘要整合」（E→F→G 一次疊加）：正式區補丁 147（內容與 DEV 遷移 20261209130000_ga_p1_home_due_wo_po.sql 相同）。**只寫、尚未套用**；套用前要使用者逐次同意。須在 123、124、125 之後套用。
-- 白話：
--   1. ga_hm_counts（徽章與首頁數字來源）新增九個鍵：due_contract／due_warranty／due_life（到期提醒，待處理與處理中、逾期＋30 天內，需到期提醒檢視權限）；
--      wo_overdue（逾期未完工工單）、wo_cost_missing（待補金額工單）、wo_pay_pending（待轉請款工單）；store_receive（待收貨）、receive_proxy_due（可代確認）、receive_reported（異常保留待處理）。
--      既有鍵（contract_due、pay_unclaimed、pay_submitted、pay_stale_draft、wo_store_rejected 等）的算法完全不變。
--   2. ga_ws_home_summary（首頁清單）：有到期提醒權限者，合約格改由 due_contract 取代 contract_due（沒有處理紀錄時兩者數字相同）；沒有該權限者仍看原本的 contract_due。其餘新項目的 top 只放單號、標題、門市、日期，不含金額與廠商。
--   3. ga_ws_home_badges（導覽徽章）：合計不重複計算合約格；多回 due_board／po_receive／po_delivery 三個選單徽章。
-- 三支函式以 md5 守衛（現行 GAP1C 版本；已含 GAP1H 者略過）並先備份到 ga_m7m8_function_backups（鍵 ga_p1h:）。還原：147_ga_p1_home_due_wo_po.rollback.sql；驗證：147_ga_p1_home_due_wo_po.verify.sql。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $bk$
DECLARE
  r record;
  v_def text;
  v_src text;
BEGIN
  IF to_regclass('public.ga_m7m8_function_backups') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少函式備份表 ga_m7m8_function_backups'; END IF;
  -- 前置：E、F、G 三組的函式與資料表都要已存在（正式區須先套用 123、124、125）
  FOR r IN SELECT unnest(ARRAY['public.ga_due_scope()', 'public.ga_due_items(integer)', 'public.ga_wo_can_update(uuid)', 'public.ga_wo_cost_manage(uuid)', 'public.ga_wo_cost_side(uuid)', 'public.ga_wo_cost_state(uuid)',
                                'public.ga_wo_claimable_rows(uuid[],uuid,uuid,text,integer)', 'public.ga_pay_can_manage(uuid)', 'public.ga_po_is_confirmer(uuid)', 'public.ga_ws_home_receive_count()', 'public.ga_po_today()']) AS sig LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '前置檢查失敗：找不到函式 %（請先套用 123、124、125）', r.sig; END IF;
  END LOOP;
  -- 三支函式一律守衛：內容已含 GAP1H（本檔已套用過）就略過；否則必須是第一批 GAP1C 現行版本（md5 不符就整支中止、未做任何修改），並備份。
  FOR r IN SELECT * FROM (VALUES
      ('ga_hm_counts', 'public.ga_hm_counts()', '3925e012e1f55eb33de6fd7f63548eff'),
      ('ga_ws_home_summary', 'public.ga_ws_home_summary()', '3be7801c7ae0f7e12afc393fd794e1ec'),
      ('ga_ws_home_badges', 'public.ga_ws_home_badges()', '91217bdcd421a1e5d4fd75b8934708bf')) AS t(nm, sig, expected_md5) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '前置檢查失敗：找不到函式 %', r.sig; END IF;
    v_def := pg_get_functiondef(to_regprocedure(r.sig));
    SELECT prosrc INTO v_src FROM pg_proc WHERE oid = to_regprocedure(r.sig);
    IF position('GAP1H' IN v_src) = 0 THEN
      IF md5(replace(v_src, E'\r', '')) <> r.expected_md5 THEN
        RAISE EXCEPTION '函式 % 的目前內容不是預期的版本（md5 % ≠ %），可能已被其他遷移改過；已中止、未做任何修改', r.nm, md5(replace(v_src, E'\r', '')), r.expected_md5;
      END IF;
      INSERT INTO public.ga_m7m8_function_backups (name, definition) VALUES ('ga_p1h:' || r.nm, v_def) ON CONFLICT (name) DO NOTHING;
    END IF;
  END LOOP;
END $bk$;

CREATE OR REPLACE FUNCTION public.ga_hm_counts()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1H */
DECLARE
  v_uid uuid := auth.uid();
  v_out jsonb := '{}'::jsonb;
  v_days integer;
  v_approve boolean;
  v_po_view boolean;
  v_n integer;
  v_pay boolean;
  v_tol numeric;
  v_scope jsonb;
  v_rc jsonb;
  v_c1 integer;
  v_c2 integer;
  v_c3 integer;
  v_confirmer boolean;
  v_rmanage boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN '{}'::jsonb; END IF;
  IF has_permission(v_uid, 'general_affairs.request.manage') THEN
    SELECT count(*) INTO v_n FROM public.ga_service_requests WHERE deleted_at IS NULL AND public.ga_att_request_intake(main_status);
    v_out := v_out || jsonb_build_object('request_intake', v_n);
  END IF;
  IF public.ga_ub_can_view(v_uid) THEN
    SELECT count(*) INTO v_n FROM public.ga_utility_bills WHERE public.ga_ub_is_overdue(paid_at, due_date, deleted_at);
    v_out := v_out || jsonb_build_object('bill_overdue', v_n);
  END IF;
  IF public.ga_vd_can_view(v_uid) THEN
    SELECT count(*) INTO v_n FROM public.ga_vendors WHERE public.ga_vd_contract_due(status, contract_required, contract_end_date);
    v_out := v_out || jsonb_build_object('contract_due', v_n);
  END IF;
  -- GAP1H-E：到期提醒三格（合約、設備保固、設備年限）。待處理與處理中、逾期＋30 天內；需 due_board.view 與該來源權限（ga_due_scope 已包含）。contract_due 鍵與廠商選單徽章維持原樣。
  v_scope := public.ga_due_scope();
  IF COALESCE((v_scope->>'contract')::boolean, false) OR COALESCE((v_scope->>'equipment')::boolean, false) THEN
    SELECT count(*) FILTER (WHERE i.source = 'VENDOR_CONTRACT'), count(*) FILTER (WHERE i.source = 'EQUIPMENT_WARRANTY'), count(*) FILTER (WHERE i.source = 'EQUIPMENT_LIFE')
      INTO v_c1, v_c2, v_c3 FROM public.ga_due_items(90) i WHERE i.handled_status IN ('PENDING', 'IN_PROGRESS') AND i.days_left <= 30;
    IF COALESCE((v_scope->>'contract')::boolean, false) THEN v_out := v_out || jsonb_build_object('due_contract', v_c1); END IF;
    IF COALESCE((v_scope->>'equipment')::boolean, false) THEN v_out := v_out || jsonb_build_object('due_warranty', v_c2, 'due_life', v_c3); END IF;
  END IF;
  IF has_permission(v_uid, 'general_affairs.inventory_transfer.view') OR has_permission(v_uid, 'general_affairs.inventory_transfer.manage') THEN
    SELECT COALESCE((SELECT overdue_days FROM public.ga_inventory_transfer_settings WHERE id = true), 3) INTO v_days;
    SELECT count(*) INTO v_n FROM public.ga_inventory_transfers t
     WHERE t.deleted_at IS NULL AND public.ga_att_transfer_overdue(t.status, t.source_confirmed_at, v_days) AND public.ga_inventory_transfer_is_visible(t.id);
    v_out := v_out || jsonb_build_object('transfer_overdue', v_n);
  END IF;
  IF (has_permission(v_uid, 'general_affairs.request.confirm_own_store') OR has_permission(v_uid, 'general_affairs.request.comment_own_store'))
     AND (has_permission(v_uid, 'general_affairs.request.view_own_store') OR has_permission(v_uid, 'general_affairs.request.view_all') OR has_permission(v_uid, 'general_affairs.request.manage')) THEN
    SELECT count(*) INTO v_n FROM public.ga_service_requests r
     WHERE r.deleted_at IS NULL AND public.ga_att_store_wait(r.main_status) AND r.store_id IN (SELECT sm.store_id FROM public.store_managers sm WHERE sm.user_id = v_uid);
    v_out := v_out || jsonb_build_object('store_wait', v_n);
  END IF;
  v_approve := has_permission(v_uid, 'general_affairs.purchase_order.approve');
  v_pay := public.ga_pay_can_view(v_uid);
  v_tol := public.ga_pay_tol();
  v_po_view := public.ga_po_can_view(v_uid);
  IF v_approve THEN
    SELECT count(*) INTO v_n FROM public.ga_purchase_orders WHERE status = 'PENDING_APPROVAL';
    v_out := v_out || jsonb_build_object('po_pending', v_n);
  END IF;
  IF v_po_view THEN
    SELECT count(*) INTO v_n FROM public.ga_purchase_orders WHERE public.ga_att_po_overdue(status, expected_delivery_date);
    v_out := v_out || jsonb_build_object('po_overdue', v_n);
    SELECT count(*) INTO v_n FROM public.ga_purchase_orders o WHERE public.ga_att_po(o.status, o.expected_delivery_date, v_approve) OR (v_pay AND o.id IN (SELECT u.po_id FROM public.ga_pay_unclaimed_po_ids(v_tol) u));
    v_out := v_out || jsonb_build_object('po_menu', v_n);
    IF v_pay THEN
      SELECT count(*) INTO v_n FROM public.ga_pay_unclaimed_po_ids(v_tol);
      v_out := v_out || jsonb_build_object('pay_unclaimed', v_n);
    END IF;
  END IF;
  IF has_permission(v_uid, 'general_affairs.work_order.update') OR has_permission(v_uid, 'general_affairs.work_order.manage') THEN
    SELECT count(*) INTO v_n FROM public.maintenance_requests WHERE public.ga_wo_focus(status, progress_stage) = 'store_rejected';
    v_out := v_out || jsonb_build_object('wo_store_rejected', v_n);
  END IF;
  -- GAP1H-F：逾期未完工、待補金額、待轉請款工單（金額類只給看得到工單維修金額的人）。
  IF public.ga_wo_can_update(v_uid) THEN
    SELECT count(*) INTO v_n FROM public.maintenance_requests m WHERE m.expected_done_date < public.ga_po_today() AND m.status <> 'COMPLETED';
    v_out := v_out || jsonb_build_object('wo_overdue', v_n);
  END IF;
  IF public.ga_wo_cost_manage(v_uid) THEN
    SELECT count(*) INTO v_n FROM public.maintenance_requests m WHERE m.status = 'COMPLETED' AND NOT m.cost_claim_locked AND public.ga_wo_cost_state(m.id) = 'UNFILLED';
    v_out := v_out || jsonb_build_object('wo_cost_missing', v_n);
  END IF;
  IF public.ga_wo_cost_side(v_uid) AND public.ga_pay_can_manage(v_uid) THEN
    SELECT count(DISTINCT e ->> 'wo_id') INTO v_n FROM jsonb_array_elements(public.ga_wo_claimable_rows(NULL, NULL, NULL, NULL, 1000)) e;
    v_out := v_out || jsonb_build_object('wo_pay_pending', v_n);
  END IF;
  IF has_permission(v_uid, 'general_affairs.equipment.manage') OR has_permission(v_uid, 'general_affairs.facility.manage') THEN
    v_n := COALESCE(((public.ga_ws_onboarding_list(ARRAY['PENDING_GA_REVIEW'], NULL, NULL, NULL, 1, 0)) -> 'data' ->> 'total')::integer, 0);
    v_out := v_out || jsonb_build_object('onboarding_review', v_n);
  END IF;
  IF v_pay THEN
    SELECT count(*) INTO v_n FROM public.ga_payment_requests WHERE status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED');
    v_out := v_out || jsonb_build_object('pay_submitted', v_n);
    SELECT count(*) INTO v_n FROM public.ga_pay_stale_draft_ids();
    v_out := v_out || jsonb_build_object('pay_stale_draft', v_n);
  END IF;
  -- GAP1H-G：待收貨（名單內的店長、部門確認人，需入口開關）、可代確認與異常保留待處理（採購評估管理）。數字取自 ga_ws_home_receive_count。
  v_confirmer := COALESCE(has_permission(v_uid, 'general_affairs.service_center.access'), false) AND COALESCE(public.ga_po_is_confirmer(v_uid), false);
  v_rmanage := COALESCE(has_permission(v_uid, 'general_affairs.purchase_review.manage'), false);
  IF v_confirmer OR v_rmanage THEN
    v_rc := COALESCE(public.ga_ws_home_receive_count() -> 'data', '{}'::jsonb);
    IF v_confirmer THEN v_out := v_out || jsonb_build_object('store_receive', COALESCE((v_rc -> 'store_receive' ->> 'count')::integer, 0)); END IF;
    IF v_rmanage THEN
      v_out := v_out || jsonb_build_object('receive_proxy_due', COALESCE((v_rc -> 'receive_proxy_due' ->> 'count')::integer, 0), 'receive_reported', COALESCE((v_rc -> 'receive_reported' ->> 'count')::integer, 0));
    END IF;
  END IF;
  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_home_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1H */
DECLARE
  v_uid uuid := auth.uid();
  v_c jsonb;
  v_days integer;
  v_approve boolean;
  v_items jsonb := '[]'::jsonb;
  v_top jsonb;
  v_kpi jsonb := '[]'::jsonb;
  v_inv jsonb := NULL;
  v_wait integer := NULL;
  v_total integer;
  v_n integer;
  v_amt numeric;
  v_rc jsonb := '{}'::jsonb;
  v_r record;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_c := public.ga_hm_counts();
  v_approve := has_permission(v_uid, 'general_affairs.purchase_order.approve');
  SELECT COALESCE((SELECT overdue_days FROM public.ga_inventory_transfer_settings WHERE id = true), 3) INTO v_days;

  IF v_c ? 'request_intake' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.request_no || ' ' || x.title, 'sub', x.store_label, 'at', x.created_at) ORDER BY x.created_at, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT r.id, r.request_no, r.title, r.created_at, COALESCE(s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name), '') AS store_label
              FROM public.ga_service_requests r LEFT JOIN public.stores s ON s.id = r.store_id
             WHERE r.deleted_at IS NULL AND public.ga_att_request_intake(r.main_status) ORDER BY r.created_at, r.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'request_intake', 'label', '待受理需求單', 'menu', 'requests', 'count', (v_c ->> 'request_intake')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'bill_overdue' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.location_name || ' ' || to_char(x.billing_month, 'YYYY-MM'), 'sub', 'NT$ ' || x.amount::text || '，到期 ' || x.due_date::text, 'at', x.due_date) ORDER BY x.due_date, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT b.id, b.location_name, b.billing_month, b.amount, b.due_date FROM public.ga_utility_bills b WHERE public.ga_ub_is_overdue(b.paid_at, b.due_date, b.deleted_at) ORDER BY b.due_date, b.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'bill_overdue', 'label', '逾期未繳帳單', 'menu', 'utility_bills', 'count', (v_c ->> 'bill_overdue')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'contract_due' AND NOT (v_c ? 'due_contract') THEN -- GAP1H：有到期提醒權限者改看下面三格，合約格數字與舊算法等價
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.name, 'sub', '合約到期 ' || x.contract_end_date::text, 'at', x.contract_end_date) ORDER BY x.contract_end_date, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT v.id, v.name, v.contract_end_date FROM public.ga_vendors v WHERE public.ga_vd_contract_due(v.status, v.contract_required, v.contract_end_date) ORDER BY v.contract_end_date, v.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'contract_due', 'label', '30 天內到期合約（含已過期）', 'menu', 'vendors', 'count', (v_c ->> 'contract_due')::integer, 'top', v_top));
  END IF;
  -- GAP1H-E：到期提醒三格（點進到期提醒頁並帶來源）
  FOR v_r IN SELECT * FROM (VALUES ('due_contract', 'VENDOR_CONTRACT', '合約到期'), ('due_warranty', 'EQUIPMENT_WARRANTY', '保固到期'), ('due_life', 'EQUIPMENT_LIFE', '年限到期')) AS t(k, s, l) LOOP
    IF v_c ? v_r.k THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.ref_id, 'title', x.title, 'sub', COALESCE(x.store_label || '　', '') || '到期 ' || x.due_date::text, 'at', x.due_date) ORDER BY x.due_date, x.ref_id), '[]'::jsonb) INTO v_top
        FROM (SELECT i.ref_id, i.title, i.store_label, i.due_date FROM public.ga_due_items(90) i
               WHERE i.source = v_r.s AND i.handled_status IN ('PENDING', 'IN_PROGRESS') AND i.days_left <= 30 ORDER BY i.due_date, i.ref_id LIMIT 5) x;
      v_items := v_items || jsonb_build_array(jsonb_build_object('key', v_r.k, 'label', v_r.l, 'menu', 'due_board', 'count', (v_c ->> v_r.k)::integer, 'top', v_top));
    END IF;
  END LOOP;
  IF v_c ? 'transfer_overdue' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.transfer_no, 'sub', '交出於 ' || to_char(x.source_confirmed_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD'), 'at', x.source_confirmed_at) ORDER BY x.source_confirmed_at, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT t.id, t.transfer_no, t.source_confirmed_at FROM public.ga_inventory_transfers t
             WHERE t.deleted_at IS NULL AND public.ga_att_transfer_overdue(t.status, t.source_confirmed_at, v_days) AND public.ga_inventory_transfer_is_visible(t.id)
             ORDER BY t.source_confirmed_at, t.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'transfer_overdue', 'label', '逾期未收調撥單', 'menu', 'transfers', 'count', (v_c ->> 'transfer_overdue')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'store_wait' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.request_no || ' ' || x.title, 'sub', CASE x.main_status WHEN 'WAITING_STORE_CONFIRMATION' THEN '待門市確認' ELSE '待門市補資料' END, 'at', x.updated_at) ORDER BY x.updated_at, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT r.id, r.request_no, r.title, r.main_status, r.updated_at FROM public.ga_service_requests r
             WHERE r.deleted_at IS NULL AND public.ga_att_store_wait(r.main_status) AND r.store_id IN (SELECT sm.store_id FROM public.store_managers sm WHERE sm.user_id = v_uid)
             ORDER BY r.updated_at, r.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'store_wait', 'label', '待我的門市確認或補資料', 'menu', 'my_reports', 'count', (v_c ->> 'store_wait')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'po_pending' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.po_no, 'sub', COALESCE(x.vendor_name_snapshot, '') || '　NT$ ' || x.total_amount::text, 'at', x.submitted_at) ORDER BY x.submitted_at, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT o.id, o.po_no, o.vendor_name_snapshot, o.total_amount, o.submitted_at FROM public.ga_purchase_orders o WHERE o.status = 'PENDING_APPROVAL' ORDER BY o.submitted_at, o.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'po_pending', 'label', '待核准採購單', 'menu', 'purchase_approvals', 'count', (v_c ->> 'po_pending')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'po_overdue' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.po_no, 'sub', COALESCE(x.vendor_name_snapshot, '') || '　預計 ' || x.expected_delivery_date::text || COALESCE(CASE WHEN public.ga_pay_can_view(auth.uid()) AND public.ga_pay_po_prepay_balance(x.id) > 0 THEN '　已預付餘額 NT$' || public.ga_pay_po_prepay_balance(x.id)::bigint END, '') /* GAIB1-S5 */, 'at', x.expected_delivery_date) ORDER BY x.expected_delivery_date, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT o.id, o.po_no, o.vendor_name_snapshot, o.expected_delivery_date FROM public.ga_purchase_orders o WHERE public.ga_att_po_overdue(o.status, o.expected_delivery_date) ORDER BY o.expected_delivery_date, o.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'po_overdue', 'label', '逾期未到貨採購單', 'menu', 'purchase_orders', 'count', (v_c ->> 'po_overdue')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'pay_unclaimed' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.po_no, 'sub', COALESCE(x.vendor_name_snapshot, '') || '　尚未請款 NT$ ' || x.unclaimed::text, 'at', x.ordered_at) ORDER BY x.ordered_at, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT o.id, o.po_no, o.vendor_name_snapshot, o.ordered_at, a.received_total - a.claimed AS unclaimed FROM public.ga_purchase_orders o
              JOIN public.ga_pay_po_amounts(ARRAY(SELECT u.po_id FROM public.ga_pay_unclaimed_po_ids(public.ga_pay_tol()) u)) a ON a.po_id = o.id ORDER BY o.ordered_at, o.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'pay_unclaimed', 'label', '待請款採購單', 'menu', 'purchase_orders', 'count', (v_c ->> 'pay_unclaimed')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'pay_submitted' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.pr_no, 'sub', COALESCE(x.vendor_name_snapshot, '') || '　NT$ ' || x.amount_total::text, 'at', x.submitted_at) ORDER BY x.submitted_at, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT q.id, q.pr_no, q.vendor_name_snapshot, q.amount_total, q.submitted_at FROM public.ga_payment_requests q WHERE q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED') ORDER BY q.submitted_at, q.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'pay_submitted', 'label', '待付款請款單', 'menu', 'payment_requests', 'count', (v_c ->> 'pay_submitted')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'pay_stale_draft' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.pr_no, 'sub', COALESCE(x.vendor_name_snapshot, '') || '　NT$ ' || x.amount_total::text || '　已放 ' || x.days::text || ' 天', 'at', x.since) ORDER BY x.since, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT q.id, q.pr_no, q.vendor_name_snapshot, q.amount_total, COALESCE(q.last_return_at, q.created_at) AS since, (public.ga_po_today() - (COALESCE(q.last_return_at, q.created_at) AT TIME ZONE 'Asia/Taipei')::date) AS days
              FROM public.ga_payment_requests q WHERE q.id IN (SELECT s.id FROM public.ga_pay_stale_draft_ids() s) ORDER BY COALESCE(q.last_return_at, q.created_at), q.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'pay_stale_draft', 'label', '逾 14 天未送出的請款草稿', 'menu', 'payment_requests', 'count', (v_c ->> 'pay_stale_draft')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'wo_store_rejected' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', public.ga_wo_no(x.id) || ' ' || x.title, 'sub', '門市反映仍有問題', 'at', x.updated_at) ORDER BY x.updated_at, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT m.id, m.title, m.updated_at FROM public.maintenance_requests m WHERE public.ga_wo_focus(m.status, m.progress_stage) = 'store_rejected' ORDER BY m.updated_at, m.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'wo_store_rejected', 'label', '門市退回的工單', 'menu', 'work_orders', 'count', (v_c ->> 'wo_store_rejected')::integer, 'top', v_top));
  END IF;
  -- GAP1H-F：工單三項（top 只放工單號、標題、門市與日期，不含金額與廠商）
  IF v_c ? 'wo_overdue' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', public.ga_wo_no(x.id) || ' ' || x.title, 'sub', COALESCE(x.store_label || '　', '') || '預計完工 ' || x.expected_done_date::text, 'at', x.expected_done_date) ORDER BY x.expected_done_date, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT m.id, m.title, m.expected_done_date, (s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name)) AS store_label
              FROM public.maintenance_requests m LEFT JOIN public.stores s ON s.id = m.store_id
             WHERE m.expected_done_date < public.ga_po_today() AND m.status <> 'COMPLETED' ORDER BY m.expected_done_date, m.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'wo_overdue', 'label', '逾期未完工工單', 'menu', 'work_orders', 'count', (v_c ->> 'wo_overdue')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'wo_cost_missing' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', public.ga_wo_no(x.id) || ' ' || x.title, 'sub', COALESCE(x.store_label || '　', '') || COALESCE('完成 ' || to_char(x.completed_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD'), '已完成'), 'at', x.completed_at) ORDER BY x.completed_at NULLS LAST, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT m.id, m.title, m.completed_at, (s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name)) AS store_label
              FROM public.maintenance_requests m LEFT JOIN public.stores s ON s.id = m.store_id
             WHERE m.status = 'COMPLETED' AND NOT m.cost_claim_locked AND public.ga_wo_cost_state(m.id) = 'UNFILLED' ORDER BY m.completed_at NULLS LAST, m.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'wo_cost_missing', 'label', '待補金額工單', 'menu', 'work_orders', 'count', (v_c ->> 'wo_cost_missing')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'wo_pay_pending' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.wo_id, 'title', x.wo_no || ' ' || x.title, 'sub', COALESCE(x.store_label || '　', '') || COALESCE('完成 ' || to_char(x.completed_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD'), '已完成'), 'at', x.completed_at) ORDER BY x.completed_at DESC NULLS LAST, x.wo_id), '[]'::jsonb) INTO v_top
      FROM (SELECT d.* FROM (SELECT DISTINCT ON (e ->> 'wo_id') e ->> 'wo_id' AS wo_id, e ->> 'wo_no' AS wo_no, e ->> 'title' AS title, e ->> 'store_label' AS store_label, (e ->> 'completed_at')::timestamptz AS completed_at
                               FROM jsonb_array_elements(public.ga_wo_claimable_rows(NULL, NULL, NULL, NULL, 1000)) e ORDER BY e ->> 'wo_id') d
             ORDER BY d.completed_at DESC NULLS LAST, d.wo_id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'wo_pay_pending', 'label', '待轉請款工單', 'menu', 'payment_requests', 'count', (v_c ->> 'wo_pay_pending')::integer, 'top', v_top));
  END IF;
  -- GAP1H-G：收貨確認（top 只放單號、品名／去向、到貨日、剩餘工作天，不含金額與廠商）
  IF v_c ?| ARRAY['store_receive', 'receive_proxy_due', 'receive_reported'] THEN
    v_rc := COALESCE(public.ga_ws_home_receive_count() -> 'data', '{}'::jsonb);
  END IF;
  IF v_c ? 'store_receive' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e ->> 'id', 'title', (e ->> 'po_no') || COALESCE(' ' || (e ->> 'dest_label'), ''), 'sub', '到貨 ' || COALESCE(e ->> 'arrived_on', '') || '　剩 ' || COALESCE(e ->> 'remaining_days', '0') || ' 個工作天', 'at', e ->> 'arrived_on')), '[]'::jsonb) INTO v_top
      FROM jsonb_array_elements(COALESCE(v_rc -> 'store_receive' -> 'top', '[]'::jsonb)) e;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'store_receive', 'label', '待收貨', 'menu', 'po_receive', 'count', (v_c ->> 'store_receive')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'receive_proxy_due' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e ->> 'id', 'title', (e ->> 'po_no') || COALESCE(' ' || (e ->> 'dest_label'), ''), 'sub', '到貨 ' || COALESCE(e ->> 'arrived_on', '') || '　確認期限 ' || COALESCE(e ->> 'due_on', ''), 'at', e ->> 'due_on')), '[]'::jsonb) INTO v_top
      FROM jsonb_array_elements(COALESCE(v_rc -> 'receive_proxy_due' -> 'top', '[]'::jsonb)) e;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'receive_proxy_due', 'label', '可代確認（超過 5 個工作天）', 'menu', 'po_delivery', 'count', (v_c ->> 'receive_proxy_due')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'receive_reported' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e ->> 'id', 'title', (e ->> 'po_no') || COALESCE(' ' || (e ->> 'dest_label'), ''), 'sub', '到貨 ' || COALESCE(e ->> 'arrived_on', '') || '　門市回報異常', 'at', e ->> 'arrived_on')), '[]'::jsonb) INTO v_top
      FROM jsonb_array_elements(COALESCE(v_rc -> 'receive_reported' -> 'top', '[]'::jsonb)) e;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'receive_reported', 'label', '異常保留待處理', 'menu', 'po_delivery', 'count', (v_c ->> 'receive_reported')::integer, 'top', v_top));
  END IF;
  IF v_c ? 'onboarding_review' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r ->> 'id', 'title', r ->> 'name', 'sub', CASE r ->> 'asset_type' WHEN 'EQUIPMENT' THEN '設備貼標待複核' ELSE '設施貼標待複核' END, 'at', r ->> 'updated_at')), '[]'::jsonb) INTO v_top
      FROM jsonb_array_elements(COALESCE((public.ga_ws_onboarding_list(ARRAY['PENDING_GA_REVIEW'], NULL, NULL, NULL, 5, 0)) -> 'data' -> 'rows', '[]'::jsonb)) r;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'onboarding_review', 'label', '貼標待複核', 'menu', 'onboarding', 'count', (v_c ->> 'onboarding_review')::integer, 'top', v_top));
  END IF;
  SELECT COALESCE(sum(value::integer), 0) INTO v_total FROM jsonb_each_text(CASE WHEN v_c ? 'due_contract' THEN v_c - 'po_menu' - 'contract_due' ELSE v_c - 'po_menu' END); -- GAP1H：合約到期已由 due_contract 取代，不重複計

  -- 等門市回覆（總務；唯讀，不計入徽章）
  IF has_permission(v_uid, 'general_affairs.request.manage') THEN
    SELECT count(*)::integer INTO v_wait FROM public.ga_service_requests WHERE deleted_at IS NULL AND public.ga_att_store_wait(main_status);
    SELECT count(*)::integer INTO v_n FROM public.ga_service_requests WHERE deleted_at IS NULL AND main_status NOT IN ('COMPLETED', 'REJECTED', 'CANCELED');
    v_kpi := v_kpi || jsonb_build_array(jsonb_build_object('key', 'open_requests', 'label', '未結需求單', 'value', v_n, 'unit', '張'));
  END IF;
  IF has_permission(v_uid, 'general_affairs.work_order.update') OR has_permission(v_uid, 'general_affairs.work_order.manage') THEN
    SELECT count(*)::integer INTO v_n FROM public.maintenance_requests WHERE status <> 'COMPLETED';
    v_kpi := v_kpi || jsonb_build_array(jsonb_build_object('key', 'open_work_orders', 'label', '進行中工單', 'value', v_n, 'unit', '張'));
  END IF;
  IF public.ga_po_can_view(v_uid) THEN
    SELECT count(*)::integer INTO v_n FROM public.ga_purchase_orders WHERE status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED');
    v_kpi := v_kpi || jsonb_build_array(jsonb_build_object('key', 'open_purchase_orders', 'label', '未結採購單', 'value', v_n, 'unit', '張'));
  END IF;
  IF public.ga_ub_can_view(v_uid) THEN
    SELECT count(*)::integer, COALESCE(sum(amount), 0) INTO v_n, v_amt FROM public.ga_utility_bills WHERE deleted_at IS NULL AND paid_at IS NULL;
    v_kpi := v_kpi || jsonb_build_array(jsonb_build_object('key', 'unpaid_bills', 'label', '待繳帳單', 'value', v_n, 'unit', '筆', 'amount', v_amt));
  END IF;

  -- 庫存提醒（負庫存、低庫存：狀態提醒，不計入徽章；完整計數。允許負庫存的位置屬預期，另列不算異常）
  IF has_permission(v_uid, 'general_affairs.inventory_balance.view') OR has_permission(v_uid, 'general_affairs.inventory_transaction.manage') THEN
    WITH inv AS (
      SELECT b.id, b.location_id, b.part_id, b.quantity_base, l.name AS location_name, l.allow_negative_stock, p.name AS part_name, lp.safety_stock_qty, lp.reorder_point_qty,
             CASE WHEN lp.safety_stock_qty IS NOT NULL AND b.quantity_base < lp.safety_stock_qty THEN 'red'
                  WHEN lp.reorder_point_qty IS NOT NULL AND b.quantity_base < lp.reorder_point_qty THEN 'yellow' END AS level
        FROM public.ga_inventory_balances b
        JOIN public.ga_inventory_locations l ON l.id = b.location_id AND l.deleted_at IS NULL AND public.ga_inventory_balance_is_visible(l.id) -- 可見性以「位置」為單位判斷（十萬級實測：逐列判斷慢 10 秒），與逐列判斷同義
        LEFT JOIN public.ga_parts p ON p.id = b.part_id
        LEFT JOIN LATERAL (SELECT x.safety_stock_qty, x.reorder_point_qty FROM public.ga_inventory_location_parts x
                            WHERE x.location_id = b.location_id AND x.part_id = b.part_id AND x.deleted_at IS NULL AND x.is_active ORDER BY x.updated_at DESC LIMIT 1) lp ON true
    )
    SELECT jsonb_build_object(
      'negative_count', (SELECT count(*) FROM inv WHERE quantity_base < 0 AND NOT allow_negative_stock),
      'negative_allowed_count', (SELECT count(*) FROM inv WHERE quantity_base < 0 AND allow_negative_stock),
      'low_red_count', (SELECT count(*) FROM inv WHERE level = 'red' AND NOT (quantity_base < 0 AND allow_negative_stock)),
      'low_yellow_count', (SELECT count(*) FROM inv WHERE level = 'yellow' AND NOT (quantity_base < 0 AND allow_negative_stock)),
      'negative_top', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'part_name', x.part_name, 'location_name', x.location_name, 'quantity', x.quantity_base) ORDER BY x.quantity_base, x.id)
                                  FROM (SELECT * FROM inv WHERE quantity_base < 0 AND NOT allow_negative_stock ORDER BY quantity_base, id LIMIT 5) x), '[]'::jsonb),
      'low_top', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'part_name', x.part_name, 'location_name', x.location_name, 'quantity', x.quantity_base, 'level', x.level,
                                  'safety', x.safety_stock_qty, 'reorder', x.reorder_point_qty) ORDER BY x.level, x.quantity_base, x.id)
                              FROM (SELECT * FROM inv WHERE level IS NOT NULL AND NOT (quantity_base < 0 AND allow_negative_stock) ORDER BY level, quantity_base, id LIMIT 5) x), '[]'::jsonb))
      INTO v_inv;
  END IF;

  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'today', public.ga_po_today(), 'generated_at', now(), 'items', v_items, 'total', v_total, 'waiting_reply', v_wait, 'kpi', v_kpi, 'inventory', v_inv));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_home_badges()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1H */
DECLARE
  v_c jsonb;
  v_total integer;
BEGIN
  IF auth.uid() IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_c := public.ga_hm_counts();
  SELECT COALESCE(sum(value::integer), 0) INTO v_total FROM jsonb_each_text(CASE WHEN v_c ? 'due_contract' THEN v_c - 'po_menu' - 'contract_due' ELSE v_c - 'po_menu' END);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'items', v_c - 'po_menu',
    'menu', jsonb_strip_nulls(jsonb_build_object(
      'requests', v_c -> 'request_intake', 'my_reports', v_c -> 'store_wait', 'purchase_orders', v_c -> 'po_menu', 'purchase_approvals', v_c -> 'po_pending',
      'work_orders', v_c -> 'wo_store_rejected', 'vendors', v_c -> 'contract_due', 'utility_bills', v_c -> 'bill_overdue',
      'transfers', v_c -> 'transfer_overdue', 'onboarding', v_c -> 'onboarding_review', 'payment_requests', v_c -> 'pay_submitted',
      'due_board', CASE WHEN v_c ?| ARRAY['due_contract', 'due_warranty', 'due_life'] THEN COALESCE((v_c ->> 'due_contract')::integer, 0) + COALESCE((v_c ->> 'due_warranty')::integer, 0) + COALESCE((v_c ->> 'due_life')::integer, 0) END,
      'po_receive', v_c -> 'store_receive',
      'po_delivery', CASE WHEN v_c ?| ARRAY['receive_proxy_due', 'receive_reported'] THEN COALESCE((v_c ->> 'receive_proxy_due')::integer, 0) + COALESCE((v_c ->> 'receive_reported')::integer, 0) END)),
    'total', v_total, 'generated_at', now()));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

COMMIT;
