-- M9 正式區補丁 103：總務交接作業（DEV 已實跑：supabase/workspace-dev/20261204140000_ga_handover.sql；正式區尚未套用，等使用者同意）。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md 第 7 節。
-- 前置：99_ga_item_master_foundation（需要 ga_equipment.custodian_employee_id、ga_equipment_custody_v、權限碼 general_affairs.handover.manage／sign）。
-- 白話：
--   1. 店長交接單：總務建單（門市、交出店長、接收店長）→ 帶出該店設備清單快照 → 兩位店長各自逐項點收（有差異要註記）並電子簽名 → 雙方簽完總務結案。
--   2. 人員設備交接單（總部）：選離職／異動人員 → 帶出保管中設備 → 列印簽名或電子簽名 → 結案：有接手人就把保管人轉過去；沒有接手人就轉成「總務暫管清單」。
--   3. 總務暫管清單：每份保留原部門、職位、原保管人與當時設備內容，彼此不混；新人到職時整份一次轉給新人。
--   4. 設備保管人事件表 ga_custody_events；單據歷程表 ga_handover_events（不可修改刪除）。
--   5. 保管人檢視 ga_equipment_custody_v 加一種保管狀態 GA_HOLDING（總務暫管中），其餘欄位與既有四種狀態完全不變。
-- 不動：ga_equipment 的任何欄位定義與觸發器、ga_ws_po_receive、ga_ws_po_dispatch。
-- 權限語意：函式用 auth.uid() + has_permission 驗權限（正式區不檢查 roles.is_active、沒有 admin 放行）；建單時檢查「另一位店長」有沒有簽收權限用 ga_handover_user_can_sign（直接看角色授權，語意相同）。
-- 本檔不新增權限碼、不授權給任何角色：handover.manage／sign 由 99 建立並授權給 admin；總務、店長角色要在權限勾選頁另外授權。
-- 可重複執行。還原：103_ga_handover.rollback.sql（還有「總務暫管中」的清單時中止）。驗證（唯讀）：103_ga_handover.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ga_equipment','stores','store_managers','store_employees','organization_units','organization_memberships','profiles','permissions'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少資料表 %，請先套用前面的補丁', t; END IF;
  END LOOP;
  IF to_regprocedure('public.has_permission(uuid,character varying)') IS NULL OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 has_permission 或 ga_ws_actor_name';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'custodian_employee_id') THEN
    RAISE EXCEPTION '前置檢查失敗：ga_equipment 沒有 custodian_employee_id，請先套用 99_ga_item_master_foundation';
  END IF;
  IF to_regclass('public.ga_equipment_custody_v') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_equipment_custody_v，請先套用 99_ga_item_master_foundation';
  END IF;
  IF (SELECT count(*) FROM public.permissions WHERE code IN ('general_affairs.handover.manage', 'general_affairs.handover.sign')) <> 2
     OR to_regclass('public.user_roles') IS NULL OR to_regclass('public.role_permissions') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少交接權限碼（general_affairs.handover.manage／sign）或角色授權表，請先套用 99_ga_item_master_foundation';
  END IF;
END $$;

-- 檢視守衛：套用前確認現有檢視。只接受「99 版」或「103 版」的形狀（欄位完全相同且定義含已知標記），否則中止，避免靜默蓋掉別的補丁改過的版本（例如 102 盤點也讀這個檢視）。
DO $$
DECLARE v_cols text; v_def text;
BEGIN
  IF to_regclass('public.ga_equipment_custody_v') IS NULL THEN RETURN; END IF;
  SELECT string_agg(a.attname::text, ',' ORDER BY a.attnum) INTO v_cols
    FROM pg_attribute a WHERE a.attrelid = 'public.ga_equipment_custody_v'::regclass AND a.attnum > 0 AND NOT a.attisdropped;
  v_def := pg_get_viewdef('public.ga_equipment_custody_v'::regclass);
  IF v_cols IS DISTINCT FROM 'equipment_id,holder_kind,store_id,use_department_id,use_department_name,inventory_location_id,location_name,custodian_kind,custodian_name,custodian_user_ids'
     OR (v_def NOT LIKE '%GA_HOLDING%' AND (v_def NOT LIKE '%STORE_MANAGER%' OR v_def NOT LIKE '%GENERAL_AFFAIRS%' OR v_def NOT LIKE '%UNASSIGNED%' OR v_def NOT LIKE '%custodian_employee_id%')) THEN
    RAISE EXCEPTION '檢視守衛：ga_equipment_custody_v 不是 99 版或 103 版（欄位或定義被改過），已中止，請先確認是哪個補丁改了它';
  END IF;
END $$;

CREATE SEQUENCE IF NOT EXISTS public.ga_handover_no_seq;
CREATE SEQUENCE IF NOT EXISTS public.ga_custody_handover_no_seq;
CREATE SEQUENCE IF NOT EXISTS public.ga_custody_holding_no_seq;
REVOKE ALL ON SEQUENCE public.ga_handover_no_seq, public.ga_custody_handover_no_seq, public.ga_custody_holding_no_seq FROM PUBLIC, anon, authenticated;

