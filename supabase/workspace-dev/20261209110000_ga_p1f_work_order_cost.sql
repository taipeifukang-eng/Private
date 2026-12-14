-- 總務第一期第二批 F 組：工單維修金額與轉請款（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/124_ga_p1f_work_order_cost.sql）。
-- 規格：docs/vue-workspace/parity-plan/ga-phase1-spec.md 第 5.2 節、問卷 f1～f6。白話：
--   1. 新權限 general_affairs.work_order_cost.view／manage（看／填工單維修金額與廠商），補給持有工單管理或請款管理的角色與 admin；店長、督導、只有工單更新者不補。
--   2. 工單新增欄位：預計完工日、緊急原因、調整急迫程度的人與時間、舊工單鎖定旗標（上線前已完成的工單只能補金額、不能轉請款）；需求單新增急迫程度與緊急原因。
--   3. 新表：工單費用頭（待補金額、超報價原因、保固內仍收費）、費用明細（報價／實際、多筆、廠商、含稅別）、費用事件（只增不改）、工單請款明細（第三種請款來源 WORK_ORDER）。
--      新表一律不給 anon／authenticated 直接讀寫，只能走資料庫函式（門市身分直接查表拿不到金額與廠商）。
--   4. 金額與廠商遮罩：工單列表、詳情、工單列，只有持有金額權限者（ga_wo_cost_side）才有金額、廠商、請款燈號等鍵；其他人連鍵都不存在。設備維修履歷的累計維修金額同理。
--   5. 請款第三來源：沿用六狀態、使用單位、費用類別（預設維修）、買受人沿用水電做法；同廠商＋同買受人才合併一張；同一筆費用不能同時在兩張未作廢請款單內；作廢才釋放（退回補件仍占用）。
--   6. 不動：ga_hm_counts／ga_ws_home_summary（首頁整合階段處理）、ga_pay_po_claimed、ga_ws_wo_transition、請款事件類型 CHECK（現有 13 種全部保留不動）。
-- 前置：第一期第一批 119～122 已套用（請款六狀態、使用單位、費用類別）。
-- 函式修改：19 個被替換函式一律以 md5 守衛（DEV 2026-12-09 傾印的前一版或本版，否則中止）並先備份到 ga_m7m8_function_backups（鍵前綴 ga_p1f:）；
--   全部被替換的函式（含局部字串替換者）一律先過 md5 守衛（本文去掉 CR 後再算 md5），每一組字串替換都確認「替換前後字串真的不同」，否則整支中止。
--   舊工單鎖定只在第一次套用時執行，可重複執行。還原：20261209110000_ga_p1f_work_order_cost.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles'; END IF;
  IF to_regclass('public.maintenance_requests') IS NULL OR to_regclass('public.ga_service_requests') IS NULL OR to_regclass('public.ga_m7m8_function_backups') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少工單、需求單或函式備份表'; END IF;
  IF to_regclass('public.ga_expense_categories') IS NULL OR to_regclass('public.ga_payment_request_bill_lines') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少費用類別或水電請款明細表（請先套用第一批 121）'; END IF;
  IF to_regprocedure('public.ga_p1c_check_dimensions(uuid)') IS NULL OR to_regprocedure('public.ga_p1c_apply_dims(uuid,jsonb,boolean)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 C 組使用單位函式（請先套用第一批 121）'; END IF;
  IF to_regprocedure('public.ga_ib1_buyer_default_id()') IS NULL OR to_regprocedure('public.ga_ub_store_buyer(uuid)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少買受人預設函式'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ga_expense_categories WHERE code = 'REPAIR') THEN RAISE EXCEPTION '前置檢查失敗：費用類別沒有「維修（REPAIR）」'; END IF;
END $pre$;

-- ---------------------------------------------------------------------------------------------------- 1. 權限碼與授權
INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('general_affairs', 'work_order_cost', 'general_affairs.work_order_cost.view', 'view', '可查看工單的維修金額（報價、實際金額）、維修廠商與請款燈號；沒有這個權限的人（門市、督導、只有工單更新者），工單列表、詳情、列印、匯出與設備維修履歷都不會出現金額與廠商'),
  ('general_affairs', 'work_order_cost', 'general_affairs.work_order_cost.manage', 'manage', '可填寫工單的維修金額（報價、實際金額、廠商、含稅別、保固內仍收費、無對外費用）；轉成請款單另需請款管理權限')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

-- 補給：admin 角色，與目前持有 work_order.manage 或 purchase_payment.manage（is_allowed）的角色（總務、請款承辦）。不補店長、督導、只有 work_order.view／update 的角色。
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT DISTINCT r.id, cost.id, true
  FROM public.roles r
  CROSS JOIN (SELECT id FROM public.permissions WHERE code IN ('general_affairs.work_order_cost.view', 'general_affairs.work_order_cost.manage')) cost
 WHERE r.code = 'admin'
    OR EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id
                WHERE rp.role_id = r.id AND rp.is_allowed AND p.code IN ('general_affairs.work_order.manage', 'general_affairs.purchase_payment.manage'))
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_allowed = true;

-- ---------------------------------------------------------------------------------------------------- 2. 欄位
ALTER TABLE public.maintenance_requests ADD COLUMN IF NOT EXISTS expected_done_date date;
ALTER TABLE public.maintenance_requests ADD COLUMN IF NOT EXISTS urgent_reason text;
ALTER TABLE public.maintenance_requests ADD COLUMN IF NOT EXISTS priority_changed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.maintenance_requests ADD COLUMN IF NOT EXISTS priority_changed_at timestamptz;
ALTER TABLE public.maintenance_requests ADD COLUMN IF NOT EXISTS cost_claim_locked boolean NOT NULL DEFAULT false;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.maintenance_requests'::regclass AND conname = 'maintenance_requests_urgent_reason_len') THEN
    ALTER TABLE public.maintenance_requests ADD CONSTRAINT maintenance_requests_urgent_reason_len CHECK (urgent_reason IS NULL OR char_length(urgent_reason) <= 200);
  END IF;
