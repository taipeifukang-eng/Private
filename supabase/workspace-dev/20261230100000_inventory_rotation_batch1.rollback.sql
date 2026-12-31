-- 還原盤點輪盤第一批（補丁 185／DEV 遷移 20261230100000），回到 1A（176、177）的狀態。可重複執行。
-- 注意：同步庫存、匯入明細、輪次、儲位選擇、儲位圖、里程碑、列入輪盤設定會全部消失；要保留請先備份。
-- 匯入產生的場次保留（來源改記人工登錄；沒有單號的補「IMPORT-場次代碼前 8 碼」）。匯入權限碼與勾過的授權一併刪除。
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.workspace_inv_rotation_stock_ingest(uuid,text,jsonb,boolean);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_progress_summary();
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_store_progress(uuid);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_location_items(uuid,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_scope_save(uuid,uuid,boolean,text,integer);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_restart_cycle(uuid,uuid,uuid,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_slots_save(uuid,uuid,text[],integer);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_import_save(uuid,uuid,integer,jsonb,jsonb);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_milestone_save(uuid,date,numeric,numeric,integer);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_import_void(uuid,uuid,integer,text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_map_import(text,jsonb,jsonb);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_items(uuid,uuid);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_recount(uuid);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_key_ok(text);
DROP FUNCTION IF EXISTS public.workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer,integer);

DROP TABLE IF EXISTS public.inventory_rotation_location_links;
DROP TABLE IF EXISTS public.inventory_rotation_maps;
DROP TABLE IF EXISTS public.inventory_rotation_session_slots;
DROP TABLE IF EXISTS public.inventory_rotation_import_items;
DROP TABLE IF EXISTS public.inventory_rotation_imports;

UPDATE public.inventory_rotation_sessions SET source = 'manual', order_no = COALESCE(order_no, 'IMPORT-' || left(id::text, 8)) WHERE source = 'import';
ALTER TABLE public.inventory_rotation_sessions
  DROP CONSTRAINT IF EXISTS inventory_rotation_sessions_counted_check,
  DROP CONSTRAINT IF EXISTS inventory_rotation_sessions_check1,
  DROP CONSTRAINT IF EXISTS inventory_rotation_sessions_source_check,
  DROP COLUMN IF EXISTS cycle_id;
ALTER TABLE public.inventory_rotation_sessions
  ADD CONSTRAINT inventory_rotation_sessions_source_check CHECK (source IN ('manual')),
  ADD CONSTRAINT inventory_rotation_sessions_check1 CHECK (status <> 'counted' OR (order_no IS NOT NULL AND total_items IS NOT NULL AND valid_items IS NOT NULL));
DROP TABLE IF EXISTS public.inventory_rotation_cycles;
DROP TABLE IF EXISTS public.inventory_rotation_stock_syncs;
DROP TABLE IF EXISTS public.inventory_rotation_stock;
DROP TABLE IF EXISTS public.inventory_rotation_store_settings;
DROP TABLE IF EXISTS public.inventory_rotation_milestones;

ALTER TABLE public.inventory_rotation_targets
  ADD COLUMN IF NOT EXISTS outing_days integer NOT NULL DEFAULT 15 CHECK (outing_days BETWEEN 0 AND 31),
  ADD COLUMN IF NOT EXISTS avg_items integer NOT NULL DEFAULT 300 CHECK (avg_items >= 0),
  DROP COLUMN IF EXISTS outing_days_per_week,
  DROP COLUMN IF EXISTS daily_min_items,
  DROP COLUMN IF EXISTS daily_goal_items;

DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'inventory.rotation.import');
DELETE FROM public.permissions WHERE code = 'inventory.rotation.import';

CREATE OR REPLACE FUNCTION public.workspace_inv_rotation_can(p_actor uuid, p_cap text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.kpi_manage')
      OR (p_cap = 'plan' AND public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.plan'))
      OR (p_cap = 'kpi' AND public.workspace_inv_rotation_has(p_actor, 'inventory.rotation.kpi_own'));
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

REVOKE ALL ON FUNCTION public.workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_inv_rotation_target_save(uuid,date,integer,integer,integer,integer,integer,integer) TO service_role;

COMMIT;
