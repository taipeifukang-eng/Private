-- 【正式區草稿，尚未在正式區執行】水電請款依買受人拆單（ga-ub-buyer-split，使用者問卷 2026-11-30）。與 DEV 實測檔 supabase/workspace-dev/20261130160000_ga_ub_buyer_split.sql 內容相同（單元測試逐檔比對）。
--   套用前先執行 00-preview-before-apply.sql（只讀）；套用後執行 01-ga-buyer-split.verify.sql，每一列都要是 pass。
--   1. 水電帳單記買受人（ga_utility_bills.buyer_company_id）：登錄時依「同號碼上一筆帳單 → 門市預設買受人 → 公司預設」帶入，可手動改；NULL 視為公司預設。
--   2. 門市預設買受人：新表 ga_buyer_company_stores（一間門市最多對應一家買受人公司）、對應變更紀錄 ga_buyer_company_store_events（不可改刪）。
--      不改買受人公司的儲存／停用函式（統編查核那批改過 ga_ws_buyer_company_save）：公司停用時由觸發器自動清掉門市對應。
--   3. 建立水電請款單依帳單買受人分組：新函式 ga_ws_pay_ub_create_batch 一次建立多張（單一交易，全成功或全失敗；冪等鍵每組衍生）；一組時行為與單張建立相同。
--   4. 帳單買受人 ≠ 請款單買受人一律擋下（BILL_BUYER_MISMATCH「買受人不同」）：自動帶入、加帳單、換帳單、重新帶入、改請款單買受人、送出前、直接寫入明細、候選清單都檢查；反過來，草稿請款單內的帳單改買受人也當下擋下（ga_ub_draft_buyer_check，由帳單寫入觸發器呼叫）。
--   5. 既有帳單回填買受人（已在有效請款單內的以請款單買受人為準，其餘依門市對應→公司預設）；回填的帳單與結果（回填後的買受人、來源）記在 ga_utility_bills_buyer_backfill_bak（回填前一律是 NULL）。
--   6. 報表：新增買受人篩選與「排除加盟店」（新函式 ga_ws_ub_report_ex／ga_ws_ub_year_matrix_ex／ga_ws_ub_report_details_ex，舊函式與簽名完全不動）。
--   7. 新函式 ga_ws_ub_buyers（水電人員取買受人清單）、ga_ws_buyer_store_list／set（門市對應）、ga_ws_buyer_store_reapply（把門市的歷史帳單改成該買受人，可先試算）。
--   8. 既有函式修改：整支取代的先比對現行定義指紋（被別人改過就中止，不覆蓋）；用文字替換的（ga_ws_ub_save、ga_utility_bill_before_write、ga_ws_pay_ub_create／update）
--      以 GABS-BEGIN／GABS-END 標記，形狀不符就中止；已套用過的標記段落先移除再重新插入（所以可重複執行，也能升級）。不改 ga_ws_buyer_company_save／list／deactivate、不新增權限碼、不授權給任何角色。
--   可重複執行。還原：01-ga-buyer-split.rollback.sql。

-- ================================================================ 0. 前置檢查與現行定義指紋
DO $$
DECLARE
  r record;
  v text;
