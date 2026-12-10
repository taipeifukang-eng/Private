-- 總務第一期第一批 C 組「請款六狀態＋使用單位＋費用類別」（DEV；對應正式區補丁 121_ga_p1c_payment_six_status.sql；套用腳本 scripts/apply-workspace-ga-p1c-payment-six-status-dev.cjs，加 --rollback 還原；還原檔 20261208120000_ga_p1c_payment_six_status.rollback.sql）
-- 白話：
--   1. 請款單狀態由 DRAFT／SUBMITTED／PAID／VOID 四種改為六種：草稿 DRAFT、待送簽 PENDING_SIGN、已送財會 SENT_TO_FINANCE、退回補件 RETURNED、已付款 PAID、已作廢 VOID。
--      流程不可跳步：DRAFT→PENDING_SIGN→SENT_TO_FINANCE→PAID；待送簽或已送財會可退回補件（原因必填）；補完送回待送簽（不能直接回已送財會）；除已作廢外任何狀態可作廢（草稿以外必填原因）。
--   2. 舊資料：SUBMITTED 轉 PENDING_SIGN（筆數、金額、水電已標已繳帳單數轉換前後必須相等，不相等整支中止）；先替換守衛與觸發器，再放寬檢查、轉換、收緊檢查。
--   3. 額度：holdsQuota 語意不變（只有已作廢釋放額度），ga_pay_po_claimed 等「有效請款累計」函式不修改；預付款「已送出」的範圍改為待送簽、已送財會、已付款。
--   4. 水電帳單：送出時標已繳的時點改為進入待送簽；退回補件與作廢只回復「自動標記者」；補完送回待送簽時重新標記（重跑送出前檢查與金額快照比對）；帳單鎖定改為待送簽、已送財會、已付款。
--   5. 自動付款（付款日到期）改為只處理「已送財會」的請款單；取消自動付款回到已送財會。
--   6. 新表 ga_expense_categories（費用類別，9 筆系統預設，可增修停用）；兩張請款明細表加使用單位（STORE／DEPARTMENT／DORM 預留）、使用單位名稱快照、備註（≤ 40 字）與費用類別；送簽與補完送回時每列必填。
--   7. 新增 RPC：ga_ws_pay_usage_units、ga_ws_expense_category_list／save／set_active／delete；ga_ws_pay_request_action 新增 send_finance、resubmit、set_dimensions 動作與 BAD_TRANSITION、RETURN_REASON_REQUIRED、DIMENSION_REQUIRED、DIMENSION_LOCKED、CATEGORY_IN_USE 錯誤碼。
-- 不新增權限碼、不授權給任何角色；權限沿用請款管理（general_affairs.purchase_payment.manage）。保留 print_units 不動。
-- 守衛：被替換函式本文 md5 必須是前一版或本版，否則整支中止；前一版備份在 ga_m7m8_function_backups（鍵 ga_p1c:<簽章>）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.ga_payment_requests') IS NULL OR to_regclass('public.ga_payment_request_lines') IS NULL OR to_regclass('public.ga_payment_request_bill_lines') IS NULL OR to_regclass('public.ga_payment_request_events') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要請款單、請款明細、水電請款明細與事件表（第 4.5 批、G46）';
  END IF;
  IF to_regprocedure('public.ga_rq_raise(integer,text,text,jsonb)') IS NULL OR to_regprocedure('public.ga_pay_uuid(text,text,boolean)') IS NULL OR to_regprocedure('public.ga_pay_txt(jsonb,text,integer,text)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請款共用函式（ga_rq_raise、ga_pay_uuid、ga_pay_txt）';
  END IF;
  IF to_regclass('public.stores') IS NULL OR to_regclass('public.organization_units') IS NULL OR to_regclass('public.ga_purchase_order_items') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 門市、組織單位與採購明細表';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE status NOT IN ('DRAFT', 'SUBMITTED', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID')) THEN
    RAISE EXCEPTION '請款單有無法辨識的狀態，已中止';
  END IF;
END $pre$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」（DEV 2026-12-08 傾印）或「本版」（本文含 GAP1C 標記），否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE
  r record;
  v_md5 text;
  v_src text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('ga_apply_due_payment_requests(date,uuid[])', '47ceabf3ad6894f0195dc5381ce06d09'),
    ('ga_hm_counts()', '2672e7e9d186cb106e7dafe19aa277ec'),
    ('ga_ws_home_summary()', '1cd3887a5e453bdee25a7d45ba57d5e5'),
    ('ga_ib1_pay_buyer_freeze()', '9763e887b1eb9417886e24adedf0a35c'),
    ('ga_ib1_payee_guard()', '00f99b9381d3b57e4f002926df8b531d'),
    ('ga_ib1_prepay_close_guard(uuid)', 'bb6a4c832b7911104f25c21fad0171e3'),
    ('ga_ib1_prepay_overview(uuid)', '63224562b419ff8fb8e3f6e3b8c02574'),
    ('ga_pay_po_prepay_balance(uuid)', '5715072c2fef5e17d7ef84cf0d31a786'),
    ('ga_pay_prepay_apply(uuid)', '0bc70c57764c48c46ffe3ec47d006776'),
    ('ga_pay_prepay_balance(uuid)', '7fc1da9cdc4b578a794313b55311a761'),
    ('ga_ib1_prepay_guard()', '2839b7149edbd9da13dc6c1427520b7d'),
    ('ga_ib1_prepay_sync()', '8d4a0a1584104ee7009e7ccbc0c337ac'),
    ('ga_ib1_pay_set_buyer(uuid,jsonb)', '5edf0fa20166a87f0fc3b2332568caa0'),
    ('ga_ib1_pay_set_payee(uuid,jsonb)', 'ce32dcb5888dea93897f65a86e729ae9'),
    ('ga_ib1_prepay_set_amount(uuid,jsonb)', '50f16c613b863c150c212fce36e38407'),
    ('ga_pay_ub_attachment_last_guard()', '2eb2f81eec03cf43a0fd3fdce69ffbde'),
    ('ga_pay_ub_bill_lock_check(ga_utility_bills,ga_utility_bills)', '9c607b547c7a919e26e1bea7458bec76'),
    ('ga_ub_json_ext(uuid)', '6eb490007f74ffade66d9b861c525d07'),
    ('ga_ub_scan_bill_state(uuid)', '6778e45aa81537aa5285404bbf50fe45'),
    ('ga_ws_buyer_store_reapply(uuid,uuid[],date,boolean)', '833ea803b3eb39e0d74dcd5b88bbeb6a'),
    ('ga_ub_draft_buyer_check(uuid,uuid)', '2a3172a3b0f2f9c2fe9a4d555f56f769'),
    ('ga_pay_stale_draft_ids()', 'ca4b72561d69a413ee034b6d9f2cf79d'),
    ('ga_ws_pay_request_cancel_auto_pay(uuid,text,text,timestamp with time zone)', '88daa48b65fce248fcc90d36f53c7d9e'),
    ('ga_ws_pay_prepay_settle(uuid,numeric,text,text,timestamp with time zone)', '29fa600d44b405614c7a2fc5c9b7dab7'),
    ('ga_ws_pay_request_update(uuid,jsonb,timestamp with time zone)', '053c3387e4a95ab2a982f336db35f438'),
    ('ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)', '5b8172873b6a078428ddb261972ddf12'),
    ('ga_ws_pay_export_ub(jsonb)', '50d8325059fcabf8e64d2af80f53eb12'),
    ('ga_ws_pay_export(jsonb)', 'e358c11d61bf98af6709247f55731d4c'),
    ('ga_ws_pay_request_list(jsonb,integer,integer)', 'a0c5562ef2ac8dc66dbf1f3a251892e4'),
    ('ga_pay_request_json(uuid,boolean,boolean,boolean)', '5969e0ff45ca53d2b9f2af2b9f31896e'),
    ('ga_pay_ub_json_ext(uuid,boolean)', 'd03e2f20c7335d566f32f5522ce7fdfd'),
    ('ga_pay_ub_apply_bills(uuid,uuid,date,uuid[])', 'cbc291dcbe9babb418868fd0e070bdd9'),
    ('ga_pay_apply_lines(uuid,uuid,jsonb)', '059fb58220e63d52037c15c2c7eca7bb'),
    ('ga_pay_ub_lines_guard()', '76bd6eadc90f3fa82c530ed05c586c2f'),
    ('ga_pay_ub_guard()', '3addb1e2160faa0e149a746755611f9c'),
    ('ga_pay_request_guard()', 'e1b0aeea23b5b1bc0476baf900e769c7'),
    ('ga_pay_request_lines_guard()', 'd95f3e98ff0aa1f8de1753fc6b281e6f'),
    ('ga_pay_ub_sync()', '69e0839314965c8741a349509b73018d'),
    ('ga_ws_pay_request_action(uuid,text,jsonb,text,timestamp with time zone)', '5a5d6cc23e2fbd62f89b3b65d7ab22b2'),
    ('ga_ws_pay_my_reimbursements(integer,integer)', 'c8fb39e3d9315a38d7e6099d7b67a23f')
  ) AS t(sig, prev_md5) LOOP
    SELECT replace(p.prosrc, E'\r', '') INTO v_src FROM pg_proc p WHERE p.oid = to_regprocedure('public.' || r.sig);
    IF v_src IS NULL THEN RAISE EXCEPTION '找不到函式 %，已中止、未做任何修改', r.sig; END IF;
    v_md5 := md5(v_src);
    IF v_md5 <> r.prev_md5 AND position('GAP1C' IN v_src) = 0 THEN
      RAISE EXCEPTION '函式 % 不是預期版本（目前 md5 = %），已中止、未做任何修改', r.sig, v_md5;
    END IF;
  END LOOP;
END $guard$;

-- 備份前一版函式與觸發器定義（只在現行是前一版時備份；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1c:' || t.sig, pg_get_functiondef(p.oid)
  FROM (VALUES
    ('ga_apply_due_payment_requests(date,uuid[])', '47ceabf3ad6894f0195dc5381ce06d09'),
    ('ga_hm_counts()', '2672e7e9d186cb106e7dafe19aa277ec'),
    ('ga_ws_home_summary()', '1cd3887a5e453bdee25a7d45ba57d5e5'),
    ('ga_ib1_pay_buyer_freeze()', '9763e887b1eb9417886e24adedf0a35c'),
    ('ga_ib1_payee_guard()', '00f99b9381d3b57e4f002926df8b531d'),
    ('ga_ib1_prepay_close_guard(uuid)', 'bb6a4c832b7911104f25c21fad0171e3'),
    ('ga_ib1_prepay_overview(uuid)', '63224562b419ff8fb8e3f6e3b8c02574'),
    ('ga_pay_po_prepay_balance(uuid)', '5715072c2fef5e17d7ef84cf0d31a786'),
    ('ga_pay_prepay_apply(uuid)', '0bc70c57764c48c46ffe3ec47d006776'),
    ('ga_pay_prepay_balance(uuid)', '7fc1da9cdc4b578a794313b55311a761'),
    ('ga_ib1_prepay_guard()', '2839b7149edbd9da13dc6c1427520b7d'),
    ('ga_ib1_prepay_sync()', '8d4a0a1584104ee7009e7ccbc0c337ac'),
    ('ga_ib1_pay_set_buyer(uuid,jsonb)', '5edf0fa20166a87f0fc3b2332568caa0'),
    ('ga_ib1_pay_set_payee(uuid,jsonb)', 'ce32dcb5888dea93897f65a86e729ae9'),
    ('ga_ib1_prepay_set_amount(uuid,jsonb)', '50f16c613b863c150c212fce36e38407'),
    ('ga_pay_ub_attachment_last_guard()', '2eb2f81eec03cf43a0fd3fdce69ffbde'),
    ('ga_pay_ub_bill_lock_check(ga_utility_bills,ga_utility_bills)', '9c607b547c7a919e26e1bea7458bec76'),
    ('ga_ub_json_ext(uuid)', '6eb490007f74ffade66d9b861c525d07'),
    ('ga_ub_scan_bill_state(uuid)', '6778e45aa81537aa5285404bbf50fe45'),
    ('ga_ws_buyer_store_reapply(uuid,uuid[],date,boolean)', '833ea803b3eb39e0d74dcd5b88bbeb6a'),
    ('ga_ub_draft_buyer_check(uuid,uuid)', '2a3172a3b0f2f9c2fe9a4d555f56f769'),
    ('ga_pay_stale_draft_ids()', 'ca4b72561d69a413ee034b6d9f2cf79d'),
    ('ga_ws_pay_request_cancel_auto_pay(uuid,text,text,timestamp with time zone)', '88daa48b65fce248fcc90d36f53c7d9e'),
    ('ga_ws_pay_prepay_settle(uuid,numeric,text,text,timestamp with time zone)', '29fa600d44b405614c7a2fc5c9b7dab7'),
    ('ga_ws_pay_request_update(uuid,jsonb,timestamp with time zone)', '053c3387e4a95ab2a982f336db35f438'),
    ('ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)', '5b8172873b6a078428ddb261972ddf12'),
    ('ga_ws_pay_export_ub(jsonb)', '50d8325059fcabf8e64d2af80f53eb12'),
    ('ga_ws_pay_export(jsonb)', 'e358c11d61bf98af6709247f55731d4c'),
    ('ga_ws_pay_request_list(jsonb,integer,integer)', 'a0c5562ef2ac8dc66dbf1f3a251892e4'),
    ('ga_pay_request_json(uuid,boolean,boolean,boolean)', '5969e0ff45ca53d2b9f2af2b9f31896e'),
    ('ga_pay_ub_json_ext(uuid,boolean)', 'd03e2f20c7335d566f32f5522ce7fdfd'),
    ('ga_pay_ub_apply_bills(uuid,uuid,date,uuid[])', 'cbc291dcbe9babb418868fd0e070bdd9'),
    ('ga_pay_apply_lines(uuid,uuid,jsonb)', '059fb58220e63d52037c15c2c7eca7bb'),
    ('ga_pay_ub_lines_guard()', '76bd6eadc90f3fa82c530ed05c586c2f'),
    ('ga_pay_ub_guard()', '3addb1e2160faa0e149a746755611f9c'),
    ('ga_pay_request_guard()', 'e1b0aeea23b5b1bc0476baf900e769c7'),
    ('ga_pay_request_lines_guard()', 'd95f3e98ff0aa1f8de1753fc6b281e6f'),
    ('ga_pay_ub_sync()', '69e0839314965c8741a349509b73018d'),
    ('ga_ws_pay_request_action(uuid,text,jsonb,text,timestamp with time zone)', '5a5d6cc23e2fbd62f89b3b65d7ab22b2'),
    ('ga_ws_pay_my_reimbursements(integer,integer)', 'c8fb39e3d9315a38d7e6099d7b67a23f')
  ) AS t(sig, prev_md5)
  JOIN pg_proc p ON p.oid = to_regprocedure('public.' || t.sig)
 WHERE md5(replace(p.prosrc, E'\r', '')) = t.prev_md5
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1c:trigger:' || tg.tgname, pg_get_triggerdef(tg.oid)
  FROM pg_trigger tg WHERE tg.tgrelid = 'public.ga_payment_requests'::regclass AND tg.tgname = 'trg_ga_pay_ub_submit_check'
   AND pg_get_triggerdef(tg.oid) LIKE '%''SUBMITTED''%'
ON CONFLICT (name) DO NOTHING;

ALTER TABLE public.ga_payment_requests DROP CONSTRAINT IF EXISTS ga_payment_requests_status_check;
-- ===================================================================== 1. 費用類別主檔
CREATE SEQUENCE IF NOT EXISTS public.ga_expense_category_seq;
CREATE TABLE IF NOT EXISTS public.ga_expense_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  is_system boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ga_expense_categories_code_check CHECK (code ~ '^[A-Z][A-Z0-9_]{1,29}$'),
  CONSTRAINT ga_expense_categories_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 30)
);
CREATE UNIQUE INDEX IF NOT EXISTS ga_expense_categories_code_uidx ON public.ga_expense_categories (code);
CREATE UNIQUE INDEX IF NOT EXISTS ga_expense_categories_name_uidx ON public.ga_expense_categories (lower(btrim(name)));
ALTER TABLE public.ga_expense_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_expense_categories FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_expense_categories TO service_role;
INSERT INTO public.ga_expense_categories (code, name, sort_order, is_system) VALUES
  ('RENT', '房租', 1, true), ('WATER', '水費', 2, true), ('ELECTRIC', '電費', 3, true), ('GAS', '瓦斯', 4, true), ('TELECOM', '電話網路', 5, true),
  ('EQUIPMENT', '設備採購', 6, true), ('REPAIR', '維修', 7, true), ('SUPPLIES', '耗材', 8, true), ('OTHER', '其他', 9, true)
ON CONFLICT (code) DO NOTHING;

-- ===================================================================== 2. 請款單：時間欄與六狀態的追蹤欄位
ALTER TABLE public.ga_payment_requests ADD COLUMN IF NOT EXISTS pending_sign_at timestamptz;
ALTER TABLE public.ga_payment_requests ADD COLUMN IF NOT EXISTS sent_finance_at timestamptz;
ALTER TABLE public.ga_payment_requests ADD COLUMN IF NOT EXISTS sent_finance_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.ga_payment_requests ADD COLUMN IF NOT EXISTS returned_at timestamptz;
ALTER TABLE public.ga_payment_requests ADD COLUMN IF NOT EXISTS return_reason text;
COMMENT ON COLUMN public.ga_payment_requests.pending_sign_at IS '最近一次進入待送簽的時間（送簽或補完送回）';
COMMENT ON COLUMN public.ga_payment_requests.sent_finance_at IS '紙本送財會的時間（退回補件時清空；完整歷史看事件）';
COMMENT ON COLUMN public.ga_payment_requests.returned_at IS '最後一次退回補件的時間（完整歷史看事件）';