-- ===================================================================== 1. 店長交接單
CREATE TABLE IF NOT EXISTS public.ga_handover_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handover_no text NOT NULL UNIQUE,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  out_user_id uuid NOT NULL REFERENCES public.profiles(id),
  out_name text NOT NULL,
  in_user_id uuid NOT NULL REFERENCES public.profiles(id),
  in_name text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING_SIGN' CHECK (status IN ('PENDING_SIGN', 'WAITING_CLOSE', 'CLOSED', 'CANCELED')),
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  out_signature text,
  out_signed_at timestamptz,
  in_signature text,
  in_signed_at timestamptz,
  closed_by uuid,
  closed_by_name text,
  closed_at timestamptz,
  closed_note text CHECK (closed_note IS NULL OR char_length(closed_note) <= 500),
  canceled_by uuid,
  canceled_by_name text,
  canceled_at timestamptz,
  canceled_reason text CHECK (canceled_reason IS NULL OR char_length(canceled_reason) <= 500),
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_handover_orders_two_people CHECK (out_user_id <> in_user_id)
);
COMMENT ON TABLE public.ga_handover_orders IS '店長交接單：總務建單，交出與接收的店長各自點收簽名，雙方簽完由總務結案';
CREATE INDEX IF NOT EXISTS idx_ga_handover_orders_store ON public.ga_handover_orders (store_id, status);
CREATE INDEX IF NOT EXISTS idx_ga_handover_orders_out ON public.ga_handover_orders (out_user_id, status);
CREATE INDEX IF NOT EXISTS idx_ga_handover_orders_in ON public.ga_handover_orders (in_user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_handover_orders_open_store ON public.ga_handover_orders (store_id) WHERE status IN ('PENDING_SIGN', 'WAITING_CLOSE');

CREATE TABLE IF NOT EXISTS public.ga_handover_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.ga_handover_orders(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL REFERENCES public.ga_equipment(id),
  asset_code text,
  property_no text,
  name text NOT NULL,
  brand text,
  model text,
  serial_number text,
  equipment_status text,
  sort_order integer NOT NULL DEFAULT 0,
  out_status text NOT NULL DEFAULT 'PENDING' CHECK (out_status IN ('PENDING', 'OK', 'DIFF')),
  out_note text CHECK (out_note IS NULL OR char_length(out_note) <= 300),
  out_checked_at timestamptz,
  in_status text NOT NULL DEFAULT 'PENDING' CHECK (in_status IN ('PENDING', 'OK', 'DIFF')),
  in_note text CHECK (in_note IS NULL OR char_length(in_note) <= 300),
  in_checked_at timestamptz,
  UNIQUE (order_id, equipment_id)
);
COMMENT ON TABLE public.ga_handover_items IS '店長交接單的設備清單快照（建單當下）；交出與接收各自逐項點收';
CREATE INDEX IF NOT EXISTS idx_ga_handover_items_order ON public.ga_handover_items (order_id, sort_order);

-- ===================================================================== 2. 人員設備交接單與總務暫管清單
CREATE TABLE IF NOT EXISTS public.ga_custody_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handover_no text NOT NULL UNIQUE,
  employee_id uuid NOT NULL REFERENCES public.store_employees(id),
  employee_code text,
  employee_name text NOT NULL,
  department_id uuid REFERENCES public.organization_units(id) ON DELETE SET NULL,
  department_name text,
  position text,
  reason_kind text NOT NULL DEFAULT 'RESIGNATION' CHECK (reason_kind IN ('RESIGNATION', 'MOVEMENT', 'OTHER')),
  receiver_employee_id uuid REFERENCES public.store_employees(id),
  receiver_name text,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'CANCELED')),
  sign_method text CHECK (sign_method IS NULL OR sign_method IN ('ELECTRONIC', 'PAPER')),
  signature text,
  signed_at timestamptz,
  signed_by uuid,
  signed_by_name text,
  outcome text CHECK (outcome IS NULL OR outcome IN ('TRANSFERRED', 'HOLDING', 'NOTHING')),
  moved_count integer,
  skipped_count integer,
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  closed_by uuid,
  closed_by_name text,
  closed_at timestamptz,
  canceled_by uuid,
  canceled_by_name text,
  canceled_at timestamptz,
  canceled_reason text CHECK (canceled_reason IS NULL OR char_length(canceled_reason) <= 500),
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga_custody_handovers_receiver_differs CHECK (receiver_employee_id IS NULL OR receiver_employee_id <> employee_id)
);
COMMENT ON TABLE public.ga_custody_handovers IS '人員設備交接單（總部）：離職／異動人員保管中的設備，結案時轉給接手人或轉成總務暫管清單';
CREATE INDEX IF NOT EXISTS idx_ga_custody_handovers_employee ON public.ga_custody_handovers (employee_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_custody_handovers_open_employee ON public.ga_custody_handovers (employee_id) WHERE status = 'OPEN';

CREATE TABLE IF NOT EXISTS public.ga_custody_handover_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.ga_custody_handovers(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL REFERENCES public.ga_equipment(id),
  asset_code text,
  property_no text,
  name text NOT NULL,
  brand text,
  model text,
  serial_number text,
  use_department_name text,
  location_name text,
  sort_order integer NOT NULL DEFAULT 0,
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  UNIQUE (order_id, equipment_id)
);
CREATE INDEX IF NOT EXISTS idx_ga_custody_handover_items_order ON public.ga_custody_handover_items (order_id, sort_order);

CREATE TABLE IF NOT EXISTS public.ga_custody_holdings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holding_no text NOT NULL UNIQUE,
  source_handover_id uuid NOT NULL UNIQUE REFERENCES public.ga_custody_handovers(id),
  origin_employee_id uuid NOT NULL REFERENCES public.store_employees(id),
  origin_employee_code text,
  origin_employee_name text NOT NULL,
  origin_department_id uuid REFERENCES public.organization_units(id) ON DELETE SET NULL,
  origin_department_name text,
  origin_position text,
  status text NOT NULL DEFAULT 'HOLDING' CHECK (status IN ('HOLDING', 'TRANSFERRED')),
  transferred_to_employee_id uuid REFERENCES public.store_employees(id),
  transferred_to_name text,
  transferred_at timestamptz,
  transferred_by uuid,
  transferred_by_name text,
  transfer_note text CHECK (transfer_note IS NULL OR char_length(transfer_note) <= 500),
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.ga_custody_holdings IS '總務暫管清單：沒有接手人時，離職／異動人員的設備轉成一份暫管清單（每份分開），新人到職時整份轉給新人';
CREATE INDEX IF NOT EXISTS idx_ga_custody_holdings_status ON public.ga_custody_holdings (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.ga_custody_holding_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holding_id uuid NOT NULL REFERENCES public.ga_custody_holdings(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL REFERENCES public.ga_equipment(id),
  asset_code text,
  property_no text,
  name text NOT NULL,
  brand text,
  model text,
  serial_number text,
  use_department_name text,
  location_name text,
  sort_order integer NOT NULL DEFAULT 0,
  note text,
  result text CHECK (result IS NULL OR result IN ('TRANSFERRED', 'SKIPPED')),
  result_note text,
  released_at timestamptz,
  UNIQUE (holding_id, equipment_id)
);
CREATE INDEX IF NOT EXISTS idx_ga_custody_holding_items_holding ON public.ga_custody_holding_items (holding_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_ga_custody_holding_items_equipment ON public.ga_custody_holding_items (equipment_id) WHERE released_at IS NULL;

-- ===================================================================== 3. 歷程與設備保管人事件（不可修改；只有後台維護身分可刪，供測試資料清理）
CREATE TABLE IF NOT EXISTS public.ga_handover_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_kind text NOT NULL CHECK (order_kind IN ('STORE', 'CUSTODY', 'HOLDING')),
  order_id uuid NOT NULL,
  event_type text NOT NULL,
  actor_id uuid,
  actor_name text,
  note text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_handover_events_order ON public.ga_handover_events (order_kind, order_id, created_at);

CREATE TABLE IF NOT EXISTS public.ga_custody_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id uuid NOT NULL REFERENCES public.ga_equipment(id),
  event_type text NOT NULL CHECK (event_type IN ('CUSTODY_TRANSFERRED', 'CUSTODY_TO_HOLDING', 'HOLDING_TRANSFERRED')),
  from_employee_id uuid,
  from_name text,
  to_employee_id uuid,
  to_name text,
  handover_id uuid,
  holding_id uuid,
  actor_id uuid,
  actor_name text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.ga_custody_events IS '設備保管人異動紀錄（人員設備交接結案、暫管清單轉移時寫入）';
CREATE INDEX IF NOT EXISTS idx_ga_custody_events_equipment ON public.ga_custody_events (equipment_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.ga_handover_events_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user IN ('service_role', 'postgres', 'supabase_admin') THEN RETURN OLD; END IF;
  RAISE EXCEPTION '交接作業的歷程紀錄不可修改或刪除';
END;
$$;
DROP TRIGGER IF EXISTS trg_ga_handover_events_immutable ON public.ga_handover_events;
CREATE TRIGGER trg_ga_handover_events_immutable BEFORE UPDATE OR DELETE ON public.ga_handover_events FOR EACH ROW EXECUTE FUNCTION public.ga_handover_events_immutable();
DROP TRIGGER IF EXISTS trg_ga_custody_events_immutable ON public.ga_custody_events;
CREATE TRIGGER trg_ga_custody_events_immutable BEFORE UPDATE OR DELETE ON public.ga_custody_events FOR EACH ROW EXECUTE FUNCTION public.ga_handover_events_immutable();

-- 全部開 RLS，不給 authenticated 任何直接存取：讀取走伺服端（service_role），寫入走函式。
ALTER TABLE public.ga_handover_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_handover_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_custody_handovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_custody_handover_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_custody_holdings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_custody_holding_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_handover_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_custody_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_handover_orders, public.ga_handover_items, public.ga_custody_handovers, public.ga_custody_handover_items,
              public.ga_custody_holdings, public.ga_custody_holding_items, public.ga_handover_events, public.ga_custody_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_handover_orders, public.ga_handover_items, public.ga_custody_handovers, public.ga_custody_handover_items,
             public.ga_custody_holdings, public.ga_custody_holding_items, public.ga_handover_events, public.ga_custody_events TO service_role;

-- ===================================================================== 4. 內部小工具
CREATE OR REPLACE FUNCTION public.ga_handover_log(p_kind text, p_order uuid, p_type text, p_actor uuid, p_note text, p_meta jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
  INSERT INTO ga_handover_events (order_kind, order_id, event_type, actor_id, actor_name, note, metadata)
  VALUES (p_kind, p_order, p_type, p_actor, ga_ws_actor_name(p_actor), NULLIF(btrim(COALESCE(p_note, '')), ''), COALESCE(p_meta, '{}'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.ga_handover_log(text, uuid, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;

-- 簽名圖檔格式：只收 PNG／JPEG／WebP 的 data URL，1.5MB 以內（與巡店簽名同規格）。
CREATE OR REPLACE FUNCTION public.ga_handover_signature_ok(p_value text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $$ SELECT p_value IS NOT NULL AND char_length(p_value) <= 1500000 AND p_value ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$' $$;
REVOKE ALL ON FUNCTION public.ga_handover_signature_ok(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ga_handover_person_name(p_user uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ SELECT COALESCE(NULLIF(btrim(p.full_name), ''), p.email) FROM profiles p WHERE p.id = p_user $$;
REVOKE ALL ON FUNCTION public.ga_handover_person_name(uuid) FROM PUBLIC, anon, authenticated;

-- 查「另一個人」有沒有點收簽名權限：has_permission 只能查自己（auth.uid() 必須等於傳入的人），所以建單時要直接看角色授權。
-- 語意與正式區相同：角色指派有效、授權為允許、權限碼啟用；不檢查 roles.is_active、沒有 admin 放行（管理員靠 99 的明確授權）。
CREATE OR REPLACE FUNCTION public.ga_handover_user_can_sign(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_roles ur
      JOIN role_permissions rp ON rp.role_id = ur.role_id
      JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = p_user AND ur.is_active = true AND (ur.expires_at IS NULL OR ur.expires_at > now())
       AND rp.is_allowed = true AND p.is_active = true AND p.code = 'general_affairs.handover.sign')
$$;
REVOKE ALL ON FUNCTION public.ga_handover_user_can_sign(uuid) FROM PUBLIC, anon, authenticated;

-- ===================================================================== 5. 店長交接單函式
-- 建單（總務）：交出店長必須是該門市的店長；兩位都要有「點收簽名」權限；同一門市同時只能有一張進行中的單。
CREATE OR REPLACE FUNCTION public.ga_ws_handover_create(p_store_id uuid, p_out_user_id uuid, p_in_user_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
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
    FROM ga_equipment e WHERE e.store_id = p_store_id AND e.deleted_at IS NULL AND e.status <> 'SCRAPPED';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM ga_handover_log('STORE', v_id, 'CREATED', v_uid, v_note, jsonb_build_object('item_count', v_count, 'out_user_id', p_out_user_id, 'in_user_id', p_in_user_id));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_id, 'handover_no', v_no, 'item_count', v_count));
END $fn$;

-- 逐項點收（交出或接收店長各存各的）：還沒簽名前可反覆修改；有差異必須寫明。
CREATE OR REPLACE FUNCTION public.ga_ws_handover_check(p_order_id uuid, p_checks jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_handover_orders%ROWTYPE;
  v_party text;
  c jsonb;
  v_status text;
  v_note text;
  v_n integer;
  v_saved integer := 0;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF jsonb_typeof(p_checks) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checks) NOT BETWEEN 1 AND 1000 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '點收內容格式錯誤'); END IF;
  SELECT * INTO o FROM ga_handover_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  v_party := CASE WHEN v_uid = o.out_user_id THEN 'OUT' WHEN v_uid = o.in_user_id THEN 'IN' END;
  IF v_party IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有這張交接單上的交出店長與接收店長可以點收'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.sign') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有店長交接點收簽名權限'); END IF;
  IF o.status <> 'PENDING_SIGN' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單目前不能點收，請重新載入', 'code', 'STALE'); END IF;
  IF (v_party = 'OUT' AND o.out_signed_at IS NOT NULL) OR (v_party = 'IN' AND o.in_signed_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '你已經簽名了，不能再修改點收結果', 'code', 'ALREADY_SIGNED');
  END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(p_checks) LOOP
    v_status := c->>'status';
    v_note := NULLIF(btrim(COALESCE(c->>'note', '')), '');
    IF v_status NOT IN ('OK', 'DIFF') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '點收結果只能是「無誤」或「有差異」'); END IF;
    IF v_status = 'DIFF' AND v_note IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '有差異的項目請寫明差異原因'); END IF;
    IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '差異說明最多 300 字'); END IF;
    IF v_status = 'OK' THEN v_note := NULL; END IF;
    IF v_party = 'OUT' THEN
      UPDATE ga_handover_items SET out_status = v_status, out_note = v_note, out_checked_at = now() WHERE id = (c->>'item_id')::uuid AND order_id = o.id;
    ELSE
      UPDATE ga_handover_items SET in_status = v_status, in_note = v_note, in_checked_at = now() WHERE id = (c->>'item_id')::uuid AND order_id = o.id;
    END IF;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '點收項目不屬於這張交接單'); END IF;
    v_saved := v_saved + v_n;
  END LOOP;
  UPDATE ga_handover_orders SET updated_at = now() WHERE id = o.id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'party', v_party, 'saved', v_saved));
END $fn$;

-- 電子簽名：只有單上的交出／接收店長能簽自己那一欄；所有項目都點收過才能簽；雙方簽完進「待總務結案」。
CREATE OR REPLACE FUNCTION public.ga_ws_handover_sign(p_order_id uuid, p_signature text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_handover_orders%ROWTYPE;
  v_party text;
  v_pending integer;
  v_diff integer;
  v_both boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  SELECT * INTO o FROM ga_handover_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  v_party := CASE WHEN v_uid = o.out_user_id THEN 'OUT' WHEN v_uid = o.in_user_id THEN 'IN' END;
  IF v_party IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '只有這張交接單上的交出店長與接收店長可以簽名'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.sign') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有店長交接點收簽名權限'); END IF;
  IF o.status <> 'PENDING_SIGN' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單目前不能簽名，請重新載入', 'code', 'STALE'); END IF;
  IF (v_party = 'OUT' AND o.out_signed_at IS NOT NULL) OR (v_party = 'IN' AND o.in_signed_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '你已經簽過名了', 'code', 'ALREADY_SIGNED');
  END IF;
  IF NOT ga_handover_signature_ok(p_signature) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '簽名格式不正確，請重新簽名'); END IF;
  IF v_party = 'OUT' THEN
    SELECT count(*) FILTER (WHERE out_status = 'PENDING'), count(*) FILTER (WHERE out_status = 'DIFF') INTO v_pending, v_diff FROM ga_handover_items WHERE order_id = o.id;
  ELSE
    SELECT count(*) FILTER (WHERE in_status = 'PENDING'), count(*) FILTER (WHERE in_status = 'DIFF') INTO v_pending, v_diff FROM ga_handover_items WHERE order_id = o.id;
  END IF;
  IF v_pending > 0 THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', format('還有 %s 項設備沒有點收，請全部點收後再簽名', v_pending), 'code', 'ITEMS_PENDING'); END IF;
  IF v_party = 'OUT' THEN
    UPDATE ga_handover_orders SET out_signature = p_signature, out_signed_at = now(), updated_at = now() WHERE id = o.id RETURNING (in_signed_at IS NOT NULL) INTO v_both;
  ELSE
    UPDATE ga_handover_orders SET in_signature = p_signature, in_signed_at = now(), updated_at = now() WHERE id = o.id RETURNING (out_signed_at IS NOT NULL) INTO v_both;
  END IF;
  IF v_both THEN UPDATE ga_handover_orders SET status = 'WAITING_CLOSE' WHERE id = o.id; END IF;
  PERFORM ga_handover_log('STORE', o.id, CASE v_party WHEN 'OUT' THEN 'OUT_SIGNED' ELSE 'IN_SIGNED' END, v_uid, NULL, jsonb_build_object('diff_count', v_diff));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'party', v_party, 'status', CASE WHEN v_both THEN 'WAITING_CLOSE' ELSE 'PENDING_SIGN' END, 'diff_count', v_diff));
