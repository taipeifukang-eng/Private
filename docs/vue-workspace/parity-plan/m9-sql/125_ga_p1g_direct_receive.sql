-- 正式區補丁 125「採購直送門市／部門確認收貨＋總務代確認」（總務第一期第二批 G 組；2026-12-09 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 內容與 DEV 遷移 supabase/workspace-dev/20261209120000_ga_p1g_direct_receive.sql 相同（DEV 已實跑）；套用前先跑 99-106_precheck.readonly.sql 檔尾「==== 125（G 組）====」區塊，再套用本檔，最後跑 125_ga_p1g_direct_receive.verify.sql。
-- 白話：採購單單頭加「預設出貨對象」（總部倉庫／總部部門／指定門市），品項可覆蓋；登錄到貨時直送門市或部門的設備卡先建好、標「待門市確認」（暫掛庫存中），店長或部門主管（或組織指定的收貨人）確認收貨後才轉使用中；
--      待確認的卡只能列印貼標籤（轉移、報廢、盤點、需求單選卡出庫、交接、總務暫管全擋）；回報異常會暫停倒數、總務放行或退貨；到貨日次一個工作天起算 5 個工作天（扣組織年曆假日，補班日算上班），超過後總務手動代確認（原因必填、留紀錄）；
--      舊卡不追溯。新增 13 個對登入者開放的函式（含請款單提醒函式 ga_pay_po_unconfirmed）與一批內部輔助函式；替換 12 個既有函式（備份鍵 ga_p1g:）。首頁摘要函式不動（由首頁整合階段處理）。
-- 前置：整併第二批 112～118、第一期 119～122、第二批 123（E 組）、124（F 組）已套用（本補丁不依賴 123、124 的資料，但套用順序固定 123 → 124 → 125）。
-- 套用後的人工事項：①請總務到組織行事曆匯入並發布 2027 年假日（沒匯入時 5 個工作天只扣週六日，畫面會提醒）；②店長要有「進入總務服務中心」開關才看得到「待收貨」（正式區目前都不勾，見記憶 ga-center-master-switch），套用前請先決定哪些店長要勾；
--      ③部門若要指定收貨人，由總務在「待門市確認」頁的「部門收貨人設定」操作（也可只靠部門主管確認）。
-- 正式區 has_permission 語意（不檢查 roles.is_active）：本補丁的新函式只用 has_permission(auth.uid(), 碼)（採購評估檢視／管理、請款檢視、組織主管設定），沒有另外檢查 roles.is_active，兩種語意行為相同（DEV 已用等價測試）；
--      確認收貨的身分來自門市名單（store_managers 的 store_manager）與組織主管指派／收貨人表，不靠角色。
-- 舊版（M9 退路）：舊 Next 頁面不認識出貨對象為「總部部門」（target_store_id 為空）；直送門市的舊單回填成指定門市，舊頁看得到門市。舊頁建的採購單直送卡也會進待確認（資料庫統一行為）。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ================================================================ 0. 前置檢查與 md5 守衛
DO $pre$
BEGIN
  IF to_regclass('public.ga_purchase_orders') IS NULL OR to_regclass('public.ga_purchase_order_items') IS NULL OR to_regclass('public.ga_purchase_receipts') IS NULL
     OR to_regclass('public.ga_equipment') IS NULL OR to_regclass('public.organization_units') IS NULL OR to_regclass('public.organization_manager_assignments') IS NULL
     OR to_regclass('public.organization_calendar_holidays') IS NULL OR to_regclass('public.organization_calendar_holiday_imports') IS NULL OR to_regclass('public.store_managers') IS NULL
     OR to_regclass('public.ga_payment_request_lines') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要採購單、設備卡、組織、組織年曆、門市名單與請款明細表';
  END IF;
  IF to_regprocedure('public.ga_po_today()') IS NULL OR to_regprocedure('public.ga_po_event(uuid,text,text,text,uuid,text,jsonb)') IS NULL OR to_regprocedure('public.ga_po_raise(integer,text,text,jsonb)') IS NULL
     OR to_regprocedure('public.ga_po_perm_error(uuid)') IS NULL OR to_regprocedure('public.ga_po_can_view(uuid)') IS NULL OR to_regprocedure('public.ga_pay_can_view(uuid)') IS NULL
     OR to_regprocedure('public.ga_equipment_sync_select_grants()') IS NULL OR to_regprocedure('public.ga_ib1_receipt_data_ext(uuid)') IS NULL OR to_regprocedure('public.ga_ib1_receive_ext(uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要採購單函式（ga_po_*）、請款檢視權限函式與設備卡授權同步函式';
  END IF;
  IF to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NULL
     AND to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 找不到 ga_po_make_card';
  END IF;
END $pre$;

DO $guard$
DECLARE
  v text;
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('ga_ws_po_receive(uuid,jsonb,jsonb,text)', '47076bf69ef85292bd18b522d0226ccf'),
    ('ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)', '0ed2ec94f3fe252f2261070ea41a6e42'),
    ('ga_po_items_apply(uuid,jsonb)', '41cfc546deb8c244aae9653432ae029e'),
    ('ga_po_header_apply(uuid,jsonb)', '25f9fa14bf4feec2c8c97a1f77101c33'),
    ('ga_po_check_ready(uuid)', 'ae4341da3ce57deae4549253c1f25d88'),
    ('ga_po_data(uuid)', 'c41bc25e1c5ebbf8d73f481de7635a55'),
    ('ga_po_receipt_data(uuid)', '463d50c2471ba506dd41fa894237bdff'),
    ('ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', 'afe6f1d2a47e218e4815b4d1c7447c67'),
    ('ga_scrap_equipment_problem(uuid,uuid)', 'd2f4f214ceb2ee71b97e16b31273d0a2'),
    ('ga_ws_stocktake_create(jsonb)', 'c6c821865519f75b63304e5b9dc8fcc5'),
    ('ga_ws_handover_create(uuid,uuid,uuid,text)', '6492715cf3cd1d7d843582c062ec4a04'),
    ('ga_p1c_line_dims(text,uuid,text,uuid,text,jsonb,uuid)', '6287267ca2eb957cfb29b1ef9c858f4a')
  ) AS t(sig, expect) LOOP
    IF r.sig LIKE 'ga_po_make_card(%' THEN
      -- 簽章會變：舊簽章必須是前一版；已經是新簽章就必須含 GAP1G 標記。
      IF to_regprocedure('public.' || r.sig) IS NOT NULL THEN
        SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.' || r.sig);
        IF v <> r.expect AND v <> 'b3134fcad471df475767943e059331eb' THEN RAISE EXCEPTION '% 不是預期版本（目前 md5 = %），已中止、未做任何修改', r.sig, v; END IF;
      ELSE
        SELECT prosrc INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)');
        IF v IS NULL OR position('/* GAP1G */' IN v) = 0 THEN RAISE EXCEPTION 'ga_po_make_card 不是預期版本，已中止、未做任何修改'; END IF;
      END IF;
    ELSE
      SELECT prosrc INTO v FROM pg_proc WHERE oid = to_regprocedure('public.' || r.sig);
      IF v IS NULL THEN RAISE EXCEPTION '找不到函式 %，已中止、未做任何修改', r.sig; END IF;
      IF position('/* GAP1G */' IN v) = 0 AND md5(replace(v, E'\r', '')) <> r.expect THEN
        RAISE EXCEPTION '% 不是預期版本（目前 md5 = %），已中止、未做任何修改', r.sig, md5(replace(v, E'\r', ''));
      END IF;
    END IF;
  END LOOP;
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
SELECT 'ga_p1g:ga_ws_po_receive(uuid,jsonb,jsonb,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_po_receive(uuid,jsonb,jsonb,text)') AND md5(replace(p.prosrc, E'\r', '')) = '47076bf69ef85292bd18b522d0226ccf'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('0ed2ec94f3fe252f2261070ea41a6e42', 'b3134fcad471df475767943e059331eb')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_po_items_apply(uuid,jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_items_apply(uuid,jsonb)') AND md5(replace(p.prosrc, E'\r', '')) = '41cfc546deb8c244aae9653432ae029e'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_po_header_apply(uuid,jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_header_apply(uuid,jsonb)') AND md5(replace(p.prosrc, E'\r', '')) = '25f9fa14bf4feec2c8c97a1f77101c33'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_po_check_ready(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_check_ready(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'ae4341da3ce57deae4549253c1f25d88'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_po_data(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_data(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'c41bc25e1c5ebbf8d73f481de7635a55'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_po_receipt_data(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_receipt_data(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = '463d50c2471ba506dd41fa894237bdff'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_transfer_create(text,uuid,uuid,text,text,text,uuid,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'afe6f1d2a47e218e4815b4d1c7447c67'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_scrap_equipment_problem(uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_scrap_equipment_problem(uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'd2f4f214ceb2ee71b97e16b31273d0a2'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_ws_stocktake_create(jsonb)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_stocktake_create(jsonb)') AND md5(replace(p.prosrc, E'\r', '')) = 'c6c821865519f75b63304e5b9dc8fcc5'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_ws_handover_create(uuid,uuid,uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_handover_create(uuid,uuid,uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) = '6492715cf3cd1d7d843582c062ec4a04'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1g:ga_p1c_line_dims(text,uuid,text,uuid,text,jsonb,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_p1c_line_dims(text,uuid,text,uuid,text,jsonb,uuid)') AND md5(replace(p.prosrc, E'\r', '')) = '6287267ca2eb957cfb29b1ef9c858f4a'
ON CONFLICT (name) DO NOTHING;

-- ================================================================ 1. 欄位與資料表
-- 1.1 採購單單頭預設出貨對象、品項覆蓋（品項 dest_type 為 NULL＝沿用單頭）。舊欄位 fulfil_mode、target_store_id 保留相容。
ALTER TABLE public.ga_purchase_orders ADD COLUMN IF NOT EXISTS dest_type text NOT NULL DEFAULT 'WAREHOUSE';
ALTER TABLE public.ga_purchase_orders ADD COLUMN IF NOT EXISTS dest_store_id uuid REFERENCES public.stores(id);
ALTER TABLE public.ga_purchase_orders ADD COLUMN IF NOT EXISTS dest_unit_id uuid REFERENCES public.organization_units(id);
ALTER TABLE public.ga_purchase_order_items ADD COLUMN IF NOT EXISTS dest_type text;
ALTER TABLE public.ga_purchase_order_items ADD COLUMN IF NOT EXISTS dest_store_id uuid REFERENCES public.stores(id);
ALTER TABLE public.ga_purchase_order_items ADD COLUMN IF NOT EXISTS dest_unit_id uuid REFERENCES public.organization_units(id);
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_purchase_orders_dest_check' AND conrelid = 'public.ga_purchase_orders'::regclass) THEN
    ALTER TABLE public.ga_purchase_orders ADD CONSTRAINT ga_purchase_orders_dest_check CHECK (
      (dest_type = 'WAREHOUSE' AND dest_store_id IS NULL AND dest_unit_id IS NULL)
      OR (dest_type = 'STORE' AND dest_store_id IS NOT NULL AND dest_unit_id IS NULL)
      OR (dest_type = 'DEPARTMENT' AND dest_unit_id IS NOT NULL AND dest_store_id IS NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_purchase_order_items_dest_check' AND conrelid = 'public.ga_purchase_order_items'::regclass) THEN
    ALTER TABLE public.ga_purchase_order_items ADD CONSTRAINT ga_purchase_order_items_dest_check CHECK (
      (dest_type IS NULL AND dest_store_id IS NULL AND dest_unit_id IS NULL)
      OR (dest_type = 'WAREHOUSE' AND dest_store_id IS NULL AND dest_unit_id IS NULL)
      OR (dest_type = 'STORE' AND dest_store_id IS NOT NULL AND dest_unit_id IS NULL)
      OR (dest_type = 'DEPARTMENT' AND dest_unit_id IS NOT NULL AND dest_store_id IS NULL));
  END IF;
END $c$;
-- 舊的「直送必須有門市」放寬成：有門市，或沿用單頭（dest_type 空），或指定部門。加法放寬，舊資料不受影響。
ALTER TABLE public.ga_purchase_order_items DROP CONSTRAINT IF EXISTS ga_purchase_order_items_direct_store_check;
ALTER TABLE public.ga_purchase_order_items ADD CONSTRAINT ga_purchase_order_items_direct_store_check CHECK (
  fulfil_mode <> 'DIRECT_ASSET' OR target_store_id IS NOT NULL OR dest_type IS NULL OR dest_unit_id IS NOT NULL);
-- 舊直送品項回填：直送門市 -> 出貨對象門市。
UPDATE public.ga_purchase_order_items SET dest_type = 'STORE', dest_store_id = target_store_id
 WHERE fulfil_mode = 'DIRECT_ASSET' AND target_store_id IS NOT NULL AND dest_type IS NULL;
CREATE INDEX IF NOT EXISTS idx_ga_po_items_dest_unit ON public.ga_purchase_order_items (dest_unit_id) WHERE dest_unit_id IS NOT NULL;

-- 1.2 部門收貨人（獨立小表，不動 organization_manager_assignments，避免被誤當主管；規格 5.3.2 備案）。
CREATE TABLE IF NOT EXISTS public.ga_dept_receivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL REFERENCES public.organization_units(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_dept_receivers_uq UNIQUE (unit_id, user_id)
);
ALTER TABLE public.ga_dept_receivers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_dept_receivers FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_dept_receivers TO service_role;

-- 1.3 待確認表：每次到貨、每個出貨對象一筆。
CREATE TABLE IF NOT EXISTS public.ga_po_delivery_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id uuid NOT NULL REFERENCES public.ga_purchase_orders(id) ON DELETE CASCADE,
  receipt_id uuid NOT NULL REFERENCES public.ga_purchase_receipts(id) ON DELETE CASCADE,
  dest_type text NOT NULL CHECK (dest_type IN ('STORE', 'DEPARTMENT')),
  dest_store_id uuid REFERENCES public.stores(id),
  dest_unit_id uuid REFERENCES public.organization_units(id),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'REPORTED', 'PROXY_CONFIRMED')),
  arrived_on date NOT NULL,
  due_on date NOT NULL,
  calendar_missing boolean NOT NULL DEFAULT false,
  card_count integer NOT NULL DEFAULT 0,
  confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  confirm_note text CHECK (confirm_note IS NULL OR char_length(confirm_note) <= 200),
  report_text text CHECK (report_text IS NULL OR char_length(report_text) <= 500),
  reported_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reported_at timestamptz,
  proxy_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  proxy_at timestamptz,
  proxy_reason text CHECK (proxy_reason IS NULL OR char_length(proxy_reason) <= 200),
  released_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  released_at timestamptz,
  release_action text CHECK (release_action IS NULL OR release_action IN ('RELEASE', 'RETURN')),
  release_note text CHECK (release_note IS NULL OR char_length(release_note) <= 200),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ga_po_dc_dest_check CHECK ((dest_type = 'STORE' AND dest_store_id IS NOT NULL AND dest_unit_id IS NULL) OR (dest_type = 'DEPARTMENT' AND dest_unit_id IS NOT NULL AND dest_store_id IS NULL)),
  CONSTRAINT ga_po_dc_reported_check CHECK (status <> 'REPORTED' OR report_text IS NOT NULL),
  CONSTRAINT ga_po_dc_proxy_check CHECK (status <> 'PROXY_CONFIRMED' OR (proxy_reason IS NOT NULL AND proxy_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ga_po_dc_receipt_dest_uidx ON public.ga_po_delivery_confirmations
  (receipt_id, dest_type, COALESCE(dest_store_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(dest_unit_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS idx_ga_po_dc_status ON public.ga_po_delivery_confirmations (status, due_on);
CREATE INDEX IF NOT EXISTS idx_ga_po_dc_store ON public.ga_po_delivery_confirmations (dest_store_id) WHERE dest_store_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_po_dc_unit ON public.ga_po_delivery_confirmations (dest_unit_id) WHERE dest_unit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_po_dc_po ON public.ga_po_delivery_confirmations (po_id);
ALTER TABLE public.ga_po_delivery_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_po_delivery_confirmations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_po_delivery_confirmations TO service_role;

-- 1.4 設備卡掛勾：confirm_id 為空＝已確認（舊卡不追溯）。
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS confirm_id uuid REFERENCES public.ga_po_delivery_confirmations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_confirm ON public.ga_equipment (confirm_id) WHERE confirm_id IS NOT NULL;

-- ================================================================ 2. 內部函式（不開放給登入者）
-- 2.1 工作天：週一至週五，扣除已發布年曆的政府假日（national_holiday、substitute_holiday），補班日（makeup_workday）算上班；
--     該年度沒有已發布匯入時，退回只扣週六日（ga_calendar_missing 回 true，畫面提醒總務匯入）。
CREATE OR REPLACE FUNCTION public.ga_calendar_year_ready(p_year integer) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT EXISTS (SELECT 1 FROM public.organization_calendar_holiday_imports i WHERE i.calendar_year = p_year AND i.status = 'published'); $function$;

CREATE OR REPLACE FUNCTION public.ga_is_workday(p_d date) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_d IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.organization_calendar_holidays h JOIN public.organization_calendar_holiday_imports i ON i.id = h.import_id AND i.status = 'published'
              WHERE h.holiday_date = p_d AND h.day_type = 'makeup_workday') THEN RETURN true; END IF;
  IF EXISTS (SELECT 1 FROM public.organization_calendar_holidays h JOIN public.organization_calendar_holiday_imports i ON i.id = h.import_id AND i.status = 'published'
              WHERE h.holiday_date = p_d AND h.day_type IN ('national_holiday', 'substitute_holiday')) THEN RETURN false; END IF;
  RETURN extract(isodow FROM p_d) BETWEEN 1 AND 5;
END;
$function$;

-- 從 p_from 的「次一天」起算，第 p_n 個工作天的日期（p_from 當天不算；p_n 為 0 回 p_from）。
CREATE OR REPLACE FUNCTION public.ga_add_workdays(p_from date, p_n integer) RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  d date := p_from;
  c integer := 0;
  guard integer := 0;
BEGIN
  IF p_from IS NULL OR p_n IS NULL OR p_n <= 0 THEN RETURN p_from; END IF;
  WHILE c < p_n AND guard < 800 LOOP
    d := d + 1; guard := guard + 1;
    IF public.ga_is_workday(d) THEN c := c + 1; END IF;
  END LOOP;
  RETURN d;
END;
$function$;

-- 區間內的工作天數（不含 p_from、含 p_to）。
CREATE OR REPLACE FUNCTION public.ga_workdays_between(p_from date, p_to date) RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  d date := p_from;
  c integer := 0;
  guard integer := 0;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN RETURN 0; END IF;
  WHILE d < p_to AND guard < 800 LOOP
    d := d + 1; guard := guard + 1;
    IF public.ga_is_workday(d) THEN c := c + 1; END IF;
  END LOOP;
  RETURN c;
END;
$function$;

-- 區間跨到的任何一年沒有已發布年曆就回 true（畫面提醒「該年度假日尚未匯入，目前只扣週六日」）。
CREATE OR REPLACE FUNCTION public.ga_calendar_missing(p_from date, p_to date) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE y integer;
BEGIN
  IF p_from IS NULL OR p_to IS NULL THEN RETURN false; END IF;
  FOR y IN extract(year FROM least(p_from, p_to))::integer .. extract(year FROM greatest(p_from, p_to))::integer LOOP
    IF NOT public.ga_calendar_year_ready(y) THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END;
$function$;

-- 剩餘工作天：今天（若是工作天）到到期日（含）還有幾個工作天；到期日已過回 0。
CREATE OR REPLACE FUNCTION public.ga_workdays_left(p_today date, p_due date) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT CASE WHEN p_today IS NULL OR p_due IS NULL OR p_today > p_due THEN 0 ELSE public.ga_workdays_between(p_today - 1, p_due) END; $function$;

-- 2.2 待確認判斷與守衛。
CREATE OR REPLACE FUNCTION public.ga_card_pending_confirm(p_equipment_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT EXISTS (SELECT 1 FROM public.ga_equipment e JOIN public.ga_po_delivery_confirmations c ON c.id = e.confirm_id
                              WHERE e.id = p_equipment_id AND c.status IN ('PENDING', 'REPORTED') AND c.release_action IS DISTINCT FROM 'RETURN'); $function$;

CREATE OR REPLACE FUNCTION public.ga_assert_card_confirmed(p_ids uuid[], p_action text DEFAULT NULL) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_code text;
BEGIN
  SELECT e.asset_code INTO v_code FROM public.ga_equipment e JOIN public.ga_po_delivery_confirmations c ON c.id = e.confirm_id
   WHERE e.id = ANY (p_ids) AND c.status IN ('PENDING', 'REPORTED') AND c.release_action IS DISTINCT FROM 'RETURN' ORDER BY e.asset_code LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'CARD_PENDING_CONFIRM: 這批設備還在等門市確認收貨，確認後才能使用（設備卡 %）。目前只能列印貼標籤', COALESCE(v_code, '');
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_guard_pending_card() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_eq uuid;
BEGIN
  IF TG_TABLE_NAME = 'ga_asset_transfers' THEN
    IF NEW.asset_type IS DISTINCT FROM 'EQUIPMENT' THEN RETURN NEW; END IF;
    v_eq := NEW.asset_id;
  ELSIF TG_TABLE_NAME = 'ga_stocktake_items' THEN
    IF NEW.equipment_id IS NULL THEN RETURN NEW; END IF;
    -- 盤點：不可納入、也不可核准套用待確認的卡（更新只擋「套用結果」那一步）。
    IF TG_OP = 'UPDATE' AND NEW.applied_at IS NOT DISTINCT FROM OLD.applied_at AND NEW.apply_result IS NOT DISTINCT FROM OLD.apply_result THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND NEW.applied_at IS NULL AND NEW.apply_result IS NULL THEN RETURN NEW; END IF;
    v_eq := NEW.equipment_id;
  ELSE
    v_eq := NEW.equipment_id;
  END IF;
  IF v_eq IS NOT NULL THEN PERFORM public.ga_assert_card_confirmed(ARRAY[v_eq], TG_TABLE_NAME); END IF;
  RETURN NEW;
END;
$function$;

-- 設備卡本身的狀態與所在位置：待確認期間不能被直接改（編輯 API、SQL 皆同）。放行（確認／代確認）是先改確認單狀態、再轉使用中，所以不受影響。
CREATE OR REPLACE FUNCTION public.ga_guard_pending_card_edit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.confirm_id IS NOT NULL AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.store_id IS DISTINCT FROM OLD.store_id OR NEW.use_department_id IS DISTINCT FROM OLD.use_department_id) THEN
    PERFORM public.ga_assert_card_confirmed(ARRAY[OLD.id], 'ga_equipment');
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_p1g_guard_edit ON public.ga_equipment;
CREATE TRIGGER trg_ga_p1g_guard_edit BEFORE UPDATE OF status, store_id, use_department_id ON public.ga_equipment FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card_edit();

DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_asset_transfers;
CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT ON public.ga_asset_transfers FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card();
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_equipment_scrap_orders;
CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT ON public.ga_equipment_scrap_orders FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card();
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_card_issue_items;
CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT ON public.ga_card_issue_items FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card();
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_stocktake_items;
CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT OR UPDATE OF applied_at, apply_result ON public.ga_stocktake_items FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card();
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_handover_items;
CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT ON public.ga_handover_items FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card();
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_custody_handover_items;
CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT ON public.ga_custody_handover_items FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card();
DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.ga_custody_holding_items;
CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT ON public.ga_custody_holding_items FOR EACH ROW EXECUTE FUNCTION public.ga_guard_pending_card();

-- 2.3 出貨對象：品項實際的出貨對象（品項有自己的就用品項的；舊直送品項用 target_store_id；其餘沿用單頭的對象）。
CREATE OR REPLACE FUNCTION public.ga_po_item_dest(p_item uuid, OUT dest_type text, OUT store_id uuid, OUT unit_id uuid) RETURNS record LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  i public.ga_purchase_order_items%ROWTYPE;
  o public.ga_purchase_orders%ROWTYPE;
BEGIN
  SELECT * INTO i FROM public.ga_purchase_order_items WHERE id = p_item;
  IF NOT FOUND THEN RETURN; END IF;
  IF i.fulfil_mode <> 'DIRECT_ASSET' THEN
    dest_type := CASE WHEN i.fulfil_mode = 'STOCK' THEN 'WAREHOUSE' END;
    RETURN;
  END IF;
  IF i.dest_type IS NOT NULL THEN dest_type := i.dest_type; store_id := i.dest_store_id; unit_id := i.dest_unit_id; RETURN; END IF;
  IF i.target_store_id IS NOT NULL THEN dest_type := 'STORE'; store_id := i.target_store_id; RETURN; END IF;
  SELECT * INTO o FROM public.ga_purchase_orders WHERE id = i.po_id;
  IF o.dest_type IN ('STORE', 'DEPARTMENT') THEN dest_type := o.dest_type; store_id := o.dest_store_id; unit_id := o.dest_unit_id; END IF;
  RETURN;
END;
$function$;

-- 對象名稱（門市簡稱或部門名稱）。
CREATE OR REPLACE FUNCTION public.ga_po_dest_label(p_type text, p_store uuid, p_unit uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT CASE p_type
    WHEN 'STORE' THEN (SELECT COALESCE(s.short_name, s.store_name::text) FROM public.stores s WHERE s.id = p_store)
    WHEN 'DEPARTMENT' THEN (SELECT COALESCE(u.short_name, u.name) FROM public.organization_units u WHERE u.id = p_unit)
    WHEN 'WAREHOUSE' THEN '總部倉庫' END; $function$;

-- 2.4 確認人：店長（store_managers 的 store_manager 身分；督導與區經理不算）；部門＝組織主管（主管、副主管、代理主管，有效期間內）或收貨人。
CREATE OR REPLACE FUNCTION public.ga_po_unit_confirmers(p_unit uuid) RETURNS TABLE (user_id uuid, kind text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT a.user_id, 'manager'::text FROM public.organization_manager_assignments a
   WHERE a.organization_unit_id = p_unit AND a.status = 'active' AND a.effective_from <= public.ga_po_today() AND (a.effective_to IS NULL OR a.effective_to >= public.ga_po_today())
  UNION
  SELECT r.user_id, 'receiver'::text FROM public.ga_dept_receivers r WHERE r.unit_id = p_unit;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_can_confirm(p_uid uuid, p_type text, p_store uuid, p_unit uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT p_uid IS NOT NULL AND CASE p_type
    WHEN 'STORE' THEN EXISTS (SELECT 1 FROM public.store_managers m WHERE m.user_id = p_uid AND m.store_id = p_store AND m.role_type = 'store_manager')
    WHEN 'DEPARTMENT' THEN EXISTS (SELECT 1 FROM public.ga_po_unit_confirmers(p_unit) x WHERE x.user_id = p_uid)
    ELSE false END; $function$;

-- 登入者是不是任何一筆待確認的確認人（導覽入口判斷用，不看有沒有待確認的單）。
CREATE OR REPLACE FUNCTION public.ga_po_is_confirmer(p_uid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT p_uid IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.store_managers m WHERE m.user_id = p_uid AND m.role_type = 'store_manager')
    OR EXISTS (SELECT 1 FROM public.organization_manager_assignments a WHERE a.user_id = p_uid AND a.status = 'active' AND a.effective_from <= public.ga_po_today() AND (a.effective_to IS NULL OR a.effective_to >= public.ga_po_today()))
    OR EXISTS (SELECT 1 FROM public.ga_dept_receivers r WHERE r.user_id = p_uid)); $function$;

-- ================================================================ 2b. 被替換的既有函式（以 DEV 現行定義為基礎，只加 GAP1G 段落）
-- ga_po_make_card 新增兩個選填參數（部門、確認單）：先刪舊簽章再建新簽章（舊呼叫端不帶新參數照常可用）。
DROP FUNCTION IF EXISTS public.ga_po_make_card(uuid, uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION public.ga_po_make_card(p_part_id uuid, p_store_id uuid, p_location_id uuid, p_serial text, p_receipt_date date, p_unit_price numeric, p_po_id uuid, p_po_item_id uuid, p_receipt_item_id uuid, p_request_id uuid, p_dept_id uuid DEFAULT NULL::uuid, p_confirm_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  v_part public.ga_parts%ROWTYPE;
  v_cat public.ga_item_categories%ROWTYPE;
  v_po public.ga_purchase_orders%ROWTYPE;
  v_item public.ga_purchase_order_items%ROWTYPE;
  v_vname text;
  v_months integer;
  v_id uuid;
  v_serial text := ga_normalize_optional_text(p_serial);
  v_gross numeric;
  v_qty integer;
  v_status text;
  v_final text;
  v_code text;
  v_loc_name text;
BEGIN
  -- 只掛一個位置：門市（到貨直送門市，使用中）或倉庫位置（入庫即建卡，庫存中）。
  IF (CASE WHEN p_store_id IS NULL THEN 0 ELSE 1 END + CASE WHEN p_location_id IS NULL THEN 0 ELSE 1 END + CASE WHEN p_dept_id IS NULL THEN 0 ELSE 1 END) <> 1 THEN
    PERFORM public.ga_po_raise(500, 'CARD_PLACE_INVALID', '建設備卡必須指定門市、部門或庫存位置其中一個');
  END IF;
  SELECT * INTO v_part FROM public.ga_parts WHERE id = p_part_id AND deleted_at IS NULL;
  IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'PART_NOT_FOUND', '要建卡的品號不存在或已被刪除'); END IF;
  IF v_part.item_category_id IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_CATEGORY_REQUIRED', '品號「' || v_part.name || '」還沒有指定品類，不能建設備卡（卡號要用品類英文碼）。請先到商品主檔指定品類');
  END IF;
  SELECT * INTO v_cat FROM public.ga_item_categories WHERE id = v_part.item_category_id;
  IF v_cat.requires_brand AND ga_normalize_optional_text(v_part.brand) IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_INCOMPLETE', '品號「' || v_part.name || '」沒有品牌，但品類「' || v_cat.name || '」要求品牌，請先到商品主檔補齊');
  END IF;
  IF v_cat.requires_model AND ga_normalize_optional_text(v_part.model) IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_INCOMPLETE', '品號「' || v_part.name || '」沒有型號，但品類「' || v_cat.name || '」要求型號，請先到商品主檔補齊');
  END IF;
  -- 最終狀態：掛倉庫位置＝庫存中；掛門市或部門＝使用中。有確認單（待門市確認）的卡先暫掛庫存中，確認後才轉使用中，序號仍照最終狀態要求。
  v_final := CASE WHEN p_location_id IS NOT NULL THEN 'IN_STOCK' ELSE 'ACTIVE' END;
  v_status := CASE WHEN p_confirm_id IS NOT NULL THEN 'IN_STOCK' ELSE v_final END;
  IF v_cat.requires_serial_number AND v_serial IS NULL AND v_final <> 'IN_STOCK' THEN
    PERFORM public.ga_po_raise(422, 'SERIAL_REQUIRED', '品號「' || v_part.name || '」的品類要求填寫序號，直接送往門市的設備卡建立時必須填序號（請在到貨列填序號）');
  END IF;
  IF v_serial IS NOT NULL AND public.ga_po_serial_conflict(v_part.id, v_serial, NULL) THEN
    PERFORM public.ga_po_raise(409, 'SERIAL_DUPLICATE', '序號「' || v_serial || '」已被同型號的其他設備使用');
  END IF;
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id;
  SELECT COALESCE(v_po.vendor_name_snapshot, (SELECT name FROM public.ga_vendors WHERE id = v_po.vendor_id)) INTO v_vname;
  v_months := CASE WHEN COALESCE(v_part.default_warranty_months, 0) > 0 THEN v_part.default_warranty_months END;
  -- 財產編號判斷用 PO 原品項的含稅單價（每基本單位；不含運費與調整分攤）與「實收品號」的品類。
  SELECT * INTO v_item FROM public.ga_purchase_order_items WHERE id = p_po_item_id;
  v_gross := public.ga_po_item_gross_unit_price_base(p_po_item_id);
  IF v_gross IS NULL THEN v_gross := p_unit_price * (1 + public.ga_wf_num('po_tax_rate', 0.05)); END IF;
  v_gross := round(v_gross, 2);
  INSERT INTO public.ga_equipment (store_id, inventory_location_id, name, brand, model, serial_number, status, purpose, specs, purchased_at, purchase_amount,
                                   has_warranty, warranty_start_date, warranty_end_date, notes, vendor_id, vendor_name_snapshot,
                                   source_purchase_order_id, source_po_item_id, source_receipt_item_id, source_dispatch_id, source_request_id,
                                   part_id, acquisition_amount_net, acquisition_amount_gross, use_department_id, confirm_id)
  VALUES (p_store_id, p_location_id, v_part.name, ga_normalize_optional_text(v_part.brand), ga_normalize_optional_text(v_part.model), v_serial, v_status,
          v_part.description, COALESCE(v_part.specs, '{}'::jsonb), p_receipt_date, p_unit_price,
          v_months IS NOT NULL, CASE WHEN v_months IS NOT NULL THEN p_receipt_date END,
          CASE WHEN v_months IS NOT NULL THEN (p_receipt_date + make_interval(months => v_months))::date END,
          '採購單 ' || v_po.po_no || ' 驗入建卡；購價為未稅單價', v_po.vendor_id, v_vname,
          p_po_id, p_po_item_id, p_receipt_item_id, NULL, p_request_id,
          v_part.id, p_unit_price, v_gross, p_dept_id, p_confirm_id)
  RETURNING id, asset_code INTO v_id, v_code;
  -- 財產編號：同一採購品項為同一批（共用流水），批次數量 = 該品項訂購數量換算成基本單位（無條件進位，至少 1）。
  v_qty := GREATEST(1, ceil(COALESCE(v_item.quantity_base, 1))::integer);
  BEGIN
    PERFORM public.ga_assign_equipment_property(v_id, 'PO_ITEM', COALESCE(p_po_item_id, gen_random_uuid()), v_qty, v_gross, NULL, NULL, NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'ASSET_CLASS_REQUIRED%' THEN
      PERFORM public.ga_po_raise(422, 'ASSET_CLASS_REQUIRED', '「' || v_part.name || '」單價達列帳或列管門檻（或屬資訊儲存設備、設施），需要財產編號，但品類「' || v_cat.name || '」還沒有資產分類碼。請先到「商品主檔設定」為這個品類設定預設資產分類碼');
    END IF;
    RAISE;
  END;
  IF p_location_id IS NOT NULL THEN SELECT name INTO v_loc_name FROM public.ga_inventory_locations WHERE id = p_location_id; END IF;
  INSERT INTO public.ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, to_store_id, reason, note, actor_id, actor_name, to_place)
  VALUES ('EQUIPMENT', v_id, v_part.name, v_code, 'CARD_CREATED', p_store_id, CASE WHEN p_confirm_id IS NOT NULL THEN '採購驗收建卡（待門市確認）' ELSE '採購驗收建卡' END, '採購單 ' || v_po.po_no, auth.uid(), ga_ws_actor_name(auth.uid()),
          COALESCE(v_loc_name, (SELECT COALESCE(short_name, store_name) FROM public.stores WHERE id = p_store_id), (SELECT COALESCE(short_name, name) FROM public.organization_units WHERE id = p_dept_id)));
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_items_apply(p_po_id uuid, p_items jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_num constant text := '^[0-9]+(\.[0-9]{1,4})?$';
  v_no integer := 0;
  v_item jsonb;
  v_pid uuid;
  v_rid uuid;
  v_sid uuid;
  v_nid uuid;
  v_part public.ga_parts%ROWTYPE;
  v_req public.ga_service_requests%ROWTYPE;
  v_name text;
  v_spec text;
  v_unit text;
  v_mode text;
  v_qty numeric;
  v_base numeric;
  v_price numeric;
  v_txt text;
  v_over text;
  v_note text;
  v_rids uuid[] := ARRAY[]::uuid[];
  v_r uuid;
  v_dtype text;
  v_dstore uuid;
  v_dunit uuid;
  v_htype text;
  v_hstore uuid;
  v_hunit uuid;
  v_etype text;
  v_estore uuid;
  v_eunit uuid;
BEGIN
  SELECT dest_type, dest_store_id, dest_unit_id INTO v_htype, v_hstore, v_hunit FROM public.ga_purchase_orders WHERE id = p_po_id;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN PERFORM public.ga_po_raise(400, 'ITEMS_INVALID', '品項必須是清單'); END IF;
  IF jsonb_array_length(p_items) = 0 THEN PERFORM public.ga_po_raise(400, 'ITEMS_REQUIRED', '請至少加入一個品項'); END IF;
  IF jsonb_array_length(p_items) > 50 THEN PERFORM public.ga_po_raise(400, 'TOO_MANY_ITEMS', '一張採購單最多 50 個品項'); END IF;
  DELETE FROM public.ga_purchase_order_items WHERE po_id = p_po_id;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_no := v_no + 1;
    v_pid := NULL; v_rid := NULL; v_sid := NULL; v_part := NULL;
    IF jsonb_typeof(v_item) <> 'object' THEN PERFORM public.ga_po_raise(400, 'ITEM_INVALID', '第 ' || v_no || ' 項格式錯誤'); END IF;
    -- 料件
    v_txt := ga_normalize_optional_text(v_item->>'part_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'ITEM_INVALID', '第 ' || v_no || ' 項的料件格式錯誤'); END IF;
      v_pid := v_txt::uuid;
      SELECT * INTO v_part FROM public.ga_parts WHERE id = v_pid AND deleted_at IS NULL;
      IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'PART_NOT_FOUND', '第 ' || v_no || ' 項的料件不存在或已被刪除'); END IF;
      IF NOT v_part.is_active THEN PERFORM public.ga_po_raise(409, 'PART_INACTIVE', '第 ' || v_no || ' 項的料件「' || v_part.name || '」已停用'); END IF;
    END IF;
    -- 名稱、規格、單位
    v_name := ga_normalize_optional_text(v_item->>'item_name');
    IF v_name IS NULL AND v_pid IS NOT NULL THEN v_name := v_part.name; END IF;
    IF v_name IS NULL THEN PERFORM public.ga_po_raise(400, 'ITEM_NAME_REQUIRED', '第 ' || v_no || ' 項請選擇料件或填寫品名'); END IF;
    IF length(v_name) > 200 THEN PERFORM public.ga_po_raise(400, 'ITEM_NAME_TOO_LONG', '第 ' || v_no || ' 項品名不可超過 200 字'); END IF;
    v_spec := ga_normalize_optional_text(v_item->>'spec');
    IF v_spec IS NOT NULL AND length(v_spec) > 200 THEN PERFORM public.ga_po_raise(400, 'SPEC_TOO_LONG', '第 ' || v_no || ' 項規格不可超過 200 字'); END IF;
    v_unit := ga_normalize_optional_text(v_item->>'unit');
    IF v_pid IS NOT NULL THEN
      IF v_unit IS NULL THEN v_unit := v_part.base_unit; END IF;
      IF v_unit <> v_part.base_unit AND NOT (v_part.purchase_unit IS NOT NULL AND v_unit = v_part.purchase_unit AND v_part.purchase_to_base_rate > 0) THEN
        PERFORM public.ga_po_raise(422, 'INVALID_UNIT', '第 ' || v_no || ' 項的單位只能是料件的基本單位「' || v_part.base_unit || '」' || COALESCE('或採購單位「' || v_part.purchase_unit || '」', ''));
      END IF;
    ELSE
      IF v_unit IS NULL THEN v_unit := '個'; END IF;
      IF length(v_unit) > 20 THEN PERFORM public.ga_po_raise(400, 'UNIT_TOO_LONG', '第 ' || v_no || ' 項單位不可超過 20 字'); END IF;
    END IF;
    -- 數量與單價
    v_txt := ga_normalize_optional_text(v_item->>'quantity');
    IF v_txt IS NULL OR v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '第 ' || v_no || ' 項數量必須大於 0，最多 4 位小數'); END IF;
    v_qty := v_txt::numeric;
    IF v_qty <= 0 OR v_qty > 999999999 THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '第 ' || v_no || ' 項數量必須大於 0，最多 4 位小數'); END IF;
    v_txt := ga_normalize_optional_text(COALESCE(v_item->>'unit_price', '0'));
    IF v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_PRICE', '第 ' || v_no || ' 項單價必須是 0 以上的數字，最多 4 位小數'); END IF;
    v_price := v_txt::numeric;
    IF v_price > 99999999 THEN PERFORM public.ga_po_raise(400, 'INVALID_PRICE', '第 ' || v_no || ' 項單價過大'); END IF;
    v_base := v_qty;
    IF v_pid IS NOT NULL AND v_unit <> v_part.base_unit THEN v_base := round(v_qty * v_part.purchase_to_base_rate, 4); END IF;
    -- 處理方式
    v_mode := COALESCE(ga_normalize_optional_text(v_item->>'fulfil_mode'), CASE WHEN v_pid IS NOT NULL THEN 'STOCK' ELSE 'NO_STOCK' END);
    IF v_mode NOT IN ('STOCK', 'DIRECT_ASSET', 'NO_STOCK') THEN PERFORM public.ga_po_raise(400, 'INVALID_FULFIL_MODE', '第 ' || v_no || ' 項的處理方式錯誤'); END IF;
    IF v_mode IN ('STOCK', 'DIRECT_ASSET') AND v_pid IS NULL THEN PERFORM public.ga_po_raise(422, 'PART_REQUIRED', '第 ' || v_no || ' 項要' || CASE WHEN v_mode = 'STOCK' THEN '入總部庫存' ELSE '到貨直送門市' END || '，必須選擇商品主檔的品號（只有「只登錄到貨」的品項，例如運費、安裝費，可以只填自由品名）'); END IF;
    -- GAP1G 出貨對象：品項自己的 dest_type 優先；舊式（到貨直送＋門市）視為指定門市；其餘沿用單頭預設的出貨對象。
    v_dtype := upper(ga_normalize_optional_text(v_item->>'dest_type'));
    IF v_dtype = 'INHERIT' THEN v_dtype := NULL; END IF;
    v_dstore := NULL; v_dunit := NULL; v_sid := NULL;
    IF v_dtype IS NOT NULL AND v_dtype NOT IN ('WAREHOUSE', 'STORE', 'DEPARTMENT') THEN PERFORM public.ga_po_raise(400, 'DEST_INVALID', '第 ' || v_no || ' 項的出貨對象只能是總部倉庫、總部部門或指定門市'); END IF;
    v_txt := ga_normalize_optional_text(v_item->>'dest_store_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'DEST_INVALID', '第 ' || v_no || ' 項的出貨門市格式錯誤'); END IF;
      v_dstore := v_txt::uuid;
    END IF;
    v_txt := ga_normalize_optional_text(v_item->>'dest_unit_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'DEST_INVALID', '第 ' || v_no || ' 項的出貨部門格式錯誤'); END IF;
      v_dunit := v_txt::uuid;
    END IF;
    IF v_mode <> 'NO_STOCK' AND v_dtype IS NOT NULL THEN
      v_mode := CASE WHEN v_dtype = 'WAREHOUSE' THEN 'STOCK' ELSE 'DIRECT_ASSET' END;
    ELSIF v_mode = 'DIRECT_ASSET' AND v_dtype IS NULL THEN
      v_txt := ga_normalize_optional_text(v_item->>'target_store_id');
      IF v_txt IS NOT NULL THEN
        IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'TARGET_STORE_REQUIRED', '第 ' || v_no || ' 項要到貨直送門市，請選擇送往的門市'); END IF;
        v_dtype := 'STORE'; v_dstore := v_txt::uuid;
      END IF;
    END IF;
    IF v_mode = 'NO_STOCK' THEN v_dtype := NULL; END IF;
    IF v_dtype IS NULL OR v_dtype = 'WAREHOUSE' THEN v_dstore := NULL; v_dunit := NULL;
    ELSIF v_dtype = 'STORE' THEN v_dunit := NULL;
    ELSE v_dstore := NULL; END IF;
    IF v_dtype = 'STORE' AND v_dstore IS NULL THEN PERFORM public.ga_po_raise(400, 'TARGET_STORE_REQUIRED', '第 ' || v_no || ' 項要到貨直送門市，請選擇送往的門市'); END IF;
    IF v_dtype = 'DEPARTMENT' AND v_dunit IS NULL THEN PERFORM public.ga_po_raise(400, 'TARGET_UNIT_REQUIRED', '第 ' || v_no || ' 項要送往總部部門，請選擇部門'); END IF;
    IF v_mode = 'DIRECT_ASSET' THEN
      v_etype := COALESCE(v_dtype, v_htype);
      IF v_etype IS NULL OR v_etype = 'WAREHOUSE' THEN PERFORM public.ga_po_raise(400, 'TARGET_STORE_REQUIRED', '第 ' || v_no || ' 項要到貨直送，請選擇送往的門市或部門（或在採購單單頭設定預設出貨對象）'); END IF;
      IF v_dtype IS NULL THEN v_estore := v_hstore; v_eunit := v_hunit; ELSE v_estore := v_dstore; v_eunit := v_dunit; END IF;
      IF v_etype = 'STORE' THEN
        IF v_estore IS NULL OR NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_estore AND is_active) THEN PERFORM public.ga_po_raise(422, 'TARGET_STORE_INVALID', '第 ' || v_no || ' 項送往的門市不存在或已停用'); END IF;
        v_sid := v_estore;
      ELSE
        IF v_eunit IS NULL OR NOT EXISTS (SELECT 1 FROM public.organization_units WHERE id = v_eunit AND status = 'active') THEN PERFORM public.ga_po_raise(422, 'TARGET_UNIT_INVALID', '第 ' || v_no || ' 項送往的部門不存在或已停用'); END IF;
      END IF;
      IF v_base <> trunc(v_base) THEN PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_INTEGER', '第 ' || v_no || ' 項要建設備卡，數量（換算基本單位後）必須是整數'); END IF;
    END IF;
    -- 需求單連結
    v_txt := ga_normalize_optional_text(v_item->>'request_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'ITEM_INVALID', '第 ' || v_no || ' 項的需求單格式錯誤'); END IF;
      v_rid := v_txt::uuid;
      SELECT * INTO v_req FROM public.ga_service_requests WHERE id = v_rid AND deleted_at IS NULL;
      IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'REQUEST_NOT_FOUND', '第 ' || v_no || ' 項連到的需求單不存在或已被刪除'); END IF;
      IF v_req.main_status IN ('COMPLETED', 'REJECTED', 'CANCELED') THEN PERFORM public.ga_po_raise(409, 'REQUEST_CLOSED', '第 ' || v_no || ' 項連到的需求單（' || v_req.request_no || '）已結案、駁回或取消，不能再開採購單'); END IF;
      IF v_req.request_type = 'REPAIR' THEN PERFORM public.ga_po_raise(422, 'REPAIR_NOT_PURCHASE', '第 ' || v_no || ' 項連到的需求單（' || v_req.request_no || '）是維修單，不能走採購'); END IF;
      IF v_req.part_id IS NOT NULL AND v_pid IS NOT NULL AND v_req.part_id <> v_pid THEN
        PERFORM public.ga_po_raise(422, 'REQUEST_PART_MISMATCH', '第 ' || v_no || ' 項的料件和需求單（' || v_req.request_no || '）指定的料件不同');
      END IF;
      IF NOT (v_rid = ANY (v_rids)) THEN v_rids := array_append(v_rids, v_rid); END IF;
    END IF;
    v_over := ga_normalize_optional_text(v_item->>'over_request_reason');
    IF v_over IS NOT NULL AND length(v_over) > 200 THEN PERFORM public.ga_po_raise(400, 'REASON_TOO_LONG', '第 ' || v_no || ' 項超量原因不可超過 200 字'); END IF;
    v_note := ga_normalize_optional_text(v_item->>'notes');
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN PERFORM public.ga_po_raise(400, 'NOTES_TOO_LONG', '第 ' || v_no || ' 項備註不可超過 500 字'); END IF;
    INSERT INTO public.ga_purchase_order_items (po_id, line_no, part_id, item_name, spec, unit, quantity, quantity_base, unit_price, line_amount, request_id,
                                                fulfil_mode, target_store_id, over_request_reason, notes, dest_type, dest_store_id, dest_unit_id)
    VALUES (p_po_id, v_no, v_pid, v_name, v_spec, v_unit, v_qty, v_base, v_price, round(v_qty * v_price), v_rid,
            v_mode, v_sid, v_over, v_note, v_dtype, v_dstore, v_dunit)
    RETURNING id INTO v_nid;
    PERFORM public.ga_ib1_item_incl(p_po_id, v_no); -- GAIB1-S3
    -- 到貨直送門市只許要建卡的品項（含稅單價判斷；03/04/05 單價不到門檻就是數量庫存，不能直送）。
    IF v_mode = 'DIRECT_ASSET' AND NOT public.ga_part_needs_card(v_pid, public.ga_po_item_gross_unit_price_base(v_nid)) THEN
      PERFORM public.ga_po_raise(422, 'DIRECT_NOT_CARD', '第 ' || v_no || ' 項「' || v_name || '」不需要建設備卡（品類或單價未達建卡條件），不能選「到貨直送門市」，請改為入總部庫存');
    END IF;
  END LOOP;
  -- 需求量加總（依需求單排序取鎖，避免死結）
  FOR v_r IN SELECT x FROM unnest(v_rids) x ORDER BY x LOOP
    PERFORM public.ga_po_check_request_limit(p_po_id, v_r);
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_header_apply(p_po_id uuid, p_header jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_txt text;
  v_date date;
  v_dt text;
  v_ds uuid;
  v_du uuid;
BEGIN
  IF p_header ? 'vendor_id' THEN
    v_txt := ga_normalize_optional_text(p_header->>'vendor_id');
    IF v_txt IS NULL THEN
      UPDATE public.ga_purchase_orders SET vendor_id = NULL WHERE id = p_po_id AND vendor_id IS NOT NULL;
    ELSE
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'INVALID_VENDOR', '供應商格式錯誤'); END IF;
      PERFORM public.ga_po_check_vendor(v_txt::uuid);
      UPDATE public.ga_purchase_orders SET vendor_id = v_txt::uuid WHERE id = p_po_id AND vendor_id IS DISTINCT FROM v_txt::uuid;
    END IF;
  END IF;
  IF p_header ? 'receiving_location_id' THEN
    v_txt := ga_normalize_optional_text(p_header->>'receiving_location_id');
    IF v_txt IS NULL THEN
      UPDATE public.ga_purchase_orders SET receiving_location_id = NULL WHERE id = p_po_id AND receiving_location_id IS NOT NULL;
    ELSE
      IF v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'INVALID_LOCATION', '收貨位置格式錯誤'); END IF;
      PERFORM public.ga_po_check_location(v_txt::uuid);
      UPDATE public.ga_purchase_orders SET receiving_location_id = v_txt::uuid WHERE id = p_po_id AND receiving_location_id IS DISTINCT FROM v_txt::uuid;
    END IF;
  END IF;
  IF p_header ? 'expected_delivery_date' THEN
    v_txt := ga_normalize_optional_text(p_header->>'expected_delivery_date');
    IF v_txt IS NOT NULL AND v_txt !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN PERFORM public.ga_po_raise(400, 'INVALID_DATE', '預計到貨日格式錯誤（YYYY-MM-DD）'); END IF;
    BEGIN
      v_date := v_txt::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      PERFORM public.ga_po_raise(400, 'INVALID_DATE', '預計到貨日不是有效的日期');
    END;
    UPDATE public.ga_purchase_orders SET expected_delivery_date = v_date WHERE id = p_po_id AND expected_delivery_date IS DISTINCT FROM v_date;
  END IF;
  IF p_header ? 'notes' THEN
    v_txt := ga_normalize_optional_text(p_header->>'notes');
    IF v_txt IS NOT NULL AND length(v_txt) > 1000 THEN PERFORM public.ga_po_raise(400, 'NOTES_TOO_LONG', '備註不可超過 1000 字'); END IF;
    UPDATE public.ga_purchase_orders SET notes = v_txt WHERE id = p_po_id AND notes IS DISTINCT FROM v_txt;
  END IF;
  IF p_header ? 'source_request_id' THEN
    v_txt := ga_normalize_optional_text(p_header->>'source_request_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid OR NOT EXISTS (SELECT 1 FROM public.ga_service_requests WHERE id = v_txt::uuid AND deleted_at IS NULL) THEN
        PERFORM public.ga_po_raise(404, 'REQUEST_NOT_FOUND', '找不到來源需求單');
      END IF;
    END IF;
    UPDATE public.ga_purchase_orders SET source_request_id = v_txt::uuid WHERE id = p_po_id AND source_request_id IS DISTINCT FROM v_txt::uuid;
  END IF;
  IF p_header ? 'purchase_review_id' THEN
    v_txt := ga_normalize_optional_text(p_header->>'purchase_review_id');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* c_uuid OR NOT EXISTS (SELECT 1 FROM public.ga_purchase_reviews WHERE id = v_txt::uuid AND deleted_at IS NULL) THEN
        PERFORM public.ga_po_raise(404, 'REVIEW_NOT_FOUND', '找不到採購評估');
      END IF;
    END IF;
    UPDATE public.ga_purchase_orders SET purchase_review_id = v_txt::uuid WHERE id = p_po_id AND purchase_review_id IS DISTINCT FROM v_txt::uuid;
  END IF;
  -- GAP1G：預設出貨對象（總部倉庫／總部部門／指定門市）。品項可個別覆蓋。
  IF p_header ? 'dest_type' THEN
    v_dt := upper(COALESCE(ga_normalize_optional_text(p_header->>'dest_type'), 'WAREHOUSE'));
    v_ds := NULL; v_du := NULL;
    IF v_dt NOT IN ('WAREHOUSE', 'STORE', 'DEPARTMENT') THEN PERFORM public.ga_po_raise(400, 'DEST_INVALID', '預設出貨對象只能是總部倉庫、總部部門或指定門市'); END IF;
    IF v_dt = 'STORE' THEN
      v_txt := ga_normalize_optional_text(p_header->>'dest_store_id');
      IF v_txt IS NULL OR v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'TARGET_STORE_REQUIRED', '預設出貨對象選了指定門市，請選擇門市'); END IF;
      v_ds := v_txt::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_ds AND is_active) THEN PERFORM public.ga_po_raise(422, 'TARGET_STORE_INVALID', '預設出貨的門市不存在或已停用'); END IF;
    ELSIF v_dt = 'DEPARTMENT' THEN
      v_txt := ga_normalize_optional_text(p_header->>'dest_unit_id');
      IF v_txt IS NULL OR v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'TARGET_UNIT_REQUIRED', '預設出貨對象選了總部部門，請選擇部門'); END IF;
      v_du := v_txt::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.organization_units WHERE id = v_du AND status = 'active') THEN PERFORM public.ga_po_raise(422, 'TARGET_UNIT_INVALID', '預設出貨的部門不存在或已停用'); END IF;
    END IF;
    UPDATE public.ga_purchase_orders SET dest_type = v_dt, dest_store_id = v_ds, dest_unit_id = v_du
     WHERE id = p_po_id AND (dest_type IS DISTINCT FROM v_dt OR dest_store_id IS DISTINCT FROM v_ds OR dest_unit_id IS DISTINCT FROM v_du);
    -- 沿用單頭的品項（品項自己沒設對象）：同步刷新舊欄位 target_store_id，避免只改單頭時品項還送到舊門市。
    UPDATE public.ga_purchase_order_items SET target_store_id = CASE WHEN v_dt = 'STORE' THEN v_ds END
     WHERE po_id = p_po_id AND fulfil_mode = 'DIRECT_ASSET' AND dest_type IS NULL AND target_store_id IS DISTINCT FROM (CASE WHEN v_dt = 'STORE' THEN v_ds END);
  END IF;
  -- GAIB1-S2
  PERFORM public.ga_ib1_po_header_ext(p_po_id, p_header);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_check_ready(p_po_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  v_po public.ga_purchase_orders%ROWTYPE;
  v_it record;
  v_r uuid;
  v_req public.ga_service_requests%ROWTYPE;
  v_dt text;
  v_ds uuid;
  v_du uuid;
BEGIN
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id;
  IF NOT EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id) THEN PERFORM public.ga_po_raise(400, 'ITEMS_REQUIRED', '請至少加入一個品項'); END IF;
  IF v_po.vendor_id IS NULL THEN PERFORM public.ga_po_raise(422, 'VENDOR_REQUIRED', '請先選擇供應商'); END IF;
  PERFORM public.ga_po_check_vendor(v_po.vendor_id);
  FOR v_it IN SELECT i.*, p.is_active AS part_active, p.deleted_at AS part_deleted
                FROM public.ga_purchase_order_items i LEFT JOIN public.ga_parts p ON p.id = i.part_id WHERE i.po_id = p_po_id ORDER BY i.line_no LOOP
    IF v_it.unit_price <= 0 THEN PERFORM public.ga_po_raise(422, 'PRICE_REQUIRED', '第 ' || v_it.line_no || ' 項還沒有填單價（單價要大於 0）'); END IF;
    IF v_it.part_id IS NOT NULL AND (v_it.part_deleted IS NOT NULL OR NOT v_it.part_active) THEN
      PERFORM public.ga_po_raise(409, 'PART_INACTIVE', '第 ' || v_it.line_no || ' 項的料件已停用或刪除，請修改品項');
    END IF;
    IF v_it.fulfil_mode = 'STOCK' AND v_po.receiving_location_id IS NULL THEN
      PERFORM public.ga_po_raise(422, 'RECEIVING_LOCATION_REQUIRED', '有品項要入總部庫存，請先選擇收貨位置');
    END IF;
    IF v_it.fulfil_mode = 'DIRECT_ASSET' THEN
      SELECT x.dest_type, x.store_id, x.unit_id INTO v_dt, v_ds, v_du FROM public.ga_po_item_dest(v_it.id) x;
      IF v_dt = 'STORE' THEN
        IF v_ds IS NULL OR NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_ds AND is_active) THEN
          PERFORM public.ga_po_raise(422, 'TARGET_STORE_INVALID', '第 ' || v_it.line_no || ' 項送往的門市已停用');
        END IF;
      ELSIF v_dt = 'DEPARTMENT' THEN
        IF v_du IS NULL OR NOT EXISTS (SELECT 1 FROM public.organization_units WHERE id = v_du AND status = 'active') THEN
          PERFORM public.ga_po_raise(422, 'TARGET_UNIT_INVALID', '第 ' || v_it.line_no || ' 項送往的部門已停用');
        END IF;
      ELSE
        PERFORM public.ga_po_raise(422, 'TARGET_STORE_REQUIRED', '第 ' || v_it.line_no || ' 項要到貨直送，請選擇送往的門市或部門');
      END IF;
      -- 到貨直送門市只許要建卡的品項（01、02、06、07，或 03/04/05 單價達門檻／資訊儲存）。
      IF NOT public.ga_part_needs_card(v_it.part_id, public.ga_po_item_gross_unit_price_base(v_it.id)) THEN
        PERFORM public.ga_po_raise(422, 'DIRECT_NOT_CARD', '第 ' || v_it.line_no || ' 項不需要建設備卡，不能選「到貨直送門市」，請改為入總部庫存');
      END IF;
    END IF;
  END LOOP;
  IF v_po.receiving_location_id IS NOT NULL THEN PERFORM public.ga_po_check_location(v_po.receiving_location_id); END IF;
  FOR v_r IN SELECT DISTINCT request_id FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND request_id IS NOT NULL ORDER BY 1 LOOP
    SELECT * INTO v_req FROM public.ga_service_requests WHERE id = v_r;
    IF NOT FOUND OR v_req.deleted_at IS NOT NULL OR v_req.main_status IN ('COMPLETED', 'REJECTED', 'CANCELED') THEN
      PERFORM public.ga_po_raise(409, 'REQUEST_CLOSED', '連到的需求單' || COALESCE('（' || v_req.request_no || '）', '') || '已結案、駁回、取消或刪除，請修改品項');
    END IF;
    PERFORM public.ga_po_check_request_limit(p_po_id, v_r);
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_data(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  v_uid uuid := auth.uid();
  v_billing boolean := public.ga_po_can_vendor(v_uid);
  v_po public.ga_purchase_orders%ROWTYPE;
  v_obj jsonb;
  v_vend public.ga_vendors%ROWTYPE;
  v_items jsonb;
  v_events jsonb;
BEGIN
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_obj := to_jsonb(v_po) - 'create_key' - 'create_hash' - 'vendor_tax_id_snapshot' - 'vendor_payment_terms_snapshot';
  IF v_po.vendor_id IS NOT NULL THEN SELECT * INTO v_vend FROM public.ga_vendors WHERE id = v_po.vendor_id; END IF;
  v_obj := v_obj || jsonb_build_object(
    'status_label', public.ga_po_status_label(v_po.status),
    'vendor_name', COALESCE(v_po.vendor_name_snapshot, v_vend.name),
    'vendor_current_name', v_vend.name,
    'vendor_current_status', v_vend.status,
    'vendor_billing_visible', v_billing,
    -- 已下訂用下訂當時的快照，草稿階段顯示廠商目前資料；兩者都只給有廠商檢視或管理權限者。
    'vendor_tax_id', CASE WHEN v_billing THEN CASE WHEN v_po.ordered_at IS NOT NULL THEN v_po.vendor_tax_id_snapshot ELSE v_vend.tax_id END END,
    'vendor_payment_terms', CASE WHEN v_billing THEN CASE WHEN v_po.ordered_at IS NOT NULL THEN v_po.vendor_payment_terms_snapshot ELSE v_vend.payment_terms END END,
    'source_request_no', (SELECT request_no FROM public.ga_service_requests WHERE id = v_po.source_request_id),
    'receiving_location_name', (SELECT name FROM public.ga_inventory_locations WHERE id = v_po.receiving_location_id),
    'dest_label', public.ga_po_dest_label(v_po.dest_type, v_po.dest_store_id, v_po.dest_unit_id),
    'created_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.created_by),
    'submitted_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.submitted_by),
    'approved_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.approved_by),
    'ordered_by_name', (SELECT full_name FROM public.profiles WHERE id = v_po.ordered_by));
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', i.id, 'line_no', i.line_no, 'part_id', i.part_id, 'part_name', p.name, 'part_code', p.part_code, 'dpos_code', p.dpos_code, 'item_name', i.item_name, 'spec', i.spec, 'unit', i.unit,
      'quantity', i.quantity, 'quantity_base', i.quantity_base, 'base_unit', p.base_unit, 'unit_price', i.unit_price, 'line_amount', i.line_amount, 'unit_price_gross', i.unit_price_gross, 'line_gross', i.line_gross, /* GAIB1-S3 */
      'request_id', i.request_id, 'request_no', r.request_no, 'fulfil_mode', i.fulfil_mode, 'target_store_id', i.target_store_id, 'target_store_name', s.store_name,
      'dest_type', i.dest_type, 'dest_store_id', i.dest_store_id, 'dest_unit_id', i.dest_unit_id,
      'effective_dest_type', (SELECT x.dest_type FROM public.ga_po_item_dest(i.id) x),
      'dest_label', (SELECT public.ga_po_dest_label(x.dest_type, x.store_id, x.unit_id) FROM public.ga_po_item_dest(i.id) x),
      'needs_card', public.ga_part_needs_card(i.part_id, public.ga_po_item_gross_unit_price_base(i.id)), 'over_request_reason', i.over_request_reason,
      'received_qty', i.received_qty, 'dispatched_qty', i.dispatched_qty, 'notes', i.notes) ORDER BY i.line_no), '[]'::jsonb)
    INTO v_items
    FROM public.ga_purchase_order_items i
    LEFT JOIN public.ga_parts p ON p.id = i.part_id
    LEFT JOIN public.ga_service_requests r ON r.id = i.request_id
    LEFT JOIN public.stores s ON s.id = i.target_store_id
   WHERE i.po_id = p_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', e.id, 'event_type', e.event_type, 'from_status', e.from_status, 'to_status', e.to_status, 'actor_id', e.actor_id,
      'actor_name', (SELECT full_name FROM public.profiles WHERE id = e.actor_id), 'note', e.note, 'payload', e.payload, 'created_at', e.created_at) ORDER BY e.created_at, e.id), '[]'::jsonb)
    INTO v_events FROM public.ga_purchase_order_events e WHERE e.po_id = p_id;
  RETURN v_obj || public.ga_ib1_po_data_ext(p_id) /* GAIB1-S2 */ || jsonb_build_object('items', v_items, 'events', v_events, 'confirmations', public.ga_po_confirmations_of_po(p_id));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_receipt_data(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  v_r public.ga_purchase_receipts%ROWTYPE;
  v_items jsonb;
BEGIN
  SELECT * INTO v_r FROM public.ga_purchase_receipts WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', ri.id, 'po_item_id', ri.po_item_id, 'line_no', i.line_no, 'item_name', i.item_name, 'unit', i.unit, 'fulfil_mode', i.fulfil_mode,
      'delivered_qty', ri.delivered_qty, 'accepted_qty', ri.accepted_qty, 'rejected_qty', ri.rejected_qty, 'accepted_base', ri.accepted_base,
      'reason', ri.reason, 'received_part_id', ri.received_part_id, 'received_part_name', rp.name, 'location_id', ri.location_id, 'location_name', l.name,
      'change_reason', ri.change_reason, 'inventory_transaction_id', ri.inventory_transaction_id, 'dispatched_qty', ri.dispatched_qty,
      'equipment', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'asset_code', e.asset_code, 'name', e.name, 'store_id', e.store_id, 'serial_number', e.serial_number,
                                    'onboarding_status', e.onboarding_status, 'warranty_start_date', e.warranty_start_date,
                                    'status', e.status, 'confirm_id', e.confirm_id, 'confirm_status', (SELECT c.status FROM public.ga_po_delivery_confirmations c WHERE c.id = e.confirm_id), 'use_department_id', e.use_department_id, 'inventory_location_id', e.inventory_location_id, 'property_type', e.property_type, 'property_no', e.property_no) ORDER BY e.asset_code NULLS LAST, e.created_at, e.id), '[]'::jsonb)
                      FROM public.ga_equipment e WHERE e.source_receipt_item_id = ri.id AND e.source_dispatch_id IS NULL AND e.deleted_at IS NULL)
    ) ORDER BY i.line_no), '[]'::jsonb)
    INTO v_items
    FROM public.ga_purchase_receipt_items ri
    JOIN public.ga_purchase_order_items i ON i.id = ri.po_item_id
    LEFT JOIN public.ga_parts rp ON rp.id = ri.received_part_id
    LEFT JOIN public.ga_inventory_locations l ON l.id = ri.location_id
   WHERE ri.receipt_id = p_id;
  RETURN (to_jsonb(v_r) - 'idempotency_key' - 'payload_hash' - 'void_key') || jsonb_build_object(
    'created_by_name', (SELECT full_name FROM public.profiles WHERE id = v_r.created_by), 'items', v_items) || public.ga_ib1_receipt_data_ext(p_id) /* GAIB1-S3 */ || jsonb_build_object('confirmations', public.ga_po_confirmations_of_receipt(p_id));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_po_receive(p_po_id uuid, p_header jsonb, p_lines jsonb, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_num constant text := '^[0-9]+(\.[0-9]{1,4})?$';
  v_uid uuid := auth.uid();
  v_perm jsonb;
  v_key text := ga_normalize_optional_text(p_key);
  v_hash text;
  v_header jsonb := COALESCE(p_header, '{}'::jsonb);
  v_prev public.ga_purchase_receipts%ROWTYPE;
  v_po public.ga_purchase_orders%ROWTYPE;
  v_today date := public.ga_po_today();
  v_date date;
  v_txt text;
  v_dn text;
  v_note text;
  v_rid uuid;
  v_rno text;
  v_line jsonb;
  v_no integer := 0;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_item public.ga_purchase_order_items%ROWTYPE;
  v_part public.ga_parts%ROWTYPE;
  v_rpart public.ga_parts%ROWTYPE;
  v_iid uuid;
  v_deliv numeric;
  v_acc numeric;
  v_remain numeric;
  v_ratio numeric;
  v_acc_base numeric;
  v_reason text;
  v_chg text;
  v_loc uuid;
  v_utype text;
  v_card boolean;
  v_gross numeric;
  v_ser jsonb;
  v_serial text;
  v_cards_total integer := 0;
  v_res jsonb;
  v_riid uuid;
  v_txid uuid;
  v_occ timestamptz;
  v_k integer;
  v_price numeric;
  v_new_status text;
  v_summary jsonb := '[]'::jsonb;
  v_reqs uuid[] := ARRAY[]::uuid[];
  v_r uuid;
  v_dt text;
  v_ds uuid;
  v_du uuid;
  v_cid uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_perm := public.ga_po_perm_error(v_uid);
  IF v_perm IS NOT NULL THEN RETURN v_perm; END IF;
  IF v_key IS NULL OR length(v_key) > 64 THEN RETURN public.ga_po_err(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少防重複識別碼（最長 64 字），請重新整理畫面後再送出'); END IF;
  IF jsonb_typeof(v_header) <> 'object' THEN RETURN public.ga_po_err(400, 'HEADER_INVALID', '到貨資料格式錯誤'); END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN RETURN public.ga_po_err(400, 'LINES_REQUIRED', '請至少登錄一個品項的到貨'); END IF;
  IF jsonb_array_length(p_lines) > 50 THEN RETURN public.ga_po_err(400, 'TOO_MANY_ITEMS', '一次最多登錄 50 個品項'); END IF;
  v_hash := md5(jsonb_build_object('po', p_po_id, 'h', v_header, 'l', p_lines)::text);
  BEGIN
    SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這張採購單'); END IF;
    -- 重送（同識別）：鎖住採購單後再查，併發的同識別請求會依序拿到同一份結果。
    SELECT * INTO v_prev FROM public.ga_purchase_receipts WHERE idempotency_key = v_key;
    IF FOUND THEN
      IF v_prev.payload_hash = v_hash AND v_prev.po_id = p_po_id THEN
        RETURN jsonb_build_object('ok', true, 'status', 200, 'idempotent_replay', true, 'data', public.ga_po_receipt_data(v_prev.id), 'po', public.ga_po_data(p_po_id));
      END IF;
      RETURN public.ga_po_err(409, 'IDEMPOTENCY_CONFLICT', '這個送出識別碼已被另一筆不同內容的到貨使用，請重新整理畫面後再送出');
    END IF;
    IF v_po.status NOT IN ('ORDERED', 'PARTIALLY_RECEIVED') THEN
      RETURN public.ga_po_err(409, 'INVALID_STATE', CASE v_po.status WHEN 'RECEIVED' THEN '這張採購單已經全部到貨，不能再登錄到貨' WHEN 'CLOSED' THEN '這張採購單已結案，不能再登錄到貨'
        WHEN 'CANCELED' THEN '這張採購單已取消，不能登錄到貨' ELSE '目前狀態是「' || public.ga_po_status_label(v_po.status) || '」，還沒有下訂，不能登錄到貨' END, jsonb_build_object('current_status', v_po.status));
    END IF;
    -- 到貨日（台北，不可未來，不可早於下訂日）
    v_txt := ga_normalize_optional_text(v_header->>'received_date');
    IF v_txt IS NULL THEN v_date := v_today;
    ELSE
      IF v_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN PERFORM public.ga_po_raise(400, 'DATE_INVALID', '到貨日期格式錯誤（YYYY-MM-DD）'); END IF;
      BEGIN v_date := v_txt::date; EXCEPTION WHEN OTHERS THEN PERFORM public.ga_po_raise(400, 'DATE_INVALID', '到貨日期不存在'); END;
      IF v_date > v_today THEN PERFORM public.ga_po_raise(400, 'FUTURE_DATE', '到貨日期不可晚於今天'); END IF;
      -- 實際下訂日（補登可早於採購單建立日）；舊單沒有 ordered_on 時退回下訂事件時間的台北日期。
      IF COALESCE(v_po.ordered_on, (v_po.ordered_at AT TIME ZONE 'Asia/Taipei')::date) IS NOT NULL
         AND v_date < COALESCE(v_po.ordered_on, (v_po.ordered_at AT TIME ZONE 'Asia/Taipei')::date) THEN
        PERFORM public.ga_po_raise(422, 'DATE_BEFORE_ORDER', '到貨日期不可早於下訂日（' || to_char(COALESCE(v_po.ordered_on, (v_po.ordered_at AT TIME ZONE 'Asia/Taipei')::date), 'YYYY-MM-DD') || '）');
      END IF;
    END IF;
    v_dn := ga_normalize_optional_text(v_header->>'delivery_note_no');
    IF v_dn IS NOT NULL AND length(v_dn) > 60 THEN PERFORM public.ga_po_raise(400, 'DELIVERY_NOTE_TOO_LONG', '送貨單號不可超過 60 字'); END IF;
    v_note := ga_normalize_optional_text(v_header->>'notes');
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN PERFORM public.ga_po_raise(400, 'NOTES_TOO_LONG', '備註不可超過 500 字'); END IF;
    v_rno := public.ga_next_receipt_no();
    INSERT INTO public.ga_purchase_receipts (receipt_no, po_id, received_date, delivery_note_no, notes, idempotency_key, payload_hash, created_by)
    VALUES (v_rno, p_po_id, v_date, v_dn, v_note, v_key, v_hash, v_uid) RETURNING id INTO v_rid;
    v_occ := CASE WHEN v_date = v_today THEN NULL ELSE ((v_date::timestamp + time '12:00') AT TIME ZONE 'Asia/Taipei') END;
    -- 內部流程旗標：ga_ws_inv_post 只在這個旗標存在時才接受參考單據（交易內有效）。
    PERFORM set_config('app.ga_inv_internal_post', 'true', true);
    -- 審查修正：建卡前依「品類＋取得日期」排序預先取鎖（與 ga_next_card_no 的鎖同一把、同一交易可重入），避免兩張同時驗收、品類順序相反的採購單互卡死結。
    FOR v_txt IN SELECT DISTINCT c.code || to_char(COALESCE(v_date, v_today), 'YYYYMMDD') 
                    FROM public.ga_purchase_order_items i JOIN public.ga_parts pp ON pp.id = i.part_id JOIN public.ga_item_categories c ON c.id = pp.item_category_id
                   WHERE i.po_id = p_po_id ORDER BY 1 LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('ga_card:' || v_txt, 0));
    END LOOP;

    FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      v_no := v_no + 1;
      IF jsonb_typeof(v_line) <> 'object' THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列格式錯誤'); END IF;
      v_txt := ga_normalize_optional_text(v_line->>'po_item_id');
      IF v_txt IS NULL OR v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列缺少品項'); END IF;
      v_iid := v_txt::uuid;
      IF v_iid = ANY (v_seen) THEN PERFORM public.ga_po_raise(400, 'DUPLICATE_ITEM', '同一個品項在這次到貨中重複出現，請合併成一列'); END IF;
      v_seen := array_append(v_seen, v_iid);
      SELECT * INTO v_item FROM public.ga_purchase_order_items WHERE id = v_iid AND po_id = p_po_id FOR UPDATE;
      IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'ITEM_NOT_FOUND', '第 ' || v_no || ' 列的品項不屬於這張採購單'); END IF;
      -- 數量
      v_txt := ga_normalize_optional_text(v_line->>'delivered_qty');
      IF v_txt IS NULL OR v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '「' || v_item.item_name || '」的到貨量必須大於 0，最多 4 位小數'); END IF;
      v_deliv := v_txt::numeric;
      IF v_deliv <= 0 THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '「' || v_item.item_name || '」的到貨量必須大於 0，最多 4 位小數'); END IF;
      v_txt := ga_normalize_optional_text(v_line->>'accepted_qty');
      IF v_txt IS NULL THEN v_acc := v_deliv;
      ELSE
        IF v_txt !~ c_num THEN PERFORM public.ga_po_raise(400, 'INVALID_QUANTITY', '「' || v_item.item_name || '」的驗入量必須是 0 以上的數字，最多 4 位小數'); END IF;
        v_acc := v_txt::numeric;
      END IF;
      IF v_acc > v_deliv THEN PERFORM public.ga_po_raise(400, 'ACCEPTED_EXCEEDS_DELIVERED', '「' || v_item.item_name || '」的驗入量（' || public.ga_po_fmt(v_acc) || '）不可大於到貨量（' || public.ga_po_fmt(v_deliv) || '）'); END IF;
      v_remain := v_item.quantity - v_item.received_qty;
      IF v_deliv > v_remain THEN
        PERFORM public.ga_po_raise(409, 'OVER_RECEIVE', '「' || v_item.item_name || '」的到貨量 ' || public.ga_po_fmt(v_deliv) || ' 超過剩餘可收量 ' || public.ga_po_fmt(v_remain) || '（訂購 ' || public.ga_po_fmt(v_item.quantity) || '、已驗入 ' || public.ga_po_fmt(v_item.received_qty) || '）',
          jsonb_build_object('po_item_id', v_iid, 'remaining', v_remain));
      END IF;
      -- 原因：只有破損或拒收（驗入量小於到貨量）要填；分批到貨（到貨量小於剩餘可收量）不用填（2026-11-16 驗收決定）
      v_reason := ga_normalize_optional_text(v_line->>'reason');
      IF v_reason IS NOT NULL AND length(v_reason) > 200 THEN PERFORM public.ga_po_raise(400, 'REASON_TOO_LONG', '原因不可超過 200 字'); END IF;
      IF v_acc < v_deliv AND v_reason IS NULL THEN
        PERFORM public.ga_po_raise(400, 'REASON_REQUIRED', '「' || v_item.item_name || '」有破損或拒收（驗入量小於到貨量），必須填寫原因');
      END IF;
      v_chg := ga_normalize_optional_text(v_line->>'change_reason');
      IF v_chg IS NOT NULL AND length(v_chg) > 200 THEN PERFORM public.ga_po_raise(400, 'REASON_TOO_LONG', '變更原因不可超過 200 字'); END IF;
      v_ratio := v_item.quantity_base / v_item.quantity;
      v_acc_base := round(v_acc * v_ratio, 4);
      v_loc := NULL; v_rpart := NULL; v_utype := NULL; v_txid := NULL;

      v_card := false; v_ser := NULL;
      IF v_item.fulfil_mode IN ('STOCK', 'DIRECT_ASSET') THEN
        IF v_item.fulfil_mode = 'STOCK' THEN
          -- 收貨位置：預設採購單收貨位置，要改須填變更原因
          v_txt := ga_normalize_optional_text(v_line->>'location_id');
          IF v_txt IS NOT NULL AND v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列的收貨位置格式錯誤'); END IF;
          v_loc := COALESCE(v_txt::uuid, v_po.receiving_location_id);
          IF v_loc IS NULL THEN PERFORM public.ga_po_raise(422, 'RECEIVING_LOCATION_REQUIRED', '「' || v_item.item_name || '」要入庫存，請選擇收貨位置'); END IF;
          PERFORM public.ga_po_check_location(v_loc);
          IF v_loc IS DISTINCT FROM v_po.receiving_location_id AND v_chg IS NULL THEN
            PERFORM public.ga_po_raise(400, 'CHANGE_REASON_REQUIRED', '「' || v_item.item_name || '」改了收貨位置（與採購單不同），必須填寫變更原因');
          END IF;
        ELSIF ga_normalize_optional_text(v_line->>'location_id') IS NOT NULL THEN
          PERFORM public.ga_po_raise(400, 'LINE_INVALID', '「' || v_item.item_name || '」是到貨直送門市，不能指定收貨位置');
        END IF;
        -- 收到的品號：預設採購單的品號，改收替代品須填變更原因（卡品項也可以改收替代品）
        v_txt := ga_normalize_optional_text(v_line->>'received_part_id');
        IF v_txt IS NOT NULL AND v_txt !~* c_uuid THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '第 ' || v_no || ' 列的收到料件格式錯誤'); END IF;
        SELECT * INTO v_rpart FROM public.ga_parts WHERE id = COALESCE(v_txt::uuid, v_item.part_id) AND deleted_at IS NULL;
        IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'PART_NOT_FOUND', '「' || v_item.item_name || '」收到的料件不存在或已被刪除'); END IF;
        IF NOT v_rpart.is_active THEN PERFORM public.ga_po_raise(409, 'PART_INACTIVE', '料件「' || v_rpart.name || '」已停用，不能驗入'); END IF;
        IF v_rpart.id IS DISTINCT FROM v_item.part_id AND v_chg IS NULL THEN
          PERFORM public.ga_po_raise(400, 'CHANGE_REASON_REQUIRED', '「' || v_item.item_name || '」改收了替代料件（與採購單不同），必須填寫變更原因');
        END IF;
        v_utype := public.ga_po_unit_type(v_rpart.id, v_item.unit);
        IF v_utype IS NULL THEN
          PERFORM public.ga_po_raise(422, 'SUBSTITUTE_UNIT_MISMATCH', '料件「' || v_rpart.name || '」沒有「' || v_item.unit || '」這個單位（基本單位 ' || v_rpart.base_unit || COALESCE('、採購單位 ' || v_rpart.purchase_unit, '') || '），不能用來驗入這個品項');
        END IF;
        -- 驗入的基本單位量用「實際入帳料件」現在的換算率，與庫存過帳一致（不用開單當時的換算比）。
        v_acc_base := round(v_acc * CASE v_utype WHEN 'PURCHASE' THEN v_rpart.purchase_to_base_rate ELSE 1 END, 4);
        -- 要不要建卡：實收品號的品類，加上 PO 原品項的含稅單價（03、04、05 依門檻；01、02、06、07 一律建卡）。
        v_gross := public.ga_po_item_gross_unit_price_base(v_iid);
        v_card := public.ga_part_needs_card(v_rpart.id, v_gross);
        IF v_item.fulfil_mode = 'DIRECT_ASSET' AND NOT v_card THEN
          PERFORM public.ga_po_raise(422, 'DIRECT_NOT_CARD', '「' || v_rpart.name || '」不需要建設備卡，不能到貨直送門市，請改為入總部庫存');
        END IF;
        IF v_card THEN
          IF v_acc_base <> trunc(v_acc_base) THEN
            PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_INTEGER', '「' || v_item.item_name || '」要建設備卡，驗入量換算成基本單位後必須是整數');
          END IF;
          IF v_acc_base > 200 THEN
            PERFORM public.ga_po_raise(422, 'ASSET_QUANTITY_LIMIT', '「' || v_item.item_name || '」單次最多建 200 張設備卡，請分次登錄到貨');
          END IF;
        END IF;
        -- 序號（選填；建卡才收；筆數不可超過卡數）
        v_ser := v_line->'serials';
        IF v_ser IS NOT NULL AND jsonb_typeof(v_ser) <> 'null' THEN
          IF NOT v_card THEN PERFORM public.ga_po_raise(400, 'LINE_INVALID', '「' || v_item.item_name || '」不建設備卡，不能填序號'); END IF;
          IF jsonb_typeof(v_ser) <> 'array' THEN PERFORM public.ga_po_raise(400, 'SERIALS_INVALID', '「' || v_item.item_name || '」的序號清單格式錯誤'); END IF;
          IF jsonb_array_length(v_ser) > v_acc_base THEN PERFORM public.ga_po_raise(400, 'TOO_MANY_SERIALS', '「' || v_item.item_name || '」的序號筆數（' || jsonb_array_length(v_ser) || '）不可超過建卡張數（' || public.ga_po_fmt(v_acc_base) || '）'); END IF;
        END IF;
      ELSE
        IF ga_normalize_optional_text(v_line->>'location_id') IS NOT NULL OR ga_normalize_optional_text(v_line->>'received_part_id') IS NOT NULL THEN
          PERFORM public.ga_po_raise(400, 'LINE_INVALID', '「' || v_item.item_name || '」不入庫存，不能指定收貨位置或收到的料件');
        END IF;
      END IF;

      INSERT INTO public.ga_purchase_receipt_items (receipt_id, po_item_id, delivered_qty, accepted_qty, rejected_qty, accepted_base, reason, received_part_id, location_id, change_reason)
      VALUES (v_rid, v_iid, v_deliv, v_acc, v_deliv - v_acc, v_acc_base, v_reason, v_rpart.id, v_loc, v_chg) RETURNING id INTO v_riid;

      IF v_card AND v_acc_base > 0 THEN
        -- 入庫即建卡：每件一張卡。到貨直送門市／部門的卡掛門市或部門（先暫掛庫存中，待確認）；其餘掛收貨位置（庫存中），不入數量庫存。
        v_price := round(v_item.unit_price / v_ratio, 2);
        -- GAP1G：直送門市／部門的卡，每次到貨每個出貨對象建立（或沿用）一筆待確認，卡暫掛庫存中、確認後才轉使用中。
        v_dt := NULL; v_ds := NULL; v_du := NULL; v_cid := NULL;
        IF v_item.fulfil_mode = 'DIRECT_ASSET' THEN
          SELECT x.dest_type, x.store_id, x.unit_id INTO v_dt, v_ds, v_du FROM public.ga_po_item_dest(v_iid) x;
          IF v_dt IS NULL OR v_dt NOT IN ('STORE', 'DEPARTMENT') OR (v_dt = 'STORE' AND v_ds IS NULL) OR (v_dt = 'DEPARTMENT' AND v_du IS NULL) THEN
            PERFORM public.ga_po_raise(422, 'TARGET_STORE_REQUIRED', '「' || v_item.item_name || '」沒有出貨對象，請先修正採購單');
          END IF;
          v_cid := public.ga_po_confirm_get_or_create(p_po_id, v_rid, v_dt, v_ds, v_du, v_date, v_uid);
        END IF;
        FOR v_k IN 1..v_acc_base::integer LOOP
          v_serial := CASE WHEN v_ser IS NOT NULL AND jsonb_typeof(v_ser) = 'array' THEN ga_normalize_optional_text(v_ser ->> (v_k - 1)) END;
          PERFORM public.ga_po_make_card(v_rpart.id, CASE WHEN v_dt = 'STORE' THEN v_ds END,
            CASE WHEN v_item.fulfil_mode = 'STOCK' THEN v_loc END, v_serial, v_date, v_price, p_po_id, v_iid, v_riid, v_item.request_id,
            CASE WHEN v_dt = 'DEPARTMENT' THEN v_du END, v_cid);
        END LOOP;
        v_cards_total := v_cards_total + v_acc_base::integer;
        IF v_cid IS NOT NULL THEN UPDATE public.ga_po_delivery_confirmations SET card_count = card_count + v_acc_base::integer, updated_at = clock_timestamp() WHERE id = v_cid; END IF;
      ELSIF v_item.fulfil_mode = 'STOCK' AND v_acc > 0 THEN
        v_res := public.ga_ws_inv_post('RECEIPT', v_loc, v_rpart.id, v_acc, v_utype, '採購到貨驗入：' || v_rno, v_note,
          v_key || ':RC:' || v_iid::text, v_occ, 'GA_PURCHASE_ORDER', p_po_id,
          jsonb_build_object('po_no', v_po.po_no, 'receipt_no', v_rno, 'po_item_id', v_iid, 'receipt_item_id', v_riid));
        IF (v_res->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION '%', v_res::text USING ERRCODE = 'GA001'; END IF;
        v_txid := (v_res->'data'->>'transaction_id')::uuid;
        UPDATE public.ga_purchase_receipt_items SET inventory_transaction_id = v_txid WHERE id = v_riid;
      END IF;

      UPDATE public.ga_purchase_order_items SET received_qty = received_qty + v_acc WHERE id = v_iid;
      IF v_acc > 0 AND v_item.request_id IS NOT NULL AND NOT (v_item.request_id = ANY (v_reqs)) THEN v_reqs := array_append(v_reqs, v_item.request_id); END IF;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('po_item_id', v_iid, 'item_name', v_item.item_name, 'delivered_qty', v_deliv, 'accepted_qty', v_acc,
        'fulfil_mode', v_item.fulfil_mode, 'reason', v_reason, 'change_reason', v_chg, 'cards_created', CASE WHEN v_card THEN v_acc_base ELSE 0 END));
    END LOOP;
    PERFORM set_config('app.ga_inv_internal_post', 'false', true);

    IF NOT EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND received_qty < quantity) THEN v_new_status := 'RECEIVED';
    ELSIF EXISTS (SELECT 1 FROM public.ga_purchase_order_items WHERE po_id = p_po_id AND received_qty > 0) THEN v_new_status := 'PARTIALLY_RECEIVED';
    ELSE v_new_status := v_po.status; END IF;
    UPDATE public.ga_purchase_orders SET status = v_new_status, updated_by = v_uid WHERE id = p_po_id;
    PERFORM public.ga_po_event(p_po_id, 'receive', v_po.status, v_new_status, v_uid, v_note,
      jsonb_build_object('receipt_id', v_rid, 'receipt_no', v_rno, 'received_date', v_date, 'delivery_note_no', v_dn, 'lines', v_summary));
    FOR v_r IN SELECT x FROM unnest(v_reqs) x ORDER BY x LOOP
      PERFORM public.ga_po_request_timeline(v_r, 'PURCHASE_ORDER_RECEIVED', '採購單 ' || v_po.po_no || ' 到貨驗入（' || v_rno || '）', NULL,
        jsonb_build_object('po_id', p_po_id, 'po_no', v_po.po_no, 'receipt_no', v_rno), v_uid);
    END LOOP;
    PERFORM public.ga_ib1_receive_ext(p_po_id, v_rid, v_uid); -- GAIB1-S3
    RETURN jsonb_build_object('ok', true, 'status', 201, 'idempotent_replay', false, 'cards_created', v_cards_total, 'data', public.ga_po_receipt_data(v_rid), 'po', public.ga_po_data(p_po_id));
  EXCEPTION WHEN OTHERS THEN
    RETURN public.ga_po_catch(SQLERRM, SQLSTATE);
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_transfer_create(p_type text, p_asset_id uuid, p_to_store_id uuid, p_reason text, p_note text DEFAULT NULL::text, p_to_kind text DEFAULT 'STORE'::text, p_to_department_id uuid DEFAULT NULL::uuid, p_to_custodian_id uuid DEFAULT NULL::uuid, p_to_location_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_a jsonb;
  v_eq record;
  v_from_kind text := 'STORE';
  v_from_store uuid;
  v_from_dept uuid;
  v_from_loc uuid;
  v_from_cust uuid;
  v_to_kind text := COALESCE(NULLIF(btrim(COALESCE(p_to_kind, '')), ''), 'STORE');
  v_to_store uuid;
  v_to_dept uuid;
  v_to_loc uuid;
  v_to_cust uuid;
  v_from_place text;
  v_to_place text;
  v_counts jsonb;
  v_id uuid := gen_random_uuid();
  v_no text;
  v_status text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF p_type <> 'EQUIPMENT' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資產類型錯誤（設施已併入設備，請用設備卡發起設備轉移單）'); END IF;
  IF NOT ga_ws_equipment_manage_ok(v_uid, p_asset_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限');
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入轉移原因'); END IF;
  IF char_length(v_reason) > 200 OR char_length(COALESCE(v_note, '')) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉移原因不可超過 200 字、備註不可超過 500 字');
  END IF;
  IF v_to_kind NOT IN ('STORE', 'DEPARTMENT', 'WAREHOUSE') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入地點類型錯誤'); END IF;
  -- 第二批 D10：管理分類 07 的設備卡（設施）也只能轉到門市（入庫建卡掛倉庫、需求單出庫轉門市不受此限）。
  IF p_type = 'EQUIPMENT' AND v_to_kind <> 'STORE' AND public.ga_equipment_is_facility(p_asset_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'FACILITY_STORE_ONLY', 'error', '設施只能轉到門市');
  END IF;
  v_a := ga_ws_lock_asset(p_type, p_asset_id);
  IF v_a IS NULL OR (v_a->>'deleted_at') IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到資料'); END IF;
  v_status := v_a->>'status';
  IF v_status = 'SCRAPPED' OR (v_a->>'qr_revoked_at') IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '已報廢或已作廢 QR 的資產不能轉移，請先恢復使用');
  END IF;
  -- 轉出端（目前所在）：門市、總部使用單位，或倉庫（庫存位置）
  v_from_store := (v_a->>'store_id')::uuid;
  IF p_type = 'EQUIPMENT' THEN
    SELECT store_id, use_department_id, inventory_location_id, custodian_employee_id INTO v_eq FROM ga_equipment WHERE id = p_asset_id;
    v_from_store := v_eq.store_id;
    v_from_cust := v_eq.custodian_employee_id;
    IF v_eq.store_id IS NOT NULL THEN v_from_kind := 'STORE';
    ELSIF v_eq.use_department_id IS NOT NULL THEN v_from_kind := 'DEPARTMENT'; v_from_dept := v_eq.use_department_id; v_from_loc := v_eq.inventory_location_id;
    ELSE v_from_kind := 'WAREHOUSE'; v_from_loc := v_eq.inventory_location_id; END IF;
  END IF;
  -- 轉入端
  IF v_to_kind = 'STORE' THEN
    IF p_to_store_id IS NULL OR NOT ga_is_store_active(p_to_store_id) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的門市'); END IF;
    IF p_to_store_id = v_from_store THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入門市與目前所屬門市相同'); END IF;
    v_to_store := p_to_store_id;
  ELSIF v_to_kind = 'DEPARTMENT' THEN
    IF p_to_department_id IS NULL OR NOT EXISTS (SELECT 1 FROM organization_units WHERE id = p_to_department_id AND status = 'active') THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的使用單位');
    END IF;
    IF p_to_custodian_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM store_employees WHERE id = p_to_custodian_id AND is_active) THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '找不到這位在職的保管人');
    END IF;
    IF v_eq.store_id IS NULL AND v_eq.use_department_id IS NOT DISTINCT FROM p_to_department_id AND v_eq.custodian_employee_id IS NOT DISTINCT FROM p_to_custodian_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入的使用單位與保管人跟目前相同');
    END IF;
    v_to_dept := p_to_department_id;
    v_to_cust := p_to_custodian_id;
  ELSE
    IF p_to_location_id IS NULL OR NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE id = p_to_location_id AND deleted_at IS NULL AND is_active) THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇啟用中的庫存位置');
    END IF;
    IF v_eq.store_id IS NULL AND v_eq.use_department_id IS NULL AND v_eq.inventory_location_id IS NOT DISTINCT FROM p_to_location_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '轉入的庫存位置跟目前相同');
    END IF;
    v_to_loc := p_to_location_id;
  END IF;
  IF EXISTS (SELECT 1 FROM ga_asset_transfers WHERE asset_type = p_type AND asset_id = p_asset_id AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_TRANSFER', 'error', '這項資產已有進行中的轉移單');
  END IF;
  IF p_type = 'EQUIPMENT' AND EXISTS (SELECT 1 FROM ga_equipment_scrap_orders WHERE equipment_id = p_asset_id AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'OPEN_SCRAP', 'error', '這項資產有進行中的報廢單，請先處理');
  END IF;
  -- 審查修正：庫存中的卡轉到門市或部門會變「使用中」，品類要求序號就必須已填；先擋並回白話訊息（原本到店長收貨那一步才丟原始例外）。
  IF p_type = 'EQUIPMENT' AND v_status = 'IN_STOCK' AND v_to_kind IN ('STORE', 'DEPARTMENT') AND EXISTS (
       SELECT 1 FROM ga_equipment e JOIN ga_parts pp ON pp.id = e.part_id JOIN ga_item_categories cc ON cc.id = pp.item_category_id
        WHERE e.id = p_asset_id AND cc.requires_serial_number AND e.serial_number IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'SERIAL_REQUIRED', 'error', '此品類要求填寫序號，請先在設備卡補填序號，再轉出倉庫');
  END IF;
  -- GAP1G：待門市確認的卡不能轉移（只能列印貼標籤）。
  IF p_type = 'EQUIPMENT' AND public.ga_card_pending_confirm(p_asset_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CARD_PENDING_CONFIRM', 'error', '這批設備還在等門市確認收貨，確認後才能轉移（目前只能列印貼標籤）');
  END IF;
  v_counts := ga_ws_open_order_count(p_type, p_asset_id);
  v_from_place := ga_place_label(v_from_kind, v_from_store, v_from_dept, v_from_loc, CASE WHEN v_from_kind = 'DEPARTMENT' THEN v_from_cust END);
  v_to_place := ga_place_label(v_to_kind, v_to_store, v_to_dept, v_to_loc, v_to_cust);
  v_no := 'AT' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('ga_asset_transfer_no_seq')::text, 4, '0');
  INSERT INTO ga_asset_transfers (id, transfer_no, asset_type, asset_id, asset_name, asset_code, from_store_id, to_store_id, reason, note,
                                  open_request_count, requested_by, requested_by_name,
                                  from_kind, from_department_id, from_location_id, from_place, to_kind, to_department_id, to_location_id, to_custodian_id, to_place)
  VALUES (v_id, v_no, p_type, p_asset_id, v_a->>'name', v_a->>'code', v_from_store, v_to_store, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid),
          v_from_kind, v_from_dept, v_from_loc, v_from_place, v_to_kind, v_to_dept, v_to_loc, v_to_cust, v_to_place);
  INSERT INTO ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, from_store_id, to_store_id, transfer_id, reason, note,
                               open_request_count, actor_id, actor_name, from_place, to_place)
  VALUES (p_type, p_asset_id, v_a->>'name', v_a->>'code', 'TRANSFER_REQUESTED', v_from_store, v_to_store, v_id, v_reason, v_note,
          (v_counts->>'open_count')::integer, v_uid, ga_ws_actor_name(v_uid), v_from_place, v_to_place);
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object(
    'id', v_id, 'transfer_no', v_no, 'status', 'PENDING_HANDOVER', 'open_count', (v_counts->>'open_count')::integer, 'from_place', v_from_place, 'to_place', v_to_place));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_scrap_equipment_problem(p_equipment uuid, p_ignore_order uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  e record;
  v_no text;
BEGIN
  SELECT id, status, deleted_at INTO e FROM ga_equipment WHERE id = p_equipment;
  IF NOT FOUND OR e.deleted_at IS NOT NULL THEN RETURN '找不到這台設備'; END IF;
  IF e.status = 'SCRAPPED' THEN RETURN '這台設備已經是報廢狀態'; END IF;
  IF public.ga_card_pending_confirm(p_equipment) THEN RETURN '這台設備還在等門市確認收貨，確認後才能報廢（目前只能列印貼標籤）'; END IF;
  IF e.status NOT IN ('ACTIVE', 'IN_STOCK') THEN RETURN '只有「使用中」或「庫存中」的設備可以開報廢單'; END IF;
  SELECT transfer_no INTO v_no FROM ga_asset_transfers WHERE asset_type = 'EQUIPMENT' AND asset_id = p_equipment AND status IN ('PENDING_HANDOVER', 'PENDING_RECEIVE') LIMIT 1;
  IF v_no IS NOT NULL THEN RETURN format('這台設備有進行中的轉移單 %s，請先取消轉移單', v_no); END IF;
  SELECT scrap_no INTO v_no FROM ga_equipment_scrap_orders
   WHERE equipment_id = p_equipment AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL') AND id IS DISTINCT FROM p_ignore_order LIMIT 1;
  IF v_no IS NOT NULL THEN RETURN format('這台設備已經有進行中的報廢單 %s', v_no); END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_stocktake_create(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_payload->>'name', ''));
  v_type text := COALESCE(NULLIF(p_payload->>'stocktake_type', ''), 'FULL');
  v_pct integer;
  v_base date;
  v_note text := NULLIF(btrim(COALESCE(p_payload->>'note', '')), '');
  v_actor text;
  v_plan uuid := gen_random_uuid();
  v_no text;
  v_n integer;
  s jsonb;
  v_kind text;
  v_id uuid;
  v_label text;
  v_unit uuid;
  v_eq integer := 0;
  v_qt integer := 0;
  v_c integer;
  v_seen text[] := ARRAY[]::text[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED: 請先登入'; END IF;
  IF NOT has_permission(v_uid, 'general_affairs.stocktake.manage') THEN RAISE EXCEPTION 'PERMISSION_DENIED: 沒有建立盤點計畫的權限'; END IF;
  IF v_name = '' OR char_length(v_name) > 80 THEN RAISE EXCEPTION 'BAD_REQUEST: 請填寫盤點名稱（80 字內）'; END IF;
  IF v_type NOT IN ('FULL', 'SAMPLE') THEN RAISE EXCEPTION 'BAD_REQUEST: 盤點類型只能是全盤或抽盤'; END IF;
  IF v_type = 'SAMPLE' THEN
    BEGIN v_pct := (p_payload->>'sample_percent')::integer; EXCEPTION WHEN OTHERS THEN v_pct := NULL; END;
    IF v_pct IS NULL OR v_pct < 1 OR v_pct > 99 THEN RAISE EXCEPTION 'BAD_REQUEST: 抽盤比例請填 1 到 99'; END IF;
  END IF;
  BEGIN v_base := COALESCE(NULLIF(p_payload->>'base_date', '')::date, current_date); EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'BAD_REQUEST: 基準日格式錯誤'; END;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RAISE EXCEPTION 'BAD_REQUEST: 備註請在 500 字內'; END IF;
  IF jsonb_typeof(p_payload->'scopes') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'scopes') NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'BAD_REQUEST: 請至少選一個盤點範圍（門市、部門或倉庫）';
  END IF;
  v_actor := ga_ws_actor_name(v_uid);

  PERFORM pg_advisory_xact_lock(hashtextextended('ga_stocktake_plan_no', 0));
  SELECT count(*) + 1 INTO v_n FROM public.ga_stocktake_plans WHERE plan_no LIKE 'ST' || to_char(now(), 'YYYYMMDD') || '-%';
  v_no := 'ST' || to_char(now(), 'YYYYMMDD') || '-' || lpad(v_n::text, 3, '0');

  INSERT INTO public.ga_stocktake_plans (id, plan_no, name, base_date, stocktake_type, sample_percent, note, created_by, created_by_name)
  VALUES (v_plan, v_no, v_name, v_base, v_type, v_pct, v_note, v_uid, v_actor);

  FOR s IN SELECT * FROM jsonb_array_elements(p_payload->'scopes') LOOP
    v_kind := s->>'kind';
    BEGIN v_id := (s->>'id')::uuid; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'BAD_REQUEST: 盤點範圍格式錯誤'; END;
    IF v_kind NOT IN ('STORE', 'DEPARTMENT', 'LOCATION') THEN RAISE EXCEPTION 'BAD_REQUEST: 盤點範圍只能是門市、部門或倉庫'; END IF;
    IF (v_kind || ':' || v_id::text) = ANY (v_seen) THEN CONTINUE; END IF;
    v_seen := v_seen || (v_kind || ':' || v_id::text);
    IF v_kind = 'STORE' THEN
      SELECT store_code || ' ' || COALESCE(short_name, store_name) INTO v_label FROM public.stores WHERE id = v_id;
    ELSIF v_kind = 'DEPARTMENT' THEN
      SELECT name INTO v_label FROM public.organization_units WHERE id = v_id;
    ELSE
      SELECT COALESCE(code || ' ', '') || name INTO v_label FROM public.ga_inventory_locations WHERE id = v_id AND deleted_at IS NULL;
    END IF;
    IF v_label IS NULL THEN RAISE EXCEPTION 'NOT_FOUND: 找不到盤點範圍（門市、部門或倉庫可能已被刪除）'; END IF;

    INSERT INTO public.ga_stocktake_units (plan_id, unit_kind, store_id, department_id, location_id, label)
    VALUES (v_plan, v_kind, CASE WHEN v_kind = 'STORE' THEN v_id END, CASE WHEN v_kind = 'DEPARTMENT' THEN v_id END, CASE WHEN v_kind = 'LOCATION' THEN v_id END, v_label)
    RETURNING id INTO v_unit;

    -- 設備快照（逐件）：未刪除、未報廢、未退役；同一件設備在同一份計畫只算一次。
    WITH cand AS (
      SELECT e.id, row_number() OVER (ORDER BY random()) AS rn, count(*) OVER () AS total
      FROM public.ga_equipment e
      WHERE e.deleted_at IS NULL AND e.status NOT IN ('SCRAPPED', 'RETIRED')
        AND ((v_kind = 'STORE' AND e.store_id = v_id) OR (v_kind = 'DEPARTMENT' AND e.use_department_id = v_id) OR (v_kind = 'LOCATION' AND e.inventory_location_id = v_id))
        AND NOT EXISTS (SELECT 1 FROM public.ga_stocktake_items x WHERE x.plan_id = v_plan AND x.equipment_id = e.id)
        AND NOT public.ga_card_pending_confirm(e.id)
    )
    INSERT INTO public.ga_stocktake_items (plan_id, unit_id, item_kind, equipment_id, item_name, asset_code, property_no, brand_model, serial_number, snap_status, snap_location, snap_custodian)
    SELECT v_plan, v_unit, 'EQUIPMENT', e.id, e.name, e.asset_code, e.property_no, NULLIF(concat_ws(' ', e.brand, e.model), ''), e.serial_number, e.status,
           NULLIF(concat_ws(' / ', COALESCE(st.short_name, st.store_name), cv.use_department_name, cv.location_name, e.area, e.location_detail), ''), cv.custodian_name
    FROM cand c
    JOIN public.ga_equipment e ON e.id = c.id
    LEFT JOIN public.stores st ON st.id = e.store_id
    LEFT JOIN public.ga_equipment_custody_v cv ON cv.equipment_id = e.id
    WHERE v_type = 'FULL' OR c.rn <= ceil(c.total * v_pct / 100.0);
    GET DIAGNOSTICS v_c = ROW_COUNT;
    v_eq := v_eq + v_c;

    -- 數量品項快照：門市單位 = 該門市的庫存位置；倉庫單位 = 該位置；部門單位沒有數量品項。
    IF v_kind IN ('STORE', 'LOCATION') THEN
      WITH cand AS (
        SELECT b.id, row_number() OVER (ORDER BY random()) AS rn, count(*) OVER () AS total
        FROM public.ga_inventory_balances b
        JOIN public.ga_inventory_locations l ON l.id = b.location_id AND l.deleted_at IS NULL
        JOIN public.ga_parts p ON p.id = b.part_id AND p.deleted_at IS NULL
        WHERE ((v_kind = 'STORE' AND l.store_id = v_id) OR (v_kind = 'LOCATION' AND l.id = v_id))
          AND NOT EXISTS (SELECT 1 FROM public.ga_stocktake_items x WHERE x.plan_id = v_plan AND x.item_kind = 'QUANTITY' AND x.part_id = b.part_id AND x.inventory_location_id = b.location_id)
      )
      INSERT INTO public.ga_stocktake_items (plan_id, unit_id, item_kind, item_name, snap_location, part_id, inventory_location_id, part_code, base_unit, system_qty)
      SELECT v_plan, v_unit, 'QUANTITY', p.name, COALESCE(l.code || ' ', '') || l.name, b.part_id, b.location_id, p.part_code, p.base_unit, b.quantity_base
      FROM cand c
      JOIN public.ga_inventory_balances b ON b.id = c.id
      JOIN public.ga_inventory_locations l ON l.id = b.location_id
      JOIN public.ga_parts p ON p.id = b.part_id
      WHERE v_type = 'FULL' OR c.rn <= ceil(c.total * v_pct / 100.0);
      GET DIAGNOSTICS v_c = ROW_COUNT;
      v_qt := v_qt + v_c;
    END IF;
  END LOOP;

  IF v_eq + v_qt = 0 THEN RAISE EXCEPTION 'EMPTY_SNAPSHOT: 這個範圍內沒有可盤點的設備或庫存品項，請換一個範圍'; END IF;
  UPDATE public.ga_stocktake_plans SET snapshot_equipment_count = v_eq, snapshot_quantity_count = v_qt WHERE id = v_plan;
  INSERT INTO public.ga_stocktake_events (plan_id, event_type, to_status, actor_id, actor_name, payload)
  VALUES (v_plan, 'CREATED', 'COUNTING', v_uid, v_actor, jsonb_build_object('equipment', v_eq, 'quantity', v_qt, 'type', v_type, 'sample_percent', v_pct));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_plan, 'plan_no', v_no, 'equipment_count', v_eq, 'quantity_count', v_qt));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_stocktake_err(SQLERRM, SQLSTATE);
