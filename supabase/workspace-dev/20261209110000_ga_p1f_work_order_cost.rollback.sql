-- 還原 20261209110000_ga_p1f_work_order_cost.sql（總務第一期第二批 F 組：工單維修金額與轉請款）。
-- 做的事：(1) 用備份（ga_m7m8_function_backups，鍵 ga_p1f:）把被替換的函式換回原樣；(2) 刪觸發器、新函式、新表；(3) 刪新欄位（工單預計完工日／緊急原因／舊工單鎖定旗標，需求單急迫程度）；
-- (4) 請款來源約束改回採購／水電兩種；(5) 刪權限碼 general_affairs.work_order_cost.view／manage（含所有角色授權）。
-- 注意：還原會連工單費用、費用事件、工單請款明細一起刪除；若已有「工單維修費」請款單，請款單與事件不可刪（事件只增不改），必須先處理掉才能還原（本檔會先檢查並中止）。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $chk$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE source = 'WORK_ORDER') THEN
    RAISE EXCEPTION '還原中止：已有 % 張「工單維修費」請款單（來源 WORK_ORDER），請款單與事件不能刪除；請先確認這些請款單的處理方式', (SELECT count(*) FROM public.ga_payment_requests WHERE source = 'WORK_ORDER');
  END IF;
END $chk$;

-- 1. 函式換回備份（備份是套用前的版本）
DO $rb$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT name, definition FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1f:%' ORDER BY name LOOP
    EXECUTE r.definition;
  END LOOP;
END $rb$;

-- 2. 觸發器與函式
DROP TRIGGER IF EXISTS trg_ga_pay_wo_sync ON public.ga_payment_requests;
DROP TRIGGER IF EXISTS trg_ga_pay_wo_submit_check ON public.ga_payment_requests;
DROP TRIGGER IF EXISTS trg_ga_pay_wo_guard ON public.ga_payment_requests;
DROP TRIGGER IF EXISTS trg_maintenance_requests_f_guard ON public.maintenance_requests;
DROP TRIGGER IF EXISTS trg_ga_pay_wo_lines_guard ON public.ga_payment_request_wo_lines;
DROP TRIGGER IF EXISTS trg_ga_work_order_fees_lock ON public.ga_work_order_fees;
DROP TRIGGER IF EXISTS trg_ga_work_order_cost_events_immutable ON public.ga_work_order_cost_events;
DROP TRIGGER IF EXISTS trg_ga_work_order_cost_events_no_truncate ON public.ga_work_order_cost_events;

DROP FUNCTION IF EXISTS public.ga_ws_pay_wo_update(uuid, jsonb, timestamp with time zone);
DROP FUNCTION IF EXISTS public.ga_ws_wo_payment_create(jsonb, text);
DROP FUNCTION IF EXISTS public.ga_ws_wo_payment_preview(uuid[]);
DROP FUNCTION IF EXISTS public.ga_ws_wo_claimable_list(jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_wo_schedule_set(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_wo_cost_set(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_wo_cost_backfill(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_wo_fee_delete(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_ws_wo_fee_save(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_wo_fee_list(uuid);
DROP FUNCTION IF EXISTS public.ga_pay_wo_json_ext(uuid, boolean);
DROP FUNCTION IF EXISTS public.ga_pay_wo_apply_fees(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_wo_claimable_rows(uuid[], uuid, uuid, text, integer);
DROP FUNCTION IF EXISTS public.ga_wo_fee_block_reason(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_wo_fee_save_core(uuid, jsonb, uuid);
DROP FUNCTION IF EXISTS public.ga_wo_num(jsonb, text, text, boolean);
DROP FUNCTION IF EXISTS public.ga_pay_wo_sync();
DROP FUNCTION IF EXISTS public.ga_pay_wo_submit_check();
DROP FUNCTION IF EXISTS public.ga_pay_wo_guard();
DROP FUNCTION IF EXISTS public.ga_pay_wo_lines_guard();
DROP FUNCTION IF EXISTS public.ga_wo_fee_lock_check();
DROP FUNCTION IF EXISTS public.ga_wo_cost_events_immutable();
DROP FUNCTION IF EXISTS public.ga_wo_f_guard();
DROP FUNCTION IF EXISTS public.ga_wo_cost_json(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_cost_recalc(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_wo_cost_log(uuid, text, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_wo_claim_block_reason(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_pay_light(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_fee_claimed(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_over_quote(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_cost_state(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_warranty_label(text);
DROP FUNCTION IF EXISTS public.ga_wo_warranty_state(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_cost_manage(uuid);
DROP FUNCTION IF EXISTS public.ga_wo_cost_side(uuid);

-- 3. 表
DROP TABLE IF EXISTS public.ga_payment_request_wo_lines;
DROP TABLE IF EXISTS public.ga_work_order_cost_events;
DROP TABLE IF EXISTS public.ga_work_order_fees;
DROP TABLE IF EXISTS public.ga_work_order_cost_heads;

-- 4. 約束與欄位
ALTER TABLE public.ga_payment_requests DROP CONSTRAINT IF EXISTS ga_payment_requests_source_check;
ALTER TABLE public.ga_payment_requests ADD CONSTRAINT ga_payment_requests_source_check CHECK (source = ANY (ARRAY['PURCHASE'::text, 'UTILITY'::text]));
ALTER TABLE public.ga_payment_requests DROP CONSTRAINT IF EXISTS ga_payment_requests_utility_check;
ALTER TABLE public.ga_payment_requests ADD CONSTRAINT ga_payment_requests_utility_check CHECK (
  ((source = 'UTILITY'::text) AND (bill_month IS NOT NULL) AND (EXTRACT(day FROM bill_month) = (1)::numeric))
  OR ((source = 'PURCHASE'::text) AND (bill_month IS NULL) AND (auto_mark_paid = false)));

ALTER TABLE public.maintenance_requests DROP CONSTRAINT IF EXISTS maintenance_requests_urgent_reason_len;
ALTER TABLE public.maintenance_requests DROP COLUMN IF EXISTS expected_done_date;
ALTER TABLE public.maintenance_requests DROP COLUMN IF EXISTS urgent_reason;
ALTER TABLE public.maintenance_requests DROP COLUMN IF EXISTS priority_changed_by;
ALTER TABLE public.maintenance_requests DROP COLUMN IF EXISTS priority_changed_at;
ALTER TABLE public.maintenance_requests DROP COLUMN IF EXISTS cost_claim_locked;
ALTER TABLE public.ga_service_requests DROP CONSTRAINT IF EXISTS ga_service_requests_priority_check;
ALTER TABLE public.ga_service_requests DROP CONSTRAINT IF EXISTS ga_service_requests_urgent_reason_len;
ALTER TABLE public.ga_service_requests DROP COLUMN IF EXISTS priority;
ALTER TABLE public.ga_service_requests DROP COLUMN IF EXISTS urgent_reason;

-- 5. 權限碼（含所有角色授權）
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('general_affairs.work_order_cost.view', 'general_affairs.work_order_cost.manage'));
DELETE FROM public.permissions WHERE code IN ('general_affairs.work_order_cost.view', 'general_affairs.work_order_cost.manage');

-- 6. 備份用過就清掉，下次套用才會重新備份最新版本
DELETE FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga_p1f:%';
COMMIT;