END $fn$;

-- 結案（總務）：雙方都簽完才能結案。
CREATE OR REPLACE FUNCTION public.ga_ws_handover_close(p_order_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_handover_orders%ROWTYPE;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_diff integer;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有結案交接單的權限'); END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註最多 500 字'); END IF;
  SELECT * INTO o FROM ga_handover_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  IF o.status <> 'WAITING_CLOSE' OR o.out_signed_at IS NULL OR o.in_signed_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '雙方店長都簽名後才能結案，請重新載入', 'code', 'STALE');
  END IF;
  SELECT count(*) INTO v_diff FROM ga_handover_items WHERE order_id = o.id AND (out_status = 'DIFF' OR in_status = 'DIFF');
  UPDATE ga_handover_orders SET status = 'CLOSED', closed_at = now(), closed_by = v_uid, closed_by_name = ga_ws_actor_name(v_uid), closed_note = v_note, updated_at = now() WHERE id = o.id;
  PERFORM ga_handover_log('STORE', o.id, 'CLOSED', v_uid, v_note, jsonb_build_object('diff_count', v_diff));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'status', 'CLOSED', 'diff_count', v_diff));
END $fn$;

CREATE OR REPLACE FUNCTION public.ga_ws_handover_cancel(p_order_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_handover_orders%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有取消交接單的權限'); END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取消交接單請寫明原因'); END IF;
  IF char_length(v_reason) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '原因最多 500 字'); END IF;
  SELECT * INTO o FROM ga_handover_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  IF o.status NOT IN ('PENDING_SIGN', 'WAITING_CLOSE') THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單已經結案或取消，請重新載入', 'code', 'STALE'); END IF;
  UPDATE ga_handover_orders SET status = 'CANCELED', canceled_at = now(), canceled_by = v_uid, canceled_by_name = ga_ws_actor_name(v_uid), canceled_reason = v_reason, updated_at = now() WHERE id = o.id;
  PERFORM ga_handover_log('STORE', o.id, 'CANCELED', v_uid, v_reason);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'status', 'CANCELED'));
