-- 總務整併第二批 M3「需求單選卡出庫」（DEV；對應正式區補丁 114_ga_b2_req_card_issue.sql；套用腳本 scripts/apply-workspace-ga-b2-req-card-issue-dev.cjs，加 --rollback 還原；還原檔 20261207120000_ga_b2_req_card_issue.rollback.sql；計畫 ga-consolidation-batch2-plan.md 第 2.2 節 M3；使用者定稿 D14、D16）。
-- 白話：
--   1. 新表 ga_card_issues（出庫單，單號 CIS-YYYYMMDD-NNN，台北日）、ga_card_issue_items（單上每張卡的卡號、財產編號、序號、來源位置快照）；唯讀權限＝料件處理查看／管理，或該門市成員。只寫入由 ga_ws_req_card_issue 做。
--   2. ga_ws_req_card_issue(需求單, 卡 id 陣列, 替代原因, 備註, 防重複識別碼)：一次最多 200 張，同一交易內把卡轉到需求單門市（store_id＝需求單門市、清掉倉庫位置、狀態 IN_STOCK -> ACTIVE、卡號與財產編號不變、source_request_id＝需求單），建出庫單、寫 CARD_ISSUED 事件、沿用 ga_part_fulfillment_documents（document_type=STOCK_ISSUE，document_id＝出庫單 id、document_no＝出庫單號），所以 ga_ful_recompute 與 TS request-rules 不用改。
--      檢查：權限同數量出庫；需求單要是庫存出庫分流且已受理或進行中；卡必須是倉庫裡的 IN_STOCK、沒有進行中的設備轉移單或報廢單、品類要求序號就必須已填；卡品號和需求單不同要填替代原因；不可超過剩餘需求量；同一防重複識別碼重送回原單（idempotent_replay）。
--   3. ga_ws_req_issuable_cards(需求單, 品號, 位置, 上限)：列出可選的卡（最舊的在前，附卡號、財產編號、序號、入庫日、含稅單價、貼標狀態、能不能出與被擋原因）。ga_ws_req_issue_pools(需求單, 品號)：回傳卡池與數量庫存池（各位置可出幾張、各位置帳面數量）、剩餘需求量、card_only 旗標，給出庫畫面兩個分頁用。
--   4. ga_ws_req_stock_issue 加守衛：01、02、06、07 的卡品號回 409 USE_CARD_ISSUE（請改用選卡出庫）；03、04、05 維持可數量出庫。ga_ws_wo_issue_part（工單領料）遇卡品號回 409 USE_CARD_TRANSFER（請改用設備轉移單；工單領卡第三批才支援）。重送舊流水（replay）不擋。
--   5. 輔助函式：ga_part_is_card_only(品號)（品類管理分類是 01、02、06、07）、ga_next_card_issue_no()（只有 service_role／資料庫內部可呼叫）。
-- 不新增權限碼、不改 ga_ful_recompute、不改 TS。
-- 守衛：被替換的函式本文 md5 必須是前一版或本版，否則整支中止、不改任何東西；先備份在 ga_m7m8_function_backups（鍵 ga_b2:<簽章>）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：需要已套用 112（IN_STOCK、CARD_ISSUED 事件類型）與 113（入庫建卡）。
DO $pre$
BEGIN
  IF to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NULL OR to_regclass('public.ga_card_no_seq') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 112、113（ga_b2_foundation、ga_b2_card_from_part）';
  END IF;
  IF position('CARD_ISSUED' IN pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'ga_asset_events_event_type_check' AND conrelid = 'public.ga_asset_events'::regclass))) = 0 THEN
    RAISE EXCEPTION 'Missing prerequisite: 事件類型還不允許 CARD_ISSUED（112）';
  END IF;
  IF to_regprocedure('public.ga_scrap_equipment_problem(uuid,uuid)') IS NULL OR to_regprocedure('public.ga_ful_recompute(uuid)') IS NULL OR to_regprocedure('public.ga_rq_is_store_member(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 報廢檢查、履行重算或門市成員函式不存在';
  END IF;
END $pre$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」或「本版」，否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE v text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_req_stock_issue(uuid,uuid,uuid,numeric,text,text,text,text,text)');
  IF v IS NULL OR v NOT IN ('398f5f8d27af744a3c6cc030ad7d1f98', '2b8d7aa438df2761c49b36867969febf') THEN RAISE EXCEPTION 'ga_ws_req_stock_issue 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_wo_issue_part(uuid,uuid,uuid,numeric,text,text,text,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('b8d25b6c6634ffe22e795b6d52f835d3', 'c658c590cf0e43219c7e5bfa3ac15d87') THEN RAISE EXCEPTION 'ga_ws_wo_issue_part 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $guard$;

-- 備份前一版函式定義（只在現行是前一版時備份；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_req_stock_issue(uuid,uuid,uuid,numeric,text,text,text,text,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_req_stock_issue(uuid,uuid,uuid,numeric,text,text,text,text,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('398f5f8d27af744a3c6cc030ad7d1f98')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_ws_wo_issue_part(uuid,uuid,uuid,numeric,text,text,text,text,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_wo_issue_part(uuid,uuid,uuid,numeric,text,text,text,text,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('b8d25b6c6634ffe22e795b6d52f835d3')
ON CONFLICT (name) DO NOTHING;

-- ===================================================================== 1. 出庫單表：ga_card_issues（一次出庫一張單，單號 CIS-YYYYMMDD-NNN）、ga_card_issue_items（單上每張卡一列，留卡號、財產編號、來源位置快照）
CREATE TABLE IF NOT EXISTS public.ga_card_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_no text NOT NULL UNIQUE,
  request_id uuid NOT NULL REFERENCES public.ga_service_requests(id),
  fulfillment_id uuid REFERENCES public.ga_part_fulfillments(id),
  store_id uuid NOT NULL REFERENCES public.stores(id),
  issued_count integer NOT NULL CHECK (issued_count > 0),
  substitute_reason text,
  notes text,
  idempotency_key text NOT NULL,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ga_card_issues_request_key UNIQUE (request_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_ga_card_issues_request ON public.ga_card_issues (request_id);
CREATE INDEX IF NOT EXISTS idx_ga_card_issues_store ON public.ga_card_issues (store_id);
COMMENT ON TABLE public.ga_card_issues IS '需求單選卡出庫單：把倉庫裡的設備卡（IN_STOCK）轉到需求單門市（ACTIVE）；出庫單號 CIS-YYYYMMDD-NNN，可列印簽收';

CREATE TABLE IF NOT EXISTS public.ga_card_issue_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid NOT NULL REFERENCES public.ga_card_issues(id),
  equipment_id uuid NOT NULL REFERENCES public.ga_equipment(id),
  asset_code text,
  property_no text,
  serial_number text,
  part_id uuid REFERENCES public.ga_parts(id),
  part_name text,
  from_location_id uuid REFERENCES public.ga_inventory_locations(id),
  from_place text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ga_card_issue_items UNIQUE (issue_id, equipment_id)
);
CREATE INDEX IF NOT EXISTS idx_ga_card_issue_items_equipment ON public.ga_card_issue_items (equipment_id);

ALTER TABLE public.ga_card_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_card_issue_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ga_card_issues_read ON public.ga_card_issues;
CREATE POLICY ga_card_issues_read ON public.ga_card_issues FOR SELECT USING (
  public.current_user_has_permission('general_affairs.part_fulfillment.view') OR public.current_user_has_permission('general_affairs.part_fulfillment.manage')
  OR EXISTS (SELECT 1 FROM public.store_managers sm WHERE sm.store_id = ga_card_issues.store_id AND sm.user_id = auth.uid())
);
DROP POLICY IF EXISTS ga_card_issue_items_read ON public.ga_card_issue_items;
CREATE POLICY ga_card_issue_items_read ON public.ga_card_issue_items FOR SELECT USING (
  EXISTS (SELECT 1 FROM public.ga_card_issues i WHERE i.id = issue_id AND (
    public.current_user_has_permission('general_affairs.part_fulfillment.view') OR public.current_user_has_permission('general_affairs.part_fulfillment.manage')
    OR EXISTS (SELECT 1 FROM public.store_managers sm WHERE sm.store_id = i.store_id AND sm.user_id = auth.uid())))
);
REVOKE ALL ON public.ga_card_issues FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.ga_card_issue_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_card_issues TO authenticated;
GRANT SELECT ON public.ga_card_issue_items TO authenticated;

-- ===================================================================== 2. 新函式
CREATE OR REPLACE FUNCTION public.ga_next_card_issue_no()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_day text := to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD');
  v_prefix text := 'CIS-' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-';
  v_seq integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_next_card_issue_no:' || v_day, 0));
  SELECT COALESCE(max(substring(issue_no FROM '^CIS-[0-9]{8}-([0-9]+)$')::integer), 0) + 1 INTO v_seq FROM public.ga_card_issues WHERE issue_no LIKE v_prefix || '%';
  RETURN v_prefix || CASE WHEN v_seq < 1000 THEN lpad(v_seq::text, 3, '0') ELSE v_seq::text END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_part_is_card_only(p_part_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.ga_parts p JOIN public.ga_item_categories c ON c.id = p.item_category_id
                  WHERE p.id = p_part_id AND c.mgmt_code IN ('01', '02', '06', '07'))
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_req_issuable_cards(p_id uuid, p_part_id uuid DEFAULT NULL::uuid, p_location_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_req public.ga_service_requests%ROWTYPE;
  v_part public.ga_parts%ROWTYPE;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000);
  v_cards jsonb;
  v_total integer;
  v_avail integer;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.part_fulfillment.manage') THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有料件處理管理權限'); END IF;
  SELECT * INTO v_req FROM public.ga_service_requests WHERE id = p_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到需求單'); END IF;
  IF COALESCE(v_req.resource_type, '') <> 'PART' OR v_req.part_id IS NULL THEN RETURN public.ga_rq_err(422, 'NOT_PART_STOCK', '只有料件需求可以走庫存出庫'); END IF;
  SELECT * INTO v_part FROM public.ga_parts WHERE id = COALESCE(p_part_id, v_req.part_id) AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'PART_NOT_FOUND', '找不到料件'); END IF;
  WITH base AS (
    SELECT e.id, e.asset_code, e.property_no, e.serial_number, e.onboarding_status, e.acquisition_amount_gross, e.inventory_location_id, l.name AS location_name,
           COALESCE(e.purchased_at, (e.created_at AT TIME ZONE 'Asia/Taipei')::date) AS in_date,
           (SELECT t.transfer_no FROM public.ga_asset_transfers t WHERE t.asset_type = 'EQUIPMENT' AND t.asset_id = e.id AND t.status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') LIMIT 1) AS open_transfer_no,
           (SELECT s.scrap_no FROM public.ga_equipment_scrap_orders s WHERE s.equipment_id = e.id AND s.status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL') LIMIT 1) AS open_scrap_no,
           (COALESCE(c.requires_serial_number, false) AND e.serial_number IS NULL) AS serial_missing
      FROM public.ga_equipment e
      LEFT JOIN public.ga_inventory_locations l ON l.id = e.inventory_location_id
      LEFT JOIN public.ga_item_categories c ON c.id = v_part.item_category_id
     WHERE e.deleted_at IS NULL AND e.status = 'IN_STOCK' AND e.store_id IS NULL AND e.inventory_location_id IS NOT NULL
       AND e.part_id = v_part.id AND (p_location_id IS NULL OR e.inventory_location_id = p_location_id)
  ), shaped AS (
    SELECT b.*, CASE WHEN b.open_transfer_no IS NOT NULL THEN '有進行中的設備轉移單 ' || b.open_transfer_no
                     WHEN b.open_scrap_no IS NOT NULL THEN '有進行中的報廢單 ' || b.open_scrap_no
                     WHEN b.serial_missing THEN '品類要求序號，請先補填序號再出庫' END AS blocked_reason
      FROM base b
  ), ordered AS (
    SELECT s.*, row_number() OVER (ORDER BY s.in_date, s.asset_code) AS rn FROM shaped s
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'asset_code', o.asset_code, 'property_no', o.property_no, 'serial_number', o.serial_number,
           'in_date', o.in_date, 'price_gross', o.acquisition_amount_gross, 'location_id', o.inventory_location_id, 'location_name', o.location_name,
           'label_status', o.onboarding_status, 'can_issue', o.blocked_reason IS NULL, 'blocked_reason', o.blocked_reason) ORDER BY o.rn) FILTER (WHERE o.rn <= v_limit), '[]'::jsonb),
         count(*), count(*) FILTER (WHERE o.blocked_reason IS NULL)
    INTO v_cards, v_total, v_avail FROM ordered o;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('request_id', p_id, 'requested_part_id', v_req.part_id,
    'part', jsonb_build_object('id', v_part.id, 'name', v_part.name, 'part_code', v_part.part_code, 'is_substitute', v_part.id <> v_req.part_id),
    'location_id', p_location_id, 'total', v_total, 'available', v_avail, 'truncated', v_total > v_limit, 'cards', v_cards));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_req_issue_pools(p_id uuid, p_part_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_req public.ga_service_requests%ROWTYPE;
  v_part public.ga_parts%ROWTYPE;
  v_ful_id uuid;
  v_committed numeric;
  v_remaining numeric;
  v_card_only boolean;
  v_card_pools jsonb;
  v_qty_pools jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.part_fulfillment.manage') THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有料件處理管理權限'); END IF;
  SELECT * INTO v_req FROM public.ga_service_requests WHERE id = p_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到需求單'); END IF;
  IF COALESCE(v_req.resource_type, '') <> 'PART' OR v_req.part_id IS NULL THEN RETURN public.ga_rq_err(422, 'NOT_PART_STOCK', '只有料件需求可以走庫存出庫'); END IF;
  SELECT * INTO v_part FROM public.ga_parts WHERE id = COALESCE(p_part_id, v_req.part_id) AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'PART_NOT_FOUND', '找不到料件'); END IF;
  v_card_only := public.ga_part_is_card_only(v_part.id);
  SELECT id INTO v_ful_id FROM public.ga_part_fulfillments WHERE request_id = p_id AND deleted_at IS NULL;
  IF v_req.desired_quantity IS NOT NULL THEN
    SELECT COALESCE(sum(d.quantity), 0) INTO v_committed FROM public.ga_part_fulfillment_documents d
     WHERE d.fulfillment_id = v_ful_id AND d.voided_at IS NULL AND COALESCE(d.status, '') <> 'CANCELED' AND d.document_type IN ('STOCK_ISSUE', 'TRANSFER');
    v_remaining := GREATEST(0, v_req.desired_quantity - COALESCE(v_committed, 0));
  END IF;
  -- 卡：每個位置有幾張可出、幾張被擋（有進行中的轉移單或報廢單、缺序號）。
  SELECT COALESCE(jsonb_agg(jsonb_build_object('location_id', x.loc_id, 'location_name', x.loc_name, 'available', x.available, 'blocked', x.blocked) ORDER BY x.loc_name), '[]'::jsonb)
    INTO v_card_pools
    FROM (SELECT e.inventory_location_id AS loc_id, l.name AS loc_name,
                 count(*) FILTER (WHERE blk.reason IS NULL) AS available, count(*) FILTER (WHERE blk.reason IS NOT NULL) AS blocked
            FROM public.ga_equipment e
            JOIN public.ga_inventory_locations l ON l.id = e.inventory_location_id
            LEFT JOIN public.ga_item_categories c ON c.id = v_part.item_category_id
            CROSS JOIN LATERAL (SELECT CASE
                WHEN EXISTS (SELECT 1 FROM public.ga_asset_transfers t WHERE t.asset_type = 'EQUIPMENT' AND t.asset_id = e.id AND t.status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN 'TRANSFER'
                WHEN EXISTS (SELECT 1 FROM public.ga_equipment_scrap_orders s WHERE s.equipment_id = e.id AND s.status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL')) THEN 'SCRAP'
                WHEN COALESCE(c.requires_serial_number, false) AND e.serial_number IS NULL THEN 'SERIAL' END AS reason) blk
           WHERE e.deleted_at IS NULL AND e.status = 'IN_STOCK' AND e.store_id IS NULL AND e.inventory_location_id IS NOT NULL AND e.part_id = v_part.id
           GROUP BY e.inventory_location_id, l.name) x;
  -- 數量庫存（沿用數量出庫的來源）：位置別的帳面數量。
  SELECT COALESCE(jsonb_agg(jsonb_build_object('location_id', b.location_id, 'location_name', l.name, 'quantity_base', b.quantity_base) ORDER BY l.name), '[]'::jsonb)
    INTO v_qty_pools
    FROM public.ga_inventory_balances b JOIN public.ga_inventory_locations l ON l.id = b.location_id
   WHERE b.part_id = v_part.id AND b.quantity_base > 0 AND l.deleted_at IS NULL;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('request_id', p_id, 'requested_part_id', v_req.part_id,
    'part', jsonb_build_object('id', v_part.id, 'name', v_part.name, 'part_code', v_part.part_code, 'base_unit', v_part.base_unit, 'is_substitute', v_part.id <> v_req.part_id),
    'card_only', v_card_only, 'requested_quantity', v_req.desired_quantity, 'requested_unit', v_req.desired_unit, 'remaining', v_remaining,
    'card_pools', v_card_pools, 'qty_pools', CASE WHEN v_card_only THEN '[]'::jsonb ELSE v_qty_pools END));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_req_card_issue(p_id uuid, p_equipment_ids jsonb, p_substitute_reason text, p_notes text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_req public.ga_service_requests%ROWTYPE;
  v_req_part public.ga_parts%ROWTYPE;
  v_ful public.ga_part_fulfillments%ROWTYPE;
  v_issue public.ga_card_issues%ROWTYPE;
  v_ids uuid[];
  v_n integer;
  v_found integer;
  v_sub text := ga_normalize_optional_text(p_substitute_reason);
  v_notes text := ga_normalize_optional_text(p_notes);
  v_key text := ga_normalize_optional_text(p_key);
  v_committed numeric;
  v_remaining numeric;
  v_in_req_unit numeric := 0;
  v_issued numeric;
  v_old_status text;
  v_store_name text;
  v_problem text;
  v_cards jsonb;
  v_replay boolean := false;
  c record;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.part_fulfillment.manage') THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有料件處理管理權限'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.inventory_transaction.manage') THEN RETURN public.ga_rq_err(403, 'TRANSACTION_PERMISSION_REQUIRED', '沒有庫存交易管理權限'); END IF;
  IF NOT (has_permission(v_uid, 'general_affairs.part.view') OR has_permission(v_uid, 'general_affairs.part.manage')) THEN RETURN public.ga_rq_err(403, 'PART_VIEW_REQUIRED', '缺少料件查看權限，無法建立需求單出庫'); END IF;
  IF v_key IS NULL THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  IF v_notes IS NOT NULL AND char_length(v_notes) > 500 THEN RETURN public.ga_rq_err(400, 'NOTES_TOO_LONG', '備註不可超過 500 字'); END IF;
  IF p_equipment_ids IS NULL OR jsonb_typeof(p_equipment_ids) <> 'array' OR jsonb_array_length(p_equipment_ids) = 0 THEN RETURN public.ga_rq_err(400, 'CARDS_REQUIRED', '請選擇要出庫的設備卡'); END IF;
  IF jsonb_array_length(p_equipment_ids) > 200 THEN RETURN public.ga_rq_err(400, 'TOO_MANY_CARDS', '一次最多出庫 200 張卡，請分次處理'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_equipment_ids) e
              WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RETURN public.ga_rq_err(400, 'CARDS_INVALID', '設備卡識別碼格式錯誤');
  END IF;
  SELECT array_agg(DISTINCT (e #>> '{}')::uuid) INTO v_ids FROM jsonb_array_elements(p_equipment_ids) e;
  v_n := COALESCE(cardinality(v_ids), 0);
  IF v_n <> jsonb_array_length(p_equipment_ids) THEN RETURN public.ga_rq_err(400, 'CARDS_DUPLICATED', '選到重複的設備卡，請重新選擇'); END IF;
  BEGIN
    SELECT * INTO v_req FROM public.ga_service_requests WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到需求單'); END IF;
    -- 同一個防重複識別重送：不看目前狀態，直接回原出庫單。
    SELECT * INTO v_issue FROM public.ga_card_issues WHERE request_id = p_id AND idempotency_key = v_key;
    v_replay := FOUND;
    IF NOT v_replay THEN
      IF v_req.intake_route IS DISTINCT FROM 'STOCK_ISSUE' THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '此需求單尚未分流為庫存出庫，請先受理並選擇庫存出庫'); END IF;
      IF v_req.main_status NOT IN ('ACCEPTED', 'IN_PROGRESS') THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '此需求單狀態目前不可執行庫存出庫'); END IF;
      IF COALESCE(v_req.resource_type, '') <> 'PART' OR v_req.part_id IS NULL THEN RETURN public.ga_rq_err(422, 'NOT_PART_STOCK', '只有料件需求可以走庫存出庫'); END IF;
      IF v_req.store_id IS NULL OR NOT public.ga_is_store_active(v_req.store_id) THEN RETURN public.ga_rq_err(409, 'STORE_INACTIVE', '需求單的門市已停用，不能出庫'); END IF;
      SELECT * INTO v_req_part FROM public.ga_parts WHERE id = v_req.part_id;
      -- 先鎖住這幾張卡（依 id 排序避免死結），再逐張檢查。
      SELECT count(*) INTO v_found FROM (SELECT id FROM public.ga_equipment WHERE id = ANY(v_ids) ORDER BY id FOR UPDATE) s;
      IF v_found <> v_n THEN RETURN public.ga_rq_err(404, 'CARD_NOT_FOUND', '有設備卡找不到，請重新整理畫面後再選'); END IF;
      FOR c IN SELECT e.id, e.asset_code, e.status, e.store_id, e.inventory_location_id, e.deleted_at, e.part_id, e.serial_number,
                      COALESCE(cat.requires_serial_number, false) AS req_serial
                 FROM public.ga_equipment e LEFT JOIN public.ga_parts p ON p.id = e.part_id LEFT JOIN public.ga_item_categories cat ON cat.id = p.item_category_id
                WHERE e.id = ANY(v_ids) ORDER BY e.asset_code
      LOOP
        IF c.deleted_at IS NOT NULL OR c.status <> 'IN_STOCK' OR c.store_id IS NOT NULL OR c.inventory_location_id IS NULL THEN
          RETURN public.ga_rq_err(409, 'CARD_NOT_IN_STOCK', '設備卡 ' || COALESCE(c.asset_code, '') || ' 已不在倉庫（狀態或位置剛被改變），請重新整理畫面後再選', jsonb_build_object('equipment_id', c.id));
        END IF;
        IF c.part_id IS NULL THEN RETURN public.ga_rq_err(422, 'CARD_NO_PART', '設備卡 ' || COALESCE(c.asset_code, '') || ' 沒有品號，不能出庫', jsonb_build_object('equipment_id', c.id)); END IF;
        v_problem := public.ga_scrap_equipment_problem(c.id);
        IF v_problem IS NOT NULL THEN RETURN public.ga_rq_err(409, 'CARD_BLOCKED', '設備卡 ' || COALESCE(c.asset_code, '') || '：' || v_problem, jsonb_build_object('equipment_id', c.id)); END IF;
        IF c.req_serial AND c.serial_number IS NULL THEN
          RETURN public.ga_rq_err(422, 'SERIAL_REQUIRED', '設備卡 ' || COALESCE(c.asset_code, '') || ' 的品類要求序號，請先補填序號再出庫', jsonb_build_object('equipment_id', c.id));
        END IF;
        IF c.part_id <> v_req.part_id AND v_sub IS NULL THEN
          RETURN public.ga_rq_err(422, 'SUBSTITUTE_REASON_REQUIRED', '出庫的設備卡品號和需求單的料件不同；若是替代品請填寫替代原因', jsonb_build_object('requested_part_id', v_req.part_id, 'equipment_id', c.id));
        END IF;
        -- 需求單的單位若是採購單位（例：盒），同品號的卡一張＝一個基本單位，換算成需求單單位；替代品不換算。
        IF c.part_id = v_req.part_id AND v_req.desired_unit IS NOT NULL AND v_req_part.purchase_unit IS NOT NULL AND v_req.desired_unit = v_req_part.purchase_unit
           AND v_req.desired_unit <> v_req_part.base_unit AND COALESCE(v_req_part.purchase_to_base_rate, 0) > 0 THEN
          v_in_req_unit := v_in_req_unit + 1 / v_req_part.purchase_to_base_rate;
        ELSE
          v_in_req_unit := v_in_req_unit + 1;
        END IF;
      END LOOP;
      SELECT * INTO v_ful FROM public.ga_part_fulfillments WHERE request_id = p_id AND deleted_at IS NULL FOR UPDATE;
      IF v_req.desired_quantity IS NOT NULL THEN
        SELECT COALESCE(sum(d.quantity), 0) INTO v_committed FROM public.ga_part_fulfillment_documents d
         WHERE d.fulfillment_id = v_ful.id AND d.voided_at IS NULL AND COALESCE(d.status, '') <> 'CANCELED' AND d.document_type IN ('STOCK_ISSUE', 'TRANSFER');
        v_remaining := GREATEST(0, v_req.desired_quantity - COALESCE(v_committed, 0));
        IF v_in_req_unit > v_remaining + 0.00005 THEN
          RETURN public.ga_rq_err(409, 'OVER_REQUEST', '出庫數量不可超過剩餘需求量 ' || public.ga_po_fmt(v_remaining) || ' ' || COALESCE(v_req.desired_unit, ''), jsonb_build_object('remaining', v_remaining));
        END IF;
      END IF;
      SELECT COALESCE(short_name, store_name) INTO v_store_name FROM public.stores WHERE id = v_req.store_id;
      IF v_ful.id IS NULL THEN
        INSERT INTO public.ga_part_fulfillments (request_id, status, requested_quantity, unit, current_step, created_by, updated_by)
        VALUES (p_id, 'STOCK_ISSUE', v_req.desired_quantity, v_req.desired_unit, '已建立出庫單', v_uid, v_uid) RETURNING * INTO v_ful;
      END IF;
      INSERT INTO public.ga_card_issues (issue_no, request_id, fulfillment_id, store_id, issued_count, substitute_reason, notes, idempotency_key, created_by, created_by_name)
      VALUES (public.ga_next_card_issue_no(), p_id, v_ful.id, v_req.store_id, v_n, v_sub, v_notes, v_key, v_uid, public.ga_ws_actor_name(v_uid)) RETURNING * INTO v_issue;
      INSERT INTO public.ga_card_issue_items (issue_id, equipment_id, asset_code, property_no, serial_number, part_id, part_name, from_location_id, from_place)
      SELECT v_issue.id, e.id, e.asset_code, e.property_no, e.serial_number, e.part_id, p.name, e.inventory_location_id, l.name
        FROM public.ga_equipment e LEFT JOIN public.ga_parts p ON p.id = e.part_id LEFT JOIN public.ga_inventory_locations l ON l.id = e.inventory_location_id WHERE e.id = ANY(v_ids);
      -- 卡一次轉到門市：門市＝需求單門市，清掉倉庫位置，狀態「使用中」；卡號與財產編號不變。
      UPDATE public.ga_equipment SET store_id = v_req.store_id, inventory_location_id = NULL, use_department_id = NULL, custodian_employee_id = NULL, status = 'ACTIVE', source_request_id = p_id
       WHERE id = ANY(v_ids);
      INSERT INTO public.ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, reason, note, actor_id, actor_name, from_place, to_place)
      SELECT 'EQUIPMENT', i.equipment_id, COALESCE(i.part_name, e.name), i.asset_code, 'CARD_ISSUED', NULL, v_req.store_id, '需求單出庫 ' || v_req.request_no, '出庫單 ' || v_issue.issue_no, v_uid, public.ga_ws_actor_name(v_uid), i.from_place, v_store_name
        FROM public.ga_card_issue_items i JOIN public.ga_equipment e ON e.id = i.equipment_id WHERE i.issue_id = v_issue.id;
      v_old_status := v_req.main_status;
      UPDATE public.ga_service_requests SET main_status = 'IN_PROGRESS', public_progress = '總務已完成需求單庫存出庫，後續等待配送、領用或門市確認結果。' WHERE id = p_id;
      PERFORM public.ga_rq_event(p_id, 'STOCK_ISSUED', v_old_status, 'IN_PROGRESS', 'PUBLIC', '需求單庫存出庫', '總務已完成需求單庫存出庫，後續等待配送、領用或門市確認結果。',
        jsonb_build_object('action', 'card_issue', 'issue_id', v_issue.id, 'issue_no', v_issue.issue_no, 'card_count', v_n, 'substitute_reason', v_sub), v_uid);
      INSERT INTO public.ga_part_fulfillment_documents (fulfillment_id, document_type, document_id, document_no, quantity, status, created_by)
      VALUES (v_ful.id, 'STOCK_ISSUE', v_issue.id, v_issue.issue_no, v_in_req_unit, 'POSTED', v_uid)
      ON CONFLICT (fulfillment_id, document_type, document_id) DO NOTHING;
      v_issued := public.ga_ful_recompute(v_ful.id);
      UPDATE public.ga_part_fulfillments SET status = CASE WHEN status IN ('COMPLETED', 'CANCELED', 'WAITING_STORE_CONFIRMATION') THEN status ELSE 'STOCK_ISSUE' END,
        current_step = CASE WHEN COALESCE(v_req.desired_quantity, 0) > v_issued THEN '已出庫 ' || public.ga_po_fmt(v_issued) || ' / ' || public.ga_po_fmt(v_req.desired_quantity) || ' ' || COALESCE(v_req.desired_unit, '') || '，可繼續處理剩餘數量'
                            ELSE '已完成出庫，待交付（請按「送門市確認」）' END,
        updated_by = v_uid WHERE id = v_ful.id;
      INSERT INTO public.ga_part_fulfillment_events (fulfillment_id, event_type, title, description, metadata, created_by)
      VALUES (v_ful.id, 'STOCK_ISSUED', '需求單選卡出庫', '出庫單 ' || v_issue.issue_no || '，共 ' || v_n || ' 張設備卡' || CASE WHEN v_sub IS NOT NULL THEN '｜替代品：' || v_sub ELSE '' END,
              jsonb_build_object('issue_no', v_issue.issue_no, 'card_count', v_n, 'substitute_reason', v_sub), v_uid);
    ELSE
      SELECT * INTO v_ful FROM public.ga_part_fulfillments WHERE id = v_issue.fulfillment_id;
      v_issued := COALESCE(v_ful.fulfilled_quantity, 0);
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('equipment_id', i.equipment_id, 'asset_code', i.asset_code, 'property_no', i.property_no, 'serial_number', i.serial_number,
             'part_name', i.part_name, 'from_place', i.from_place) ORDER BY i.asset_code), '[]'::jsonb)
      INTO v_cards FROM public.ga_card_issue_items i WHERE i.issue_id = v_issue.id;
    RETURN jsonb_build_object('ok', true, 'status', CASE WHEN v_replay THEN 200 ELSE 201 END, 'idempotent_replay', v_replay,
      'data', jsonb_build_object('request_id', p_id, 'main_status', CASE WHEN v_replay THEN v_req.main_status ELSE 'IN_PROGRESS' END, 'fulfillment_id', v_issue.fulfillment_id, 'issued', v_issued,
        'issue_id', v_issue.id, 'issue_no', v_issue.issue_no, 'store_id', v_issue.store_id, 'card_count', v_issue.issued_count, 'cards', v_cards));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