-- ===================================================================== 3. 請款明細：使用單位與費用類別（採購與水電兩張明細表）
ALTER TABLE public.ga_payment_request_lines ADD COLUMN IF NOT EXISTS usage_unit_type text;
ALTER TABLE public.ga_payment_request_lines ADD COLUMN IF NOT EXISTS usage_unit_id uuid;
ALTER TABLE public.ga_payment_request_lines ADD COLUMN IF NOT EXISTS usage_unit_label text;
ALTER TABLE public.ga_payment_request_lines ADD COLUMN IF NOT EXISTS usage_note text;
ALTER TABLE public.ga_payment_request_lines ADD COLUMN IF NOT EXISTS expense_category_id uuid REFERENCES public.ga_expense_categories(id) ON DELETE RESTRICT;
ALTER TABLE public.ga_payment_request_bill_lines ADD COLUMN IF NOT EXISTS usage_unit_type text;
ALTER TABLE public.ga_payment_request_bill_lines ADD COLUMN IF NOT EXISTS usage_unit_id uuid;
ALTER TABLE public.ga_payment_request_bill_lines ADD COLUMN IF NOT EXISTS usage_unit_label text;
ALTER TABLE public.ga_payment_request_bill_lines ADD COLUMN IF NOT EXISTS usage_note text;
ALTER TABLE public.ga_payment_request_bill_lines ADD COLUMN IF NOT EXISTS expense_category_id uuid REFERENCES public.ga_expense_categories(id) ON DELETE RESTRICT;
ALTER TABLE public.ga_payment_request_lines DROP CONSTRAINT IF EXISTS ga_pay_lines_dims_check;
ALTER TABLE public.ga_payment_request_lines ADD CONSTRAINT ga_pay_lines_dims_check CHECK (
  (usage_unit_type IS NULL OR usage_unit_type IN ('STORE', 'DEPARTMENT', 'DORM')) AND ((usage_unit_type IS NULL) = (usage_unit_id IS NULL))
  AND (usage_note IS NULL OR char_length(usage_note) BETWEEN 1 AND 40));
ALTER TABLE public.ga_payment_request_bill_lines DROP CONSTRAINT IF EXISTS ga_pay_bill_lines_dims_check;
ALTER TABLE public.ga_payment_request_bill_lines ADD CONSTRAINT ga_pay_bill_lines_dims_check CHECK (
  (usage_unit_type IS NULL OR usage_unit_type IN ('STORE', 'DEPARTMENT', 'DORM')) AND ((usage_unit_type IS NULL) = (usage_unit_id IS NULL))
  AND (usage_note IS NULL OR char_length(usage_note) BETWEEN 1 AND 40));
CREATE INDEX IF NOT EXISTS idx_ga_pay_lines_usage_unit ON public.ga_payment_request_lines (usage_unit_id) WHERE usage_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_pay_lines_category ON public.ga_payment_request_lines (expense_category_id) WHERE expense_category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_pay_bill_lines_usage_unit ON public.ga_payment_request_bill_lines (usage_unit_id) WHERE usage_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_pay_bill_lines_category ON public.ga_payment_request_bill_lines (expense_category_id) WHERE expense_category_id IS NOT NULL;
COMMENT ON COLUMN public.ga_payment_request_lines.usage_unit_type IS '使用單位類型：STORE 門市、DEPARTMENT 總部部門、DORM 宿舍（預留，第一批選項不出現）；不加外鍵，由 ga_p1c_check_unit 驗證';
COMMENT ON COLUMN public.ga_payment_request_lines.usage_unit_label IS '送簽時快照的名稱，門市改名、閉店後歷史單據仍顯示當時名稱';

-- ===================================================================== 4. 事件類型加入 send_finance、resubmit、set_dimensions
ALTER TABLE public.ga_payment_request_events DROP CONSTRAINT IF EXISTS ga_payment_request_events_type_check;
ALTER TABLE public.ga_payment_request_events ADD CONSTRAINT ga_payment_request_events_type_check CHECK (event_type = ANY (ARRAY['create', 'update', 'submit', 'send_finance', 'return', 'resubmit', 'mark_paid', 'void', 'note', 'refresh_bank', 'set_dimensions', 'prepay_refund', 'cancel_auto_pay']));

-- ===================================================================== 5. 輔助函式（內部用）
CREATE OR REPLACE FUNCTION public.ga_p1c_status_label(p text) RETURNS text LANGUAGE sql IMMUTABLE
AS $f$ SELECT CASE p WHEN 'DRAFT' THEN '草稿' WHEN 'PENDING_SIGN' THEN '待送簽' WHEN 'SENT_TO_FINANCE' THEN '已送財會' WHEN 'RETURNED' THEN '退回補件' WHEN 'PAID' THEN '已付款' WHEN 'VOID' THEN '已作廢' ELSE COALESCE(p, '') END $f$;

CREATE OR REPLACE FUNCTION public.ga_p1c_unit_label(p_type text, p_id uuid) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v text;
BEGIN
  IF p_id IS NULL THEN RETURN NULL; END IF;
  IF p_type = 'STORE' THEN
    SELECT s.store_code || ' ' || COALESCE(nullif(btrim(s.short_name), ''), s.store_name) INTO v FROM public.stores s WHERE s.id = p_id;
  ELSIF p_type = 'DEPARTMENT' THEN
    SELECT u.name INTO v FROM public.organization_units u WHERE u.id = p_id AND u.status = 'active';
  END IF;
  RETURN v;
END;
$f$;

-- 驗證使用單位並回傳名稱；兩個都空回 NULL。宿舍資料結構預留，目前不開放選擇。
CREATE OR REPLACE FUNCTION public.ga_p1c_check_unit(p_type text, p_id uuid) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v text;
BEGIN
  IF p_type IS NULL AND p_id IS NULL THEN RETURN NULL; END IF;
  IF (p_type IS NULL) <> (p_id IS NULL) THEN PERFORM public.ga_rq_raise(400, 'UNIT_INVALID', '使用單位要同時選類型與對象'); END IF;
  IF p_type = 'DORM' THEN PERFORM public.ga_rq_raise(400, 'UNIT_INVALID', '宿舍的使用單位目前還不開放選擇'); END IF;
  IF p_type NOT IN ('STORE', 'DEPARTMENT') THEN PERFORM public.ga_rq_raise(400, 'UNIT_INVALID', '使用單位的類型只能是門市或總部部門'); END IF;
  v := public.ga_p1c_unit_label(p_type, p_id);
  IF v IS NULL THEN PERFORM public.ga_rq_raise(404, 'UNIT_NOT_FOUND', '找不到這個使用單位（門市或部門），請重新選擇'); END IF;
  RETURN v;
END;
$f$;

CREATE OR REPLACE FUNCTION public.ga_p1c_check_category(p_id uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ga_expense_categories WHERE id = p_id AND is_active) THEN
    PERFORM public.ga_rq_raise(404, 'CATEGORY_NOT_FOUND', '找不到這個費用類別，或已被停用，請重新選擇');
  END IF;
END;
$f$;

-- 修改明細前把現有的使用單位與費用類別暫存（交易內有效），重建明細時沿用，畫面沒重填也不會被清掉。
CREATE OR REPLACE FUNCTION public.ga_p1c_stash_dims(p_pr uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v jsonb;
BEGIN
  SELECT COALESCE(jsonb_object_agg(x.k, x.d), '{}'::jsonb) INTO v FROM (
    SELECT l.receipt_id::text || ':' || COALESCE(l.invoice_id::text, '') AS k,
           jsonb_build_object('usage_unit_type', l.usage_unit_type, 'usage_unit_id', l.usage_unit_id, 'usage_unit_label', l.usage_unit_label, 'usage_note', l.usage_note, 'expense_category_id', l.expense_category_id) AS d
      FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr
    UNION ALL
    -- 後備鍵：改了某列的發票時找不到「驗入單:發票」完整鍵，退回只用驗入單比對（同驗入單多列時取最後一列）
    SELECT 'R:' || l.receipt_id::text AS k,
           jsonb_build_object('usage_unit_type', l.usage_unit_type, 'usage_unit_id', l.usage_unit_id, 'usage_unit_label', l.usage_unit_label, 'usage_note', l.usage_note, 'expense_category_id', l.expense_category_id) AS d
      FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr
    UNION ALL
    SELECT l.bill_id::text AS k,
           jsonb_build_object('usage_unit_type', l.usage_unit_type, 'usage_unit_id', l.usage_unit_id, 'usage_unit_label', l.usage_unit_label, 'usage_note', l.usage_note, 'expense_category_id', l.expense_category_id) AS d
      FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr) x;
  IF v <> '{}'::jsonb THEN PERFORM set_config('ga.p1c_dims', jsonb_build_object('pr', p_pr, 'map', v)::text, true); END IF;
END;
$f$;

CREATE OR REPLACE FUNCTION public.ga_p1c_stash_get(p_pr uuid, p_key text) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v jsonb;
BEGIN
  BEGIN v := nullif(current_setting('ga.p1c_dims', true), '')::jsonb; EXCEPTION WHEN OTHERS THEN v := NULL; END;
  IF v IS NULL OR v ->> 'pr' IS DISTINCT FROM p_pr::text THEN RETURN NULL; END IF;
  IF v -> 'map' -> p_key IS NULL AND position(':' IN p_key) > 0 THEN RETURN v -> 'map' -> ('R:' || split_part(p_key, ':', 1)); END IF;
  RETURN v -> 'map' -> p_key;
END;
$f$;

-- 決定一列明細的使用單位與費用類別：本次傳入 > 修改前保留 > 預設（水電帶帳單門市與費用類型；採購帶直送門市與「設備採購」）。
CREATE OR REPLACE FUNCTION public.ga_p1c_line_dims(p_src text, p_pr uuid, p_key text, p_store uuid, p_expense_type text, p_el jsonb DEFAULT NULL, p_po uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  s jsonb := public.ga_p1c_stash_get(p_pr, p_key);
  v_type text;
  v_id uuid;
  v_label text;
  v_note text;
  v_cat uuid;
  v_stores uuid[];
  v_code text;
BEGIN
  IF p_el IS NOT NULL AND (p_el ? 'usage_unit_type' OR p_el ? 'usage_unit_id') THEN
    v_type := nullif(upper(btrim(COALESCE(p_el ->> 'usage_unit_type', ''))), '');
    v_id := public.ga_pay_uuid(p_el ->> 'usage_unit_id', '使用單位', false);
    v_label := public.ga_p1c_check_unit(v_type, v_id);
  ELSIF s IS NOT NULL THEN
    v_type := s ->> 'usage_unit_type'; v_id := nullif(s ->> 'usage_unit_id', '')::uuid; v_label := s ->> 'usage_unit_label';
  ELSIF p_src = 'BILL' AND p_store IS NOT NULL THEN
    v_type := 'STORE'; v_id := p_store; v_label := public.ga_p1c_unit_label('STORE', p_store);
  ELSIF p_src = 'PURCHASE' AND p_po IS NOT NULL THEN
    SELECT array_agg(DISTINCT i.target_store_id) INTO v_stores FROM public.ga_purchase_order_items i WHERE i.po_id = p_po AND i.target_store_id IS NOT NULL;
    IF cardinality(v_stores) = 1 THEN v_type := 'STORE'; v_id := v_stores[1]; v_label := public.ga_p1c_unit_label('STORE', v_id); END IF;
  END IF;
  IF p_el IS NOT NULL AND p_el ? 'usage_note' THEN v_note := public.ga_pay_txt(p_el, 'usage_note', 40, '使用單位備註');
  ELSIF s IS NOT NULL THEN v_note := nullif(s ->> 'usage_note', ''); END IF;
  IF p_el IS NOT NULL AND p_el ? 'expense_category_id' THEN
    v_cat := public.ga_pay_uuid(p_el ->> 'expense_category_id', '費用類別', false);
    PERFORM public.ga_p1c_check_category(v_cat);
  ELSIF s IS NOT NULL THEN
    v_cat := nullif(s ->> 'expense_category_id', '')::uuid;
  ELSE
    v_code := CASE WHEN p_src = 'BILL' THEN CASE p_expense_type WHEN 'WATER' THEN 'WATER' WHEN 'ELECTRICITY' THEN 'ELECTRIC' WHEN 'PHONE' THEN 'TELECOM' WHEN 'INTERNET' THEN 'TELECOM' END ELSE 'EQUIPMENT' END;
    IF v_code IS NOT NULL THEN SELECT c.id INTO v_cat FROM public.ga_expense_categories c WHERE c.code = v_code AND c.is_active; END IF;
  END IF;
  RETURN jsonb_build_object('usage_unit_type', v_type, 'usage_unit_id', v_id, 'usage_unit_label', v_label, 'usage_note', v_note, 'expense_category_id', v_cat);
END;
$f$;

-- 送簽與補完送回前：每一列都要有使用單位與費用類別（沒有明細的預付款不檢查）。
CREATE OR REPLACE FUNCTION public.ga_p1c_check_dimensions(p_pr uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_missing jsonb;
  v_nos text;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('line_no', x.line_no, 'need_unit', x.nu, 'need_category', x.nc) ORDER BY x.line_no), '[]'::jsonb),
         string_agg(x.line_no::text, '、' ORDER BY x.line_no)
    INTO v_missing, v_nos
    FROM (SELECT l.line_no, (l.usage_unit_id IS NULL) AS nu, (l.expense_category_id IS NULL) AS nc FROM public.ga_payment_request_lines l
           WHERE l.pr_id = p_pr AND (l.usage_unit_id IS NULL OR l.expense_category_id IS NULL)
          UNION ALL
          SELECT l.line_no, (l.usage_unit_id IS NULL), (l.expense_category_id IS NULL) FROM public.ga_payment_request_bill_lines l
           WHERE l.pr_id = p_pr AND l.active AND (l.usage_unit_id IS NULL OR l.expense_category_id IS NULL)) x;
  IF jsonb_array_length(v_missing) > 0 THEN
    PERFORM public.ga_rq_raise(400, 'DIMENSION_REQUIRED', '第 ' || v_nos || ' 列還沒選使用單位或費用類別，請補選後再送出', jsonb_build_object('missing_lines', v_missing));
  END IF;
END;
$f$;

-- 送簽時把使用單位名稱快照下來（之後門市改名、閉店，歷史單據仍顯示當時的名稱）。
CREATE OR REPLACE FUNCTION public.ga_p1c_snapshot_labels(p_pr uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  UPDATE public.ga_payment_request_lines l SET usage_unit_label = COALESCE(public.ga_p1c_unit_label(l.usage_unit_type, l.usage_unit_id), l.usage_unit_label) WHERE l.pr_id = p_pr AND l.usage_unit_id IS NOT NULL;
  UPDATE public.ga_payment_request_bill_lines l SET usage_unit_label = COALESCE(public.ga_p1c_unit_label(l.usage_unit_type, l.usage_unit_id), l.usage_unit_label) WHERE l.pr_id = p_pr AND l.usage_unit_id IS NOT NULL;
END;
$f$;

-- 依明細 id 補填或修改使用單位／費用類別／備註。p_only_null = true（鎖定的舊單補填）：只能填空白欄位，不改金額；寫入以交易內旗標放行明細守衛。
CREATE OR REPLACE FUNCTION public.ga_p1c_apply_dims(p_pr uuid, p_dims jsonb, p_only_null boolean) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  e jsonb;
  v_lid uuid;
  v_tbl text;
  c_type text; c_id uuid; c_label text; c_note text; c_cat uuid; c_no integer;
  n_type text; n_id uuid; n_label text; n_note text; n_cat uuid;
  v_changed integer := 0;
BEGIN
  IF p_dims IS NULL OR jsonb_typeof(p_dims) <> 'array' OR jsonb_array_length(p_dims) = 0 THEN PERFORM public.ga_rq_raise(400, 'BAD_PAYLOAD', '請提供要設定的明細（lines 陣列）'); END IF;
  IF jsonb_array_length(p_dims) > 300 THEN PERFORM public.ga_rq_raise(400, 'TOO_MANY_ITEMS', '一次最多設定 300 列'); END IF;
  IF p_only_null THEN PERFORM set_config('ga.pr_set_dims', p_pr::text, true); END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(p_dims) LOOP
    IF jsonb_typeof(e) <> 'object' THEN PERFORM public.ga_rq_raise(400, 'BAD_PAYLOAD', '明細格式錯誤'); END IF;
    v_lid := public.ga_pay_uuid(e ->> 'line_id', '明細', true);
    v_tbl := 'P';
    SELECT l.usage_unit_type, l.usage_unit_id, l.usage_unit_label, l.usage_note, l.expense_category_id, l.line_no INTO c_type, c_id, c_label, c_note, c_cat, c_no
      FROM public.ga_payment_request_lines l WHERE l.id = v_lid AND l.pr_id = p_pr;
    IF NOT FOUND THEN
      v_tbl := 'B';
      SELECT l.usage_unit_type, l.usage_unit_id, l.usage_unit_label, l.usage_note, l.expense_category_id, l.line_no INTO c_type, c_id, c_label, c_note, c_cat, c_no
        FROM public.ga_payment_request_bill_lines l WHERE l.id = v_lid AND l.pr_id = p_pr;
      IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'LINE_NOT_FOUND', '這張請款單找不到要設定的明細，請重新整理後再試'); END IF;
    END IF;
    n_type := c_type; n_id := c_id; n_label := c_label; n_note := c_note; n_cat := c_cat;
    IF e ? 'usage_unit_type' OR e ? 'usage_unit_id' THEN
      n_type := nullif(upper(btrim(COALESCE(e ->> 'usage_unit_type', ''))), '');
      n_id := public.ga_pay_uuid(e ->> 'usage_unit_id', '使用單位', false);
      IF n_type IS DISTINCT FROM c_type OR n_id IS DISTINCT FROM c_id THEN n_label := public.ga_p1c_check_unit(n_type, n_id); END IF;
    END IF;
    IF e ? 'usage_note' THEN n_note := public.ga_pay_txt(e, 'usage_note', 40, '使用單位備註'); END IF;
    IF e ? 'expense_category_id' THEN
      n_cat := public.ga_pay_uuid(e ->> 'expense_category_id', '費用類別', false);
      IF n_cat IS DISTINCT FROM c_cat THEN PERFORM public.ga_p1c_check_category(n_cat); END IF;
    END IF;
    IF p_only_null THEN
      IF (c_id IS NOT NULL AND (n_id IS DISTINCT FROM c_id OR n_type IS DISTINCT FROM c_type))
         OR (c_cat IS NOT NULL AND n_cat IS DISTINCT FROM c_cat) OR (c_note IS NOT NULL AND n_note IS DISTINCT FROM c_note) THEN
        PERFORM public.ga_rq_raise(409, 'DIMENSION_LOCKED', '第 ' || c_no || ' 列已經有資料，鎖定的請款單只能補填空白的欄位；要改請先退回補件', jsonb_build_object('line_no', c_no));
      END IF;
    END IF;
    IF (n_type, n_id, n_note, n_cat) IS NOT DISTINCT FROM (c_type, c_id, c_note, c_cat) THEN CONTINUE; END IF;
    IF v_tbl = 'P' THEN
      UPDATE public.ga_payment_request_lines SET usage_unit_type = n_type, usage_unit_id = n_id, usage_unit_label = n_label, usage_note = n_note, expense_category_id = n_cat WHERE id = v_lid;
    ELSE
      UPDATE public.ga_payment_request_bill_lines SET usage_unit_type = n_type, usage_unit_id = n_id, usage_unit_label = n_label, usage_note = n_note, expense_category_id = n_cat WHERE id = v_lid;
    END IF;
    v_changed := v_changed + 1;
  END LOOP;
  IF p_only_null THEN PERFORM set_config('ga.pr_set_dims', '', true); END IF;
  RETURN v_changed;
END;
$f$;

CREATE OR REPLACE FUNCTION public.ga_p1c_dim_filter_ok(p_pr uuid, v_f jsonb) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_unit uuid := nullif(btrim(COALESCE(v_f ->> 'usage_unit_id', '')), '')::uuid;
  v_cat uuid := nullif(btrim(COALESCE(v_f ->> 'expense_category_id', '')), '')::uuid;
BEGIN
  IF v_unit IS NULL AND v_cat IS NULL THEN RETURN true; END IF;
  RETURN (v_unit IS NULL OR EXISTS (SELECT 1 FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr AND l.usage_unit_id = v_unit)
                         OR EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr AND l.active AND l.usage_unit_id = v_unit))
     AND (v_cat IS NULL OR EXISTS (SELECT 1 FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr AND l.expense_category_id = v_cat)
                         OR EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr AND l.active AND l.expense_category_id = v_cat));