END $fn$;

-- ===================================================================== 6. 人員設備交接單函式
-- 建單（總務）：帶出該員保管中的設備快照；沒有保管設備就不開單；同一人同時只能有一張進行中的單。接手人可先不填（結案前再補）。
CREATE OR REPLACE FUNCTION public.ga_ws_custody_handover_create(p_employee_id uuid, p_receiver_employee_id uuid DEFAULT NULL, p_reason_kind text DEFAULT 'RESIGNATION', p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  emp store_employees%ROWTYPE;
  rec store_employees%ROWTYPE;
  v_id uuid;
  v_no text;
  v_count integer;
  v_dept_id uuid;
  v_dept_name text;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有建立交接單的權限'); END IF;
  IF COALESCE(p_reason_kind, 'RESIGNATION') NOT IN ('RESIGNATION', 'MOVEMENT', 'OTHER') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '交接原因不正確'); END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註最多 500 字'); END IF;
  SELECT * INTO emp FROM store_employees WHERE id = p_employee_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到這位人員'); END IF;
  IF p_receiver_employee_id IS NOT NULL THEN
    IF p_receiver_employee_id = p_employee_id THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '接手人不能是交出設備的本人'); END IF;
    SELECT * INTO rec FROM store_employees WHERE id = p_receiver_employee_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到接手人'); END IF;
    IF rec.is_active IS NOT TRUE THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '接手人已經不在職，請重新選擇'); END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM ga_custody_handovers WHERE employee_id = p_employee_id AND status = 'OPEN') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這位人員已經有進行中的設備交接單，請先結案或取消', 'code', 'OPEN_HANDOVER');
  END IF;
  SELECT count(*) INTO v_count FROM ga_equipment WHERE custodian_employee_id = p_employee_id AND deleted_at IS NULL AND status <> 'SCRAPPED';
  IF v_count = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '這位人員目前沒有保管中的設備，不需要交接單'); END IF;
  -- 原部門：優先用組織成員資料的主要單位；沒有就用設備上的使用單位。
  SELECT ou.id, ou.name INTO v_dept_id, v_dept_name
    FROM organization_memberships m JOIN organization_units ou ON ou.id = m.organization_unit_id
   WHERE emp.user_id IS NOT NULL AND m.user_id = emp.user_id AND (m.effective_to IS NULL OR m.effective_to >= current_date)
   ORDER BY m.is_primary DESC NULLS LAST, m.effective_from DESC NULLS LAST LIMIT 1;
  IF v_dept_id IS NULL THEN
    SELECT ou.id, ou.name INTO v_dept_id, v_dept_name
      FROM ga_equipment e JOIN organization_units ou ON ou.id = e.use_department_id
     WHERE e.custodian_employee_id = p_employee_id AND e.deleted_at IS NULL AND e.status <> 'SCRAPPED'
     GROUP BY ou.id, ou.name ORDER BY count(*) DESC, ou.name LIMIT 1;
  END IF;
  v_no := 'CH' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('public.ga_custody_handover_no_seq')::text, 4, '0');
  INSERT INTO ga_custody_handovers (handover_no, employee_id, employee_code, employee_name, department_id, department_name, position, reason_kind,
                                    receiver_employee_id, receiver_name, note, created_by, created_by_name)
  VALUES (v_no, emp.id, emp.employee_code, emp.employee_name, v_dept_id, v_dept_name, COALESCE(NULLIF(btrim(emp.current_position), ''), NULLIF(btrim(emp.position), '')),
          COALESCE(p_reason_kind, 'RESIGNATION'), p_receiver_employee_id, rec.employee_name, v_note, v_uid, ga_ws_actor_name(v_uid)) RETURNING id INTO v_id;
  INSERT INTO ga_custody_handover_items (order_id, equipment_id, asset_code, property_no, name, brand, model, serial_number, use_department_name, location_name, sort_order)
  SELECT v_id, e.id, e.asset_code, e.property_no, e.name, e.brand, e.model, e.serial_number, ou.name, l.name,
         (row_number() OVER (ORDER BY e.asset_code NULLS LAST, e.name, e.id))::integer
    FROM ga_equipment e
    LEFT JOIN organization_units ou ON ou.id = e.use_department_id
    LEFT JOIN ga_inventory_locations l ON l.id = e.inventory_location_id
   WHERE e.custodian_employee_id = p_employee_id AND e.deleted_at IS NULL AND e.status <> 'SCRAPPED';
  PERFORM ga_handover_log('CUSTODY', v_id, 'CREATED', v_uid, v_note, jsonb_build_object('item_count', v_count, 'receiver_employee_id', p_receiver_employee_id));
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_id, 'handover_no', v_no, 'item_count', v_count));
END $fn$;

