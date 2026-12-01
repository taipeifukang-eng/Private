-- 還原「水電請款依買受人拆單」（ga-ub-buyer-split）。與 20261130160000_ga_ub_buyer_split.sql 對應。
--   順序：新函式 → 整支取代的函式還原成套用前的定義 → 文字替換的段落依 GABS-BEGIN／GABS-END 移除 → 觸發器與輔助函式 → 欄位與資料表。
--   還原會刪掉：帳單的買受人欄位、請款單的批次鍵、門市對應與其變更紀錄、回填備份表。
--   安全保護：門市對應有資料、已有「一次拆單建立」的請款單、或有帳單的買受人不是公司預設時中止（這些資料會遺失）；確認要丟掉資料時，在同一個連線（同一個 SQL 視窗）先執行  SELECT set_config('ga.buyer_split_force_rollback', 'on', false);  再執行本檔（不同連線不會帶到設定）。
DO $$
BEGIN
  IF COALESCE(current_setting('ga.buyer_split_force_rollback', true), '') <> 'on' THEN
    IF to_regclass('public.ga_buyer_company_stores') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ga_buyer_company_stores) THEN
      RAISE EXCEPTION '還原中止：門市預設買受人對應還有資料，還原會遺失這些設定（確認要丟掉才強制還原）';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_payment_requests' AND column_name = 'split_batch_key')
       AND EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE split_batch_key IS NOT NULL) THEN
      RAISE EXCEPTION '還原中止：已有依買受人拆單建立的請款單，還原會遺失批次關聯（確認要丟掉才強制還原）';
    END IF;
    -- 帳單上非預設公司的買受人（例如加盟店的自己公司）刪欄位後會無聲消失，還原回去所有帳單都會視為預設公司。
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_utility_bills' AND column_name = 'buyer_company_id')
       AND EXISTS (SELECT 1 FROM public.ga_utility_bills WHERE buyer_company_id IS NOT NULL AND buyer_company_id IS DISTINCT FROM public.ga_ib1_buyer_default_id()) THEN
      RAISE EXCEPTION '還原中止：有帳單的買受人不是公司預設，還原會遺失這些帳單的買受人（確認要丟掉才強制還原）';
    END IF;
  END IF;
END;
$$;

