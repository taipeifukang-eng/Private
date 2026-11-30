-- 還原 20261130120000_ga_ub_autofill_kwh.sql（電費度數必填＋自動帶入＋報表度數）：四支既有函式還原成套用前的原版、移除新函式 ga_ws_ub_autofill。沒有資料會遺失。可重複執行。
DROP FUNCTION IF EXISTS public.ga_ws_ub_autofill(jsonb, uuid);

-- 原版 ga_ws_ub_save
CREATE OR REPLACE FUNCTION public.ga_ws_ub_save(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_confirm_paid_change boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_new boolean := p_id IS NULL;
  c public.ga_utility_bills%ROWTYPE;
  b public.ga_utility_bills%ROWTYPE;
  v_type text;
  v_month date;
  v_amount numeric;
  v_kwh numeric;
  v_store uuid;
  v_store_changed boolean := false;
  v_loc text;
  v_provider text;
  v_label text;
  v_ident text;
  v_account text;
  v_serial text;
  v_ref text;
  v_notes text;
  v_due date;
  v_paid date;
  v_ps date;
  v_pe date;
  v_changed jsonb := '[]'::jsonb;
  v_dup public.ga_utility_bills%ROWTYPE;
  v_anomaly jsonb;
  v_warn jsonb := '[]'::jsonb;
  s public.stores%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有新增或編輯水電網費的權限（需要水電話網費管理權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  IF NOT v_new THEN
    SELECT * INTO c FROM public.ga_utility_bills WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這筆帳單'); END IF;
    IF c.deleted_at IS NOT NULL THEN RETURN public.ga_rq_err(409, 'DELETED', '這筆帳單已被刪除，不能編輯'); END IF;
    IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再操作'); END IF;
    IF c.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這筆帳單剛被其他人修改，請重新載入後再操作'); END IF;
  END IF;

  v_type := CASE WHEN jsonb_exists(p, 'expense_type') THEN upper(public.ga_ub_txt(p, 'expense_type', 20, '費用類型')) ELSE c.expense_type END;
  IF v_type IS NULL OR v_type NOT IN ('WATER', 'ELECTRICITY', 'PHONE', 'INTERNET') THEN RETURN public.ga_rq_err(400, 'TYPE_REQUIRED', '請選擇費用類型'); END IF;
  v_month := CASE WHEN jsonb_exists(p, 'billing_month') THEN public.ga_ub_month(public.ga_ub_txt(p, 'billing_month', 10, '帳單月份')) ELSE c.billing_month END;
  IF v_month IS NULL THEN RETURN public.ga_rq_err(400, 'MONTH_REQUIRED', '請選擇帳單月份'); END IF;
  v_amount := CASE WHEN jsonb_exists(p, 'amount') THEN public.ga_ub_num(p, 'amount', '金額', true) ELSE c.amount END;
  IF v_amount IS NULL THEN RETURN public.ga_rq_err(400, 'AMOUNT_REQUIRED', '請輸入金額'); END IF;
  v_kwh := CASE WHEN jsonb_exists(p, 'electricity_kwh') THEN public.ga_ub_num(p, 'electricity_kwh', '用電度數', false) ELSE c.electricity_kwh END;
  IF v_type <> 'ELECTRICITY' THEN v_kwh := NULL; END IF;

  -- 據點：選了門市就同步 location_name；門市沒變時保留原本的名稱（含已停用門市的舊帳單）；新選門市必須是啟用中。
  v_store := CASE WHEN jsonb_exists(p, 'store_id') THEN CASE WHEN nullif(btrim(p ->> 'store_id'), '') IS NULL THEN NULL
      WHEN (p ->> 'store_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (p ->> 'store_id')::uuid
      ELSE public.ga_ub_bad_uuid() END ELSE c.store_id END;
  v_store_changed := v_new OR v_store IS DISTINCT FROM c.store_id;
  IF v_store IS NOT NULL THEN
    SELECT * INTO s FROM public.stores WHERE id = v_store;
    IF NOT FOUND THEN RETURN public.ga_rq_err(400, 'STORE_NOT_FOUND', '找不到選擇的門市，請重新整理後再試'); END IF;
    IF v_store_changed AND s.is_active IS NOT TRUE THEN RETURN public.ga_rq_err(400, 'STORE_INACTIVE', '這間門市已停用，不能新選；請改選其他據點'); END IF;
    v_loc := CASE WHEN v_store_changed THEN public.ga_ub_store_label(v_store) ELSE c.location_name END;
  ELSE
    v_loc := CASE WHEN jsonb_exists(p, 'location_name') THEN public.ga_ub_txt(p, 'location_name', 120, '據點') ELSE c.location_name END;
  END IF;
  IF v_loc IS NULL THEN RETURN public.ga_rq_err(400, 'LOCATION_REQUIRED', '請選擇或輸入據點'); END IF;

  v_provider := CASE WHEN jsonb_exists(p, 'provider_name') THEN public.ga_ub_txt(p, 'provider_name', 120, '供應商') ELSE c.provider_name END;
  v_label := CASE WHEN jsonb_exists(p, 'service_label') THEN public.ga_ub_txt(p, 'service_label', 120, '線路名稱') ELSE c.service_label END;
  v_ident := CASE WHEN jsonb_exists(p, 'service_identifier') THEN public.ga_ub_txt(p, 'service_identifier', 200, '服務識別號碼') ELSE c.service_identifier END;
  v_account := CASE WHEN jsonb_exists(p, 'account_number') THEN public.ga_ub_txt(p, 'account_number', 200, '客戶帳號') ELSE c.account_number END;
  v_serial := CASE WHEN jsonb_exists(p, 'equipment_serial') THEN public.ga_ub_txt(p, 'equipment_serial', 200, '設備序號') ELSE c.equipment_serial END;
  IF v_type <> 'INTERNET' THEN v_serial := NULL; END IF;
  IF v_type = 'INTERNET' AND v_ident IS NULL AND v_serial IS NULL THEN RETURN public.ga_rq_err(400, 'IDENT_REQUIRED', '網路費請至少填寫電路編號或設備序號'); END IF;
  IF v_type <> 'INTERNET' AND v_ident IS NULL THEN RETURN public.ga_rq_err(400, 'IDENT_REQUIRED', '請填寫服務識別號碼（水號、電號或電話號碼）'); END IF;
  v_ref := CASE WHEN jsonb_exists(p, 'reference_no') THEN public.ga_ub_txt(p, 'reference_no', 200, '銷帳編號') ELSE c.reference_no END;
  v_notes := CASE WHEN jsonb_exists(p, 'notes') THEN public.ga_ub_txt(p, 'notes', 1000, '備註') ELSE c.notes END;
  v_due := CASE WHEN jsonb_exists(p, 'due_date') THEN public.ga_ub_date(public.ga_ub_txt(p, 'due_date', 10, '繳費期限'), '繳費期限') ELSE c.due_date END;

  -- 計費期間（ga-bill-period）：起迄要一起填或一起留空；迄日不得早於起日；水費、電費必填（舊帳單沒有期間的，編輯時要求補填）；超過 70 天只提醒（warnings），不擋。
  v_ps := CASE WHEN jsonb_exists(p, 'service_period_start') THEN public.ga_ub_date(public.ga_ub_txt(p, 'service_period_start', 10, '計費起日'), '計費起日') ELSE c.service_period_start END;
  v_pe := CASE WHEN jsonb_exists(p, 'service_period_end') THEN public.ga_ub_date(public.ga_ub_txt(p, 'service_period_end', 10, '計費迄日'), '計費迄日') ELSE c.service_period_end END;
  IF (v_ps IS NULL) <> (v_pe IS NULL) THEN RETURN public.ga_rq_err(400, 'PERIOD_INCOMPLETE', '計費起日與迄日要一起填（或一起留空）'); END IF;
  IF v_ps IS NULL AND v_type IN ('WATER', 'ELECTRICITY') THEN
    RETURN public.ga_rq_err(400, 'PERIOD_REQUIRED', CASE WHEN v_new THEN '水費、電費請填寫計費期間（起日與迄日）' ELSE '水費、電費請填寫計費期間（起日與迄日）；這筆舊帳單原本沒有填，請這次一併補上' END);
  END IF;
  IF v_ps IS NOT NULL AND v_pe < v_ps THEN RETURN public.ga_rq_err(400, 'PERIOD_ORDER', '計費迄日不能早於起日'); END IF;
  IF v_ps IS NOT NULL AND (v_pe - v_ps + 1) > 70 THEN
    v_warn := v_warn || jsonb_build_object('warn', true, 'code', 'PERIOD_LONG', 'days', (v_pe - v_ps + 1), 'message', '計費期間共 ' || (v_pe - v_ps + 1) || ' 天，超過 70 天，請確認起迄日是否正確');
  END IF;

  -- 繳費日期：新增時可直接填；編輯時可修正日期，但不可用編輯清空（要改回待繳請用「改回待繳」）。日期或帳單月份有變動才檢查範圍（審查 A6）。
  v_paid := CASE WHEN jsonb_exists(p, 'paid_at') THEN public.ga_ub_date(public.ga_ub_txt(p, 'paid_at', 10, '繳費日期'), '繳費日期') ELSE c.paid_at END;
  IF NOT v_new AND c.paid_at IS NOT NULL AND v_paid IS NULL THEN RETURN public.ga_rq_err(400, 'USE_UNPAY', '要把已繳帳單改回待繳，請用「改回待繳」（會要求確認）'); END IF;
  IF v_paid IS NOT NULL AND (v_new OR v_paid IS DISTINCT FROM c.paid_at OR v_month IS DISTINCT FROM c.billing_month) THEN PERFORM public.ga_ub_check_paid_date(v_paid, v_month); END IF;

  -- 已繳帳單改關鍵欄位：要確認，並回原值。
  IF NOT v_new AND c.paid_at IS NOT NULL THEN
    IF v_amount IS DISTINCT FROM c.amount THEN v_changed := v_changed || to_jsonb('amount'::text); END IF;
    IF v_store IS DISTINCT FROM c.store_id OR v_loc IS DISTINCT FROM c.location_name THEN v_changed := v_changed || to_jsonb('location'::text); END IF;
    IF v_type IS DISTINCT FROM c.expense_type THEN v_changed := v_changed || to_jsonb('expense_type'::text); END IF;
    IF v_month IS DISTINCT FROM c.billing_month THEN v_changed := v_changed || to_jsonb('billing_month'::text); END IF;
    IF v_provider IS DISTINCT FROM c.provider_name THEN v_changed := v_changed || to_jsonb('provider_name'::text); END IF;
    IF v_ident IS DISTINCT FROM c.service_identifier OR v_serial IS DISTINCT FROM c.equipment_serial OR v_account IS DISTINCT FROM c.account_number THEN v_changed := v_changed || to_jsonb('identifier'::text); END IF;
    IF jsonb_array_length(v_changed) > 0 AND NOT COALESCE(p_confirm_paid_change, false) THEN
      RETURN public.ga_rq_err(409, 'PAID_CHANGE_CONFIRM_REQUIRED', '這筆帳單已繳費（' || c.paid_at || '），要修改金額或識別欄位，請確認後再送出', jsonb_build_object('original', public.ga_ub_original(c), 'changed_fields', v_changed));
    END IF;
  END IF;

  -- 重複：同據點、類型、月份、供應商、識別號碼已有一筆（未刪除、排除自己）。先以 advisory lock 序列化同一組鍵，避免兩人同時新增都通過檢查（審查 A1）。
  PERFORM pg_advisory_xact_lock(hashtext('ga_ub_dup:' || COALESCE(v_store::text, '') || '|' || lower(btrim(v_loc)) || '|' || v_type || '|' || v_month::text || '|' || lower(btrim(COALESCE(v_provider, ''))) || '|' || COALESCE(public.ga_ub_ident(v_ident, v_serial, v_account), '')));
  SELECT * INTO v_dup FROM public.ga_utility_bills d
   WHERE d.deleted_at IS NULL AND (v_new OR d.id <> c.id)
     AND COALESCE(d.store_id::text, '') = COALESCE(v_store::text, '') AND lower(btrim(d.location_name)) = lower(btrim(v_loc))
     AND d.expense_type = v_type AND d.billing_month = v_month AND lower(btrim(COALESCE(d.provider_name, ''))) = lower(btrim(COALESCE(v_provider, '')))
     AND public.ga_ub_ident(d.service_identifier, d.equipment_serial, d.account_number) = public.ga_ub_ident(v_ident, v_serial, v_account)
   LIMIT 1;
  IF FOUND THEN
    RETURN public.ga_rq_err(409, 'DUPLICATE_BILL', '這個據點、費用類型、月份、供應商與識別號碼已經有一筆帳單（金額 ' || public.ga_ub_money_text(v_dup.amount) || ' 元'
      || CASE WHEN v_dup.due_date IS NOT NULL THEN '、繳費期限 ' || v_dup.due_date ELSE '' END || CASE WHEN v_dup.paid_at IS NOT NULL THEN '、已繳費' ELSE '、尚未繳費' END
      || '），請直接編輯那一筆；補收或調整請改原帳單', jsonb_build_object('existing', jsonb_build_object('id', v_dup.id, 'amount', v_dup.amount, 'billing_month', v_dup.billing_month, 'due_date', v_dup.due_date,
        'paid_at', v_dup.paid_at, 'location_name', v_dup.location_name, 'expense_type', v_dup.expense_type)));
  END IF;

  IF v_new THEN
    INSERT INTO public.ga_utility_bills (store_id, location_name, expense_type, billing_month, provider_name, service_label, service_identifier, account_number, equipment_serial, amount, electricity_kwh, due_date, paid_at, reference_no, notes, service_period_start, service_period_end)
    VALUES (v_store, v_loc, v_type, v_month, v_provider, v_label, v_ident, v_account, v_serial, v_amount, v_kwh, v_due, v_paid, v_ref, v_notes, v_ps, v_pe) RETURNING * INTO b;
  ELSE
    UPDATE public.ga_utility_bills SET store_id = v_store, location_name = v_loc, expense_type = v_type, billing_month = v_month, provider_name = v_provider, service_label = v_label,
      service_identifier = v_ident, account_number = v_account, equipment_serial = v_serial, amount = v_amount, electricity_kwh = v_kwh, due_date = v_due, paid_at = v_paid, reference_no = v_ref, notes = v_notes,
      service_period_start = v_ps, service_period_end = v_pe
     WHERE id = c.id RETURNING * INTO b;
  END IF;

  -- GAUP-BEGIN
  IF jsonb_exists(p, 'payee_vendor_id') THEN
    DECLARE
      v_payee uuid := public.ga_pay_uuid(p ->> 'payee_vendor_id', '繳費單位', false);
    BEGIN
      IF v_payee IS DISTINCT FROM b.payee_vendor_id THEN
        IF v_payee IS NOT NULL THEN PERFORM public.ga_ub_check_payee(v_payee); END IF;
        UPDATE public.ga_utility_bills SET payee_vendor_id = v_payee WHERE id = b.id RETURNING * INTO b;
      END IF;
    END;
  END IF;
  -- GAUP-END
  v_anomaly := public.ga_ub_anomaly(b.store_id, b.location_name, b.expense_type, public.ga_ub_ident(b.service_identifier, b.equipment_serial, b.account_number), b.billing_month, b.amount, b.id);
  IF (v_anomaly ->> 'warn')::boolean THEN v_warn := jsonb_build_array(v_anomaly) || v_warn; END IF;
  RETURN jsonb_build_object('ok', true, 'status', CASE WHEN v_new THEN 201 ELSE 200 END, 'data', public.ga_ub_json(b.id), 'anomaly', v_anomaly, 'warnings', v_warn);
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 原版 ga_ws_ub_payees
CREATE OR REPLACE FUNCTION public.ga_ws_ub_payees()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_cat uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  SELECT s.value_text::uuid INTO v_cat FROM public.ga_workflow_settings s WHERE s.key = 'utility_payee_category_id';
  RETURN jsonb_build_object('ok', true, 'status', 200, 'category_id', v_cat,
    'data', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name) ORDER BY v.name, v.id) FROM public.ga_vendors v WHERE v.status = 'active' AND v_cat IS NOT NULL AND v_cat = ANY (v.service_category_ids)), '[]'::jsonb));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 原版 ga_ws_ub_report