END $function$;

CREATE OR REPLACE FUNCTION public.ga_ws_handover_create(p_store_id uuid, p_out_user_id uuid, p_in_user_id uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  v_uid uuid := auth.uid();
  v_out text;
  v_in text;
  v_id uuid;
  v_no text;
  v_count integer;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有建立交接單的權限'); END IF;
  IF p_store_id IS NULL OR p_out_user_id IS NULL OR p_in_user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇門市、交出店長與接收店長'); END IF;
  IF p_out_user_id = p_in_user_id THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '交出店長與接收店長不能是同一個人'); END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註最多 500 字'); END IF;
  IF NOT EXISTS (SELECT 1 FROM stores WHERE id = p_store_id AND is_active) THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到這間門市，或門市已停用'); END IF;
  v_out := ga_handover_person_name(p_out_user_id);
  v_in := ga_handover_person_name(p_in_user_id);
  IF v_out IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交出店長的帳號'); END IF;
  IF v_in IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到接收店長的帳號'); END IF;
  IF NOT EXISTS (SELECT 1 FROM store_managers WHERE store_id = p_store_id AND user_id = p_out_user_id AND role_type = 'store_manager') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', format('%s 不是這間門市目前的店長，請重新選擇交出店長', v_out));
  END IF;
  IF NOT ga_handover_user_can_sign(p_out_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', format('%s 還沒有「店長交接點收簽名」權限，請先請管理員開通', v_out));
  END IF;
  IF NOT ga_handover_user_can_sign(p_in_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', format('%s 還沒有「店長交接點收簽名」權限，請先請管理員開通', v_in));
  END IF;
  IF EXISTS (SELECT 1 FROM ga_handover_orders WHERE store_id = p_store_id AND status IN ('PENDING_SIGN', 'WAITING_CLOSE')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這間門市已經有進行中的交接單，請先結案或取消', 'code', 'OPEN_HANDOVER');
  END IF;
  v_no := 'SH' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('public.ga_handover_no_seq')::text, 4, '0');
  INSERT INTO ga_handover_orders (handover_no, store_id, out_user_id, out_name, in_user_id, in_name, note, created_by, created_by_name)
  VALUES (v_no, p_store_id, p_out_user_id, v_out, p_in_user_id, v_in, v_note, v_uid, ga_ws_actor_name(v_uid)) RETURNING id INTO v_id;
  INSERT INTO ga_handover_items (order_id, equipment_id, asset_code, property_no, name, brand, model, serial_number, equipment_status, sort_order)
  SELECT v_id, e.id, e.asset_code, e.property_no, e.name, e.brand, e.model, e.serial_number, e.status, (row_number() OVER (ORDER BY e.asset_code NULLS LAST, e.name, e.id))::integer
    FROM ga_equipment e WHERE e.store_id = p_store_id AND e.deleted_at IS NULL AND e.status <> 'SCRAPPED' AND NOT public.ga_card_pending_confirm(e.id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM ga_handover_log('STORE', v_id, 'CREATED', v_uid, v_note, jsonb_build_object('item_count', v_count, 'out_user_id', p_out_user_id, 'in_user_id', p_in_user_id));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_id, 'handover_no', v_no, 'item_count', v_count));
END $function$;

CREATE OR REPLACE FUNCTION public.ga_p1c_line_dims(p_src text, p_pr uuid, p_key text, p_store uuid, p_expense_type text, p_el jsonb DEFAULT NULL::jsonb, p_po uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
/* GAP1G */
DECLARE
  s jsonb := public.ga_p1c_stash_get(p_pr, p_key);
  v_type text;
  v_id uuid;
  v_label text;
  v_note text;
  v_cat uuid;
  v_stores uuid[];
  v_dests text[];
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
    -- GAP1G：以品項實際出貨對象為準（單頭預設與品項覆蓋都算）：只有一個對象就預設帶入（門市帶門市、部門帶部門）；混合多個對象不預設，由人手選。
    SELECT array_agg(DISTINCT d.dest_type || ':' || COALESCE(d.store_id, d.unit_id)::text) INTO v_dests
      FROM public.ga_purchase_order_items i CROSS JOIN LATERAL public.ga_po_item_dest(i.id) d
     WHERE i.po_id = p_po AND d.dest_type IN ('STORE', 'DEPARTMENT');
    IF cardinality(v_dests) = 1 THEN v_type := split_part(v_dests[1], ':', 1); v_id := split_part(v_dests[1], ':', 2)::uuid; v_label := public.ga_p1c_unit_label(v_type, v_id); END IF;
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
$function$;

-- ================================================================ 3. 待確認的建立與資料列（內部函式）
CREATE OR REPLACE FUNCTION public.ga_po_confirm_get_or_create(p_po uuid, p_receipt uuid, p_type text, p_store uuid, p_unit uuid, p_arrived date, p_uid uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
  v_due date;
BEGIN
  SELECT c.id INTO v_id FROM public.ga_po_delivery_confirmations c
   WHERE c.receipt_id = p_receipt AND c.dest_type = p_type AND c.dest_store_id IS NOT DISTINCT FROM p_store AND c.dest_unit_id IS NOT DISTINCT FROM p_unit;
  IF FOUND THEN RETURN v_id; END IF;
  -- 到貨日的次一個工作天起算，第 5 個工作天結束後才可代確認。
  v_due := public.ga_add_workdays(p_arrived, 5);
  INSERT INTO public.ga_po_delivery_confirmations (po_id, receipt_id, dest_type, dest_store_id, dest_unit_id, status, arrived_on, due_on, calendar_missing, created_by)
  VALUES (p_po, p_receipt, p_type, p_store, p_unit, 'PENDING', p_arrived, v_due, public.ga_calendar_missing(p_arrived, v_due), p_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- 一筆待確認的畫面資料（不含任何金額與廠商）。
CREATE OR REPLACE FUNCTION public.ga_po_confirm_json(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c public.ga_po_delivery_confirmations%ROWTYPE;
  v_today date := public.ga_po_today();
  v_items jsonb;
  v_closed boolean;
BEGIN
  SELECT * INTO c FROM public.ga_po_delivery_confirmations WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_closed := c.dest_type = 'STORE' AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = c.dest_store_id AND s.is_active);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('po_item_id', x.po_item_id, 'item_name', x.item_name, 'qty', x.qty, 'unit', '件', 'asset_codes', x.codes) ORDER BY x.item_name), '[]'::jsonb)
    INTO v_items
    FROM (SELECT e.source_po_item_id AS po_item_id, COALESCE(i.item_name, MIN(e.name)) AS item_name, count(*) AS qty,
                 (array_agg(e.asset_code ORDER BY e.asset_code))[1:40] AS codes
            FROM public.ga_equipment e LEFT JOIN public.ga_purchase_order_items i ON i.id = e.source_po_item_id
           WHERE e.confirm_id = c.id AND e.deleted_at IS NULL GROUP BY e.source_po_item_id, i.item_name) x;
  RETURN jsonb_build_object(
    'id', c.id, 'po_id', c.po_id, 'po_no', (SELECT po_no FROM public.ga_purchase_orders WHERE id = c.po_id),
    'receipt_id', c.receipt_id, 'receipt_no', (SELECT receipt_no FROM public.ga_purchase_receipts WHERE id = c.receipt_id),
    'dest_type', c.dest_type, 'dest_store_id', c.dest_store_id, 'dest_unit_id', c.dest_unit_id,
    'dest_label', public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id),
    'status', c.status,
    'status_label', CASE c.status WHEN 'PENDING' THEN '待門市確認' WHEN 'CONFIRMED' THEN '已確認收貨' WHEN 'PROXY_CONFIRMED' THEN '總務代確認'
                                  WHEN 'REPORTED' THEN CASE WHEN c.release_action = 'RETURN' THEN '異常（退貨處理）' ELSE '異常保留' END END,
    'arrived_on', c.arrived_on, 'due_on', c.due_on, 'calendar_missing', c.calendar_missing,
    'remaining_days', CASE WHEN c.status = 'PENDING' THEN public.ga_workdays_left(v_today, c.due_on) END,
    'proxy_due', c.status = 'PENDING' AND v_today > c.due_on,
    'card_count', c.card_count, 'store_closed', v_closed,
    'confirmed_by_name', (SELECT full_name FROM public.profiles WHERE id = c.confirmed_by), 'confirmed_at', c.confirmed_at, 'confirm_note', c.confirm_note,
    'report_text', c.report_text, 'reported_by_name', (SELECT full_name FROM public.profiles WHERE id = c.reported_by), 'reported_at', c.reported_at,
    'proxy_by_name', (SELECT full_name FROM public.profiles WHERE id = c.proxy_by), 'proxy_at', c.proxy_at, 'proxy_reason', c.proxy_reason,
    'release_action', c.release_action, 'released_at', c.released_at, 'release_note', c.release_note,
    'released_by_name', (SELECT full_name FROM public.profiles WHERE id = c.released_by),
    'items', v_items);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_po_confirmations_of_po(p_po uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT COALESCE(jsonb_agg(public.ga_po_confirm_json(c.id) ORDER BY c.created_at, c.id), '[]'::jsonb) FROM public.ga_po_delivery_confirmations c WHERE c.po_id = p_po; $function$;

CREATE OR REPLACE FUNCTION public.ga_po_confirmations_of_receipt(p_receipt uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT COALESCE(jsonb_agg(public.ga_po_confirm_json(c.id) ORDER BY c.created_at, c.id), '[]'::jsonb) FROM public.ga_po_delivery_confirmations c WHERE c.receipt_id = p_receipt; $function$;

-- 設備卡跟著確認一起轉成使用中；門市已閉店時卡維持原狀（觸發器不允許把卡掛在已閉店門市變使用中），請總務之後轉移。
CREATE OR REPLACE FUNCTION public.ga_po_confirm_release_cards(p_conf uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c public.ga_po_delivery_confirmations%ROWTYPE;
  v_n integer := 0;
BEGIN
  SELECT * INTO c FROM public.ga_po_delivery_confirmations WHERE id = p_conf;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF c.dest_type = 'STORE' AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = c.dest_store_id AND s.is_active) THEN RETURN 0; END IF;
  UPDATE public.ga_equipment SET status = 'ACTIVE'
   WHERE confirm_id = p_conf AND status = 'IN_STOCK' AND deleted_at IS NULL AND (store_id IS NOT NULL OR use_department_id IS NOT NULL);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$function$;

-- ================================================================ 4. 對外函式（登入者以自己身分呼叫，函式內判斷身分）
-- 4.1 待確認清單：總務（採購評估檢視／管理）看全部；店長看自己門市；部門確認人看自己部門。閉店門市只給總務看。
CREATE OR REPLACE FUNCTION public.ga_ws_po_confirm_list(p_filters jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_today date := public.ga_po_today();
  v_view boolean;
  v_manage boolean;
  v_scope text := upper(COALESCE(NULLIF(btrim(v_f->>'status'), ''), 'OPEN'));
  v_q text := NULLIF(btrim(v_f->>'q'), '');
  v_store uuid;
  v_rows jsonb;
  v_sum jsonb;
  v_year integer := extract(year FROM v_today)::integer;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF jsonb_typeof(v_f) <> 'object' THEN RETURN public.ga_po_err(400, 'FILTER_INVALID', '篩選條件格式錯誤'); END IF;
  IF v_scope NOT IN ('OPEN', 'DONE', 'ALL') THEN RETURN public.ga_po_err(400, 'FILTER_INVALID', '狀態篩選只能是待處理、已完成或全部'); END IF;
  IF v_f ? 'store_id' AND NULLIF(btrim(v_f->>'store_id'), '') IS NOT NULL THEN
    IF (v_f->>'store_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN public.ga_po_err(400, 'FILTER_INVALID', '門市格式錯誤'); END IF;
    v_store := (v_f->>'store_id')::uuid;
  END IF;
  v_manage := public.has_permission(v_uid, 'general_affairs.purchase_review.manage');
  v_view := v_manage OR public.has_permission(v_uid, 'general_affairs.purchase_review.view');
  IF v_q IS NOT NULL AND length(v_q) > 60 THEN RETURN public.ga_po_err(400, 'FILTER_INVALID', '搜尋字太長'); END IF;
  WITH base AS (
    SELECT c.*, (c.dest_type = 'STORE' AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = c.dest_store_id AND s.is_active)) AS closed
      FROM public.ga_po_delivery_confirmations c
      JOIN public.ga_purchase_receipts r ON r.id = c.receipt_id AND r.voided_at IS NULL
      JOIN public.ga_purchase_orders po ON po.id = c.po_id
     WHERE (v_view OR public.ga_po_can_confirm(v_uid, c.dest_type, c.dest_store_id, c.dest_unit_id))
       AND (v_scope = 'ALL' OR (v_scope = 'OPEN' AND (c.status = 'PENDING' OR (c.status = 'REPORTED' AND c.release_action IS NULL)))
            OR (v_scope = 'DONE' AND c.status IN ('CONFIRMED', 'PROXY_CONFIRMED')))
       AND (v_store IS NULL OR c.dest_store_id = v_store)
       AND (v_q IS NULL OR po.po_no ILIKE '%' || replace(replace(v_q, '%', ''), '_', '') || '%')
  ), vis AS (SELECT * FROM base WHERE v_view OR NOT closed)
  SELECT COALESCE(jsonb_agg(public.ga_po_confirm_json(v.id) || jsonb_build_object(
           'can_confirm', v.status = 'PENDING' AND NOT v.closed AND public.ga_po_can_confirm(v_uid, v.dest_type, v.dest_store_id, v.dest_unit_id),
           'can_report', v.status = 'PENDING' AND NOT v.closed AND public.ga_po_can_confirm(v_uid, v.dest_type, v.dest_store_id, v.dest_unit_id),
           'can_proxy', v_manage AND v.status = 'PENDING' AND v_today > v.due_on,
           'can_release', v_manage AND v.status = 'REPORTED' AND v.release_action IS NULL)
         ORDER BY CASE v.status WHEN 'REPORTED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END, v.due_on, v.created_at, v.id), '[]'::jsonb)
    INTO v_rows FROM (SELECT * FROM vis ORDER BY CASE status WHEN 'REPORTED' THEN 0 WHEN 'PENDING' THEN 1 ELSE 2 END, due_on, created_at, id LIMIT 300) v;
  SELECT jsonb_build_object(
      'open', count(*) FILTER (WHERE c.status IN ('PENDING', 'REPORTED') AND (c.release_action IS NULL OR c.status = 'PENDING')),
      'proxy_due', count(*) FILTER (WHERE c.status = 'PENDING' AND v_today > c.due_on),
      'reported', count(*) FILTER (WHERE c.status = 'REPORTED' AND c.release_action IS NULL))
    INTO v_sum
    FROM public.ga_po_delivery_confirmations c JOIN public.ga_purchase_receipts r ON r.id = c.receipt_id AND r.voided_at IS NULL
   WHERE (v_view OR public.ga_po_can_confirm(v_uid, c.dest_type, c.dest_store_id, c.dest_unit_id))
     AND (v_view OR NOT (c.dest_type = 'STORE' AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = c.dest_store_id AND s.is_active)));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'rows', v_rows, 'summary', v_sum, 'is_ga', v_view, 'can_manage', v_manage, 'today', v_today,
    'calendar_years_missing', (SELECT COALESCE(jsonb_agg(y ORDER BY y), '[]'::jsonb) FROM unnest(ARRAY[v_year, v_year + 1]) y WHERE NOT public.ga_calendar_year_ready(y))));
END;
$function$;

-- 4.2 確認收貨（可批次；逐筆各自成敗）。
CREATE OR REPLACE FUNCTION public.ga_ws_po_confirm(p_ids uuid[], p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_id uuid;
  c public.ga_po_delivery_confirmations%ROWTYPE;
  v_res jsonb := '[]'::jsonb;
  v_ok integer := 0;
  v_n integer;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN public.ga_po_err(400, 'IDS_REQUIRED', '請至少勾選一筆'); END IF;
  IF cardinality(p_ids) > 100 THEN RETURN public.ga_po_err(400, 'TOO_MANY', '一次最多確認 100 筆'); END IF;
  IF v_note IS NOT NULL AND length(v_note) > 200 THEN RETURN public.ga_po_err(400, 'NOTE_TOO_LONG', '備註不可超過 200 字'); END IF;
  FOR v_id IN SELECT x FROM unnest(p_ids) x ORDER BY x LOOP
    CONTINUE WHEN v_id = ANY (v_seen);
    v_seen := array_append(v_seen, v_id);
    BEGIN
      SELECT * INTO c FROM public.ga_po_delivery_confirmations WHERE id = v_id FOR UPDATE;
      IF NOT FOUND THEN v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'NOT_FOUND', 'error', '找不到這筆待確認')); CONTINUE; END IF;
      IF NOT public.ga_po_can_confirm(v_uid, c.dest_type, c.dest_store_id, c.dest_unit_id) THEN
        v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'NOT_CONFIRMER', 'error',
          CASE WHEN c.dest_type = 'STORE' THEN '只有該門市的店長可以確認收貨（督導、區經理不能代按，超過 5 個工作天由總務代確認）' ELSE '只有該部門的主管或收貨人可以確認收貨' END));
        CONTINUE;
      END IF;
      IF c.dest_type = 'STORE' AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = c.dest_store_id AND s.is_active) THEN
        v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'STORE_CLOSED', 'error', '這間門市已閉店，只能由總務代確認')); CONTINUE;
      END IF;
      IF c.status = 'REPORTED' THEN
        v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'REPORTED', 'error', '這筆已回報異常，請等總務處理後再確認')); CONTINUE;
      END IF;
      IF c.status <> 'PENDING' THEN
        v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'INVALID_STATE', 'error', '這筆已經處理過了，請重新整理畫面')); CONTINUE;
      END IF;
      UPDATE public.ga_po_delivery_confirmations SET status = 'CONFIRMED', confirmed_by = v_uid, confirmed_at = now(), confirm_note = v_note, updated_at = clock_timestamp() WHERE id = v_id;
      v_n := public.ga_po_confirm_release_cards(v_id);
      PERFORM public.ga_po_event(c.po_id, 'delivery_confirm', NULL, NULL, v_uid, v_note,
        jsonb_build_object('confirmation_id', v_id, 'dest_label', public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id), 'cards', v_n, 'receipt_id', c.receipt_id));
      v_ok := v_ok + 1;
      v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', true, 'cards', v_n));
    EXCEPTION WHEN OTHERS THEN
      v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'FAILED',
        'error', CASE WHEN SQLERRM ~ '[㐀-鿿]' THEN regexp_replace(SQLERRM, '^[A-Z0-9_]+:\s*', '') ELSE '確認失敗，請稍後重試' END));
    END;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('confirmed', v_ok, 'failed', jsonb_array_length(v_res) - v_ok, 'results', v_res));