BEGIN
  IF to_regclass('public.ga_buyer_companies') IS NULL OR to_regclass('public.ga_utility_bills') IS NULL OR to_regclass('public.ga_payment_requests') IS NULL
     OR to_regclass('public.ga_payment_request_bill_lines') IS NULL OR to_regclass('public.stores') IS NULL
     OR to_regprocedure('public.ga_ib1_buyer_default_id()') IS NULL OR to_regprocedure('public.ga_ib1_events_immutable()') IS NULL
     OR to_regprocedure('public.ga_ib1_pay_set_buyer(uuid,jsonb)') IS NULL OR to_regprocedure('public.ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.ga_pay_ub_eligible(public.ga_utility_bills,uuid,date,uuid)') IS NULL OR to_regprocedure('public.ga_pay_ub_apply_bills(uuid,uuid,date,uuid[])') IS NULL
     OR to_regprocedure('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)') IS NULL OR to_regprocedure('public.ga_ws_ub_autofill(jsonb,uuid)') IS NULL
     OR to_regprocedure('public.ga_ws_pay_ub_create(jsonb,text)') IS NULL OR to_regprocedure('public.ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.ga_ws_ub_report(text,integer,text)') IS NULL OR to_regprocedure('public.ga_ws_ub_year_matrix(integer)') IS NULL
     OR to_regprocedure('public.ga_ws_ub_report_details(text,integer,text)') IS NULL OR to_regprocedure('public.ga_rq_raise(integer,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請先套用水電請款（G46）、買受人公司（ga-improve-b1）、計費期間、度數與自動帶入等前面的批次';
  END IF;
  -- 整支取代的函式：現行定義必須是設計時的樣子（或已套用過）；被其他批次改過就中止，不覆蓋別人的修改。
  FOR r IN SELECT * FROM (VALUES
    ('public.ga_pay_ub_eligible(public.ga_utility_bills,uuid,date,uuid)', '106453b843360778537579a051dc9d0c'),
    ('public.ga_pay_ub_lines_guard()', '54ad6c35fd36f38dc28f212a0d847b05'),
    ('public.ga_pay_ub_bill_lock_check(public.ga_utility_bills,public.ga_utility_bills)', 'ba47363a2587990d340c72c856dbb5bb'),
    ('public.ga_ub_json_ext(uuid)', '91946d8f83ad6d105183ed542992a2c0'),
    ('public.ga_ws_pay_ub_candidates(jsonb)', '0a0b8f5d533bcb9857777cc2c9f7b869'),
    ('public.ga_ws_ub_autofill(jsonb,uuid)', 'bfc09ad82e9f61dc46edfe7dd5fc0059'),
    ('public.ga_ws_pay_export_ub(jsonb)', 'bee6ba8ad2ed1472d78ae697e7518597'),
    ('public.ga_pay_ub_json_ext(uuid,boolean)', 'aad32a5b901f3f360bd6434755ba87a0')
  ) AS t(sig, fp) LOOP
    v := replace(pg_get_functiondef(r.sig::regprocedure), E'\r', '');
    IF position('GABS' IN v) = 0 AND md5(v) <> r.fp THEN
      RAISE EXCEPTION '函式 % 的現行定義與設計時不同（可能被其他批次修改過），為避免覆蓋已中止；請人工比對後再套用', r.sig;
    END IF;
  END LOOP;
END;
$$;

-- ================================================================ 1. 資料表與欄位
-- 門市預設買受人（一間門市最多一家）。公司只停用不刪除；測試清除公司時 CASCADE 帶走對應。
CREATE TABLE IF NOT EXISTS public.ga_buyer_company_stores (
  store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
  buyer_company_id uuid NOT NULL REFERENCES public.ga_buyer_companies(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_ga_buyer_company_stores_company ON public.ga_buyer_company_stores (buyer_company_id);

-- 對應變更紀錄（不可改刪；沒有外鍵，門市或公司被刪後紀錄仍在）。created_at 用 clock_timestamp，當作「對應清單版本」（任何新增、搬移、清除都會往前進）。
CREATE TABLE IF NOT EXISTS public.ga_buyer_company_store_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  from_company_id uuid,
  to_company_id uuid,
  event_type text NOT NULL CHECK (event_type IN ('set', 'move', 'clear', 'auto_clear', 'reapply')),
  actor_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_ga_bc_store_events_store ON public.ga_buyer_company_store_events (store_id, created_at);
DROP TRIGGER IF EXISTS trg_ga_bc_store_events_immutable ON public.ga_buyer_company_store_events;
CREATE TRIGGER trg_ga_bc_store_events_immutable BEFORE UPDATE OR DELETE ON public.ga_buyer_company_store_events FOR EACH ROW EXECUTE FUNCTION public.ga_ib1_events_immutable();

ALTER TABLE public.ga_buyer_company_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_buyer_company_store_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_buyer_company_stores FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ga_buyer_company_store_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_buyer_company_stores TO service_role;
GRANT ALL ON public.ga_buyer_company_store_events TO service_role;

-- 帳單買受人（NULL＝公司預設）。RESTRICT：公司被帳單參照就不能刪（只能停用）。
ALTER TABLE public.ga_utility_bills ADD COLUMN IF NOT EXISTS buyer_company_id uuid REFERENCES public.ga_buyer_companies(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_ga_utility_bills_buyer_month ON public.ga_utility_bills (buyer_company_id, billing_month) WHERE deleted_at IS NULL;

-- 一次建立多張請款單的批次鍵（同一批拆出來的請款單共用）。
ALTER TABLE public.ga_payment_requests ADD COLUMN IF NOT EXISTS split_batch_key text;
CREATE INDEX IF NOT EXISTS idx_ga_payment_requests_split_batch ON public.ga_payment_requests (split_batch_key) WHERE split_batch_key IS NOT NULL;

-- 回填備份：記錄「哪些帳單被回填、回填成哪家買受人（buyer_company_id 是回填後的值，不是回填前的值；回填前一律是 NULL）與來源」。要還原就把這些帳單的買受人設回 NULL。
CREATE TABLE IF NOT EXISTS public.ga_utility_bills_buyer_backfill_bak (
  bill_id uuid PRIMARY KEY,
  buyer_company_id uuid,
  source text NOT NULL CHECK (source IN ('REQUEST', 'STORE', 'DEFAULT')),
  filled_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_utility_bills_buyer_backfill_bak ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_utility_bills_buyer_backfill_bak FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_utility_bills_buyer_backfill_bak TO service_role;

-- ================================================================ 2. 輔助函式（內部用，不開放給登入者）
-- 有效買受人：NULL＝公司預設（沒有預設就仍是 NULL）。帳單與請款單用同一支比對。
CREATE OR REPLACE FUNCTION public.ga_ub_effective_buyer(p uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT COALESCE(p, public.ga_ib1_buyer_default_id()); $function$;

-- 門市預設買受人（只認啟用中的公司）。
CREATE OR REPLACE FUNCTION public.ga_ub_store_buyer(p_store uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT m.buyer_company_id FROM public.ga_buyer_company_stores m JOIN public.ga_buyer_companies c ON c.id = m.buyer_company_id AND c.is_active WHERE m.store_id = p_store; $function$;

-- 驗證買受人可用：存在，且（啟用中，或等於這筆原本的值）。
CREATE OR REPLACE FUNCTION public.ga_ub_check_buyer(p_buyer uuid, p_current uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_buyer IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ga_buyer_companies c WHERE c.id = p_buyer AND (c.is_active OR c.id = p_current)) THEN
    PERFORM public.ga_rq_raise(404, 'BUYER_NOT_FOUND', '找不到這家買受人公司，或已停用');
  END IF;
END;
$function$;

-- 草稿請款單內的帳單被改買受人：買受人與該請款單的買受人不同就擋下，請使用者先把帳單從請款單移出（已送出、已付款的由 ga_pay_ub_bill_lock_check 鎖定）。
-- 由帳單寫入觸發器（ga_utility_bill_before_write）呼叫，所以不管從帳單表單、API 還是直接寫入資料表都擋得到。
CREATE OR REPLACE FUNCTION public.ga_ub_draft_buyer_check(p_bill uuid, p_buyer uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_no text;
BEGIN
  SELECT q.pr_no INTO v_no FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.bill_id = p_bill AND l.active AND q.status = 'DRAFT' AND public.ga_ub_effective_buyer(q.buyer_company_id) IS DISTINCT FROM public.ga_ub_effective_buyer(p_buyer) LIMIT 1;
  IF v_no IS NOT NULL THEN
    PERFORM public.ga_rq_raise(409, 'BILL_BUYER_MISMATCH', '這筆帳單在草稿請款單 ' || v_no || ' 內，改買受人前請先把它從請款單移出');
  END IF;
END;
$function$;

-- 帳單新增時的伺服端決定（前端自動帶入只是預填；API 或直接呼叫沒帶買受人時由這裡保底）。
-- 順序：同據點（有門市比 store_id；其他據點比正規化名稱）＋同費用類型＋同服務識別號碼的最近一筆帳單的買受人（公司須啟用）→ 門市預設 → 公司預設。
CREATE OR REPLACE FUNCTION public.ga_ub_resolve_buyer(p_store uuid, p_loc text, p_type text, p_ident text, p_exclude uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_loc text := lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(p_loc), ''), '未命名據點'), NFKC), '\s+', ' ', 'g')));
  v_id uuid;
BEGIN
  IF nullif(btrim(COALESCE(p_ident, '')), '') IS NOT NULL THEN
    SELECT c.id INTO v_id FROM (
      SELECT d.buyer_company_id FROM public.ga_utility_bills d
       WHERE d.deleted_at IS NULL AND d.expense_type = p_type AND lower(btrim(d.service_identifier)) = lower(btrim(p_ident)) AND (p_exclude IS NULL OR d.id <> p_exclude)
         AND ((p_store IS NOT NULL AND d.store_id = p_store)
              OR (p_store IS NULL AND d.store_id IS NULL AND lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(d.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) = v_loc))
       ORDER BY d.billing_month DESC, d.created_at DESC, d.id LIMIT 1) x
      JOIN public.ga_buyer_companies c ON c.id = x.buyer_company_id AND c.is_active;
    IF v_id IS NOT NULL THEN RETURN jsonb_build_object('company_id', v_id, 'source', 'IDENT'); END IF;
  END IF;
  v_id := public.ga_ub_store_buyer(p_store);
  IF v_id IS NOT NULL THEN RETURN jsonb_build_object('company_id', v_id, 'source', 'STORE'); END IF;
  v_id := public.ga_ib1_buyer_default_id();
  IF v_id IS NOT NULL THEN RETURN jsonb_build_object('company_id', v_id, 'source', 'DEFAULT'); END IF;
  RETURN jsonb_build_object('company_id', NULL, 'source', NULL);
END;
$function$;

-- ================================================================ 3. 觸發器
-- 請款單的買受人被改掉時，內有的帳單買受人必須相符（改買受人、直接 UPDATE 都擋）。
-- 買受人只是從 NULL 凍結成預設公司 id（有效買受人沒變）時放行。
CREATE OR REPLACE FUNCTION public.ga_pay_ub_buyer_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_new uuid := public.ga_ub_effective_buyer(NEW.buyer_company_id);
  v_n integer;
BEGIN
  IF public.ga_ub_effective_buyer(OLD.buyer_company_id) IS NOT DISTINCT FROM v_new THEN RETURN NEW; END IF;
  SELECT count(*) INTO v_n FROM public.ga_payment_request_bill_lines l JOIN public.ga_utility_bills b ON b.id = l.bill_id
   WHERE l.pr_id = NEW.id AND l.active AND public.ga_ub_effective_buyer(b.buyer_company_id) IS DISTINCT FROM v_new;
  IF v_n > 0 THEN
    PERFORM public.ga_rq_raise(409, 'BILL_BUYER_MISMATCH', '請款單內有 ' || v_n || ' 張帳單的買受人與新的買受人不同，請先移除這些帳單或重新選擇帳單');
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_pay_ub_buyer_guard ON public.ga_payment_requests;
CREATE TRIGGER trg_ga_pay_ub_buyer_guard BEFORE UPDATE OF buyer_company_id ON public.ga_payment_requests FOR EACH ROW
  WHEN (NEW.source = 'UTILITY' AND NEW.buyer_company_id IS DISTINCT FROM OLD.buyer_company_id) EXECUTE FUNCTION public.ga_pay_ub_buyer_guard();

-- 買受人公司被停用：清掉它的門市對應並寫紀錄（涵蓋停用與儲存時取消啟用兩條路，不用改那兩支函式）。
CREATE OR REPLACE FUNCTION public.ga_buyer_company_deactivate_unmap() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO public.ga_buyer_company_store_events (store_id, from_company_id, to_company_id, event_type, actor_id, payload)
  SELECT m.store_id, m.buyer_company_id, NULL, 'auto_clear', auth.uid(), jsonb_build_object('reason', 'COMPANY_DEACTIVATED')
    FROM public.ga_buyer_company_stores m WHERE m.buyer_company_id = NEW.id;
  DELETE FROM public.ga_buyer_company_stores WHERE buyer_company_id = NEW.id;
  RETURN NULL;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_buyer_company_deactivate_unmap ON public.ga_buyer_companies;
CREATE TRIGGER trg_ga_buyer_company_deactivate_unmap AFTER UPDATE OF is_active ON public.ga_buyer_companies FOR EACH ROW
  WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION public.ga_buyer_company_deactivate_unmap();

-- ================================================================ 4. 回填既有帳單的買受人（可重複執行）
-- (1) 已在有效請款單（草稿、已送出、已付款）內的帳單：以該請款單的買受人為準。
INSERT INTO public.ga_utility_bills_buyer_backfill_bak (bill_id, buyer_company_id, source)
SELECT b.id, public.ga_ub_effective_buyer(q.buyer_company_id), 'REQUEST'
  FROM public.ga_utility_bills b
  JOIN public.ga_payment_request_bill_lines l ON l.bill_id = b.id AND l.active
  JOIN public.ga_payment_requests q ON q.id = l.pr_id
 WHERE b.buyer_company_id IS NULL AND public.ga_ub_effective_buyer(q.buyer_company_id) IS NOT NULL
ON CONFLICT (bill_id) DO NOTHING;
-- (2) 其餘未刪除帳單：門市對應（啟用中的公司）→ 公司預設。
INSERT INTO public.ga_utility_bills_buyer_backfill_bak (bill_id, buyer_company_id, source)
SELECT b.id, COALESCE(public.ga_ub_store_buyer(b.store_id), public.ga_ib1_buyer_default_id()),
       CASE WHEN public.ga_ub_store_buyer(b.store_id) IS NOT NULL THEN 'STORE' ELSE 'DEFAULT' END
  FROM public.ga_utility_bills b
 WHERE b.buyer_company_id IS NULL AND b.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM public.ga_utility_bills_buyer_backfill_bak k WHERE k.bill_id = b.id)
   AND COALESCE(public.ga_ub_store_buyer(b.store_id), public.ga_ib1_buyer_default_id()) IS NOT NULL
ON CONFLICT (bill_id) DO NOTHING;
-- (3) 寫入：帳單寫入觸發器要求登入身分與請款單鎖定檢查，同一交易內暫停、只改這一欄、立刻恢復（updated_at 不動，不會讓編輯中的人遇到 STALE）。
ALTER TABLE public.ga_utility_bills DISABLE TRIGGER trg_ga_utility_bills_before_write;
UPDATE public.ga_utility_bills b SET buyer_company_id = k.buyer_company_id
  FROM public.ga_utility_bills_buyer_backfill_bak k
 WHERE k.bill_id = b.id AND b.buyer_company_id IS NULL AND k.buyer_company_id IS NOT NULL;
ALTER TABLE public.ga_utility_bills ENABLE TRIGGER trg_ga_utility_bills_before_write;
DO $$
DECLARE
  v_req integer; v_store integer; v_def integer; v_null integer;
BEGIN
  SELECT count(*) FILTER (WHERE source = 'REQUEST'), count(*) FILTER (WHERE source = 'STORE'), count(*) FILTER (WHERE source = 'DEFAULT') INTO v_req, v_store, v_def FROM public.ga_utility_bills_buyer_backfill_bak;
  SELECT count(*) INTO v_null FROM public.ga_utility_bills WHERE buyer_company_id IS NULL AND deleted_at IS NULL;
  RAISE NOTICE '帳單買受人回填：依請款單 % 張、依門市對應 % 張、依公司預設 % 張；仍為空（沒有預設公司）% 張', v_req, v_store, v_def, v_null;
END;
$$;

-- ================================================================ 5. 既有函式整支取代（以 DEV 現行定義為基礎，只加買受人相關段落；標記 GABS）
CREATE OR REPLACE FUNCTION public.ga_pay_ub_eligible(b ga_utility_bills, p_vendor uuid, p_month date, p_pr uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name text;
  v_other text;
  v_req uuid;
  v_bill uuid;
  v_rname text;
  v_bname text;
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
  -- GABS：帳單買受人必須與請款單買受人相同（p_pr 為空＝預覽，不檢查；請款單不存在也不檢查）。放在最後，既有錯誤碼的優先順序不變。
  IF p_pr IS NOT NULL THEN
    SELECT public.ga_ub_effective_buyer(q.buyer_company_id) INTO v_req FROM public.ga_payment_requests q WHERE q.id = p_pr;
    IF FOUND THEN
      v_bill := public.ga_ub_effective_buyer(b.buyer_company_id);
      IF v_bill IS DISTINCT FROM v_req THEN
        SELECT name INTO v_bname FROM public.ga_buyer_companies WHERE id = v_bill;
        SELECT name INTO v_rname FROM public.ga_buyer_companies WHERE id = v_req;
        RETURN jsonb_build_object('eligible', false, 'code', 'BILL_BUYER_MISMATCH',
          'message', '買受人不同：這筆帳單是「' || COALESCE(v_bname, '未指定') || '」，這張請款單是「' || COALESCE(v_rname, '未指定') || '」（請款時系統會依買受人分成不同請款單）',
          'bill_buyer_name', v_bname, 'request_buyer_name', v_rname);
      END IF;
    END IF;
  END IF;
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
      -- GABS：買受人不同的帳單不能放進這張請款單（擋直接寫入明細）
      IF public.ga_ub_effective_buyer(b.buyer_company_id) IS DISTINCT FROM public.ga_ub_effective_buyer(q.buyer_company_id) THEN
        PERFORM public.ga_rq_raise(409, 'BILL_BUYER_MISMATCH', '這筆帳單的買受人與請款單的買受人不同，不能放進這張請款單');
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
  IF (n.amount, n.payee_vendor_id, n.billing_month, n.expense_type, n.store_id, n.location_name, n.service_identifier, n.equipment_serial, n.account_number, n.deleted_at IS NOT NULL, n.buyer_company_id) /* GABS */
     IS DISTINCT FROM (o.amount, o.payee_vendor_id, o.billing_month, o.expense_type, o.store_id, o.location_name, o.service_identifier, o.equipment_serial, o.account_number, o.deleted_at IS NOT NULL, o.buyer_company_id) THEN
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
    -- GABS：買受人（buyer_company_id 是帳單存的原值；名稱與統編取有效買受人＝NULL 時是公司預設）
    'buyer_company_id', b.buyer_company_id, 'buyer_name', (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(b.buyer_company_id)), 'buyer_tax_id', (SELECT c.tax_id FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(b.buyer_company_id)),
    'payee_vendor_name', (SELECT v.name FROM public.ga_vendors v WHERE v.id = b.payee_vendor_id),
    'paid_by_pr_id', b.paid_by_pr_id,
    'paid_by_pr_no', CASE WHEN public.ga_pay_can_view(auth.uid()) THEN (SELECT q.pr_no FROM public.ga_payment_requests q WHERE q.id = b.paid_by_pr_id) END,
    'attachment_count', (SELECT count(*) FROM public.ga_resource_attachments a WHERE a.resource_type = 'UTILITY_BILL' AND a.resource_id = b.id AND a.deleted_at IS NULL),
    'payment_request', (SELECT CASE WHEN public.ga_pay_can_view(auth.uid())
                                   THEN jsonb_build_object('in_request', true, 'id', q.id, 'pr_no', q.pr_no, 'status', q.status, 'auto_mark_paid', q.auto_mark_paid)
                                   ELSE jsonb_build_object('in_request', true) END
                          FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id WHERE l.bill_id = b.id AND l.active LIMIT 1),
    'locked', COALESCE((SELECT CASE WHEN q.auto_mark_paid THEN '["amount","payee_vendor_id","billing_month","expense_type","location","identifier","delete","buyer_company_id","paid_at"]'::jsonb
                                    ELSE '["amount","payee_vendor_id","billing_month","expense_type","location","identifier","delete","buyer_company_id"]'::jsonb END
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
  v_groups jsonb;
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
  -- GABS：可請款帳單依買受人分組（建立請款單時系統依這個分組一次建立多張；沒有水電檢視權限也回張數與金額）。排序與建立時相同：預設公司、排序、建立時間，沒有買受人的最後。
  SELECT COALESCE(jsonb_agg(jsonb_build_object('buyer_company_id', g.bid, 'buyer_name', g.nm, 'buyer_tax_id', g.tx, 'is_default', g.isd, 'bill_count', g.n, 'amount', g.amt) ORDER BY g.isd DESC, g.so, g.ca, g.bid), '[]'::jsonb)
    INTO v_groups
    FROM (SELECT public.ga_ub_effective_buyer(b.buyer_company_id) AS bid, c.name AS nm, c.tax_id AS tx, COALESCE(c.is_default, false) AS isd, c.sort_order AS so, c.created_at AS ca,
                 count(*) AS n, COALESCE(sum(b.amount), 0) AS amt
            FROM public.ga_utility_bills b LEFT JOIN public.ga_buyer_companies c ON c.id = public.ga_ub_effective_buyer(b.buyer_company_id)
           WHERE b.payee_vendor_id = v_vendor AND b.billing_month = v_month AND b.deleted_at IS NULL AND (public.ga_pay_ub_eligible(b, v_vendor, v_month, v_pr) ->> 'eligible')::boolean
           GROUP BY 1, 2, 3, 4, 5, 6) g;
  v_out := v_out || jsonb_build_object('groups', v_groups);
  IF v_can THEN
    v_out := v_out || jsonb_build_object('bills', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', b.id, 'store_id', b.store_id, 'location_name', b.location_name, 'expense_type', b.expense_type, 'billing_month', b.billing_month,
          'identifier', nullif(public.ga_pay_ub_ident(b.service_identifier, b.equipment_serial, b.account_number), ''), 'service_label', b.service_label, 'amount', b.amount, 'due_date', b.due_date, 'paid_at', b.paid_at,
          'service_period_start', b.service_period_start, 'service_period_end', b.service_period_end,
          'period_days', CASE WHEN b.service_period_start IS NOT NULL THEN b.service_period_end - b.service_period_start + 1 END,
          'attachment_count', (SELECT count(*) FROM public.ga_resource_attachments a WHERE a.resource_type = 'UTILITY_BILL' AND a.resource_id = b.id AND a.deleted_at IS NULL),
          'eligible', (e.j ->> 'eligible')::boolean, 'code', e.j ->> 'code', 'reason', e.j ->> 'message', 'pr_no', e.j ->> 'pr_no',
          'buyer_company_id', public.ga_ub_effective_buyer(b.buyer_company_id), 'buyer_name', (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(b.buyer_company_id)), 'buyer_tax_id', (SELECT c.tax_id FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(b.buyer_company_id)))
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
  v_store_buyer jsonb := NULL;
  v_default_buyer jsonb := NULL;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  v_type := upper(COALESCE(public.ga_ub_txt(p, 'expense_type', 20, '費用類型'), ''));
  v_loc := lower(btrim(regexp_replace(normalize(COALESCE(public.ga_ub_txt(p, 'location_name', 120, '據點'), ''), NFKC), '\s+', ' ', 'g')));
  v_store := CASE WHEN (nullif(btrim(p ->> 'store_id'), '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (p ->> 'store_id')::uuid ELSE NULL END;
  -- GABS：門市預設買受人與公司預設（只認啟用中的公司）；前端依「同號碼上一筆 → 門市預設 → 公司預設」決定帶入哪一個。
  SELECT jsonb_build_object('company_id', c.id, 'name', c.name, 'tax_id', c.tax_id) INTO v_default_buyer FROM public.ga_buyer_companies c WHERE c.id = public.ga_ib1_buyer_default_id();
  IF v_store IS NOT NULL THEN
    SELECT jsonb_build_object('company_id', c.id, 'name', c.name, 'tax_id', c.tax_id) INTO v_store_buyer FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_store_buyer(v_store);
  END IF;
  IF v_type NOT IN ('WATER', 'ELECTRICITY', 'PHONE', 'INTERNET') OR (v_store IS NULL AND v_loc = '') THEN
    RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('last_payee', NULL, 'identifiers', '[]'::jsonb, 'store_buyer', v_store_buyer, 'default_buyer', v_default_buyer));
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
           'account_number', x.account_number, 'service_label', x.service_label, 'equipment_serial', x.equipment_serial, 'buyer_company_id', x.bid, 'buyer_name', x.bname, 'buyer_tax_id', x.btax)
         ORDER BY x.billing_month DESC, x.created_at DESC, x.id), '[]'::jsonb)
    INTO v_ids
    FROM (SELECT l.*, v.id AS pid, v.name AS pname, nullif(btrim(v.tax_id), '') AS ptax, bc.id AS bid, bc.name AS bname, bc.tax_id AS btax,
                 (v.id IS NOT NULL AND v.status = 'active' AND v_cat IS NOT NULL AND v_cat = ANY (v.service_category_ids)) AS usable
            FROM (SELECT DISTINCT ON (s.k) s.*, count(*) OVER (PARTITION BY s.k) AS n
                    FROM (SELECT d.*, lower(btrim(d.service_identifier)) AS k FROM public.ga_utility_bills d
                           WHERE d.deleted_at IS NULL AND d.expense_type = v_type AND nullif(btrim(d.service_identifier), '') IS NOT NULL
                             AND (p_exclude_id IS NULL OR d.id <> p_exclude_id)
                             AND ((v_store IS NOT NULL AND d.store_id = v_store)
                                  OR (v_store IS NULL AND d.store_id IS NULL AND lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(d.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) = v_loc))) s
                   ORDER BY s.k, s.billing_month DESC, s.created_at DESC, s.id) l
            LEFT JOIN public.ga_vendors v ON v.id = l.payee_vendor_id
            LEFT JOIN public.ga_buyer_companies bc ON bc.id = l.buyer_company_id AND bc.is_active
           ORDER BY l.billing_month DESC, l.created_at DESC, l.id LIMIT 50) x;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('last_payee', v_last_payee, 'identifiers', v_ids, 'store_buyer', v_store_buyer, 'default_buyer', v_default_buyer));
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
        'bill_month', q.bill_month, /* GABS */ 'buyer_name', COALESCE(q.buyer_title_snapshot, (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(q.buyer_company_id))), 'buyer_tax_id', COALESCE(q.buyer_tax_id_snapshot, (SELECT c.tax_id FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(q.buyer_company_id))), 'location_name', l.location_name, 'expense_type', l.expense_type, 'billing_month', l.billing_month, 'identifier', l.identifier, 'service_label', l.service_label,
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
        'bill_month', q.bill_month, 'buyer_name', COALESCE(q.buyer_title_snapshot, (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(q.buyer_company_id))), 'buyer_tax_id', COALESCE(q.buyer_tax_id_snapshot, (SELECT c.tax_id FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(q.buyer_company_id))), 'amount_total', q.amount_total, 'claim_total', q.amount_total, 'auto_mark_paid', q.auto_mark_paid, 'bills_masked', true,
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
      'auto_marked_count', count(*) FILTER (WHERE b.paid_by_pr_id = p_pr), 'auto_reverted_count', count(*) FILTER (WHERE l.auto_reverted_at IS NOT NULL),
      /* GABS：同一批拆單建立的其他請款單 */
      'split_batch_key', (SELECT x.split_batch_key FROM public.ga_payment_requests x WHERE x.id = p_pr),
      'split_siblings', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'pr_no', s.pr_no, 'status', s.status, 'amount_total', s.amount_total,
                                    'buyer_name', COALESCE(s.buyer_title_snapshot, (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(s.buyer_company_id)))) ORDER BY s.pr_no)
                                    FROM public.ga_payment_requests s WHERE s.split_batch_key = (SELECT x.split_batch_key FROM public.ga_payment_requests x WHERE x.id = p_pr) AND s.id <> p_pr), '[]'::jsonb))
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