END;
$f$;

CREATE OR REPLACE FUNCTION public.ga_p1c_req_unit_labels(p_pr uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$ SELECT COALESCE(jsonb_agg(DISTINCT x.label ORDER BY x.label), '[]'::jsonb) FROM (
  SELECT l.usage_unit_label AS label FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr AND l.usage_unit_label IS NOT NULL
  UNION ALL SELECT l.usage_unit_label FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr AND l.active AND l.usage_unit_label IS NOT NULL) x $f$;

CREATE OR REPLACE FUNCTION public.ga_p1c_req_category_names(p_pr uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$ SELECT COALESCE(jsonb_agg(DISTINCT x.name ORDER BY x.name), '[]'::jsonb) FROM (
  SELECT c.name FROM public.ga_payment_request_lines l JOIN public.ga_expense_categories c ON c.id = l.expense_category_id WHERE l.pr_id = p_pr
  UNION ALL SELECT c.name FROM public.ga_payment_request_bill_lines l JOIN public.ga_expense_categories c ON c.id = l.expense_category_id WHERE l.pr_id = p_pr AND l.active) x $f$;

-- ===================================================================== 6. 對外 RPC：使用單位選項、費用類別管理
CREATE OR REPLACE FUNCTION public.ga_ws_pay_usage_units() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看請款單的權限'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'stores', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'code', s.store_code, 'label', s.store_code || ' ' || COALESCE(nullif(btrim(s.short_name), ''), s.store_name), 'closed', NOT COALESCE(s.is_active, true))
                  ORDER BY (NOT COALESCE(s.is_active, true)), s.store_code), '[]'::jsonb) FROM public.stores s),
    'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'code', u.code, 'label', u.name) ORDER BY u.sort_order, u.name), '[]'::jsonb) FROM public.organization_units u WHERE u.status = 'active')));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$f$;

CREATE OR REPLACE FUNCTION public.ga_ws_expense_category_list() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看請款單的權限'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'can_edit', public.ga_pay_can_manage(v_uid), 'data', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name, 'sort_order', c.sort_order, 'is_active', c.is_active, 'is_system', c.is_system, 'updated_at', c.updated_at,
             'in_use', (SELECT count(*) FROM public.ga_payment_request_lines l WHERE l.expense_category_id = c.id) + (SELECT count(*) FROM public.ga_payment_request_bill_lines l WHERE l.expense_category_id = c.id))
           ORDER BY c.sort_order, c.code) FROM public.ga_expense_categories c), '[]'::jsonb));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$f$;

-- 新增或改名／調整排序（有 id 是修改）。代碼是穩定鍵：已建立的項目不能改代碼，改名只改顯示。
CREATE OR REPLACE FUNCTION public.ga_ws_expense_category_save(p_payload jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  c public.ga_expense_categories%ROWTYPE;
  v_id uuid;
  v_name text;
  v_sort integer;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有調整費用類別的權限（需要請款管理權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  v_name := public.ga_pay_txt(p, 'name', 30, '類別名稱');
  IF p ? 'sort_order' THEN
    IF (p ->> 'sort_order') !~ '^[0-9]{1,4}$' THEN RETURN public.ga_rq_err(400, 'FIELD_TYPE', '排序要是 0 到 9999 的整數'); END IF;
    v_sort := (p ->> 'sort_order')::integer;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_expense_categories', 0));
  IF nullif(btrim(COALESCE(p ->> 'id', '')), '') IS NULL THEN
    IF v_name IS NULL THEN RETURN public.ga_rq_err(400, 'FIELD_REQUIRED', '請填寫類別名稱'); END IF;
    IF EXISTS (SELECT 1 FROM public.ga_expense_categories WHERE lower(btrim(name)) = lower(v_name)) THEN RETURN public.ga_rq_err(409, 'DUPLICATE_NAME', '已有同名的費用類別'); END IF;
    INSERT INTO public.ga_expense_categories (code, name, sort_order, is_system, created_by, updated_by)
    VALUES ('C' || lpad(nextval('public.ga_expense_category_seq')::text, 4, '0'), v_name, COALESCE(v_sort, (SELECT COALESCE(max(sort_order), 0) + 1 FROM public.ga_expense_categories)), false, v_uid, v_uid) RETURNING id INTO v_id;
  ELSE
    v_id := public.ga_pay_uuid(p ->> 'id', '費用類別', true);
    SELECT * INTO c FROM public.ga_expense_categories WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這個費用類別'); END IF;
    IF v_name IS NOT NULL AND lower(v_name) <> lower(c.name) AND EXISTS (SELECT 1 FROM public.ga_expense_categories WHERE lower(btrim(name)) = lower(v_name) AND id <> c.id) THEN RETURN public.ga_rq_err(409, 'DUPLICATE_NAME', '已有同名的費用類別'); END IF;
    UPDATE public.ga_expense_categories SET name = COALESCE(v_name, name), sort_order = COALESCE(v_sort, sort_order), updated_by = v_uid, updated_at = clock_timestamp() WHERE id = c.id;
  END IF;
  RETURN public.ga_ws_expense_category_list() || jsonb_build_object('id', v_id);
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$f$;

CREATE OR REPLACE FUNCTION public.ga_ws_expense_category_set_active(p_id uuid, p_active boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有調整費用類別的權限（需要請款管理權限）'); END IF;
  IF p_active IS NULL THEN RETURN public.ga_rq_err(400, 'FIELD_REQUIRED', '請指定要啟用或停用'); END IF;
  UPDATE public.ga_expense_categories SET is_active = p_active, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = p_id;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這個費用類別'); END IF;
  RETURN public.ga_ws_expense_category_list();
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$f$;

CREATE OR REPLACE FUNCTION public.ga_ws_expense_category_delete(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := auth.uid();
  c public.ga_expense_categories%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有調整費用類別的權限（需要請款管理權限）'); END IF;
  SELECT * INTO c FROM public.ga_expense_categories WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這個費用類別'); END IF;
  IF c.is_system THEN RETURN public.ga_rq_err(409, 'CATEGORY_SYSTEM', '系統預設的費用類別不能刪除，可以停用'); END IF;
  IF EXISTS (SELECT 1 FROM public.ga_payment_request_lines WHERE expense_category_id = c.id) OR EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines WHERE expense_category_id = c.id) THEN
    RETURN public.ga_rq_err(409, 'CATEGORY_IN_USE', '這個費用類別已被請款明細使用，不能刪除，請改用停用');
  END IF;
  DELETE FROM public.ga_expense_categories WHERE id = c.id;
  RETURN public.ga_ws_expense_category_list();
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$f$;

-- ===================================================================== 替換既有函式（以 DEV 現行定義為基礎，整函式替換；本文開頭帶 GAP1C 標記）
-- ---------------------------------------------------------------- ga_apply_due_payment_requests(date,uuid[])
CREATE OR REPLACE FUNCTION public.ga_apply_due_payment_requests(p_as_of date DEFAULT NULL::date, p_pr_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_today date := COALESCE(p_as_of, public.ga_po_today());
  r record;
  q public.ga_payment_requests%ROWTYPE;
  v_date date;
  v_method text;
  v_marked integer := 0;
  v_failed integer := 0;
  v_ids uuid[] := '{}';
  v_err text;
BEGIN
  FOR r IN SELECT id FROM public.ga_payment_requests WHERE status = 'SENT_TO_FINANCE' AND NOT auto_pay_off AND payee_type = 'VENDOR' AND (p_pr_ids IS NULL OR id = ANY (p_pr_ids)) ORDER BY created_at, id LOOP
    BEGIN
      SELECT * INTO q FROM public.ga_payment_requests WHERE id = r.id FOR UPDATE SKIP LOCKED;
      IF NOT FOUND OR q.status <> 'SENT_TO_FINANCE' OR q.auto_pay_off OR q.payee_type <> 'VENDOR' THEN CONTINUE; END IF;
      v_date := public.ga_pay_auto_pay_date(q.id);
      IF v_date IS NULL OR v_date > v_today THEN CONTINUE; END IF;
      v_method := COALESCE(q.pay_method, 'TRANSFER');
      PERFORM set_config('ga.pay_auto_mark', q.id::text, true);
      UPDATE public.ga_payment_requests SET status = 'PAID', pay_method = v_method, paid_date = v_date, paid_ref = NULL, paid_by = NULL, paid_at = now(), paid_auto = true, updated_at = clock_timestamp() WHERE id = q.id;
      PERFORM set_config('ga.pay_auto_mark', '', true);
      PERFORM public.ga_pay_event(q.id, 'mark_paid', 'SENT_TO_FINANCE', 'PAID', NULL, '付款日到期，系統自動標記已付款', q.amount_total,
        jsonb_build_object('auto', true, 'paid_date', v_date, 'pay_method', v_method, 'pay_method_defaulted', q.pay_method IS NULL, 'as_of', v_today,
          'date_source', CASE WHEN q.expected_pay_date IS NOT NULL THEN 'expected_pay_date' ELSE 'bill_due_date' END,
          'date_before_created', v_date < (q.created_at AT TIME ZONE 'Asia/Taipei')::date), NULL);
      v_marked := v_marked + 1;
      v_ids := array_append(v_ids, q.id);
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      v_err := SQLERRM;
      RAISE WARNING 'ga_apply_due_payment_requests：請款單 % 自動標記失敗：%', r.id, v_err;
      -- 留下可查的紀錄（同一天同一張單只記一筆，避免每天洗版）；寫紀錄失敗不影響其他單
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM public.ga_payment_request_events e WHERE e.pr_id = r.id AND e.event_type = 'note' AND e.payload ->> 'auto_pay_failed' = 'true' AND e.payload ->> 'as_of' = v_today::text) THEN
          PERFORM public.ga_pay_event(r.id, 'note', 'SENT_TO_FINANCE', 'SENT_TO_FINANCE', NULL, '自動標記已付款失敗，請手動處理', NULL, jsonb_build_object('auto_pay_failed', true, 'as_of', v_today, 'error', left(v_err, 300)), NULL);
        END IF;
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'as_of', v_today, 'marked', v_marked, 'failed', v_failed, 'ids', to_jsonb(v_ids));
END;
$function$
;

-- ---------------------------------------------------------------- ga_hm_counts()
CREATE OR REPLACE FUNCTION public.ga_hm_counts()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  v_out jsonb := '{}'::jsonb;
  v_days integer;
  v_approve boolean;
  v_po_view boolean;
  v_n integer;
  v_pay boolean;
  v_tol numeric;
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
  RETURN v_out;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_home_summary()
CREATE OR REPLACE FUNCTION public.ga_ws_home_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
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
  IF v_c ? 'contract_due' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.name, 'sub', '合約到期 ' || x.contract_end_date::text, 'at', x.contract_end_date) ORDER BY x.contract_end_date, x.id), '[]'::jsonb) INTO v_top
      FROM (SELECT v.id, v.name, v.contract_end_date FROM public.ga_vendors v WHERE public.ga_vd_contract_due(v.status, v.contract_required, v.contract_end_date) ORDER BY v.contract_end_date, v.id LIMIT 5) x;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'contract_due', 'label', '30 天內到期合約（含已過期）', 'menu', 'vendors', 'count', (v_c ->> 'contract_due')::integer, 'top', v_top));
  END IF;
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
  IF v_c ? 'onboarding_review' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', r ->> 'id', 'title', r ->> 'name', 'sub', CASE r ->> 'asset_type' WHEN 'EQUIPMENT' THEN '設備貼標待複核' ELSE '設施貼標待複核' END, 'at', r ->> 'updated_at')), '[]'::jsonb) INTO v_top
      FROM jsonb_array_elements(COALESCE((public.ga_ws_onboarding_list(ARRAY['PENDING_GA_REVIEW'], NULL, NULL, NULL, 5, 0)) -> 'data' -> 'rows', '[]'::jsonb)) r;
    v_items := v_items || jsonb_build_array(jsonb_build_object('key', 'onboarding_review', 'label', '貼標待複核', 'menu', 'onboarding', 'count', (v_c ->> 'onboarding_review')::integer, 'top', v_top));
  END IF;
  SELECT COALESCE(sum(value::integer), 0) INTO v_total FROM jsonb_each_text(v_c - 'po_menu');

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
$function$
;