END;
$function$;

-- 4.3 回報異常：說明必填；卡標「異常保留」、暫停倒數，不自動改驗入數量。
CREATE OR REPLACE FUNCTION public.ga_ws_po_confirm_report(p_id uuid, p_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_text text := NULLIF(btrim(COALESCE(p_text, '')), '');
  c public.ga_po_delivery_confirmations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF v_text IS NULL THEN RETURN public.ga_po_err(400, 'REPORT_TEXT_REQUIRED', '回報異常必須填寫說明（短少、破損或其他狀況）'); END IF;
  IF length(v_text) > 500 THEN RETURN public.ga_po_err(400, 'REPORT_TEXT_TOO_LONG', '說明不可超過 500 字'); END IF;
  SELECT * INTO c FROM public.ga_po_delivery_confirmations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這筆待確認'); END IF;
  IF NOT public.ga_po_can_confirm(v_uid, c.dest_type, c.dest_store_id, c.dest_unit_id) THEN
    RETURN public.ga_po_err(403, 'NOT_CONFIRMER', CASE WHEN c.dest_type = 'STORE' THEN '只有該門市的店長可以回報異常' ELSE '只有該部門的主管或收貨人可以回報異常' END);
  END IF;
  IF c.dest_type = 'STORE' AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = c.dest_store_id AND s.is_active) THEN
    RETURN public.ga_po_err(409, 'STORE_CLOSED', '這間門市已閉店，不能由門市回報，請總務處理');
  END IF;
  IF c.status <> 'PENDING' THEN RETURN public.ga_po_err(409, 'INVALID_STATE', CASE WHEN c.status = 'REPORTED' THEN '這筆已經回報過異常，等總務處理' ELSE '這筆已經確認過了，不能再回報異常' END); END IF;
  UPDATE public.ga_po_delivery_confirmations SET status = 'REPORTED', report_text = v_text, reported_by = v_uid, reported_at = now(),
         release_action = NULL, released_at = NULL, released_by = NULL, release_note = NULL, updated_at = clock_timestamp() WHERE id = p_id;
  PERFORM public.ga_po_event(c.po_id, 'delivery_report', NULL, NULL, v_uid, v_text,
    jsonb_build_object('confirmation_id', p_id, 'dest_label', public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id), 'receipt_id', c.receipt_id));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_po_confirm_json(p_id));
