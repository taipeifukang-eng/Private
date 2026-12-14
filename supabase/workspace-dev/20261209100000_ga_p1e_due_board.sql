-- 總務第二批 E 組：到期提醒看板與耐用年限（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/123_ga_p1e_due_board.sql）。
-- 規格：docs/vue-workspace/parity-plan/ga-phase1-spec.md 第 5.1 節、ga-phase1b-survey-decisions.md（e1~e6）。白話：
--   1. 新權限碼 general_affairs.due_board.view（看到期提醒）、general_affairs.due_board.manage（標示處理狀態）；補給目前持有廠商或設備查看／管理的角色與 admin。
--   2. 新表：ga_due_reminder_states（處理狀態，鍵＝來源＋資料編號＋到期日，天然符合「到期日改變就是新的一筆」）、ga_due_reminder_notes（備註，只增不改）、
--      ga_due_reminder_events（狀態變更紀錄，只增不改）、ga_due_life_default_log（品類預設耐用年數的套用紀錄，供還原）。四張表都只開給資料庫函式，一般登入身分不能直接讀寫。
--   3. 共用計算函式 ga_due_items(p_horizon_days)：合約、保固、年限三種來源的到期項目，看板、清冊、首頁摘要只呼叫它；到期日當天不算逾期（days_left < 0 才逾期），逾期沒有下限。
--      ga_vd_contract_due_within 與舊 ga_vd_contract_due 的 30 天條件逐筆一致（舊函式不替換）。
--   4. 看板、摘要、批次標狀態（上限 200，逐筆各自成敗）、備註、清冊與「未設年限」、品類預設耐用年數批次填寫、設備清單年限到期日與篩選用的函式。
--   5. 品類預設耐用年數的「建議值」區塊（見檔尾 v_apply）使用者已於 2026-12-14 確認並改為 true；只填空值、不覆蓋已填的，並記錄被填的品類供還原。
-- 本遷移沒有替換任何既有函式，所以沒有函式備份與 md5 守衛；日期一律用 ga_po_today()（台北時間）。不動 ga_equipment 欄位（不需呼叫欄位授權同步）。可重複執行。還原：20261209100000_ga_p1e_due_board.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
  IF to_regclass('public.ga_equipment') IS NULL OR to_regclass('public.ga_vendors') IS NULL OR to_regclass('public.ga_item_categories') IS NULL OR to_regclass('public.ga_parts') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_equipment／ga_vendors／ga_item_categories／ga_parts';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'deleted_at')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'useful_life_years')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'purchased_at')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name = 'default_useful_life_years') THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_equipment.deleted_at／useful_life_years／purchased_at 或 ga_item_categories.default_useful_life_years';
  END IF;
  IF to_regprocedure('public.ga_po_today()') IS NULL OR to_regprocedure('public.ga_vd_contract_due(text,boolean,date)') IS NULL OR to_regprocedure('public.ga_vd_can_view(uuid)') IS NULL
     OR to_regprocedure('public.ga_vd_can_manage(uuid)') IS NULL OR to_regprocedure('public.ga_rq_err(integer,text,text,jsonb)') IS NULL OR to_regprocedure('public.ga_rq_catch(text,text)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_po_today／ga_vd_contract_due／ga_vd_can_view／ga_vd_can_manage／ga_rq_err／ga_rq_catch';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------------------------------------- 1. 權限碼與授權
INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('general_affairs', 'due_board', 'general_affairs.due_board.view', 'view', '可查看到期提醒看板（廠商合約、設備保固、設備年限）與到期清冊；實際看得到哪些來源，還要有該來源的廠商或設備查看權限'),
  ('general_affairs', 'due_board', 'general_affairs.due_board.manage', 'manage', '可在到期提醒看板標示處理狀態（待處理、處理中、已完成、不需處理）與批次標示；店長只能留備註，不能標狀態')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

-- 看：admin 與持有廠商或設備「查看／管理」的角色；標：admin 與持有廠商或設備「管理」的角色（總務、工務）。督導、人資主管唯讀只拿到看。
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT DISTINCT r.id, x.id, true
  FROM public.roles r
  CROSS JOIN (SELECT id FROM public.permissions WHERE code = 'general_affairs.due_board.view') x
 WHERE r.code = 'admin'
    OR EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id
                WHERE rp.role_id = r.id AND rp.is_allowed AND p.code IN ('general_affairs.vendor.view', 'general_affairs.vendor.manage', 'general_affairs.equipment.view', 'general_affairs.equipment.manage'))
ON CONFLICT (role_id, permission_id) DO NOTHING;  -- 重跑不會把人工撤掉的授權勾回來
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT DISTINCT r.id, x.id, true
  FROM public.roles r
  CROSS JOIN (SELECT id FROM public.permissions WHERE code = 'general_affairs.due_board.manage') x
 WHERE r.code = 'admin'
    OR EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id
                WHERE rp.role_id = r.id AND rp.is_allowed AND p.code IN ('general_affairs.vendor.manage', 'general_affairs.equipment.manage'))
ON CONFLICT (role_id, permission_id) DO NOTHING;  -- 重跑不會把人工撤掉的授權勾回來

-- ---------------------------------------------------------------------------------------------------- 2. 資料表
CREATE TABLE IF NOT EXISTS public.ga_due_reminder_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE')),
  ref_id uuid NOT NULL,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'IN_PROGRESS', 'DONE', 'NOT_NEEDED')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 200),
  note text CHECK (note IS NULL OR char_length(note) <= 500),
  handled_by uuid,
  handled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT ga_due_states_unique UNIQUE (source, ref_id, due_date),
  CONSTRAINT ga_due_states_reason_required CHECK (status <> 'NOT_NEEDED' OR (reason IS NOT NULL AND btrim(reason) <> ''))
);
COMMENT ON TABLE public.ga_due_reminder_states IS '到期提醒處理狀態（鍵＝來源＋資料編號＋到期日；沒有列＝待處理）。只由 ga_ws_due_set_status 寫入。';

CREATE TABLE IF NOT EXISTS public.ga_due_reminder_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE')),
  ref_id uuid NOT NULL,
  due_date date NOT NULL,
  store_id uuid,
  note text NOT NULL CHECK (char_length(btrim(note)) BETWEEN 1 AND 500),
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_due_notes_key ON public.ga_due_reminder_notes (source, ref_id, due_date);

CREATE TABLE IF NOT EXISTS public.ga_due_reminder_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  ref_id uuid NOT NULL,
  due_date date NOT NULL,
  from_status text,
  to_status text NOT NULL,
  reason text,
  note text,
  actor_id uuid,
  actor_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_due_events_key ON public.ga_due_reminder_events (source, ref_id, due_date);

CREATE TABLE IF NOT EXISTS public.ga_due_life_default_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL,
  old_value numeric,
  new_value numeric NOT NULL,
  origin text NOT NULL CHECK (origin IN ('MIGRATION', 'RPC', 'RPC_OVERWRITE')),
  applied_by uuid,
  applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ga_due_life_log_cat ON public.ga_due_life_default_log (category_id);