END $c$;
ALTER TABLE public.ga_service_requests ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal';
ALTER TABLE public.ga_service_requests ADD COLUMN IF NOT EXISTS urgent_reason text;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ga_service_requests'::regclass AND conname = 'ga_service_requests_priority_check') THEN
    ALTER TABLE public.ga_service_requests ADD CONSTRAINT ga_service_requests_priority_check CHECK (priority IN ('low', 'normal', 'high', 'urgent'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ga_service_requests'::regclass AND conname = 'ga_service_requests_urgent_reason_len') THEN
    ALTER TABLE public.ga_service_requests ADD CONSTRAINT ga_service_requests_urgent_reason_len CHECK (urgent_reason IS NULL OR char_length(urgent_reason) <= 200);
  END IF;
END $c$;

-- 舊工單鎖定（問卷 f5）：套用當下已完成的工單，只能補金額供統計、不能轉請款。暫停「更新時間」觸發器，避免全部已完成工單的版本時間被改動。
-- 只在「第一次套用」（工單費用頭這張表還不存在）時才鎖；重跑遷移不會再把後來才完成的工單鎖成舊工單。
DO $lock$
BEGIN
  IF to_regclass('public.ga_work_order_cost_heads') IS NULL THEN
    ALTER TABLE public.maintenance_requests DISABLE TRIGGER trg_maintenance_requests_updated_at;
    UPDATE public.maintenance_requests SET cost_claim_locked = true WHERE status = 'COMPLETED' AND NOT cost_claim_locked;
    ALTER TABLE public.maintenance_requests ENABLE TRIGGER trg_maintenance_requests_updated_at;
  END IF;
END $lock$;

-- ---------------------------------------------------------------------------------------------------- 3. 新表
CREATE TABLE IF NOT EXISTS public.ga_work_order_cost_heads (
  wo_id uuid PRIMARY KEY REFERENCES public.maintenance_requests(id) ON DELETE CASCADE,
  actual_status text NOT NULL DEFAULT 'UNFILLED' CHECK (actual_status IN ('UNFILLED', 'FILLED', 'NO_COST')),
  over_quote_reason text CHECK (over_quote_reason IS NULL OR char_length(over_quote_reason) BETWEEN 1 AND 200),
  warranty_charge boolean NOT NULL DEFAULT false,
  warranty_charge_reason text CHECK (warranty_charge_reason IS NULL OR char_length(warranty_charge_reason) BETWEEN 1 AND 200),
  quote_total numeric(14,0) NOT NULL DEFAULT 0 CHECK (quote_total >= 0),
  actual_total numeric(14,0) NOT NULL DEFAULT 0 CHECK (actual_total >= 0),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ga_work_order_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wo_id uuid NOT NULL REFERENCES public.maintenance_requests(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('QUOTE', 'ACTUAL')),
  line_no integer NOT NULL CHECK (line_no >= 1),
  vendor_id uuid NOT NULL REFERENCES public.ga_vendors(id) ON DELETE RESTRICT,
  vendor_name text,
  item_name text NOT NULL CHECK (char_length(item_name) BETWEEN 1 AND 100),
  amount_untaxed numeric(14,0) NOT NULL CHECK (amount_untaxed >= 0),
  tax_amount numeric(14,0) NOT NULL CHECK (tax_amount >= 0),
  amount_total numeric(14,0) NOT NULL CHECK (amount_total > 0),
  note text CHECK (note IS NULL OR char_length(note) <= 200),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_work_order_fees_total_check CHECK (amount_total = amount_untaxed + tax_amount),
  CONSTRAINT ga_work_order_fees_line_unique UNIQUE (wo_id, kind, line_no)
);
CREATE INDEX IF NOT EXISTS idx_ga_work_order_fees_wo ON public.ga_work_order_fees (wo_id, kind);
CREATE INDEX IF NOT EXISTS idx_ga_work_order_fees_vendor ON public.ga_work_order_fees (vendor_id);

CREATE TABLE IF NOT EXISTS public.ga_work_order_cost_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wo_id uuid NOT NULL,
  fee_id uuid,
  event_type text NOT NULL CHECK (event_type IN ('fee_add', 'fee_update', 'fee_delete', 'no_cost', 'over_quote_reason', 'warranty_charge', 'priority_change', 'expected_date', 'pay_link', 'pay_release', 'legacy_backfill')),
  actor_id uuid,
  actor_name text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_work_order_cost_events_wo ON public.ga_work_order_cost_events (wo_id, created_at);

CREATE TABLE IF NOT EXISTS public.ga_payment_request_wo_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id uuid NOT NULL REFERENCES public.ga_payment_requests(id) ON DELETE CASCADE,
  line_no integer NOT NULL CHECK (line_no >= 1),
  fee_id uuid NOT NULL REFERENCES public.ga_work_order_fees(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  claim_untaxed numeric(14,0) NOT NULL CHECK (claim_untaxed >= 0),
  claim_tax numeric(14,0) NOT NULL CHECK (claim_tax >= 0),
  claim_total numeric(14,0) NOT NULL CHECK (claim_total > 0),
  wo_id uuid NOT NULL,
  wo_no text NOT NULL,
  store_id uuid,
  vendor_id uuid NOT NULL,
  item_name text NOT NULL,
  usage_unit_type text,
  usage_unit_id uuid,
  usage_unit_label text,
  usage_note text,
  expense_category_id uuid REFERENCES public.ga_expense_categories(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_payment_request_wo_lines_line_unique UNIQUE (pr_id, line_no),
  CONSTRAINT ga_payment_request_wo_lines_total_check CHECK (claim_total = claim_untaxed + claim_tax),
  CONSTRAINT ga_pay_wo_lines_dims_check CHECK (((usage_unit_type IS NULL) OR (usage_unit_type = ANY (ARRAY['STORE', 'DEPARTMENT', 'DORM'])))
    AND ((usage_unit_type IS NULL) = (usage_unit_id IS NULL)) AND ((usage_note IS NULL) OR (char_length(usage_note) BETWEEN 1 AND 40)))
);
CREATE UNIQUE INDEX IF NOT EXISTS ga_payment_request_wo_lines_active_uidx ON public.ga_payment_request_wo_lines (fee_id) WHERE active;
CREATE INDEX IF NOT EXISTS idx_ga_payment_request_wo_lines_pr ON public.ga_payment_request_wo_lines (pr_id);
CREATE INDEX IF NOT EXISTS idx_ga_payment_request_wo_lines_wo ON public.ga_payment_request_wo_lines (wo_id);

-- 新表一律不給 anon／authenticated 直接讀寫：資料庫層就擋，門市身分直接查表拿不到金額與廠商；只開 SECURITY DEFINER 函式。
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ga_work_order_cost_heads', 'ga_work_order_fees', 'ga_work_order_cost_events', 'ga_payment_request_wo_lines'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END $rls$;

-- ---------------------------------------------------------------------------------------------------- 4. 請款來源約束（只改這兩條；事件類型約束不動，現有 13 種全部保留）
ALTER TABLE public.ga_payment_requests DROP CONSTRAINT IF EXISTS ga_payment_requests_source_check;
ALTER TABLE public.ga_payment_requests ADD CONSTRAINT ga_payment_requests_source_check CHECK (source = ANY (ARRAY['PURCHASE'::text, 'UTILITY'::text, 'WORK_ORDER'::text]));
ALTER TABLE public.ga_payment_requests DROP CONSTRAINT IF EXISTS ga_payment_requests_utility_check;
ALTER TABLE public.ga_payment_requests ADD CONSTRAINT ga_payment_requests_utility_check CHECK (
  ((source = 'UTILITY'::text) AND (bill_month IS NOT NULL) AND (EXTRACT(day FROM bill_month) = (1)::numeric))
  OR ((source = 'PURCHASE'::text) AND (bill_month IS NULL) AND (auto_mark_paid = false))
  OR ((source = 'WORK_ORDER'::text) AND (bill_month IS NULL) AND (auto_mark_paid = false)));

-- ---------------------------------------------------------------------------------------------------- 5. 小型判斷函式
CREATE OR REPLACE FUNCTION public.ga_wo_cost_side(p_uid uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT COALESCE(has_permission(p_uid, 'general_affairs.work_order_cost.view'), false) OR COALESCE(has_permission(p_uid, 'general_affairs.work_order_cost.manage'), false); $function$;
CREATE OR REPLACE FUNCTION public.ga_wo_cost_manage(p_uid uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT COALESCE(has_permission(p_uid, 'general_affairs.work_order_cost.manage'), false); $function$;

-- 保固內外三態：以工單「提出日（台北日期，補登時用實際提出日）」對比所綁設備的保固到期日；沒有設備（舊式回報）、設備沒填保固到期日一律「無法判斷」。
CREATE OR REPLACE FUNCTION public.ga_wo_warranty_state(p_wo uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT CASE WHEN e.id IS NULL OR e.warranty_end_date IS NULL THEN 'UNKNOWN'
                               WHEN e.warranty_end_date >= COALESCE(r.reported_on, (m.reported_at AT TIME ZONE 'Asia/Taipei')::date) THEN 'IN' ELSE 'OUT' END
                     FROM public.maintenance_requests m
                     LEFT JOIN public.ga_service_requests r ON r.id = m.ga_service_request_id AND r.deleted_at IS NULL
                     LEFT JOIN public.ga_equipment e ON e.id = r.equipment_id AND e.deleted_at IS NULL
                    WHERE m.id = p_wo), 'UNKNOWN');
$function$;
CREATE OR REPLACE FUNCTION public.ga_wo_warranty_label(p text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT CASE p WHEN 'IN' THEN '保固內' WHEN 'OUT' THEN '保固外' ELSE '無法判斷' END; $function$;

-- 實際金額狀態：FILLED（有實際費用）、NO_COST（總務標「無對外費用」）、WARRANTY_ZERO（保固內預設 0）、UNFILLED（待補金額）。
CREATE OR REPLACE FUNCTION public.ga_wo_cost_state(p_wo uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.ga_work_order_fees f WHERE f.wo_id = p_wo AND f.kind = 'ACTUAL') THEN 'FILLED'
    WHEN EXISTS (SELECT 1 FROM public.ga_work_order_cost_heads h WHERE h.wo_id = p_wo AND h.actual_status = 'NO_COST') THEN 'NO_COST'
    WHEN public.ga_wo_warranty_state(p_wo) = 'IN' AND NOT COALESCE((SELECT h.warranty_charge FROM public.ga_work_order_cost_heads h WHERE h.wo_id = p_wo), false) THEN 'WARRANTY_ZERO'
    ELSE 'UNFILLED' END;
$function$;

-- 實際金額高於報價（報價要大於 0 才算）。
CREATE OR REPLACE FUNCTION public.ga_wo_over_quote(p_wo uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT COALESCE((SELECT h.quote_total > 0 AND h.actual_total > h.quote_total FROM public.ga_work_order_cost_heads h WHERE h.wo_id = p_wo), false); $function$;

-- 已移除：ga_wo_fee_claimed（防重複改由部分唯一索引與觸發器擔任，這個函式沒有人呼叫）。DEV 若已建過就丟掉。
DROP FUNCTION IF EXISTS public.ga_wo_fee_claimed(uuid);

-- 請款燈號：NA（沒有實際費用）、NONE（未請款）、IN_REQUEST（已進請款單）、PARTIAL（部分）、PAID（已付款）。
CREATE OR REPLACE FUNCTION public.ga_wo_pay_light(p_wo uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH f AS (SELECT fe.id, (SELECT q.status FROM public.ga_payment_request_wo_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
                              WHERE l.fee_id = fe.id AND l.active AND q.status <> 'VOID' LIMIT 1) AS st
               FROM public.ga_work_order_fees fe WHERE fe.wo_id = p_wo AND fe.kind = 'ACTUAL')
  SELECT CASE WHEN count(*) = 0 THEN 'NA'
              WHEN count(*) FILTER (WHERE st IS NOT NULL) = 0 THEN 'NONE'
              WHEN count(*) FILTER (WHERE st IS NULL) > 0 THEN 'PARTIAL'
              WHEN count(*) FILTER (WHERE st = 'PAID') = count(*) THEN 'PAID'
              WHEN count(*) FILTER (WHERE st = 'PAID') = 0 THEN 'IN_REQUEST'
              ELSE 'PARTIAL' END FROM f;
$function$;

-- 不能轉請款的原因（NULL＝可以）；只看工單層級，費用是否已被占用另外判斷。
CREATE OR REPLACE FUNCTION public.ga_wo_claim_block_reason(p_wo uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN m.id IS NULL THEN '找不到這張工單'
              WHEN m.status <> 'COMPLETED' THEN '工單還沒完成（門市確認完成或總務強制結案後才可轉請款）'
              WHEN m.cost_claim_locked THEN '上線前已完成的舊工單，只能補金額供統計，不能轉請款'
              WHEN NOT EXISTS (SELECT 1 FROM public.ga_work_order_fees f WHERE f.wo_id = m.id AND f.kind = 'ACTUAL') THEN '還沒有實際金額'
              WHEN public.ga_wo_over_quote(m.id) AND NULLIF(btrim(COALESCE((SELECT h.over_quote_reason FROM public.ga_work_order_cost_heads h WHERE h.wo_id = m.id), '')), '') IS NULL THEN '實際金額超過報價，請先填一句原因'
              ELSE NULL END
    FROM (SELECT p_wo AS wid) x LEFT JOIN public.maintenance_requests m ON m.id = x.wid;
$function$;

CREATE OR REPLACE FUNCTION public.ga_wo_cost_log(p_wo uuid, p_type text, p_fee uuid, p_uid uuid, p_meta jsonb)
 RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ INSERT INTO public.ga_work_order_cost_events (wo_id, fee_id, event_type, actor_id, actor_name, metadata)
  VALUES (p_wo, p_fee, p_type, p_uid, (SELECT full_name FROM public.profiles WHERE id = p_uid), COALESCE(p_meta, '{}'::jsonb)); $function$;

-- 重算費用頭（報價合計、實際合計、實際金額狀態）。
CREATE OR REPLACE FUNCTION public.ga_wo_cost_recalc(p_wo uuid, p_uid uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_q numeric; v_a numeric; v_n integer;
BEGIN
  INSERT INTO public.ga_work_order_cost_heads (wo_id, created_by, updated_by) VALUES (p_wo, p_uid, p_uid) ON CONFLICT (wo_id) DO NOTHING;
  SELECT COALESCE(sum(amount_total) FILTER (WHERE kind = 'QUOTE'), 0), COALESCE(sum(amount_total) FILTER (WHERE kind = 'ACTUAL'), 0), count(*) FILTER (WHERE kind = 'ACTUAL')
    INTO v_q, v_a, v_n FROM public.ga_work_order_fees WHERE wo_id = p_wo;
  UPDATE public.ga_work_order_cost_heads SET quote_total = v_q, actual_total = v_a,
         actual_status = CASE WHEN v_n > 0 THEN 'FILLED' WHEN actual_status = 'FILLED' THEN 'UNFILLED' ELSE actual_status END, updated_by = p_uid, updated_at = now()
   WHERE wo_id = p_wo;
END;
$function$;

-- 工單的金額區塊（只給有金額權限者；呼叫端負責判斷）。
CREATE OR REPLACE FUNCTION public.ga_wo_cost_json(p_wo uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  m public.maintenance_requests%ROWTYPE;
  h public.ga_work_order_cost_heads%ROWTYPE;
  v_state text;
  v_end date;
BEGIN
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO h FROM public.ga_work_order_cost_heads WHERE wo_id = p_wo;
  v_state := public.ga_wo_warranty_state(p_wo);
  SELECT e.warranty_end_date INTO v_end FROM public.ga_service_requests r JOIN public.ga_equipment e ON e.id = r.equipment_id WHERE r.id = m.ga_service_request_id;
  RETURN jsonb_build_object(
    'warranty_state', v_state, 'warranty_label', public.ga_wo_warranty_label(v_state), 'warranty_end_date', v_end,
    'actual_status', COALESCE(h.actual_status, 'UNFILLED'), 'cost_state', public.ga_wo_cost_state(p_wo),
    'over_quote_reason', h.over_quote_reason, 'warranty_charge', COALESCE(h.warranty_charge, false), 'warranty_charge_reason', h.warranty_charge_reason,
    'quote_total', COALESCE(h.quote_total, 0), 'actual_total', COALESCE(h.actual_total, 0), 'over_quote', public.ga_wo_over_quote(p_wo),
    'cost_claim_locked', m.cost_claim_locked, 'claim_block_reason', public.ga_wo_claim_block_reason(p_wo), 'pay_light', public.ga_wo_pay_light(p_wo),
    'fees', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', fe.id, 'kind', fe.kind, 'line_no', fe.line_no, 'vendor_id', fe.vendor_id, 'vendor_name', COALESCE(fe.vendor_name, v.name),
            'item_name', fe.item_name, 'amount_untaxed', fe.amount_untaxed, 'tax_amount', fe.tax_amount, 'amount_total', fe.amount_total, 'note', fe.note, 'updated_at', fe.updated_at,
            'pr_id', cl.pr_id, 'pr_no', q.pr_no, 'pr_status', q.status) ORDER BY fe.kind, fe.line_no)
        FROM public.ga_work_order_fees fe LEFT JOIN public.ga_vendors v ON v.id = fe.vendor_id
        LEFT JOIN LATERAL (SELECT l.pr_id FROM public.ga_payment_request_wo_lines l WHERE l.fee_id = fe.id AND l.active LIMIT 1) cl ON true
        LEFT JOIN public.ga_payment_requests q ON q.id = cl.pr_id
       WHERE fe.wo_id = p_wo), '[]'::jsonb),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'event_type', x.event_type, 'at', x.created_at, 'actor_name', x.actor_name, 'metadata', x.metadata) ORDER BY x.created_at, x.id)
        FROM (SELECT * FROM public.ga_work_order_cost_events e WHERE e.wo_id = p_wo ORDER BY e.created_at DESC, e.id LIMIT 60) x), '[]'::jsonb));
END;
$function$;

-- ---------------------------------------------------------------------------------------------------- 6. 觸發器
-- 6.1 工單：離開「已完成」就清掉舊工單鎖定旗標（重新完成視為新完成）；新欄位不准登入者直接改（只有本遷移的函式、服務身分可改）。
CREATE OR REPLACE FUNCTION public.ga_wo_f_guard()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.status = 'COMPLETED' AND NEW.status IS DISTINCT FROM 'COMPLETED' THEN NEW.cost_claim_locked := false; END IF;
  IF auth.uid() IS NOT NULL AND COALESCE(current_setting('ga.wo_f_write', true), '') <> 'on'
     AND (NEW.expected_done_date, NEW.urgent_reason, NEW.priority_changed_by, NEW.priority_changed_at)
         IS DISTINCT FROM (OLD.expected_done_date, OLD.urgent_reason, OLD.priority_changed_by, OLD.priority_changed_at) THEN
    RAISE EXCEPTION '預計完工日、緊急原因與急迫程度調整紀錄只能由工單功能修改' USING ERRCODE = 'GA045';
  END IF;
  IF auth.uid() IS NOT NULL AND COALESCE(current_setting('ga.wo_f_write', true), '') <> 'on' AND NEW.cost_claim_locked IS DISTINCT FROM OLD.cost_claim_locked
     AND NOT (OLD.status = 'COMPLETED' AND NEW.status IS DISTINCT FROM 'COMPLETED' AND NEW.cost_claim_locked = false) THEN
    RAISE EXCEPTION '舊工單鎖定旗標不能直接修改' USING ERRCODE = 'GA045';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_maintenance_requests_f_guard ON public.maintenance_requests;
CREATE TRIGGER trg_maintenance_requests_f_guard BEFORE UPDATE ON public.maintenance_requests FOR EACH ROW EXECUTE FUNCTION public.ga_wo_f_guard();

-- 6.2 費用事件只增不改
CREATE OR REPLACE FUNCTION public.ga_wo_cost_events_immutable()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$ BEGIN RAISE EXCEPTION '工單費用事件只能新增，不能修改或刪除' USING ERRCODE = 'GA045'; END; $function$;
DROP TRIGGER IF EXISTS trg_ga_work_order_cost_events_immutable ON public.ga_work_order_cost_events;
CREATE TRIGGER trg_ga_work_order_cost_events_immutable BEFORE UPDATE OR DELETE ON public.ga_work_order_cost_events FOR EACH ROW EXECUTE FUNCTION public.ga_wo_cost_events_immutable();
DROP TRIGGER IF EXISTS trg_ga_work_order_cost_events_no_truncate ON public.ga_work_order_cost_events;
CREATE TRIGGER trg_ga_work_order_cost_events_no_truncate BEFORE TRUNCATE ON public.ga_work_order_cost_events FOR EACH STATEMENT EXECUTE FUNCTION public.ga_wo_cost_events_immutable();

-- 6.3 費用鎖定：被「待送簽、已送財會、已付款」請款單占用的費用不能改；有請款紀錄（含已作廢的歷史）的費用不能刪。
CREATE OR REPLACE FUNCTION public.ga_wo_fee_lock_check()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT q.pr_no, q.status INTO r FROM public.ga_payment_request_wo_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id WHERE l.fee_id = OLD.id ORDER BY l.active DESC, l.created_at DESC LIMIT 1;
    IF FOUND THEN PERFORM public.ga_rq_raise(409, 'FEE_CLAIMED', '這筆費用已進過請款單 ' || r.pr_no || '（' || public.ga_p1c_status_label(r.status) || '），不能刪除；要更正請先處理請款單'); END IF;
    RETURN OLD;
  END IF;
  SELECT q.pr_no, q.status INTO r FROM public.ga_payment_request_wo_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.fee_id = OLD.id AND l.active AND q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID') LIMIT 1;
  IF FOUND THEN
    PERFORM public.ga_rq_raise(409, 'FEE_LOCKED', '這筆費用已在請款單 ' || r.pr_no || ' 內（' || public.ga_p1c_status_label(r.status) || '），金額與廠商已鎖定；請先把請款單退回補件或作廢', jsonb_build_object('pr_no', r.pr_no, 'locked', true));
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_work_order_fees_lock ON public.ga_work_order_fees;
CREATE TRIGGER trg_ga_work_order_fees_lock BEFORE UPDATE OR DELETE ON public.ga_work_order_fees FOR EACH ROW EXECUTE FUNCTION public.ga_wo_fee_lock_check();

-- 6.4 請款明細（工單）守衛：比照水電明細。
CREATE OR REPLACE FUNCTION public.ga_pay_wo_lines_guard()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pr uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.pr_id ELSE NEW.pr_id END;
  q public.ga_payment_requests%ROWTYPE;
  f public.ga_work_order_fees%ROWTYPE;
  v_has boolean;
  v_only_active boolean;
  v_dimcols text[] := ARRAY['usage_unit_type', 'usage_unit_id', 'usage_unit_label', 'usage_note', 'expense_category_id'];
BEGIN
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = v_pr;
  v_has := FOUND;
  IF v_has AND q.source <> 'WORK_ORDER' THEN PERFORM public.ga_rq_raise(409, 'SOURCE_MISMATCH', '只有工單維修費請款單可以放工單費用明細'); END IF;
  IF TG_OP = 'UPDATE' THEN
    v_only_active := (to_jsonb(NEW) - 'active') = (to_jsonb(OLD) - 'active');
    IF v_has AND q.status NOT IN ('DRAFT', 'RETURNED') THEN
      IF (q.status = 'VOID' AND v_only_active AND NEW.active = false)
         OR (q.status <> 'VOID' AND COALESCE(current_setting('ga.pr_set_dims', true), '') = v_pr::text AND (to_jsonb(NEW) - v_dimcols) = (to_jsonb(OLD) - v_dimcols)) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION '只有草稿或退回補件的請款單可以修改明細（目前狀態 %）', public.ga_p1c_status_label(q.status) USING ERRCODE = 'GA045';
    END IF;
  ELSIF v_has AND q.status NOT IN ('DRAFT', 'RETURNED') THEN
    RAISE EXCEPTION '只有草稿或退回補件的請款單可以修改明細（目前狀態 %）', public.ga_p1c_status_label(q.status) USING ERRCODE = 'GA045';
  END IF;
  IF TG_OP <> 'DELETE' AND v_has AND (TG_OP = 'INSERT' OR NEW.fee_id IS DISTINCT FROM OLD.fee_id) THEN
    SELECT * INTO f FROM public.ga_work_order_fees WHERE id = NEW.fee_id;
    IF FOUND THEN
      IF f.kind <> 'ACTUAL' THEN PERFORM public.ga_rq_raise(409, 'FEE_NOT_ACTUAL', '只有「實際金額」的費用可以請款，報價不能請款'); END IF;
      IF f.vendor_id IS DISTINCT FROM q.vendor_id THEN PERFORM public.ga_rq_raise(409, 'FEE_VENDOR_MISMATCH', '這筆費用的廠商與請款單的廠商不同，不能放進這張請款單'); END IF;
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_pay_wo_lines_guard ON public.ga_payment_request_wo_lines;
CREATE TRIGGER trg_ga_pay_wo_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ga_payment_request_wo_lines FOR EACH ROW EXECUTE FUNCTION public.ga_pay_wo_lines_guard();

-- 6.5 請款單本身：工單請款單的廠商建立後不能改。
CREATE OR REPLACE FUNCTION public.ga_pay_wo_guard()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN RAISE EXCEPTION '工單維修費請款單的廠商建立後不能修改' USING ERRCODE = 'GA045'; END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_pay_wo_guard ON public.ga_payment_requests;
CREATE TRIGGER trg_ga_pay_wo_guard BEFORE UPDATE ON public.ga_payment_requests FOR EACH ROW WHEN (OLD.source = 'WORK_ORDER') EXECUTE FUNCTION public.ga_pay_wo_guard();

-- 6.6 送簽與補完送回：權限、明細、金額快照比對（費用金額被改過就擋）、工單狀態與超報價原因。
CREATE OR REPLACE FUNCTION public.ga_pay_wo_submit_check()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  l public.ga_payment_request_wo_lines%ROWTYPE;
  f public.ga_work_order_fees%ROWTYPE;
  m public.maintenance_requests%ROWTYPE;
  v_reason text;
BEGIN
  IF v_uid IS NULL THEN PERFORM public.ga_rq_raise(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN PERFORM public.ga_rq_raise(403, 'PERMISSION_DENIED', '沒有送出請款單的權限（需要請款管理權限）'); END IF;
  IF NOT public.ga_wo_cost_side(v_uid) THEN PERFORM public.ga_rq_raise(403, 'PERMISSION_DENIED', '沒有送出工單維修費請款單的權限（需要看工單維修金額的權限）'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ga_payment_request_wo_lines WHERE pr_id = NEW.id AND active) THEN PERFORM public.ga_rq_raise(400, 'LINES_REQUIRED', '請款單沒有任何明細，不能送出'); END IF;
  PERFORM 1 FROM public.ga_work_order_fees WHERE id IN (SELECT x.fee_id FROM public.ga_payment_request_wo_lines x WHERE x.pr_id = NEW.id) ORDER BY id FOR SHARE;
  FOR l IN SELECT * FROM public.ga_payment_request_wo_lines WHERE pr_id = NEW.id AND active ORDER BY line_no LOOP
    SELECT * INTO f FROM public.ga_work_order_fees WHERE id = l.fee_id;
    IF NOT FOUND THEN PERFORM public.ga_rq_raise(409, 'FEE_NOT_FOUND', l.wo_no || '：這筆費用已不存在，請把它從請款單移除'); END IF;
    SELECT * INTO m FROM public.maintenance_requests WHERE id = f.wo_id;
    IF m.status <> 'COMPLETED' THEN PERFORM public.ga_rq_raise(409, 'WO_NOT_COMPLETED', l.wo_no || '：工單目前不是「已完成」（可能被門市退回處理），請把它從請款單移除'); END IF;
    IF m.cost_claim_locked THEN PERFORM public.ga_rq_raise(409, 'WO_LEGACY_LOCKED', l.wo_no || '：上線前已完成的舊工單不能轉請款，請把它從請款單移除'); END IF;
    IF f.vendor_id IS DISTINCT FROM NEW.vendor_id THEN PERFORM public.ga_rq_raise(409, 'FEE_VENDOR_MISMATCH', l.wo_no || '：這筆費用的廠商已被改過，請在請款單按「重新帶入」'); END IF;
    IF f.amount_total <> l.claim_total OR f.amount_untaxed <> l.claim_untaxed OR f.tax_amount <> l.claim_tax THEN
      PERFORM public.ga_rq_raise(409, 'FEE_CHANGED', l.wo_no || '：費用金額已被修改（請款單是 ' || public.ga_pay_money(l.claim_total) || ' 元，費用現在是 ' || public.ga_pay_money(f.amount_total) || ' 元），請在請款單按「重新帶入」', jsonb_build_object('fee_id', f.id, 'wo_no', l.wo_no));
    END IF;
    IF public.ga_wo_over_quote(m.id) THEN
      SELECT h.over_quote_reason INTO v_reason FROM public.ga_work_order_cost_heads h WHERE h.wo_id = m.id;
      IF NULLIF(btrim(COALESCE(v_reason, '')), '') IS NULL THEN PERFORM public.ga_rq_raise(409, 'OVER_QUOTE_REASON_REQUIRED', l.wo_no || '：實際金額超過報價，請先在工單填一句原因'); END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_pay_wo_submit_check ON public.ga_payment_requests;
CREATE TRIGGER trg_ga_pay_wo_submit_check BEFORE UPDATE OF status ON public.ga_payment_requests FOR EACH ROW
  WHEN (OLD.status = ANY (ARRAY['DRAFT'::text, 'RETURNED'::text]) AND NEW.status = 'PENDING_SIGN'::text AND NEW.source = 'WORK_ORDER'::text) EXECUTE FUNCTION public.ga_pay_wo_submit_check();

-- 6.7 作廢釋放：只有作廢會釋放費用（退回補件仍占用，與 holdsQuota 一致）。
CREATE OR REPLACE FUNCTION public.ga_pay_wo_sync()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l record;
BEGIN
  IF NEW.source <> 'WORK_ORDER' OR OLD.status = NEW.status THEN RETURN NULL; END IF;
  IF NEW.status = 'VOID' THEN
    FOR l IN SELECT x.id, x.fee_id, x.wo_id, x.wo_no FROM public.ga_payment_request_wo_lines x WHERE x.pr_id = NEW.id AND x.active ORDER BY x.line_no LOOP
      UPDATE public.ga_payment_request_wo_lines SET active = false WHERE id = l.id;
      PERFORM public.ga_wo_cost_log(l.wo_id, 'pay_release', l.fee_id, auth.uid(), jsonb_build_object('pr_id', NEW.id, 'pr_no', NEW.pr_no));
    END LOOP;
  END IF;
  RETURN NULL;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_pay_wo_sync ON public.ga_payment_requests;
CREATE TRIGGER trg_ga_pay_wo_sync AFTER UPDATE OF status ON public.ga_payment_requests FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.source = 'WORK_ORDER'::text) EXECUTE FUNCTION public.ga_pay_wo_sync();

-- ---------------------------------------------------------------------------------------------------- 7. 備份與守衛（先備份，再用 md5 或字串確認是預期的版本）
DO $bk$
DECLARE
  r record;
  v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('ga_wo_row', 'public.ga_wo_row(uuid,boolean)', '21ca34d465d780922102e06e03c086c7'),
      ('ga_ws_wo_list', 'public.ga_ws_wo_list(jsonb,integer,integer)', '58e934aaede463dd505cb6271b2ccdf6'),
      ('ga_ws_wo_get', 'public.ga_ws_wo_get(uuid)', 'cdfdf5029068df41917a2c2239478578'),
      ('ga_ws_wo_create_legacy', 'public.ga_ws_wo_create_legacy(jsonb,text)', 'f0cd323245e248787329950e7961c3df'),
      ('ga_ws_req_create', 'public.ga_ws_req_create(jsonb,text)', 'a162c0b63661e482e1fd2c16b9f6d437'),
      ('ga_ws_req_accept', 'public.ga_ws_req_accept(uuid,timestamp with time zone,text,text,uuid,text,text)', 'c220d4b5314930882e4109eabf43d993'),
      ('ga_ws_asset_maintenance_history', 'public.ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)', '20c7af460812d2c55a0d2d4e43f52771'),
      ('ga_ws_pay_request_update', 'public.ga_ws_pay_request_update(uuid,jsonb,timestamp with time zone)', '98e06aa3ec10ad57d17e0db777038273'),
      ('ga_ws_pay_request_action', 'public.ga_ws_pay_request_action(uuid,text,jsonb,text,timestamp with time zone)', '9b65bc0dbb8387d6b62366afc4ee8ef5'),
      ('ga_ws_pay_request_list', 'public.ga_ws_pay_request_list(jsonb,integer,integer)', '8788059f238a4a159beb979945d570a7'),
      ('ga_pay_request_json', 'public.ga_pay_request_json(uuid,boolean,boolean,boolean)', '9494ece97c00f9facdc0e777217ca897'),
      ('ga_p1c_apply_dims', 'public.ga_p1c_apply_dims(uuid,jsonb,boolean)', '4720cdae5f9d14ef61803b3636aeef8f'),
      ('ga_p1c_check_dimensions', 'public.ga_p1c_check_dimensions(uuid)', '8174af44d0a8e3011538b6102c0062ea'),
      ('ga_p1c_snapshot_labels', 'public.ga_p1c_snapshot_labels(uuid)', '20efec2bfcb2cc413a0f599a5afc25c7'),
      ('ga_p1c_stash_dims', 'public.ga_p1c_stash_dims(uuid)', '625d2af0dbcae5a094dceb91d9daf31c'),
      ('ga_p1c_req_unit_labels', 'public.ga_p1c_req_unit_labels(uuid)', '01187f3caada27e16c4307e09578c21d'),
      ('ga_p1c_req_category_names', 'public.ga_p1c_req_category_names(uuid)', 'aa3222cf3a7c7b7c614f01884db1efe0'),
      ('ga_p1c_dim_filter_ok', 'public.ga_p1c_dim_filter_ok(uuid,jsonb)', '626700aa4ef6d2c44ec95f90ae58925f'),
      ('ga_pay_lines_source_guard', 'public.ga_pay_lines_source_guard()', '013f2c5a891b20fe7edccc281205a21d')
    ) AS t(nm, sig, expected_md5) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '前置檢查失敗：找不到函式 %', r.sig; END IF;
    v_def := pg_get_functiondef(to_regprocedure(r.sig));
    IF position('GAP1F' IN v_def) = 0 THEN
      -- 先去掉 CR 再算 md5（正式區與 DEV 的換行可能不同）；19 個函式一律守衛，不符就整支中止
      IF md5(replace(v_def, E'\r', '')) <> r.expected_md5 THEN
        RAISE EXCEPTION '函式 % 的目前內容不是預期的版本（md5 % ≠ %），可能已被其他遷移改過；已中止、未做任何修改', r.nm, md5(replace(v_def, E'\r', '')), r.expected_md5;
      END IF;
      INSERT INTO public.ga_m7m8_function_backups (name, definition) VALUES ('ga_p1f:' || r.nm, v_def) ON CONFLICT (name) DO NOTHING;
    END IF;
  END LOOP;
END $bk$;

-- 字串替換輔助（暫存函式，只活在這次連線）：替換前後字串必須不同，否則中止（避免找不到預期字串而靜默沒生效）。
CREATE OR REPLACE FUNCTION pg_temp.ga_p1f_rep(p_src text, p_old text, p_new text, p_fn text)
 RETURNS text LANGUAGE plpgsql
AS $rep$
DECLARE v text := replace(p_src, p_old, p_new);
BEGIN
  IF v = p_src THEN
    RAISE EXCEPTION '函式 % 找不到預期字串「%」（可能已被其他遷移改過），已中止、未做任何修改', p_fn, left(p_old, 60);
  END IF;
  RETURN v;
END;
$rep$;

-- ---------------------------------------------------------------------------------------------------- 8. 替換工單列／列表／詳情（整函式；md5 已在上面守衛）
CREATE OR REPLACE FUNCTION public.ga_wo_row(p_id uuid, p_ga boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
  SELECT jsonb_build_object(
    'id', m.id, 'wo_no', public.ga_wo_no(m.id), 'store_id', m.store_id, 'store_code', s.store_code, 'store_name', s.store_name,
    'title', m.title, 'description', m.description, 'status', m.status, 'status_label', public.ga_wo_status_label(m.status),
    'progress_stage', m.progress_stage, 'stage_label', public.ga_wo_stage_label(m.progress_stage), 'priority', m.priority,
    'reported_by', m.reported_by, 'reporter_name', m.reporter_name, 'reported_at', m.reported_at, 'contact_name', m.contact_name, 'contact_phone', m.contact_phone,
    'issue_type', m.issue_type, 'resource_type', m.resource_type, 'category_id', m.category_id, 'category_name', c.name,
    'source', CASE WHEN m.ga_service_request_id IS NULL THEN 'LEGACY' ELSE 'REQUEST' END,
    'ga_service_request_id', m.ga_service_request_id, 'request_no', r.request_no, 'request_status', r.main_status, 'request_public_progress', r.public_progress,
    'request_resource_type', r.resource_type, 'equipment_id', r.equipment_id, 'facility_id', NULL::uuid,
    'equipment_name', (SELECT e.name FROM public.ga_equipment e WHERE e.id = r.equipment_id), 'facility_name', NULL::text,
    'focus', public.ga_wo_focus(m.status, m.progress_stage),
    'accepted_at', m.accepted_at, 'completed_at', m.completed_at, 'completion_requested_at', m.completion_requested_at, 'unresolved_reason', m.unresolved_reason,
    'completion_method', m.completion_method,
    'completion_method_label', CASE m.completion_method WHEN 'STORE_CONFIRMED' THEN '門市確認完成' WHEN 'ADMIN_FORCE_CLOSED' THEN '強制結案' ELSE NULL END,
    -- F 組：門市也看得到的欄位（保固內外、預計完工日、逾期、緊急原因）；不含任何金額與廠商
    'expected_done_date', m.expected_done_date,
    'is_overdue', (m.expected_done_date IS NOT NULL AND m.expected_done_date < public.ga_po_today() AND m.status <> 'COMPLETED'),
    'urgent_reason', m.urgent_reason,
    'warranty_state', public.ga_wo_warranty_state(m.id), 'warranty_label', public.ga_wo_warranty_label(public.ga_wo_warranty_state(m.id)),
    'created_at', m.created_at, 'updated_at', m.updated_at
  ) || CASE WHEN p_ga THEN jsonb_build_object('assignee_id', m.assignee_id, 'assignee_name', m.assignee_name, 'handling_method', m.handling_method,
    'accepted_by', m.accepted_by, 'completed_by', m.completed_by) ELSE '{}'::jsonb END
    -- 沒有金額權限的總務端（例如只有工單更新的工務）只拿到「是否已指派廠商」的布林，不送廠商編號與名稱，畫面據此顯示「已指派廠商」。
    || CASE WHEN p_ga THEN jsonb_build_object('has_vendor', m.vendor_id IS NOT NULL) ELSE '{}'::jsonb END
    -- 廠商與金額：只有金額權限者才有這些鍵（連鍵都不存在）；廠商欄位原本在總務端，現在也跟著金額權限走。
    || CASE WHEN p_ga AND public.ga_wo_cost_side(auth.uid()) THEN jsonb_build_object('vendor_id', m.vendor_id,
      'vendor_name', (SELECT v.name FROM public.ga_vendors v WHERE v.id = m.vendor_id),
      'cost_state', public.ga_wo_cost_state(m.id),
      'quote_total', COALESCE((SELECT h.quote_total FROM public.ga_work_order_cost_heads h WHERE h.wo_id = m.id), 0),
      'actual_total', COALESCE((SELECT h.actual_total FROM public.ga_work_order_cost_heads h WHERE h.wo_id = m.id), 0),
      'pay_light', public.ga_wo_pay_light(m.id), 'cost_claim_locked', m.cost_claim_locked, 'over_quote', public.ga_wo_over_quote(m.id),
      'cost_missing', (m.status = 'COMPLETED' AND NOT m.cost_claim_locked AND public.ga_wo_cost_state(m.id) = 'UNFILLED')) ELSE '{}'::jsonb END
  FROM public.maintenance_requests m
  JOIN public.stores s ON s.id = m.store_id
  LEFT JOIN public.maintenance_categories c ON c.id = m.category_id
  LEFT JOIN public.ga_service_requests r ON r.id = m.ga_service_request_id AND r.deleted_at IS NULL
  WHERE m.id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_list(p_filters jsonb DEFAULT '{}'::jsonb, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
DECLARE
  v_uid uuid := auth.uid();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_ga boolean;
  v_all boolean;
  v_own boolean;
  v_cost boolean;
  v_page integer := LEAST(GREATEST(COALESCE(p_page, 1), 1), 100000);
  v_size integer := CASE WHEN COALESCE(p_page_size, 20) < 1 THEN 20 ELSE LEAST(p_page_size, 100) END;
  v_store uuid := public.ga_wo_try_uuid(ga_normalize_optional_text(v_f->>'store_id'));
  v_cat uuid := public.ga_wo_try_uuid(ga_normalize_optional_text(v_f->>'category_id'));
  v_status text := upper(ga_normalize_optional_text(v_f->>'status'));
  v_focus text := lower(ga_normalize_optional_text(v_f->>'focus'));
  v_source text := upper(ga_normalize_optional_text(v_f->>'source'));
  v_prio text := lower(ga_normalize_optional_text(v_f->>'priority'));
  v_light text := upper(ga_normalize_optional_text(v_f->>'pay_light'));
  v_overdue boolean := COALESCE(v_f->>'overdue', '') IN ('true', '1');
  v_cmiss boolean := COALESCE(v_f->>'cost_missing', '') IN ('true', '1');
  v_q text := ga_normalize_optional_text(v_f->>'q');
  v_like text;
  v_total integer;
  v_rows jsonb;
  v_counts jsonb;
  v_extra jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_can_enter(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看工單的權限'); END IF;
  IF jsonb_typeof(v_f) <> 'object' THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '篩選條件格式錯誤'); END IF;
  IF ga_normalize_optional_text(v_f->>'store_id') IS NOT NULL AND v_store IS NULL THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '門市篩選錯誤'); END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('UNACCEPTED', 'ACCEPTED', 'PROCESSING', 'COMPLETED') THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '狀態篩選錯誤'); END IF;
  IF v_focus IS NOT NULL AND v_focus NOT IN ('all', 'store_rejected', 'arrange', 'vendor', 'parts', 'store_confirmation', 'completed') THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '焦點篩選錯誤'); END IF;
  IF v_source IS NOT NULL AND v_source NOT IN ('REQUEST', 'LEGACY') THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '來源篩選錯誤'); END IF;
  IF v_prio IS NOT NULL AND v_prio NOT IN ('low', 'normal', 'high', 'urgent') THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '急迫程度篩選錯誤'); END IF;
  IF v_light IS NOT NULL AND v_light NOT IN ('NONE', 'IN_REQUEST', 'PARTIAL', 'PAID') THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '請款狀態篩選錯誤'); END IF;
  v_ga := public.ga_wo_ga_side(v_uid);
  v_all := public.ga_wo_can_view_all(v_uid) OR public.ga_wo_can_update(v_uid);
  v_own := public.ga_wo_has_own_perm(v_uid);
  v_cost := v_ga AND public.ga_wo_cost_side(v_uid);
  IF (v_cmiss OR v_light IS NOT NULL) AND NOT v_cost THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看工單維修金額的權限'); END IF;
  v_like := CASE WHEN v_q IS NULL THEN NULL ELSE '%' || public.ga_po_like_escape(v_q) || '%' END;
  WITH base AS (
    SELECT m.id, public.ga_wo_focus(m.status, m.progress_stage) AS focus, m.reported_at,
           (m.priority = 'urgent' AND m.status <> 'COMPLETED') AS pin,
           (m.expected_done_date IS NOT NULL AND m.expected_done_date < public.ga_po_today() AND m.status <> 'COMPLETED') AS overdue,
           (v_cost AND m.status = 'COMPLETED' AND NOT m.cost_claim_locked AND public.ga_wo_cost_state(m.id) = 'UNFILLED') AS cmiss,
           CASE WHEN v_light IS NOT NULL THEN public.ga_wo_pay_light(m.id) END AS light
      FROM public.maintenance_requests m
      JOIN public.stores s ON s.id = m.store_id
      LEFT JOIN public.ga_service_requests r ON r.id = m.ga_service_request_id AND r.deleted_at IS NULL
     WHERE (v_all OR m.reported_by = v_uid OR (v_own AND EXISTS (SELECT 1 FROM public.store_managers sm WHERE sm.store_id = m.store_id AND sm.user_id = v_uid)))
       AND (v_store IS NULL OR m.store_id = v_store)
       AND (v_cat IS NULL OR m.category_id = v_cat)
       AND (v_status IS NULL OR m.status = v_status)
       AND (v_prio IS NULL OR m.priority = v_prio)
       AND (v_source IS NULL OR (v_source = 'REQUEST') = (m.ga_service_request_id IS NOT NULL))
       AND (v_like IS NULL OR m.title ILIKE v_like ESCAPE '\' OR m.description ILIKE v_like ESCAPE '\' OR m.reporter_name ILIKE v_like ESCAPE '\' OR s.store_name ILIKE v_like ESCAPE '\'
            OR s.store_code ILIKE v_like ESCAPE '\' OR public.ga_wo_no(m.id) ILIKE v_like ESCAPE '\' OR r.request_no ILIKE v_like ESCAPE '\' OR m.contact_name ILIKE v_like ESCAPE '\'
            OR (v_ga AND m.assignee_name ILIKE v_like ESCAPE '\'))
  ), sel AS (
    SELECT * FROM base WHERE (v_focus IS NULL OR v_focus = 'all' OR focus = v_focus) AND (NOT v_overdue OR overdue) AND (NOT v_cmiss OR cmiss) AND (v_light IS NULL OR light = v_light)
  ), picked AS (
    SELECT id, reported_at, pin FROM sel ORDER BY pin DESC, reported_at DESC, id LIMIT v_size OFFSET (v_page - 1) * v_size
  )
  SELECT (SELECT jsonb_build_object('all', count(*), 'store_rejected', count(*) FILTER (WHERE focus = 'store_rejected'), 'arrange', count(*) FILTER (WHERE focus = 'arrange'),
            'vendor', count(*) FILTER (WHERE focus = 'vendor'), 'parts', count(*) FILTER (WHERE focus = 'parts'), 'store_confirmation', count(*) FILTER (WHERE focus = 'store_confirmation'),
            'completed', count(*) FILTER (WHERE focus = 'completed')) FROM base),
         (SELECT count(*) FROM sel),
         COALESCE((SELECT jsonb_agg(public.ga_wo_row(pk.id, v_ga) ORDER BY pk.pin DESC, pk.reported_at DESC, pk.id) FROM picked pk), '[]'::jsonb),
         (SELECT jsonb_build_object('overdue', count(*) FILTER (WHERE overdue)) || CASE WHEN v_cost THEN jsonb_build_object('cost_missing', count(*) FILTER (WHERE cmiss)) ELSE '{}'::jsonb END FROM base)
    INTO v_counts, v_total, v_rows, v_extra;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_size, 'focus_counts', v_counts, 'extra_counts', v_extra));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_get(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
DECLARE
  v_uid uuid := auth.uid();
  m public.maintenance_requests%ROWTYPE;
  v_ga boolean;
  v_cost boolean;
  v_timeline jsonb;
  v_parts jsonb;
  v_att jsonb;
  v_legacy jsonb;
  v_sched jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_can_enter(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看工單的權限'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_id;
  IF NOT FOUND OR NOT public.ga_wo_can_see(v_uid, m.reported_by, m.store_id) THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  v_ga := public.ga_wo_ga_side(v_uid);
  v_cost := v_ga AND public.ga_wo_cost_side(v_uid);
  -- 時間軸：進度紀錄＋沒有對應進度紀錄的事件（受理、建立、轉店、用料、改分類）；非總務端只看公開。
  SELECT COALESCE(jsonb_agg(t.x ORDER BY t.at, t.ord), '[]'::jsonb) INTO v_timeline FROM (
    SELECT u.created_at AS at, 1 AS ord, jsonb_build_object('kind', 'update', 'id', u.id, 'at', u.created_at, 'progress_date', u.progress_date, 'status', u.status,
        'stage', u.progress_stage, 'stage_label', public.ga_wo_stage_label(u.progress_stage), 'visibility', u.visibility, 'text', u.notes,
        'by_name', CASE WHEN v_ga THEN u.updated_by_name END) AS x
      FROM public.maintenance_updates u WHERE u.request_id = p_id AND (v_ga OR u.visibility = 'PUBLIC')
    UNION ALL
    SELECT e.created_at, 2, jsonb_build_object('kind', 'event', 'id', e.id, 'at', e.created_at, 'event_type', e.event_type, 'visibility', e.visibility, 'text', e.description,
        'stage', e.new_progress_stage, 'by_name', CASE WHEN v_ga THEN (SELECT full_name FROM public.profiles WHERE id = e.created_by) END)
      FROM public.maintenance_ticket_events e
     WHERE e.ticket_id = p_id AND e.event_type IN ('CREATED', 'ACCEPT', 'MIGRATED', 'STORE_MOVED', 'PART_ISSUED', 'CATEGORY_CHANGED', 'REQUEST_SYNC_SKIPPED')
       AND (v_ga OR e.visibility = 'PUBLIC')
  ) t;
  -- 用料清單（總務端）：由 PART_ISSUED 事件組成，數量以庫存流水為準（回查流水核對）。
  IF v_ga THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('event_id', e.id, 'at', e.created_at, 'transaction_id', e.metadata->>'transaction_id', 'transaction_no', e.metadata->>'transaction_no',
        'part_id', e.metadata->>'part_id', 'part_code', e.metadata->>'part_code', 'part_name', e.metadata->>'part_name', 'location_id', e.metadata->>'location_id',
        'location_name', e.metadata->>'location_name', 'quantity', e.metadata->>'quantity', 'unit', e.metadata->>'unit', 'reason', e.metadata->>'reason',
        'by_name', (SELECT full_name FROM public.profiles WHERE id = e.created_by),
        'verified_quantity_base', (SELECT -t.quantity_base FROM public.ga_inventory_transactions t WHERE t.id = public.ga_wo_try_uuid(e.metadata->>'transaction_id'))) ORDER BY e.created_at), '[]'::jsonb)
      INTO v_parts FROM public.maintenance_ticket_events e WHERE e.ticket_id = p_id AND e.event_type = 'PART_ISSUED';
    -- 急迫程度與預計完工日的調整紀錄（不含金額）
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'event_type', x.event_type, 'at', x.created_at, 'actor_name', x.actor_name, 'metadata', x.metadata) ORDER BY x.created_at, x.id), '[]'::jsonb) INTO v_sched
      FROM public.ga_work_order_cost_events x WHERE x.wo_id = p_id AND x.event_type IN ('priority_change', 'expected_date');
  ELSE
    v_parts := '[]'::jsonb;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'resource_type', a.resource_type, 'resource_id', a.resource_id, 'storage_bucket', a.storage_bucket, 'storage_path', a.storage_path,
      'file_name', a.file_name, 'content_type', a.content_type, 'size_bytes', a.size_bytes, 'uploaded_at', a.uploaded_at, 'legacy', false) ORDER BY a.uploaded_at, a.id), '[]'::jsonb) INTO v_att
    FROM public.ga_resource_attachments a
   WHERE a.deleted_at IS NULL AND ((a.resource_type = 'MAINTENANCE_REQUEST' AND a.resource_id = p_id)
      OR (a.resource_type = 'MAINTENANCE_UPDATE' AND a.resource_id IN (SELECT u.id FROM public.maintenance_updates u WHERE u.request_id = p_id AND (v_ga OR u.visibility = 'PUBLIC'))));
  SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'created_at'), (x->>'id')), '[]'::jsonb) INTO v_legacy FROM (
    SELECT jsonb_build_object('id', p.id, 'storage_bucket', 'maintenance-photos', 'storage_path', p.storage_path, 'file_name', p.file_name, 'photo_type', p.photo_type, 'created_at', p.created_at, 'legacy', true) AS x
      FROM public.maintenance_photos p WHERE p.request_id = p_id
    UNION ALL
    SELECT jsonb_build_object('id', up.id, 'storage_bucket', 'maintenance-photos', 'storage_path', up.storage_path, 'file_name', up.file_name, 'photo_type', 'progress', 'update_id', up.update_id, 'created_at', up.created_at, 'legacy', true)
      FROM public.maintenance_update_photos up JOIN public.maintenance_updates u ON u.id = up.update_id WHERE u.request_id = p_id AND (v_ga OR u.visibility = 'PUBLIC')
  ) l;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('work_order', public.ga_wo_row(p_id, v_ga), 'timeline', v_timeline, 'parts', v_parts,
    'attachments', v_att, 'legacy_photos', v_legacy, 'abilities', public.ga_wo_abilities(p_id, v_uid), 'ga_side', v_ga,
    'cost_side', v_cost, 'cost_manage', v_cost AND public.ga_wo_cost_manage(v_uid), 'schedule_events', v_sched)
    || CASE WHEN v_cost THEN jsonb_build_object('cost', public.ga_wo_cost_json(p_id)) ELSE '{}'::jsonb END);