END;
$function$;

-- 4.4 總務代確認：超過到期日（第 5 個工作天結束）且不在異常保留時才可；原因必填，寫入採購單操作紀錄。
CREATE OR REPLACE FUNCTION public.ga_ws_po_confirm_proxy(p_ids uuid[], p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_today date := public.ga_po_today();
  v_id uuid;
  c public.ga_po_delivery_confirmations%ROWTYPE;
  v_res jsonb := '[]'::jsonb;
  v_ok integer := 0;
  v_n integer;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.has_permission(v_uid, 'general_affairs.purchase_review.manage') THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '只有採購評估管理權限的總務可以代確認'); END IF;
  IF v_reason IS NULL THEN RETURN public.ga_po_err(400, 'PROXY_REASON_REQUIRED', '代確認必須填寫原因'); END IF;
  IF length(v_reason) > 200 THEN RETURN public.ga_po_err(400, 'REASON_TOO_LONG', '原因不可超過 200 字'); END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN public.ga_po_err(400, 'IDS_REQUIRED', '請至少勾選一筆'); END IF;
  IF cardinality(p_ids) > 100 THEN RETURN public.ga_po_err(400, 'TOO_MANY', '一次最多代確認 100 筆'); END IF;
  FOR v_id IN SELECT x FROM unnest(p_ids) x ORDER BY x LOOP
    CONTINUE WHEN v_id = ANY (v_seen);
    v_seen := array_append(v_seen, v_id);
    BEGIN
      SELECT * INTO c FROM public.ga_po_delivery_confirmations WHERE id = v_id FOR UPDATE;
      IF NOT FOUND THEN v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'NOT_FOUND', 'error', '找不到這筆待確認')); CONTINUE; END IF;
      IF c.status = 'REPORTED' THEN v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'REPORTED', 'error', '這筆是異常保留，請先處理異常（放行或退貨）')); CONTINUE; END IF;
      IF c.status <> 'PENDING' THEN v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'INVALID_STATE', 'error', '這筆已經處理過了，請重新整理畫面')); CONTINUE; END IF;
      IF v_today <= c.due_on THEN
        v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'NOT_DUE', 'error', '還沒超過 5 個工作天（到期日 ' || to_char(c.due_on, 'YYYY-MM-DD') || '，當天結束後才可代確認）'));
        CONTINUE;
      END IF;
      UPDATE public.ga_po_delivery_confirmations SET status = 'PROXY_CONFIRMED', proxy_by = v_uid, proxy_at = now(), proxy_reason = v_reason, updated_at = clock_timestamp() WHERE id = v_id;
      v_n := public.ga_po_confirm_release_cards(v_id);
      PERFORM public.ga_po_event(c.po_id, 'delivery_proxy', NULL, NULL, v_uid, v_reason,
        jsonb_build_object('confirmation_id', v_id, 'dest_label', public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id), 'cards', v_n, 'receipt_id', c.receipt_id));
      v_ok := v_ok + 1;
      v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', true, 'cards', v_n));
    EXCEPTION WHEN OTHERS THEN
      v_res := v_res || jsonb_build_array(jsonb_build_object('id', v_id, 'ok', false, 'code', 'FAILED',
        'error', CASE WHEN SQLERRM ~ '[㐀-鿿]' THEN regexp_replace(SQLERRM, '^[A-Z0-9_]+:\s*', '') ELSE '代確認失敗，請稍後重試' END));
    END;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('confirmed', v_ok, 'failed', jsonb_array_length(v_res) - v_ok, 'results', v_res));