-- 1. 新函式
DROP FUNCTION IF EXISTS public.ga_ws_pay_ub_create_batch(jsonb, text);
DROP FUNCTION IF EXISTS public.ga_pay_ub_batch_groups(uuid[]);
DROP FUNCTION IF EXISTS public.ga_ws_buyer_store_reapply(uuid, uuid[], date, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_buyer_store_set(uuid, uuid[], boolean, timestamp with time zone);
DROP FUNCTION IF EXISTS public.ga_ws_buyer_store_list();
DROP FUNCTION IF EXISTS public.ga_ub_store_map_rows();
DROP FUNCTION IF EXISTS public.ga_ws_ub_buyers(boolean);
DROP FUNCTION IF EXISTS public.ga_ws_ub_report_ex(text, integer, text, uuid, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_ub_year_matrix_ex(integer, uuid, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_ub_report_details_ex(text, integer, text, uuid, boolean);

-- 2. 整支取代的函式：還原成套用前的定義
CREATE OR REPLACE FUNCTION public.ga_pay_ub_eligible(b ga_utility_bills, p_vendor uuid, p_month date, p_pr uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name text;
  v_other text;
BEGIN
  IF b.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('eligible', false, 'code', 'BILL_DELETED', 'message', '這筆帳單已被刪除，不能請款'); END IF;
  IF b.payee_vendor_id IS NULL THEN RETURN jsonb_build_object('eligible', false, 'code', 'BILL_NO_PAYEE', 'message', '這筆帳單還沒有指定繳費單位，請先到水電帳單補填'); END IF;
  IF b.payee_vendor_id <> p_vendor THEN
    SELECT name INTO v_name FROM public.ga_vendors WHERE id = p_vendor;
    RETURN jsonb_build_object('eligible', false, 'code', 'BILL_PAYEE_MISMATCH', 'message', '這筆帳單的繳費單位不是 ' || COALESCE(v_name, '這張請款單的繳費單位'));
  END IF;
  IF b.billing_month <> p_month THEN
    RETURN jsonb_build_object('eligible', false, 'code', 'BILL_MONTH_MISMATCH', 'message', '這筆帳單是 ' || to_char(b.billing_month, 'YYYY-MM') || ' 月，不能放進 ' || to_char(p_month, 'YYYY-MM') || ' 月的請款單');
  END IF;
  IF b.paid_at IS NOT NULL THEN RETURN jsonb_build_object('eligible', false, 'code', 'BILL_ALREADY_PAID', 'message', '這筆帳單已標記已繳（' || b.paid_at || '），不需要再請款'); END IF;
  IF b.amount <= 0 THEN RETURN jsonb_build_object('eligible', false, 'code', 'BILL_AMOUNT_INVALID', 'message', '0 元帳單不需要請款'); END IF;
  IF b.amount <> trunc(b.amount) THEN RETURN jsonb_build_object('eligible', false, 'code', 'BILL_AMOUNT_INVALID', 'message', '金額有小數，請先到水電帳單修正'); END IF;
  SELECT q.pr_no INTO v_other FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.bill_id = b.id AND l.active AND (p_pr IS NULL OR l.pr_id <> p_pr) LIMIT 1;
  IF v_other IS NOT NULL THEN RETURN jsonb_build_object('eligible', false, 'code', 'BILL_IN_OTHER_REQUEST', 'message', '這筆帳單已在請款單 ' || v_other || ' 內', 'pr_no', v_other); END IF;
  RETURN jsonb_build_object('eligible', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_pay_ub_lines_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pr uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.pr_id ELSE NEW.pr_id END;
  q public.ga_payment_requests%ROWTYPE;
  b public.ga_utility_bills%ROWTYPE;
  v_trace text[] := ARRAY['auto_paid_date', 'auto_reverted_at', 'auto_revert_reason'];
  v_only_trace boolean;
  v_only_active boolean;
  v_has boolean;
BEGIN
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = v_pr;
  v_has := FOUND;
  IF v_has AND q.source <> 'UTILITY' THEN
    PERFORM public.ga_rq_raise(409, 'SOURCE_MISMATCH', '這張是採購請款單，不能放水電帳單明細');
  END IF;
  IF TG_OP = 'UPDATE' THEN
    v_only_trace := (to_jsonb(NEW) - v_trace) = (to_jsonb(OLD) - v_trace);
    v_only_active := (to_jsonb(NEW) - v_trace - 'active') = (to_jsonb(OLD) - v_trace - 'active');
    IF v_has AND q.status <> 'DRAFT' THEN
      IF v_only_trace OR (q.status = 'VOID' AND v_only_active AND NEW.active = false) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION '只有草稿的請款單可以修改明細（目前狀態 %）', q.status USING ERRCODE = 'GA045';
    END IF;
  ELSIF v_has AND q.status <> 'DRAFT' THEN
    RAISE EXCEPTION '只有草稿的請款單可以修改明細（目前狀態 %）', q.status USING ERRCODE = 'GA045';
  END IF;
  IF TG_OP <> 'DELETE' AND v_has AND (TG_OP = 'INSERT' OR NEW.bill_id IS DISTINCT FROM OLD.bill_id) THEN
    SELECT * INTO b FROM public.ga_utility_bills WHERE id = NEW.bill_id;
    IF FOUND THEN
      IF b.payee_vendor_id IS DISTINCT FROM q.vendor_id THEN
        PERFORM public.ga_rq_raise(409, 'BILL_PAYEE_MISMATCH', '這筆帳單的繳費單位與請款單的繳費單位不同，不能放進這張請款單');
      END IF;
      IF b.billing_month IS DISTINCT FROM q.bill_month THEN
        PERFORM public.ga_rq_raise(409, 'BILL_MONTH_MISMATCH', '這筆帳單的月份與請款單的帳單月份不同，不能放進這張請款單');
      END IF;
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_pay_ub_bill_lock_check(o ga_utility_bills, n ga_utility_bills)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_state text;
BEGIN
  SELECT q.pr_no, q.status, q.auto_mark_paid INTO r
    FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.bill_id = o.id AND l.active AND q.status IN ('SUBMITTED', 'PAID') LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  v_state := CASE r.status WHEN 'PAID' THEN '已付款' ELSE '已送出' END;
  IF (n.amount, n.payee_vendor_id, n.billing_month, n.expense_type, n.store_id, n.location_name, n.service_identifier, n.equipment_serial, n.account_number, n.deleted_at IS NOT NULL)
     IS DISTINCT FROM (o.amount, o.payee_vendor_id, o.billing_month, o.expense_type, o.store_id, o.location_name, o.service_identifier, o.equipment_serial, o.account_number, o.deleted_at IS NOT NULL) THEN
    PERFORM public.ga_rq_raise(409, 'BILL_IN_REQUEST', '這筆帳單已在請款單 ' || r.pr_no || ' 內（' || v_state || '），金額、繳費單位與刪除已鎖定；請先請款單退回或作廢', jsonb_build_object('pr_no', r.pr_no, 'locked', true));
  END IF;
  IF r.auto_mark_paid AND n.paid_at IS DISTINCT FROM o.paid_at THEN
    PERFORM public.ga_rq_raise(409, 'BILL_IN_REQUEST', '這筆帳單已在請款單 ' || r.pr_no || ' 內（' || v_state || '，勾選送出後自動標記已繳），繳費狀態由請款單管理；請先請款單退回或作廢', jsonb_build_object('pr_no', r.pr_no, 'locked', true));
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ub_json_ext(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'service_period_start', b.service_period_start, 'service_period_end', b.service_period_end,
    'period_days', CASE WHEN b.service_period_start IS NOT NULL THEN b.service_period_end - b.service_period_start + 1 END,
    'payee_vendor_id', b.payee_vendor_id,
    'payee_vendor_name', (SELECT v.name FROM public.ga_vendors v WHERE v.id = b.payee_vendor_id),
    'paid_by_pr_id', b.paid_by_pr_id,
    'paid_by_pr_no', CASE WHEN public.ga_pay_can_view(auth.uid()) THEN (SELECT q.pr_no FROM public.ga_payment_requests q WHERE q.id = b.paid_by_pr_id) END,
    'attachment_count', (SELECT count(*) FROM public.ga_resource_attachments a WHERE a.resource_type = 'UTILITY_BILL' AND a.resource_id = b.id AND a.deleted_at IS NULL),
    'payment_request', (SELECT CASE WHEN public.ga_pay_can_view(auth.uid())
                                   THEN jsonb_build_object('in_request', true, 'id', q.id, 'pr_no', q.pr_no, 'status', q.status, 'auto_mark_paid', q.auto_mark_paid)
                                   ELSE jsonb_build_object('in_request', true) END
                          FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id WHERE l.bill_id = b.id AND l.active LIMIT 1),
    'locked', COALESCE((SELECT CASE WHEN q.auto_mark_paid THEN '["amount","payee_vendor_id","billing_month","expense_type","location","identifier","delete","paid_at"]'::jsonb
                                    ELSE '["amount","payee_vendor_id","billing_month","expense_type","location","identifier","delete"]'::jsonb END
                          FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
                         WHERE l.bill_id = b.id AND l.active AND q.status IN ('SUBMITTED', 'PAID') LIMIT 1), '[]'::jsonb))
  FROM public.ga_utility_bills b WHERE b.id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_pay_ub_candidates(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_m text := public.ga_pay_txt(f, 'month', 10, '帳單月份');
  v_month date;
  v_vendor uuid;
  v_pr uuid;
  v_can boolean;
  v_v public.ga_vendors%ROWTYPE;
  v_np integer;
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看請款單的權限'); END IF;
  IF v_m IS NULL OR v_m !~ '^[0-9]{4}-(0[1-9]|1[0-2])(-01)?$' THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '請選擇帳單月份（YYYY-MM）'); END IF;
  v_month := (substr(v_m, 1, 7) || '-01')::date;
  v_vendor := public.ga_pay_uuid(f ->> 'vendor_id', '繳費單位', false);
  v_pr := public.ga_pay_uuid(f ->> 'pr_id', '請款單', false);
  v_can := public.ga_ub_can_view(v_uid);
  SELECT count(*) INTO v_np FROM public.ga_utility_bills b WHERE b.billing_month = v_month AND b.deleted_at IS NULL AND b.paid_at IS NULL AND b.payee_vendor_id IS NULL;
  IF v_vendor IS NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('vendor_id', y.vid, 'vendor_name', y.vname, 'vendor_status', y.vstatus, 'bill_count', y.n, 'eligible_count', y.ok_n, 'eligible_amount', y.ok_amt) ORDER BY y.vname, y.vid), '[]'::jsonb)
      INTO v_out FROM (
        SELECT v.id AS vid, v.name AS vname, v.status AS vstatus, count(*) AS n, count(*) FILTER (WHERE x.ok) AS ok_n, COALESCE(sum(x.amount) FILTER (WHERE x.ok), 0) AS ok_amt
          FROM (SELECT b.payee_vendor_id AS vid, b.amount, (public.ga_pay_ub_eligible(b, b.payee_vendor_id, v_month, v_pr) ->> 'eligible')::boolean AS ok
                  FROM public.ga_utility_bills b WHERE b.billing_month = v_month AND b.deleted_at IS NULL AND b.payee_vendor_id IS NOT NULL) x
          JOIN public.ga_vendors v ON v.id = x.vid GROUP BY v.id, v.name, v.status) y;
    RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('month', v_month, 'payees', v_out, 'no_payee_count', v_np, 'bills_masked', NOT v_can));
  END IF;
  SELECT * INTO v_v FROM public.ga_vendors WHERE id = v_vendor;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'VENDOR_NOT_FOUND', '找不到這個繳費單位'); END IF;
  SELECT jsonb_build_object('bill_count', count(*), 'eligible_count', count(*) FILTER (WHERE x.ok), 'eligible_amount', COALESCE(sum(x.amount) FILTER (WHERE x.ok), 0))
    INTO v_out FROM (SELECT b.amount, (public.ga_pay_ub_eligible(b, v_vendor, v_month, v_pr) ->> 'eligible')::boolean AS ok FROM public.ga_utility_bills b
                      WHERE b.payee_vendor_id = v_vendor AND b.billing_month = v_month AND b.deleted_at IS NULL) x;
  v_out := v_out || jsonb_build_object('month', v_month, 'vendor', jsonb_build_object('id', v_v.id, 'name', v_v.name, 'status', v_v.status), 'no_payee_count', v_np, 'bills_masked', NOT v_can);
  IF v_can THEN
    v_out := v_out || jsonb_build_object('bills', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', b.id, 'store_id', b.store_id, 'location_name', b.location_name, 'expense_type', b.expense_type, 'billing_month', b.billing_month,
          'identifier', nullif(public.ga_pay_ub_ident(b.service_identifier, b.equipment_serial, b.account_number), ''), 'service_label', b.service_label, 'amount', b.amount, 'due_date', b.due_date, 'paid_at', b.paid_at,
          'service_period_start', b.service_period_start, 'service_period_end', b.service_period_end,
          'period_days', CASE WHEN b.service_period_start IS NOT NULL THEN b.service_period_end - b.service_period_start + 1 END,
          'attachment_count', (SELECT count(*) FROM public.ga_resource_attachments a WHERE a.resource_type = 'UTILITY_BILL' AND a.resource_id = b.id AND a.deleted_at IS NULL),
          'eligible', (e.j ->> 'eligible')::boolean, 'code', e.j ->> 'code', 'reason', e.j ->> 'message', 'pr_no', e.j ->> 'pr_no')
        ORDER BY b.location_name, b.expense_type, public.ga_pay_ub_ident(b.service_identifier, b.equipment_serial, b.account_number), b.id)
        FROM public.ga_utility_bills b CROSS JOIN LATERAL (SELECT public.ga_pay_ub_eligible(b, v_vendor, v_month, v_pr) AS j) e
       WHERE b.payee_vendor_id = v_vendor AND b.billing_month = v_month AND b.deleted_at IS NULL), '[]'::jsonb));
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', v_out);
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_ub_autofill(p_payload jsonb, p_exclude_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_store uuid;
  v_loc text;
  v_type text;
  v_cat uuid;
  v_last public.ga_utility_bills%ROWTYPE;
  v_last_payee jsonb := NULL;
  v_ids jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  v_type := upper(COALESCE(public.ga_ub_txt(p, 'expense_type', 20, '費用類型'), ''));
  v_loc := lower(btrim(regexp_replace(normalize(COALESCE(public.ga_ub_txt(p, 'location_name', 120, '據點'), ''), NFKC), '\s+', ' ', 'g')));
  v_store := CASE WHEN (nullif(btrim(p ->> 'store_id'), '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (p ->> 'store_id')::uuid ELSE NULL END;
  IF v_type NOT IN ('WATER', 'ELECTRICITY', 'PHONE', 'INTERNET') OR (v_store IS NULL AND v_loc = '') THEN
    RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('last_payee', NULL, 'identifiers', '[]'::jsonb));
  END IF;
  SELECT s.value_text::uuid INTO v_cat FROM public.ga_workflow_settings s WHERE s.key = 'utility_payee_category_id';

  -- 同據點（有門市比 store_id；其他據點比正規化後的名稱）、同費用類型、未刪除的帳單。
  -- 1) 最近一筆（帳單月份、建立時間由新到舊）的繳費單位：已停用或不在公用事業清單時不帶入（last_payee 為 null）。
  SELECT * INTO v_last FROM public.ga_utility_bills d
   WHERE d.deleted_at IS NULL AND d.expense_type = v_type AND (p_exclude_id IS NULL OR d.id <> p_exclude_id)
     AND ((v_store IS NOT NULL AND d.store_id = v_store)
          OR (v_store IS NULL AND d.store_id IS NULL AND lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(d.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) = v_loc))
   ORDER BY d.billing_month DESC, d.created_at DESC, d.id LIMIT 1;
  IF FOUND AND v_last.payee_vendor_id IS NOT NULL THEN
    SELECT jsonb_build_object('vendor_id', v.id, 'vendor_name', v.name, 'tax_id', nullif(btrim(v.tax_id), ''), 'source_bill_id', v_last.id, 'source_billing_month', v_last.billing_month)
      INTO v_last_payee FROM public.ga_vendors v
     WHERE v.id = v_last.payee_vendor_id AND v.status = 'active' AND v_cat IS NOT NULL AND v_cat = ANY (v.service_category_ids);
  END IF;

  -- 2) 曾填過的識別號碼（服務識別號碼；去重不分大小寫與前後空白，最近使用在前，最多 50 個）與各號碼最近一筆帳單的帶入欄位。
  --    payee_vendor_id／payee_tax_id 只有「合作中的公用事業廠商」才給；否則 payee_vendor_id 為 null（名稱仍附上供顯示）。
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'service_identifier', x.service_identifier, 'billing_month', x.billing_month, 'bill_id', x.id, 'bill_count', x.n,
           'payee_vendor_id', CASE WHEN x.usable THEN x.pid END, 'payee_vendor_name', x.pname, 'payee_tax_id', CASE WHEN x.usable THEN x.ptax END,
           'account_number', x.account_number, 'service_label', x.service_label, 'equipment_serial', x.equipment_serial)
         ORDER BY x.billing_month DESC, x.created_at DESC, x.id), '[]'::jsonb)
    INTO v_ids
    FROM (SELECT l.*, v.id AS pid, v.name AS pname, nullif(btrim(v.tax_id), '') AS ptax,
                 (v.id IS NOT NULL AND v.status = 'active' AND v_cat IS NOT NULL AND v_cat = ANY (v.service_category_ids)) AS usable
            FROM (SELECT DISTINCT ON (s.k) s.*, count(*) OVER (PARTITION BY s.k) AS n
                    FROM (SELECT d.*, lower(btrim(d.service_identifier)) AS k FROM public.ga_utility_bills d
                           WHERE d.deleted_at IS NULL AND d.expense_type = v_type AND nullif(btrim(d.service_identifier), '') IS NOT NULL
                             AND (p_exclude_id IS NULL OR d.id <> p_exclude_id)
                             AND ((v_store IS NOT NULL AND d.store_id = v_store)
                                  OR (v_store IS NULL AND d.store_id IS NULL AND lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(d.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) = v_loc))) s
                   ORDER BY s.k, s.billing_month DESC, s.created_at DESC, s.id) l
            LEFT JOIN public.ga_vendors v ON v.id = l.payee_vendor_id
           ORDER BY l.billing_month DESC, l.created_at DESC, l.id LIMIT 50) x;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('last_payee', v_last_payee, 'identifiers', v_ids));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_pay_export_ub(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_vendor uuid;
  v_month text;
  v_status text;
  v_can_vendor boolean;
  v_can_bills boolean;
  v_count integer;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有匯出對帳資料的權限'); END IF;
  v_can_vendor := public.ga_pay_can_vendor(v_uid);
  v_can_bills := public.ga_ub_can_view(v_uid);
  v_vendor := public.ga_pay_uuid(v_f ->> 'vendor_id', '繳費單位', false);
  v_month := public.ga_pay_txt(v_f, 'month', 7, '月份');
  v_status := upper(public.ga_pay_txt(v_f, 'status', 10, '狀態'));
  IF v_month IS NULL OR v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '請選擇要匯出的月份（YYYY-MM）'); END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('DRAFT', 'SUBMITTED', 'PAID', 'VOID') THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '狀態篩選值錯誤'); END IF;
  IF v_can_bills THEN
    SELECT count(*) INTO v_count FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
     WHERE q.source = 'UTILITY' AND to_char(q.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') = v_month AND (v_vendor IS NULL OR q.vendor_id = v_vendor) AND (v_status IS NULL OR q.status = v_status);
  ELSE
    SELECT count(*) INTO v_count FROM public.ga_payment_requests q
     WHERE q.source = 'UTILITY' AND to_char(q.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') = v_month AND (v_vendor IS NULL OR q.vendor_id = v_vendor) AND (v_status IS NULL OR q.status = v_status);
  END IF;
  IF v_count > 5000 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_ROWS', '符合條件的明細有 ' || v_count || ' 筆，超過一次匯出的上限 5,000 筆，請縮小範圍（例如指定繳費單位或狀態）'); END IF;
  IF v_can_bills THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'pr_no', q.pr_no, 'status', q.status, 'created_at', q.created_at, 'vendor_name', q.vendor_name_snapshot, 'vendor_tax_id', CASE WHEN v_can_vendor THEN q.vendor_tax_id_snapshot END,
        'bank_name', CASE WHEN v_can_vendor THEN q.bank_snapshot ->> 'bank_name' END, 'bank_account', CASE WHEN v_can_vendor THEN q.bank_snapshot ->> 'bank_account' END,
        'bill_month', q.bill_month, 'location_name', l.location_name, 'expense_type', l.expense_type, 'billing_month', l.billing_month, 'identifier', l.identifier, 'service_label', l.service_label,
        'amount_total', l.claim_total, 'claim_total', l.claim_total, 'auto_mark_paid', q.auto_mark_paid, 'bills_masked', false,
        'paid_date', q.paid_date, 'pay_method', q.pay_method, 'paid_ref', q.paid_ref,
        'submitted_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.submitted_by), 'submitted_at', q.submitted_at,
        'paid_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.paid_by), 'paid_at', q.paid_at) ORDER BY q.created_at, q.pr_no, l.line_no), '[]'::jsonb)
      INTO v_rows FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
     WHERE q.source = 'UTILITY' AND to_char(q.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') = v_month AND (v_vendor IS NULL OR q.vendor_id = v_vendor) AND (v_status IS NULL OR q.status = v_status);
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'pr_no', q.pr_no, 'status', q.status, 'created_at', q.created_at, 'vendor_name', q.vendor_name_snapshot, 'vendor_tax_id', CASE WHEN v_can_vendor THEN q.vendor_tax_id_snapshot END,
        'bank_name', CASE WHEN v_can_vendor THEN q.bank_snapshot ->> 'bank_name' END, 'bank_account', CASE WHEN v_can_vendor THEN q.bank_snapshot ->> 'bank_account' END,
        'bill_month', q.bill_month, 'amount_total', q.amount_total, 'claim_total', q.amount_total, 'auto_mark_paid', q.auto_mark_paid, 'bills_masked', true,
        'paid_date', q.paid_date, 'pay_method', q.pay_method, 'paid_ref', q.paid_ref,
        'submitted_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.submitted_by), 'submitted_at', q.submitted_at,
        'paid_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.paid_by), 'paid_at', q.paid_at) ORDER BY q.created_at, q.pr_no), '[]'::jsonb)
      INTO v_rows FROM public.ga_payment_requests q
     WHERE q.source = 'UTILITY' AND to_char(q.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') = v_month AND (v_vendor IS NULL OR q.vendor_id = v_vendor) AND (v_status IS NULL OR q.status = v_status);
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_count, 'month', v_month, 'vendor_id', v_vendor, 'include_vendor_secret', v_can_vendor, 'source', 'UTILITY', 'bills_masked', NOT v_can_bills));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_pay_ub_json_ext(p_pr uuid, p_detail boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_can boolean := public.ga_ub_can_view(auth.uid());
  v_out jsonb;
BEGIN
  SELECT jsonb_build_object('bill_count', count(*), 'line_count', count(*), 'bills_masked', NOT v_can,
      'auto_marked_count', count(*) FILTER (WHERE b.paid_by_pr_id = p_pr), 'auto_reverted_count', count(*) FILTER (WHERE l.auto_reverted_at IS NOT NULL))
    INTO v_out FROM public.ga_payment_request_bill_lines l JOIN public.ga_utility_bills b ON b.id = l.bill_id WHERE l.pr_id = p_pr;
  IF p_detail AND v_can THEN
    v_out := v_out || jsonb_build_object('bill_lines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', l.id, 'line_no', l.line_no, 'bill_id', l.bill_id, 'store_id', l.store_id, 'location_name', l.location_name, 'expense_type', l.expense_type,
          'billing_month', l.billing_month, 'identifier', l.identifier, 'service_label', l.service_label, 'due_date', l.due_date,
          'service_period_start', l.service_period_start, 'service_period_end', l.service_period_end,
          'period_days', CASE WHEN l.service_period_start IS NOT NULL THEN l.service_period_end - l.service_period_start + 1 END, 'claim_total', l.claim_total, 'active', l.active,
          'bill_amount', b.amount, 'bill_paid_at', b.paid_at, 'bill_deleted', b.deleted_at IS NOT NULL, 'bill_paid_by_this', b.paid_by_pr_id = p_pr,
          'attachment_count', (SELECT count(*) FROM public.ga_resource_attachments a WHERE a.resource_type = 'UTILITY_BILL' AND a.resource_id = l.bill_id AND a.deleted_at IS NULL),
          'auto_paid_date', l.auto_paid_date, 'auto_reverted_at', l.auto_reverted_at, 'auto_revert_reason', l.auto_revert_reason) ORDER BY l.line_no)
        FROM public.ga_payment_request_bill_lines l JOIN public.ga_utility_bills b ON b.id = l.bill_id WHERE l.pr_id = p_pr), '[]'::jsonb));
  END IF;
  RETURN v_out;