END;
$function$;

-- ---------------------------------------------------------------------------------------------------- 9. 局部修改（需求單急迫程度、舊式回報、受理帶入、設備維修履歷累計金額）
DO $do$
DECLARE
  v_def text;
  v_new text;
  v_n integer;
BEGIN
  -- 9.1 ga_ws_req_create：帶入 priority、urgent_reason
  v_def := pg_get_functiondef('public.ga_ws_req_create(jsonb,text)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := v_def;
    v_new := pg_temp.ga_p1f_rep(v_new, 'v_reported date;', E'v_reported date;\n  v_prio text := lower(COALESCE(NULLIF(btrim(p_payload->>''priority''), ''''), ''normal'')); /* GAP1F */\n  v_urgent text := NULLIF(btrim(COALESCE(p_payload->>''urgent_reason'', '''')), '''');\n  v_ga_side boolean;', 'ga_ws_req_create');
    v_new := pg_temp.ga_p1f_rep(v_new, 'IF NULLIF(p_payload->>''resource_type'', '''') = ''FACILITY''', E'IF v_prio NOT IN (''low'', ''normal'', ''high'', ''urgent'') THEN RETURN public.ga_rq_err(400, ''PRIORITY_INVALID'', ''急迫程度只能是低、一般、高或緊急''); END IF;\n  v_ga_side := v_any OR public.ga_wo_can_update(v_uid);\n  IF NOT v_ga_side AND v_prio NOT IN (''normal'', ''urgent'') THEN RETURN public.ga_rq_err(403, ''PRIORITY_FORBIDDEN'', ''門市送單的急迫程度只能選「一般」或「緊急」''); END IF;\n  IF v_prio = ''urgent'' AND v_urgent IS NULL THEN RETURN public.ga_rq_err(400, ''URGENT_REASON_REQUIRED'', ''選「緊急」必須寫一句原因''); END IF;\n  IF v_urgent IS NOT NULL AND char_length(v_urgent) > 200 THEN RETURN public.ga_rq_err(400, ''URGENT_REASON_TOO_LONG'', ''緊急原因不可超過 200 字''); END IF;\n  IF v_prio <> ''urgent'' THEN v_urgent := NULL; END IF;\n  IF NULLIF(p_payload->>''resource_type'', '''') = ''FACILITY''', 'ga_ws_req_create');
    v_new := pg_temp.ga_p1f_rep(v_new, 'temporary_workaround, contact_name, contact_phone, main_status, public_progress, reported_on)', 'temporary_workaround, contact_name, contact_phone, main_status, public_progress, reported_on, priority, urgent_reason)', 'ga_ws_req_create');
    v_new := pg_temp.ga_p1f_rep(v_new, '''PENDING_INTAKE'', ''門市已送出需求，等待總務受理。'', v_reported)', '''PENDING_INTAKE'', ''門市已送出需求，等待總務受理。'', v_reported, v_prio, v_urgent)', 'ga_ws_req_create');
    IF position('v_prio, v_urgent)' IN v_new) = 0 OR position('priority, urgent_reason)' IN v_new) = 0 OR position('URGENT_REASON_REQUIRED' IN v_new) = 0 OR position('v_ga_side boolean' IN v_new) = 0 THEN
      RAISE EXCEPTION 'ga_ws_req_create 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改';
    END IF;
    EXECUTE v_new;
  END IF;

  -- 9.2 ga_ws_req_accept：受理建立工單時帶入急迫程度與緊急原因
  v_def := pg_get_functiondef('public.ga_ws_req_accept(uuid,timestamp with time zone,text,text,uuid,text,text)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := v_def;
    v_new := pg_temp.ga_p1f_rep(v_new, 'progress_stage, assignee_name, accepted_at, accepted_by, ga_service_request_id)', 'progress_stage, assignee_name, accepted_at, accepted_by, ga_service_request_id, urgent_reason) /* GAP1F */', 'ga_ws_req_accept');
    v_new := pg_temp.ga_p1f_rep(v_new, 'COALESCE(v_req.created_at, now()), ''normal'', ''ACCEPTED'',', 'COALESCE(v_req.created_at, now()), v_req.priority, ''ACCEPTED'',', 'ga_ws_req_accept');
    v_new := pg_temp.ga_p1f_rep(v_new, '''INITIAL_REVIEW'', COALESCE(ga_normalize_optional_text(p_assignee_name), v_name), now(), v_uid, v_req.id)', '''INITIAL_REVIEW'', COALESCE(ga_normalize_optional_text(p_assignee_name), v_name), now(), v_uid, v_req.id, v_req.urgent_reason)', 'ga_ws_req_accept');
    IF position('v_req.priority' IN v_new) = 0 OR position('v_req.id, v_req.urgent_reason)' IN v_new) = 0 OR position('ga_service_request_id, urgent_reason)' IN v_new) = 0 THEN
      RAISE EXCEPTION 'ga_ws_req_accept 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改';
    END IF;
    EXECUTE v_new;
  END IF;

  -- 9.3 ga_ws_wo_create_legacy：舊式回報的急迫程度加身分限制（門市只能一般／緊急）與緊急必填原因
  v_def := pg_get_functiondef('public.ga_ws_wo_create_legacy(jsonb,text)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := v_def;
    v_new := pg_temp.ga_p1f_rep(v_new, 'v_atts jsonb := COALESCE(v_p->''attachments'', ''[]''::jsonb);', E'v_atts jsonb := COALESCE(v_p->''attachments'', ''[]''::jsonb);\n  v_urgent text := ga_normalize_optional_text(v_p->>''urgent_reason''); /* GAP1F */', 'ga_ws_wo_create_legacy');
    v_new := pg_temp.ga_p1f_rep(v_new, 'IF v_priority NOT IN (''low'', ''normal'', ''high'', ''urgent'') THEN RETURN public.ga_rq_err(400, ''PRIORITY_INVALID'', ''優先順序錯誤''); END IF;',
      E'IF v_priority NOT IN (''low'', ''normal'', ''high'', ''urgent'') THEN RETURN public.ga_rq_err(400, ''PRIORITY_INVALID'', ''優先順序錯誤''); END IF;\n  IF NOT public.ga_wo_can_update(v_uid) AND v_priority NOT IN (''normal'', ''urgent'') THEN RETURN public.ga_rq_err(403, ''PRIORITY_FORBIDDEN'', ''門市回報的急迫程度只能選「一般」或「緊急」''); END IF;\n  IF v_priority = ''urgent'' AND v_urgent IS NULL THEN RETURN public.ga_rq_err(400, ''URGENT_REASON_REQUIRED'', ''選「緊急」必須寫一句原因''); END IF;\n  IF v_urgent IS NOT NULL AND char_length(v_urgent) > 200 THEN RETURN public.ga_rq_err(400, ''URGENT_REASON_TOO_LONG'', ''緊急原因不可超過 200 字''); END IF;', 'ga_ws_wo_create_legacy');
    v_new := pg_temp.ga_p1f_rep(v_new, 'status, priority, category_id, issue_type, resource_type, contact_name, contact_phone)', 'status, priority, category_id, issue_type, resource_type, contact_name, contact_phone, urgent_reason)', 'ga_ws_wo_create_legacy');
    v_new := pg_temp.ga_p1f_rep(v_new, 'COALESCE(ga_normalize_optional_text(v_p->>''contact_name''), v_name), ga_normalize_optional_text(v_p->>''contact_phone''))', 'COALESCE(ga_normalize_optional_text(v_p->>''contact_name''), v_name), ga_normalize_optional_text(v_p->>''contact_phone''), CASE WHEN v_priority = ''urgent'' THEN v_urgent END)', 'ga_ws_wo_create_legacy');
    IF position('URGENT_REASON_REQUIRED' IN v_new) = 0 OR position('contact_phone, urgent_reason)' IN v_new) = 0 OR position('CASE WHEN v_priority = ''urgent'' THEN v_urgent END)' IN v_new) = 0 OR position('v_urgent text' IN v_new) = 0 THEN
      RAISE EXCEPTION 'ga_ws_wo_create_legacy 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改';
    END IF;
    EXECUTE v_new;
  END IF;

  -- 9.4 ga_ws_asset_maintenance_history：金額權限者才有每列實際金額與累計維修金額（只計已完成工單的實際費用，不含報價、不含領用料件）
  v_def := pg_get_functiondef('public.ga_ws_asset_maintenance_history(text,uuid,uuid,text,text,date,date,integer,integer)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := v_def;
    v_new := pg_temp.ga_p1f_rep(v_new, '  v_total integer;', E'  v_total integer;\n  v_cost boolean; /* GAP1F */\n  v_cumul numeric;', 'ga_ws_asset_maintenance_history');
    v_new := pg_temp.ga_p1f_rep(v_new, 'INTO v_mine FROM store_managers WHERE user_id = v_uid;', E'INTO v_mine FROM store_managers WHERE user_id = v_uid;\n  v_cost := v_full AND public.ga_wo_cost_side(v_uid);', 'ga_ws_asset_maintenance_history');
    v_new := pg_temp.ga_p1f_rep(v_new, 'SELECT (SELECT n FROM counted),', 'SELECT (SELECT n FROM counted), CASE WHEN v_cost THEN (SELECT COALESCE(sum(fe.amount_total), 0) FROM base b JOIN public.ga_work_order_fees fe ON fe.wo_id = b.wo_id AND fe.kind = ''ACTUAL'' WHERE b.wo_status = ''COMPLETED'') ELSE 0 END,', 'ga_ws_asset_maintenance_history');
    v_new := pg_temp.ga_p1f_rep(v_new, 'INTO v_total, v_rows', 'INTO v_total, v_cumul, v_rows', 'ga_ws_asset_maintenance_history');
    v_new := pg_temp.ga_p1f_rep(v_new, 'COALESCE(jsonb_agg(jsonb_build_object(', 'COALESCE(jsonb_agg((jsonb_build_object(', 'ga_ws_asset_maintenance_history');
    v_new := pg_temp.ga_p1f_rep(v_new, 'p.wo_assignee END) END)', 'p.wo_assignee END) END) || CASE WHEN v_cost THEN jsonb_build_object(''actual_cost'', (SELECT COALESCE(sum(fe.amount_total), 0) FROM public.ga_work_order_fees fe WHERE fe.wo_id = p.wo_id AND fe.kind = ''ACTUAL'' AND p.wo_status = ''COMPLETED'')) ELSE ''{}''::jsonb END)', 'ga_ws_asset_maintenance_history');
    v_new := pg_temp.ga_p1f_rep(v_new, '''limit'', v_limit, ''offset'', v_offset))', '''limit'', v_limit, ''offset'', v_offset) || CASE WHEN v_cost THEN jsonb_build_object(''cumulative_cost'', v_cumul) ELSE ''{}''::jsonb END)', 'ga_ws_asset_maintenance_history');
    IF position('v_cost boolean' IN v_new) = 0 OR position('INTO v_total, v_cumul, v_rows' IN v_new) = 0 OR position('''cumulative_cost''' IN v_new) = 0 OR position('''actual_cost''' IN v_new) = 0 OR position('jsonb_agg((jsonb_build_object(' IN v_new) = 0 THEN
      RAISE EXCEPTION 'ga_ws_asset_maintenance_history 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改';
    END IF;
    EXECUTE v_new;
  END IF;
END $do$;

-- ---------------------------------------------------------------------------------------------------- 10. C 組使用單位函式加入工單明細（整函式替換，md5 已守衛）
CREATE OR REPLACE FUNCTION public.ga_p1c_check_dimensions(p_pr uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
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
           WHERE l.pr_id = p_pr AND l.active AND (l.usage_unit_id IS NULL OR l.expense_category_id IS NULL)
          UNION ALL
          SELECT l.line_no, (l.usage_unit_id IS NULL), (l.expense_category_id IS NULL) FROM public.ga_payment_request_wo_lines l
           WHERE l.pr_id = p_pr AND l.active AND (l.usage_unit_id IS NULL OR l.expense_category_id IS NULL)) x;
  IF jsonb_array_length(v_missing) > 0 THEN
    PERFORM public.ga_rq_raise(400, 'DIMENSION_REQUIRED', '第 ' || v_nos || ' 列還沒選使用單位或費用類別，請補選後再送出', jsonb_build_object('missing_lines', v_missing));
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_p1c_snapshot_labels(p_pr uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
BEGIN
  UPDATE public.ga_payment_request_lines l SET usage_unit_label = COALESCE(public.ga_p1c_unit_label(l.usage_unit_type, l.usage_unit_id), l.usage_unit_label) WHERE l.pr_id = p_pr AND l.usage_unit_id IS NOT NULL;
  UPDATE public.ga_payment_request_bill_lines l SET usage_unit_label = COALESCE(public.ga_p1c_unit_label(l.usage_unit_type, l.usage_unit_id), l.usage_unit_label) WHERE l.pr_id = p_pr AND l.usage_unit_id IS NOT NULL;
  UPDATE public.ga_payment_request_wo_lines l SET usage_unit_label = COALESCE(public.ga_p1c_unit_label(l.usage_unit_type, l.usage_unit_id), l.usage_unit_label) WHERE l.pr_id = p_pr AND l.usage_unit_id IS NOT NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_p1c_stash_dims(p_pr uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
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
      FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr
    UNION ALL
    SELECT l.fee_id::text AS k,
           jsonb_build_object('usage_unit_type', l.usage_unit_type, 'usage_unit_id', l.usage_unit_id, 'usage_unit_label', l.usage_unit_label, 'usage_note', l.usage_note, 'expense_category_id', l.expense_category_id) AS d
      FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = p_pr) x;
  IF v <> '{}'::jsonb THEN PERFORM set_config('ga.p1c_dims', jsonb_build_object('pr', p_pr, 'map', v)::text, true); END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_p1c_req_unit_labels(p_pr uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */ SELECT COALESCE(jsonb_agg(DISTINCT x.label ORDER BY x.label), '[]'::jsonb) FROM (
  SELECT l.usage_unit_label AS label FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr AND l.usage_unit_label IS NOT NULL
  UNION ALL SELECT l.usage_unit_label FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr AND l.active AND l.usage_unit_label IS NOT NULL
  UNION ALL SELECT l.usage_unit_label FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = p_pr AND l.active AND l.usage_unit_label IS NOT NULL) x $function$;

CREATE OR REPLACE FUNCTION public.ga_p1c_req_category_names(p_pr uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */ SELECT COALESCE(jsonb_agg(DISTINCT x.name ORDER BY x.name), '[]'::jsonb) FROM (
  SELECT c.name FROM public.ga_payment_request_lines l JOIN public.ga_expense_categories c ON c.id = l.expense_category_id WHERE l.pr_id = p_pr
  UNION ALL SELECT c.name FROM public.ga_payment_request_bill_lines l JOIN public.ga_expense_categories c ON c.id = l.expense_category_id WHERE l.pr_id = p_pr AND l.active
  UNION ALL SELECT c.name FROM public.ga_payment_request_wo_lines l JOIN public.ga_expense_categories c ON c.id = l.expense_category_id WHERE l.pr_id = p_pr AND l.active) x $function$;

CREATE OR REPLACE FUNCTION public.ga_p1c_dim_filter_ok(p_pr uuid, v_f jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
DECLARE
  v_unit uuid := nullif(btrim(COALESCE(v_f ->> 'usage_unit_id', '')), '')::uuid;
  v_cat uuid := nullif(btrim(COALESCE(v_f ->> 'expense_category_id', '')), '')::uuid;
BEGIN
  IF v_unit IS NULL AND v_cat IS NULL THEN RETURN true; END IF;
  RETURN (v_unit IS NULL OR EXISTS (SELECT 1 FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr AND l.usage_unit_id = v_unit)
                         OR EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr AND l.active AND l.usage_unit_id = v_unit)
                         OR EXISTS (SELECT 1 FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = p_pr AND l.active AND l.usage_unit_id = v_unit))
     AND (v_cat IS NULL OR EXISTS (SELECT 1 FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr AND l.expense_category_id = v_cat)
                         OR EXISTS (SELECT 1 FROM public.ga_payment_request_bill_lines l WHERE l.pr_id = p_pr AND l.active AND l.expense_category_id = v_cat)
                         OR EXISTS (SELECT 1 FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = p_pr AND l.active AND l.expense_category_id = v_cat));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_p1c_apply_dims(p_pr uuid, p_dims jsonb, p_only_null boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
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
      IF NOT FOUND THEN
        v_tbl := 'W';
        SELECT l.usage_unit_type, l.usage_unit_id, l.usage_unit_label, l.usage_note, l.expense_category_id, l.line_no INTO c_type, c_id, c_label, c_note, c_cat, c_no
          FROM public.ga_payment_request_wo_lines l WHERE l.id = v_lid AND l.pr_id = p_pr;
        IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'LINE_NOT_FOUND', '這張請款單找不到要設定的明細，請重新整理後再試'); END IF;
      END IF;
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
    ELSIF v_tbl = 'B' THEN
      UPDATE public.ga_payment_request_bill_lines SET usage_unit_type = n_type, usage_unit_id = n_id, usage_unit_label = n_label, usage_note = n_note, expense_category_id = n_cat WHERE id = v_lid;
    ELSE
      UPDATE public.ga_payment_request_wo_lines SET usage_unit_type = n_type, usage_unit_id = n_id, usage_unit_label = n_label, usage_note = n_note, expense_category_id = n_cat WHERE id = v_lid;
    END IF;
    v_changed := v_changed + 1;
  END LOOP;
  IF p_only_null THEN PERFORM set_config('ga.pr_set_dims', '', true); END IF;
  RETURN v_changed;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_pay_lines_source_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ /* GAP1F */
DECLARE
  v_src text;
BEGIN
  SELECT source INTO v_src FROM public.ga_payment_requests WHERE id = NEW.pr_id;
  IF v_src IS NOT NULL AND v_src <> 'PURCHASE' THEN
    PERFORM public.ga_rq_raise(409, 'SOURCE_MISMATCH', CASE v_src WHEN 'WORK_ORDER' THEN '這張是工單維修費請款單，不能放採購明細；工單請款單的明細是工單費用' ELSE '這張是水電話費請款單，不能放採購明細；水電請款單的明細是水電帳單' END);
  END IF;
  RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------- 11. 請款函式掛上工單來源（局部字串修改）
DO $do$
DECLARE
  v_def text;
  v_new text;
BEGIN
  -- 11.1 請款單修改：工單請款單轉給專用函式（掛在水電分支 GAUP-END 之後）
  v_def := pg_get_functiondef('public.ga_ws_pay_request_update(uuid,jsonb,timestamp with time zone)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := pg_temp.ga_p1f_rep(v_def, '-- GAUP-END', E'-- GAUP-END\n  -- GAP1F-BEGIN\n  IF EXISTS (SELECT 1 FROM public.ga_payment_requests WHERE id = p_id AND source = ''WORK_ORDER'') THEN\n    RETURN public.ga_ws_pay_wo_update(p_id, p_payload, p_expected_updated_at);\n  END IF;\n  -- GAP1F-END', 'ga_ws_pay_request_update');
    IF position('GAP1F-BEGIN' IN v_new) = 0 THEN RAISE EXCEPTION 'ga_ws_pay_request_update 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改'; END IF;
    EXECUTE v_new;
  END IF;

  -- 11.2 請款動作：送出時「沒有任何明細」的檢查要認工單明細
  v_def := pg_get_functiondef('public.ga_ws_pay_request_action(uuid,text,jsonb,text,timestamp with time zone)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := pg_temp.ga_p1f_rep(v_def, '/* GAUP */ AND q.pay_kind', '/* GAUP */ AND NOT EXISTS (SELECT 1 FROM public.ga_payment_request_wo_lines WHERE pr_id = q.id) /* GAP1F */ AND q.pay_kind', 'ga_ws_pay_request_action');
    IF position('GAP1F' IN v_new) = 0 THEN RAISE EXCEPTION 'ga_ws_pay_request_action 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改'; END IF;
    EXECUTE v_new;
  END IF;

  -- 11.3 請款列表：來源篩選接受 WORK_ORDER
  v_def := pg_get_functiondef('public.ga_ws_pay_request_list(jsonb,integer,integer)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := pg_temp.ga_p1f_rep(v_def, 'NOT IN ('''', ''PURCHASE'', ''UTILITY'')', 'NOT IN ('''', ''PURCHASE'', ''UTILITY'', ''WORK_ORDER'') /* GAP1F */', 'ga_ws_pay_request_list');
    IF position('GAP1F' IN v_new) = 0 THEN RAISE EXCEPTION 'ga_ws_pay_request_list 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改'; END IF;
    EXECUTE v_new;
  END IF;

  -- 11.4 請款單 JSON：工單來源加上工單明細欄位
  v_def := pg_get_functiondef('public.ga_pay_request_json(uuid,boolean,boolean,boolean)'::regprocedure);
  IF position('GAP1F' IN v_def) = 0 THEN
    v_new := pg_temp.ga_p1f_rep(v_def, '-- GAUP-END', E'-- GAUP-END\n  IF q.source = ''WORK_ORDER'' THEN v_out := v_out || public.ga_pay_wo_json_ext(q.id, p_detail); END IF; /* GAP1F */', 'ga_pay_request_json');
    IF position('GAP1F' IN v_new) = 0 THEN RAISE EXCEPTION 'ga_pay_request_json 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改'; END IF;
    EXECUTE v_new;
  END IF;
END $do$;

-- ---------------------------------------------------------------------------------------------------- 12. 費用寫入（工單金額）
CREATE OR REPLACE FUNCTION public.ga_wo_num(p jsonb, p_key text, p_label text, p_required boolean)
 RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v numeric;
BEGIN
  IF p -> p_key IS NULL OR jsonb_typeof(p -> p_key) = 'null' THEN
    IF p_required THEN PERFORM public.ga_rq_raise(400, 'FIELD_REQUIRED', '請填寫' || p_label); END IF;
    RETURN 0;
  END IF;
  IF jsonb_typeof(p -> p_key) <> 'number' THEN PERFORM public.ga_rq_raise(400, 'FIELD_TYPE', p_label || '格式錯誤，必須是數字'); END IF;
  v := (p ->> p_key)::numeric;
  IF v < 0 OR v <> trunc(v) THEN PERFORM public.ga_rq_raise(400, 'FIELD_TYPE', p_label || '必須是 0 或正整數（新台幣，不含小數）'); END IF;
  IF v > 999999999 THEN PERFORM public.ga_rq_raise(400, 'AMOUNT_TOO_LARGE', p_label || '太大，請確認'); END IF;
  RETURN v;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_wo_fee_save_core(p_wo uuid, p_payload jsonb, p_uid uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  m public.maintenance_requests%ROWTYPE;
  h public.ga_work_order_cost_heads%ROWTYPE;
  f public.ga_work_order_fees%ROWTYPE;
  v_id uuid;
  v_kind text;
  v_vendor uuid;
  v_vname text;
  v_vstatus text;
  v_item text;
  v_un numeric;
  v_tax numeric;
  v_note text;
  v_over text;
  v_no integer;
  v_etype text;
BEGIN
  IF jsonb_typeof(p) <> 'object' THEN PERFORM public.ga_rq_raise(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo FOR UPDATE;
  IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  v_id := public.ga_pay_uuid(p ->> 'id', '費用', false);
  IF v_id IS NOT NULL THEN
    SELECT * INTO f FROM public.ga_work_order_fees WHERE id = v_id AND wo_id = p_wo FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'FEE_NOT_FOUND', '找不到這筆費用，請重新整理後再試'); END IF;
    v_kind := f.kind;
  ELSE
    v_kind := upper(btrim(COALESCE(p ->> 'kind', '')));
    IF v_kind NOT IN ('QUOTE', 'ACTUAL') THEN PERFORM public.ga_rq_raise(400, 'KIND_INVALID', '費用類型只能是報價或實際金額'); END IF;
  END IF;
  v_vendor := public.ga_pay_uuid(p ->> 'vendor_id', '廠商', true);
  SELECT name, status INTO v_vname, v_vstatus FROM public.ga_vendors WHERE id = v_vendor;
  IF NOT FOUND THEN PERFORM public.ga_rq_raise(404, 'VENDOR_NOT_FOUND', '找不到這個廠商，請重新整理後再選'); END IF;
  IF v_vstatus <> 'active' AND (v_id IS NULL OR f.vendor_id IS DISTINCT FROM v_vendor) THEN PERFORM public.ga_rq_raise(422, 'VENDOR_INACTIVE', '這個廠商目前不是「合作中」狀態，不能選用；請改選合作中的廠商'); END IF;
  v_item := public.ga_pay_txt(p, 'item_name', 100, '項目名稱');
  IF v_item IS NULL THEN PERFORM public.ga_rq_raise(400, 'FIELD_REQUIRED', '請填寫項目名稱'); END IF;
  v_un := public.ga_wo_num(p, 'amount_untaxed', '未稅金額', true);
  v_tax := public.ga_wo_num(p, 'tax_amount', '稅額', false);
  IF v_un + v_tax <= 0 THEN PERFORM public.ga_rq_raise(400, 'AMOUNT_INVALID', '金額必須大於 0（保固內沒有費用就不用填）'); END IF;
  v_note := public.ga_pay_txt(p, 'note', 200, '備註');
  SELECT * INTO h FROM public.ga_work_order_cost_heads WHERE wo_id = p_wo;
  IF v_kind = 'ACTUAL' AND public.ga_wo_warranty_state(p_wo) = 'IN' AND NOT COALESCE(h.warranty_charge, false) THEN
    PERFORM public.ga_rq_raise(409, 'WARRANTY_FREE', '這張工單在保固內，實際金額預設是 0；要填金額請先勾選「保固內仍收費」並寫原因');
  END IF;
  IF v_id IS NULL THEN
    SELECT COALESCE(max(line_no), 0) + 1 INTO v_no FROM public.ga_work_order_fees WHERE wo_id = p_wo AND kind = v_kind;
    INSERT INTO public.ga_work_order_fees (wo_id, kind, line_no, vendor_id, vendor_name, item_name, amount_untaxed, tax_amount, amount_total, note, created_by, updated_by)
    VALUES (p_wo, v_kind, v_no, v_vendor, v_vname, v_item, v_un, v_tax, v_un + v_tax, v_note, p_uid, p_uid) RETURNING * INTO f;
    v_etype := CASE WHEN m.cost_claim_locked AND v_kind = 'ACTUAL' THEN 'legacy_backfill' ELSE 'fee_add' END;
  ELSE
    UPDATE public.ga_work_order_fees SET vendor_id = v_vendor, vendor_name = v_vname, item_name = v_item, amount_untaxed = v_un, tax_amount = v_tax, amount_total = v_un + v_tax, note = v_note,
           updated_by = p_uid, updated_at = now() WHERE id = v_id RETURNING * INTO f;
    v_etype := CASE WHEN m.cost_claim_locked AND v_kind = 'ACTUAL' THEN 'legacy_backfill' ELSE 'fee_update' END;
  END IF;
  PERFORM public.ga_wo_cost_recalc(p_wo, p_uid);
  v_over := public.ga_pay_txt(p, 'over_quote_reason', 200, '超過報價的原因');
  IF v_over IS NOT NULL THEN
    UPDATE public.ga_work_order_cost_heads SET over_quote_reason = v_over, updated_by = p_uid, updated_at = now() WHERE wo_id = p_wo;
    PERFORM public.ga_wo_cost_log(p_wo, 'over_quote_reason', f.id, p_uid, jsonb_build_object('reason', v_over));
  END IF;
  IF v_kind = 'ACTUAL' AND public.ga_wo_over_quote(p_wo)
     AND NULLIF(btrim(COALESCE((SELECT x.over_quote_reason FROM public.ga_work_order_cost_heads x WHERE x.wo_id = p_wo), '')), '') IS NULL THEN
    PERFORM public.ga_rq_raise(409, 'OVER_QUOTE_REASON_REQUIRED', '實際金額超過報價，請寫一句原因（不需要核准）',
      jsonb_build_object('quote_total', (SELECT x.quote_total FROM public.ga_work_order_cost_heads x WHERE x.wo_id = p_wo), 'actual_total', (SELECT x.actual_total FROM public.ga_work_order_cost_heads x WHERE x.wo_id = p_wo)));
  END IF;
  PERFORM public.ga_wo_cost_log(p_wo, v_etype, f.id, p_uid, jsonb_build_object('kind', v_kind, 'vendor_id', v_vendor, 'item_name', v_item, 'amount_untaxed', v_un, 'tax_amount', v_tax, 'amount_total', v_un + v_tax));
  RETURN jsonb_build_object('fee_id', f.id, 'created', v_id IS NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_fee_list(p_wo uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  m public.maintenance_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_cost_side(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看工單維修金額的權限'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo;
  IF NOT FOUND OR NOT public.ga_wo_can_enter(v_uid) OR NOT public.ga_wo_can_see(v_uid, m.reported_by, m.store_id) THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_wo_cost_json(p_wo));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_fee_save(p_wo uuid, p_payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  m public.maintenance_requests%ROWTYPE;
  r jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_cost_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有填寫工單維修金額的權限（需要「填寫工單維修金額」權限）'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo;
  IF NOT FOUND OR NOT public.ga_wo_can_enter(v_uid) OR NOT public.ga_wo_can_see(v_uid, m.reported_by, m.store_id) THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  r := public.ga_wo_fee_save_core(p_wo, p_payload, v_uid);
  RETURN jsonb_build_object('ok', true, 'status', CASE WHEN (r ->> 'created')::boolean THEN 201 ELSE 200 END, 'fee_id', r -> 'fee_id', 'data', public.ga_wo_cost_json(p_wo));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_cost_backfill(p_wo uuid, p_payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  m public.maintenance_requests%ROWTYPE;
  r jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_cost_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有填寫工單維修金額的權限（需要「填寫工單維修金額」權限）'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo;
  IF NOT FOUND OR NOT public.ga_wo_can_enter(v_uid) OR NOT public.ga_wo_can_see(v_uid, m.reported_by, m.store_id) THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  IF NOT m.cost_claim_locked THEN RETURN public.ga_rq_err(409, 'NOT_LEGACY', '只有上線前已完成的舊工單用「補填金額」；一般工單請直接填費用'); END IF;
  r := public.ga_wo_fee_save_core(p_wo, COALESCE(p_payload, '{}'::jsonb) || jsonb_build_object('kind', 'ACTUAL'), v_uid);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'fee_id', r -> 'fee_id', 'data', public.ga_wo_cost_json(p_wo));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_fee_delete(p_wo uuid, p_fee uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  m public.maintenance_requests%ROWTYPE;
  f public.ga_work_order_fees%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_cost_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有填寫工單維修金額的權限（需要「填寫工單維修金額」權限）'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo FOR UPDATE;
  IF NOT FOUND OR NOT public.ga_wo_can_enter(v_uid) OR NOT public.ga_wo_can_see(v_uid, m.reported_by, m.store_id) THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  SELECT * INTO f FROM public.ga_work_order_fees WHERE id = p_fee AND wo_id = p_wo FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'FEE_NOT_FOUND', '找不到這筆費用，請重新整理後再試'); END IF;
  DELETE FROM public.ga_work_order_fees WHERE id = f.id;
  PERFORM public.ga_wo_cost_recalc(p_wo, v_uid);
  PERFORM public.ga_wo_cost_log(p_wo, 'fee_delete', f.id, v_uid, jsonb_build_object('kind', f.kind, 'vendor_id', f.vendor_id, 'item_name', f.item_name, 'amount_total', f.amount_total));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_wo_cost_json(p_wo));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_cost_set(p_wo uuid, p_payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  m public.maintenance_requests%ROWTYPE;
  h public.ga_work_order_cost_heads%ROWTYPE;
  v_reason text;
  v_bool boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_cost_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有填寫工單維修金額的權限（需要「填寫工單維修金額」權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo FOR UPDATE;
  IF NOT FOUND OR NOT public.ga_wo_can_enter(v_uid) OR NOT public.ga_wo_can_see(v_uid, m.reported_by, m.store_id) THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  PERFORM public.ga_wo_cost_recalc(p_wo, v_uid);
  SELECT * INTO h FROM public.ga_work_order_cost_heads WHERE wo_id = p_wo;
  IF p ? 'no_cost' THEN
    IF jsonb_typeof(p -> 'no_cost') <> 'boolean' THEN RETURN public.ga_rq_err(400, 'FIELD_TYPE', '「無對外費用」格式錯誤'); END IF;
    v_bool := (p ->> 'no_cost')::boolean;
    IF v_bool THEN
      IF EXISTS (SELECT 1 FROM public.ga_work_order_fees WHERE wo_id = p_wo AND kind = 'ACTUAL') THEN RETURN public.ga_rq_err(409, 'HAS_ACTUAL', '已經有實際金額，不能標「無對外費用」；要改請先刪除實際金額'); END IF;
      UPDATE public.ga_work_order_cost_heads SET actual_status = 'NO_COST', updated_by = v_uid, updated_at = now() WHERE wo_id = p_wo;
    ELSE
      UPDATE public.ga_work_order_cost_heads SET actual_status = CASE WHEN actual_status = 'NO_COST' THEN 'UNFILLED' ELSE actual_status END, updated_by = v_uid, updated_at = now() WHERE wo_id = p_wo;
    END IF;
    PERFORM public.ga_wo_cost_log(p_wo, 'no_cost', NULL, v_uid, jsonb_build_object('value', v_bool));
  END IF;
  IF p ? 'over_quote_reason' THEN
    v_reason := public.ga_pay_txt(p, 'over_quote_reason', 200, '超過報價的原因');
    UPDATE public.ga_work_order_cost_heads SET over_quote_reason = v_reason, updated_by = v_uid, updated_at = now() WHERE wo_id = p_wo;
    PERFORM public.ga_wo_cost_log(p_wo, 'over_quote_reason', NULL, v_uid, jsonb_build_object('reason', v_reason));
  END IF;
  IF p ? 'warranty_charge' THEN
    IF jsonb_typeof(p -> 'warranty_charge') <> 'boolean' THEN RETURN public.ga_rq_err(400, 'FIELD_TYPE', '「保固內仍收費」格式錯誤'); END IF;
    v_bool := (p ->> 'warranty_charge')::boolean;
    IF v_bool THEN
      IF public.ga_wo_warranty_state(p_wo) <> 'IN' THEN RETURN public.ga_rq_err(409, 'NOT_IN_WARRANTY', '這張工單不是保固內（或無法判斷），不需要勾選「保固內仍收費」'); END IF;
      v_reason := COALESCE(public.ga_pay_txt(p, 'warranty_charge_reason', 200, '仍收費的原因'), h.warranty_charge_reason);
      IF v_reason IS NULL THEN RETURN public.ga_rq_err(400, 'WARRANTY_REASON_REQUIRED', '保固內仍收費必須寫原因'); END IF;
      UPDATE public.ga_work_order_cost_heads SET warranty_charge = true, warranty_charge_reason = v_reason, updated_by = v_uid, updated_at = now() WHERE wo_id = p_wo;
    ELSE
      IF public.ga_wo_warranty_state(p_wo) = 'IN' AND EXISTS (SELECT 1 FROM public.ga_work_order_fees WHERE wo_id = p_wo AND kind = 'ACTUAL') THEN
        RETURN public.ga_rq_err(409, 'WARRANTY_HAS_FEES', '保固內已經有實際金額，請先刪除這些金額再取消「仍收費」');
      END IF;
      v_reason := NULL;
      UPDATE public.ga_work_order_cost_heads SET warranty_charge = false, warranty_charge_reason = NULL, updated_by = v_uid, updated_at = now() WHERE wo_id = p_wo;
    END IF;
    PERFORM public.ga_wo_cost_log(p_wo, 'warranty_charge', NULL, v_uid, jsonb_build_object('value', v_bool, 'reason', v_reason));
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_wo_cost_json(p_wo));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 急迫程度與預計完工日（總務端；門市送單時的急迫程度在需求單建立函式處理）。
CREATE OR REPLACE FUNCTION public.ga_ws_wo_schedule_set(p_wo uuid, p_payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  m public.maintenance_requests%ROWTYPE;
  v_prio text;
  v_reason text;
  v_date date;
  v_new_prio text;
  v_new_reason text;
  v_new_date date;
  v_txt text;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_can_update(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有調整工單急迫程度與預計完工日的權限（需要工單更新或管理權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo FOR UPDATE;
  IF NOT FOUND OR NOT public.ga_wo_can_enter(v_uid) OR NOT public.ga_wo_can_see(v_uid, m.reported_by, m.store_id) THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
  v_new_prio := m.priority; v_new_reason := m.urgent_reason; v_new_date := m.expected_done_date;
  IF p ? 'priority' THEN
    v_prio := lower(btrim(COALESCE(p ->> 'priority', '')));
    IF v_prio NOT IN ('low', 'normal', 'high', 'urgent') THEN RETURN public.ga_rq_err(400, 'PRIORITY_INVALID', '急迫程度只能是低、一般、高或緊急'); END IF;
    v_reason := public.ga_pay_txt(p, 'urgent_reason', 200, '緊急原因');
    IF v_prio = 'urgent' THEN
      v_new_reason := COALESCE(v_reason, m.urgent_reason);
      IF v_new_reason IS NULL THEN RETURN public.ga_rq_err(400, 'URGENT_REASON_REQUIRED', '選「緊急」必須寫一句原因'); END IF;
    END IF;
    v_new_prio := v_prio;
  END IF;
  IF p ? 'expected_done_date' THEN
    v_txt := nullif(btrim(COALESCE(p ->> 'expected_done_date', '')), '');
    IF v_txt IS NULL THEN
      v_new_date := NULL;
    ELSE
      IF v_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN public.ga_rq_err(400, 'DATE_INVALID', '預計完工日格式錯誤（YYYY-MM-DD）'); END IF;
      BEGIN v_date := v_txt::date; EXCEPTION WHEN OTHERS THEN RETURN public.ga_rq_err(400, 'DATE_INVALID', '預計完工日不存在'); END;
      IF m.status = 'UNACCEPTED' THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '工單還沒受理，受理後才能填預計完工日'); END IF;
      IF v_date < (m.reported_at AT TIME ZONE 'Asia/Taipei')::date THEN RETURN public.ga_rq_err(400, 'DATE_INVALID', '預計完工日不能早於提出日'); END IF;
      v_new_date := v_date;
    END IF;
  END IF;
  PERFORM set_config('ga.wo_f_write', 'on', true);
  UPDATE public.maintenance_requests SET priority = v_new_prio, urgent_reason = v_new_reason, expected_done_date = v_new_date,
         priority_changed_by = CASE WHEN v_new_prio IS DISTINCT FROM m.priority THEN v_uid ELSE priority_changed_by END,
         priority_changed_at = CASE WHEN v_new_prio IS DISTINCT FROM m.priority THEN now() ELSE priority_changed_at END
   WHERE id = p_wo;
  PERFORM set_config('ga.wo_f_write', '', true);
  IF v_new_prio IS DISTINCT FROM m.priority THEN PERFORM public.ga_wo_cost_log(p_wo, 'priority_change', NULL, v_uid, jsonb_build_object('from', m.priority, 'to', v_new_prio, 'reason', v_new_reason)); END IF;
  IF v_new_date IS DISTINCT FROM m.expected_done_date THEN PERFORM public.ga_wo_cost_log(p_wo, 'expected_date', NULL, v_uid, jsonb_build_object('from', m.expected_done_date, 'to', v_new_date)); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = p_wo;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', m.id, 'priority', m.priority, 'urgent_reason', m.urgent_reason, 'expected_done_date', m.expected_done_date, 'updated_at', m.updated_at));
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('ga.wo_f_write', '', true);
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- ---------------------------------------------------------------------------------------------------- 13. 轉請款：可請款清單、預覽、建立
-- 費用不能請款的原因（NULL＝可以）；p_except_pr 是正在編輯的請款單（它自己占用的不算）。
CREATE OR REPLACE FUNCTION public.ga_wo_fee_block_reason(p_fee uuid, p_except_pr uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  f public.ga_work_order_fees%ROWTYPE;
  m public.maintenance_requests%ROWTYPE;
  v_no text;
  v_pr text;
BEGIN
  SELECT * INTO f FROM public.ga_work_order_fees WHERE id = p_fee;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'FEE_NOT_FOUND', 'message', '有費用找不到，請重新整理畫面後再試'); END IF;
  SELECT * INTO m FROM public.maintenance_requests WHERE id = f.wo_id;
  v_no := public.ga_wo_no(m.id);
  IF f.kind <> 'ACTUAL' THEN RETURN jsonb_build_object('code', 'FEE_NOT_ACTUAL', 'message', v_no || '：只有「實際金額」可以請款，報價不能請款'); END IF;
  IF m.status <> 'COMPLETED' THEN RETURN jsonb_build_object('code', 'WO_NOT_COMPLETED', 'message', v_no || '：工單還沒完成（門市確認完成或總務強制結案後才可請款）'); END IF;
  IF m.cost_claim_locked THEN RETURN jsonb_build_object('code', 'WO_LEGACY_LOCKED', 'message', v_no || '：上線前已完成的舊工單，只能補金額供統計，不能轉請款'); END IF;
  IF public.ga_wo_over_quote(m.id) AND NULLIF(btrim(COALESCE((SELECT h.over_quote_reason FROM public.ga_work_order_cost_heads h WHERE h.wo_id = m.id), '')), '') IS NULL THEN
    RETURN jsonb_build_object('code', 'OVER_QUOTE_REASON_REQUIRED', 'message', v_no || '：實際金額超過報價，請先在工單填一句原因');
  END IF;
  SELECT q.pr_no INTO v_pr FROM public.ga_payment_request_wo_lines l JOIN public.ga_payment_requests q ON q.id = l.pr_id
   WHERE l.fee_id = f.id AND l.active AND (p_except_pr IS NULL OR l.pr_id <> p_except_pr) LIMIT 1;
  IF v_pr IS NOT NULL THEN RETURN jsonb_build_object('code', 'FEE_CLAIMED', 'message', v_no || '「' || f.item_name || '」已在請款單 ' || v_pr || ' 內，同一筆費用不能重複請款'); END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_wo_claimable_rows(p_ids uuid[], p_vendor uuid, p_store uuid, p_q text, p_limit integer)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.completed_at DESC NULLS LAST, x.wo_no, x.line_no), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('fee_id', fe.id, 'wo_id', m.id, 'wo_no', public.ga_wo_no(m.id), 'title', m.title, 'store_id', m.store_id,
             'store_label', s.store_code || ' ' || COALESCE(nullif(btrim(s.short_name), ''), s.store_name), 'store_closed', NOT COALESCE(s.is_active, true),
             'vendor_id', fe.vendor_id, 'vendor_name', COALESCE(fe.vendor_name, v.name), 'item_name', fe.item_name,
             'amount_untaxed', fe.amount_untaxed, 'tax_amount', fe.tax_amount, 'amount_total', fe.amount_total,
             'completed_at', m.completed_at, 'completion_method', m.completion_method) AS j,
           m.completed_at, public.ga_wo_no(m.id) AS wo_no, fe.line_no
      FROM public.ga_work_order_fees fe
      JOIN public.maintenance_requests m ON m.id = fe.wo_id
      JOIN public.stores s ON s.id = m.store_id
      LEFT JOIN public.ga_vendors v ON v.id = fe.vendor_id
     WHERE fe.kind = 'ACTUAL' AND m.status = 'COMPLETED' AND NOT m.cost_claim_locked
       AND NOT EXISTS (SELECT 1 FROM public.ga_payment_request_wo_lines l WHERE l.fee_id = fe.id AND l.active)
       AND (NOT public.ga_wo_over_quote(m.id) OR NULLIF(btrim(COALESCE((SELECT h.over_quote_reason FROM public.ga_work_order_cost_heads h WHERE h.wo_id = m.id), '')), '') IS NOT NULL)
       AND (p_ids IS NULL OR fe.id = ANY (p_ids))
       AND (p_vendor IS NULL OR fe.vendor_id = p_vendor)
       AND (p_store IS NULL OR m.store_id = p_store)
       AND (p_q IS NULL OR m.title ILIKE p_q ESCAPE '\' OR public.ga_wo_no(m.id) ILIKE p_q ESCAPE '\' OR COALESCE(fe.vendor_name, v.name) ILIKE p_q ESCAPE '\' OR fe.item_name ILIKE p_q ESCAPE '\')
     ORDER BY m.completed_at DESC NULLS LAST, fe.wo_id, fe.line_no
     LIMIT GREATEST(COALESCE(p_limit, 200), 1)) x;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_claimable_list(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_vendor uuid;
  v_store uuid;
  v_q text;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_cost_side(v_uid) OR NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有把工單費用轉成請款單的權限（需要看工單維修金額與請款管理兩個權限）'); END IF;
  IF jsonb_typeof(v_f) <> 'object' THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '篩選條件格式錯誤'); END IF;
  v_vendor := public.ga_pay_uuid(v_f ->> 'vendor_id', '廠商', false);
  v_store := public.ga_pay_uuid(v_f ->> 'store_id', '門市', false);
  v_q := public.ga_pay_txt(v_f, 'q', 100, '搜尋');
  IF v_q IS NOT NULL THEN v_q := '%' || public.ga_po_like_escape(v_q) || '%'; END IF;
  v_rows := public.ga_wo_claimable_rows(NULL, v_vendor, v_store, v_q, 300);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows,
    'legacy_locked_count', (SELECT count(DISTINCT m.id) FROM public.maintenance_requests m JOIN public.ga_work_order_fees fe ON fe.wo_id = m.id AND fe.kind = 'ACTUAL' WHERE m.status = 'COMPLETED' AND m.cost_claim_locked),
    'cost_missing_count', (SELECT count(*) FROM public.maintenance_requests m WHERE m.status = 'COMPLETED' AND NOT m.cost_claim_locked AND public.ga_wo_cost_state(m.id) = 'UNFILLED')));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_payment_preview(p_fee_ids uuid[])
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_ids uuid[];
  v_rows jsonb;
  v_bad jsonb;
  v_id uuid;
  v_cat uuid;
  v_catname text;
  v_groups jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_wo_cost_side(v_uid) OR NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有把工單費用轉成請款單的權限（需要看工單維修金額與請款管理兩個權限）'); END IF;
  SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_ids FROM unnest(COALESCE(p_fee_ids, '{}')) x;
  IF cardinality(v_ids) = 0 THEN RETURN public.ga_rq_err(400, 'FEES_REQUIRED', '請至少選擇一筆工單費用'); END IF;
  IF cardinality(v_ids) > 200 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_FEES', '一次最多 200 筆費用'); END IF;
  v_rows := public.ga_wo_claimable_rows(v_ids, NULL, NULL, NULL, 500);
  IF jsonb_array_length(v_rows) <> cardinality(v_ids) THEN
    FOREACH v_id IN ARRAY v_ids LOOP
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) e WHERE (e ->> 'fee_id')::uuid = v_id) THEN
        v_bad := public.ga_wo_fee_block_reason(v_id, NULL);
        RETURN public.ga_rq_err(409, COALESCE(v_bad ->> 'code', 'FEE_NOT_CLAIMABLE'), COALESCE(v_bad ->> 'message', '有費用不能請款，請重新整理後再選'), jsonb_build_object('fee_id', v_id));
      END IF;
    END LOOP;
  END IF;
  SELECT c.id, c.name INTO v_cat, v_catname FROM public.ga_expense_categories c WHERE c.code = 'REPAIR' AND c.is_active;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('vendor_id', g.vid, 'vendor_name', g.vname, 'buyer_company_id', g.bid, 'buyer_name', c.name, 'buyer_tax_id', c.tax_id,
           'buyer_from_store', g.from_store, 'fee_count', g.n, 'amount_total', g.amt, 'lines', g.lines)
           ORDER BY g.vname, COALESCE(c.is_default, false) DESC, c.sort_order, g.bid), '[]'::jsonb) INTO v_groups
    FROM (SELECT r.vid, max(r.vname) AS vname, r.bid, bool_and(r.from_store) AS from_store, count(*) AS n, sum((r.j ->> 'amount_total')::numeric) AS amt,
                 jsonb_agg(r.j || jsonb_build_object('default_unit_type', 'STORE', 'default_unit_id', r.j -> 'store_id', 'default_unit_label', public.ga_p1c_unit_label('STORE', (r.j ->> 'store_id')::uuid),
                                                     'default_category_id', v_cat, 'default_category_name', v_catname) ORDER BY r.j ->> 'wo_no', (r.j ->> 'fee_id')) AS lines
            FROM (SELECT e AS j, (e ->> 'vendor_id')::uuid AS vid, e ->> 'vendor_name' AS vname,
                         COALESCE(public.ga_ub_store_buyer((e ->> 'store_id')::uuid), public.ga_ib1_buyer_default_id()) AS bid,
                         public.ga_ub_store_buyer((e ->> 'store_id')::uuid) IS NOT NULL AS from_store
                    FROM jsonb_array_elements(v_rows) e) r
           GROUP BY r.vid, r.bid) g
    LEFT JOIN public.ga_buyer_companies c ON c.id = g.bid;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('groups', v_groups, 'fee_count', cardinality(v_ids),
    'amount_total', (SELECT COALESCE(sum((e ->> 'amount_total')::numeric), 0) FROM jsonb_array_elements(v_rows) e)));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 把費用掛到請款單（替換該單全部工單明細）；p_lines 是 [{fee_id, usage_unit_type?, usage_unit_id?, usage_note?, expense_category_id?}]。
CREATE OR REPLACE FUNCTION public.ga_pay_wo_apply_fees(p_pr uuid, p_vendor uuid, p_lines jsonb)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  e jsonb;
  v_ids uuid[] := '{}';
  v_id uuid;
  v_els jsonb := '{}'::jsonb;
  v_found integer;
  v_bad jsonb;
  fe public.ga_work_order_fees%ROWTYPE;
  m public.maintenance_requests%ROWTYPE;
  s jsonb;
  el jsonb;
  v_no integer := 0;
  v_type text; v_uid uuid; v_label text; v_note text; v_cat uuid;
  v_def_cat uuid;
  v_pr text;
  v_old uuid[];
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN PERFORM public.ga_rq_raise(400, 'FEES_REQUIRED', '請至少選擇一筆工單費用'); END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    IF jsonb_typeof(e) <> 'object' THEN PERFORM public.ga_rq_raise(400, 'BAD_PAYLOAD', '明細格式錯誤'); END IF;
    v_id := public.ga_pay_uuid(e ->> 'fee_id', '工單費用', true);
    IF v_id = ANY (v_ids) THEN PERFORM public.ga_rq_raise(400, 'DUPLICATE_FEE', '同一筆費用只能選一次'); END IF;
    v_ids := v_ids || v_id;
    v_els := v_els || jsonb_build_object(v_id::text, e);
  END LOOP;
  IF cardinality(v_ids) = 0 THEN PERFORM public.ga_rq_raise(400, 'FEES_REQUIRED', '請至少選擇一筆工單費用'); END IF;
  IF cardinality(v_ids) > 200 THEN PERFORM public.ga_rq_raise(400, 'TOO_MANY_FEES', '一張請款單最多 200 筆費用'); END IF;
  PERFORM 1 FROM public.ga_work_order_fees WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_found = ROW_COUNT;
  IF v_found <> cardinality(v_ids) THEN PERFORM public.ga_rq_raise(404, 'FEE_NOT_FOUND', '有費用找不到，請重新整理畫面後再試'); END IF;
  PERFORM public.ga_p1c_stash_dims(p_pr);
  SELECT COALESCE(array_agg(l.fee_id), '{}') INTO v_old FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = p_pr;
  SELECT pr_no INTO v_pr FROM public.ga_payment_requests WHERE id = p_pr;
  DELETE FROM public.ga_payment_request_wo_lines WHERE pr_id = p_pr;
  SELECT c.id INTO v_def_cat FROM public.ga_expense_categories c WHERE c.code = 'REPAIR' AND c.is_active;
  FOR fe IN SELECT x.* FROM public.ga_work_order_fees x JOIN public.maintenance_requests mm ON mm.id = x.wo_id WHERE x.id = ANY (v_ids) ORDER BY mm.reported_at, x.wo_id, x.line_no LOOP
    v_bad := public.ga_wo_fee_block_reason(fe.id, p_pr);
    IF v_bad IS NOT NULL THEN PERFORM public.ga_rq_raise(409, v_bad ->> 'code', v_bad ->> 'message', jsonb_build_object('fee_id', fe.id)); END IF;
    IF fe.vendor_id IS DISTINCT FROM p_vendor THEN
      PERFORM public.ga_rq_raise(409, 'FEE_VENDOR_MISMATCH', public.ga_wo_no(fe.wo_id) || '「' || fe.item_name || '」的廠商與這張請款單不同；同一廠商才能合併成一張請款單', jsonb_build_object('fee_id', fe.id));
    END IF;
    SELECT * INTO m FROM public.maintenance_requests WHERE id = fe.wo_id;
    el := v_els -> fe.id::text;
    s := public.ga_p1c_stash_get(p_pr, fe.id::text);
    IF el ? 'usage_unit_type' OR el ? 'usage_unit_id' THEN
      v_type := nullif(upper(btrim(COALESCE(el ->> 'usage_unit_type', ''))), '');
      v_uid := public.ga_pay_uuid(el ->> 'usage_unit_id', '使用單位', false);
      v_label := public.ga_p1c_check_unit(v_type, v_uid);
    ELSIF s IS NOT NULL THEN
      v_type := s ->> 'usage_unit_type'; v_uid := nullif(s ->> 'usage_unit_id', '')::uuid; v_label := s ->> 'usage_unit_label';
    ELSE
      v_type := 'STORE'; v_uid := m.store_id; v_label := public.ga_p1c_unit_label('STORE', m.store_id);
    END IF;
    IF el ? 'usage_note' THEN v_note := public.ga_pay_txt(el, 'usage_note', 40, '使用單位備註');
    ELSIF s IS NOT NULL THEN v_note := nullif(s ->> 'usage_note', ''); ELSE v_note := NULL; END IF;
    IF el ? 'expense_category_id' THEN
      v_cat := public.ga_pay_uuid(el ->> 'expense_category_id', '費用類別', false);
      PERFORM public.ga_p1c_check_category(v_cat);
    ELSIF s IS NOT NULL THEN v_cat := nullif(s ->> 'expense_category_id', '')::uuid;
    ELSE v_cat := v_def_cat; END IF;
    v_no := v_no + 1;
    INSERT INTO public.ga_payment_request_wo_lines (pr_id, line_no, fee_id, claim_untaxed, claim_tax, claim_total, wo_id, wo_no, store_id, vendor_id, item_name,
      usage_unit_type, usage_unit_id, usage_unit_label, usage_note, expense_category_id)
    VALUES (p_pr, v_no, fe.id, fe.amount_untaxed, fe.tax_amount, fe.amount_total, fe.wo_id, public.ga_wo_no(fe.wo_id), m.store_id, fe.vendor_id, fe.item_name,
      v_type, v_uid, v_label, v_note, v_cat);
    -- 事件只在費用集合有差異時才寫：本來就在這張單上的費用重新帶入不再寫 pay_link
    IF NOT (fe.id = ANY (v_old)) THEN
      PERFORM public.ga_wo_cost_log(fe.wo_id, 'pay_link', fe.id, auth.uid(), jsonb_build_object('pr_id', p_pr, 'pr_no', v_pr));
    END IF;
  END LOOP;
  -- 從草稿移除的費用：寫 pay_release
  PERFORM public.ga_wo_cost_log(f.wo_id, 'pay_release', f.id, auth.uid(), jsonb_build_object('pr_id', p_pr, 'pr_no', v_pr))
    FROM public.ga_work_order_fees f WHERE f.id = ANY (v_old) AND NOT (f.id = ANY (v_ids));
  UPDATE public.ga_payment_requests q SET amount_untaxed = t.u, tax_amount = t.x, amount_total = t.u + t.x
    FROM (SELECT COALESCE(sum(claim_untaxed), 0) AS u, COALESCE(sum(claim_tax), 0) AS x FROM public.ga_payment_request_wo_lines WHERE pr_id = p_pr) t WHERE q.id = p_pr;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_pay_wo_json_ext(p_pr uuid, p_detail boolean)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cost boolean := public.ga_wo_cost_side(auth.uid());
  v_out jsonb;
BEGIN
  SELECT jsonb_build_object('line_count', count(*) FILTER (WHERE l.active), 'wo_count', count(DISTINCT l.wo_id) FILTER (WHERE l.active),
      'wo_nos', COALESCE(jsonb_agg(DISTINCT l.wo_no) FILTER (WHERE l.active), '[]'::jsonb), 'wo_lines_masked', NOT v_cost,
      'split_batch_key', (SELECT x.split_batch_key FROM public.ga_payment_requests x WHERE x.id = p_pr),
      'split_siblings', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'pr_no', s.pr_no, 'status', s.status, 'amount_total', s.amount_total,
                                    'buyer_name', COALESCE(s.buyer_title_snapshot, (SELECT c.name FROM public.ga_buyer_companies c WHERE c.id = public.ga_ub_effective_buyer(s.buyer_company_id)))) ORDER BY s.pr_no)
                                    FROM public.ga_payment_requests s WHERE s.split_batch_key IS NOT NULL AND s.split_batch_key = (SELECT x.split_batch_key FROM public.ga_payment_requests x WHERE x.id = p_pr) AND s.id <> p_pr), '[]'::jsonb))
    INTO v_out FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = p_pr;
  IF p_detail AND v_cost THEN
    v_out := v_out || jsonb_build_object('wo_lines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', l.id, 'line_no', l.line_no, 'fee_id', l.fee_id, 'wo_id', l.wo_id, 'wo_no', l.wo_no, 'wo_title', m.title, 'store_id', l.store_id,
          'store_label', (SELECT s.store_code || ' ' || COALESCE(nullif(btrim(s.short_name), ''), s.store_name) FROM public.stores s WHERE s.id = l.store_id),
          'vendor_id', l.vendor_id, 'item_name', l.item_name, 'claim_untaxed', l.claim_untaxed, 'claim_tax', l.claim_tax, 'claim_total', l.claim_total, 'active', l.active,
          'fee_total', fe.amount_total, 'fee_changed', (fe.id IS NULL OR fe.amount_total <> l.claim_total OR fe.amount_untaxed <> l.claim_untaxed OR fe.tax_amount <> l.claim_tax),
          'usage_unit_type', l.usage_unit_type, 'usage_unit_id', l.usage_unit_id, 'usage_unit_label', l.usage_unit_label, 'usage_note', l.usage_note,
          'expense_category_id', l.expense_category_id, 'expense_category_name', (SELECT c.name FROM public.ga_expense_categories c WHERE c.id = l.expense_category_id)) ORDER BY l.line_no)
        FROM public.ga_payment_request_wo_lines l LEFT JOIN public.ga_work_order_fees fe ON fe.id = l.fee_id LEFT JOIN public.maintenance_requests m ON m.id = l.wo_id WHERE l.pr_id = p_pr), '[]'::jsonb));
  END IF;
  RETURN COALESCE(v_out, '{}'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_payment_create(p_payload jsonb, p_key text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_key text := nullif(btrim(COALESCE(p_key, '')), '');
  v_hash text;
  v_exist uuid[];
  v_bad boolean;
  g jsonb;
  v_map jsonb := '{}'::jsonb;
  v_gk text;
  v_vendor uuid;
  v_buyer uuid;
  v_pay date;
  v_notes text;
  v_n integer;
  v_i integer := 0;
  v_gkey text;
  v_snap jsonb;
  q public.ga_payment_requests%ROWTYPE;
  v_created uuid[] := '{}';
  v_reqs jsonb;
  v_groups jsonb;
  kv record;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有建立請款單的權限（需要請款管理權限）'); END IF;
  IF NOT public.ga_wo_cost_side(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有把工單費用轉成請款單的權限（需要看工單維修金額的權限）'); END IF;
  IF v_key IS NULL OR char_length(v_key) > 64 THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  IF jsonb_typeof(p) <> 'object' OR jsonb_typeof(p -> 'groups') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'groups') = 0 THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '請至少選擇一組要請款的工單費用'); END IF;
  IF jsonb_array_length(p -> 'groups') > 20 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_GROUPS', '一次最多 20 組（廠商＋買受人）'); END IF;
  v_hash := md5(p::text);
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_pay_request_create:' || v_key, 0));
  SELECT array_agg(x.id ORDER BY x.created_at, x.pr_no), bool_or(x.payload_hash IS DISTINCT FROM v_hash OR x.created_by IS DISTINCT FROM v_uid) INTO v_exist, v_bad
    FROM public.ga_payment_requests x WHERE x.idempotency_key = v_key OR x.split_batch_key = v_key;
  IF v_exist IS NOT NULL THEN
    IF v_bad THEN RETURN public.ga_rq_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一張不同內容的請款單使用，請重新整理畫面後再送出'); END IF;
    SELECT COALESCE(jsonb_agg(public.ga_pay_request_json(t.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true) ORDER BY t.ord), '[]'::jsonb) INTO v_reqs FROM unnest(v_exist) WITH ORDINALITY AS t(id, ord);
    RETURN jsonb_build_object('ok', true, 'status', 200, 'replay', true, 'data', jsonb_build_object('count', cardinality(v_exist), 'requests', v_reqs));
  END IF;
  -- 同廠商＋同買受人合併成一組（使用者在預覽手動改買受人後，可能讓兩組變成同一組）
  FOR g IN SELECT value FROM jsonb_array_elements(p -> 'groups') LOOP
    IF jsonb_typeof(g) <> 'object' OR jsonb_typeof(g -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(g -> 'lines') = 0 THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '每一組都要有工單費用明細'); END IF;
    v_vendor := public.ga_pay_uuid(g ->> 'vendor_id', '廠商', true);
    v_buyer := COALESCE(public.ga_pay_uuid(g ->> 'buyer_company_id', '買受人公司', false), public.ga_ib1_buyer_default_id());
    IF v_buyer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_buyer_companies c WHERE c.id = v_buyer AND c.is_active) THEN RETURN public.ga_rq_err(404, 'BUYER_NOT_FOUND', '找不到這家買受人公司，或已停用'); END IF;
    v_gk := v_vendor::text || '|' || COALESCE(v_buyer::text, 'none');
    IF v_map ? v_gk THEN
      v_map := jsonb_set(v_map, ARRAY[v_gk, 'lines'], (v_map -> v_gk -> 'lines') || (g -> 'lines'));
    ELSE
      v_map := v_map || jsonb_build_object(v_gk, jsonb_build_object('vendor_id', v_vendor, 'buyer_company_id', v_buyer, 'lines', g -> 'lines',
        'expected_pay_date', g ->> 'expected_pay_date', 'notes', g ->> 'notes'));
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM jsonb_object_keys(v_map);
  -- 鎖順序：請款單號（ga_next_pr_no 的 advisory lock）→ 費用（依 id）
  PERFORM public.ga_next_pr_no();
  FOR kv IN SELECT key, value FROM jsonb_each(v_map) ORDER BY key LOOP
    v_i := v_i + 1;
    v_vendor := (kv.value ->> 'vendor_id')::uuid;
    v_buyer := nullif(kv.value ->> 'buyer_company_id', '')::uuid;
    v_snap := public.ga_pay_vendor_snapshot(v_vendor);
    IF v_snap IS NULL THEN RETURN public.ga_rq_err(404, 'VENDOR_NOT_FOUND', '找不到這個廠商'); END IF;
    v_pay := public.ga_pay_date(kv.value ->> 'expected_pay_date', '預計付款日');
    v_notes := public.ga_pay_txt(kv.value, 'notes', 500, '備註');
    v_gkey := CASE WHEN v_n = 1 THEN v_key ELSE v_key || '#' || substr(md5(kv.key), 1, 8) END;
    INSERT INTO public.ga_payment_requests (pr_no, vendor_id, vendor_name_snapshot, vendor_tax_id_snapshot, bank_snapshot, status, expected_pay_date, notes, idempotency_key, payload_hash, created_by, updated_by,
      source, bill_month, auto_mark_paid, buyer_company_id, split_batch_key)
    VALUES (public.ga_next_pr_no(), v_vendor, v_snap ->> 'name', v_snap ->> 'tax_id', v_snap -> 'bank', 'DRAFT', v_pay, v_notes, v_gkey, v_hash, v_uid, v_uid,
      'WORK_ORDER', NULL, false, v_buyer, v_key) RETURNING * INTO q;
    PERFORM public.ga_ib1_pay_set_buyer(q.id, '{}'::jsonb);
    PERFORM public.ga_pay_wo_apply_fees(q.id, v_vendor, kv.value -> 'lines');
    SELECT * INTO q FROM public.ga_payment_requests WHERE id = q.id;
    PERFORM public.ga_pay_event(q.id, 'create', NULL, 'DRAFT', v_uid, NULL, q.amount_total,
      jsonb_build_object('source', 'WORK_ORDER', 'line_count', (SELECT count(*) FROM public.ga_payment_request_wo_lines WHERE pr_id = q.id),
                         'split', jsonb_build_object('batch_key', v_key, 'index', v_i, 'count', v_n, 'buyer_company_id', v_buyer)), NULL);
    v_created := v_created || q.id;
  END LOOP;
  SELECT COALESCE(jsonb_agg(public.ga_pay_request_json(t.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true) ORDER BY t.ord), '[]'::jsonb) INTO v_reqs FROM unnest(v_created) WITH ORDINALITY AS t(id, ord);
  RETURN jsonb_build_object('ok', true, 'status', 201, 'replay', false, 'data', jsonb_build_object('count', cardinality(v_created), 'requests', v_reqs));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 草稿或退回補件的工單請款單修改：換費用（lines）、重新帶入（refresh）、補選使用單位與費用類別（dims）、備註與預計付款日、買受人。