-- ---------------------------------------------------------------- ga_ib1_pay_buyer_freeze()
CREATE OR REPLACE FUNCTION public.ga_ib1_pay_buyer_freeze()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  c public.ga_buyer_companies%ROWTYPE;
BEGIN
  IF OLD.status IN ('DRAFT', 'RETURNED') AND NEW.status = 'PENDING_SIGN' THEN
    SELECT * INTO c FROM public.ga_buyer_companies WHERE id = COALESCE(NEW.buyer_company_id, public.ga_ib1_buyer_default_id());
    IF FOUND AND NOT c.is_active THEN
      PERFORM public.ga_rq_raise(404, 'BUYER_NOT_FOUND', '買受人公司「' || c.name || '」已停用，請重新選擇抬頭後再送出');
    END IF;
    IF FOUND THEN
      NEW.buyer_company_id := c.id; NEW.buyer_title_snapshot := c.name; NEW.buyer_tax_id_snapshot := c.tax_id;
    ELSE
      SELECT value_text INTO NEW.buyer_title_snapshot FROM public.ga_workflow_settings WHERE key = 'pay_buyer_title';
      SELECT value_text INTO NEW.buyer_tax_id_snapshot FROM public.ga_workflow_settings WHERE key = 'pay_buyer_tax_id';
    END IF;
  ELSIF OLD.status NOT IN ('DRAFT', 'RETURNED') AND (NEW.buyer_company_id, NEW.buyer_title_snapshot, NEW.buyer_tax_id_snapshot) IS DISTINCT FROM (OLD.buyer_company_id, OLD.buyer_title_snapshot, OLD.buyer_tax_id_snapshot) THEN
    IF NOT (OLD.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE') AND NEW.status = 'RETURNED') THEN RAISE EXCEPTION '已送簽、已送財會或已付款的請款單，買受人抬頭不能修改' USING ERRCODE = 'GA045'; END IF;
  END IF;
  -- 退回草稿：清掉快照，之後依選擇的公司重新凍結
  IF OLD.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE') AND NEW.status = 'RETURNED' THEN NEW.buyer_title_snapshot := NULL; NEW.buyer_tax_id_snapshot := NULL; END IF;
  RETURN NEW;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ib1_payee_guard()
CREATE OR REPLACE FUNCTION public.ga_ib1_payee_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
BEGIN
  IF OLD.status NOT IN ('DRAFT', 'RETURNED') AND (NEW.payee_type, NEW.payee_profile_id, NEW.payee_name_snapshot, NEW.payee_account_snapshot) IS DISTINCT FROM (OLD.payee_type, OLD.payee_profile_id, OLD.payee_name_snapshot, OLD.payee_account_snapshot) THEN
    RAISE EXCEPTION '已送簽、已送財會或已付款的請款單，付款對象不能修改' USING ERRCODE = 'GA045';
  END IF;
  IF OLD.status = 'PAID' AND (NEW.pay_card_last4, NEW.pay_platform) IS DISTINCT FROM (OLD.pay_card_last4, OLD.pay_platform) THEN
    RAISE EXCEPTION '已付款的請款單，付款資訊不能修改' USING ERRCODE = 'GA045';
  END IF;
  IF OLD.status IN ('DRAFT', 'RETURNED') AND NEW.status = 'PENDING_SIGN' AND NEW.payee_type = 'EMPLOYEE' THEN
    -- 審查 M3：送出時一律以同仁目前的匯款帳戶覆寫快照（草稿期間帳戶若被改過，不會匯到舊帳號）
    NEW.payee_account_snapshot := public.ga_ib1_payee_account_snapshot(NEW.payee_profile_id);
    IF NEW.payee_account_snapshot = '{}'::jsonb THEN
      PERFORM public.ga_rq_raise(409, 'PAYEE_NO_ACCOUNT', '這位同仁還沒有登錄匯款帳戶，請同仁到「我的代墊款」登錄，或由會計代為登錄');
    END IF;
  END IF;
  IF NEW.status = 'PAID' AND OLD.status <> 'PAID' AND NEW.payee_type = 'EMPLOYEE' THEN
    IF NEW.paid_by IS NOT DISTINCT FROM NEW.payee_profile_id THEN
      PERFORM public.ga_rq_raise(403, 'SELF_PAYEE', '不能自己核付自己的代墊款，請其他同仁處理');
    END IF;
    IF NEW.pay_method NOT IN ('TRANSFER', 'CASH', 'CHECK') THEN
      PERFORM public.ga_rq_raise(400, 'PAY_METHOD', '同仁代墊的款項只能用轉帳、現金或支票還給同仁');
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ib1_prepay_close_guard(uuid)
CREATE OR REPLACE FUNCTION public.ga_ib1_prepay_close_guard(p_po uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_bal numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE prepay_po_id = p_po AND pay_kind = 'PREPAY' AND status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID')) THEN RETURN; END IF;
  v_bal := public.ga_pay_po_prepay_balance(p_po);
  IF v_bal > public.ga_pay_tol() THEN
    PERFORM public.ga_po_raise(409, 'PREPAY_BALANCE_OPEN', '這張採購單還有預付款 NT$' || public.ga_pay_money(v_bal) || ' 未核銷，請先登記退款或轉抵，或等到貨核銷後再處理', jsonb_build_object('prepay_balance', v_bal));
  END IF;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ib1_prepay_overview(uuid)
CREATE OR REPLACE FUNCTION public.ga_ib1_prepay_overview(p_po uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  o public.ga_purchase_orders%ROWTYPE;
  v_today date := public.ga_po_today();
  v_bal numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE prepay_po_id = p_po AND pay_kind = 'PREPAY' AND status <> 'VOID') THEN RETURN NULL; END IF;
  SELECT * INTO o FROM public.ga_purchase_orders WHERE id = p_po;
  v_bal := public.ga_pay_po_prepay_balance(p_po);
  RETURN jsonb_build_object(
    'prepaid', COALESCE((SELECT sum(q.amount_total) FROM public.ga_payment_requests q WHERE q.prepay_po_id = p_po AND q.pay_kind = 'PREPAY' AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID')), 0),
    'paid', COALESCE((SELECT sum(q.amount_total) FROM public.ga_payment_requests q WHERE q.prepay_po_id = p_po AND q.pay_kind = 'PREPAY' AND q.status = 'PAID'), 0),
    'draft', COALESCE((SELECT sum(q.amount_total) FROM public.ga_payment_requests q WHERE q.prepay_po_id = p_po AND q.pay_kind = 'PREPAY' AND q.status IN ('DRAFT', 'RETURNED')), 0),
    'offset', public.ga_pay_po_offset(p_po),
    'refunded', COALESCE((SELECT sum(l.amount) FROM public.ga_payment_prepay_ledger l WHERE l.po_id = p_po AND l.kind = 'REFUND' AND l.reversed_at IS NULL), 0),
    'balance', v_bal,
    'unsettled', (o.status = 'RECEIVED' AND v_bal > public.ga_pay_tol()),
    'overdue', (o.status IN ('ORDERED', 'PARTIALLY_RECEIVED') AND o.expected_delivery_date IS NOT NULL AND o.expected_delivery_date < v_today AND v_bal > 0),
    'overdue_days', CASE WHEN o.status IN ('ORDERED', 'PARTIALLY_RECEIVED') AND o.expected_delivery_date IS NOT NULL AND o.expected_delivery_date < v_today AND v_bal > 0 THEN v_today - o.expected_delivery_date END,
    'requests', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', q.id, 'pr_no', q.pr_no, 'status', q.status, 'amount_total', q.amount_total, 'balance', public.ga_pay_prepay_balance(q.id)) ORDER BY q.created_at, q.id)
                            FROM public.ga_payment_requests q WHERE q.prepay_po_id = p_po AND q.pay_kind = 'PREPAY' AND q.status <> 'VOID'), '[]'::jsonb));
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_po_prepay_balance(uuid)
CREATE OR REPLACE FUNCTION public.ga_pay_po_prepay_balance(p_po uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */ SELECT COALESCE(sum(public.ga_pay_prepay_balance(q.id)), 0) FROM public.ga_payment_requests q WHERE q.prepay_po_id = p_po AND q.pay_kind = 'PREPAY' AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID'); $function$
;

-- ---------------------------------------------------------------- ga_pay_prepay_apply(uuid)
CREATE OR REPLACE FUNCTION public.ga_pay_prepay_apply(p_po uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  r record;
  pr record;
  v_remain numeric;
  v_take numeric;
  v_done numeric := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE prepay_po_id = p_po AND pay_kind = 'PREPAY' AND status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID')) THEN RETURN 0; END IF;
  PERFORM public.ga_pay_lock_po(p_po);
  FOR r IN SELECT x.id, public.ga_pay_receipt_total(x.id) AS tot FROM public.ga_purchase_receipts x WHERE x.po_id = p_po AND x.voided_at IS NULL ORDER BY x.received_date, x.created_at, x.id LOOP
    v_remain := r.tot - COALESCE((SELECT sum(l.claim_total) FROM public.ga_payment_request_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id WHERE l.receipt_id = r.id AND q.status <> 'VOID'), 0)
                      - public.ga_pay_receipt_offset(r.id);
    CONTINUE WHEN v_remain <= 0;
    FOR pr IN SELECT q.id, public.ga_pay_prepay_balance(q.id) AS bal FROM public.ga_payment_requests q
               WHERE q.prepay_po_id = p_po AND q.pay_kind = 'PREPAY' AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID') ORDER BY q.created_at, q.id LOOP
      EXIT WHEN v_remain <= 0;
      CONTINUE WHEN pr.bal <= 0;
      v_take := LEAST(v_remain, pr.bal);
      INSERT INTO public.ga_payment_prepay_ledger (created_by, prepay_pr_id, po_id, kind, receipt_id, amount) VALUES (auth.uid(), pr.id, p_po, 'OFFSET', r.id, v_take);
      v_remain := v_remain - v_take;
      v_done := v_done + v_take;
    END LOOP;
  END LOOP;
  RETURN v_done;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_prepay_balance(uuid)
CREATE OR REPLACE FUNCTION public.ga_pay_prepay_balance(p_pr uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
  SELECT COALESCE((SELECT q.amount_total - COALESCE((SELECT sum(l.amount) FROM public.ga_payment_prepay_ledger l WHERE l.prepay_pr_id = q.id AND l.reversed_at IS NULL), 0)
                     FROM public.ga_payment_requests q WHERE q.id = p_pr AND q.pay_kind = 'PREPAY' AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID')), 0);
$function$
;

-- ---------------------------------------------------------------- ga_ib1_prepay_guard()
CREATE OR REPLACE FUNCTION public.ga_ib1_prepay_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  o public.ga_purchase_orders%ROWTYPE;
BEGIN
  IF (NEW.pay_kind, NEW.prepay_po_id) IS DISTINCT FROM (OLD.pay_kind, OLD.prepay_po_id) THEN RAISE EXCEPTION '請款單的類型（一般／預付）與對應採購單建立後不能修改' USING ERRCODE = 'GA045'; END IF;
  IF NEW.pay_kind = 'PREPAY' AND OLD.status IN ('DRAFT', 'RETURNED') AND NEW.status = 'PENDING_SIGN' THEN
    PERFORM public.ga_pay_lock_po(NEW.prepay_po_id);
    SELECT * INTO o FROM public.ga_purchase_orders WHERE id = NEW.prepay_po_id;
    IF o.status NOT IN ('ORDERED', 'PARTIALLY_RECEIVED') THEN
      PERFORM public.ga_rq_raise(409, 'PREPAY_PO_STATE', '採購單 ' || o.po_no || ' 目前是「' || public.ga_po_status_label(o.status) || '」，已下訂且還沒全部到貨或結案的採購單才能送出預付款');
    END IF;
    PERFORM public.ga_ib1_prepay_cap_check(NEW.prepay_po_id, NEW.id, NEW.amount_total);
  END IF;
  RETURN NEW;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ib1_prepay_sync()
CREATE OR REPLACE FUNCTION public.ga_ib1_prepay_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_released numeric;
  v_applied numeric;
  v_po uuid;
BEGIN
  IF OLD.status = NEW.status THEN RETURN NULL; END IF;
  IF NEW.pay_kind <> 'PREPAY' THEN
    IF NEW.status = 'VOID' THEN
      FOR v_po IN SELECT DISTINCT l.po_id FROM public.ga_payment_request_lines l WHERE l.pr_id = NEW.id ORDER BY 1 LOOP PERFORM public.ga_pay_prepay_apply(v_po); END LOOP;
    END IF;
    RETURN NULL;
  END IF;
  IF OLD.status IN ('DRAFT', 'RETURNED') AND NEW.status = 'PENDING_SIGN' THEN
    v_applied := public.ga_pay_prepay_apply(NEW.prepay_po_id);
    IF v_applied > 0 THEN
      INSERT INTO public.ga_payment_request_events (pr_id, event_type, from_status, to_status, actor_id, reason, amount_total, payload, created_at)
        VALUES (NEW.id, 'note', NEW.status, NEW.status, auth.uid(), '送出時依既有進貨核銷預付款 NT$' || v_applied::bigint, NEW.amount_total, jsonb_build_object('prepay_applied', v_applied), clock_timestamp());
    END IF;
  ELSIF (OLD.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE') AND NEW.status = 'RETURNED') OR NEW.status = 'VOID' THEN
    PERFORM public.ga_pay_lock_po(NEW.prepay_po_id);
    v_released := public.ga_pay_prepay_release(NEW.id, CASE WHEN NEW.status = 'VOID' THEN 'VOID' ELSE 'RETURN' END);
    IF v_released > 0 OR (NEW.status = 'VOID' AND OLD.status = 'PAID') THEN
      INSERT INTO public.ga_payment_request_events (pr_id, event_type, from_status, to_status, actor_id, reason, amount_total, payload, created_at)
        VALUES (NEW.id, 'note', NEW.status, NEW.status, auth.uid(),
                '預付核銷與退款 NT$' || v_released::bigint || ' 已回復' || CASE WHEN NEW.status = 'VOID' AND OLD.status = 'PAID' THEN '；此單已付款，需向廠商追回款項' ELSE '' END,
                NEW.amount_total, jsonb_build_object('prepay_released', v_released, 'paid_voided', NEW.status = 'VOID' AND OLD.status = 'PAID'), clock_timestamp());
    END IF;
    -- 回復的餘額可能還能核銷其他沒請款的進貨（例如另一張預付單）
    PERFORM public.ga_pay_prepay_apply(NEW.prepay_po_id);
  END IF;
  RETURN NULL;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ib1_pay_set_buyer(uuid,jsonb)
CREATE OR REPLACE FUNCTION public.ga_ib1_pay_set_buyer(p_pr uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_cur uuid;
  v_new uuid;
  v_txt text;
BEGIN
  PERFORM public.ga_ib1_pay_set_payee(p_pr, p);
  PERFORM public.ga_ib1_prepay_set_amount(p_pr, p);
  SELECT buyer_company_id INTO v_cur FROM public.ga_payment_requests WHERE id = p_pr AND status IN ('DRAFT', 'RETURNED');
  IF NOT FOUND THEN RETURN; END IF;
  IF p ? 'buyer_company_id' THEN
    v_txt := nullif(btrim(COALESCE(p ->> 'buyer_company_id', '')), '');
    IF v_txt IS NOT NULL THEN
      v_new := public.ga_pay_uuid(v_txt, '買受人公司', true);
      IF NOT EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE id = v_new AND (is_active OR id = v_cur)) THEN
        PERFORM public.ga_rq_raise(404, 'BUYER_NOT_FOUND', '找不到這家買受人公司，或已停用');
      END IF;
    ELSE
      v_new := public.ga_ib1_buyer_default_id();
    END IF;
  ELSIF v_cur IS NULL THEN
    SELECT o.buyer_company_id INTO v_new FROM public.ga_payment_request_lines l JOIN public.ga_purchase_orders o ON o.id = l.po_id WHERE l.pr_id = p_pr ORDER BY l.line_no LIMIT 1;
    IF v_new IS NULL THEN v_new := public.ga_ib1_buyer_default_id(); END IF;
  ELSE
    RETURN;
  END IF;
  IF v_new IS DISTINCT FROM v_cur THEN UPDATE public.ga_payment_requests SET buyer_company_id = v_new WHERE id = p_pr; END IF;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ib1_pay_set_payee(uuid,jsonb)
CREATE OR REPLACE FUNCTION public.ga_ib1_pay_set_payee(p_pr uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  q public.ga_payment_requests%ROWTYPE;
  v_type text;
  v_pid uuid;
  v_name text;
  v_has_pid boolean;
BEGIN
  IF NOT (p ? 'payee_type' OR p ? 'payee_profile_id') THEN RETURN; END IF;
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_pr AND status IN ('DRAFT', 'RETURNED');
  IF NOT FOUND THEN RETURN; END IF;
  v_has_pid := nullif(btrim(COALESCE(p ->> 'payee_profile_id', '')), '') IS NOT NULL;
  v_type := upper(COALESCE(nullif(btrim(COALESCE(p ->> 'payee_type', '')), ''), CASE WHEN v_has_pid THEN 'EMPLOYEE' ELSE q.payee_type END));
  IF v_type NOT IN ('VENDOR', 'EMPLOYEE') THEN PERFORM public.ga_rq_raise(400, 'PAYEE_TYPE', '付款對象只能是廠商或同仁代墊'); END IF;
  IF v_type = 'VENDOR' THEN
    IF q.payee_type <> 'VENDOR' THEN
      UPDATE public.ga_payment_requests SET payee_type = 'VENDOR', payee_profile_id = NULL, payee_name_snapshot = NULL, payee_account_snapshot = '{}'::jsonb WHERE id = p_pr;
    END IF;
    RETURN;
  END IF;
  v_pid := public.ga_pay_uuid(COALESCE(nullif(btrim(COALESCE(p ->> 'payee_profile_id', '')), ''), q.payee_profile_id::text), '付款同仁', true);
  IF q.payee_type = 'EMPLOYEE' AND q.payee_profile_id = v_pid THEN RETURN; END IF;
  SELECT p2.full_name || COALESCE('（' || p2.employee_code || '）', '') INTO v_name FROM public.profiles p2 WHERE p2.id = v_pid;
  IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'PAYEE_NOT_FOUND', '找不到這位同仁'); END IF;
  IF NOT public.ga_ib1_employee_active(v_pid) THEN PERFORM public.ga_rq_raise(409, 'PAYEE_INACTIVE', '這位同仁已離職，不能指定為代墊對象'); END IF;
  UPDATE public.ga_payment_requests SET payee_type = 'EMPLOYEE', payee_profile_id = v_pid, payee_name_snapshot = v_name, payee_account_snapshot = public.ga_ib1_payee_account_snapshot(v_pid) WHERE id = p_pr;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ib1_prepay_set_amount(uuid,jsonb)
CREATE OR REPLACE FUNCTION public.ga_ib1_prepay_set_amount(p_pr uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  q public.ga_payment_requests%ROWTYPE;
  v_txt text;
  v_amt numeric;
  o public.ga_purchase_orders%ROWTYPE;
  v_u numeric;
BEGIN
  IF NOT (p ? 'amount') THEN RETURN; END IF;
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_pr AND status IN ('DRAFT', 'RETURNED') AND pay_kind = 'PREPAY';
  IF NOT FOUND THEN RETURN; END IF;
  v_txt := nullif(btrim(COALESCE(p ->> 'amount', '')), '');
  IF v_txt IS NULL OR v_txt !~ '^[0-9]{1,9}$' OR v_txt::numeric <= 0 THEN PERFORM public.ga_rq_raise(400, 'AMOUNT_REQUIRED', '預付金額必須是大於 0 的整數元'); END IF;
  v_amt := v_txt::numeric;
  SELECT * INTO o FROM public.ga_purchase_orders WHERE id = q.prepay_po_id;
  PERFORM public.ga_pay_lock_po(o.id);
  PERFORM public.ga_ib1_prepay_cap_check(o.id, q.id, v_amt);
  v_u := round(v_amt / (1 + o.tax_rate));
  UPDATE public.ga_payment_requests SET amount_untaxed = v_u, tax_amount = v_amt - v_u, amount_total = v_amt WHERE id = p_pr;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_ub_attachment_last_guard()
CREATE OR REPLACE FUNCTION public.ga_pay_ub_attachment_last_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_pr text;
BEGIN
  IF NEW.resource_type <> 'UTILITY_BILL' THEN RETURN NEW; END IF;
  IF NOT (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) THEN RETURN NEW; END IF;
  -- 先鎖帳單列：兩個人同時各刪一個附件時依序檢查（後者會看到前者已刪）
  PERFORM 1 FROM public.ga_utility_bills WHERE id = NEW.resource_id FOR UPDATE;
  SELECT q.pr_no INTO v_pr FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.bill_id = NEW.resource_id AND l.active AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID') LIMIT 1;
  IF v_pr IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_resource_attachments a WHERE a.resource_type = 'UTILITY_BILL' AND a.resource_id = NEW.resource_id AND a.deleted_at IS NULL AND a.id <> NEW.id) THEN
    RAISE EXCEPTION 'BILL_LAST_ATTACHMENT_LOCKED: 這筆帳單已在請款單 % 內，最後一個附件不能刪除；請先上傳新的附件，或先退回、作廢請款單', v_pr USING ERRCODE = 'GA047';
  END IF;
  RETURN NEW;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_ub_bill_lock_check(ga_utility_bills,ga_utility_bills)
CREATE OR REPLACE FUNCTION public.ga_pay_ub_bill_lock_check(o ga_utility_bills, n ga_utility_bills)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  r record;
  v_state text;
BEGIN
  SELECT q.pr_no, q.status, q.auto_mark_paid INTO r
    FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.bill_id = o.id AND l.active AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID') LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  v_state := public.ga_p1c_status_label(r.status);
  IF (n.amount, n.payee_vendor_id, n.billing_month, n.expense_type, n.store_id, n.location_name, n.service_identifier, n.equipment_serial, n.account_number, n.deleted_at IS NOT NULL, n.buyer_company_id) /* GABS */
     IS DISTINCT FROM (o.amount, o.payee_vendor_id, o.billing_month, o.expense_type, o.store_id, o.location_name, o.service_identifier, o.equipment_serial, o.account_number, o.deleted_at IS NOT NULL, o.buyer_company_id) THEN
    PERFORM public.ga_rq_raise(409, 'BILL_IN_REQUEST', '這筆帳單已在請款單 ' || r.pr_no || ' 內（' || v_state || '），金額、繳費單位與刪除已鎖定；請先請款單退回或作廢', jsonb_build_object('pr_no', r.pr_no, 'locked', true));
  END IF;
  IF r.auto_mark_paid AND n.paid_at IS DISTINCT FROM o.paid_at THEN
    PERFORM public.ga_rq_raise(409, 'BILL_IN_REQUEST', '這筆帳單已在請款單 ' || r.pr_no || ' 內（' || v_state || '，勾選送出後自動標記已繳），繳費狀態由請款單管理；請先請款單退回或作廢', jsonb_build_object('pr_no', r.pr_no, 'locked', true));
  END IF;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ub_json_ext(uuid)
CREATE OR REPLACE FUNCTION public.ga_ub_json_ext(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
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
                         WHERE l.bill_id = b.id AND l.active AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID') LIMIT 1), '[]'::jsonb))
  FROM public.ga_utility_bills b WHERE b.id = p_id;
$function$
;

-- ---------------------------------------------------------------- ga_ub_scan_bill_state(uuid)
CREATE OR REPLACE FUNCTION public.ga_ub_scan_bill_state(p_bill uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.ga_utility_bills b WHERE b.id = p_bill AND b.deleted_at IS NULL) THEN 'NOT_FOUND'
    WHEN EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
                  WHERE l.bill_id = p_bill AND l.active AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID')) THEN 'LOCKED'
    ELSE 'OK' END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_buyer_store_reapply(uuid,uuid[],date,boolean)
CREATE OR REPLACE FUNCTION public.ga_ws_buyer_store_reapply(p_company uuid, p_store_ids uuid[] DEFAULT NULL::uuid[], p_from_month date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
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
  SELECT COALESCE(array_agg(t.id) FILTER (WHERE t.st IS NULL), '{}'), count(*) FILTER (WHERE t.st IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID')), count(*) FILTER (WHERE t.st IN ('DRAFT', 'RETURNED')),
         COALESCE(jsonb_agg(DISTINCT t.pr_no) FILTER (WHERE t.st IN ('DRAFT', 'RETURNED')), '[]'::jsonb)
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
$function$
;

-- ---------------------------------------------------------------- ga_ub_draft_buyer_check(uuid,uuid)
CREATE OR REPLACE FUNCTION public.ga_ub_draft_buyer_check(p_bill uuid, p_buyer uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_no text;
BEGIN
  SELECT q.pr_no INTO v_no FROM public.ga_payment_request_bill_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.bill_id = p_bill AND l.active AND q.status IN ('DRAFT', 'RETURNED') AND public.ga_ub_effective_buyer(q.buyer_company_id) IS DISTINCT FROM public.ga_ub_effective_buyer(p_buyer) LIMIT 1;
  IF v_no IS NOT NULL THEN
    PERFORM public.ga_rq_raise(409, 'BILL_BUYER_MISMATCH', '這筆帳單在草稿請款單 ' || v_no || ' 內，改買受人前請先把它從請款單移出');
  END IF;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_stale_draft_ids()
CREATE OR REPLACE FUNCTION public.ga_pay_stale_draft_ids()
 RETURNS TABLE(id uuid)
 LANGUAGE sql
 STABLE
AS $function$ /* GAP1C */
  SELECT q.id FROM public.ga_payment_requests q
   WHERE q.status IN ('DRAFT', 'RETURNED')
     AND ((now() AT TIME ZONE 'Asia/Taipei')::date - (COALESCE(q.last_return_at, q.created_at) AT TIME ZONE 'Asia/Taipei')::date) > 14;
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_request_cancel_auto_pay(uuid,text,text,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.ga_ws_pay_request_cancel_auto_pay(p_id uuid, p_reason text, p_key text, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  v_key text := nullif(btrim(COALESCE(p_key, '')), '');
  v_reason text := nullif(btrim(COALESCE(p_reason, '')), '');
  v_hash text;
  q public.ga_payment_requests%ROWTYPE;
  v_ev public.ga_payment_request_events%ROWTYPE;
  v_defaulted boolean;
  v_paid_was date;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有操作請款單的權限（需要請款管理權限）'); END IF;
  IF v_key IS NULL OR char_length(v_key) > 64 THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  IF v_reason IS NULL THEN RETURN public.ga_rq_err(400, 'REASON_REQUIRED', '請填寫取消自動付款的原因'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN public.ga_rq_err(400, 'FIELD_TOO_LONG', '原因不可超過 200 個字'); END IF;
  v_hash := md5('cancel_auto_pay|' || v_reason);
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張請款單'); END IF;
  SELECT * INTO v_ev FROM public.ga_payment_request_events WHERE pr_id = q.id AND idempotency_key = v_key;
  IF FOUND THEN
    IF v_ev.payload ->> 'hash' = v_hash THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', true, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
    END IF;
    RETURN public.ga_rq_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一個不同內容的操作使用，請重新整理畫面後再送出');
  END IF;
  IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再送出'); END IF;
  IF q.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這張請款單剛被其他人修改，請重新載入後再操作'); END IF;
  IF q.status <> 'PAID' THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '只有已付款的請款單可以取消自動付款，目前狀態是「' || public.ga_p1c_status_label(q.status) || '」', jsonb_build_object('current_status', q.status)); END IF;
  IF NOT q.paid_auto THEN RETURN public.ga_rq_err(409, 'NOT_AUTO_PAID', '這張請款單是人工標記已付款，不能取消自動付款（標錯了請作廢後重開）', jsonb_build_object('current_status', q.status)); END IF;
  SELECT (e.payload ->> 'pay_method_defaulted')::boolean INTO v_defaulted FROM public.ga_payment_request_events e
   WHERE e.pr_id = q.id AND e.event_type = 'mark_paid' AND e.payload ->> 'auto' = 'true' ORDER BY e.created_at DESC, e.id DESC LIMIT 1;
  v_paid_was := q.paid_date;
  PERFORM set_config('ga.pay_auto_cancel', q.id::text, true);
  UPDATE public.ga_payment_requests SET status = 'SENT_TO_FINANCE', pay_method = CASE WHEN COALESCE(v_defaulted, false) THEN NULL ELSE pay_method END, paid_date = NULL, paid_ref = NULL, paid_by = NULL, paid_at = NULL,
    paid_auto = false, auto_pay_off = true, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
  PERFORM set_config('ga.pay_auto_cancel', '', true);
  PERFORM public.ga_pay_event(q.id, 'cancel_auto_pay', 'PAID', 'SENT_TO_FINANCE', v_uid, v_reason, q.amount_total, jsonb_build_object('hash', v_hash, 'paid_date_was', v_paid_was, 'auto_pay_off', true), v_key);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', false, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_prepay_settle(uuid,numeric,text,text,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.ga_ws_pay_prepay_settle(p_id uuid, p_amount numeric, p_reason text, p_key text, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  v_key text := nullif(btrim(COALESCE(p_key, '')), '');
  v_reason text := nullif(btrim(COALESCE(p_reason, '')), '');
  v_hash text;
  q public.ga_payment_requests%ROWTYPE;
  v_ev public.ga_payment_request_events%ROWTYPE;
  v_bal numeric;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有操作請款單的權限（需要請款管理權限）'); END IF;
  IF v_key IS NULL OR char_length(v_key) > 64 THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再送出'); END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> trunc(p_amount) THEN RETURN public.ga_rq_err(400, 'AMOUNT_REQUIRED', '退款金額必須是大於 0 的整數元'); END IF;
  IF v_reason IS NULL THEN RETURN public.ga_rq_err(400, 'REASON_REQUIRED', '請填寫退款或轉抵的說明'); END IF;
  IF char_length(v_reason) > 200 THEN RETURN public.ga_rq_err(400, 'REASON_TOO_LONG', '說明不可超過 200 字'); END IF;
  v_hash := md5('prepay_refund|' || p_amount::text || '|' || v_reason);
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張請款單'); END IF;
  SELECT * INTO v_ev FROM public.ga_payment_request_events WHERE pr_id = q.id AND idempotency_key = v_key;
  IF FOUND THEN
    IF v_ev.payload ->> 'hash' = v_hash THEN RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', true, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true)); END IF;
    RETURN public.ga_rq_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一個不同內容的操作使用，請重新整理畫面後再送出');
  END IF;
  IF q.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這張請款單剛被其他人修改，請重新載入後再操作'); END IF;
  IF q.pay_kind <> 'PREPAY' THEN RETURN public.ga_rq_err(409, 'NOT_PREPAY', '只有預付款請款單可以登記退款'); END IF;
  IF q.status <> 'PAID' THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '只有已付款的預付單可以登記退款或轉抵，目前狀態是「' || public.ga_p1c_status_label(q.status) || '」', jsonb_build_object('current_status', q.status)); END IF;
  PERFORM public.ga_pay_lock_po(q.prepay_po_id);
  v_bal := public.ga_pay_prepay_balance(q.id);
  IF p_amount > v_bal THEN RETURN public.ga_rq_err(409, 'OVER_BALANCE', '退款金額 ' || public.ga_pay_money(p_amount) || ' 元超過這張預付單目前的餘額 ' || public.ga_pay_money(v_bal) || ' 元', jsonb_build_object('balance', v_bal)); END IF;
  INSERT INTO public.ga_payment_prepay_ledger (created_by, prepay_pr_id, po_id, kind, amount, reason) VALUES (v_uid, q.id, q.prepay_po_id, 'REFUND', p_amount, v_reason);
  UPDATE public.ga_payment_requests SET updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
  PERFORM public.ga_pay_event(q.id, 'prepay_refund', q.status, q.status, v_uid, v_reason, p_amount, jsonb_build_object('hash', v_hash, 'balance_after', v_bal - p_amount), v_key);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', false, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_request_update(uuid,jsonb,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.ga_ws_pay_request_update(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  q public.ga_payment_requests%ROWTYPE;
  v_pay date;
  v_notes text;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有修改請款單的權限（需要請款管理權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再儲存'); END IF;
  -- GAUP-BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE id = p_id AND source = 'UTILITY') THEN
    RETURN public.ga_ws_pay_ub_update(p_id, p_payload, p_expected_updated_at);
  END IF;
  -- GAUP-END
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張請款單'); END IF;
  IF q.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這張請款單剛被其他人修改，請重新載入後再儲存'); END IF;
  IF q.status NOT IN ('DRAFT', 'RETURNED') THEN
    RETURN public.ga_rq_err(409, 'INVALID_STATE', CASE q.status WHEN 'PENDING_SIGN' THEN '這張請款單已送簽，要修改請先退回補件' WHEN 'SENT_TO_FINANCE' THEN '這張請款單已送財會，要修改請先退回補件' WHEN 'PAID' THEN '這張請款單已付款，內容鎖定，只能加備註或作廢' ELSE '這張請款單已作廢，不能修改' END, jsonb_build_object('current_status', q.status));
  END IF;
  v_pay := CASE WHEN p ? 'expected_pay_date' THEN public.ga_pay_date(p ->> 'expected_pay_date', '預計付款日') ELSE q.expected_pay_date END;
  v_notes := CASE WHEN p ? 'notes' THEN public.ga_pay_txt(p, 'notes', 500, '備註') ELSE q.notes END;
  IF p ? 'lines' THEN
    PERFORM public.ga_p1c_stash_dims(q.id);
    DELETE FROM public.ga_payment_request_lines WHERE pr_id = q.id;
    PERFORM public.ga_pay_apply_lines(q.id, q.vendor_id, p -> 'lines');
  END IF;
  PERFORM public.ga_ib1_pay_set_buyer(q.id, p); -- GAIB1-S2
  UPDATE public.ga_payment_requests SET expected_pay_date = v_pay, notes = v_notes, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
  PERFORM public.ga_pay_event(q.id, 'update', q.status, q.status, v_uid, NULL, q.amount_total, jsonb_build_object('lines_replaced', p ? 'lines'), NULL);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.ga_ws_pay_ub_update(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  q public.ga_payment_requests%ROWTYPE;
  v_pay date;
  v_notes text;
  v_auto boolean;
  v_ids uuid[];
  v_replaced boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有修改請款單的權限（需要請款管理權限）'); END IF;
  IF NOT public.ga_ub_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有修改水電話費請款單的權限（需要水電話網費管理權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再儲存'); END IF;
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張請款單'); END IF;
  IF q.source <> 'UTILITY' THEN RETURN public.ga_rq_err(409, 'SOURCE_MISMATCH', '這張是採購請款單，不能用水電話費請款單的方式修改'); END IF;
  IF p ? 'lines' THEN RETURN public.ga_rq_err(409, 'SOURCE_MISMATCH', '水電話費請款單沒有採購明細，請用 bill_ids 指定帳單'); END IF;
  IF q.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這張請款單剛被其他人修改，請重新載入後再儲存'); END IF;
  IF q.status NOT IN ('DRAFT', 'RETURNED') THEN
    RETURN public.ga_rq_err(409, 'INVALID_STATE', CASE q.status WHEN 'PENDING_SIGN' THEN '這張請款單已送簽，要修改請先退回補件' WHEN 'SENT_TO_FINANCE' THEN '這張請款單已送財會，要修改請先退回補件' WHEN 'PAID' THEN '這張請款單已付款，內容鎖定，只能加備註或作廢' ELSE '這張請款單已作廢，不能修改' END, jsonb_build_object('current_status', q.status));
  END IF;
  v_pay := CASE WHEN p ? 'expected_pay_date' THEN public.ga_pay_date(p ->> 'expected_pay_date', '預計付款日') ELSE q.expected_pay_date END;
  v_notes := CASE WHEN p ? 'notes' THEN public.ga_pay_txt(p, 'notes', 500, '備註') ELSE q.notes END;
  v_auto := q.auto_mark_paid;
  IF p ? 'auto_mark_paid' THEN
    IF jsonb_typeof(p -> 'auto_mark_paid') <> 'boolean' THEN RETURN public.ga_rq_err(400, 'FIELD_TYPE', '送出後帳單自動標記已繳的選項格式錯誤'); END IF;
    v_auto := (p ->> 'auto_mark_paid')::boolean;
  END IF;
  IF p ? 'bill_ids' THEN
    IF jsonb_typeof(p -> 'bill_ids') <> 'array' THEN RETURN public.ga_rq_err(400, 'FIELD_TYPE', '帳單清單格式錯誤'); END IF;
    SELECT COALESCE(array_agg(public.ga_pay_uuid(x, '帳單', true)), '{}') INTO v_ids FROM jsonb_array_elements_text(p -> 'bill_ids') x;
  ELSIF COALESCE((p ->> 'refresh')::boolean, false) THEN
    SELECT array_agg(bill_id) INTO v_ids FROM public.ga_payment_request_bill_lines WHERE pr_id = q.id;
  END IF;
  -- GABS-BEGIN
  IF p ? 'bill_ids' THEN PERFORM public.ga_p1c_stash_dims(q.id); DELETE FROM public.ga_payment_request_bill_lines WHERE pr_id = q.id; END IF;
  PERFORM public.ga_ib1_pay_set_buyer(q.id, p);
  -- GABS-END
  IF p ? 'bill_ids' OR COALESCE((p ->> 'refresh')::boolean, false) THEN
    PERFORM public.ga_pay_ub_apply_bills(q.id, q.vendor_id, q.bill_month, v_ids);
    v_replaced := true;
  END IF;
  IF p ? 'dims' THEN PERFORM public.ga_p1c_apply_dims(q.id, p -> 'dims', false); END IF; -- GAP1C
  PERFORM public.ga_ib1_pay_set_buyer(q.id, p); -- GAIB1-S2
  UPDATE public.ga_payment_requests SET expected_pay_date = v_pay, notes = v_notes, auto_mark_paid = v_auto, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
  PERFORM public.ga_pay_event(q.id, 'update', q.status, q.status, v_uid, NULL, q.amount_total, jsonb_build_object('lines_replaced', v_replaced, 'auto_mark_paid', v_auto), NULL);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_export_ub(jsonb)
CREATE OR REPLACE FUNCTION public.ga_ws_pay_export_ub(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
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
  v_status := upper(public.ga_pay_txt(v_f, 'status', 20, '狀態'));
  IF v_month IS NULL OR v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '請選擇要匯出的月份（YYYY-MM）'); END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID') THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '狀態篩選值錯誤'); END IF;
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
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_export(jsonb)
CREATE OR REPLACE FUNCTION public.ga_ws_pay_export(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_vendor uuid;
  v_month text;
  v_status text;
  v_can_vendor boolean;
  v_count integer;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有匯出對帳資料的權限'); END IF;
  v_can_vendor := public.ga_pay_can_vendor(v_uid);
  -- GAUP-BEGIN
  IF upper(COALESCE(v_f ->> 'source', '')) NOT IN ('', 'PURCHASE', 'UTILITY') THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '來源篩選值錯誤'); END IF;
  IF upper(COALESCE(v_f ->> 'source', '')) = 'UTILITY' THEN RETURN public.ga_ib1_export_enrich(public.ga_ws_pay_export_ub(v_f), v_f, v_uid); /* GAIB1-S4 */ END IF;
  -- GAUP-END
  v_vendor := public.ga_pay_uuid(v_f ->> 'vendor_id', '廠商', false);
  v_month := public.ga_pay_txt(v_f, 'month', 7, '月份');
  v_status := upper(public.ga_pay_txt(v_f, 'status', 20, '狀態'));
  IF v_month IS NULL OR v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '請選擇要匯出的月份（YYYY-MM）'); END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID') THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '狀態篩選值錯誤'); END IF;
  SELECT count(*) INTO v_count FROM public.ga_payment_request_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE to_char(q.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') = v_month AND (v_vendor IS NULL OR q.vendor_id = v_vendor) AND (v_status IS NULL OR q.status = v_status);
  IF v_count > 5000 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_ROWS', '符合條件的明細有 ' || v_count || ' 筆，超過一次匯出的上限 5,000 筆，請縮小範圍（例如指定廠商或狀態）'); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'pr_no', q.pr_no, 'status', q.status, 'created_at', q.created_at, 'vendor_name', q.vendor_name_snapshot, 'vendor_tax_id', CASE WHEN v_can_vendor THEN q.vendor_tax_id_snapshot END,
      'bank_name', CASE WHEN v_can_vendor THEN q.bank_snapshot ->> 'bank_name' END, 'bank_account', CASE WHEN v_can_vendor THEN q.bank_snapshot ->> 'bank_account' END,
      'po_no', o.po_no, 'receipt_no', r.receipt_no, 'invoice_no', i.invoice_no, 'invoice_type', i.invoice_type,
      'amount_untaxed', l.claim_untaxed, 'tax_amount', l.claim_tax, 'amount_total', l.claim_total, 'claim_total', l.claim_total,
      'paid_date', q.paid_date, 'pay_method', q.pay_method, 'paid_ref', q.paid_ref,
      'submitted_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.submitted_by), 'submitted_at', q.submitted_at,
      'paid_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.paid_by), 'paid_at', q.paid_at) ORDER BY q.created_at, q.pr_no, l.line_no), '[]'::jsonb)
    INTO v_rows
    FROM public.ga_payment_request_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id JOIN public.ga_purchase_orders o ON o.id = l.po_id JOIN public.ga_purchase_receipts r ON r.id = l.receipt_id
    LEFT JOIN public.ga_purchase_invoices i ON i.id = l.invoice_id
   WHERE to_char(q.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') = v_month AND (v_vendor IS NULL OR q.vendor_id = v_vendor) AND (v_status IS NULL OR q.status = v_status);
  RETURN public.ga_ib1_export_enrich(jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_count, 'month', v_month, 'vendor_id', v_vendor, 'include_vendor_secret', v_can_vendor)), v_f, v_uid); -- GAIB1-S4
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_request_list(jsonb,integer,integer)
CREATE OR REPLACE FUNCTION public.ga_ws_pay_request_list(p_filters jsonb DEFAULT '{}'::jsonb, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_page integer := GREATEST(COALESCE(p_page, 1), 1);
  v_size integer := LEAST(GREATEST(COALESCE(p_page_size, 20), 1), 100);
  v_status text;
  v_vendor uuid;
  v_po uuid;
  v_month text;
  v_q text;
  v_pat text;
  v_mine boolean := COALESCE(v_f ->> 'mine', '') IN ('true', '1');
  v_stale boolean := COALESCE(v_f ->> 'stale_draft', '') IN ('true', '1');
  v_can_vendor boolean;
  v_can_po boolean;
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看請款單的權限'); END IF;
  v_can_vendor := public.ga_pay_can_vendor(v_uid);
  v_can_po := public.ga_po_can_view(v_uid);
  v_status := upper(public.ga_pay_txt(v_f, 'status', 20, '狀態'));
  v_vendor := public.ga_pay_uuid(v_f ->> 'vendor_id', '廠商', false);
  v_po := public.ga_pay_uuid(v_f ->> 'po_id', '採購單', false);
  v_month := public.ga_pay_txt(v_f, 'month', 7, '月份');
  v_q := public.ga_pay_txt(v_f, 'search', 100, '搜尋');
  IF v_status IS NOT NULL AND v_status NOT IN ('DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID', 'UNPAID') THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '狀態篩選值錯誤'); END IF;
  IF v_month IS NOT NULL AND v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '月份格式要是 YYYY-MM'); END IF;
  -- GAUP-BEGIN
  IF upper(COALESCE(v_f ->> 'source', '')) NOT IN ('', 'PURCHASE', 'UTILITY') THEN RETURN public.ga_rq_err(400, 'BAD_FILTER', '來源篩選值錯誤'); END IF;
  -- GAUP-END
  IF v_q IS NOT NULL THEN v_pat := '%' || public.ga_po_like_escape(v_q) || '%'; END IF;
  WITH f AS (
    SELECT q.id, q.created_at, q.status, q.amount_total FROM public.ga_payment_requests q
     WHERE (v_status IS NULL OR q.status = v_status OR (v_status = 'UNPAID' AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED'))) AND (v_vendor IS NULL OR q.vendor_id = v_vendor)
       AND (v_month IS NULL OR to_char(q.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') = v_month)
       AND (NOT v_mine OR q.created_by = v_uid)
       AND (NOT v_stale OR q.id IN (SELECT s.id FROM public.ga_pay_stale_draft_ids() s))
       AND (v_po IS NULL OR EXISTS (SELECT 1 FROM public.ga_payment_request_lines l WHERE l.pr_id = q.id AND l.po_id = v_po))
       AND (v_pat IS NULL OR q.pr_no ILIKE v_pat ESCAPE '\' OR q.vendor_name_snapshot ILIKE v_pat ESCAPE '\')
       -- GAUP-BEGIN
       AND (COALESCE(v_f ->> 'source', '') = '' OR q.source = upper(v_f ->> 'source'))
       -- GAUP-END
       AND public.ga_ib1_pay_filter_ok(q.id, v_f) -- GAIB1-S4
       AND public.ga_p1c_dim_filter_ok(q.id, v_f) -- GAP1C
  )
  SELECT jsonb_build_object('total', (SELECT count(*) FROM f),
      'summary', (SELECT jsonb_build_object('count', count(*), 'total_amount', COALESCE(sum(amount_total), 0),
          'draft_count', count(*) FILTER (WHERE status = 'DRAFT'), 'pending_sign_count', count(*) FILTER (WHERE status = 'PENDING_SIGN'), 'sent_finance_count', count(*) FILTER (WHERE status = 'SENT_TO_FINANCE'), 'returned_count', count(*) FILTER (WHERE status = 'RETURNED'),
          'unpaid_count', count(*) FILTER (WHERE status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED')), 'unpaid_amount', COALESCE(sum(amount_total) FILTER (WHERE status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED')), 0), 'paid_count', count(*) FILTER (WHERE status = 'PAID'),
          'paid_amount', COALESCE(sum(amount_total) FILTER (WHERE status = 'PAID'), 0), 'void_count', count(*) FILTER (WHERE status = 'VOID')) FROM f),
      'rows', COALESCE((SELECT jsonb_agg(public.ga_pay_request_json(x.id, v_can_vendor, v_can_po, false) ORDER BY x.created_at DESC, x.id)
        FROM (SELECT id, created_at FROM f ORDER BY created_at DESC, id LIMIT v_size OFFSET (v_page - 1) * v_size) x), '[]'::jsonb)) INTO v_out;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_out -> 'rows', 'total', v_out -> 'total', 'page', v_page, 'page_size', v_size, 'summary', v_out -> 'summary'),
    'global', (SELECT jsonb_build_object('unpaid_count', count(*) FILTER (WHERE status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED')), 'unpaid_amount', COALESCE(sum(amount_total) FILTER (WHERE status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED')), 0), 'returned_count', count(*) FILTER (WHERE status = 'RETURNED'),
        'draft_count', count(*) FILTER (WHERE status = 'DRAFT'), 'stale_draft_count', (SELECT count(*) FROM public.ga_pay_stale_draft_ids())) FROM public.ga_payment_requests));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_request_json(uuid,boolean,boolean,boolean)
CREATE OR REPLACE FUNCTION public.ga_pay_request_json(p_id uuid, p_vendor boolean, p_po boolean, p_detail boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  q public.ga_payment_requests%ROWTYPE;
  v_out jsonb;
BEGIN
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_out := (to_jsonb(q) - 'idempotency_key' - 'payload_hash' - 'vendor_tax_id_snapshot' - 'bank_snapshot') || jsonb_build_object(
    'vendor_tax_id_snapshot', CASE WHEN p_vendor THEN q.vendor_tax_id_snapshot END,
    'bank_snapshot', CASE WHEN p_vendor THEN q.bank_snapshot ELSE '{}'::jsonb END,
    'vendor_masked', NOT p_vendor,
    'line_count', (SELECT count(*) FROM public.ga_payment_request_lines l WHERE l.pr_id = q.id),
    'po_nos', (SELECT COALESCE(jsonb_agg(x.po_no ORDER BY x.po_no), '[]'::jsonb) FROM (SELECT DISTINCT o.po_no FROM public.ga_payment_request_lines l JOIN public.ga_purchase_orders o ON o.id = l.po_id WHERE l.pr_id = q.id) x),
    'created_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.created_by),
    'submitted_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.submitted_by),
    'paid_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.paid_by),
    'voided_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.voided_by),
    'sent_finance_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = q.sent_finance_by),
    'usage_unit_labels', public.ga_p1c_req_unit_labels(q.id), 'expense_category_names', public.ga_p1c_req_category_names(q.id), -- GAP1C
    'po_masked', NOT p_po);
  IF p_detail THEN
    v_out := v_out || jsonb_build_object(
      'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', l.id, 'line_no', l.line_no, 'po_id', l.po_id, 'po_no', o.po_no, 'tax_rate', o.tax_rate, 'receipt_id', l.receipt_id, 'receipt_no', r.receipt_no, 'received_date', r.received_date,
          'delivery_note_no', r.delivery_note_no, 'receipt_voided', r.voided_at IS NOT NULL, 'receipt_untaxed', public.ga_pay_receipt_untaxed(r.id), 'receipt_total', public.ga_pay_receipt_total(r.id),
          'invoice_id', l.invoice_id, 'invoice_no', i.invoice_no, 'invoice_type', i.invoice_type, 'invoice_status', i.status, 'invoice_total', i.amount_total,
          'invoice_missing_image', CASE WHEN i.id IS NULL THEN false ELSE public.ga_pay_invoice_missing_image(i.invoice_type, i.no_image_reason, public.ga_pay_invoice_image_count(i.id)) END,
          'claim_untaxed', l.claim_untaxed, 'claim_tax', l.claim_tax, 'claim_total', l.claim_total, 'diff_reason', l.diff_reason, 'prepay_offset', l.prepay_offset, /* GAIB1-S5 */ 'usage_unit_type', l.usage_unit_type, 'usage_unit_id', l.usage_unit_id, 'usage_unit_label', l.usage_unit_label, 'usage_note', l.usage_note, 'expense_category_id', l.expense_category_id, 'expense_category_name', (SELECT c.name FROM public.ga_expense_categories c WHERE c.id = l.expense_category_id),
          'items', CASE WHEN p_po THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('item_name', pi.item_name, 'unit', pi.unit, 'ordered_qty', pi.quantity, 'unit_price', pi.unit_price,
                      'accepted_qty', ri.accepted_qty, 'rejected_qty', ri.rejected_qty, 'amount_untaxed', ri.amount_untaxed) ORDER BY pi.line_no), '[]'::jsonb)
                      FROM public.ga_purchase_receipt_items ri JOIN public.ga_purchase_order_items pi ON pi.id = ri.po_item_id WHERE ri.receipt_id = r.id) END
        ) ORDER BY l.line_no), '[]'::jsonb)
        FROM public.ga_payment_request_lines l JOIN public.ga_purchase_receipts r ON r.id = l.receipt_id JOIN public.ga_purchase_orders o ON o.id = l.po_id
        LEFT JOIN public.ga_purchase_invoices i ON i.id = l.invoice_id WHERE l.pr_id = q.id),
      'events', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'event_type', e.event_type, 'from_status', e.from_status, 'to_status', e.to_status, 'actor_id', e.actor_id,
          'actor_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = e.actor_id), 'reason', e.reason, 'amount_total', e.amount_total, 'payload', e.payload - 'hash', 'created_at', e.created_at)
          ORDER BY e.created_at, e.id), '[]'::jsonb) FROM public.ga_payment_request_events e WHERE e.pr_id = q.id));
  END IF;
  -- GAUP-BEGIN
  IF q.source = 'UTILITY' THEN v_out := v_out || public.ga_pay_ub_json_ext(q.id, p_detail); END IF;
  -- GAUP-END
  v_out := (v_out - 'payee_account_snapshot') || public.ga_ib1_pay_json_ext(q.id, p_vendor, p_detail); -- GAIB1-S4
  RETURN v_out;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_ub_json_ext(uuid,boolean)
CREATE OR REPLACE FUNCTION public.ga_pay_ub_json_ext(p_pr uuid, p_detail boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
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
          'auto_paid_date', l.auto_paid_date, 'auto_reverted_at', l.auto_reverted_at, 'auto_revert_reason', l.auto_revert_reason, 'usage_unit_type', l.usage_unit_type, 'usage_unit_id', l.usage_unit_id, 'usage_unit_label', l.usage_unit_label, 'usage_note', l.usage_note, 'expense_category_id', l.expense_category_id, 'expense_category_name', (SELECT c.name FROM public.ga_expense_categories c WHERE c.id = l.expense_category_id)) ORDER BY l.line_no)
        FROM public.ga_payment_request_bill_lines l JOIN public.ga_utility_bills b ON b.id = l.bill_id WHERE l.pr_id = p_pr), '[]'::jsonb));
  END IF;
  RETURN v_out;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_ub_apply_bills(uuid,uuid,date,uuid[])