-- ================================================================ 6. 既有函式：讀出現行定義做文字替換（錨點必須剛好出現一次；已有 GABS-BEGIN 標記就略過）
CREATE OR REPLACE FUNCTION public.ga_gabs_swap(p_def text, p_old text, p_new text, p_label text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE
  v_old text := replace(p_old, E'\r', '');
  v_new text := replace(p_new, E'\r', '');
  v_n integer;
BEGIN
  v_n := (length(p_def) - length(replace(p_def, v_old, ''))) / greatest(length(v_old), 1);
  IF v_n <> 1 THEN RAISE EXCEPTION '% 現行定義的錨點出現 % 次（預期 1 次），形狀與預期不同，請人工修改', p_label, v_n; END IF;
  RETURN replace(p_def, v_old, v_new);
END;
$f$;

DO $gabs$
DECLARE
  v_def text;
  v_cur text;
BEGIN
  -- 以下四支：已套用過的舊版標記段落先整段移除再重新插入（可重複執行，也能把已套用的段落升級成新版；內容沒變就不重寫函式）。
  -- ga_ws_ub_save：帳單儲存時處理買受人（有帶才處理；新增沒帶由伺服端依序決定；編輯沒帶或空白＝不動）
  v_cur := replace(pg_get_functiondef('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)'::regprocedure), E'\r', '');
  v_def := regexp_replace(v_cur, E'\n[ \t]*?-- GABS-BEGIN.*?-- GABS-END', '', 'g');
  v_def := public.ga_gabs_swap(v_def, $gabso$  -- GAUP-END
  v_anomaly := public.ga_ub_anomaly($gabso$, $gabsn$  -- GAUP-END
  -- GABS-BEGIN
  DECLARE
    v_buyer uuid;
    v_buyer_given boolean := jsonb_exists(p, 'buyer_company_id') AND nullif(btrim(COALESCE(p ->> 'buyer_company_id', '')), '') IS NOT NULL;
  BEGIN
    IF v_buyer_given THEN
      v_buyer := public.ga_pay_uuid(p ->> 'buyer_company_id', '買受人公司', true);
      IF v_buyer IS DISTINCT FROM b.buyer_company_id THEN
        PERFORM public.ga_ub_check_buyer(v_buyer, b.buyer_company_id);
        UPDATE public.ga_utility_bills SET buyer_company_id = v_buyer WHERE id = b.id RETURNING * INTO b;
      END IF;
    ELSIF v_new THEN
      v_buyer := (public.ga_ub_resolve_buyer(b.store_id, b.location_name, b.expense_type, b.service_identifier, b.id) ->> 'company_id')::uuid;
      IF v_buyer IS NOT NULL THEN
        UPDATE public.ga_utility_bills SET buyer_company_id = v_buyer WHERE id = b.id RETURNING * INTO b;
      END IF;
    END IF;
  END;
  -- GABS-END
  v_anomaly := public.ga_ub_anomaly($gabsn$, 'public.ga_ws_ub_save 儲存買受人');
  IF v_def IS DISTINCT FROM v_cur THEN EXECUTE v_def; END IF;

  -- ga_utility_bill_before_write：直接寫入資料表時也驗證買受人存在且啟用（或等於原值）；帳單在草稿請款單內時，買受人與請款單不同就擋下
  v_cur := replace(pg_get_functiondef('public.ga_utility_bill_before_write()'::regprocedure), E'\r', '');
  v_def := regexp_replace(v_cur, E'\n[ \t]*?-- GABS-BEGIN.*?-- GABS-END', '', 'g');
  v_def := public.ga_gabs_swap(v_def, $gabso$    PERFORM public.ga_ub_check_payee(NEW.payee_vendor_id);
  END IF;$gabso$, $gabsn$    PERFORM public.ga_ub_check_payee(NEW.payee_vendor_id);
  END IF;
  -- GABS-BEGIN
  IF NEW.buyer_company_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.buyer_company_id IS DISTINCT FROM OLD.buyer_company_id) THEN
    PERFORM public.ga_ub_check_buyer(NEW.buyer_company_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.buyer_company_id END);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.buyer_company_id IS DISTINCT FROM OLD.buyer_company_id THEN
    PERFORM public.ga_ub_draft_buyer_check(NEW.id, NEW.buyer_company_id);
  END IF;
  -- GABS-END$gabsn$, 'public.ga_utility_bill_before_write 買受人驗證');
  IF v_def IS DISTINCT FROM v_cur THEN EXECUTE v_def; END IF;

  -- ga_ws_pay_ub_create（單張建立，舊路徑保留）：買受人先於自動帶入與加帳單設定好，帳單買受人檢查才有依據
  v_cur := replace(pg_get_functiondef('public.ga_ws_pay_ub_create(jsonb,text)'::regprocedure), E'\r', '');
  v_def := regexp_replace(v_cur, E'\n[ \t]*?-- GABS-BEGIN.*?-- GABS-END', '', 'g');
  v_def := public.ga_gabs_swap(v_def, $gabso$RETURNING * INTO q;
  IF v_ids IS NULL THEN$gabso$, $gabsn$RETURNING * INTO q;
  -- GABS-BEGIN
  PERFORM public.ga_ib1_pay_set_buyer(q.id, p);
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = q.id;
  -- GABS-END
  IF v_ids IS NULL THEN$gabsn$, 'public.ga_ws_pay_ub_create 先設買受人');
  IF v_def IS DISTINCT FROM v_cur THEN EXECUTE v_def; END IF;

  -- ga_ws_pay_ub_update：同一次呼叫換帳單時，舊明細先清、買受人先設，再帶入新帳單
  v_cur := replace(pg_get_functiondef('public.ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)'::regprocedure), E'\r', '');
  v_def := regexp_replace(v_cur, E'\n[ \t]*?-- GABS-BEGIN.*?-- GABS-END', '', 'g');
  v_def := public.ga_gabs_swap(v_def, $gabso$  IF p ? 'bill_ids' OR COALESCE((p ->> 'refresh')::boolean, false) THEN
    PERFORM public.ga_pay_ub_apply_bills($gabso$, $gabsn$  -- GABS-BEGIN
  IF p ? 'bill_ids' THEN DELETE FROM public.ga_payment_request_bill_lines WHERE pr_id = q.id; END IF;
  PERFORM public.ga_ib1_pay_set_buyer(q.id, p);
  -- GABS-END
  IF p ? 'bill_ids' OR COALESCE((p ->> 'refresh')::boolean, false) THEN
    PERFORM public.ga_pay_ub_apply_bills($gabsn$, 'public.ga_ws_pay_ub_update 先設買受人');
  IF v_def IS DISTINCT FROM v_cur THEN EXECUTE v_def; END IF;
END;
$gabs$;
DROP FUNCTION IF EXISTS public.ga_gabs_swap(text, text, text, text);

-- ================================================================ 6b. 報表（新增 _ex 三支，舊函式與簽名不動；預設公司 id 先取一次放進變數，篩選條件才不用每一列都呼叫函式）
CREATE OR REPLACE FUNCTION public.ga_ws_ub_report_ex(p_mode text, p_year integer, p_period text DEFAULT NULL::text, p_buyer uuid DEFAULT NULL::uuid, p_exclude_franchise boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_defb uuid := public.ga_ib1_buyer_default_id();
  v_start date;
  v_end date;
  v_q integer;
  v_rows jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN RETURN public.ga_rq_err(400, 'BAD_YEAR', '請選擇正確年度'); END IF;
  IF p_buyer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE id = p_buyer) THEN RETURN public.ga_rq_err(404, 'BUYER_NOT_FOUND', '找不到這家買受人公司'); END IF;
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
    SELECT b.store_id, b.location_name, b.expense_type, b.amount, b.electricity_kwh, b.created_at, b.id,
           CASE WHEN b.store_id IS NOT NULL THEN 's:' || b.store_id::text
                ELSE 'o:' || lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(b.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) END AS gkey
      FROM public.ga_utility_bills b WHERE b.deleted_at IS NULL AND b.billing_month >= v_start AND b.billing_month < v_end AND (p_buyer IS NULL OR COALESCE(b.buyer_company_id, v_defb) IS NOT DISTINCT FROM p_buyer) AND (NOT COALESCE(p_exclude_franchise, false) OR NOT EXISTS (SELECT 1 FROM public.stores fs WHERE fs.id = b.store_id AND fs.is_franchise IS TRUE))
  ), agg AS (
    SELECT gkey, (array_agg(store_id))[1] AS store_id, (array_agg(COALESCE(nullif(btrim(location_name), ''), '未命名據點') ORDER BY created_at, id))[1] AS location_name,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'WATER'), 0) AS water, COALESCE(sum(amount) FILTER (WHERE expense_type = 'ELECTRICITY'), 0) AS electricity,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'PHONE'), 0) AS phone, COALESCE(sum(amount) FILTER (WHERE expense_type = 'INTERNET'), 0) AS internet,
           COALESCE(sum(amount), 0) AS total, count(*) AS bill_count,
           COALESCE(sum(electricity_kwh) FILTER (WHERE expense_type = 'ELECTRICITY'), 0) AS el_kwh, count(*) FILTER (WHERE expense_type = 'ELECTRICITY') AS el_count,
           count(*) FILTER (WHERE expense_type = 'ELECTRICITY' AND electricity_kwh IS NULL) AS el_missing
      FROM bills GROUP BY gkey
  ), merged AS (
    SELECT COALESCE(a.store_id, s.id) AS store_id, s.store_code,
           CASE WHEN s.id IS NOT NULL THEN s.store_code || ' ' || COALESCE(nullif(btrim(s.short_name), ''), s.store_name) ELSE a.location_name END AS location_name,
           COALESCE(a.water, 0) AS water, COALESCE(a.electricity, 0) AS electricity, COALESCE(a.phone, 0) AS phone, COALESCE(a.internet, 0) AS internet, COALESCE(a.total, 0) AS total, COALESCE(a.bill_count, 0) AS bill_count,
           COALESCE(a.el_kwh, 0) AS el_kwh, COALESCE(a.el_count, 0) AS el_count, COALESCE(a.el_missing, 0) AS el_missing
      FROM agg a FULL JOIN (SELECT * FROM public.stores WHERE is_active IS TRUE AND p_buyer IS NULL AND (NOT COALESCE(p_exclude_franchise, false) OR is_franchise IS NOT TRUE)) s ON a.gkey = 's:' || s.id::text
      WHERE a.gkey IS NOT NULL OR s.id IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('store_id', m.store_id, 'store_code', m.store_code, 'location_name', m.location_name, 'WATER', m.water, 'ELECTRICITY', m.electricity, 'PHONE', m.phone, 'INTERNET', m.internet,
           'total', m.total, 'bill_count', m.bill_count,
           'electricity_kwh', m.el_kwh, 'electricity_bill_count', m.el_count, 'electricity_kwh_missing', m.el_missing) ORDER BY m.total DESC, m.location_name), '[]'::jsonb),
         jsonb_build_object('WATER', COALESCE(sum(m.water), 0), 'ELECTRICITY', COALESCE(sum(m.electricity), 0), 'PHONE', COALESCE(sum(m.phone), 0), 'INTERNET', COALESCE(sum(m.internet), 0), 'total', COALESCE(sum(m.total), 0), 'bill_count', COALESCE(sum(m.bill_count), 0),
           'electricity_kwh', COALESCE(sum(m.el_kwh), 0), 'electricity_bill_count', COALESCE(sum(m.el_count), 0), 'electricity_kwh_missing', COALESCE(sum(m.el_missing), 0))
    INTO v_rows, v_totals FROM merged m;
  -- 帶 store_id 但門市已停用的帳單：agg 的 store_id 有值、但 s（只含啟用）沒對到，store_code 會是空；補上門市名稱。
  SELECT COALESCE(jsonb_agg(CASE WHEN r ->> 'store_code' IS NULL AND r ->> 'store_id' IS NOT NULL
      THEN r || jsonb_build_object('store_code', (SELECT st.store_code FROM public.stores st WHERE st.id = (r ->> 'store_id')::uuid), 'location_name', COALESCE(public.ga_ub_store_label((r ->> 'store_id')::uuid), r ->> 'location_name')) ELSE r END ORDER BY ord), '[]'::jsonb)
    INTO v_rows FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(r, ord);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'totals', v_totals, 'start', v_start, 'end', v_end, 'filters', jsonb_build_object('buyer_company_id', p_buyer, 'buyer_name', (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = p_buyer), 'exclude_franchise', COALESCE(p_exclude_franchise, false))));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_ub_year_matrix_ex(p_year integer, p_buyer uuid DEFAULT NULL::uuid, p_exclude_franchise boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_defb uuid := public.ga_ib1_buyer_default_id();
  v_start date;
  v_end date;
  v_rows jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN RETURN public.ga_rq_err(400, 'BAD_YEAR', '請選擇正確年度'); END IF;
  IF p_buyer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE id = p_buyer) THEN RETURN public.ga_rq_err(404, 'BUYER_NOT_FOUND', '找不到這家買受人公司'); END IF;
  v_start := make_date(p_year, 1, 1); v_end := make_date(p_year + 1, 1, 1);
  WITH bills AS (
    SELECT b.store_id, b.location_name, b.expense_type, b.amount, b.electricity_kwh, b.created_at, b.id, extract(month FROM b.billing_month)::integer AS mon,
           CASE WHEN b.store_id IS NOT NULL THEN 's:' || b.store_id::text
                ELSE 'o:' || lower(btrim(regexp_replace(normalize(COALESCE(nullif(btrim(b.location_name), ''), '未命名據點'), NFKC), '\s+', ' ', 'g'))) END AS gkey
      FROM public.ga_utility_bills b WHERE b.deleted_at IS NULL AND b.billing_month >= v_start AND b.billing_month < v_end AND (p_buyer IS NULL OR COALESCE(b.buyer_company_id, v_defb) IS NOT DISTINCT FROM p_buyer) AND (NOT COALESCE(p_exclude_franchise, false) OR NOT EXISTS (SELECT 1 FROM public.stores fs WHERE fs.id = b.store_id AND fs.is_franchise IS TRUE))
  ), names AS (
    SELECT gkey, (array_agg(store_id))[1] AS store_id, (array_agg(COALESCE(nullif(btrim(location_name), ''), '未命名據點') ORDER BY created_at, id))[1] AS location_name
      FROM bills GROUP BY gkey
  ), cells AS (
    SELECT gkey, mon,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'WATER'), 0) AS water, COALESCE(sum(amount) FILTER (WHERE expense_type = 'ELECTRICITY'), 0) AS electricity,
           COALESCE(sum(amount) FILTER (WHERE expense_type = 'PHONE'), 0) AS phone, COALESCE(sum(amount) FILTER (WHERE expense_type = 'INTERNET'), 0) AS internet,
           COALESCE(sum(amount), 0) AS total, count(*) AS bill_count,
           COALESCE(sum(electricity_kwh) FILTER (WHERE expense_type = 'ELECTRICITY'), 0) AS el_kwh, count(*) FILTER (WHERE expense_type = 'ELECTRICITY') AS el_count,
           count(*) FILTER (WHERE expense_type = 'ELECTRICITY' AND electricity_kwh IS NULL) AS el_missing
      FROM bills GROUP BY gkey, mon
  ), keys AS (
    SELECT COALESCE(n.gkey, 's:' || s.id::text) AS gkey, COALESCE(n.store_id, s.id) AS store_id, n.location_name
      FROM names n FULL JOIN (SELECT id FROM public.stores WHERE is_active IS TRUE AND p_buyer IS NULL AND (NOT COALESCE(p_exclude_franchise, false) OR is_franchise IS NOT TRUE)) s ON n.gkey = 's:' || s.id::text
  ), full_cells AS (
    SELECT k.gkey, g.m, COALESCE(c.water, 0) AS water, COALESCE(c.electricity, 0) AS electricity, COALESCE(c.phone, 0) AS phone, COALESCE(c.internet, 0) AS internet,
           COALESCE(c.total, 0) AS total, COALESCE(c.bill_count, 0) AS bill_count,
           COALESCE(c.el_kwh, 0) AS el_kwh, COALESCE(c.el_count, 0) AS el_count, COALESCE(c.el_missing, 0) AS el_missing
      FROM keys k CROSS JOIN generate_series(1, 12) AS g(m) LEFT JOIN cells c ON c.gkey = k.gkey AND c.mon = g.m
  ), per_key AS (
    SELECT k.gkey, k.store_id, st.store_code,
           CASE WHEN k.store_id IS NOT NULL THEN COALESCE(public.ga_ub_store_label(k.store_id), k.location_name) ELSE k.location_name END AS location_name,
           (SELECT jsonb_agg(jsonb_build_object('WATER', f.water, 'ELECTRICITY', f.electricity, 'PHONE', f.phone, 'INTERNET', f.internet, 'total', f.total, 'bill_count', f.bill_count,
                'electricity_kwh', f.el_kwh, 'electricity_bill_count', f.el_count, 'electricity_kwh_missing', f.el_missing) ORDER BY f.m)
              FROM full_cells f WHERE f.gkey = k.gkey) AS months
      FROM keys k LEFT JOIN public.stores st ON st.id = k.store_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('store_id', p.store_id, 'store_code', p.store_code, 'location_name', p.location_name, 'months', p.months) ORDER BY p.store_code NULLS LAST, p.location_name), '[]'::jsonb)
    INTO v_rows FROM per_key p;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('WATER', t.water, 'ELECTRICITY', t.electricity, 'PHONE', t.phone, 'INTERNET', t.internet, 'total', t.total, 'bill_count', t.bill_count,
           'electricity_kwh', t.el_kwh, 'electricity_bill_count', t.el_count, 'electricity_kwh_missing', t.el_missing) ORDER BY t.m), '[]'::jsonb)
    INTO v_totals
    FROM (SELECT g.m, COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'WATER'), 0) AS water, COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'ELECTRICITY'), 0) AS electricity,
                 COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'PHONE'), 0) AS phone, COALESCE(sum(b.amount) FILTER (WHERE b.expense_type = 'INTERNET'), 0) AS internet,
                 COALESCE(sum(b.amount), 0) AS total, count(b.id) AS bill_count,
                 COALESCE(sum(b.electricity_kwh) FILTER (WHERE b.expense_type = 'ELECTRICITY'), 0) AS el_kwh, count(b.id) FILTER (WHERE b.expense_type = 'ELECTRICITY') AS el_count,
                 count(b.id) FILTER (WHERE b.expense_type = 'ELECTRICITY' AND b.electricity_kwh IS NULL) AS el_missing
            FROM generate_series(1, 12) AS g(m)
            LEFT JOIN public.ga_utility_bills b ON b.deleted_at IS NULL AND b.billing_month >= v_start AND b.billing_month < v_end AND extract(month FROM b.billing_month)::integer = g.m AND (p_buyer IS NULL OR COALESCE(b.buyer_company_id, v_defb) IS NOT DISTINCT FROM p_buyer) AND (NOT COALESCE(p_exclude_franchise, false) OR NOT EXISTS (SELECT 1 FROM public.stores fs WHERE fs.id = b.store_id AND fs.is_franchise IS TRUE))
           GROUP BY g.m) t;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('year', p_year, 'rows', v_rows, 'month_totals', v_totals, 'filters', jsonb_build_object('buyer_company_id', p_buyer, 'buyer_name', (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = p_buyer), 'exclude_franchise', COALESCE(p_exclude_franchise, false))));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_ub_report_details_ex(p_mode text, p_year integer, p_period text DEFAULT NULL::text, p_buyer uuid DEFAULT NULL::uuid, p_exclude_franchise boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_defb uuid := public.ga_ib1_buyer_default_id();
  v_start date;
  v_end date;
  v_q integer;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN RETURN public.ga_rq_err(400, 'BAD_YEAR', '請選擇正確年度'); END IF;
  IF p_buyer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE id = p_buyer) THEN RETURN public.ga_rq_err(404, 'BUYER_NOT_FOUND', '找不到這家買受人公司'); END IF;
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
  SELECT COALESCE(jsonb_agg(jsonb_build_object('bill_id', t.id, 'store_id', t.store_id, 'store_code', t.store_code, 'location_name', t.loc, 'expense_type', t.expense_type,
           'billing_month', t.billing_month, 'service_period_start', t.service_period_start, 'service_period_end', t.service_period_end,
           'period_days', CASE WHEN t.service_period_start IS NOT NULL THEN t.service_period_end - t.service_period_start + 1 END,
           'electricity_kwh', t.electricity_kwh, 'amount', t.amount, 'identifier', nullif(t.ident, ''), 'service_label', t.service_label)
         ORDER BY t.store_code NULLS LAST, t.loc, CASE t.expense_type WHEN 'WATER' THEN 1 WHEN 'ELECTRICITY' THEN 2 WHEN 'PHONE' THEN 3 ELSE 4 END, t.billing_month, t.ident, t.created_at, t.id), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT b.*, st.store_code,
                 CASE WHEN b.store_id IS NOT NULL THEN COALESCE(public.ga_ub_store_label(b.store_id), b.location_name) ELSE COALESCE(nullif(btrim(b.location_name), ''), '未命名據點') END AS loc,
                 public.ga_ub_ident(b.service_identifier, b.equipment_serial, b.account_number) AS ident
            FROM public.ga_utility_bills b LEFT JOIN public.stores st ON st.id = b.store_id
           WHERE b.deleted_at IS NULL AND b.billing_month >= v_start AND b.billing_month < v_end AND (p_buyer IS NULL OR COALESCE(b.buyer_company_id, v_defb) IS NOT DISTINCT FROM p_buyer) AND (NOT COALESCE(p_exclude_franchise, false) OR NOT EXISTS (SELECT 1 FROM public.stores fs WHERE fs.id = b.store_id AND fs.is_franchise IS TRUE))) t;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'start', v_start, 'end', v_end, 'filters', jsonb_build_object('buyer_company_id', p_buyer, 'buyer_name', (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = p_buyer), 'exclude_franchise', COALESCE(p_exclude_franchise, false))));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- ================================================================ 7. 新函式