-- ===================================================================== 3. 既有函式整支替換（卡品號擋數量出庫、擋工單領料）
CREATE OR REPLACE FUNCTION public.ga_ws_req_stock_issue(p_id uuid, p_location_id uuid, p_part_id uuid, p_quantity numeric, p_input_unit_type text, p_reason text, p_notes text, p_substitute_reason text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_req public.ga_service_requests%ROWTYPE;
  v_part public.ga_parts%ROWTYPE;
  v_rpart public.ga_parts%ROWTYPE;
  v_ful public.ga_part_fulfillments%ROWTYPE;
  v_unit text := upper(COALESCE(ga_normalize_optional_text(p_input_unit_type), 'BASE'));
  v_sub text := ga_normalize_optional_text(p_substitute_reason);
  v_reason text;
  v_base numeric;
  v_in_req_unit numeric;
  v_conv numeric := 1;
  v_committed numeric;
  v_remaining numeric;
  v_res jsonb;
  v_tx jsonb;
  v_issued numeric;
  v_old_status text;
  v_replay boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.part_fulfillment.manage') THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有料件處理管理權限'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.inventory_transaction.manage') THEN RETURN public.ga_rq_err(403, 'TRANSACTION_PERMISSION_REQUIRED', '沒有庫存交易管理權限'); END IF;
  IF NOT (has_permission(v_uid, 'general_affairs.part.view') OR has_permission(v_uid, 'general_affairs.part.manage')) THEN RETURN public.ga_rq_err(403, 'PART_VIEW_REQUIRED', '缺少料件查看權限，無法建立需求單出庫'); END IF;
  IF p_location_id IS NULL OR p_part_id IS NULL THEN RETURN public.ga_rq_err(400, 'FIELDS_REQUIRED', '請選擇出庫位置與料件'); END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN RETURN public.ga_rq_err(400, 'QUANTITY_INVALID', '數量必須大於 0'); END IF;
  IF v_unit NOT IN ('BASE', 'PURCHASE') THEN RETURN public.ga_rq_err(400, 'UNIT_INVALID', '單位類型錯誤'); END IF;
  IF ga_normalize_optional_text(p_key) IS NULL THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  BEGIN
    SELECT * INTO v_req FROM public.ga_service_requests WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到需求單'); END IF;
    -- 同一個固定識別重送（流水已存在）：不看目前狀態、不重算剩餘量、不重寫事件，直接回原結果。
    SELECT EXISTS (SELECT 1 FROM public.ga_inventory_transactions WHERE idempotency_key = p_key AND reference_type = 'GA_SERVICE_REQUEST' AND reference_id = p_id) INTO v_replay;
    IF v_req.intake_route IS DISTINCT FROM 'STOCK_ISSUE' AND NOT v_replay THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '此需求單尚未分流為庫存出庫，請先受理並選擇庫存出庫'); END IF;
    IF v_req.main_status NOT IN ('ACCEPTED', 'IN_PROGRESS') AND NOT v_replay THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '此需求單狀態目前不可執行庫存出庫'); END IF;
    IF COALESCE(v_req.resource_type, '') <> 'PART' OR v_req.part_id IS NULL THEN RETURN public.ga_rq_err(422, 'NOT_PART_STOCK', '只有料件需求可以走庫存出庫'); END IF;
    SELECT * INTO v_part FROM public.ga_parts WHERE id = p_part_id AND deleted_at IS NULL;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'PART_NOT_FOUND', '找不到料件'); END IF;
    -- 第二批 M3：01、02、06、07 的品號每件都有設備卡，不能用數量出庫，要改用「選卡出庫」（ga_ws_req_card_issue）。重送舊流水（replay）不擋。
    IF NOT v_replay AND public.ga_part_is_card_only(p_part_id) THEN
      RETURN public.ga_rq_err(409, 'USE_CARD_ISSUE', '「' || v_part.name || '」每件都有設備卡，不能用數量出庫，請改用「選卡出庫」', jsonb_build_object('part_id', p_part_id));
    END IF;
    IF p_part_id <> v_req.part_id AND v_sub IS NULL THEN
      RETURN public.ga_rq_err(422, 'SUBSTITUTE_REASON_REQUIRED', '出庫的料件和需求單的料件不同；若是替代料請填寫替代原因', jsonb_build_object('requested_part_id', v_req.part_id));
    END IF;
    -- 換算：出庫量（基本單位）→ 需求單的單位。
    IF v_unit = 'PURCHASE' THEN
      IF v_part.purchase_unit IS NULL OR COALESCE(v_part.purchase_to_base_rate, 0) <= 0 THEN RETURN public.ga_rq_err(400, 'UNIT_INVALID', '這個料件沒有設定採購單位'); END IF;
      v_base := p_quantity * v_part.purchase_to_base_rate;
    ELSE
      v_base := p_quantity;
    END IF;
    v_in_req_unit := v_base;
    IF p_part_id = v_req.part_id AND v_req.desired_unit IS NOT NULL AND v_part.purchase_unit IS NOT NULL AND v_req.desired_unit = v_part.purchase_unit
       AND v_req.desired_unit <> v_part.base_unit AND COALESCE(v_part.purchase_to_base_rate, 0) > 0 THEN
      v_conv := v_part.purchase_to_base_rate;
      v_in_req_unit := v_base / v_conv;
    END IF;
    SELECT * INTO v_ful FROM public.ga_part_fulfillments WHERE request_id = p_id AND deleted_at IS NULL FOR UPDATE;
    IF v_req.desired_quantity IS NOT NULL AND NOT v_replay THEN
      SELECT COALESCE(sum(d.quantity), 0) INTO v_committed FROM public.ga_part_fulfillment_documents d
       WHERE d.fulfillment_id = v_ful.id AND d.voided_at IS NULL AND COALESCE(d.status, '') <> 'CANCELED' AND d.document_type IN ('STOCK_ISSUE', 'TRANSFER');
      v_committed := COALESCE(v_committed, 0);
      v_remaining := GREATEST(0, v_req.desired_quantity - v_committed);
      IF v_in_req_unit > v_remaining + 0.00005 THEN
        RETURN public.ga_rq_err(409, 'OVER_REQUEST', '出庫數量不可超過剩餘需求量 ' || public.ga_po_fmt(v_remaining) || ' ' || COALESCE(v_req.desired_unit, ''), jsonb_build_object('remaining', v_remaining));
      END IF;
    END IF;
    v_reason := '需求單出庫 ' || v_req.request_no || COALESCE('｜' || ga_normalize_optional_text(p_reason), '') || CASE WHEN v_sub IS NOT NULL THEN '｜替代料：' || v_sub ELSE '' END;
    PERFORM set_config('app.ga_inv_internal_post', 'true', true);
    v_res := public.ga_ws_inv_post('ISSUE', p_location_id, p_part_id, p_quantity, v_unit, v_reason, ga_normalize_optional_text(p_notes), p_key, NULL, 'GA_SERVICE_REQUEST', p_id,
      jsonb_build_object('source', 'ga_service_request_stock_issue', 'service_request_id', p_id, 'service_request_no', v_req.request_no, 'requested_store_id', v_req.store_id,
        'requested_quantity', v_req.desired_quantity, 'requested_unit', v_req.desired_unit, 'substitute_reason', v_sub));
    IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
      PERFORM public.ga_rq_raise(COALESCE((v_res->>'status')::integer, 500), COALESCE(v_res->>'code', 'POST_FAILED'), COALESCE(v_res->>'error', '庫存出庫失敗'), (v_res - 'ok' - 'status' - 'code' - 'error'));
    END IF;
    v_tx := v_res->'data';
    IF v_replay THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'idempotent_replay', true,
        'data', jsonb_build_object('request_id', p_id, 'main_status', v_req.main_status, 'fulfillment_id', v_ful.id, 'issued', COALESCE(v_ful.fulfilled_quantity, 0), 'transaction', v_tx));
    END IF;
    v_old_status := v_req.main_status;
    UPDATE public.ga_service_requests SET main_status = 'IN_PROGRESS', public_progress = '總務已完成需求單庫存出庫，後續等待配送、領用或門市確認結果。' WHERE id = p_id;
    PERFORM public.ga_rq_event(p_id, 'STOCK_ISSUED', v_old_status, 'IN_PROGRESS', 'PUBLIC', '需求單庫存出庫', '總務已完成需求單庫存出庫，後續等待配送、領用或門市確認結果。',
      jsonb_build_object('action', 'stock_issue', 'transaction_id', v_tx->>'transaction_id', 'transaction_no', v_tx->>'transaction_no', 'location_id', p_location_id, 'part_id', p_part_id,
        'quantity', p_quantity, 'input_unit_type', v_unit, 'substitute_reason', v_sub, 'reason', v_reason), v_uid);
    IF v_ful.id IS NULL THEN
      INSERT INTO public.ga_part_fulfillments (request_id, status, requested_quantity, unit, current_step, created_by, updated_by)
      VALUES (p_id, 'STOCK_ISSUE', v_req.desired_quantity, v_req.desired_unit, '已建立出庫單', v_uid, v_uid) RETURNING * INTO v_ful;
    END IF;
    INSERT INTO public.ga_part_fulfillment_documents (fulfillment_id, document_type, document_id, document_no, quantity, status, created_by)
    VALUES (v_ful.id, 'STOCK_ISSUE', (v_tx->>'transaction_id')::uuid, v_tx->>'transaction_no', v_in_req_unit, 'POSTED', v_uid)
    ON CONFLICT (fulfillment_id, document_type, document_id) DO NOTHING;
    v_issued := public.ga_ful_recompute(v_ful.id);
    UPDATE public.ga_part_fulfillments SET status = CASE WHEN status IN ('COMPLETED', 'CANCELED', 'WAITING_STORE_CONFIRMATION') THEN status ELSE 'STOCK_ISSUE' END,
      current_step = CASE WHEN COALESCE(v_req.desired_quantity, 0) > v_issued THEN '已出庫 ' || public.ga_po_fmt(v_issued) || ' / ' || public.ga_po_fmt(v_req.desired_quantity) || ' ' || COALESCE(v_req.desired_unit, '') || '，可繼續處理剩餘數量'
                          ELSE '已完成出庫，待交付（請按「送門市確認」）' END,
      updated_by = v_uid WHERE id = v_ful.id;
    INSERT INTO public.ga_part_fulfillment_events (fulfillment_id, event_type, title, description, metadata, created_by)
    VALUES (v_ful.id, 'STOCK_ISSUED', '需求單庫存出庫', v_reason, jsonb_build_object('transaction_no', v_tx->>'transaction_no', 'quantity', p_quantity, 'substitute_reason', v_sub), v_uid);
    RETURN jsonb_build_object('ok', true, 'status', COALESCE((v_res->>'status')::integer, 201), 'data', jsonb_build_object('request_id', p_id, 'main_status', 'IN_PROGRESS', 'fulfillment_id', v_ful.id, 'issued', v_issued, 'transaction', v_tx));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_wo_issue_part(p_id uuid, p_location_id uuid, p_part_id uuid, p_quantity numeric, p_input_unit_type text, p_reason text, p_notes text, p_key text, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_wo public.maintenance_requests%ROWTYPE;
  v_req public.ga_service_requests%ROWTYPE;
  v_rid uuid;
  v_part public.ga_parts%ROWTYPE;
  v_loc public.ga_inventory_locations%ROWTYPE;
  v_unit text := upper(COALESCE(ga_normalize_optional_text(p_input_unit_type), 'BASE'));
  v_reason text;
  v_user_reason text := ga_normalize_optional_text(p_reason);
  v_res jsonb;
  v_tx jsonb;
  v_replay boolean := false;
  v_upd boolean;
  v_txn boolean;
  v_pv boolean;
  v_missing text[];
  v_unit_label text;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_upd := public.ga_wo_can_update(v_uid);
  v_txn := has_permission(v_uid, 'general_affairs.inventory_transaction.manage');
  v_pv := has_permission(v_uid, 'general_affairs.part.view') OR has_permission(v_uid, 'general_affairs.part.manage');
  v_missing := array_remove(ARRAY[CASE WHEN NOT v_upd THEN '工單更新' END, CASE WHEN NOT v_txn THEN '庫存交易管理' END, CASE WHEN NOT v_pv THEN '料件查看' END], NULL);
  IF array_length(v_missing, 1) > 0 THEN
    RETURN public.ga_rq_err(403, CASE WHEN NOT v_upd THEN 'PERMISSION_DENIED' WHEN NOT v_txn THEN 'TRANSACTION_PERMISSION_REQUIRED' ELSE 'PART_VIEW_REQUIRED' END,
      '工單領用料件需要「工單更新」、「庫存交易管理」與「料件查看」三個權限，您缺少：' || array_to_string(v_missing, '、'), jsonb_build_object('missing', to_jsonb(v_missing)));
  END IF;
  IF p_location_id IS NULL OR p_part_id IS NULL THEN RETURN public.ga_rq_err(400, 'FIELDS_REQUIRED', '請選擇領用位置與料件'); END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN RETURN public.ga_rq_err(400, 'QUANTITY_INVALID', '數量必須大於 0'); END IF;
  IF v_unit NOT IN ('BASE', 'PURCHASE') THEN RETURN public.ga_rq_err(400, 'UNIT_INVALID', '單位類型錯誤'); END IF;
  IF ga_normalize_optional_text(p_key) IS NULL THEN RETURN public.ga_rq_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼，請重新整理畫面後再送出'); END IF;
  IF v_user_reason IS NOT NULL AND length(v_user_reason) > 500 THEN RETURN public.ga_rq_err(400, 'NOTES_TOO_LONG', '領用原因不可超過 500 字'); END IF;
  BEGIN
    SELECT ga_service_request_id INTO v_rid FROM public.maintenance_requests WHERE id = p_id;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
    IF v_rid IS NOT NULL THEN SELECT * INTO v_req FROM public.ga_service_requests WHERE id = v_rid AND deleted_at IS NULL FOR UPDATE; END IF;
    SELECT * INTO v_wo FROM public.maintenance_requests WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這張工單'); END IF;
    -- 同一個固定識別重送（流水已存在）：不看目前狀態與版本，直接回原結果（不重寫事件）。
    SELECT EXISTS (SELECT 1 FROM public.ga_inventory_transactions WHERE idempotency_key = p_key AND created_by = v_uid AND reference_type = 'MAINTENANCE_REQUEST' AND reference_id = p_id) INTO v_replay;
    IF NOT v_replay THEN
      IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入畫面'); END IF;
      IF v_wo.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這張工單剛被其他人更新，請重新載入後再操作'); END IF;
      IF v_wo.status NOT IN ('ACCEPTED', 'PROCESSING') THEN
        RETURN public.ga_rq_err(409, 'INVALID_STATE', CASE WHEN v_wo.status = 'COMPLETED' THEN '工單已完成，不能領用料件' ELSE '工單還沒受理，請先存進度再領用料件' END);
      END IF;
      IF v_wo.progress_stage IS NOT DISTINCT FROM 'WAITING_STORE_CONFIRMATION' THEN RETURN public.ga_rq_err(409, 'INVALID_STATE', '已送門市確認，不能再領用料件'); END IF;
    END IF;
    SELECT * INTO v_part FROM public.ga_parts WHERE id = p_part_id AND deleted_at IS NULL;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'PART_NOT_FOUND', '找不到料件'); END IF;
    -- 第二批 M3：卡品號（01、02、06、07）不能用工單領料；工單領卡第三批才支援，現在請改用設備轉移單把卡轉到門市。重送舊流水（replay）不擋。
    IF NOT v_replay AND public.ga_part_is_card_only(p_part_id) THEN
      RETURN public.ga_rq_err(409, 'USE_CARD_TRANSFER', '「' || v_part.name || '」每件都有設備卡，不能用工單領料，請改用設備轉移單把卡轉到門市', jsonb_build_object('part_id', p_part_id));
    END IF;
    SELECT * INTO v_loc FROM public.ga_inventory_locations WHERE id = p_location_id;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'LOCATION_NOT_FOUND', '找不到庫存位置'); END IF;
    v_reason := '維修工單領用 ' || public.ga_wo_no(p_id) || COALESCE('｜' || v_user_reason, '');
    PERFORM set_config('app.ga_inv_internal_post', 'true', true);
    v_res := public.ga_ws_inv_post('ISSUE', p_location_id, p_part_id, p_quantity, v_unit, v_reason, ga_normalize_optional_text(p_notes), p_key, NULL, 'MAINTENANCE_REQUEST', p_id,
      jsonb_build_object('source', 'maintenance_work_order_part_issue', 'work_order_id', p_id, 'work_order_no', public.ga_wo_no(p_id), 'store_id', v_wo.store_id, 'ga_service_request_id', v_wo.ga_service_request_id));
    PERFORM set_config('app.ga_inv_internal_post', 'false', true);
    IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
      PERFORM public.ga_rq_raise(COALESCE((v_res->>'status')::integer, 500), COALESCE(v_res->>'code', 'POST_FAILED'), COALESCE(v_res->>'error', '領用料件失敗'), (v_res - 'ok' - 'status' - 'code' - 'error'));
    END IF;
    v_tx := v_res->'data';
    IF v_replay THEN
      RETURN jsonb_build_object('ok', true, 'status', 200, 'idempotent_replay', true, 'data', jsonb_build_object('work_order_id', p_id, 'wo_no', public.ga_wo_no(p_id), 'transaction', v_tx, 'updated_at', v_wo.updated_at));
    END IF;
    v_unit_label := CASE WHEN v_unit = 'PURCHASE' THEN COALESCE(v_part.purchase_unit, v_part.base_unit) ELSE v_part.base_unit END;
    PERFORM public.ga_wo_event(p_id, 'PART_ISSUED', v_wo.status, v_wo.status, v_wo.progress_stage, v_wo.progress_stage,
      '領用料件：' || v_part.name || ' × ' || public.ga_po_fmt(p_quantity) || COALESCE(' ' || v_unit_label, ''), 'INTERNAL', v_uid,
      jsonb_build_object('transaction_id', v_tx->>'transaction_id', 'transaction_no', v_tx->>'transaction_no', 'part_id', p_part_id, 'part_code', v_part.part_code, 'part_name', v_part.name,
        'location_id', p_location_id, 'location_name', v_loc.name, 'quantity', p_quantity, 'unit', v_unit_label, 'input_unit_type', v_unit, 'reason', v_user_reason));
    UPDATE public.maintenance_requests SET progress_stage = progress_stage WHERE id = p_id; -- 觸發 updated_at，讓其他人看到版本已變
    SELECT * INTO v_wo FROM public.maintenance_requests WHERE id = p_id;
    RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('work_order_id', p_id, 'wo_no', public.ga_wo_no(p_id), 'transaction', v_tx, 'updated_at', v_wo.updated_at));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

-- ===================================================================== 4. 權限
REVOKE ALL ON FUNCTION public.ga_next_card_issue_no() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_next_card_issue_no() TO service_role;
REVOKE ALL ON FUNCTION public.ga_part_is_card_only(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_part_is_card_only(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ga_ws_req_issuable_cards(uuid, uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_req_issuable_cards(uuid, uuid, uuid, integer) TO authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_req_issue_pools(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_req_issue_pools(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_req_card_issue(uuid, jsonb, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_req_card_issue(uuid, jsonb, text, text, text) TO authenticated;

COMMIT;