CREATE OR REPLACE FUNCTION public.ga_pay_ub_apply_bills(p_pr uuid, p_vendor uuid, p_month date, p_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_ids uuid[];
  v_found integer;
  b public.ga_utility_bills%ROWTYPE;
  v_e jsonb;
  v_no integer := 0;
  v_sum numeric := 0;
  v_dim jsonb;
BEGIN
  SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_ids FROM unnest(COALESCE(p_ids, '{}')) x;
  IF cardinality(v_ids) = 0 THEN PERFORM public.ga_rq_raise(400, 'BILLS_REQUIRED', '請至少選擇一張帳單'); END IF;
  IF cardinality(v_ids) > 200 THEN PERFORM public.ga_rq_raise(400, 'TOO_MANY_BILLS', '一張請款單最多 200 張帳單'); END IF;
  PERFORM 1 FROM public.ga_utility_bills WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_found = ROW_COUNT;
  IF v_found <> cardinality(v_ids) THEN PERFORM public.ga_rq_raise(404, 'BILL_NOT_FOUND', '有帳單找不到，請重新整理畫面後再試'); END IF;
  PERFORM public.ga_p1c_stash_dims(p_pr);
  DELETE FROM public.ga_payment_request_bill_lines WHERE pr_id = p_pr;
  FOR b IN SELECT * FROM public.ga_utility_bills WHERE id = ANY (v_ids)
            ORDER BY location_name, expense_type, public.ga_pay_ub_ident(service_identifier, equipment_serial, account_number), id LOOP
    v_e := public.ga_pay_ub_eligible(b, p_vendor, p_month, p_pr);
    IF NOT (v_e ->> 'eligible')::boolean THEN
      PERFORM public.ga_rq_raise(409, v_e ->> 'code', public.ga_pay_ub_label(b) || '：' || (v_e ->> 'message'), jsonb_build_object('bill_id', b.id) || (v_e - 'eligible' - 'code' - 'message'));
    END IF;
    v_no := v_no + 1;
    v_dim := public.ga_p1c_line_dims('BILL', p_pr, b.id::text, b.store_id, b.expense_type);
    INSERT INTO public.ga_payment_request_bill_lines (pr_id, line_no, bill_id, claim_total, store_id, location_name, expense_type, billing_month, identifier, service_label, due_date, service_period_start, service_period_end,
      usage_unit_type, usage_unit_id, usage_unit_label, usage_note, expense_category_id)
    VALUES (p_pr, v_no, b.id, b.amount, b.store_id, b.location_name, b.expense_type, b.billing_month, nullif(public.ga_pay_ub_ident(b.service_identifier, b.equipment_serial, b.account_number), ''), b.service_label, b.due_date, b.service_period_start, b.service_period_end,
      v_dim ->> 'usage_unit_type', nullif(v_dim ->> 'usage_unit_id', '')::uuid, v_dim ->> 'usage_unit_label', v_dim ->> 'usage_note', nullif(v_dim ->> 'expense_category_id', '')::uuid);
    v_sum := v_sum + b.amount;
  END LOOP;
  IF v_sum > 999999999999 THEN PERFORM public.ga_rq_raise(400, 'AMOUNT_TOO_LARGE', '請款總額太大，請確認'); END IF;
  UPDATE public.ga_payment_requests SET amount_untaxed = v_sum, tax_amount = 0, amount_total = v_sum WHERE id = p_pr;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_apply_lines(uuid,uuid,jsonb)
CREATE OR REPLACE FUNCTION public.ga_pay_apply_lines(p_pr uuid, p_vendor uuid, p_lines jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_el jsonb;
  v_no integer := 0;
  v_rid uuid;
  v_iid uuid;
  v_rec record;
  v_inv public.ga_purchase_invoices%ROWTYPE;
  v_ir public.ga_purchase_invoice_receipts%ROWTYPE;
  v_u numeric;
  v_t numeric;
  v_total numeric;
  v_diff text;
  v_tol numeric := public.ga_pay_tol();
  v_pos uuid[] := ARRAY[]::uuid[];
  v_po uuid;
  v_seen text[] := ARRAY[]::text[];
  v_recv numeric;
  v_claimed numeric;
  v_sum_u numeric := 0;
  v_sum_t numeric := 0;
  v_ponos text;
  v_off numeric := 0; -- GAIB1-S5
  v_ptax numeric;
  v_dim jsonb;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN PERFORM public.ga_rq_raise(400, 'LINES_REQUIRED', '請至少選擇一筆進貨來請款'); END IF;
  IF jsonb_array_length(p_lines) > 100 THEN PERFORM public.ga_rq_raise(400, 'TOO_MANY_ITEMS', '一張請款單最多 100 筆明細'); END IF;
  -- 先鎖採購單（依 id 排序避免死結）
  FOR v_el IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    IF jsonb_typeof(v_el) <> 'object' THEN PERFORM public.ga_rq_raise(400, 'LINE_INVALID', '請款明細格式錯誤'); END IF;
    v_rid := public.ga_pay_uuid(v_el ->> 'receipt_id', '進貨單', true);
    SELECT r.po_id INTO v_po FROM public.ga_purchase_receipts r WHERE r.id = v_rid;
    IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'RECEIPT_NOT_FOUND', '找不到要請款的進貨單，請重新整理後再試'); END IF;
    IF NOT (v_po = ANY (v_pos)) THEN v_pos := array_append(v_pos, v_po); END IF;
  END LOOP;
  FOR v_po IN SELECT x FROM unnest(v_pos) x ORDER BY x LOOP PERFORM public.ga_pay_lock_po(v_po); END LOOP;

  FOR v_el IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_no := v_no + 1;
    v_rid := (v_el ->> 'receipt_id')::uuid;
    v_iid := public.ga_pay_uuid(v_el ->> 'invoice_id', '發票', false);
    IF (v_rid::text || ':' || COALESCE(v_iid::text, '')) = ANY (v_seen) THEN PERFORM public.ga_rq_raise(400, 'DUPLICATE_LINE', '同一筆進貨與發票的組合在這張請款單重複出現，請合併成一列'); END IF;
    v_seen := array_append(v_seen, v_rid::text || ':' || COALESCE(v_iid::text, ''));
    SELECT r.id, r.receipt_no, r.voided_at, o.id AS po_id, o.po_no, o.vendor_id, o.tax_rate INTO v_rec FROM public.ga_purchase_receipts r JOIN public.ga_purchase_orders o ON o.id = r.po_id WHERE r.id = v_rid;
    IF v_rec.voided_at IS NOT NULL THEN PERFORM public.ga_rq_raise(409, 'RECEIPT_VOIDED', '進貨單 ' || v_rec.receipt_no || ' 已作廢，不能請款'); END IF;
    IF v_rec.vendor_id IS DISTINCT FROM p_vendor THEN PERFORM public.ga_rq_raise(400, 'VENDOR_MISMATCH', '進貨單 ' || v_rec.receipt_no || ' 不是這個廠商的進貨，一張請款單只能請同一個廠商'); END IF;
    IF NOT EXISTS (SELECT 1 FROM public.ga_purchase_receipt_items ri WHERE ri.receipt_id = v_rid AND ri.accepted_qty > 0) THEN
      PERFORM public.ga_rq_raise(422, 'NO_ACCEPTED', '進貨單 ' || v_rec.receipt_no || ' 沒有驗入的品項（全部拒收），不能請款');
    END IF;
    -- 請款額：沒填用整張進貨單金額；稅額沒填用稅率自動算
    v_u := public.ga_pay_int(v_el, 'claim_untaxed', '請款未稅金額', false);
    v_off := public.ga_pay_receipt_offset(v_rid); -- GAIB1-S5
    v_ptax := NULL;
    IF v_u IS NULL AND v_off > 0 THEN
      v_u := round((public.ga_pay_receipt_total(v_rid) - v_off) / (1 + v_rec.tax_rate));
      v_ptax := (public.ga_pay_receipt_total(v_rid) - v_off) - v_u;
    END IF;
    IF v_u IS NULL THEN v_u := public.ga_pay_receipt_untaxed(v_rid); END IF;
    v_t := public.ga_pay_int(v_el, 'claim_tax', '請款稅額', false);
    IF v_t IS NULL AND v_ptax IS NOT NULL THEN v_t := v_ptax; END IF; -- GAIB1-S5
    IF v_t IS NULL THEN v_t := CASE WHEN v_u = public.ga_pay_receipt_untaxed(v_rid) THEN public.ga_pay_receipt_tax(v_rid) ELSE round(v_u * v_rec.tax_rate) END; END IF; /* GAIB1-S3 */
    v_total := v_u + v_t;
    IF v_off > 0 AND v_total <= 0 THEN PERFORM public.ga_rq_raise(409, 'PREPAY_COVERED', '進貨單 ' || v_rec.receipt_no || ' 已由預付款核銷，免再請款（仍可登錄憑證與連結發票）'); END IF; -- GAIB1-S5
    IF v_total <= 0 THEN PERFORM public.ga_rq_raise(400, 'AMOUNT_REQUIRED', '進貨單 ' || v_rec.receipt_no || ' 的請款金額必須大於 0'); END IF;
    v_diff := public.ga_pay_txt(v_el, 'diff_reason', 200, '差異原因');
    IF v_iid IS NOT NULL THEN
      SELECT * INTO v_inv FROM public.ga_purchase_invoices WHERE id = v_iid FOR SHARE;
      IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'INVOICE_NOT_FOUND', '找不到選擇的發票，請重新整理後再試'); END IF;
      IF v_inv.status <> 'ACTIVE' THEN PERFORM public.ga_rq_raise(409, 'INVOICE_VOID', '發票 ' || COALESCE(v_inv.invoice_no, '') || ' 已作廢，不能放進請款單'); END IF;
      IF v_inv.vendor_id IS DISTINCT FROM p_vendor THEN PERFORM public.ga_rq_raise(400, 'VENDOR_MISMATCH', '發票 ' || COALESCE(v_inv.invoice_no, '') || ' 不是這個廠商的發票'); END IF;
      SELECT * INTO v_ir FROM public.ga_purchase_invoice_receipts WHERE invoice_id = v_iid AND receipt_id = v_rid;
      IF NOT FOUND THEN PERFORM public.ga_rq_raise(400, 'INVOICE_NOT_LINKED', '發票 ' || COALESCE(v_inv.invoice_no, '') || ' 沒有連結進貨單 ' || v_rec.receipt_no || '，請先到發票頁連結'); END IF;
      IF public.ga_pay_invoice_missing_image(v_inv.invoice_type, v_inv.no_image_reason, public.ga_pay_invoice_image_count(v_iid)) THEN
        PERFORM public.ga_rq_raise(409, 'INVOICE_MISSING_IMAGE', '發票 ' || COALESCE(v_inv.invoice_no, v_inv.invoice_type) || ' 還沒有上傳圖片（缺圖），不能放進請款單；請先上傳圖片' || CASE WHEN v_inv.invoice_type = 'RECEIPT' THEN '或填寫沒有圖片的原因' ELSE '' END,
          jsonb_build_object('invoice_id', v_iid));
      END IF;
      IF abs(v_total + v_off - (v_ir.allocated_untaxed + v_ir.allocated_tax)) > v_tol AND v_diff IS NULL THEN /* GAIB1-S5 */
        PERFORM public.ga_rq_raise(400, 'DIFF_REASON_REQUIRED', '進貨單 ' || v_rec.receipt_no || ' 的請款額 ' || public.ga_pay_money(v_total) || ' 元與發票分攤金額 ' || public.ga_pay_money(v_ir.allocated_untaxed + v_ir.allocated_tax)
          || ' 元相差超過尾差 ' || public.ga_pay_money(v_tol) || ' 元，請填寫差異原因（仍可送出）', jsonb_build_object('line_no', v_no));
      END IF;
      IF abs(v_total + v_off - (v_ir.allocated_untaxed + v_ir.allocated_tax)) <= v_tol THEN v_diff := NULL; END IF; -- GAIB1-S5
    ELSE
      v_diff := NULL;
    END IF;
    v_dim := public.ga_p1c_line_dims('PURCHASE', p_pr, v_rid::text || ':' || COALESCE(v_iid::text, ''), NULL, NULL, v_el, v_rec.po_id);
    INSERT INTO public.ga_payment_request_lines (pr_id, line_no, po_id, receipt_id, invoice_id, claim_untaxed, claim_tax, claim_total, diff_reason, prepay_offset, -- GAIB1-S5
      usage_unit_type, usage_unit_id, usage_unit_label, usage_note, expense_category_id)
    VALUES (p_pr, v_no, v_rec.po_id, v_rid, v_iid, v_u, v_t, v_total, v_diff, v_off,
      v_dim ->> 'usage_unit_type', nullif(v_dim ->> 'usage_unit_id', '')::uuid, v_dim ->> 'usage_unit_label', v_dim ->> 'usage_note', nullif(v_dim ->> 'expense_category_id', '')::uuid);
    v_sum_u := v_sum_u + v_u;
    v_sum_t := v_sum_t + v_t;
  END LOOP;

  -- 累計請款上限（硬擋）
  FOR v_po IN SELECT x FROM unnest(v_pos) x ORDER BY x LOOP
    v_recv := (public.ga_pay_po_received(v_po) ->> 'total')::numeric;
    v_claimed := public.ga_pay_po_claimed(v_po);
    PERFORM public.ga_pay_check_po_total(v_po, v_claimed, v_tol);
    IF v_claimed > v_recv + v_tol THEN
      SELECT po_no INTO v_ponos FROM public.ga_purchase_orders WHERE id = v_po;
      PERFORM public.ga_rq_raise(409, 'OVER_CLAIM', '採購單 ' || v_ponos || ' 累計請款 ' || public.ga_pay_money(v_claimed) || ' 元，超過累計驗入含稅金額 ' || public.ga_pay_money(v_recv) || ' 元（容許尾差 ' || public.ga_pay_money(v_tol) || ' 元）；拒收、未到貨的部分不能請款',
        jsonb_build_object('po_id', v_po, 'po_no', v_ponos, 'received_total', v_recv, 'claimed_total', v_claimed, 'tolerance', v_tol));
    END IF;
  END LOOP;
  UPDATE public.ga_payment_requests SET amount_untaxed = v_sum_u, tax_amount = v_sum_t, amount_total = v_sum_u + v_sum_t WHERE id = p_pr;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_ub_lines_guard()