END;
$function$;

-- 4.5 總務處理異常：放行（回到待確認、從放行日次一工作天重新倒數 5 個工作天）或退貨（沿用現行作廢進貨／更正驗入；此筆維持異常、不再列入待處理）。
CREATE OR REPLACE FUNCTION public.ga_ws_po_confirm_release(p_id uuid, p_action text, p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_action text := upper(COALESCE(NULLIF(btrim(p_action), ''), ''));
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_today date := public.ga_po_today();
  v_due date;
  c public.ga_po_delivery_confirmations%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.has_permission(v_uid, 'general_affairs.purchase_review.manage') THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '只有採購評估管理權限的總務可以處理異常'); END IF;
  IF v_action NOT IN ('RELEASE', 'RETURN') THEN RETURN public.ga_po_err(400, 'ACTION_INVALID', '處理方式只能是放行或退貨'); END IF;
  IF v_note IS NOT NULL AND length(v_note) > 200 THEN RETURN public.ga_po_err(400, 'NOTE_TOO_LONG', '備註不可超過 200 字'); END IF;
  IF v_action = 'RETURN' AND v_note IS NULL THEN RETURN public.ga_po_err(400, 'NOTE_REQUIRED', '退貨必須填寫處理說明'); END IF;
  SELECT * INTO c FROM public.ga_po_delivery_confirmations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這筆待確認'); END IF;
  IF c.status <> 'REPORTED' OR c.release_action IS NOT NULL THEN RETURN public.ga_po_err(409, 'INVALID_STATE', '這筆不是等待處理的異常'); END IF;
  IF v_action = 'RELEASE' THEN
    v_due := public.ga_add_workdays(v_today, 5);
    UPDATE public.ga_po_delivery_confirmations SET status = 'PENDING', release_action = 'RELEASE', released_by = v_uid, released_at = now(), release_note = v_note,
           due_on = v_due, calendar_missing = public.ga_calendar_missing(v_today, v_due), updated_at = clock_timestamp() WHERE id = p_id;
  ELSE
    UPDATE public.ga_po_delivery_confirmations SET release_action = 'RETURN', released_by = v_uid, released_at = now(), release_note = v_note, updated_at = clock_timestamp() WHERE id = p_id;
  END IF;
  PERFORM public.ga_po_event(c.po_id, 'delivery_release', NULL, NULL, v_uid, v_note,
    jsonb_build_object('confirmation_id', p_id, 'action', v_action, 'dest_label', public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id), 'receipt_id', c.receipt_id));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', public.ga_po_confirm_json(p_id));