-- 修改（簽名前或後、結案前都可以）：接手人（NULL＝沒有接手人）、備註、每台設備的註記。
CREATE OR REPLACE FUNCTION public.ga_ws_custody_handover_update(p_id uuid, p_receiver_employee_id uuid, p_note text DEFAULT NULL, p_item_notes jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_custody_handovers%ROWTYPE;
  rec store_employees%ROWTYPE;
  c jsonb;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_item_note text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有修改交接單的權限'); END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註最多 500 字'); END IF;
  SELECT * INTO o FROM ga_custody_handovers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  IF o.status <> 'OPEN' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單已經結案或取消，不能修改', 'code', 'STALE'); END IF;
  IF p_receiver_employee_id IS NOT NULL THEN
    IF p_receiver_employee_id = o.employee_id THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '接手人不能是交出設備的本人'); END IF;
    SELECT * INTO rec FROM store_employees WHERE id = p_receiver_employee_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到接手人'); END IF;
    IF rec.is_active IS NOT TRUE THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '接手人已經不在職，請重新選擇'); END IF;
  END IF;
  IF p_item_notes IS NOT NULL THEN
    IF jsonb_typeof(p_item_notes) <> 'array' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '設備註記格式錯誤'); END IF;
    FOR c IN SELECT value FROM jsonb_array_elements(p_item_notes) LOOP
      v_item_note := NULLIF(btrim(COALESCE(c->>'note', '')), '');
      IF v_item_note IS NOT NULL AND char_length(v_item_note) > 300 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '設備註記最多 300 字'); END IF;
      UPDATE ga_custody_handover_items SET note = v_item_note WHERE id = (c->>'item_id')::uuid AND order_id = o.id;
    END LOOP;
  END IF;
  UPDATE ga_custody_handovers SET receiver_employee_id = p_receiver_employee_id, receiver_name = rec.employee_name, note = v_note, updated_at = now() WHERE id = o.id;
  PERFORM ga_handover_log('CUSTODY', o.id, 'UPDATED', v_uid, NULL, jsonb_build_object('receiver_employee_id', p_receiver_employee_id));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id));
