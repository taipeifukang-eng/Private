-- 第一期 C 組 DEV 專用：清除 GAP1C 測試資料（只放 DEV，不寫正式區補丁）。
-- 為什麼另做一支：同時在跑的其他測試套件會用預設標記（QA-GAUP-%、QA-GA45-%）全域清除測試資料，會把 C 組整合測試進行到一半的請款單一起刪掉；
-- C 組測試的繳費單位與帳單供應商名稱改帶 GAP1C- 標記，並用這支只清自己的（標記一定要以 GAP1C- 開頭）。
CREATE OR REPLACE FUNCTION public.ga_dev_cleanup_gap1c(p_marker text DEFAULT 'GAP1C-%')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_vendors uuid[];
  v_bills uuid[];
  v_prs uuid[];
  v_n_pr integer := 0;
  v_n_ev integer := 0;
  v_n_att integer := 0;
  v_n_bill integer := 0;
  v_n_vendor integer := 0;
  v_paths jsonb := '[]'::jsonb;
  v_att uuid[];
BEGIN
  IF p_marker IS NULL OR left(p_marker, 6) <> 'GAP1C-' THEN RAISE EXCEPTION '只能清除帶 GAP1C- 標記的測試資料'; END IF;
  SELECT COALESCE(array_agg(id), '{}') INTO v_vendors FROM public.ga_vendors WHERE name LIKE p_marker;
  SELECT COALESCE(array_agg(id), '{}') INTO v_bills FROM public.ga_utility_bills WHERE provider_name LIKE p_marker OR payee_vendor_id = ANY (v_vendors);
  SELECT COALESCE(array_agg(DISTINCT r.id), '{}') INTO v_prs FROM public.ga_payment_requests r
   WHERE r.source = 'UTILITY' AND (r.vendor_id = ANY (v_vendors) OR EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = r.id AND l.bill_id = ANY (v_bills)));
  ALTER TABLE public.ga_payment_request_events DISABLE TRIGGER trg_ga_payment_request_events_immutable;
  ALTER TABLE public.ga_payment_request_bill_lines DISABLE TRIGGER trg_ga_pay_ub_lines_guard;
  ALTER TABLE public.ga_utility_bills DISABLE TRIGGER trg_ga_utility_bills_before_write;
  DELETE FROM public.ga_payment_request_events WHERE pr_id = ANY (v_prs);
  GET DIAGNOSTICS v_n_ev = ROW_COUNT;
  DELETE FROM public.ga_payment_request_bill_lines WHERE pr_id = ANY (v_prs) OR bill_id = ANY (v_bills);
  UPDATE public.ga_utility_bills SET paid_by_pr_id = NULL WHERE paid_by_pr_id = ANY (v_prs);
  DELETE FROM public.ga_payment_requests WHERE id = ANY (v_prs);
  GET DIAGNOSTICS v_n_pr = ROW_COUNT;
  SELECT COALESCE(array_agg(a.id), '{}'), COALESCE(jsonb_agg(a.storage_path), '[]'::jsonb) INTO v_att, v_paths FROM public.ga_resource_attachments a
   WHERE a.resource_type = 'UTILITY_BILL' AND a.resource_id = ANY (v_bills);
  DELETE FROM public.ga_resource_attachments WHERE id = ANY (v_att);
  GET DIAGNOSTICS v_n_att = ROW_COUNT;
  DELETE FROM public.ga_utility_bills WHERE id = ANY (v_bills);
  GET DIAGNOSTICS v_n_bill = ROW_COUNT;
  ALTER TABLE public.ga_utility_bills ENABLE TRIGGER trg_ga_utility_bills_before_write;
  ALTER TABLE public.ga_payment_request_bill_lines ENABLE TRIGGER trg_ga_pay_ub_lines_guard;
  ALTER TABLE public.ga_payment_request_events ENABLE TRIGGER trg_ga_payment_request_events_immutable;
  DELETE FROM public.ga_vendors v WHERE v.name LIKE p_marker AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders o WHERE o.vendor_id = v.id)
    AND NOT EXISTS (SELECT 1 FROM public.ga_payment_requests r WHERE r.vendor_id = v.id);
  GET DIAGNOSTICS v_n_vendor = ROW_COUNT;
  RETURN jsonb_build_object('payment_requests', v_n_pr, 'events', v_n_ev, 'bills', v_n_bill, 'attachments', v_n_att, 'vendors', v_n_vendor, 'storage_paths', v_paths);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_dev_cleanup_gap1c(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_dev_cleanup_gap1c(text) TO service_role;