END;
$function$;

-- 4.6 登錄到貨前預覽：這次會建幾筆待確認、各自到期日（日期預設今天）。
CREATE OR REPLACE FUNCTION public.ga_ws_po_receive_preview(p_po_id uuid, p_received_date date DEFAULT NULL, p_lines jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_perm jsonb;
  v_date date := COALESCE(p_received_date, public.ga_po_today());
  v_due date;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_perm := public.ga_po_perm_error(v_uid);
  IF v_perm IS NOT NULL THEN RETURN v_perm; END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN RETURN public.ga_po_err(400, 'LINES_INVALID', '到貨品項格式錯誤'); END IF;
  v_due := public.ga_add_workdays(v_date, 5);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('dest_type', g.dest_type, 'dest_store_id', g.store_id, 'dest_unit_id', g.unit_id,
           'dest_label', public.ga_po_dest_label(g.dest_type, g.store_id, g.unit_id), 'card_count', g.cards, 'due_on', v_due) ORDER BY g.dest_type, g.store_id, g.unit_id), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT d.dest_type, d.store_id, d.unit_id,
                 sum(floor(COALESCE(NULLIF(l.value->>'accepted_qty', ''), l.value->>'delivered_qty', '0')::numeric * i.quantity_base / i.quantity))::integer AS cards
            FROM jsonb_array_elements(p_lines) l(value)
            JOIN public.ga_purchase_order_items i ON i.id::text = l.value->>'po_item_id' AND i.po_id = p_po_id AND i.fulfil_mode = 'DIRECT_ASSET'
            CROSS JOIN LATERAL public.ga_po_item_dest(i.id) d
           WHERE d.dest_type IN ('STORE', 'DEPARTMENT')
           GROUP BY d.dest_type, d.store_id, d.unit_id) g
   WHERE g.cards > 0;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('groups', v_rows, 'due_on', v_due, 'received_date', v_date,
    'calendar_missing', public.ga_calendar_missing(v_date, v_due)));
