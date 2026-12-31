-- M9 正式區補丁 177「盤點輪盤資料表與函式」（2026-12-28 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261228110000_inventory_rotation_core.sql（本文逐字相同）。前置：補丁 176（權限碼）建議先套。
-- 白話：新增 7 張 inventory_rotation_ 表（RLS 開、無 policy、只有 service_role）、8 支寫入函式與 7 支內部函式（只授權 service_role）、
--   一筆 2027-01 目標值。不改任何既有資料表與函式（只讀 profiles、stores、角色權限表與 ga_is_workday）。
-- 預檢（唯讀）：.precheck.readonly.sql。驗證（唯讀）：.verify.sql。還原：.rollback.sql（會刪表內所有資料）。
--
-- ============================================================================================================================
-- 給 API 開發者：函式參數格式（全部只授權 service_role；p_actor 是操作者 auth user id；「今天」一律台北日期）
-- ============================================================================================================================
-- 錯誤：例外訊息是「<代碼>|<中文訊息>」。代碼：forbidden→403、not_found→404、version_conflict／duplicate→409、invalid→400。
-- 權限：函式內依 p_actor 的角色權限集合判斷（管理員不自動通過）；kpi_manage 含 plan 與 kpi_own。非 kpi_manage 只能寫自己的，且必須是有效盤點人員。
-- 版本：row_version 初始 1，每次修改 +1；「新增」時 p_version 傳 NULL（資料已存在會回 version_conflict）。回傳全部 jsonb（鍵名 camelCase）。
--
-- 1) workspace_inv_rotation_member_save(p_actor, p_user_id uuid, p_is_active boolean, p_started_on date, p_ended_on date, p_version int)
--      -> {userId, version}（kpi_manage）
-- 2) workspace_inv_rotation_assign_stores(p_actor, p_user_id uuid, p_store_ids uuid[], p_effective_from date, p_confirm boolean default false)
--      -> {needsConfirm:false, added, closed, removed}；別人名下的店且 p_confirm 不是 true 時不寫任何資料，
--         回 {needsConfirm:true, conflicts:[{storeId,userId,from,to}]}（kpi_manage；整組取代該員自生效日起的責任門市，空陣列＝全部結束）
-- 3) workspace_inv_rotation_target_save(p_actor, p_month date(每月1號), p_outing_days, p_stores_per_day, p_min_items, p_avg_items, p_close_workdays, p_version)
--      -> {month:'YYYY-MM', version}（kpi_manage）
-- 4) workspace_inv_rotation_support_save(p_actor, p_user_id uuid(NULL=自己), p_day date, p_fraction numeric(0.5|1), p_reason_type text, p_note text)
--      -> {id, status:'pending', version}（kpi_own；只能登記工作天）
-- 5) workspace_inv_rotation_support_decide(p_actor, p_id uuid, p_action 'approve'|'reject'|'cancel', p_note text, p_version int)
--      -> {id, status, version}
-- 6) workspace_inv_rotation_session_create(p_actor, p_user_id uuid(NULL=自己), p_store_id uuid, p_plan_date date, p_note text)
--      -> {id, status:'planned', sameDayAdded, version}（plan）
-- 7) workspace_inv_rotation_session_change(p_actor, p_id uuid, p_action 'move'|'cancel'|'result'|'closing', p_version int, p_data jsonb)
--      move   p_data={plan_date, reason?}；今天或以前的場次 reason 必填 -> {id, status, version, movedTo}（movedTo＝新場次 id，未凍結時為 null）
--      cancel p_data={reason?}；今天或以前 reason 必填（原場改 missed） -> {id, status, version, movedTo:null}
--      result p_data={order_no, total_items, valid_items, is_closing?, started_at?, ended_at?, note?, reason?} -> {id, status:'counted', version, movedTo:null}
--             登錄後 7 天內本人可更正；之後只有 kpi_manage 可改且 reason 必填。is_closing 只有 kpi_manage 能變更。
--      closing p_data={is_closing:boolean}（kpi_manage） -> {id, status, version, movedTo:null}
-- 8) workspace_inv_rotation_day_note_save(p_actor, p_user_id uuid(NULL=自己), p_day date, p_reason text, p_version int)
--      -> {userId, day, version}（plan 或 kpi_own）
-- 內部輔助函式（不是 API 用）：workspace_inv_rotation_has、_can、_today、_event、_need_self、_check_assignment、_check_support。
-- ============================================================================================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.stores') IS NULL OR to_regclass('public.profiles') IS NULL OR to_regclass('public.user_roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 stores／profiles／user_roles';
  END IF;
END $pre$;