CREATE OR REPLACE FUNCTION public.ga_pay_ub_lines_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
DECLARE
  v_pr uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.pr_id ELSE NEW.pr_id END;
  q public.ga_payment_requests%ROWTYPE;
  b public.ga_utility_bills%ROWTYPE;
  v_trace text[] := ARRAY['auto_paid_date', 'auto_reverted_at', 'auto_revert_reason'];
  v_only_trace boolean;
  v_only_active boolean;
  v_has boolean;
  v_dimcols text[] := ARRAY['usage_unit_type', 'usage_unit_id', 'usage_unit_label', 'usage_note', 'expense_category_id'];
BEGIN
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = v_pr;
  v_has := FOUND;
  IF v_has AND q.source <> 'UTILITY' THEN
    PERFORM public.ga_rq_raise(409, 'SOURCE_MISMATCH', '這張是採購請款單，不能放水電帳單明細');
  END IF;
  IF TG_OP = 'UPDATE' THEN
    v_only_trace := (to_jsonb(NEW) - v_trace) = (to_jsonb(OLD) - v_trace);
    v_only_active := (to_jsonb(NEW) - v_trace - 'active') = (to_jsonb(OLD) - v_trace - 'active');
    IF v_has AND q.status NOT IN ('DRAFT', 'RETURNED') THEN
      IF v_only_trace OR (q.status = 'VOID' AND v_only_active AND NEW.active = false)
         OR (q.status <> 'VOID' AND COALESCE(current_setting('ga.pr_set_dims', true), '') = v_pr::text AND (to_jsonb(NEW) - v_dimcols) = (to_jsonb(OLD) - v_dimcols)) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION '只有草稿或退回補件的請款單可以修改明細（目前狀態 %）', public.ga_p1c_status_label(q.status) USING ERRCODE = 'GA045';
    END IF;
  ELSIF v_has AND q.status NOT IN ('DRAFT', 'RETURNED') THEN
    RAISE EXCEPTION '只有草稿或退回補件的請款單可以修改明細（目前狀態 %）', public.ga_p1c_status_label(q.status) USING ERRCODE = 'GA045';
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
$function$
;