END;
$function$;

-- 3. 文字替換的段落：依標記移除
DO $gabs$
DECLARE
  v_def text;
  v_new text;
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)'),
    ('public.ga_utility_bill_before_write()'),
    ('public.ga_ws_pay_ub_create(jsonb,text)'),
    ('public.ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)')) AS t(sig) LOOP
    v_def := replace(pg_get_functiondef(r.sig::regprocedure), E'\r', '');
    IF position('GABS-BEGIN' IN v_def) > 0 THEN
      v_new := regexp_replace(v_def, E'\n[ \t]*?-- GABS-BEGIN.*?-- GABS-END', '', 'g');
      IF position('GABS' IN v_new) > 0 OR v_new = v_def THEN RAISE EXCEPTION '函式 % 的 GABS 標記段落無法完整移除，請人工處理', r.sig; END IF;
      EXECUTE v_new;
    END IF;
  END LOOP;
END;
$gabs$;

-- 4. 觸發器與輔助函式
DROP TRIGGER IF EXISTS trg_ga_pay_ub_buyer_guard ON public.ga_payment_requests;
DROP TRIGGER IF EXISTS trg_ga_buyer_company_deactivate_unmap ON public.ga_buyer_companies;
DROP FUNCTION IF EXISTS public.ga_pay_ub_buyer_guard();
DROP FUNCTION IF EXISTS public.ga_buyer_company_deactivate_unmap();
DROP FUNCTION IF EXISTS public.ga_ub_draft_buyer_check(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_ub_resolve_buyer(uuid, text, text, text, uuid);
DROP FUNCTION IF EXISTS public.ga_ub_check_buyer(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_ub_store_buyer(uuid);
DROP FUNCTION IF EXISTS public.ga_ub_effective_buyer(uuid);

-- 5. 欄位與資料表
DROP INDEX IF EXISTS public.idx_ga_utility_bills_buyer_month;
ALTER TABLE public.ga_utility_bills DROP COLUMN IF EXISTS buyer_company_id;
DROP INDEX IF EXISTS public.idx_ga_payment_requests_split_batch;
ALTER TABLE public.ga_payment_requests DROP COLUMN IF EXISTS split_batch_key;
DROP TABLE IF EXISTS public.ga_buyer_company_stores;
DROP TABLE IF EXISTS public.ga_buyer_company_store_events;
DROP TABLE IF EXISTS public.ga_utility_bills_buyer_backfill_bak;

NOTIFY pgrst, 'reload schema';