END $fn$;

-- 簽名：電子簽名要附簽名圖；紙本列印簽名後由總務按「紙本已簽」登記。
CREATE OR REPLACE FUNCTION public.ga_ws_custody_handover_sign(p_id uuid, p_method text, p_signature text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_custody_handovers%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有登記簽名的權限'); END IF;
  IF p_method NOT IN ('ELECTRONIC', 'PAPER') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '簽名方式不正確'); END IF;
  IF p_method = 'ELECTRONIC' AND NOT ga_handover_signature_ok(p_signature) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請在畫面上簽名（簽名格式不正確）'); END IF;
  SELECT * INTO o FROM ga_custody_handovers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  IF o.status <> 'OPEN' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單已經結案或取消', 'code', 'STALE'); END IF;
  IF o.signed_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單已經簽名了', 'code', 'ALREADY_SIGNED'); END IF;
  UPDATE ga_custody_handovers SET sign_method = p_method, signature = CASE WHEN p_method = 'ELECTRONIC' THEN p_signature END,
         signed_at = now(), signed_by = v_uid, signed_by_name = ga_ws_actor_name(v_uid), updated_at = now() WHERE id = o.id;
  PERFORM ga_handover_log('CUSTODY', o.id, CASE p_method WHEN 'ELECTRONIC' THEN 'SIGNED_ELECTRONIC' ELSE 'SIGNED_PAPER' END, v_uid, NULL);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'sign_method', p_method));
END $fn$;

-- 結案：已簽名才可。有接手人→逐台把保管人換成接手人；沒有接手人→開一份總務暫管清單並清空保管人（設備仍留在原使用單位）。
-- 結案當下保管人已經不是交出人的設備（例如中途被別的流程換掉）會略過並記錄。
CREATE OR REPLACE FUNCTION public.ga_ws_custody_handover_close(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_custody_handovers%ROWTYPE;
  rec store_employees%ROWTYPE;
  it record;
  v_eq ga_equipment%ROWTYPE;
  v_holding uuid;
  v_hno text;
  v_moved integer := 0;
  v_skipped integer := 0;
  v_outcome text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有結案交接單的權限'); END IF;
  SELECT * INTO o FROM ga_custody_handovers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  IF o.status <> 'OPEN' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單已經結案或取消', 'code', 'STALE'); END IF;
  IF o.signed_at IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '請先完成簽名（電子簽名，或列印簽名後登記紙本已簽）再結案', 'code', 'NOT_SIGNED'); END IF;
  IF o.receiver_employee_id IS NOT NULL THEN
    SELECT * INTO rec FROM store_employees WHERE id = o.receiver_employee_id;
    IF NOT FOUND OR rec.is_active IS NOT TRUE THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '接手人已經不在職，請重新選擇接手人或改為轉總務暫管'); END IF;
  ELSE
    v_hno := 'CK' || to_char(now() AT TIME ZONE 'Asia/Taipei', 'YYYYMMDD') || '-' || lpad(nextval('public.ga_custody_holding_no_seq')::text, 4, '0');
    INSERT INTO ga_custody_holdings (holding_no, source_handover_id, origin_employee_id, origin_employee_code, origin_employee_name, origin_department_id, origin_department_name,
                                     origin_position, created_by, created_by_name)
    VALUES (v_hno, o.id, o.employee_id, o.employee_code, o.employee_name, o.department_id, o.department_name, o.position, v_uid, ga_ws_actor_name(v_uid)) RETURNING id INTO v_holding;
  END IF;
  FOR it IN SELECT * FROM ga_custody_handover_items WHERE order_id = o.id ORDER BY sort_order LOOP
    SELECT * INTO v_eq FROM ga_equipment WHERE id = it.equipment_id FOR UPDATE;
    IF NOT FOUND OR v_eq.deleted_at IS NOT NULL OR v_eq.status = 'SCRAPPED' OR v_eq.custodian_employee_id IS DISTINCT FROM o.employee_id THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    IF o.receiver_employee_id IS NOT NULL THEN
      UPDATE ga_equipment SET custodian_employee_id = o.receiver_employee_id WHERE id = v_eq.id;
      INSERT INTO ga_custody_events (equipment_id, event_type, from_employee_id, from_name, to_employee_id, to_name, handover_id, actor_id, actor_name)
      VALUES (v_eq.id, 'CUSTODY_TRANSFERRED', o.employee_id, o.employee_name, o.receiver_employee_id, rec.employee_name, o.id, v_uid, ga_ws_actor_name(v_uid));
    ELSE
      UPDATE ga_equipment SET custodian_employee_id = NULL WHERE id = v_eq.id;
      INSERT INTO ga_custody_holding_items (holding_id, equipment_id, asset_code, property_no, name, brand, model, serial_number, use_department_name, location_name, sort_order, note)
      VALUES (v_holding, v_eq.id, it.asset_code, it.property_no, it.name, it.brand, it.model, it.serial_number, it.use_department_name, it.location_name, it.sort_order, it.note);
      INSERT INTO ga_custody_events (equipment_id, event_type, from_employee_id, from_name, handover_id, holding_id, actor_id, actor_name)
      VALUES (v_eq.id, 'CUSTODY_TO_HOLDING', o.employee_id, o.employee_name, o.id, v_holding, v_uid, ga_ws_actor_name(v_uid));
    END IF;
    v_moved := v_moved + 1;
  END LOOP;
  IF o.receiver_employee_id IS NULL AND v_moved = 0 THEN
    DELETE FROM ga_custody_holdings WHERE id = v_holding;
    v_holding := NULL;
    IF v_hno IS NOT NULL THEN NULL; END IF;
  END IF;
  v_outcome := CASE WHEN v_moved = 0 THEN 'NOTHING' WHEN o.receiver_employee_id IS NOT NULL THEN 'TRANSFERRED' ELSE 'HOLDING' END;
  UPDATE ga_custody_handovers SET status = 'CLOSED', outcome = v_outcome, moved_count = v_moved, skipped_count = v_skipped, closed_at = now(), closed_by = v_uid,
         closed_by_name = ga_ws_actor_name(v_uid), updated_at = now() WHERE id = o.id;
  PERFORM ga_handover_log('CUSTODY', o.id, 'CLOSED', v_uid, NULL, jsonb_build_object('outcome', v_outcome, 'moved', v_moved, 'skipped', v_skipped, 'holding_id', v_holding));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'status', 'CLOSED', 'outcome', v_outcome, 'moved', v_moved, 'skipped', v_skipped, 'holding_id', v_holding));