CREATE OR REPLACE FUNCTION public.ga_ws_pay_wo_update(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  q public.ga_payment_requests%ROWTYPE;
  v_pay date;
  v_notes text;
  v_lines jsonb;
  v_replaced boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有修改請款單的權限（需要請款管理權限）'); END IF;
  IF NOT public.ga_wo_cost_side(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有修改工單維修費請款單的權限（需要看工單維修金額的權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再儲存'); END IF;
  SELECT * INTO q FROM public.ga_payment_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張請款單'); END IF;
  IF q.source <> 'WORK_ORDER' THEN RETURN public.ga_rq_err(409, 'SOURCE_MISMATCH', '這張不是工單維修費請款單'); END IF;
  IF q.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這張請款單剛被其他人修改，請重新載入後再儲存'); END IF;
  IF q.status NOT IN ('DRAFT', 'RETURNED') THEN
    RETURN public.ga_rq_err(409, 'INVALID_STATE', CASE q.status WHEN 'PENDING_SIGN' THEN '這張請款單已送簽，要修改請先退回補件' WHEN 'SENT_TO_FINANCE' THEN '這張請款單已送財會，要修改請先退回補件' WHEN 'PAID' THEN '這張請款單已付款，內容鎖定，只能加備註或作廢' ELSE '這張請款單已作廢，不能修改' END, jsonb_build_object('current_status', q.status));
  END IF;
  v_pay := CASE WHEN p ? 'expected_pay_date' THEN public.ga_pay_date(p ->> 'expected_pay_date', '預計付款日') ELSE q.expected_pay_date END;
  v_notes := CASE WHEN p ? 'notes' THEN public.ga_pay_txt(p, 'notes', 500, '備註') ELSE q.notes END;
  IF p ? 'lines' THEN
    v_lines := p -> 'lines';
  ELSIF COALESCE((p ->> 'refresh')::boolean, false) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('fee_id', l.fee_id) ORDER BY l.line_no), '[]'::jsonb) INTO v_lines FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = q.id AND l.active;
  END IF;
  IF v_lines IS NOT NULL THEN
    PERFORM public.ga_pay_wo_apply_fees(q.id, q.vendor_id, v_lines);
    v_replaced := true;
  END IF;
  IF p ? 'dims' THEN PERFORM public.ga_p1c_apply_dims(q.id, p -> 'dims', false); END IF;
  PERFORM public.ga_ib1_pay_set_buyer(q.id, p);
  UPDATE public.ga_payment_requests SET expected_pay_date = v_pay, notes = v_notes, updated_by = v_uid, updated_at = clock_timestamp() WHERE id = q.id RETURNING * INTO q;
  PERFORM public.ga_pay_event(q.id, 'update', q.status, q.status, v_uid, NULL, q.amount_total, jsonb_build_object('lines_replaced', v_replaced), NULL);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_pay_request_json(q.id, public.ga_pay_can_vendor(v_uid), public.ga_po_can_view(v_uid), true));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- ---------------------------------------------------------------------------------------------------- 14. 執行授權：只有對外的 ga_ws_* 函式給 authenticated；內部函式（含會回金額的）一律不給 anon／authenticated