-- 7.1 水電人員取買受人清單（只回公司的名稱與統編；請款設定的清單函式要請款或採購檢視，水電人員不一定有）。
--   預設只回啟用中的公司（帳單表單選用）；p_include_inactive＝true（報表篩選用）時，另外附上「有未刪除帳單」的已停用公司，標 is_active＝false，讓舊帳單也能單獨篩出來。
DROP FUNCTION IF EXISTS public.ga_ws_ub_buyers();
CREATE OR REPLACE FUNCTION public.ga_ws_ub_buyers(p_include_inactive boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'companies', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'tax_id', c.tax_id, 'is_default', c.is_default, 'is_active', c.is_active) ORDER BY c.is_active DESC, c.is_default DESC, c.sort_order, c.created_at, c.id)
                             FROM public.ga_buyer_companies c
                            WHERE c.is_active OR (COALESCE(p_include_inactive, false) AND EXISTS (SELECT 1 FROM public.ga_utility_bills b WHERE b.buyer_company_id = c.id AND b.deleted_at IS NULL))), '[]'::jsonb),
    'default_id', public.ga_ib1_buyer_default_id()));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 7.2 門市對應清單（內部：組出清單 JSON，list 與 set 共用）。
CREATE OR REPLACE FUNCTION public.ga_ub_store_map_rows() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'stores', COALESCE((SELECT jsonb_agg(jsonb_build_object('store_id', s.id, 'store_code', s.store_code, 'store_name', s.store_name, 'short_name', s.short_name, 'is_active', s.is_active,
                  'is_franchise', s.is_franchise, 'buyer_company_id', m.buyer_company_id, 'buyer_company_name', c.name, 'buyer_company_active', c.is_active) ORDER BY s.is_active DESC, s.store_code)
                          FROM public.stores s LEFT JOIN public.ga_buyer_company_stores m ON m.store_id = s.id LEFT JOIN public.ga_buyer_companies c ON c.id = m.buyer_company_id
                         WHERE s.is_active IS TRUE OR m.store_id IS NOT NULL), '[]'::jsonb),
    'map_version', COALESCE((SELECT max(e.created_at) FROM public.ga_buyer_company_store_events e), 'epoch'::timestamptz),
    'unmapped_franchise_count', (SELECT count(*) FROM public.stores s WHERE s.is_active IS TRUE AND s.is_franchise IS TRUE AND NOT EXISTS (SELECT 1 FROM public.ga_buyer_company_stores m WHERE m.store_id = s.id)));
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_buyer_store_list() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT (public.ga_pay_can_view(v_uid) OR public.ga_po_can_view(v_uid) OR public.ga_ub_can_view(v_uid)) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看門市買受人設定的權限'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_ub_store_map_rows() || jsonb_build_object('can_edit', public.ga_pay_can_manage(v_uid), 'can_reapply', public.ga_pay_can_manage(v_uid) AND public.ga_ub_can_manage(v_uid)));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 7.3 設定某家買受人公司的適用門市（整份取代）。
CREATE OR REPLACE FUNCTION public.ga_ws_buyer_store_set(p_company uuid, p_store_ids uuid[], p_confirm_move boolean DEFAULT false, p_expected_version timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  c public.ga_buyer_companies%ROWTYPE;
  v_new uuid[];
  v_cur uuid[];
  v_added uuid[];
  v_removed uuid[];
  v_ver timestamptz;
  v_found integer;
  v_inactive text;
  v_conf jsonb;
  r record;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有調整買受人公司適用門市的權限（需要請款管理權限）'); END IF;
  IF p_company IS NULL THEN RETURN public.ga_rq_err(400, 'FIELD_REQUIRED', '請選擇買受人公司'); END IF;
  IF p_store_ids IS NULL THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '門市清單格式錯誤'); END IF;
  SELECT COALESCE(array_agg(DISTINCT x), '{}') INTO v_new FROM unnest(p_store_ids) x WHERE x IS NOT NULL;
  IF cardinality(v_new) > 500 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_STORES', '一次最多設定 500 間門市'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_buyer_company_stores', 0));
  SELECT * INTO c FROM public.ga_buyer_companies WHERE id = p_company FOR SHARE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這家買受人公司'); END IF;
  IF NOT c.is_active THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '這家公司已停用，不能設定適用門市'); END IF;
  v_ver := COALESCE((SELECT max(e.created_at) FROM public.ga_buyer_company_store_events e), 'epoch'::timestamptz);
  IF p_expected_version IS NOT NULL AND p_expected_version IS DISTINCT FROM v_ver THEN
    RETURN public.ga_rq_err(409, 'STALE', '適用門市的設定剛被其他人修改，請重新載入後再儲存');
  END IF;
  SELECT count(*) INTO v_found FROM public.stores WHERE id = ANY (v_new);
  IF v_found <> cardinality(v_new) THEN RETURN public.ga_rq_err(404, 'STORE_NOT_FOUND', '有門市找不到，請重新整理畫面後再試'); END IF;
  SELECT COALESCE(array_agg(m.store_id), '{}') INTO v_cur FROM public.ga_buyer_company_stores m WHERE m.buyer_company_id = p_company;
  v_added := ARRAY(SELECT unnest(v_new) EXCEPT SELECT unnest(v_cur));
  v_removed := ARRAY(SELECT unnest(v_cur) EXCEPT SELECT unnest(v_new));
  SELECT string_agg(s.store_code || ' ' || COALESCE(nullif(btrim(s.short_name), ''), s.store_name), '、' ORDER BY s.store_code) INTO v_inactive FROM public.stores s WHERE s.id = ANY (v_added) AND s.is_active IS NOT TRUE;
  IF v_inactive IS NOT NULL THEN RETURN public.ga_rq_err(409, 'STORE_INACTIVE', '這些門市已停用，不能新加入：' || v_inactive); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('store_id', m.store_id, 'store_code', s.store_code, 'short_name', COALESCE(nullif(btrim(s.short_name), ''), s.store_name), 'company_id', m.buyer_company_id, 'company_name', oc.name) ORDER BY s.store_code), '[]'::jsonb)
    INTO v_conf FROM public.ga_buyer_company_stores m JOIN public.stores s ON s.id = m.store_id JOIN public.ga_buyer_companies oc ON oc.id = m.buyer_company_id
   WHERE m.store_id = ANY (v_added);
  IF jsonb_array_length(v_conf) > 0 AND NOT COALESCE(p_confirm_move, false) THEN
    RETURN public.ga_rq_err(409, 'STORE_ALREADY_MAPPED', '有 ' || jsonb_array_length(v_conf) || ' 間門市目前對應別家買受人公司，確認後才會改成這家', jsonb_build_object('conflicts', v_conf));
  END IF;
  FOR r IN SELECT m.store_id, m.buyer_company_id AS from_id FROM public.ga_buyer_company_stores m WHERE m.store_id = ANY (v_added) LOOP
    INSERT INTO public.ga_buyer_company_store_events (store_id, from_company_id, to_company_id, event_type, actor_id, payload) VALUES (r.store_id, r.from_id, p_company, 'move', v_uid, '{}'::jsonb);
  END LOOP;
  INSERT INTO public.ga_buyer_company_store_events (store_id, from_company_id, to_company_id, event_type, actor_id, payload)
    SELECT x, NULL, p_company, 'set', v_uid, '{}'::jsonb FROM unnest(v_added) x WHERE NOT EXISTS (SELECT 1 FROM public.ga_buyer_company_stores m WHERE m.store_id = x);
  INSERT INTO public.ga_buyer_company_store_events (store_id, from_company_id, to_company_id, event_type, actor_id, payload)
    SELECT x, p_company, NULL, 'clear', v_uid, '{}'::jsonb FROM unnest(v_removed) x;
  DELETE FROM public.ga_buyer_company_stores WHERE store_id = ANY (v_removed) AND buyer_company_id = p_company;
  INSERT INTO public.ga_buyer_company_stores (store_id, buyer_company_id, created_by, updated_by)
    SELECT x, p_company, v_uid, v_uid FROM unnest(v_added) x
  ON CONFLICT (store_id) DO UPDATE SET buyer_company_id = EXCLUDED.buyer_company_id, updated_by = v_uid, updated_at = clock_timestamp();
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_ub_store_map_rows() || jsonb_build_object('can_edit', true, 'added', cardinality(v_added), 'removed', cardinality(v_removed), 'moved', jsonb_array_length(v_conf)));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 7.4 把門市的歷史帳單改成該買受人：只動「不在任何有效請款單內」的帳單；草稿請款單內的不改並列出提示；已送出／已付款內的鎖定不動。可先試算（dry-run）。
--   正式執行：只處理「已對應到這家公司」的門市（再與 p_store_ids 取交集；p_store_ids 為空＝這家公司全部適用門市）；p_from_month 只改該月（含）以後的帳單。
--   試算：p_store_ids 有給時照給的門市算（不要求已儲存，所以設定視窗能在儲存前先顯示「這次勾選會改幾張」）；沒給就算這家公司已儲存的適用門市。
--   稽核事件與實際更新同一個動作產生（UPDATE ... RETURNING），事件記的帳單＝實際被改的帳單。
CREATE OR REPLACE FUNCTION public.ga_ws_buyer_store_reapply(p_company uuid, p_store_ids uuid[] DEFAULT NULL, p_from_month date DEFAULT NULL, p_dry_run boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  c public.ga_buyer_companies%ROWTYPE;
  v_dry boolean := COALESCE(p_dry_run, true);
  v_stores uuid[];
  v_ids uuid[];
  v_locked integer;
  v_draft integer;
  v_draft_prs jsonb;
  v_by jsonb;
  v_done integer := 0;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有調整買受人公司適用門市的權限（需要請款管理權限）'); END IF;
  IF NOT public.ga_ub_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有修改水電帳單的權限（需要水電話網費管理權限）'); END IF;
  IF p_company IS NULL THEN RETURN public.ga_rq_err(400, 'FIELD_REQUIRED', '請選擇買受人公司'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_buyer_company_stores', 0));
  SELECT * INTO c FROM public.ga_buyer_companies WHERE id = p_company FOR SHARE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這家買受人公司'); END IF;
  IF NOT c.is_active THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '這家公司已停用'); END IF;
  IF v_dry AND p_store_ids IS NOT NULL THEN
    v_stores := ARRAY(SELECT DISTINCT x FROM unnest(p_store_ids) x WHERE x IS NOT NULL);
  ELSE
    SELECT COALESCE(array_agg(m.store_id), '{}') INTO v_stores FROM public.ga_buyer_company_stores m WHERE m.buyer_company_id = p_company AND (p_store_ids IS NULL OR m.store_id = ANY (p_store_ids));
  END IF;
  SELECT COALESCE(array_agg(t.id) FILTER (WHERE t.st IS NULL), '{}'), count(*) FILTER (WHERE t.st IN ('SUBMITTED', 'PAID')), count(*) FILTER (WHERE t.st = 'DRAFT'),
         COALESCE(jsonb_agg(DISTINCT t.pr_no) FILTER (WHERE t.st = 'DRAFT'), '[]'::jsonb)
    INTO v_ids, v_locked, v_draft, v_draft_prs
    FROM (SELECT b.id, (SELECT q.status FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id WHERE l.bill_id = b.id AND l.active LIMIT 1) AS st,
                 (SELECT q.pr_no FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id WHERE l.bill_id = b.id AND l.active LIMIT 1) AS pr_no
            FROM public.ga_utility_bills b
           WHERE b.deleted_at IS NULL AND b.store_id = ANY (v_stores) AND (p_from_month IS NULL OR b.billing_month >= p_from_month)
             AND public.ga_ub_effective_buyer(b.buyer_company_id) IS DISTINCT FROM p_company) t;
  IF cardinality(v_ids) > 2000 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_BILLS', '符合的帳單有 ' || cardinality(v_ids) || ' 張，超過一次 2000 張的上限，請指定門市或起始月份縮小範圍'); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('store_id', s.id, 'store_code', s.store_code, 'short_name', COALESCE(nullif(btrim(s.short_name), ''), s.store_name), 'count', x.n) ORDER BY s.store_code), '[]'::jsonb)
    INTO v_by FROM (SELECT b.store_id, count(*) AS n FROM public.ga_utility_bills b WHERE b.id = ANY (v_ids) GROUP BY b.store_id) x JOIN public.stores s ON s.id = x.store_id;
  IF NOT v_dry AND cardinality(v_ids) > 0 THEN
    PERFORM 1 FROM public.ga_utility_bills WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
    -- 鎖定後才改：期間若有人把帳單放進請款單，那些帳單不改；事件只記真的改到的帳單與舊值。
    WITH upd AS (
      UPDATE public.ga_utility_bills b SET buyer_company_id = p_company
        FROM (SELECT x.id, x.buyer_company_id AS old_buyer FROM public.ga_utility_bills x WHERE x.id = ANY (v_ids)) o
       WHERE b.id = o.id AND NOT EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines l WHERE l.bill_id = b.id AND l.active)
       RETURNING b.id, b.store_id, o.old_buyer
    ), ev AS (
      INSERT INTO public.ga_buyer_company_store_events (store_id, from_company_id, to_company_id, event_type, actor_id, payload)
      SELECT u.store_id, NULL, p_company, 'reapply', v_uid, jsonb_build_object('count', count(*), 'bills', jsonb_agg(jsonb_build_object('id', u.id, 'from', u.old_buyer) ORDER BY u.id), 'from_month', p_from_month)
        FROM upd u GROUP BY u.store_id
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM upd) INTO v_done;
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('dry_run', v_dry, 'count', cardinality(v_ids), 'updated', v_done, 'by_store', v_by,
    'skipped_locked_count', v_locked, 'skipped_draft_count', v_draft, 'skipped_draft_requests', v_draft_prs));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 7.5 一次建立多張水電請款單（依帳單買受人分組）。單一函式＝單一交易：任何一組失敗整批回復（單號不佔用、沒有半套請款單）。