CREATE OR REPLACE FUNCTION public.ga_ws_ub_report(p_mode text, p_year integer, p_period text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_start date;
  v_end date;
  v_q integer;
  v_rows jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN RETURN public.ga_rq_err(400, 'BAD_YEAR', '請選擇正確年度'); END IF;
  IF p_mode = 'month' THEN
    IF p_period IS NULL OR p_period !~ ('^' || p_year || '-(0[1-9]|1[0-2])$') THEN RETURN public.ga_rq_err(400, 'BAD_PERIOD', '請選擇正確月份'); END IF;
    v_start := (p_period || '-01')::date; v_end := (v_start + interval '1 month')::date;
  ELSIF p_mode = 'quarter' THEN
    IF p_period IS NULL OR p_period !~ '^[1-4]$' THEN RETURN public.ga_rq_err(400, 'BAD_PERIOD', '請選擇正確季度'); END IF;
    v_q := p_period::integer; v_start := make_date(p_year, (v_q - 1) * 3 + 1, 1); v_end := (v_start + interval '3 months')::date;
  ELSIF p_mode = 'year' THEN
    v_start := make_date(p_year, 1, 1); v_end := make_date(p_year + 1, 1, 1);
  ELSE
    RETURN public.ga_rq_err(400, 'BAD_MODE', '請選擇月、季或年報表');
  END IF;
  WITH bills AS (
    SELECT b.store_id, b.location_name, b.expense_type, b.amount, b.created_at, b.id,
           CASE WHEN b.store_id IS NOT NULL THEN 's:' || b.store_id::text
                ELSE 'o:' || lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(b.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) END AS gkey
      FROM public.ga_utility_bills b WHERE b.deleted_at IS NULL AND b.billing_month >= v_start AND b.billing_month < v_end
  ), agg AS (
    SELECT gkey, (array_agg(store_id))[1] AS store_id, (array_agg(COALESCE(nullif(btrim(location_name), ''), '未命名據點') ORDER BY created_at, id))[1] AS location_name,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'WATER'), 0) AS water, COALESCE(sum(amount) FILTER (WHERE expense_type = 'ELECTRICITY'), 0) AS electricity,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'PHONE'), 0) AS phone, COALESCE(sum(amount) FILTER (WHERE expense_type = 'INTERNET'), 0) AS internet,
           COALESCE(sum(amount), 0) AS total, count(*) AS bill_count
      FROM bills GROUP BY gkey
  ), merged AS (
    SELECT COALESCE(a.store_id, s.id) AS store_id, s.store_code,
           CASE WHEN s.id IS NOT NULL THEN s.store_code || ' ' || COALESCE(nullif(btrim(s.short_name), ''), s.store_name) ELSE a.location_name END AS location_name,
           COALESCE(a.water, 0) AS water, COALESCE(a.electricity, 0) AS electricity, COALESCE(a.phone, 0) AS phone, COALESCE(a.internet, 0) AS internet, COALESCE(a.total, 0) AS total, COALESCE(a.bill_count, 0) AS bill_count
      FROM agg a FULL JOIN (SELECT * FROM public.stores WHERE is_active IS TRUE) s ON a.gkey = 's:' || s.id::text
      WHERE a.gkey IS NOT NULL OR s.id IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('store_id', m.store_id, 'store_code', m.store_code, 'location_name', m.location_name, 'WATER', m.water, 'ELECTRICITY', m.electricity, 'PHONE', m.phone, 'INTERNET', m.internet,
           'total', m.total, 'bill_count', m.bill_count) ORDER BY m.total DESC, m.location_name), '[]'::jsonb),
         jsonb_build_object('WATER', COALESCE(sum(m.water), 0), 'ELECTRICITY', COALESCE(sum(m.electricity), 0), 'PHONE', COALESCE(sum(m.phone), 0), 'INTERNET', COALESCE(sum(m.internet), 0), 'total', COALESCE(sum(m.total), 0), 'bill_count', COALESCE(sum(m.bill_count), 0))
    INTO v_rows, v_totals FROM merged m;
  -- 帶 store_id 但門市已停用的帳單：agg 的 store_id 有值、但 s（只含啟用）沒對到，store_code 會是空；補上門市名稱。
  SELECT COALESCE(jsonb_agg(CASE WHEN r ->> 'store_code' IS NULL AND r ->> 'store_id' IS NOT NULL
      THEN r || jsonb_build_object('store_code', (SELECT st.store_code FROM public.stores st WHERE st.id = (r ->> 'store_id')::uuid), 'location_name', COALESCE(public.ga_ub_store_label((r ->> 'store_id')::uuid), r ->> 'location_name')) ELSE r END ORDER BY ord), '[]'::jsonb)
    INTO v_rows FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(r, ord);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'totals', v_totals, 'start', v_start, 'end', v_end));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 原版 ga_ws_ub_year_matrix