-- 備註與事件只增不改（觸發器擋 UPDATE／DELETE）
CREATE OR REPLACE FUNCTION public.ga_due_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION 'DUE_APPEND_ONLY: 到期提醒的備註與處理紀錄只能新增，不能修改或刪除';
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_due_notes_append_only ON public.ga_due_reminder_notes;
CREATE TRIGGER trg_ga_due_notes_append_only BEFORE UPDATE OR DELETE ON public.ga_due_reminder_notes FOR EACH ROW EXECUTE FUNCTION public.ga_due_append_only();
DROP TRIGGER IF EXISTS trg_ga_due_events_append_only ON public.ga_due_reminder_events;
CREATE TRIGGER trg_ga_due_events_append_only BEFORE UPDATE OR DELETE ON public.ga_due_reminder_events FOR EACH ROW EXECUTE FUNCTION public.ga_due_append_only();

-- 只開資料庫函式：RLS 開啟、不建任何政策、撤銷一般身分的所有權限
ALTER TABLE public.ga_due_reminder_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_due_reminder_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_due_reminder_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_due_life_default_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ga_due_reminder_states, public.ga_due_reminder_notes, public.ga_due_reminder_events, public.ga_due_life_default_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ga_due_reminder_states, public.ga_due_reminder_notes, public.ga_due_reminder_events, public.ga_due_life_default_log TO service_role;

-- 索引：保固與年限的到期日（只含會進提醒的設備）。合約條件筆數少，不另建。
CREATE INDEX IF NOT EXISTS idx_ga_equipment_due_warranty ON public.ga_equipment (warranty_end_date)
  WHERE has_warranty AND warranty_end_date IS NOT NULL AND status NOT IN ('RETIRED', 'SCRAPPED') AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_due_purchased ON public.ga_equipment (purchased_at)
  WHERE purchased_at IS NOT NULL AND status NOT IN ('RETIRED', 'SCRAPPED') AND deleted_at IS NULL;

-- ---------------------------------------------------------------------------------------------------- 3. 共用計算函式
-- 合約到期（與舊 ga_vd_contract_due 同一語意，只是天數可帶入；舊函式不替換）
CREATE OR REPLACE FUNCTION public.ga_vd_contract_due_within(p_status text, p_required boolean, p_end date, p_days integer)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT p_status = 'active' AND COALESCE(p_required, false) AND p_end IS NOT NULL AND p_end <= public.ga_po_today() + COALESCE(p_days, 30); $function$;