--   冪等：一組時 idempotency_key = p_key（與單張建立相同）；多組時每組 = p_key || '#' || 買受人雜湊，另以 split_batch_key = p_key 找回整批。
--   不接受 buyer_company_id（買受人由帳單決定）。預計付款日、備註、自動標記已繳、同仁代墊設定套用到每一張。
CREATE OR REPLACE FUNCTION public.ga_pay_ub_batch_groups(p_ids uuid[]) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('pr_id', q.id, 'pr_no', q.pr_no, 'buyer_company_id', public.ga_ub_effective_buyer(q.buyer_company_id),
           'buyer_name', COALESCE(q.buyer_title_snapshot, c.name), 'buyer_tax_id', COALESCE(q.buyer_tax_id_snapshot, c.tax_id),
           'bill_count', (SELECT count(*) FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = q.id AND l.active), 'amount', q.amount_total) ORDER BY q.pr_no), '[]'::jsonb)
    FROM public.ga_payment_requests q LEFT JOIN public.ga_buyer_companies c ON c.id = public.ga_ub_effective_buyer(q.buyer_company_id) WHERE q.id = ANY (p_ids);
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_pay_ub_create_batch(p_payload jsonb, p_key text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_key text := nullif(btrim(COALESCE(p_key, '')), '');
  v_hash text;
  v_exist uuid[];
  v_bad boolean;
  v_vendor uuid;
  v_snap jsonb;
  v_pay date;
  v_notes text;
  v_m text;
  v_month date;
  v_auto boolean := true;
  v_ids uuid[];
  v_found integer;
  v_name text;
  v_n integer;
  v_i integer := 0;
  v_gkey text;
  v_rest jsonb;
  v_created uuid[] := '{}';
  g record;
  q public.ga_payment_requests%ROWTYPE;
  v_reqs jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有建立請款單的權限（需要請款管理權限）'); END IF;
  IF NOT public.ga_ub_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有建立水電話費請款單的權限（需要水電話網費管理權限）'); END IF;
  IF v_key IS NULL OR char_length(v_key) > 64 THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  IF p ? 'buyer_company_id' THEN RETURN public.ga_rq_err(400, 'BUYER_BY_BILLS', '建立水電請款單時，買受人依帳單決定，不能另外指定'); END IF;
  v_hash := md5(p::text);
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_pay_request_create:' || v_key, 0));
  SELECT array_agg(x.id ORDER BY x.created_at, x.pr_no), bool_or(x.payload_hash IS DISTINCT FROM v_hash OR x.created_by IS DISTINCT FROM v_uid) INTO v_exist, v_bad
    FROM public.ga_payment_requests x WHERE x.idempotency_key = v_key OR x.split_batch_key = v_key;
  IF v_exist IS NOT NULL THEN
    IF v_bad THEN RETURN public.ga_rq_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一張不同內容的請款單使用，請重新整理畫面後再送出'); END IF;
    SELECT COALESCE(jsonb_agg(public.ga_pay_request_json(t.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true) ORDER BY t.ord), '[]'::jsonb) INTO v_reqs FROM unnest(v_exist) WITH ORDINALITY AS t(id, ord);
    RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', true, 'data', jsonb_build_object('count', cardinality(v_exist), 'requests', v_reqs, 'groups', public.ga_pay_ub_batch_groups(v_exist)));
  END IF;
  v_vendor := public.ga_pay_uuid(p ->> 'vendor_id', '繳費單位', true);
  v_m := public.ga_pay_txt(p, 'bill_month', 10, '帳單月份');
  IF v_m IS NULL OR v_m !~ '^[0-9]{4}-(0[1-9]|1[0-2])(-01)?$' THEN RETURN public.ga_rq_err(400, 'FIELD_REQUIRED', '請選擇帳單月份（YYYY-MM）'); END IF;
  v_month := (substr(v_m, 1, 7) || '-01')::date;
  PERFORM public.ga_ub_check_payee(v_vendor);
  IF p ? 'auto_mark_paid' AND jsonb_typeof(p -> 'auto_mark_paid') <> 'null' THEN
    IF jsonb_typeof(p -> 'auto_mark_paid') <> 'boolean' THEN RETURN public.ga_rq_err(400, 'FIELD_TYPE', '送出後帳單自動標記已繳的選項格式錯誤'); END IF;
    v_auto := (p ->> 'auto_mark_paid')::boolean;
  END IF;
  IF p ? 'bill_ids' AND jsonb_typeof(p -> 'bill_ids') <> 'null' THEN
    IF jsonb_typeof(p -> 'bill_ids') <> 'array' THEN RETURN public.ga_rq_err(400, 'FIELD_TYPE', '帳單清單格式錯誤'); END IF;
    SELECT COALESCE(array_agg(s.u ORDER BY s.u), '{}') INTO v_ids FROM (SELECT DISTINCT public.ga_pay_uuid(x, '帳單', true) AS u FROM jsonb_array_elements_text(p -> 'bill_ids') x) s;
    IF cardinality(v_ids) = 0 THEN RETURN public.ga_rq_err(400, 'BILLS_REQUIRED', '請至少選擇一張帳單'); END IF;
    IF cardinality(v_ids) > 200 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_BILLS', '整批最多 200 張帳單（拆成幾張請款單都合計），請分次建立'); END IF;
  END IF;
  v_snap := public.ga_pay_vendor_snapshot(v_vendor);
  v_pay := public.ga_pay_date(p ->> 'expected_pay_date', '預計付款日');
  v_notes := public.ga_pay_txt(p, 'notes', 500, '備註');
  IF v_ids IS NULL THEN
    SELECT array_agg(b.id ORDER BY b.id) INTO v_ids FROM public.ga_utility_bills b
     WHERE b.payee_vendor_id = v_vendor AND b.billing_month = v_month AND (public.ga_pay_ub_eligible(b, v_vendor, v_month, NULL) ->> 'eligible')::boolean;
    IF v_ids IS NULL THEN
      SELECT name INTO v_name FROM public.ga_vendors WHERE id = v_vendor;
      PERFORM public.ga_rq_raise(409, 'NO_BILLS', COALESCE(v_name, '這個繳費單位') || ' ' || to_char(v_month, 'YYYY-MM') || ' 月沒有可以請款的帳單', jsonb_build_object('excluded', public.ga_pay_ub_excluded_stats(v_vendor, v_month)));
    END IF;
    IF cardinality(v_ids) > 200 THEN PERFORM public.ga_rq_raise(400, 'TOO_MANY_BILLS', '可請款的帳單有 ' || cardinality(v_ids) || ' 張，整批（拆成幾張請款單都合計）最多 200 張，請手動勾選一部分'); END IF;
  END IF;
  -- 鎖順序與舊的單張建立（ga_ws_pay_ub_create）一致：請款單號（ga_next_pr_no 的 advisory lock，持有到交易結束）→ 帳單。
  -- 再依 id 順序鎖完全部帳單、鎖定後才分組處理：所有交易的鎖順序一致，兩條建立路徑同時處理同一批帳單也不會互相等待而死結。
  PERFORM public.ga_next_pr_no();
  PERFORM 1 FROM public.ga_utility_bills WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_found = ROW_COUNT;
  IF v_found <> cardinality(v_ids) THEN PERFORM public.ga_rq_raise(404, 'BILL_NOT_FOUND', '有帳單找不到，請重新整理畫面後再試'); END IF;
  SELECT count(*) INTO v_n FROM (SELECT DISTINCT public.ga_ub_effective_buyer(b.buyer_company_id) FROM public.ga_utility_bills b WHERE b.id = ANY (v_ids)) x;
  IF v_n > 20 THEN PERFORM public.ga_rq_raise(400, 'TOO_MANY_BUYERS', '這批帳單有 ' || v_n || ' 種買受人，一次最多 20 種，請分次建立'); END IF;
  v_rest := p - 'bill_ids' - 'vendor_id' - 'bill_month' - 'auto_mark_paid' - 'expected_pay_date' - 'notes';
  FOR g IN SELECT public.ga_ub_effective_buyer(b.buyer_company_id) AS bid, array_agg(b.id ORDER BY b.id) AS ids
             FROM public.ga_utility_bills b LEFT JOIN public.ga_buyer_companies c ON c.id = public.ga_ub_effective_buyer(b.buyer_company_id)
            WHERE b.id = ANY (v_ids)
            GROUP BY public.ga_ub_effective_buyer(b.buyer_company_id), c.is_default, c.sort_order, c.created_at
            ORDER BY COALESCE(c.is_default, false) DESC, c.sort_order, c.created_at, public.ga_ub_effective_buyer(b.buyer_company_id) LOOP
    v_i := v_i + 1;
    v_gkey := CASE WHEN v_n = 1 THEN v_key ELSE v_key || '#' || substr(md5(COALESCE(g.bid::text, 'none')), 1, 8) END;
    INSERT INTO public.ga_payment_requests (pr_no, vendor_id, vendor_name_snapshot, vendor_tax_id_snapshot, bank_snapshot, status, expected_pay_date, notes, idempotency_key, payload_hash, created_by, updated_by, source, bill_month, auto_mark_paid, buyer_company_id, split_batch_key)
    VALUES (public.ga_next_pr_no(), v_vendor, v_snap ->> 'name', v_snap ->> 'tax_id', v_snap -> 'bank', 'DRAFT', v_pay, v_notes, v_gkey, v_hash, v_uid, v_uid, 'UTILITY', v_month, v_auto, g.bid, v_key) RETURNING * INTO q;
    PERFORM public.ga_ib1_pay_set_buyer(q.id, v_rest);
    PERFORM public.ga_pay_ub_apply_bills(q.id, v_vendor, v_month, g.ids);
    SELECT * INTO q FROM public.ga_payment_requests WHERE id = q.id;
    PERFORM public.ga_pay_event(q.id, 'create', NULL, 'DRAFT', v_uid, NULL, q.amount_total,
      jsonb_build_object('source', 'UTILITY', 'bill_month', v_month, 'line_count', (SELECT count(*) FROM public.ga_payment_request_bill_lines WHERE pr_id = q.id), 'auto_mark_paid', v_auto,
                         'split', jsonb_build_object('batch_key', v_key, 'index', v_i, 'count', v_n, 'buyer_company_id', g.bid)), NULL);
    v_created := v_created || q.id;
  END LOOP;
  SELECT COALESCE(jsonb_agg(public.ga_pay_request_json(t.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true) ORDER BY t.ord), '[]'::jsonb) INTO v_reqs FROM unnest(v_created) WITH ORDINALITY AS t(id, ord);
  RETURN jsonb_build_object('ok', true, 'status', 201, 'replay', false, 'data', jsonb_build_object('count', cardinality(v_created), 'requests', v_reqs, 'groups', public.ga_pay_ub_batch_groups(v_created)));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- ================================================================ 8. 權限：對外函式只給登入者；內部輔助與觸發器函式不開放（不授權給任何角色）。沒有新增權限碼。
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('ga_ws_ub_buyers', 'ga_ws_buyer_store_list', 'ga_ws_buyer_store_set', 'ga_ws_buyer_store_reapply', 'ga_ws_pay_ub_create_batch',
                                                         'ga_ws_ub_report_ex', 'ga_ws_ub_year_matrix_ex', 'ga_ws_ub_report_details_ex') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('ga_ub_effective_buyer', 'ga_ub_store_buyer', 'ga_ub_check_buyer', 'ga_ub_resolve_buyer', 'ga_pay_ub_buyer_guard',
                                                         'ga_buyer_company_deactivate_unmap', 'ga_ub_store_map_rows', 'ga_pay_ub_batch_groups', 'ga_ub_draft_buyer_check') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