-- ---------------------------------------------------------------- ga_pay_ub_guard()
CREATE OR REPLACE FUNCTION public.ga_pay_ub_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1C */
BEGIN
  IF NEW.source IS DISTINCT FROM OLD.source THEN RAISE EXCEPTION '請款單的來源（採購／水電話費）建立後不能修改' USING ERRCODE = 'GA045'; END IF;
  IF NEW.source = 'UTILITY' AND (NEW.vendor_id IS DISTINCT FROM OLD.vendor_id OR NEW.bill_month IS DISTINCT FROM OLD.bill_month) THEN
    RAISE EXCEPTION '水電話費請款單的繳費單位與帳單月份建立後不能修改' USING ERRCODE = 'GA045';
  END IF;
  IF OLD.status NOT IN ('DRAFT', 'RETURNED') AND NEW.auto_mark_paid IS DISTINCT FROM OLD.auto_mark_paid THEN
    RAISE EXCEPTION '已送簽、已送財會或已付款的請款單，自動標記已繳的設定不能修改' USING ERRCODE = 'GA045';
  END IF;
  RETURN NEW;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_request_guard：六狀態轉換守衛（不可跳步）
CREATE OR REPLACE FUNCTION public.ga_pay_request_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1C */
DECLARE
  v_auto_mark boolean := COALESCE(current_setting('ga.pay_auto_mark', true), '') = NEW.id::text;
  v_auto_cancel boolean := COALESCE(current_setting('ga.pay_auto_cancel', true), '') = NEW.id::text AND OLD.status = 'PAID' AND NEW.status = 'SENT_TO_FINANCE' AND OLD.paid_auto;
BEGIN
  IF OLD.status = 'VOID' AND (to_jsonb(NEW) - 'vendor_name_snapshot') IS DISTINCT FROM (to_jsonb(OLD) - 'vendor_name_snapshot') THEN RAISE EXCEPTION '已作廢的請款單不能再修改' USING ERRCODE = 'GA045'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT v_auto_cancel AND (OLD.status, NEW.status) NOT IN (
       ('DRAFT', 'PENDING_SIGN'), ('DRAFT', 'VOID'),
       ('PENDING_SIGN', 'SENT_TO_FINANCE'), ('PENDING_SIGN', 'RETURNED'), ('PENDING_SIGN', 'VOID'),
       ('SENT_TO_FINANCE', 'PAID'), ('SENT_TO_FINANCE', 'RETURNED'), ('SENT_TO_FINANCE', 'VOID'),
       ('RETURNED', 'PENDING_SIGN'), ('RETURNED', 'VOID'),
       ('PAID', 'VOID')) THEN
    RAISE EXCEPTION '請款單狀態不能從「%」改成「%」（流程不可跳步）', public.ga_p1c_status_label(OLD.status), public.ga_p1c_status_label(NEW.status) USING ERRCODE = 'GA045';
  END IF;
  IF OLD.status NOT IN ('DRAFT', 'RETURNED') AND (NEW.pr_no, NEW.vendor_id, NEW.vendor_tax_id_snapshot, NEW.bank_snapshot, NEW.amount_untaxed, NEW.tax_amount, NEW.amount_total, NEW.expected_pay_date)
       IS DISTINCT FROM (OLD.pr_no, OLD.vendor_id, OLD.vendor_tax_id_snapshot, OLD.bank_snapshot, OLD.amount_untaxed, OLD.tax_amount, OLD.amount_total, OLD.expected_pay_date) THEN
    RAISE EXCEPTION '已送簽、已送財會或已付款的請款單，金額、廠商與銀行資料不能修改' USING ERRCODE = 'GA045';
  END IF;
  IF OLD.status = 'PAID' AND NOT v_auto_cancel AND (NEW.pay_method, NEW.paid_date, NEW.paid_ref, NEW.paid_by, NEW.paid_at, NEW.paid_auto) IS DISTINCT FROM (OLD.pay_method, OLD.paid_date, OLD.paid_ref, OLD.paid_by, OLD.paid_at, OLD.paid_auto) THEN
    RAISE EXCEPTION '已付款的請款單，付款資訊不能修改' USING ERRCODE = 'GA045';
  END IF;
  -- 送簽與補完送回待送簽：每一列都要有使用單位與費用類別（DB 這一道是最後防線，動作函式與 API、畫面也各檢查一次）
  IF NEW.status = 'PENDING_SIGN' AND OLD.status IN ('DRAFT', 'RETURNED') THEN PERFORM public.ga_p1c_check_dimensions(NEW.id); END IF;
  -- 自動付款標記只能由排程函式設定、由取消函式清除
  -- 退回補件不動「已取消自動付款」（auto_pay_off）：先前人工取消自動付款的決定要保留，補完再送財會後也不會被自動付款
  IF NEW.paid_auto AND NOT OLD.paid_auto AND NOT (v_auto_mark AND OLD.status = 'SENT_TO_FINANCE' AND NEW.status = 'PAID') THEN
    RAISE EXCEPTION '只有付款日到期的自動排程可以標記自動付款' USING ERRCODE = 'GA045';
  END IF;
  IF OLD.paid_auto AND NOT NEW.paid_auto AND NOT v_auto_cancel THEN
    RAISE EXCEPTION '自動付款標記只能用「取消自動付款」清除' USING ERRCODE = 'GA045';
  END IF;
  IF v_auto_cancel AND (NEW.paid_auto OR NEW.paid_date IS NOT NULL OR NEW.paid_ref IS NOT NULL OR NEW.paid_by IS NOT NULL OR NEW.paid_at IS NOT NULL OR NEW.pay_card_last4 IS DISTINCT FROM OLD.pay_card_last4 OR NEW.pay_platform IS DISTINCT FROM OLD.pay_platform) THEN
    RAISE EXCEPTION '取消自動付款必須清除付款日期、付款人與付款時間' USING ERRCODE = 'GA045';
  END IF;
  RETURN NEW;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_request_lines_guard：草稿與退回補件可改明細；鎖定的單只能以旗標補填分類欄位
CREATE OR REPLACE FUNCTION public.ga_pay_request_lines_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1C */
DECLARE
  v_pr uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.pr_id ELSE NEW.pr_id END;
  v_status text;
  v_dimcols text[] := ARRAY['usage_unit_type', 'usage_unit_id', 'usage_unit_label', 'usage_note', 'expense_category_id'];
BEGIN
  SELECT status INTO v_status FROM public.ga_payment_requests WHERE id = v_pr;
  IF v_status IS NOT NULL AND v_status NOT IN ('DRAFT', 'RETURNED') THEN
    IF TG_OP = 'UPDATE' AND v_status <> 'VOID' AND COALESCE(current_setting('ga.pr_set_dims', true), '') = v_pr::text AND (to_jsonb(NEW) - v_dimcols) = (to_jsonb(OLD) - v_dimcols) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '只有草稿或退回補件的請款單可以修改明細（目前狀態 %）', public.ga_p1c_status_label(v_status) USING ERRCODE = 'GA045';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$
;

-- ---------------------------------------------------------------- ga_pay_ub_sync：水電帳單標已繳／釋放（時點改為進入待送簽）
CREATE OR REPLACE FUNCTION public.ga_pay_ub_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1C */
DECLARE
  v_today date := public.ga_po_today();
  v_ids uuid[];
  v_reason text;