-- 有效耐用年數：單件優先、否則品類預設；0 視同未設
CREATE OR REPLACE FUNCTION public.ga_due_eff_life(p_equipment_years numeric, p_category_years numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT NULLIF(COALESCE(p_equipment_years, p_category_years), 0); $function$;

-- 年限到期日 ＝ 取得日 ＋ round(年數 × 12) 個月（月底自動收斂，例如 1/31 加 1 個月 ＝ 2/28 或 2/29）
CREATE OR REPLACE FUNCTION public.ga_due_life_date(p_purchased date, p_years numeric)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT CASE WHEN p_purchased IS NULL OR p_years IS NULL OR p_years <= 0 THEN NULL
                         ELSE (p_purchased + make_interval(months => round(p_years * 12)::integer))::date END; $function$;

-- 目前登入者的可見範圍（內部使用）：view／manage、可看的來源、店長路徑可看的門市
CREATE OR REPLACE FUNCTION public.ga_due_scope()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_manage boolean;
  v_view boolean;
  v_eq boolean;
  v_sw boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('uid', null, 'view', false, 'manage', false, 'contract', false, 'equipment', false, 'eq_any', false, 'stores', '[]'::jsonb);
  END IF;
  v_manage := COALESCE(public.has_permission(v_uid, 'general_affairs.due_board.manage'), false);
  v_view := v_manage OR COALESCE(public.has_permission(v_uid, 'general_affairs.due_board.view'), false);
  v_eq := COALESCE(public.has_permission(v_uid, 'general_affairs.equipment.view'), false) OR COALESCE(public.has_permission(v_uid, 'general_affairs.equipment.manage'), false);
  v_sw := COALESCE(public.has_permission(v_uid, 'general_affairs.service_center.access'), false);
  RETURN jsonb_build_object(
    'uid', v_uid, 'view', v_view, 'manage', v_manage,
    'contract', v_view AND COALESCE(public.ga_vd_can_view(v_uid), false),
    'equipment', v_view AND v_eq,
    'eq_any', v_eq,
    'stores', CASE WHEN v_sw THEN COALESCE((SELECT jsonb_agg(DISTINCT m.store_id) FROM public.store_managers m WHERE m.user_id = v_uid), '[]'::jsonb) ELSE '[]'::jsonb END);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_due_scope() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_due_scope() TO authenticated, service_role;

-- 到期項目（看板、清冊、首頁摘要共用的唯一計算）。依登入者身分只回他看得到的項目：
--   合約：需 due_board.view 與廠商查看；設備保固與年限：需 due_board.view 與設備查看（看全部），或店長路徑（名單內門市＋服務中心入口，只看自己門市）。
--   逾期沒有下限；到期日當天不算逾期（days_left = 到期日 − 台北今天，< 0 才逾期）；p_horizon_days 是往後看幾天（預設 90）。
--   已退役、已報廢、已刪除的設備不列；已完成／不需處理的項目仍會列出（handled_status 標明），由呼叫端決定要不要隱藏。
CREATE OR REPLACE FUNCTION public.ga_due_items(p_horizon_days integer DEFAULT 90)
 RETURNS TABLE (source text, ref_id uuid, due_date date, days_left integer, title text, sub text, store_id uuid, store_label text, category_label text, handled_status text, note_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_today date := public.ga_po_today();
  v_h integer := LEAST(GREATEST(COALESCE(p_horizon_days, 90), 0), 3650);
  v_stores uuid[];
  v_contract boolean := COALESCE((v_scope->>'contract')::boolean, false);
  v_eq_all boolean := COALESCE((v_scope->>'equipment')::boolean, false);
BEGIN
  v_stores := ARRAY(SELECT jsonb_array_elements_text(v_scope->'stores')::uuid);
  RETURN QUERY
  WITH eq AS (
    SELECT e.id AS eid, e.name AS ename, e.asset_code AS ecode, e.brand AS ebrand, e.model AS emodel, e.store_id AS estore, e.purchased_at AS epurchased,
           e.has_warranty AS ewarranty, e.warranty_end_date AS ewend, c.name AS cname, l.yrs AS yrs,
           (CASE WHEN s.id IS NULL THEN NULL ELSE s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name) END) AS slabel
      FROM public.ga_equipment e
      LEFT JOIN public.ga_parts p ON p.id = e.part_id
      LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
      LEFT JOIN public.stores s ON s.id = e.store_id
      CROSS JOIN LATERAL (SELECT public.ga_due_eff_life(e.useful_life_years, c.default_useful_life_years) AS yrs) l
     WHERE e.deleted_at IS NULL AND e.status NOT IN ('RETIRED', 'SCRAPPED')
       AND (v_eq_all OR (e.store_id IS NOT NULL AND e.store_id = ANY (v_stores)))
  ), items AS (
    SELECT 'VENDOR_CONTRACT'::text AS src, v.id AS rid, v.contract_end_date AS dd, v.name::text AS t, '合約到期'::text AS sb, NULL::uuid AS sid, NULL::text AS slabel, '廠商合約'::text AS cat
      FROM public.ga_vendors v
     WHERE v_contract AND public.ga_vd_contract_due_within(v.status, v.contract_required, v.contract_end_date, v_h)
    UNION ALL
    SELECT 'EQUIPMENT_WARRANTY'::text, q.eid, q.ewend, q.ename::text,
           concat_ws(' · ', NULLIF(q.ecode, ''), NULLIF(btrim(concat_ws(' ', q.ebrand, q.emodel)), '')), q.estore, q.slabel, q.cname::text
      FROM eq q WHERE q.ewarranty AND q.ewend IS NOT NULL AND q.ewend <= v_today + v_h
    UNION ALL
    SELECT 'EQUIPMENT_LIFE'::text, q.eid, public.ga_due_life_date(q.epurchased, q.yrs), q.ename::text,
           concat_ws(' · ', NULLIF(q.ecode, ''), '取得 ' || to_char(q.epurchased, 'YYYY-MM-DD'), '耐用 ' || regexp_replace(q.yrs::text, '\.0+$', '') || ' 年'), q.estore, q.slabel, q.cname::text
      FROM eq q WHERE q.yrs IS NOT NULL AND q.epurchased IS NOT NULL AND public.ga_due_life_date(q.epurchased, q.yrs) <= v_today + v_h
  )
  SELECT i.src, i.rid, i.dd, (i.dd - v_today)::integer, i.t, i.sb, i.sid, i.slabel, i.cat,
         COALESCE(st.status, 'PENDING')::text,
         (SELECT count(*)::integer FROM public.ga_due_reminder_notes nn WHERE nn.source = i.src AND nn.ref_id = i.rid AND nn.due_date = i.dd)
    FROM items i
    LEFT JOIN public.ga_due_reminder_states st ON st.source = i.src AND st.ref_id = i.rid AND st.due_date = i.dd;
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_due_items(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_due_items(integer) TO authenticated, service_role;

-- 未設年限（資料不全）：非終態設備中，有效年數為空或 0（NO_LIFE），或有年數但沒有取得日（NO_PURCHASED_AT）。範圍同 ga_due_items 的設備來源。
CREATE OR REPLACE FUNCTION public.ga_due_life_unset()
 RETURNS TABLE (equipment_id uuid, name text, asset_code text, store_id uuid, store_label text, category_label text, purchased_at date, life_years numeric, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_stores uuid[];
  v_eq_all boolean := COALESCE((v_scope->>'equipment')::boolean, false);
BEGIN
  v_stores := ARRAY(SELECT jsonb_array_elements_text(v_scope->'stores')::uuid);
  RETURN QUERY
  SELECT e.id, e.name::text, e.asset_code::text, e.store_id,
         (CASE WHEN s.id IS NULL THEN NULL ELSE s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name) END)::text,
         c.name::text, e.purchased_at, l.yrs,
         (CASE WHEN l.yrs IS NULL THEN 'NO_LIFE' ELSE 'NO_PURCHASED_AT' END)::text
    FROM public.ga_equipment e
    LEFT JOIN public.ga_parts p ON p.id = e.part_id
    LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
    LEFT JOIN public.stores s ON s.id = e.store_id
    CROSS JOIN LATERAL (SELECT public.ga_due_eff_life(e.useful_life_years, c.default_useful_life_years) AS yrs) l
   WHERE e.deleted_at IS NULL AND e.status NOT IN ('RETIRED', 'SCRAPPED')
     AND (v_eq_all OR (e.store_id IS NOT NULL AND e.store_id = ANY (v_stores)))
     AND (l.yrs IS NULL OR e.purchased_at IS NULL)
   ORDER BY (l.yrs IS NULL) DESC, e.store_id NULLS LAST, e.name, e.id;
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_due_life_unset() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_due_life_unset() TO authenticated, service_role;

-- 保固日未填（資料不全）：有保固（has_warranty）但沒填保固到期日的非終態設備。不進看板，改在這裡列出，避免永遠不被提醒。範圍同 ga_due_life_unset。
CREATE OR REPLACE FUNCTION public.ga_due_warranty_unset()
 RETURNS TABLE (equipment_id uuid, name text, asset_code text, store_id uuid, store_label text, category_label text, purchased_at date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_stores uuid[];
  v_eq_all boolean := COALESCE((v_scope->>'equipment')::boolean, false);
BEGIN
  v_stores := ARRAY(SELECT jsonb_array_elements_text(v_scope->'stores')::uuid);
  RETURN QUERY
  SELECT e.id, e.name::text, e.asset_code::text, e.store_id,
         (CASE WHEN s.id IS NULL THEN NULL ELSE s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name) END)::text,
         c.name::text, e.purchased_at
    FROM public.ga_equipment e
    LEFT JOIN public.ga_parts p ON p.id = e.part_id
    LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
    LEFT JOIN public.stores s ON s.id = e.store_id
   WHERE e.deleted_at IS NULL AND e.status NOT IN ('RETIRED', 'SCRAPPED')
     AND (v_eq_all OR (e.store_id IS NOT NULL AND e.store_id = ANY (v_stores)))
     AND e.has_warranty AND e.warranty_end_date IS NULL
   ORDER BY e.store_id NULLS LAST, e.name, e.id;
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_due_warranty_unset() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_due_warranty_unset() TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------- 4. RPC
-- 看板列表。p_filters：source、tab（overdue／d30／d60／d90／within30／all）、store_id、q、status（open＝待處理與處理中，預設／PENDING／IN_PROGRESS／DONE／NOT_NEEDED／all）。
-- 頁籤計數依「來源、門市、關鍵字、處理狀態」計算（不受頁籤本身影響）。依到期日由近到遠（逾期最久的在最前面）。
CREATE OR REPLACE FUNCTION public.ga_ws_due_board(p_filters jsonb DEFAULT '{}'::jsonb, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_source text := NULLIF(btrim(COALESCE(v_f->>'source', '')), '');
  v_tab text := COALESCE(NULLIF(btrim(COALESCE(v_f->>'tab', '')), ''), 'all');
  v_status text := COALESCE(NULLIF(btrim(COALESCE(v_f->>'status', '')), ''), 'open');
  v_q text := NULLIF(btrim(COALESCE(v_f->>'q', '')), '');
  v_store uuid;
  v_like text;
  v_page integer := GREATEST(COALESCE(p_page, 1), 1);
  v_size integer := LEAST(GREATEST(COALESCE(p_page_size, 20), 1), 100);
  v_counts jsonb;
  v_total integer;
  v_rows jsonb;
  v_sources jsonb;
  v_unset integer := 0;
  v_unset_w integer := 0;
BEGIN
  IF v_scope->>'uid' IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT ((v_scope->>'contract')::boolean OR (v_scope->>'equipment')::boolean OR jsonb_array_length(v_scope->'stores') > 0) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看到期提醒的權限');
  END IF;
  IF v_source IS NOT NULL AND v_source NOT IN ('VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE') THEN RETURN public.ga_rq_err(400, 'SOURCE_INVALID', '提醒來源不正確'); END IF;
  IF v_tab NOT IN ('all', 'overdue', 'd30', 'd60', 'd90', 'within30') THEN RETURN public.ga_rq_err(400, 'TAB_INVALID', '頁籤不正確'); END IF;
  IF v_status NOT IN ('open', 'all', 'PENDING', 'IN_PROGRESS', 'DONE', 'NOT_NEEDED') THEN RETURN public.ga_rq_err(400, 'STATUS_INVALID', '處理狀態不正確'); END IF;
  IF NULLIF(btrim(COALESCE(v_f->>'store_id', '')), '') IS NOT NULL THEN
    BEGIN v_store := (v_f->>'store_id')::uuid; EXCEPTION WHEN others THEN RETURN public.ga_rq_err(400, 'STORE_INVALID', '門市格式不正確'); END;
  END IF;
  IF v_q IS NOT NULL THEN v_like := '%' || replace(replace(replace(left(v_q, 100), '\', '\\'), '%', '\%'), '_', '\_') || '%'; END IF;

  WITH base AS MATERIALIZED (
    SELECT i.*, (CASE WHEN i.days_left < 0 THEN 'overdue' WHEN i.days_left <= 30 THEN 'd30' WHEN i.days_left <= 60 THEN 'd60' ELSE 'd90' END) AS tab
      FROM public.ga_due_items(90) i
     WHERE (v_source IS NULL OR i.source = v_source)
       AND (v_store IS NULL OR i.store_id = v_store)
       AND (v_like IS NULL OR i.title ILIKE v_like OR COALESCE(i.sub, '') ILIKE v_like OR COALESCE(i.store_label, '') ILIKE v_like)
       AND (v_status = 'all' OR (v_status = 'open' AND i.handled_status IN ('PENDING', 'IN_PROGRESS')) OR i.handled_status = v_status)
  ), cnt AS (
    SELECT jsonb_build_object(
      'overdue', count(*) FILTER (WHERE tab = 'overdue'), 'd30', count(*) FILTER (WHERE tab = 'd30'),
      'd60', count(*) FILTER (WHERE tab = 'd60'), 'd90', count(*) FILTER (WHERE tab = 'd90'),
      'within30', count(*) FILTER (WHERE tab IN ('overdue', 'd30')), 'all', count(*)) AS j FROM base
  ), sel AS (
    SELECT * FROM base WHERE v_tab = 'all' OR (v_tab = 'within30' AND tab IN ('overdue', 'd30')) OR tab = v_tab
  ), pg AS (
    SELECT * FROM sel ORDER BY due_date, title, ref_id OFFSET (v_page - 1) * v_size LIMIT v_size
  )
  SELECT (SELECT j FROM cnt), (SELECT count(*)::integer FROM sel),
         COALESCE((SELECT jsonb_agg(jsonb_build_object('source', p.source, 'ref_id', p.ref_id, 'due_date', p.due_date, 'days_left', p.days_left, 'tab', p.tab,
                    'title', p.title, 'sub', p.sub, 'store_id', p.store_id, 'store_label', p.store_label, 'category_label', p.category_label,
                    'handled_status', p.handled_status, 'note_count', p.note_count,
                    'can_note', ((v_scope->>'manage')::boolean OR (p.store_id IS NOT NULL AND v_scope->'stores' @> to_jsonb(p.store_id::text)))) ORDER BY p.due_date, p.title, p.ref_id) FROM pg p), '[]'::jsonb)
    INTO v_counts, v_total, v_rows;

  v_sources := to_jsonb(ARRAY(
    SELECT s FROM unnest(ARRAY['VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE']) AS s
     WHERE (s = 'VENDOR_CONTRACT' AND (v_scope->>'contract')::boolean)
        OR (s <> 'VENDOR_CONTRACT' AND ((v_scope->>'equipment')::boolean OR jsonb_array_length(v_scope->'stores') > 0))));
  IF (v_scope->>'equipment')::boolean OR jsonb_array_length(v_scope->'stores') > 0 THEN
    SELECT count(*)::integer INTO v_unset FROM public.ga_due_life_unset();
    SELECT count(*)::integer INTO v_unset_w FROM public.ga_due_warranty_unset();
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_size, 'counts', v_counts, 'sources', v_sources,
    'can_manage', (v_scope->>'manage')::boolean, 'can_export', (v_scope->>'equipment')::boolean, 'unset_life_count', v_unset, 'unset_warranty_count', v_unset_w, 'today', public.ga_po_today()));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_board(jsonb, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_board(jsonb, integer, integer) TO authenticated, service_role;

-- 摘要：每個來源待處理與處理中的筆數（已逾期、30、60、90 天內，以及首頁用的「逾期＋30 天內」）。
CREATE OR REPLACE FUNCTION public.ga_ws_due_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_out jsonb := '{}'::jsonb;
  v_src text;
  v_j jsonb;
BEGIN
  IF v_scope->>'uid' IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT ((v_scope->>'contract')::boolean OR (v_scope->>'equipment')::boolean OR jsonb_array_length(v_scope->'stores') > 0) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看到期提醒的權限');
  END IF;
  FOR v_src IN SELECT unnest(ARRAY['VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE']) LOOP
    CONTINUE WHEN v_src = 'VENDOR_CONTRACT' AND NOT (v_scope->>'contract')::boolean;
    CONTINUE WHEN v_src <> 'VENDOR_CONTRACT' AND NOT ((v_scope->>'equipment')::boolean OR jsonb_array_length(v_scope->'stores') > 0);
    SELECT jsonb_build_object('overdue', count(*) FILTER (WHERE days_left < 0), 'd30', count(*) FILTER (WHERE days_left BETWEEN 0 AND 30),
                              'd60', count(*) FILTER (WHERE days_left BETWEEN 31 AND 60), 'd90', count(*) FILTER (WHERE days_left BETWEEN 61 AND 90),
                              'within30', count(*) FILTER (WHERE days_left <= 30), 'total', count(*))
      INTO v_j FROM public.ga_due_items(90) i WHERE i.source = v_src AND i.handled_status IN ('PENDING', 'IN_PROGRESS');
    v_out := v_out || jsonb_build_object(v_src, v_j);
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('sources', v_out, 'today', public.ga_po_today()));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_summary() TO authenticated, service_role;

-- 批次標處理狀態（上限 200 筆；逐筆各自成敗，不因一筆失敗整批回滾）。p_items：[{source, ref_id, due_date}]。
CREATE OR REPLACE FUNCTION public.ga_ws_due_set_status(p_items jsonb, p_status text, p_reason text DEFAULT NULL, p_note text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_map jsonb;
  v_item jsonb;
  v_src text;
  v_ref uuid;
  v_due date;
  v_key text;
  v_cur text;
  v_skipped jsonb := '[]'::jsonb;
  v_updated integer := 0;
  v_unchanged integer := 0;
  v_total integer;
  v_name text;
  v_old_reason text;
  v_locked text;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT (v_scope->>'manage')::boolean THEN
    RETURN public.ga_rq_err(403, 'DUE_MANAGE_REQUIRED', '只有總務可以標示到期提醒的處理狀態，店長只能留備註');
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('PENDING', 'IN_PROGRESS', 'DONE', 'NOT_NEEDED') THEN RETURN public.ga_rq_err(400, 'STATUS_INVALID', '處理狀態不正確'); END IF;
  IF p_status = 'NOT_NEEDED' AND v_reason IS NULL THEN RETURN public.ga_rq_err(400, 'REASON_REQUIRED', '標示「不需處理」必須填寫原因'); END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) > 200 THEN RETURN public.ga_rq_err(400, 'REASON_TOO_LONG', '原因最多 200 字'); END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN RETURN public.ga_rq_err(400, 'NOTE_TOO_LONG', '備註最多 500 字'); END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RETURN public.ga_rq_err(400, 'ITEMS_REQUIRED', '請選擇要處理的項目'); END IF;
  IF jsonb_array_length(p_items) > 200 THEN RETURN public.ga_rq_err(400, 'TOO_MANY', '一次最多標示 200 筆，請分批處理'); END IF;
  v_total := jsonb_array_length(p_items);
  SELECT COALESCE(jsonb_object_agg(i.source || ':' || i.ref_id::text || ':' || i.due_date::text, i.handled_status), '{}'::jsonb) INTO v_map FROM public.ga_due_items(90) i;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;
  -- 逐筆依鍵排序處理，並對每一筆取交易層級的諮詢鎖：兩個總務同時標同一筆時後者等前者，事件的 from_status 取鎖後的最新值；排序避免批次互相死結。
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) ORDER BY value->>'source', value->>'ref_id', value->>'due_date' LOOP
    v_src := NULL; v_ref := NULL; v_due := NULL;
    BEGIN
      v_src := v_item->>'source';
      v_ref := (v_item->>'ref_id')::uuid;
      v_due := (v_item->>'due_date')::date;
    EXCEPTION WHEN others THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('source', v_item->>'source', 'ref_id', v_item->>'ref_id', 'due_date', v_item->>'due_date', 'code', 'FORMAT', 'reason', '項目格式不正確'));
      CONTINUE;
    END;
    IF v_src IS NULL OR v_src NOT IN ('VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE') OR v_ref IS NULL OR v_due IS NULL THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('source', v_src, 'ref_id', v_ref, 'due_date', v_due, 'code', 'FORMAT', 'reason', '項目格式不正確'));
      CONTINUE;
    END IF;
    v_key := v_src || ':' || v_ref::text || ':' || v_due::text;
    v_cur := v_map->>v_key;
    IF v_cur IS NULL THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('source', v_src, 'ref_id', v_ref, 'due_date', v_due, 'code', 'NOT_FOUND', 'reason', '找不到這筆提醒（可能到期日已改變、設備已退役或沒有查看權限），請重新整理'));
      CONTINUE;
    END IF;
    IF (v_src = 'VENDOR_CONTRACT' AND NOT COALESCE(public.ga_vd_can_manage(v_uid), false))
       OR (v_src <> 'VENDOR_CONTRACT' AND NOT COALESCE(public.has_permission(v_uid, 'general_affairs.equipment.manage'), false)) THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('source', v_src, 'ref_id', v_ref, 'due_date', v_due, 'code', 'NO_PERMISSION', 'reason', '沒有處理這類提醒的權限'));
      CONTINUE;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ga_due:' || v_key, 0));
    v_locked := NULL; v_old_reason := NULL;
    SELECT status, reason INTO v_locked, v_old_reason FROM public.ga_due_reminder_states WHERE source = v_src AND ref_id = v_ref AND due_date = v_due;
    IF v_locked IS NOT NULL THEN v_cur := v_locked; END IF;
    IF v_cur = p_status AND (p_status <> 'NOT_NEEDED' OR v_old_reason IS NOT DISTINCT FROM v_reason) AND v_note IS NULL THEN
      v_unchanged := v_unchanged + 1;
      CONTINUE;
    END IF;
    INSERT INTO public.ga_due_reminder_states (source, ref_id, due_date, status, reason, note, handled_by, handled_at, created_by, updated_by)
    VALUES (v_src, v_ref, v_due, p_status, CASE WHEN p_status = 'NOT_NEEDED' THEN v_reason ELSE NULL END, v_note, v_uid, now(), v_uid, v_uid)
    ON CONFLICT (source, ref_id, due_date) DO UPDATE
      SET status = EXCLUDED.status, reason = EXCLUDED.reason, note = COALESCE(EXCLUDED.note, public.ga_due_reminder_states.note),
          handled_by = v_uid, handled_at = now(), updated_at = now(), updated_by = v_uid;
    INSERT INTO public.ga_due_reminder_events (source, ref_id, due_date, from_status, to_status, reason, note, actor_id, actor_name)
    VALUES (v_src, v_ref, v_due, v_cur, p_status, CASE WHEN p_status = 'NOT_NEEDED' THEN v_reason ELSE NULL END, v_note, v_uid, v_name);
    v_updated := v_updated + 1;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('total', v_total, 'updated', v_updated, 'unchanged', v_unchanged, 'skipped', v_skipped));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_set_status(jsonb, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_set_status(jsonb, text, text, text) TO authenticated, service_role;

-- 加備註：總務（有標示權限）或該門市店長（名單內門市）。看不到的項目一律回找不到。
CREATE OR REPLACE FUNCTION public.ga_ws_due_note_add(p_source text, p_ref_id uuid, p_due_date date, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_uid uuid := auth.uid();
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_item record;
  v_name text;
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF p_source IS NULL OR p_source NOT IN ('VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE') OR p_ref_id IS NULL OR p_due_date IS NULL THEN
    RETURN public.ga_rq_err(400, 'FORMAT', '項目格式不正確');
  END IF;
  IF v_note IS NULL THEN RETURN public.ga_rq_err(400, 'NOTE_REQUIRED', '請輸入備註內容'); END IF;
  IF char_length(v_note) > 500 THEN RETURN public.ga_rq_err(400, 'NOTE_TOO_LONG', '備註最多 500 字'); END IF;
  SELECT i.store_id INTO v_item FROM public.ga_due_items(90) i WHERE i.source = p_source AND i.ref_id = p_ref_id AND i.due_date = p_due_date;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這筆提醒（可能到期日已改變或沒有查看權限），請重新整理'); END IF;
  IF NOT ((v_scope->>'manage')::boolean OR (v_item.store_id IS NOT NULL AND v_scope->'stores' @> to_jsonb(v_item.store_id::text))) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '只有總務或該門市的店長可以留備註');
  END IF;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;
  INSERT INTO public.ga_due_reminder_notes (source, ref_id, due_date, store_id, note, created_by, created_by_name)
  VALUES (p_source, p_ref_id, p_due_date, v_item.store_id, v_note, v_uid, v_name) RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', v_id));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_note_add(text, uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_note_add(text, uuid, date, text) TO authenticated, service_role;

-- 讀備註與處理紀錄（備註視窗用）：只有看得到該筆提醒的人讀得到。
CREATE OR REPLACE FUNCTION public.ga_ws_due_notes(p_source text, p_ref_id uuid, p_due_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_item record;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF p_source IS NULL OR p_source NOT IN ('VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE') OR p_ref_id IS NULL OR p_due_date IS NULL THEN
    RETURN public.ga_rq_err(400, 'FORMAT', '項目格式不正確');
  END IF;
  SELECT i.title, i.handled_status INTO v_item FROM public.ga_due_items(90) i WHERE i.source = p_source AND i.ref_id = p_ref_id AND i.due_date = p_due_date;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這筆提醒（可能到期日已改變或沒有查看權限），請重新整理'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'title', v_item.title, 'handled_status', v_item.handled_status,
    'notes', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'note', n.note, 'by', n.created_by_name, 'at', n.created_at) ORDER BY n.created_at DESC)
                         FROM public.ga_due_reminder_notes n WHERE n.source = p_source AND n.ref_id = p_ref_id AND n.due_date = p_due_date), '[]'::jsonb),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'from_status', e.from_status, 'to_status', e.to_status, 'reason', e.reason, 'note', e.note, 'by', e.actor_name, 'at', e.created_at) ORDER BY e.created_at DESC)
                         FROM public.ga_due_reminder_events e WHERE e.source = p_source AND e.ref_id = p_ref_id AND e.due_date = p_due_date), '[]'::jsonb)));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_notes(text, uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_notes(text, uuid, date) TO authenticated, service_role;

-- 清冊（年限到期）：欄位固定為 due7，不含任何金額（不讀 purchase_amount、acquisition_amount_*）。p_filters：from、to（年限到期日區間）、store_id、status（all 預設／open）。
-- 預設範圍＝看板範圍（已逾期＋90 天內）。另回「未設年限」附表。需要 due_board.view 加設備查看。
CREATE OR REPLACE FUNCTION public.ga_ws_due_roster(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_from date;
  v_to date;
  v_store uuid;
  v_status text := COALESCE(NULLIF(btrim(COALESCE(v_f->>'status', '')), ''), 'all');
  v_today date := public.ga_po_today();
  v_rows jsonb;
  v_unset jsonb;
  v_n integer;
BEGIN
  IF v_scope->>'uid' IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT (v_scope->>'equipment')::boolean THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有匯出到期清冊的權限'); END IF;
  IF v_status NOT IN ('all', 'open') THEN RETURN public.ga_rq_err(400, 'STATUS_INVALID', '處理狀態不正確'); END IF;
  BEGIN
    v_from := NULLIF(btrim(COALESCE(v_f->>'from', '')), '')::date;
    v_to := NULLIF(btrim(COALESCE(v_f->>'to', '')), '')::date;
    v_store := NULLIF(btrim(COALESCE(v_f->>'store_id', '')), '')::uuid;
  EXCEPTION WHEN others THEN RETURN public.ga_rq_err(400, 'FILTER_INVALID', '篩選條件格式不正確'); END;
  IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_from > v_to THEN RETURN public.ga_rq_err(400, 'RANGE_INVALID', '日期區間的起日不能晚於迄日'); END IF;
  IF v_to IS NULL THEN v_to := v_today + 90; END IF;
  -- 只用 ga_due_items 的年限來源決定名單（同一套計算），再補設備欄位；ga_due_items 以 90 天為界，區間的迄日較晚時以迄日距今天數取視野
  WITH li AS (
    SELECT i.ref_id AS eid, i.due_date AS ldue, i.days_left AS dl, i.handled_status AS hs
      FROM public.ga_due_items(GREATEST(v_to - v_today, 0)) i
     WHERE i.source = 'EQUIPMENT_LIFE' AND i.due_date <= v_to AND (v_from IS NULL OR i.due_date >= v_from)
       AND (v_status = 'all' OR i.handled_status IN ('PENDING', 'IN_PROGRESS'))
  ), rr AS (
    SELECT li.*, e.name AS ename, e.asset_code AS ecode, e.property_no AS eprop, e.purchased_at AS ep, e.status AS est, e.store_id AS estore,
           e.area AS earea, e.location_detail AS eloc, p.part_code AS epart, c.name AS cname, yrs.y AS yrs,
           (CASE WHEN s.id IS NULL THEN NULL ELSE s.store_code || ' ' || COALESCE(NULLIF(btrim(s.short_name), ''), s.store_name) END) AS slabel,
           ou.name AS dept, se.employee_name AS custodian, il.name AS locname
      FROM li
      JOIN public.ga_equipment e ON e.id = li.eid
      LEFT JOIN public.ga_parts p ON p.id = e.part_id
      LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
      LEFT JOIN public.stores s ON s.id = e.store_id
      LEFT JOIN public.organization_units ou ON ou.id = e.use_department_id
      LEFT JOIN public.store_employees se ON se.id = e.custodian_employee_id
      LEFT JOIN public.ga_inventory_locations il ON il.id = e.inventory_location_id
      CROSS JOIN LATERAL (SELECT public.ga_due_eff_life(e.useful_life_years, c.default_useful_life_years) AS y) yrs
     WHERE v_store IS NULL OR e.store_id = v_store
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'property_no', COALESCE(NULLIF(rr.eprop, ''), rr.ecode), 'part_code', rr.epart, 'name', rr.ename, 'category', rr.cname,
           'use_unit', COALESCE(rr.dept, rr.slabel), 'custodian', rr.custodian,
           'location', NULLIF(btrim(concat_ws(' ', COALESCE(rr.locname, rr.slabel), rr.earea, rr.eloc)), ''),
           'purchased_at', rr.ep, 'life_years', rr.yrs, 'life_due_date', rr.ldue, 'days_left', rr.dl, 'status', rr.est, 'handled_status', rr.hs) ORDER BY rr.ldue, rr.ename, rr.eid), '[]'::jsonb),
         count(*)::integer
    INTO v_rows, v_n FROM rr;
  IF v_n > 20000 THEN RETURN public.ga_rq_err(400, 'TOO_MANY', '清冊筆數過多，請縮小日期區間或選擇門市'); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('name', u.name, 'asset_code', u.asset_code, 'store_label', u.store_label, 'category', u.category_label,
           'purchased_at', u.purchased_at, 'life_years', u.life_years, 'reason', u.reason) ORDER BY u.store_label NULLS LAST, u.name), '[]'::jsonb)
    INTO v_unset FROM public.ga_due_life_unset() u WHERE v_store IS NULL OR u.store_id = v_store;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'unset', v_unset, 'today', v_today, 'to', v_to, 'from', v_from));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_roster(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_roster(jsonb) TO authenticated, service_role;

-- 設備清單用：這一頁設備的年限到期日（唯讀）。範圍：設備查看／管理（看全部）或店長路徑（只自己門市），不需要 due_board.view。
CREATE OR REPLACE FUNCTION public.ga_ws_due_life_for(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_stores uuid[];
  v_all boolean;
  v_today date := public.ga_po_today();
BEGIN
  IF v_scope->>'uid' IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_all := (v_scope->>'eq_any')::boolean;
  v_stores := ARRAY(SELECT jsonb_array_elements_text(v_scope->'stores')::uuid);
  IF NOT v_all AND cardinality(v_stores) = 0 THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看設備年限的權限'); END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN jsonb_build_object('ok', true, 'status', 200, 'data', '[]'::jsonb); END IF;
  IF cardinality(p_ids) > 500 THEN RETURN public.ga_rq_err(400, 'TOO_MANY', '一次最多查 500 張設備卡'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', e.id, 'life_years', l.yrs, 'life_due_date', d.due, 'days_left', (d.due - v_today)::integer,
             'life_state', CASE WHEN l.yrs IS NULL THEN 'no_life' WHEN e.purchased_at IS NULL THEN 'no_purchased_at' ELSE 'ok' END) ORDER BY e.id)
      FROM public.ga_equipment e
      LEFT JOIN public.ga_parts p ON p.id = e.part_id
      LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
      CROSS JOIN LATERAL (SELECT public.ga_due_eff_life(e.useful_life_years, c.default_useful_life_years) AS yrs) l
      CROSS JOIN LATERAL (SELECT public.ga_due_life_date(e.purchased_at, l.yrs) AS due) d
     WHERE e.id = ANY (p_ids) AND e.deleted_at IS NULL AND (v_all OR (e.store_id IS NOT NULL AND e.store_id = ANY (v_stores)))), '[]'::jsonb));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_life_for(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_life_for(uuid[]) TO authenticated, service_role;

-- 設備清單「年限即將到期」篩選：回符合的設備 id（上限 5000，超過請先選門市）。p_range：overdue／d30／d60／d90／within30／within90。已退役、已報廢、已刪除不列。
CREATE OR REPLACE FUNCTION public.ga_ws_due_equipment_ids(p_range text, p_store_id uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_stores uuid[];
  v_all boolean;
  v_today date := public.ga_po_today();
  v_lo integer;
  v_hi integer;
  v_ids uuid[];
BEGIN
  IF v_scope->>'uid' IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  v_all := (v_scope->>'eq_any')::boolean;
  v_stores := ARRAY(SELECT jsonb_array_elements_text(v_scope->'stores')::uuid);
  IF NOT v_all AND cardinality(v_stores) = 0 THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看設備年限的權限'); END IF;
  IF p_range = 'overdue' THEN v_lo := -100000; v_hi := -1;
  ELSIF p_range = 'd30' THEN v_lo := 0; v_hi := 30;
  ELSIF p_range = 'd60' THEN v_lo := 31; v_hi := 60;
  ELSIF p_range = 'd90' THEN v_lo := 61; v_hi := 90;
  ELSIF p_range = 'within30' THEN v_lo := -100000; v_hi := 30;
  ELSIF p_range = 'within90' THEN v_lo := -100000; v_hi := 90;
  ELSE RETURN public.ga_rq_err(400, 'RANGE_INVALID', '年限篩選條件不正確'); END IF;
  SELECT COALESCE(array_agg(x.id ORDER BY x.due, x.id), '{}') INTO v_ids FROM (
    SELECT e.id, d.due
      FROM public.ga_equipment e
      LEFT JOIN public.ga_parts p ON p.id = e.part_id
      LEFT JOIN public.ga_item_categories c ON c.id = p.item_category_id
      CROSS JOIN LATERAL (SELECT public.ga_due_life_date(e.purchased_at, public.ga_due_eff_life(e.useful_life_years, c.default_useful_life_years)) AS due) d
     WHERE e.deleted_at IS NULL AND e.status NOT IN ('RETIRED', 'SCRAPPED') AND d.due IS NOT NULL
       AND (d.due - v_today) BETWEEN v_lo AND v_hi
       AND (v_all OR (e.store_id IS NOT NULL AND e.store_id = ANY (v_stores)))
       AND (p_store_id IS NULL OR e.store_id = p_store_id)
     ORDER BY d.due, e.id
     LIMIT 5001) x;
  IF cardinality(v_ids) > 5000 THEN RETURN public.ga_rq_err(400, 'RANGE_TOO_LARGE', '範圍太大，請先選門市'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', to_jsonb(v_ids));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_equipment_ids(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_equipment_ids(text, uuid) TO authenticated, service_role;

-- 批次填品類預設耐用年數：預設只填空值（已有值的略過）；p_overwrite = true 才覆蓋，且寫進套用紀錄（供還原）。需要商品主檔管理權限。p_items：[{category_id, years}]，上限 200。
CREATE OR REPLACE FUNCTION public.ga_ws_due_life_defaults_set(p_items jsonb, p_overwrite boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_item jsonb;
  v_cat uuid;
  v_years numeric;
  v_cur numeric;
  v_exists boolean;
  v_updated integer := 0;
  v_skipped jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT COALESCE(public.has_permission(v_uid, 'general_affairs.item_master.manage'), false) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有維護品類預設耐用年數的權限');
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RETURN public.ga_rq_err(400, 'ITEMS_REQUIRED', '請選擇要填寫的品類'); END IF;
  IF jsonb_array_length(p_items) > 200 THEN RETURN public.ga_rq_err(400, 'TOO_MANY', '一次最多 200 個品類'); END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_cat := NULL; v_years := NULL;
    BEGIN
      v_cat := (v_item->>'category_id')::uuid;
      v_years := (v_item->>'years')::numeric;
    EXCEPTION WHEN others THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('category_id', v_item->>'category_id', 'code', 'FORMAT', 'reason', '項目格式不正確'));
      CONTINUE;
    END;
    IF v_cat IS NULL OR v_years IS NULL OR v_years <= 0 OR v_years > 99 OR v_years <> round(v_years, 1) THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('category_id', v_cat, 'code', 'YEARS_INVALID', 'reason', '耐用年數要大於 0、不超過 99，最多一位小數'));
      CONTINUE;
    END IF;
    SELECT true, default_useful_life_years INTO v_exists, v_cur FROM public.ga_item_categories WHERE id = v_cat;
    IF v_exists IS NOT TRUE THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('category_id', v_cat, 'code', 'NOT_FOUND', 'reason', '找不到這個品類'));
      CONTINUE;
    END IF;
    IF v_cur IS NOT NULL AND NOT COALESCE(p_overwrite, false) THEN
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('category_id', v_cat, 'code', 'ALREADY_SET', 'reason', '這個品類已有預設耐用年數（' || regexp_replace(v_cur::text, '\.0+$', '') || ' 年），未覆蓋'));
      CONTINUE;
    END IF;
    IF v_cur IS NOT DISTINCT FROM v_years THEN CONTINUE; END IF;
    UPDATE public.ga_item_categories SET default_useful_life_years = v_years, updated_at = now(), updated_by = v_uid WHERE id = v_cat;
    INSERT INTO public.ga_due_life_default_log (category_id, old_value, new_value, origin, applied_by)
    VALUES (v_cat, v_cur, v_years, CASE WHEN v_cur IS NULL THEN 'RPC' ELSE 'RPC_OVERWRITE' END, v_uid);
    v_updated := v_updated + 1;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('updated', v_updated, 'skipped', v_skipped));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_life_defaults_set(jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_life_defaults_set(jsonb, boolean) TO authenticated, service_role;

-- 未設年限清單（分頁）：p_filters 可帶 store_id、reason（NO_LIFE／NO_PURCHASED_AT）。範圍同 ga_due_life_unset（設備查看看全部，店長路徑只自己門市）。
CREATE OR REPLACE FUNCTION public.ga_ws_due_unset(p_filters jsonb DEFAULT '{}'::jsonb, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_reason text := NULLIF(btrim(COALESCE(v_f->>'reason', '')), '');
  v_store uuid;
  v_page integer := GREATEST(COALESCE(p_page, 1), 1);
  v_size integer := LEAST(GREATEST(COALESCE(p_page_size, 20), 1), 100);
  v_counts jsonb;
  v_total integer;
  v_rows jsonb;
BEGIN
  IF v_scope->>'uid' IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT ((v_scope->>'equipment')::boolean OR jsonb_array_length(v_scope->'stores') > 0) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看到期提醒的權限');
  END IF;
  IF v_reason IS NOT NULL AND v_reason NOT IN ('NO_LIFE', 'NO_PURCHASED_AT') THEN RETURN public.ga_rq_err(400, 'REASON_INVALID', '缺少項目不正確'); END IF;
  IF NULLIF(btrim(COALESCE(v_f->>'store_id', '')), '') IS NOT NULL THEN
    BEGIN v_store := (v_f->>'store_id')::uuid; EXCEPTION WHEN others THEN RETURN public.ga_rq_err(400, 'STORE_INVALID', '門市格式不正確'); END;
  END IF;
  WITH base AS MATERIALIZED (SELECT * FROM public.ga_due_life_unset() u WHERE v_store IS NULL OR u.store_id = v_store),
       sel AS (SELECT * FROM base b WHERE v_reason IS NULL OR b.reason = v_reason),
       pg AS (SELECT * FROM sel ORDER BY store_label NULLS LAST, name, equipment_id OFFSET (v_page - 1) * v_size LIMIT v_size)
  SELECT jsonb_build_object('all', (SELECT count(*) FROM base), 'NO_LIFE', (SELECT count(*) FROM base WHERE reason = 'NO_LIFE'), 'NO_PURCHASED_AT', (SELECT count(*) FROM base WHERE reason = 'NO_PURCHASED_AT')),
         (SELECT count(*)::integer FROM sel),
         COALESCE((SELECT jsonb_agg(jsonb_build_object('equipment_id', p.equipment_id, 'name', p.name, 'asset_code', p.asset_code, 'store_id', p.store_id, 'store_label', p.store_label,
                    'category', p.category_label, 'purchased_at', p.purchased_at, 'life_years', p.life_years, 'reason', p.reason) ORDER BY p.store_label NULLS LAST, p.name, p.equipment_id) FROM pg p), '[]'::jsonb)
    INTO v_counts, v_total, v_rows;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_size, 'counts', v_counts));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_unset(jsonb, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_unset(jsonb, integer, integer) TO authenticated, service_role;

-- 保固日未填清單（分頁）：p_filters 可帶 store_id。範圍同 ga_due_warranty_unset。
CREATE OR REPLACE FUNCTION public.ga_ws_due_warranty_unset(p_filters jsonb DEFAULT '{}'::jsonb, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_scope jsonb := public.ga_due_scope();
  v_f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_store uuid;
  v_page integer := GREATEST(COALESCE(p_page, 1), 1);
  v_size integer := LEAST(GREATEST(COALESCE(p_page_size, 20), 1), 100);
  v_total integer;
  v_rows jsonb;
BEGIN
  IF v_scope->>'uid' IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT ((v_scope->>'equipment')::boolean OR jsonb_array_length(v_scope->'stores') > 0) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看到期提醒的權限');
  END IF;
  IF NULLIF(btrim(COALESCE(v_f->>'store_id', '')), '') IS NOT NULL THEN
    BEGIN v_store := (v_f->>'store_id')::uuid; EXCEPTION WHEN others THEN RETURN public.ga_rq_err(400, 'STORE_INVALID', '門市格式不正確'); END;
  END IF;
  WITH sel AS MATERIALIZED (SELECT * FROM public.ga_due_warranty_unset() u WHERE v_store IS NULL OR u.store_id = v_store),
       pg AS (SELECT * FROM sel ORDER BY store_label NULLS LAST, name, equipment_id OFFSET (v_page - 1) * v_size LIMIT v_size)
  SELECT (SELECT count(*)::integer FROM sel),
         COALESCE((SELECT jsonb_agg(jsonb_build_object('equipment_id', p.equipment_id, 'name', p.name, 'asset_code', p.asset_code, 'store_id', p.store_id, 'store_label', p.store_label,
                    'category', p.category_label, 'purchased_at', p.purchased_at, 'life_years', NULL, 'reason', 'NO_WARRANTY_END') ORDER BY p.store_label NULLS LAST, p.name, p.equipment_id) FROM pg p), '[]'::jsonb)
    INTO v_total, v_rows;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'page_size', v_size, 'counts', jsonb_build_object('all', v_total, 'NO_LIFE', 0, 'NO_PURCHASED_AT', 0)));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_due_warranty_unset(jsonb, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_due_warranty_unset(jsonb, integer, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------- 5. 品類預設耐用年數建議值（e3；預設不套用）
-- 使用者已於 2026-12-14 確認建議年限，v_apply 已改為 true（01 冰箱、收銀機、印表機維持 3 年不改；01、07 已填者不動）。還原靠 ga_due_life_default_log。只填 default_useful_life_years 為空的品類；已填者一律不動。
-- 建議值（DEV 現況：01 電腦與電器、07 設施已有 3 年預設，屬「已填」不動；是否改成更貼近實際壽命的年數，需使用者另行決定）：
--   02 小型用具：藥盤 TRAY、藥匙 SPON、收納盒 BOXS、垃圾桶 BINS 各 3 年（釘書機、剪刀屬易耗小物，不設）
--   05 活動用品：拱門 ARCH 5 年（其餘不設）
-- 03 文具耗材、04 線材、06 鑰匙與章：不設（耗材與易耗品不進年限看板）。
DO $apply$
DECLARE
  v_apply boolean := true;  -- 使用者 2026-12-14 已確認建議值，改為 true（只填空值）
  r record;
  v_n integer := 0;
BEGIN
  IF NOT v_apply THEN
    RAISE NOTICE 'ga_p1e：品類預設耐用年數建議值未套用（v_apply = false）';
    RETURN;
  END IF;
  FOR r IN
    SELECT c.id, s.yrs FROM public.ga_item_categories c
      JOIN (VALUES ('02', 'TRAY', 3::numeric), ('02', 'SPON', 3::numeric), ('02', 'BOXS', 3::numeric), ('02', 'BINS', 3::numeric), ('05', 'ARCH', 5::numeric)) AS s(mgmt, code, yrs)
        ON s.mgmt = c.mgmt_code AND s.code = c.code
     WHERE c.default_useful_life_years IS NULL
  LOOP
    UPDATE public.ga_item_categories SET default_useful_life_years = r.yrs, updated_at = now() WHERE id = r.id;
    INSERT INTO public.ga_due_life_default_log (category_id, old_value, new_value, origin) VALUES (r.id, NULL, r.yrs, 'MIGRATION');
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'ga_p1e：已填入 % 個品類的預設耐用年數', v_n;
END $apply$;

COMMIT;