END;
$function$;

-- 4.7 首頁待辦：店長／部門確認人「待收貨 N 筆」（閉店門市不計）；總務「可代確認」「異常保留待處理」。
CREATE OR REPLACE FUNCTION public.ga_ws_home_receive_count() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_today date := public.ga_po_today();
  v_manage boolean;
  v_store jsonb;
  v_proxy jsonb;
  v_rep jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_manage := public.has_permission(v_uid, 'general_affairs.purchase_review.manage');
  SELECT jsonb_build_object('count', count(*), 'top', COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'po_no', x.po_no, 'dest_label', x.dest_label, 'arrived_on', x.arrived_on,
           'remaining_days', public.ga_workdays_left(v_today, x.due_on)) ORDER BY x.due_on, x.id) FILTER (WHERE x.rn <= 5), '[]'::jsonb))
    INTO v_store
    FROM (SELECT c.id, po.po_no, public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id) AS dest_label, c.arrived_on, c.due_on,
                 row_number() OVER (ORDER BY c.due_on, c.id) AS rn
            FROM public.ga_po_delivery_confirmations c JOIN public.ga_purchase_orders po ON po.id = c.po_id JOIN public.ga_purchase_receipts r ON r.id = c.receipt_id AND r.voided_at IS NULL
           WHERE c.status = 'PENDING' AND public.ga_po_can_confirm(v_uid, c.dest_type, c.dest_store_id, c.dest_unit_id)
             AND NOT (c.dest_type = 'STORE' AND NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = c.dest_store_id AND s.is_active))) x;
  IF v_manage THEN
    SELECT jsonb_build_object('count', count(*), 'top', COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'po_no', x.po_no, 'dest_label', x.dest_label, 'arrived_on', x.arrived_on, 'due_on', x.due_on) ORDER BY x.due_on, x.id) FILTER (WHERE x.rn <= 5), '[]'::jsonb))
      INTO v_proxy
      FROM (SELECT c.id, po.po_no, public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id) AS dest_label, c.arrived_on, c.due_on, row_number() OVER (ORDER BY c.due_on, c.id) AS rn
              FROM public.ga_po_delivery_confirmations c JOIN public.ga_purchase_orders po ON po.id = c.po_id JOIN public.ga_purchase_receipts r ON r.id = c.receipt_id AND r.voided_at IS NULL
             WHERE c.status = 'PENDING' AND v_today > c.due_on) x;
    SELECT jsonb_build_object('count', count(*), 'top', COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'po_no', x.po_no, 'dest_label', x.dest_label, 'arrived_on', x.arrived_on, 'due_on', x.due_on) ORDER BY x.reported_at, x.id) FILTER (WHERE x.rn <= 5), '[]'::jsonb))
      INTO v_rep
      FROM (SELECT c.id, po.po_no, public.ga_po_dest_label(c.dest_type, c.dest_store_id, c.dest_unit_id) AS dest_label, c.arrived_on, c.due_on, c.reported_at, row_number() OVER (ORDER BY c.reported_at, c.id) AS rn
              FROM public.ga_po_delivery_confirmations c JOIN public.ga_purchase_orders po ON po.id = c.po_id JOIN public.ga_purchase_receipts r ON r.id = c.receipt_id AND r.voided_at IS NULL
             WHERE c.status = 'REPORTED' AND c.release_action IS NULL) x;
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('store_receive', v_store, 'receive_proxy_due', v_proxy, 'receive_reported', v_rep));
END;
$function$;