CREATE OR REPLACE FUNCTION public.ga_ws_ub_year_matrix(p_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_start date;
  v_end date;
  v_rows jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN RETURN public.ga_rq_err(400, 'BAD_YEAR', '請選擇正確年度'); END IF;
  v_start := make_date(p_year, 1, 1); v_end := make_date(p_year + 1, 1, 1);
  WITH bills AS (
    SELECT b.store_id, b.location_name, b.expense_type, b.amount, b.created_at, b.id, extract(month FROM b.billing_month)::integer AS mon,
           CASE WHEN b.store_id IS NOT NULL THEN 's:' || b.store_id::text
                ELSE 'o:' || lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(b.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) END AS gkey
      FROM public.ga_utility_bills b WHERE b.deleted_at IS NULL AND b.billing_month >= v_start AND b.billing_month < v_end
  ), names AS (
    SELECT gkey, (array_agg(store_id))[1] AS store_id, (array_agg(COALESCE(nullif(btrim(location_name), ''), '未命名據點') ORDER BY created_at, id))[1] AS location_name
      FROM bills GROUP BY gkey
  ), cells AS (
    SELECT gkey, mon,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'WATER'), 0) AS water, COALESCE(sum(amount) FILTER (WHERE expense_type = 'ELECTRICITY'), 0) AS electricity,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'PHONE'), 0) AS phone, COALESCE(sum(amount) FILTER (WHERE expense_type = 'INTERNET'), 0) AS internet,
           COALESCE(sum(amount), 0) AS total, count(*) AS bill_count
      FROM bills GROUP BY gkey, mon
  ), keys AS (
    SELECT COALESCE(n.gkey, 's:' || s.id::text) AS gkey, COALESCE(n.store_id, s.id) AS store_id, n.location_name
      FROM names n FULL JOIN (SELECT id FROM public.stores WHERE is_active IS TRUE) s ON n.gkey = 's:' || s.id::text
  ), full_cells AS (
    SELECT k.gkey, g.m, COALESCE(c.water, 0) AS water, COALESCE(c.electricity, 0) AS electricity, COALESCE(c.phone, 0) AS phone, COALESCE(c.internet, 0) AS internet,
           COALESCE(c.total, 0) AS total, COALESCE(c.bill_count, 0) AS bill_count
      FROM keys k CROSS JOIN generate_series(1, 12) AS g(m) LEFT JOIN cells c ON c.gkey = k.gkey AND c.mon = g.m
  ), per_key AS (
    SELECT k.gkey, k.store_id, st.store_code,
           CASE WHEN k.store_id IS NOT NULL THEN COALESCE(public.ga_ub_store_label(k.store_id), k.location_name) ELSE k.location_name END AS location_name,
           (SELECT jsonb_agg(jsonb_build_object('WATER', f.water, 'ELECTRICITY', f.electricity, 'PHONE', f.phone, 'INTERNET', f.internet, 'total', f.total, 'bill_count', f.bill_count) ORDER BY f.m)
              FROM full_cells f WHERE f.gkey = k.gkey) AS months
      FROM keys k LEFT JOIN public.stores st ON st.id = k.store_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('store_id', p.store_id, 'store_code', p.store_code, 'location_name', p.location_name, 'months', p.months) ORDER BY p.store_code NULLS LAST, p.location_name), '[]'::jsonb)
    INTO v_rows FROM per_key p;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('WATER', t.water, 'ELECTRICITY', t.electricity, 'PHONE', t.phone, 'INTERNET', t.internet, 'total', t.total, 'bill_count', t.bill_count) ORDER BY t.m), '[]'::jsonb)
    INTO v_totals
    FROM (SELECT g.m, COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'WATER'), 0) AS water, COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'ELECTRICITY'), 0) AS electricity,
                 COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'PHONE'), 0) AS phone, COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'INTERNET'), 0) AS internet,
                 COALESCE(sum(b.amount), 0) AS total, count(b.id) AS bill_count
            FROM generate_series(1, 12) AS g(m)
            LEFT JOIN public.ga_utility_bills b ON b.deleted_at IS NULL AND b.billing_month >= v_start AND b.billing_month < v_end AND extract(month FROM b.billing_month)::integer = g.m
           GROUP BY g.m) t;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('year', p_year, 'rows', v_rows, 'month_totals', v_totals));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

NOTIFY pgrst, 'reload schema';