-- ================================================================ 1. 資料表
CREATE TABLE IF NOT EXISTS public.inventory_rotation_members (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id),
  is_active boolean NOT NULL DEFAULT true,
  started_on date NOT NULL,
  ended_on date,
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_on IS NULL OR ended_on >= started_on)
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_store_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.inventory_rotation_members(user_id) ON DELETE CASCADE,
  effective_from date NOT NULL,
  effective_to date,
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS inventory_rotation_assign_store_idx ON public.inventory_rotation_store_assignments (store_id, effective_from);
CREATE INDEX IF NOT EXISTS inventory_rotation_assign_user_idx ON public.inventory_rotation_store_assignments (user_id);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_targets (
  effective_month date PRIMARY KEY CHECK (extract(day FROM effective_month) = 1),
  outing_days integer NOT NULL DEFAULT 15 CHECK (outing_days BETWEEN 0 AND 31),
  stores_per_day integer NOT NULL DEFAULT 2 CHECK (stores_per_day BETWEEN 1 AND 10),
  min_items integer NOT NULL DEFAULT 200 CHECK (min_items >= 0),
  avg_items integer NOT NULL DEFAULT 300 CHECK (avg_items >= 0),
  close_workdays integer NOT NULL DEFAULT 5 CHECK (close_workdays BETWEEN 1 AND 60),
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.inventory_rotation_targets (effective_month) VALUES (DATE '2027-01-01') ON CONFLICT (effective_month) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.inventory_rotation_support_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.inventory_rotation_members(user_id) ON DELETE CASCADE,
  day date NOT NULL,
  fraction numeric(2,1) NOT NULL CHECK (fraction IN (0.5, 1)),
  reason_type text NOT NULL CHECK (reason_type IN ('work', 'activity', 'leave', 'disaster', 'other')),
  note text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by uuid,
  decided_at timestamptz,
  decide_note text,
  row_version integer NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_rotation_support_user_day_idx ON public.inventory_rotation_support_days (user_id, day);
CREATE INDEX IF NOT EXISTS inventory_rotation_support_day_idx ON public.inventory_rotation_support_days (day);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id),
  plan_date date NOT NULL,
  user_id uuid NOT NULL REFERENCES public.inventory_rotation_members(user_id),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'counted', 'cancelled', 'missed')),
  is_same_day_added boolean NOT NULL DEFAULT false,
  order_no text,
  total_items integer,
  valid_items integer,
  is_closing boolean NOT NULL DEFAULT false,
  source text CHECK (source IN ('manual')),
  counted_at timestamptz, -- 第一次登錄結果的時間，「7 天內本人可更正」由此起算
  started_at timestamptz,
  ended_at timestamptz,
  note text,
  reason text,
  moved_to uuid REFERENCES public.inventory_rotation_sessions(id) ON DELETE SET NULL,
  row_version integer NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (total_items IS NULL OR total_items >= 0),
  CHECK (valid_items IS NULL OR (valid_items >= 0 AND total_items IS NOT NULL AND valid_items <= total_items)),
  CHECK (status <> 'counted' OR (order_no IS NOT NULL AND total_items IS NOT NULL AND valid_items IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_rotation_sessions_store_day_uq ON public.inventory_rotation_sessions (store_id, plan_date) WHERE status IN ('planned', 'counted');
CREATE UNIQUE INDEX IF NOT EXISTS inventory_rotation_sessions_order_uq ON public.inventory_rotation_sessions (store_id, order_no) WHERE order_no IS NOT NULL AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS inventory_rotation_sessions_date_idx ON public.inventory_rotation_sessions (plan_date);
CREATE INDEX IF NOT EXISTS inventory_rotation_sessions_user_idx ON public.inventory_rotation_sessions (user_id, plan_date);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_day_notes (
  user_id uuid NOT NULL REFERENCES public.inventory_rotation_members(user_id) ON DELETE CASCADE,
  day date NOT NULL,
  reason text NOT NULL,
  row_version integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS public.inventory_rotation_events (
  id bigserial PRIMARY KEY,
  entity text NOT NULL,
  entity_id text NOT NULL,
  action text NOT NULL,
  actor uuid,
  at timestamptz NOT NULL DEFAULT now(),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS inventory_rotation_events_entity_idx ON public.inventory_rotation_events (entity, entity_id);

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_rotation_members', 'inventory_rotation_store_assignments', 'inventory_rotation_targets', 'inventory_rotation_support_days',
                           'inventory_rotation_sessions', 'inventory_rotation_day_notes', 'inventory_rotation_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $rls$;
REVOKE ALL ON SEQUENCE public.inventory_rotation_events_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON SEQUENCE public.inventory_rotation_events_id_seq TO service_role;

-- ================================================================ 2. 資料表層級約束（直接寫表也擋）
-- 同一門市的責任期間不可重疊。
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_check_assignment() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_store:' || NEW.store_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.inventory_rotation_store_assignments a
              WHERE a.store_id = NEW.store_id AND a.id <> NEW.id
                AND daterange(a.effective_from, a.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')) THEN
    RAISE EXCEPTION 'duplicate|同一間門市的責任期間重疊';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS inventory_rotation_assign_overlap ON public.inventory_rotation_store_assignments;
CREATE TRIGGER inventory_rotation_assign_overlap BEFORE INSERT OR UPDATE ON public.inventory_rotation_store_assignments
  FOR EACH ROW EXECUTE FUNCTION public.workspace_inv_rotation_check_assignment();

-- 同人同日有效支援（pending／approved）合計不可超過 1 天；advisory lock 防並行。
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_check_support() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.status NOT IN ('pending', 'approved') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_support:' || NEW.user_id::text || ':' || (NEW.day - DATE '2000-01-01')::text, 0));
  IF (SELECT COALESCE(sum(s.fraction), 0) FROM public.inventory_rotation_support_days s
       WHERE s.user_id = NEW.user_id AND s.day = NEW.day AND s.id <> NEW.id AND s.status IN ('pending', 'approved')) + NEW.fraction > 1 THEN
    RAISE EXCEPTION 'duplicate|同一天的支援日合計最多 1 天';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS inventory_rotation_support_limit ON public.inventory_rotation_support_days;
CREATE TRIGGER inventory_rotation_support_limit BEFORE INSERT OR UPDATE ON public.inventory_rotation_support_days
  FOR EACH ROW EXECUTE FUNCTION public.workspace_inv_rotation_check_support();

-- ================================================================ 3. 內部輔助函式
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_has(p_actor uuid, p_code text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
      JOIN public.roles r ON r.id = ur.role_id
      JOIN public.role_permissions rp ON rp.role_id = r.id
      JOIN public.permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = p_actor AND ur.is_active AND (ur.expires_at IS NULL OR ur.expires_at > now())
       AND r.is_active AND rp.is_allowed AND p.is_active AND p.code = p_code);
$function$;

-- p_cap：manage｜plan｜kpi（kpi_manage 含另外兩項）。
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_can(p_actor uuid, p_cap text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.kpi_manage')
      OR (p_cap = 'plan' AND public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.plan'))
      OR (p_cap = 'kpi' AND public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.kpi_own'));
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_today() RETURNS date LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT (now() AT TIME ZONE 'Asia/Taipei')::date; $function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_event(p_actor uuid, p_entity text, p_entity_id text, p_action text, p_detail jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  INSERT INTO public.inventory_rotation_events (entity, entity_id, action, actor, detail) VALUES (p_entity, p_entity_id, p_action, p_actor, COALESCE(p_detail, '{}'::jsonb));
$function$;

-- 寫入共用檢查：要有 p_cap 權限；非主管只能寫自己的，且自己必須是有效盤點人員。
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_need_self(p_actor uuid, p_user uuid, p_cap text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, p_cap) THEN RAISE EXCEPTION 'forbidden|您沒有盤點輪盤的權限'; END IF;
  IF public.workspace_inv_rotation_can(p_actor, 'manage') THEN RETURN; END IF;
  IF p_user IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'forbidden|只能處理自己的資料'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_members m
                  WHERE m.user_id = p_actor AND m.is_active AND (m.ended_on IS NULL OR m.ended_on >= public.workspace_inv_rotation_today())) THEN
    RAISE EXCEPTION 'forbidden|您還沒被設為盤點人員';
  END IF;
END;
$function$;

-- ================================================================ 4. 寫入函式
CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_member_save(p_actor uuid, p_user_id uuid, p_is_active boolean, p_started_on date, p_ended_on date DEFAULT NULL, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old public.inventory_rotation_members%ROWTYPE;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以設定盤點人員'; END IF;
  IF p_user_id IS NULL OR p_is_active IS NULL OR p_started_on IS NULL THEN RAISE EXCEPTION 'invalid|請填人員、是否啟用與起始日'; END IF;
  IF p_ended_on IS NOT NULL AND p_ended_on < p_started_on THEN RAISE EXCEPTION 'invalid|結束日不可早於起始日'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN RAISE EXCEPTION 'not_found|找不到這位員工'; END IF;
  SELECT * INTO v_old FROM public.inventory_rotation_members WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version IS NOT NULL THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    INSERT INTO public.inventory_rotation_members (user_id, is_active, started_on, ended_on, updated_by)
    VALUES (p_user_id, p_is_active, p_started_on, p_ended_on, p_actor) ON CONFLICT (user_id) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    v_ver := 1;
  ELSE
    IF v_old.row_version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    UPDATE public.inventory_rotation_members SET is_active = p_is_active, started_on = p_started_on, ended_on = p_ended_on,
           row_version = row_version + 1, updated_by = p_actor, updated_at = now()
     WHERE user_id = p_user_id RETURNING row_version INTO v_ver;
  END IF;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'member', p_user_id::text, 'save',
    jsonb_build_object('isActive', p_is_active, 'startedOn', p_started_on, 'endedOn', p_ended_on));
  RETURN jsonb_build_object('userId', p_user_id, 'version', v_ver);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_assign_stores(p_actor uuid, p_user_id uuid, p_store_ids uuid[], p_effective_from date, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids uuid[];
  v_conflicts jsonb;
  v_removed integer := 0;
  v_closed integer := 0;
  v_added integer := 0;
  v_n integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以設定責任門市'; END IF;
  IF p_user_id IS NULL OR p_store_ids IS NULL OR p_effective_from IS NULL THEN RAISE EXCEPTION 'invalid|請填人員、門市與生效日'; END IF;
  SELECT COALESCE(array_agg(DISTINCT x), '{}') INTO v_ids FROM unnest(p_store_ids) AS x WHERE x IS NOT NULL;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) AS x WHERE NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = x)) THEN RAISE EXCEPTION 'invalid|門市不存在'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_members WHERE user_id = p_user_id AND is_active) THEN RAISE EXCEPTION 'invalid|這位員工還不是啟用中的盤點人員'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inv_rot_assign', 0));

  SELECT jsonb_agg(jsonb_build_object('storeId', a.store_id, 'userId', a.user_id, 'from', a.effective_from, 'to', a.effective_to) ORDER BY a.store_id, a.effective_from)
    INTO v_conflicts FROM public.inventory_rotation_store_assignments a
   WHERE a.store_id = ANY (v_ids) AND a.user_id <> p_user_id AND (a.effective_to IS NULL OR a.effective_to >= p_effective_from);
  IF v_conflicts IS NOT NULL AND p_confirm IS NOT TRUE THEN RETURN jsonb_build_object('needsConfirm', true, 'conflicts', v_conflicts); END IF;

  -- 要收掉的舊指派：本人不在新清單內的（或清單內但有結束日的），以及別人名下、這次要接手的。
  -- 起日在生效日（含）以後的直接刪除（同一生效日重存不留 0 天區間），較早開始的把結束日設為生效日前一天。
  DELETE FROM public.inventory_rotation_store_assignments a
   WHERE a.effective_from >= p_effective_from
     AND ((a.user_id = p_user_id AND NOT (a.store_id = ANY (v_ids) AND a.effective_from = p_effective_from AND a.effective_to IS NULL))
       OR (a.user_id <> p_user_id AND a.store_id = ANY (v_ids)));
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  UPDATE public.inventory_rotation_store_assignments a
     SET effective_to = p_effective_from - 1, row_version = a.row_version + 1, updated_by = p_actor, updated_at = now()
   WHERE a.effective_from < p_effective_from AND (a.effective_to IS NULL OR a.effective_to >= p_effective_from)
     AND ((a.user_id = p_user_id AND NOT (a.store_id = ANY (v_ids) AND a.effective_to IS NULL))
       OR (a.user_id <> p_user_id AND a.store_id = ANY (v_ids)));
  GET DIAGNOSTICS v_closed = ROW_COUNT;
  INSERT INTO public.inventory_rotation_store_assignments (store_id, user_id, effective_from, updated_by)
  SELECT x, p_user_id, p_effective_from, p_actor FROM unnest(v_ids) AS x
   WHERE NOT EXISTS (SELECT 1 FROM public.inventory_rotation_store_assignments a
                      WHERE a.store_id = x AND a.user_id = p_user_id AND a.effective_from <= p_effective_from AND a.effective_to IS NULL);
  GET DIAGNOSTICS v_added = ROW_COUNT;

  PERFORM public.workspace_inv_rotation_event(p_actor, 'assignment', p_user_id::text, 'assign',
    jsonb_build_object('effectiveFrom', p_effective_from, 'storeIds', to_jsonb(v_ids), 'takenOver', COALESCE(v_conflicts, '[]'::jsonb), 'added', v_added, 'closed', v_closed, 'removed', v_removed));
  RETURN jsonb_build_object('needsConfirm', false, 'added', v_added, 'closed', v_closed, 'removed', v_removed);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_target_save(p_actor uuid, p_month date, p_outing_days integer, p_stores_per_day integer, p_min_items integer, p_avg_items integer, p_close_workdays integer, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cur integer;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'manage') THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以設定目標'; END IF;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 THEN RAISE EXCEPTION 'invalid|生效月份格式不正確'; END IF;
  IF p_outing_days IS NULL OR p_stores_per_day IS NULL OR p_min_items IS NULL OR p_avg_items IS NULL OR p_close_workdays IS NULL
     OR p_outing_days NOT BETWEEN 0 AND 31 OR p_stores_per_day NOT BETWEEN 1 AND 10 OR p_min_items < 0 OR p_avg_items < 0 OR p_close_workdays NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'invalid|目標數字超出範圍';
  END IF;
  SELECT row_version INTO v_cur FROM public.inventory_rotation_targets WHERE effective_month = p_month FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version IS NOT NULL THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    INSERT INTO public.inventory_rotation_targets (effective_month, outing_days, stores_per_day, min_items, avg_items, close_workdays, updated_by)
    VALUES (p_month, p_outing_days, p_stores_per_day, p_min_items, p_avg_items, p_close_workdays, p_actor) ON CONFLICT (effective_month) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    v_ver := 1;
  ELSE
    IF v_cur IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    UPDATE public.inventory_rotation_targets SET outing_days = p_outing_days, stores_per_day = p_stores_per_day, min_items = p_min_items, avg_items = p_avg_items,
           close_workdays = p_close_workdays, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
     WHERE effective_month = p_month RETURNING row_version INTO v_ver;
  END IF;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'target', to_char(p_month, 'YYYY-MM'), 'save',
    jsonb_build_object('outingDays', p_outing_days, 'storesPerDay', p_stores_per_day, 'minItems', p_min_items, 'avgItems', p_avg_items, 'closeWorkdays', p_close_workdays));
  RETURN jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'version', v_ver);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_support_save(p_actor uuid, p_user_id uuid, p_day date, p_fraction numeric, p_reason_type text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := COALESCE(p_user_id, p_actor);
  v_workday boolean;
  v_id uuid;
BEGIN
  PERFORM public.workspace_inv_rotation_need_self(p_actor, v_user, 'kpi');
  IF p_day IS NULL OR p_fraction IS NULL OR p_fraction NOT IN (0.5, 1) THEN RAISE EXCEPTION 'invalid|請選日期與半天或全天'; END IF;
  IF p_reason_type IS NULL OR p_reason_type NOT IN ('work', 'activity', 'leave', 'disaster', 'other') THEN RAISE EXCEPTION 'invalid|事由不正確'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_members WHERE user_id = v_user AND is_active) THEN RAISE EXCEPTION 'invalid|這位員工還不是啟用中的盤點人員'; END IF;
  IF to_regprocedure('public.ga_is_workday(date)') IS NOT NULL THEN
    EXECUTE 'SELECT public.ga_is_workday($1)' INTO v_workday USING p_day;
    IF v_workday IS FALSE THEN RAISE EXCEPTION 'invalid|支援日只能登記工作天'; END IF;
  END IF;
  INSERT INTO public.inventory_rotation_support_days (user_id, day, fraction, reason_type, note, created_by, updated_by)
  VALUES (v_user, p_day, p_fraction, p_reason_type, NULLIF(btrim(p_note), ''), p_actor, p_actor) RETURNING id INTO v_id;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'support_day', v_id::text, 'create',
    jsonb_build_object('userId', v_user, 'day', p_day, 'fraction', p_fraction, 'reasonType', p_reason_type));
  RETURN jsonb_build_object('id', v_id, 'status', 'pending', 'version', 1);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_support_decide(p_actor uuid, p_id uuid, p_action text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.inventory_rotation_support_days%ROWTYPE;
  v_manage boolean;
  v_status text;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'kpi') THEN RAISE EXCEPTION 'forbidden|您沒有盤點輪盤的權限'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject', 'cancel') THEN RAISE EXCEPTION 'invalid|不支援的動作'; END IF;
  SELECT * INTO v_row FROM public.inventory_rotation_support_days WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found|找不到這筆支援日'; END IF;
  v_manage := public.workspace_inv_rotation_can(p_actor, 'manage');
  IF p_action IN ('approve', 'reject') THEN
    IF NOT v_manage THEN RAISE EXCEPTION 'forbidden|只有盤點輪盤主管可以核可'; END IF;
    IF v_row.user_id = p_actor THEN RAISE EXCEPTION 'forbidden|不能核可自己的支援日'; END IF;
  ELSE
    PERFORM public.workspace_inv_rotation_need_self(p_actor, v_row.user_id, 'kpi');
    IF v_row.status = 'approved' AND NOT v_manage THEN RAISE EXCEPTION 'forbidden|已核可的支援日要請主管取消'; END IF;
  END IF;
  IF v_row.row_version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
  IF p_action IN ('approve', 'reject') AND v_row.status <> 'pending' THEN RAISE EXCEPTION 'invalid|只有待核可的支援日可以核可或退回'; END IF;
  IF p_action = 'cancel' AND v_row.status NOT IN ('pending', 'approved') THEN RAISE EXCEPTION 'invalid|這筆支援日不能取消'; END IF;
  v_status := CASE p_action WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' ELSE 'cancelled' END;
  UPDATE public.inventory_rotation_support_days
     SET status = v_status, decided_by = p_actor, decided_at = now(), decide_note = NULLIF(btrim(p_note), ''),
         row_version = row_version + 1, updated_by = p_actor, updated_at = now()
   WHERE id = p_id RETURNING row_version INTO v_ver;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'support_day', p_id::text, p_action, jsonb_build_object('from', v_row.status, 'note', p_note));
  RETURN jsonb_build_object('id', p_id, 'status', v_status, 'version', v_ver);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_session_create(p_actor uuid, p_user_id uuid, p_store_id uuid, p_plan_date date, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := COALESCE(p_user_id, p_actor);
  v_today date := public.workspace_inv_rotation_today();
  v_id uuid;
BEGIN
  PERFORM public.workspace_inv_rotation_need_self(p_actor, v_user, 'plan');
  IF p_store_id IS NULL OR p_plan_date IS NULL THEN RAISE EXCEPTION 'invalid|請選門市與日期'; END IF;
  IF p_plan_date < v_today THEN RAISE EXCEPTION 'invalid|不能新增過去日期的排程'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id) THEN RAISE EXCEPTION 'not_found|找不到這間門市'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_members WHERE user_id = v_user AND is_active AND started_on <= p_plan_date AND (ended_on IS NULL OR ended_on >= p_plan_date)) THEN
    RAISE EXCEPTION 'invalid|這位員工在該日不是啟用中的盤點人員';
  END IF;
  BEGIN
    INSERT INTO public.inventory_rotation_sessions (store_id, plan_date, user_id, is_same_day_added, note, created_by, updated_by)
    VALUES (p_store_id, p_plan_date, v_user, p_plan_date = v_today, NULLIF(btrim(p_note), ''), p_actor, p_actor) RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'duplicate|這間門市當天已經排過了';
  END;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'session', v_id::text, 'create',
    jsonb_build_object('userId', v_user, 'storeId', p_store_id, 'planDate', p_plan_date, 'sameDayAdded', p_plan_date = v_today));
  RETURN jsonb_build_object('id', v_id, 'status', 'planned', 'sameDayAdded', p_plan_date = v_today, 'version', 1);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_session_change(p_actor uuid, p_id uuid, p_action text, p_version integer, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.inventory_rotation_sessions%ROWTYPE;
  v_data jsonb := COALESCE(p_data, '{}'::jsonb);
  v_today date := public.workspace_inv_rotation_today();
  v_manage boolean;
  v_frozen boolean;
  v_reason text;
  v_status text;
  v_new_date date;
  v_new_id uuid;
  v_order text;
  v_total integer;
  v_valid integer;
  v_closing boolean;
  v_started timestamptz;
  v_ended timestamptz;
  v_late boolean := false;
  v_ver integer;
BEGIN
  IF p_actor IS NULL OR NOT public.workspace_inv_rotation_can(p_actor, 'plan') THEN RAISE EXCEPTION 'forbidden|您沒有盤點輪盤的排程權限'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('move', 'cancel', 'result', 'closing') THEN RAISE EXCEPTION 'invalid|不支援的動作'; END IF;
  IF jsonb_typeof(v_data) <> 'object' THEN RAISE EXCEPTION 'invalid|資料格式不正確'; END IF;
  SELECT * INTO v_row FROM public.inventory_rotation_sessions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found|找不到這個場次'; END IF;
  PERFORM public.workspace_inv_rotation_need_self(p_actor, v_row.user_id, 'plan');
  v_manage := public.workspace_inv_rotation_can(p_actor, 'manage');
  IF v_row.row_version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
  v_reason := NULLIF(btrim(v_data ->> 'reason'), '');
  v_frozen := v_row.plan_date <= v_today;
  v_status := v_row.status;

  BEGIN
    IF p_action = 'move' THEN
      IF v_row.status <> 'planned' THEN RAISE EXCEPTION 'invalid|只有排定中的場次可以改期'; END IF;
      v_new_date := (v_data ->> 'plan_date')::date;
      IF v_new_date IS NULL OR v_new_date = v_row.plan_date THEN RAISE EXCEPTION 'invalid|請選另一個日期'; END IF;
      IF v_new_date < v_today THEN RAISE EXCEPTION 'invalid|不能改到過去的日期'; END IF;
      IF v_frozen AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|當天或過去的排程改期要填原因'; END IF;
      -- 新日期也要是盤點人員的有效期間（與 session_create 相同）
      IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_members WHERE user_id = v_row.user_id AND is_active AND started_on <= v_new_date AND (ended_on IS NULL OR ended_on >= v_new_date)) THEN
        RAISE EXCEPTION 'invalid|這位員工在該日不是啟用中的盤點人員';
      END IF;
      IF v_frozen THEN
        v_status := 'missed';
        UPDATE public.inventory_rotation_sessions SET status = 'missed', reason = v_reason, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
         WHERE id = p_id RETURNING row_version INTO v_ver;
        INSERT INTO public.inventory_rotation_sessions (store_id, plan_date, user_id, is_same_day_added, note, created_by, updated_by)
        VALUES (v_row.store_id, v_new_date, v_row.user_id, v_new_date = v_today, v_row.note, p_actor, p_actor) RETURNING id INTO v_new_id;
        UPDATE public.inventory_rotation_sessions SET moved_to = v_new_id WHERE id = p_id;
        PERFORM public.workspace_inv_rotation_event(p_actor, 'session', v_new_id::text, 'create', jsonb_build_object('movedFrom', p_id, 'planDate', v_new_date));
      ELSE
        UPDATE public.inventory_rotation_sessions SET plan_date = v_new_date, is_same_day_added = (v_new_date = v_today), reason = COALESCE(v_reason, reason),
               row_version = row_version + 1, updated_by = p_actor, updated_at = now()
         WHERE id = p_id RETURNING row_version INTO v_ver;
      END IF;

    ELSIF p_action = 'cancel' THEN
      IF v_row.status <> 'planned' THEN RAISE EXCEPTION 'invalid|只有排定中的場次可以取消'; END IF;
      IF v_frozen AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|當天或過去的排程取消要填原因'; END IF;
      v_status := CASE WHEN v_frozen THEN 'missed' ELSE 'cancelled' END;
      UPDATE public.inventory_rotation_sessions SET status = v_status, reason = v_reason, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
       WHERE id = p_id RETURNING row_version INTO v_ver;

    ELSIF p_action = 'result' THEN
      IF v_row.status NOT IN ('planned', 'counted') THEN RAISE EXCEPTION 'invalid|這個場次不能登錄結果'; END IF;
      IF v_row.plan_date > v_today THEN RAISE EXCEPTION 'invalid|還沒到排定日期，不能登錄結果'; END IF;
      IF v_row.status = 'counted' THEN
        v_late := v_today - (v_row.counted_at AT TIME ZONE 'Asia/Taipei')::date > 7;
        IF NOT v_manage AND v_late THEN RAISE EXCEPTION 'forbidden|登錄超過 7 天，請主管更正'; END IF;
        IF v_late AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|超過 7 天的更正要填原因'; END IF;
      END IF;
      v_order := NULLIF(btrim(v_data ->> 'order_no'), '');
      v_total := (v_data ->> 'total_items')::integer;
      v_valid := (v_data ->> 'valid_items')::integer;
      IF v_order IS NULL OR v_total IS NULL OR v_valid IS NULL THEN RAISE EXCEPTION 'invalid|請填單號、總項數與有效項數'; END IF;
      IF v_valid < 0 OR v_valid > v_total THEN RAISE EXCEPTION 'invalid|有效項數要介於 0 和總項數之間'; END IF;
      v_closing := COALESCE((v_data ->> 'is_closing')::boolean, v_row.is_closing);
      IF v_closing <> v_row.is_closing AND NOT v_manage THEN RAISE EXCEPTION 'forbidden|只有主管可以標記收尾場'; END IF;
      v_started := COALESCE((v_data ->> 'started_at')::timestamptz, v_row.started_at);
      v_ended := COALESCE((v_data ->> 'ended_at')::timestamptz, v_row.ended_at);
      IF v_started IS NOT NULL AND v_ended IS NOT NULL AND v_ended < v_started THEN RAISE EXCEPTION 'invalid|結束時間不可早於開始時間'; END IF;
      v_status := 'counted';
      UPDATE public.inventory_rotation_sessions
         SET status = 'counted', order_no = v_order, total_items = v_total, valid_items = v_valid, is_closing = v_closing, source = 'manual',
             counted_at = COALESCE(counted_at, now()), started_at = v_started, ended_at = v_ended,
             note = CASE WHEN v_data ? 'note' THEN NULLIF(btrim(v_data ->> 'note'), '') ELSE note END,
             reason = COALESCE(v_reason, reason), row_version = row_version + 1, updated_by = p_actor, updated_at = now()
       WHERE id = p_id RETURNING row_version INTO v_ver;

    ELSE -- closing
      IF NOT v_manage THEN RAISE EXCEPTION 'forbidden|只有主管可以標記收尾場'; END IF;
      IF v_row.status NOT IN ('planned', 'counted') THEN RAISE EXCEPTION 'invalid|這個場次不能標記收尾場'; END IF;
      v_closing := (v_data ->> 'is_closing')::boolean;
      IF v_closing IS NULL THEN RAISE EXCEPTION 'invalid|請指定是否為收尾場'; END IF;
      -- 收尾場會改變有效場次，登錄超過 7 天的一樣要填原因（與更正結果相同）
      IF v_row.status = 'counted' THEN
        v_late := v_today - (v_row.counted_at AT TIME ZONE 'Asia/Taipei')::date > 7;
        IF v_late AND v_reason IS NULL THEN RAISE EXCEPTION 'invalid|超過 7 天的更正要填原因'; END IF;
      END IF;
      UPDATE public.inventory_rotation_sessions SET is_closing = v_closing, reason = COALESCE(v_reason, reason), row_version = row_version + 1, updated_by = p_actor, updated_at = now()
       WHERE id = p_id RETURNING row_version INTO v_ver;
    END IF;
  EXCEPTION
    WHEN unique_violation THEN
      IF p_action = 'result' THEN RAISE EXCEPTION 'duplicate|這間門市已經登錄過相同的單號'; END IF;
      RAISE EXCEPTION 'duplicate|這間門市當天已經排過了';
    WHEN data_exception THEN
      RAISE EXCEPTION 'invalid|日期、時間或數字格式不正確';
  END;

  PERFORM public.workspace_inv_rotation_event(p_actor, 'session', p_id::text, p_action,
    jsonb_build_object('data', v_data, 'before', jsonb_build_object('status', v_row.status, 'planDate', v_row.plan_date, 'orderNo', v_row.order_no,
      'totalItems', v_row.total_items, 'validItems', v_row.valid_items, 'isClosing', v_row.is_closing), 'movedTo', v_new_id));
  RETURN jsonb_build_object('id', p_id, 'status', v_status, 'version', v_ver, 'movedTo', v_new_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_day_note_save(p_actor uuid, p_user_id uuid, p_day date, p_reason text, p_version integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := COALESCE(p_user_id, p_actor);
  v_reason text := NULLIF(btrim(p_reason), '');
  v_cur integer;
  v_ver integer;
BEGIN
  -- plan 或 kpi_own 任一即可。
  PERFORM public.workspace_inv_rotation_need_self(p_actor, v_user, CASE WHEN public.workspace_inv_rotation_can(p_actor, 'plan') THEN 'plan' ELSE 'kpi' END);
  IF p_day IS NULL OR v_reason IS NULL THEN RAISE EXCEPTION 'invalid|請填日期與原因'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_rotation_members WHERE user_id = v_user) THEN RAISE EXCEPTION 'invalid|這位員工不是盤點人員'; END IF;
  SELECT row_version INTO v_cur FROM public.inventory_rotation_day_notes WHERE user_id = v_user AND day = p_day FOR UPDATE;
  IF NOT FOUND THEN
    IF p_version IS NOT NULL THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    INSERT INTO public.inventory_rotation_day_notes (user_id, day, reason, updated_by) VALUES (v_user, p_day, v_reason, p_actor) ON CONFLICT (user_id, day) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    v_ver := 1;
  ELSE
    IF v_cur IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'version_conflict|資料已被別人更新，請重新整理'; END IF;
    UPDATE public.inventory_rotation_day_notes SET reason = v_reason, row_version = row_version + 1, updated_by = p_actor, updated_at = now()
     WHERE user_id = v_user AND day = p_day RETURNING row_version INTO v_ver;
  END IF;
  PERFORM public.workspace_inv_rotation_event(p_actor, 'day_note', v_user::text || '/' || to_char(p_day, 'YYYY-MM-DD'), 'save', jsonb_build_object('reason', v_reason));
  RETURN jsonb_build_object('userId', v_user, 'day', p_day, 'version', v_ver);
END;
$function$;

-- ================================================================ 5. 函式權限：只授權 service_role
DO $grant$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'workspace\_inv\_rotation\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $grant$;

COMMIT;