BEGIN
  IF NEW.source <> 'UTILITY' OR OLD.status = NEW.status THEN RETURN NULL; END IF;
  -- 舊資料轉換期間（遷移專用旗標）：只改狀態字樣，不動帳單
  IF COALESCE(current_setting('ga.pr_status_migrate', true), '') = 'on' THEN RETURN NULL; END IF;
  -- 同步情境旗標：只在這個交易內有效，讓帳單觸發器放行「只改繳費狀態」的寫入（會計沒有水電管理權限也要能回復）。
  PERFORM set_config('ga.ub_sync_pr', NEW.id::text, true);
  IF OLD.status IN ('DRAFT', 'RETURNED') AND NEW.status = 'PENDING_SIGN' THEN
    IF NEW.auto_mark_paid THEN
      PERFORM 1 FROM public.ga_utility_bills WHERE id IN (SELECT x.bill_id FROM public.ga_payment_request_bill_lines x WHERE x.pr_id = NEW.id) ORDER BY id FOR UPDATE;
      UPDATE public.ga_utility_bills SET paid_at = v_today, paid_by_pr_id = NEW.id WHERE id IN (SELECT x.bill_id FROM public.ga_payment_request_bill_lines x WHERE x.pr_id = NEW.id);
      UPDATE public.ga_payment_request_bill_lines SET auto_paid_date = v_today, auto_reverted_at = NULL, auto_revert_reason = NULL WHERE pr_id = NEW.id;
    END IF;
  ELSIF NEW.status IN ('RETURNED', 'VOID') THEN
    v_reason := CASE WHEN NEW.status = 'VOID' THEN 'VOID' ELSE 'RETURN' END;
    -- 只回復「因這張請款單自動標記」的帳單；手動標記或手動改過的（paid_by_pr_id 已被清空或指向別張）不動
    SELECT array_agg(b.id ORDER BY b.id) INTO v_ids FROM public.ga_utility_bills b
     WHERE b.paid_by_pr_id = NEW.id AND b.id IN (SELECT x.bill_id FROM public.ga_payment_request_bill_lines x WHERE x.pr_id = NEW.id);
    IF v_ids IS NOT NULL THEN
      PERFORM 1 FROM public.ga_utility_bills WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
      UPDATE public.ga_utility_bills SET paid_at = NULL, paid_by_pr_id = NULL WHERE id = ANY (v_ids) AND paid_by_pr_id = NEW.id;
      UPDATE public.ga_payment_request_bill_lines SET auto_reverted_at = now(), auto_revert_reason = v_reason WHERE pr_id = NEW.id AND bill_id = ANY (v_ids);
    END IF;
    IF NEW.status = 'VOID' THEN UPDATE public.ga_payment_request_bill_lines SET active = false WHERE pr_id = NEW.id AND active; END IF;
  END IF;
  PERFORM set_config('ga.ub_sync_pr', '', true);
  RETURN NULL;
END;
$function$
;

-- ---------------------------------------------------------------- ga_ws_pay_request_action：六狀態動作
CREATE OR REPLACE FUNCTION public.ga_ws_pay_request_action(p_id uuid, p_action text, p_payload jsonb, p_key text, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  v_action text := lower(btrim(COALESCE(p_action, '')));
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_key text := nullif(btrim(COALESCE(p_key, '')), '');
  v_hash text;
  q public.ga_payment_requests%ROWTYPE;
  v_ev public.ga_payment_request_events%ROWTYPE;
  v_reason text;
  v_from text;
  v_to text;
  v_method text;
  v_paid date;
  v_ref text;
  v_note text;
  v_snap jsonb;
  v_payload jsonb := '{}'::jsonb;
  v_today date := public.ga_po_today();
  v_ok text[];
  v_allowed text[];
  v_label text;
  v_n integer;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有操作請款單的權限（需要請款管理權限）'); END IF;
  IF v_action NOT IN ('submit', 'send_finance', 'return', 'resubmit', 'mark_paid', 'void', 'note', 'refresh_bank', 'set_dimensions') THEN RETURN public.ga_rq_err(400, 'ACTION_INVALID', '不支援的操作：' || v_action); END IF;
  IF v_key IS NULL OR char_length(v_key) > 64 THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  v_hash := md5(v_action || '|' || p::text);
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張請款單'); END IF;
  -- 重送（同識別）：鎖住請款單後再查，併發的同識別請求依序拿到同一份結果
  SELECT * INTO v_ev FROM public.ga_payment_request_events WHERE pr_id = q.id AND idempotency_key = v_key;
  IF FOUND THEN
    IF v_ev.payload ->> 'hash' = v_hash THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', true, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
    END IF;
    RETURN public.ga_rq_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一個不同內容的操作使用，請重新整理畫面後再送出');
  END IF;
  IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再送出'); END IF;
  IF q.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這張請款單剛被其他人修改，請重新載入後再操作'); END IF;
  v_from := q.status;

  -- 狀態機：每個動作的起始狀態（不可跳步）
  v_ok := CASE v_action
    WHEN 'submit' THEN ARRAY['DRAFT'] WHEN 'send_finance' THEN ARRAY['PENDING_SIGN'] WHEN 'return' THEN ARRAY['PENDING_SIGN', 'SENT_TO_FINANCE'] WHEN 'resubmit' THEN ARRAY['RETURNED']
    WHEN 'mark_paid' THEN ARRAY['SENT_TO_FINANCE'] WHEN 'void' THEN ARRAY['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID']
    WHEN 'note' THEN ARRAY['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID'] WHEN 'refresh_bank' THEN ARRAY['DRAFT', 'RETURNED'] ELSE ARRAY['PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID'] END;
  IF NOT (q.status = ANY (v_ok)) THEN
    v_allowed := CASE q.status
      WHEN 'DRAFT' THEN ARRAY['submit', 'void', 'note', 'refresh_bank'] WHEN 'PENDING_SIGN' THEN ARRAY['send_finance', 'return', 'void', 'note', 'set_dimensions']
      WHEN 'SENT_TO_FINANCE' THEN ARRAY['mark_paid', 'return', 'void', 'note', 'set_dimensions'] WHEN 'RETURNED' THEN ARRAY['resubmit', 'void', 'note', 'refresh_bank']
      WHEN 'PAID' THEN ARRAY['void', 'note', 'set_dimensions'] ELSE ARRAY[]::text[] END;
    v_label := CASE v_action WHEN 'submit' THEN '送簽' WHEN 'send_finance' THEN '送財會' WHEN 'return' THEN '退回補件' WHEN 'resubmit' THEN '補完送回待送簽' WHEN 'mark_paid' THEN '標記已付款'
                 WHEN 'void' THEN '作廢' WHEN 'note' THEN '加備註' WHEN 'refresh_bank' THEN '重抓廠商帳號' ELSE '補填使用單位與費用類別' END;
    RETURN public.ga_rq_err(409, 'BAD_TRANSITION', '這張請款單目前是「' || public.ga_p1c_status_label(q.status) || '」，不能「' || v_label || '」'
      || CASE q.status WHEN 'VOID' THEN '（已作廢，不能再操作）' WHEN 'PAID' THEN '（已付款已鎖定，只能備註、補填分類或作廢）' ELSE '（流程不可跳步）' END,
      jsonb_build_object('current_status', q.status, 'allowed_actions', to_jsonb(v_allowed)));
  END IF;

  IF v_action IN ('submit', 'resubmit') THEN
    IF NOT EXISTS (SELECT 1 FROM public.ga_payment_request_lines WHERE pr_id = q.id) AND NOT EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines WHERE pr_id = q.id) /* GAUP */ AND q.pay_kind <> 'PREPAY' /* GAIB1-S5 */ THEN RETURN public.ga_rq_err(400, 'LINES_REQUIRED', '請款單沒有任何明細，不能送出'); END IF;
    PERFORM public.ga_pay_check_live(q.id);
    PERFORM public.ga_p1c_check_dimensions(q.id);
    PERFORM public.ga_p1c_snapshot_labels(q.id);
    UPDATE public.ga_payment_requests SET status = 'PENDING_SIGN', submitted_by = v_uid, submitted_at = now(), pending_sign_at = now(), updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := 'PENDING_SIGN';
  ELSIF v_action = 'send_finance' THEN
    UPDATE public.ga_payment_requests SET status = 'SENT_TO_FINANCE', sent_finance_at = now(), sent_finance_by = v_uid, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := 'SENT_TO_FINANCE';
  ELSIF v_action = 'return' THEN
    v_reason := public.ga_pay_txt(p, 'reason', 200, '退回補件原因');
    IF v_reason IS NULL THEN RETURN public.ga_rq_err(400, 'RETURN_REASON_REQUIRED', '退回補件必須填寫原因，才能讓承辦人知道要補什麼'); END IF;
    UPDATE public.ga_payment_requests SET status = 'RETURNED', returned_at = now(), return_reason = v_reason, last_return_reason = v_reason, last_return_at = now(), sent_finance_at = NULL, sent_finance_by = NULL, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := 'RETURNED';
  ELSIF v_action = 'mark_paid' THEN
    v_method := upper(public.ga_pay_txt(p, 'pay_method', 20, '付款方式'));
    IF v_method IS NULL OR v_method NOT IN ('TRANSFER', 'CASH', 'CHECK', 'CREDIT_CARD', 'ONLINE_PLATFORM') /* GAIB1-S4 */ THEN RETURN public.ga_rq_err(400, 'PAY_METHOD', '付款方式只能是轉帳、現金或支票，或是信用卡、網購平台／第三方支付'); END IF;
    PERFORM public.ga_ib1_check_pay_fields(v_method, p); -- GAIB1-S4
    v_paid := COALESCE(public.ga_pay_date(p ->> 'paid_date', '付款日期'), v_today);
    IF v_paid > v_today THEN RETURN public.ga_rq_err(400, 'PAID_FUTURE', '付款日期不能是未來的日期（今天是 ' || v_today || '）'); END IF;
    IF v_paid < ((q.created_at AT TIME ZONE 'Asia/Taipei')::date - 30) THEN RETURN public.ga_rq_err(400, 'PAID_TOO_EARLY', '付款日期不能比請款單建立日（' || (q.created_at AT TIME ZONE 'Asia/Taipei')::date || '）早超過 30 天，最早可填 ' || ((q.created_at AT TIME ZONE 'Asia/Taipei')::date - 30)); END IF;
    v_ref := public.ga_pay_txt(p, 'paid_ref', 60, '付款參考號');
    UPDATE public.ga_payment_requests SET status = 'PAID', pay_method = v_method, pay_card_last4 = CASE WHEN v_method = 'CREDIT_CARD' THEN nullif(btrim(COALESCE(p ->> 'card_last4', '')), '') END, pay_platform = CASE WHEN v_method = 'ONLINE_PLATFORM' THEN nullif(btrim(COALESCE(p ->> 'platform', '')), '') END, /* GAIB1-S4 */ paid_date = v_paid, paid_ref = v_ref, paid_by = v_uid, paid_at = now(), updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := 'PAID';
    v_payload := jsonb_build_object('pay_method', v_method, 'paid_date', v_paid, 'paid_ref', v_ref, 'self_paid', q.created_by = v_uid);
  ELSIF v_action = 'void' THEN
    v_reason := public.ga_pay_txt(p, 'reason', 200, '作廢原因');
    IF v_reason IS NULL AND q.status <> 'DRAFT' THEN RETURN public.ga_rq_err(400, 'REASON_REQUIRED', '已送簽、已送財會、退回補件或已付款的請款單作廢必須填寫原因'); END IF;
    UPDATE public.ga_payment_requests SET status = 'VOID', void_reason = v_reason, voided_by = v_uid, voided_at = now(), updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := 'VOID';
  ELSIF v_action = 'note' THEN
    v_note := public.ga_pay_txt(p, 'note', 500, '備註');
    IF v_note IS NULL THEN RETURN public.ga_rq_err(400, 'NOTE_REQUIRED', '請填寫備註內容'); END IF;
    v_reason := v_note;
    UPDATE public.ga_payment_requests SET updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := q.status;
  ELSIF v_action = 'set_dimensions' THEN
    v_n := public.ga_p1c_apply_dims(q.id, p -> 'lines', true);
    v_payload := jsonb_build_object('filled_lines', v_n);
    UPDATE public.ga_payment_requests SET updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := q.status;
  ELSE
    v_snap := public.ga_pay_vendor_snapshot(q.vendor_id);
    IF v_snap IS NULL THEN RETURN public.ga_rq_err(404, 'VENDOR_NOT_FOUND', '找不到這個廠商'); END IF;
    v_payload := jsonb_build_object('changed', (q.bank_snapshot IS DISTINCT FROM (v_snap -> 'bank')) OR (q.vendor_tax_id_snapshot IS DISTINCT FROM (v_snap ->> 'tax_id')) OR (q.vendor_name_snapshot IS DISTINCT FROM (v_snap ->> 'name')));
    UPDATE public.ga_payment_requests SET vendor_name_snapshot = v_snap ->> 'name', vendor_tax_id_snapshot = v_snap ->> 'tax_id', bank_snapshot = v_snap -> 'bank', payee_account_snapshot = CASE WHEN q.payee_type = 'EMPLOYEE' THEN public.ga_ib1_payee_account_snapshot(q.payee_profile_id) ELSE q.payee_account_snapshot END /* GAIB1-S4 */, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
    v_to := q.status;
  END IF;
  PERFORM public.ga_pay_event(q.id, v_action, v_from, v_to, v_uid, v_reason, q.amount_total, v_payload || jsonb_build_object('hash', v_hash), v_key);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', false, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$
;

-- 我的代墊款（付款對象本人）：退回補件的單與草稿一樣不列出（只列待送簽之後的單）
CREATE OR REPLACE FUNCTION public.ga_ws_pay_my_reimbursements(p_page integer, p_page_size integer) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$ /* GAP1C */
DECLARE
  v_uid uuid := auth.uid();
  v_page integer := GREATEST(COALESCE(p_page, 1), 1);
  v_size integer := LEAST(GREATEST(COALESCE(p_page_size, 20), 1), 50);
  v_rows jsonb;
  v_total integer;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  SELECT count(*) INTO v_total FROM public.ga_payment_requests q WHERE q.payee_profile_id = v_uid AND q.status NOT IN ('DRAFT', 'RETURNED');
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'pr_no', x.pr_no, 'created_at', x.created_at, 'vendor_name', x.vendor_name_snapshot, 'amount_total', x.amount_total,
      'status', x.status, 'paid_date', x.paid_date, 'source', x.source) ORDER BY x.created_at DESC, x.id), '[]'::jsonb) INTO v_rows
    FROM (SELECT * FROM public.ga_payment_requests q WHERE q.payee_profile_id = v_uid AND q.status NOT IN ('DRAFT', 'RETURNED') ORDER BY q.created_at DESC, q.id LIMIT v_size OFFSET (v_page - 1) * v_size) x;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_size));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$f$;

-- ===================================================================== 觸發器：水電請款送出檢查改在「草稿或退回補件 → 待送簽」執行
DROP TRIGGER IF EXISTS trg_ga_pay_ub_submit_check ON public.ga_payment_requests;
CREATE TRIGGER trg_ga_pay_ub_submit_check BEFORE UPDATE OF status ON public.ga_payment_requests FOR EACH ROW
  WHEN (old.status IN ('DRAFT', 'RETURNED') AND new.status = 'PENDING_SIGN' AND new.source = 'UTILITY') EXECUTE FUNCTION public.ga_pay_ub_submit_check();
-- trg_ga_pay_ub_sync（狀態有變且來源是水電）、trg_ga_ib1_prepay_sync、trg_ga_payment_requests_guard 的觸發條件不變，行為由上面替換的函式決定。

-- ===================================================================== 舊資料轉換：SUBMITTED → PENDING_SIGN（筆數、金額、已標已繳帳單數必須相等）
DO $conv$
DECLARE
  v_cnt bigint; v_sum numeric; v_paid bigint;
  a_cnt bigint; a_sum numeric; a_paid bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE status = 'SUBMITTED') THEN
    SELECT count(*), COALESCE(sum(amount_total), 0) INTO v_cnt, v_sum FROM public.ga_payment_requests;
    SELECT count(*) INTO v_paid FROM public.ga_utility_bills WHERE paid_by_pr_id IS NOT NULL;
    PERFORM set_config('ga.pr_status_migrate', 'on', true);
    ALTER TABLE public.ga_payment_requests DISABLE TRIGGER USER;
    UPDATE public.ga_payment_requests SET status = 'PENDING_SIGN', pending_sign_at = COALESCE(submitted_at, created_at) WHERE status = 'SUBMITTED';
    ALTER TABLE public.ga_payment_requests ENABLE TRIGGER USER;
    PERFORM set_config('ga.pr_status_migrate', '', true);
    SELECT count(*), COALESCE(sum(amount_total), 0) INTO a_cnt, a_sum FROM public.ga_payment_requests;
    SELECT count(*) INTO a_paid FROM public.ga_utility_bills WHERE paid_by_pr_id IS NOT NULL;
    IF (a_cnt, a_sum, a_paid) IS DISTINCT FROM (v_cnt, v_sum, v_paid) THEN
      RAISE EXCEPTION '舊資料轉換前後的筆數、金額或已標已繳帳單數不相等（前 % / % / %，後 % / % / %），已中止', v_cnt, v_sum, v_paid, a_cnt, a_sum, a_paid;
    END IF;
  END IF;
END $conv$;
ALTER TABLE public.ga_payment_requests ADD CONSTRAINT ga_payment_requests_status_check CHECK (status = ANY (ARRAY['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID']));

-- ===================================================================== 權限與快取
DO $g$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('ga_ws_pay_usage_units', 'ga_ws_expense_category_list', 'ga_ws_expense_category_save', 'ga_ws_expense_category_set_active', 'ga_ws_expense_category_delete') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('ga_p1c_unit_label', 'ga_p1c_check_unit', 'ga_p1c_check_category', 'ga_p1c_stash_dims', 'ga_p1c_stash_get', 'ga_p1c_line_dims', 'ga_p1c_check_dimensions',
                                                         'ga_p1c_snapshot_labels', 'ga_p1c_apply_dims', 'ga_p1c_dim_filter_ok', 'ga_p1c_req_unit_labels', 'ga_p1c_req_category_names') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $g$;

NOTIFY pgrst, 'reload schema';

COMMIT;