DO $gr$
DECLARE
  r record;
  v_rpc text[] := ARRAY['ga_ws_wo_fee_list', 'ga_ws_wo_fee_save', 'ga_ws_wo_fee_delete', 'ga_ws_wo_cost_set', 'ga_ws_wo_cost_backfill', 'ga_ws_wo_schedule_set',
                        'ga_ws_wo_claimable_list', 'ga_ws_wo_payment_preview', 'ga_ws_wo_payment_create', 'ga_ws_pay_wo_update'];
  v_internal text[] := ARRAY['ga_wo_cost_side', 'ga_wo_cost_manage', 'ga_wo_warranty_state', 'ga_wo_warranty_label', 'ga_wo_cost_state', 'ga_wo_over_quote', 'ga_wo_pay_light',
                             'ga_wo_claim_block_reason', 'ga_wo_cost_log', 'ga_wo_cost_recalc', 'ga_wo_cost_json', 'ga_wo_num', 'ga_wo_fee_save_core', 'ga_wo_fee_block_reason', 'ga_wo_claimable_rows',
                             'ga_pay_wo_apply_fees', 'ga_pay_wo_json_ext', 'ga_wo_f_guard', 'ga_wo_cost_events_immutable', 'ga_wo_fee_lock_check', 'ga_pay_wo_lines_guard', 'ga_pay_wo_guard',
                             'ga_pay_wo_submit_check', 'ga_pay_wo_sync'];
BEGIN
  FOR r IN SELECT p.oid, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_rpc || v_internal) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.oid::regprocedure);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.oid::regprocedure);
    IF r.proname = ANY (v_rpc) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.oid::regprocedure); END IF;
  END LOOP;
END $gr$;

COMMIT;
