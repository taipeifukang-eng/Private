-- 還原 20261208120000_ga_p1c_payment_six_status.sql（DEV）：狀態轉回舊四種、函式與觸發器還原為備份的前一版、移除新欄位與費用類別表。
-- 注意：費用類別與使用單位資料會消失；已寫入的新事件類型保留（事件表不可修改刪除）。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. 狀態還原：PENDING_SIGN、SENT_TO_FINANCE → SUBMITTED；RETURNED → DRAFT（水電帳單的自動標記在退回補件時已釋放，與舊版「退回草稿」一致）。
ALTER TABLE public.ga_payment_requests DROP CONSTRAINT IF EXISTS ga_payment_requests_status_check;
DO $rb$
BEGIN
  PERFORM set_config('ga.pr_status_migrate', 'on', true);
  ALTER TABLE public.ga_payment_requests DISABLE TRIGGER USER;
  UPDATE public.ga_payment_requests SET status = 'SUBMITTED', sent_finance_at = NULL, sent_finance_by = NULL WHERE status IN ('PENDING_SIGN', 'SENT_TO_FINANCE');
  UPDATE public.ga_payment_requests SET status = 'DRAFT', submitted_by = NULL, submitted_at = NULL WHERE status = 'RETURNED';
  ALTER TABLE public.ga_payment_requests ENABLE TRIGGER USER;
  PERFORM set_config('ga.pr_status_migrate', '', true);
END $rb$;
ALTER TABLE public.ga_payment_requests ADD CONSTRAINT ga_payment_requests_status_check CHECK (status = ANY (ARRAY['DRAFT', 'SUBMITTED', 'PAID', 'VOID']));

-- 2. 觸發器與函式還原（用套用時備份的前一版定義）
DROP TRIGGER IF EXISTS trg_ga_pay_ub_submit_check ON public.ga_payment_requests;
DO $rb2$
DECLARE r record;
BEGIN
  FOR r IN SELECT name, definition FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1c:%' AND name NOT LIKE 'ga_p1c:trigger:%' ORDER BY name LOOP
    EXECUTE r.definition;
  END LOOP;
  FOR r IN SELECT definition FROM public.ga_m7m8_function_backups WHERE name = 'ga_p1c:trigger:trg_ga_pay_ub_submit_check' LOOP
    EXECUTE r.definition;
  END LOOP;
END $rb2$;
-- 沒有備份（從未套用）時，觸發器仍補回原條件，避免少一個水電送出檢查
DO $rb3$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ga_payment_requests'::regclass AND tgname = 'trg_ga_pay_ub_submit_check') THEN
    CREATE TRIGGER trg_ga_pay_ub_submit_check BEFORE UPDATE OF status ON public.ga_payment_requests FOR EACH ROW
      WHEN (old.status = 'DRAFT' AND new.status = 'SUBMITTED' AND new.source = 'UTILITY') EXECUTE FUNCTION public.ga_pay_ub_submit_check();
  END IF;
END $rb3$;

-- 3. 移除新增的函式、欄位與資料表（費用類別、使用單位資料會一併消失）
DROP FUNCTION IF EXISTS public.ga_ws_pay_usage_units();
DROP FUNCTION IF EXISTS public.ga_ws_expense_category_list();
DROP FUNCTION IF EXISTS public.ga_ws_expense_category_save(jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_expense_category_set_active(uuid, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_expense_category_delete(uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_req_category_names(uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_req_unit_labels(uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_dim_filter_ok(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_p1c_apply_dims(uuid, jsonb, boolean);
DROP FUNCTION IF EXISTS public.ga_p1c_snapshot_labels(uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_check_dimensions(uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_line_dims(text, uuid, text, uuid, text, jsonb, uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_stash_get(uuid, text);
DROP FUNCTION IF EXISTS public.ga_p1c_stash_dims(uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_check_category(uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_check_unit(text, uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_unit_label(text, uuid);
DROP FUNCTION IF EXISTS public.ga_p1c_status_label(text);
ALTER TABLE public.ga_payment_request_lines DROP CONSTRAINT IF EXISTS ga_pay_lines_dims_check;
ALTER TABLE public.ga_payment_request_bill_lines DROP CONSTRAINT IF EXISTS ga_pay_bill_lines_dims_check;
ALTER TABLE public.ga_payment_request_lines DROP COLUMN IF EXISTS usage_unit_type, DROP COLUMN IF EXISTS usage_unit_id, DROP COLUMN IF EXISTS usage_unit_label, DROP COLUMN IF EXISTS usage_note, DROP COLUMN IF EXISTS expense_category_id;
ALTER TABLE public.ga_payment_request_bill_lines DROP COLUMN IF EXISTS usage_unit_type, DROP COLUMN IF EXISTS usage_unit_id, DROP COLUMN IF EXISTS usage_unit_label, DROP COLUMN IF EXISTS usage_note, DROP COLUMN IF EXISTS expense_category_id;
ALTER TABLE public.ga_payment_requests DROP COLUMN IF EXISTS pending_sign_at, DROP COLUMN IF EXISTS sent_finance_at, DROP COLUMN IF EXISTS sent_finance_by, DROP COLUMN IF EXISTS returned_at, DROP COLUMN IF EXISTS return_reason;
DROP TABLE IF EXISTS public.ga_expense_categories;
DROP SEQUENCE IF EXISTS public.ga_expense_category_seq;
-- 事件表不可修改刪除：已寫入的新事件類型（send_finance、resubmit、set_dimensions）不能刪，所以舊檢查以 NOT VALID 還原（只擋新資料）。
ALTER TABLE public.ga_payment_request_events DROP CONSTRAINT IF EXISTS ga_payment_request_events_type_check;
ALTER TABLE public.ga_payment_request_events ADD CONSTRAINT ga_payment_request_events_type_check CHECK (event_type = ANY (ARRAY['create', 'update', 'submit', 'return', 'mark_paid', 'void', 'note', 'refresh_bank', 'prepay_refund', 'cancel_auto_pay'])) NOT VALID;
DELETE FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1c:%';

NOTIFY pgrst, 'reload schema';
COMMIT;
