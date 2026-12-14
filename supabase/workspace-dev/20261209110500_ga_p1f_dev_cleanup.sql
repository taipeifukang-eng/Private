-- 第二批 F 組 DEV 專用：清除 GAP1F 測試資料（只放 DEV，不寫正式區補丁）。
-- 為什麼另做一支：工單費用事件與請款事件有「只增不改」觸發器、請款明細有鎖定守衛，測試資料必須暫停觸發器才刪得掉；
-- 而且只能刪「標題或名稱以 GAP1F- 開頭」的工單、需求單、廠商，與只掛在這些資料上的請款單，不碰別組的資料。
CREATE OR REPLACE FUNCTION public.ga_dev_cleanup_gap1f(p_marker text DEFAULT 'GAP1F-%')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_vendors uuid[];
  v_wos uuid[];
  v_prs uuid[];
  v_n_pr integer := 0;
  v_n_ev integer := 0;
  v_n_line integer := 0;
  v_n_cev integer := 0;
  v_n_fee integer := 0;
  v_n_wo integer := 0;
  v_n_req integer := 0;
  v_n_vendor integer := 0;
BEGIN
  IF p_marker IS NULL OR left(p_marker, 6) <> 'GAP1F-' THEN RAISE EXCEPTION '只能清除帶 GAP1F- 標記的測試資料'; END IF;
  SELECT COALESCE(array_agg(id), '{}') INTO v_vendors FROM public.ga_vendors WHERE name LIKE p_marker;
  SELECT COALESCE(array_agg(id), '{}') INTO v_wos FROM public.maintenance_requests WHERE title LIKE p_marker;
  SELECT COALESCE(array_agg(DISTINCT r.id), '{}') INTO v_prs FROM public.ga_payment_requests r
   WHERE r.source = 'WORK_ORDER' AND (r.vendor_id = ANY (v_vendors) OR EXISTS (SELECT 1 FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = r.id AND l.wo_id = ANY (v_wos)));
  -- 暫停觸發器會取得資料表強鎖（請款事件表是各組共用的）；只拿 5 秒，拿不到就失敗，不要排隊卡住別組的測試。鎖只在這支函式的交易內持有。
  PERFORM set_config('lock_timeout', '5s', true);
  ALTER TABLE public.ga_payment_request_events DISABLE TRIGGER trg_ga_payment_request_events_immutable;
  ALTER TABLE public.ga_payment_request_wo_lines DISABLE TRIGGER trg_ga_pay_wo_lines_guard;
  ALTER TABLE public.ga_work_order_cost_events DISABLE TRIGGER trg_ga_work_order_cost_events_immutable;
  ALTER TABLE public.ga_work_order_fees DISABLE TRIGGER trg_ga_work_order_fees_lock;
  DELETE FROM public.ga_payment_request_events WHERE pr_id = ANY (v_prs);
  GET DIAGNOSTICS v_n_ev = ROW_COUNT;
  DELETE FROM public.ga_payment_request_wo_lines WHERE pr_id = ANY (v_prs) OR wo_id = ANY (v_wos);
  GET DIAGNOSTICS v_n_line = ROW_COUNT;
  DELETE FROM public.ga_payment_requests WHERE id = ANY (v_prs);
  GET DIAGNOSTICS v_n_pr = ROW_COUNT;
  DELETE FROM public.ga_work_order_cost_events WHERE wo_id = ANY (v_wos);
  GET DIAGNOSTICS v_n_cev = ROW_COUNT;
  DELETE FROM public.ga_work_order_fees WHERE wo_id = ANY (v_wos) OR vendor_id = ANY (v_vendors);
  GET DIAGNOSTICS v_n_fee = ROW_COUNT;
  DELETE FROM public.maintenance_requests WHERE id = ANY (v_wos);
  GET DIAGNOSTICS v_n_wo = ROW_COUNT;
  ALTER TABLE public.ga_work_order_fees ENABLE TRIGGER trg_ga_work_order_fees_lock;
  ALTER TABLE public.ga_work_order_cost_events ENABLE TRIGGER trg_ga_work_order_cost_events_immutable;
  ALTER TABLE public.ga_payment_request_wo_lines ENABLE TRIGGER trg_ga_pay_wo_lines_guard;
  ALTER TABLE public.ga_payment_request_events ENABLE TRIGGER trg_ga_payment_request_events_immutable;
  DELETE FROM public.ga_service_requests WHERE title LIKE p_marker;
  GET DIAGNOSTICS v_n_req = ROW_COUNT;
  DELETE FROM public.ga_vendors v WHERE v.name LIKE p_marker AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders o WHERE o.vendor_id = v.id)
    AND NOT EXISTS (SELECT 1 FROM public.ga_payment_requests r WHERE r.vendor_id = v.id) AND NOT EXISTS (SELECT 1 FROM public.maintenance_requests m WHERE m.vendor_id = v.id);
  GET DIAGNOSTICS v_n_vendor = ROW_COUNT;
  RETURN jsonb_build_object('payment_requests', v_n_pr, 'events', v_n_ev, 'wo_lines', v_n_line, 'cost_events', v_n_cev, 'fees', v_n_fee, 'work_orders', v_n_wo, 'service_requests', v_n_req, 'vendors', v_n_vendor);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_dev_cleanup_gap1f(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_dev_cleanup_gap1f(text) TO service_role;