-- 4.8 請款單提醒：請款明細裡的採購單還有「門市尚未確認收貨」的批次（只提醒、不擋）。
CREATE OR REPLACE FUNCTION public.ga_pay_po_unconfirmed(p_pr uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_pay_can_view(v_uid) THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '沒有查看請款單的權限'); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('po_id', g.po_id, 'po_no', g.po_no, 'pending', g.pending, 'reported', g.reported) ORDER BY g.po_no), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT po.id AS po_id, po.po_no, count(*) FILTER (WHERE c.status = 'PENDING') AS pending, count(*) FILTER (WHERE c.status = 'REPORTED') AS reported
            FROM (SELECT DISTINCT l.po_id FROM public.ga_payment_request_lines l WHERE l.pr_id = p_pr AND l.po_id IS NOT NULL) x
            JOIN public.ga_purchase_orders po ON po.id = x.po_id
            JOIN public.ga_po_delivery_confirmations c ON c.po_id = po.id AND c.status IN ('PENDING', 'REPORTED')
            JOIN public.ga_purchase_receipts r ON r.id = c.receipt_id AND r.voided_at IS NULL
           GROUP BY po.id, po.po_no) g;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('count', jsonb_array_length(v_rows), 'items', v_rows));
END;
$function$;

-- 4.9 部門確認人（採購單編輯顯示；總務設定收貨人）。
CREATE OR REPLACE FUNCTION public.ga_ws_po_dept_confirmers(p_unit uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_po_can_view(v_uid) THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '沒有查看採購單的權限'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organization_units WHERE id = p_unit) THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這個部門'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'managers', (SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', x.user_id, 'name', COALESCE(p.full_name, p.email)) ORDER BY p.full_name), '[]'::jsonb)
                   FROM public.ga_po_unit_confirmers(p_unit) x JOIN public.profiles p ON p.id = x.user_id WHERE x.kind = 'manager'),
    'receivers', (SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', x.user_id, 'name', COALESCE(p.full_name, p.email)) ORDER BY p.full_name), '[]'::jsonb)
                   FROM public.ga_po_unit_confirmers(p_unit) x JOIN public.profiles p ON p.id = x.user_id WHERE x.kind = 'receiver')));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_dept_receivers_set(p_unit uuid, p_user_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_ids uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_user_ids, ARRAY[]::uuid[])) x);
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT (public.has_permission(v_uid, 'general_affairs.purchase_review.manage') OR public.has_permission(v_uid, 'organization.manager.manage')) THEN
    RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '需要採購評估管理或組織主管設定權限才能指定收貨人');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organization_units WHERE id = p_unit AND status = 'active') THEN RETURN public.ga_po_err(404, 'NOT_FOUND', '找不到這個啟用中的部門'); END IF;
  IF cardinality(v_ids) > 10 THEN RETURN public.ga_po_err(400, 'TOO_MANY', '一個部門最多指定 10 位收貨人'); END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = x)) THEN RETURN public.ga_po_err(400, 'USER_INVALID', '有找不到的人員'); END IF;
  DELETE FROM public.ga_dept_receivers WHERE unit_id = p_unit AND NOT (user_id = ANY (v_ids));
  INSERT INTO public.ga_dept_receivers (unit_id, user_id, created_by) SELECT p_unit, x, v_uid FROM unnest(v_ids) x ON CONFLICT (unit_id, user_id) DO NOTHING;
  RETURN public.ga_ws_po_dept_confirmers(p_unit);
END;
$function$;

-- 4.10 出貨對象選單：啟用中的組織單位（部門）。
CREATE OR REPLACE FUNCTION public.ga_ws_po_units() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_po_can_view(v_uid) THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '沒有查看採購單的權限'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'name', COALESCE(u.short_name, u.name), 'type', u.type) ORDER BY u.sort_order, u.name), '[]'::jsonb)
                                                             FROM public.organization_units u WHERE u.status = 'active' AND u.type <> 'company'));
END;
$function$;

-- 4.11 登入者是不是任何待確認的確認人（導覽入口）。
CREATE OR REPLACE FUNCTION public.ga_ws_po_is_confirmer() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT public.ga_po_is_confirmer(auth.uid()); $function$;

-- 4.12 收貨人挑選：用姓名或員編搜尋同仁（只回姓名、員編、職稱）。
CREATE OR REPLACE FUNCTION public.ga_ws_po_user_options(p_q text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := replace(replace(btrim(COALESCE(p_q, '')), '%', ''), '_', '');
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_po_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_po_can_view(v_uid) THEN RETURN public.ga_po_err(403, 'PERMISSION_DENIED', '沒有查看採購單的權限'); END IF;
  IF v_q = '' THEN RETURN jsonb_build_object('ok', true, 'status', 200, 'data', '[]'::jsonb); END IF;
  IF length(v_q) > 40 THEN RETURN public.ga_po_err(400, 'FILTER_INVALID', '搜尋字太長'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', x.id, 'name', COALESCE(x.full_name, x.email), 'employee_code', x.employee_code, 'job_title', x.job_title) ORDER BY x.full_name), '[]'::jsonb)
    FROM (SELECT p.id, p.full_name, p.email, p.employee_code, p.job_title FROM public.profiles p
           WHERE p.full_name ILIKE '%' || v_q || '%' OR p.employee_code ILIKE '%' || v_q || '%' ORDER BY p.full_name LIMIT 20) x));
END;
$function$;

-- ================================================================ 5. 函式權限
DO $acl$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
      'ga_ws_po_confirm_list', 'ga_ws_po_confirm', 'ga_ws_po_confirm_report', 'ga_ws_po_confirm_proxy', 'ga_ws_po_confirm_release', 'ga_ws_po_receive_preview',
      'ga_ws_home_receive_count', 'ga_pay_po_unconfirmed', 'ga_ws_po_dept_confirmers', 'ga_ws_dept_receivers_set', 'ga_ws_po_units', 'ga_ws_po_is_confirmer', 'ga_ws_po_user_options') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
      'ga_calendar_year_ready', 'ga_is_workday', 'ga_add_workdays', 'ga_workdays_between', 'ga_calendar_missing', 'ga_workdays_left', 'ga_card_pending_confirm',
      'ga_assert_card_confirmed', 'ga_guard_pending_card', 'ga_guard_pending_card_edit', 'ga_po_item_dest', 'ga_po_dest_label', 'ga_po_unit_confirmers', 'ga_po_can_confirm', 'ga_po_is_confirmer',
      'ga_po_confirm_get_or_create', 'ga_po_confirm_json', 'ga_po_confirmations_of_po', 'ga_po_confirmations_of_receipt', 'ga_po_confirm_release_cards', 'ga_po_make_card') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $acl$;

-- 設備卡新增欄位要同步授權，否則 PostgREST 讀取報錯（A 組跨組規則）。
SELECT public.ga_equipment_sync_select_grants();

COMMIT;