END $fn$;

CREATE OR REPLACE FUNCTION public.ga_ws_custody_handover_cancel(p_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  o ga_custody_handovers%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有取消交接單的權限'); END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '取消交接單請寫明原因'); END IF;
  IF char_length(v_reason) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '原因最多 500 字'); END IF;
  SELECT * INTO o FROM ga_custody_handovers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到交接單'); END IF;
  IF o.status <> 'OPEN' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這張交接單已經結案或取消', 'code', 'STALE'); END IF;
  UPDATE ga_custody_handovers SET status = 'CANCELED', canceled_at = now(), canceled_by = v_uid, canceled_by_name = ga_ws_actor_name(v_uid), canceled_reason = v_reason, updated_at = now() WHERE id = o.id;
  PERFORM ga_handover_log('CUSTODY', o.id, 'CANCELED', v_uid, v_reason);
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', o.id, 'status', 'CANCELED'));
END $fn$;

-- ===================================================================== 7. 總務暫管清單：整份轉給新人
CREATE OR REPLACE FUNCTION public.ga_ws_custody_holding_transfer(p_holding_id uuid, p_receiver_employee_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  h ga_custody_holdings%ROWTYPE;
  rec store_employees%ROWTYPE;
  it record;
  v_eq ga_equipment%ROWTYPE;
  v_moved integer := 0;
  v_skipped integer := 0;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.handover.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有轉移暫管清單的權限'); END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '備註最多 500 字'); END IF;
  IF p_receiver_employee_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇接手的新人'); END IF;
  SELECT * INTO h FROM ga_custody_holdings WHERE id = p_holding_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到暫管清單'); END IF;
  IF h.status <> 'HOLDING' THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '這份暫管清單已經轉給別人了，請重新載入', 'code', 'STALE'); END IF;
  SELECT * INTO rec FROM store_employees WHERE id = p_receiver_employee_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到接手的新人'); END IF;
  IF rec.is_active IS NOT TRUE THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '接手的人已經不在職，請重新選擇'); END IF;
  IF rec.id = h.origin_employee_id THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '不能轉回原保管人'); END IF;
  FOR it IN SELECT * FROM ga_custody_holding_items WHERE holding_id = h.id AND released_at IS NULL ORDER BY sort_order LOOP
    SELECT * INTO v_eq FROM ga_equipment WHERE id = it.equipment_id FOR UPDATE;
    IF NOT FOUND OR v_eq.deleted_at IS NOT NULL OR v_eq.status = 'SCRAPPED' OR v_eq.store_id IS NOT NULL OR v_eq.custodian_employee_id IS NOT NULL THEN
      UPDATE ga_custody_holding_items SET result = 'SKIPPED', result_note = '設備已被刪除、已報廢、已有保管人或已移到門市，沒有轉移', released_at = now() WHERE id = it.id;
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    UPDATE ga_equipment SET custodian_employee_id = rec.id WHERE id = v_eq.id;
    UPDATE ga_custody_holding_items SET result = 'TRANSFERRED', released_at = now() WHERE id = it.id;
    INSERT INTO ga_custody_events (equipment_id, event_type, from_name, to_employee_id, to_name, handover_id, holding_id, actor_id, actor_name, note)
    VALUES (v_eq.id, 'HOLDING_TRANSFERRED', '總務暫管', rec.id, rec.employee_name, h.source_handover_id, h.id, v_uid, ga_ws_actor_name(v_uid), v_note);
    v_moved := v_moved + 1;
  END LOOP;
  UPDATE ga_custody_holdings SET status = 'TRANSFERRED', transferred_to_employee_id = rec.id, transferred_to_name = rec.employee_name, transferred_at = now(),
         transferred_by = v_uid, transferred_by_name = ga_ws_actor_name(v_uid), transfer_note = v_note, updated_at = now() WHERE id = h.id;
  PERFORM ga_handover_log('HOLDING', h.id, 'TRANSFERRED', v_uid, v_note, jsonb_build_object('to_employee_id', rec.id, 'moved', v_moved, 'skipped', v_skipped));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', h.id, 'status', 'TRANSFERRED', 'moved', v_moved, 'skipped', v_skipped));
END $fn$;

REVOKE ALL ON FUNCTION public.ga_ws_handover_create(uuid, uuid, uuid, text), public.ga_ws_handover_check(uuid, jsonb), public.ga_ws_handover_sign(uuid, text),
  public.ga_ws_handover_close(uuid, text), public.ga_ws_handover_cancel(uuid, text), public.ga_ws_custody_handover_create(uuid, uuid, text, text),
  public.ga_ws_custody_handover_update(uuid, uuid, text, jsonb), public.ga_ws_custody_handover_sign(uuid, text, text), public.ga_ws_custody_handover_close(uuid),
  public.ga_ws_custody_handover_cancel(uuid, text), public.ga_ws_custody_holding_transfer(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_handover_create(uuid, uuid, uuid, text), public.ga_ws_handover_check(uuid, jsonb), public.ga_ws_handover_sign(uuid, text),
  public.ga_ws_handover_close(uuid, text), public.ga_ws_handover_cancel(uuid, text), public.ga_ws_custody_handover_create(uuid, uuid, text, text),
  public.ga_ws_custody_handover_update(uuid, uuid, text, jsonb), public.ga_ws_custody_handover_sign(uuid, text, text), public.ga_ws_custody_handover_close(uuid),
  public.ga_ws_custody_handover_cancel(uuid, text), public.ga_ws_custody_holding_transfer(uuid, uuid, text) TO authenticated, service_role;

-- 建單挑人用：在資料庫端分組算每人保管件數（避免 PostgREST 1000 列上限把後面的人漏掉）。只給伺服端（service_role）。
CREATE OR REPLACE FUNCTION public.ga_custody_held_employees(p_q text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS TABLE (id uuid, employee_code text, employee_name text, employee_position text, is_active boolean, held_count bigint, has_open_handover boolean)
LANGUAGE sql STABLE SET search_path = public AS $fn$
  SELECT se.id, se.employee_code::text, se.employee_name::text, COALESCE(NULLIF(se.current_position::text, ''), se.position::text), se.is_active IS NOT FALSE, h.cnt,
         EXISTS (SELECT 1 FROM ga_custody_handovers o WHERE o.employee_id = se.id AND o.status = 'OPEN')
    FROM (SELECT e.custodian_employee_id AS eid, count(*) AS cnt FROM ga_equipment e
           WHERE e.custodian_employee_id IS NOT NULL AND e.deleted_at IS NULL AND e.status <> 'SCRAPPED' GROUP BY e.custodian_employee_id) h
    JOIN store_employees se ON se.id = h.eid
   WHERE COALESCE(btrim(p_q), '') = ''
      OR se.employee_name ILIKE '%' || replace(replace(replace(btrim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%'
      OR se.employee_code ILIKE '%' || replace(replace(replace(btrim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%'
   ORDER BY h.cnt DESC, se.employee_name
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
$fn$;
REVOKE ALL ON FUNCTION public.ga_custody_held_employees(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_custody_held_employees(text, integer) TO service_role;

-- ===================================================================== 8. 保管人檢視：加「總務暫管中」(GA_HOLDING)
-- 注意：GA_HOLDING 看的是「設備還在未轉出的暫管清單裡」，不是即時實況；暫管中的設備若被別處手動指定保管人再清空，會又顯示暫管。維護時請走交接流程改保管人。
-- 其餘欄位與四種既有狀態的算法與 99 版逐字相同；只在「沒有門市、沒有保管員工」且設備還在某份未轉出的暫管清單裡時，顯示暫管（排在「總務倉」之前）。
CREATE OR REPLACE VIEW public.ga_equipment_custody_v AS
SELECT e.id AS equipment_id,
       CASE WHEN e.store_id IS NOT NULL THEN 'STORE' WHEN e.use_department_id IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END AS holder_kind,
       e.store_id, e.use_department_id, d.name AS use_department_name, e.inventory_location_id, l.name AS location_name,
       CASE WHEN e.store_id IS NOT NULL THEN 'STORE_MANAGER'
            WHEN e.custodian_employee_id IS NOT NULL THEN 'EMPLOYEE'
            WHEN EXISTS (SELECT 1 FROM public.ga_custody_holding_items hi JOIN public.ga_custody_holdings h ON h.id = hi.holding_id
                          WHERE hi.equipment_id = e.id AND hi.released_at IS NULL AND h.status = 'HOLDING') THEN 'GA_HOLDING'
            WHEN e.use_department_id IS NULL AND e.inventory_location_id IS NOT NULL THEN 'GENERAL_AFFAIRS'
            ELSE 'UNASSIGNED' END AS custodian_kind,
       CASE WHEN e.store_id IS NOT NULL THEN (SELECT string_agg(COALESCE(NULLIF(btrim(p.full_name), ''), p.email), '、' ORDER BY sm.is_primary DESC, p.full_name)
                                               FROM store_managers sm JOIN profiles p ON p.id = sm.user_id WHERE sm.store_id = e.store_id AND sm.role_type = 'store_manager')
            WHEN e.custodian_employee_id IS NOT NULL THEN (SELECT se.employee_name FROM store_employees se WHERE se.id = e.custodian_employee_id)
            WHEN EXISTS (SELECT 1 FROM public.ga_custody_holding_items hi JOIN public.ga_custody_holdings h ON h.id = hi.holding_id
                          WHERE hi.equipment_id = e.id AND hi.released_at IS NULL AND h.status = 'HOLDING')
              THEN '總務暫管（原保管人：' || (SELECT h.origin_employee_name FROM public.ga_custody_holding_items hi JOIN public.ga_custody_holdings h ON h.id = hi.holding_id
                                              WHERE hi.equipment_id = e.id AND hi.released_at IS NULL AND h.status = 'HOLDING' ORDER BY h.created_at DESC LIMIT 1) || '）'
            WHEN e.use_department_id IS NULL AND e.inventory_location_id IS NOT NULL THEN '總務'
            END AS custodian_name,
       CASE WHEN e.store_id IS NOT NULL THEN (SELECT array_agg(sm.user_id) FROM store_managers sm WHERE sm.store_id = e.store_id AND sm.role_type = 'store_manager')
            WHEN e.custodian_employee_id IS NOT NULL THEN (SELECT ARRAY[se.user_id] FROM store_employees se WHERE se.id = e.custodian_employee_id AND se.user_id IS NOT NULL)
            END AS custodian_user_ids
FROM public.ga_equipment e
LEFT JOIN public.organization_units d ON d.id = e.use_department_id
LEFT JOIN public.ga_inventory_locations l ON l.id = e.inventory_location_id;
COMMENT ON VIEW public.ga_equipment_custody_v IS '設備放置與保管人（即時算）：holder_kind STORE/DEPARTMENT/WAREHOUSE；custodian_kind STORE_MANAGER/EMPLOYEE/GENERAL_AFFAIRS/GA_HOLDING/UNASSIGNED';
REVOKE ALL ON public.ga_equipment_custody_v FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_equipment_custody_v TO service_role;

COMMIT;
