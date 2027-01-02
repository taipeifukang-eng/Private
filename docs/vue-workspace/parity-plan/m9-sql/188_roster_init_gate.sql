-- M9 正式區補丁 188「初始化前不寫入每月名單」（2027-01-01 寫好；**只寫檔未套用正式區；套用要使用者逐次同意**）。
-- 規格：docs/vue-workspace/parity-plan/roster-init-gate-spec.md。DEV 遷移：supabase/workspace-dev/20270101110000_roster_init_gate.sql（本文相同）。
-- 白話：
--   (1) 新表 monthly_store_initializations 記錄「哪家店哪個月真的初始化過」；2026-11（含）以前一律視為已初始化。
--   (2) monthly_staff_status、monthly_store_summary 加 BEFORE INSERT 防護：未初始化時丟 WORKSPACE_NOT_INITIALIZED。
--   (3) 初始化函式逐店寫標記（預覽與失敗會復原）；依異動重算只處理已初始化的（門市, 月份）；
--       手動新增、填月摘要的函式未初始化時直接擋；分批預覽在會復原的子交易裡替模擬的上個月寫標記。
--   (4) 依 monthly_init_runs 已成功的初始化紀錄回填標記。不刪改任何名單資料（12 月那 17 筆由補丁 187 處理）。
--   (5) 初始化與重算的暫存表改成整個交易只建一次、清空重用。原本每店、每人 DROP＋CREATE，鎖累積到交易結束，
--       全門市一次執行會 out of shared memory（2027-01-01 正式區 12 月初始化發生過）。結果與原本相同。
-- workspace_roster_init_month 保留補丁 186 的 statement_timeout=110s。可重複執行。
-- 順序：.precheck.readonly.sql → 本檔 → .verify.sql；還原 .rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE h text;
BEGIN
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)');
  IF h IS NULL OR h NOT IN ('0c961a4a9eebd63bef624068c2458c96','750b016c9c869976b84abdb4e328dcda') THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_init_month 本文 md5=%，不是套用前版本（0c961a4a9eebd63bef624068c2458c96）也不是 188 版（750b016c9c869976b84abdb4e328dcda），已中止、未做任何修改', h; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)');
  IF h IS NULL OR h NOT IN ('fa42a903ba96ee1ac6075314a9a4bb63','f71b1d8677c98450e9c33d6ae020340d') THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_recompute 本文 md5=%，不是套用前版本（fa42a903ba96ee1ac6075314a9a4bb63）也不是 188 版（f71b1d8677c98450e9c33d6ae020340d），已中止、未做任何修改', h; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)');
  IF h IS NULL OR h NOT IN ('410e7d860d136a14cb2d5636ca17dbee','08db5ea6c8186aff9fe0ef2b5d395a35') THEN RAISE EXCEPTION '前置檢查失敗：workspace_add_monthly_employee 本文 md5=%，不是套用前版本（410e7d860d136a14cb2d5636ca17dbee）也不是 188 版（08db5ea6c8186aff9fe0ef2b5d395a35），已中止、未做任何修改', h; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_save_monthly_summary(uuid,text,jsonb,timestamp with time zone)');
  IF h IS NULL OR h NOT IN ('d160247411f17b848d87b1aea99ddcec','99e12d90ab377cc1e9c43376a19530b4') THEN RAISE EXCEPTION '前置檢查失敗：workspace_save_monthly_summary 本文 md5=%，不是套用前版本（d160247411f17b848d87b1aea99ddcec）也不是 188 版（99e12d90ab377cc1e9c43376a19530b4），已中止、未做任何修改', h; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean)');
  IF h IS NULL OR h NOT IN ('f352b3ca73968ca9509b6068dd0216f8','8ba2b2cce1e09122b7f7598a505d2fa8') THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_preview_batch 本文 md5=%，不是套用前版本（f352b3ca73968ca9509b6068dd0216f8）也不是 188 版（8ba2b2cce1e09122b7f7598a505d2fa8），已中止、未做任何修改', h; END IF;
END $pre$;

CREATE TABLE IF NOT EXISTS public.monthly_store_initializations (
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  year_month text NOT NULL CHECK (year_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  initialized_at timestamptz NOT NULL DEFAULT now(),
  actor uuid,
  PRIMARY KEY (store_id, year_month)
);
ALTER TABLE public.monthly_store_initializations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_store_initializations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.monthly_store_initializations TO service_role;

CREATE OR REPLACE FUNCTION public.workspace_month_initialized(p_store uuid, p_month text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
 SELECT p_month<='2026-11' OR EXISTS(SELECT 1 FROM monthly_store_initializations WHERE store_id=p_store AND year_month=p_month);
$function$;
REVOKE ALL ON FUNCTION public.workspace_month_initialized(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_month_initialized(uuid,text) TO service_role;

-- 最後防線：任何路徑（含舊版頁面以登入者身分直接寫入）都不能在未初始化的（門市, 月份）新增名單列或月摘要。
CREATE OR REPLACE FUNCTION public.workspace_guard_month_initialized() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
 IF NOT workspace_month_initialized(NEW.store_id, NEW.year_month::text) THEN RAISE EXCEPTION 'WORKSPACE_NOT_INITIALIZED'; END IF;
 RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.workspace_guard_month_initialized() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS workspace_guard_month_initialized ON public.monthly_staff_status;
CREATE TRIGGER workspace_guard_month_initialized BEFORE INSERT ON public.monthly_staff_status
 FOR EACH ROW EXECUTE FUNCTION public.workspace_guard_month_initialized();
DROP TRIGGER IF EXISTS workspace_guard_month_initialized ON public.monthly_store_summary;
CREATE TRIGGER workspace_guard_month_initialized BEFORE INSERT ON public.monthly_store_summary
 FOR EACH ROW EXECUTE FUNCTION public.workspace_guard_month_initialized();

CREATE OR REPLACE FUNCTION public.workspace_roster_init_month(p_actor uuid, p_month text, p_store uuid DEFAULT NULL::uuid, p_dry_run boolean DEFAULT true, p_trigger text DEFAULT 'manual'::text, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '110s'
AS $function$
DECLARE
 s record; mfirst date; mlast date; dim integer; prev_ym text; unlock_at timestamp;
 started timestamptz:=clock_timestamp(); run_id uuid;
 stores_out jsonb:='[]'::jsonb; inactive_out jsonb:='[]'::jsonb; sr jsonb;
 cls text; base_store uuid; src_kind text; n_exist integer; n_locked boolean; n_prev integer; prev_unconfirmed boolean;
 copied integer; final_cnt integer; applied jsonb; codes text[]; c text; r jsonb; rem jsonb; manual jsonb; missing jsonb; skip_reason text;
 sm_total integer:=0; n_create integer:=0; n_fill integer:=0; n_skip integer:=0; n_manual integer:=0; n_err integer:=0; rows_new integer:=0; rem_total integer:=0;
 created_n integer; filled_n integer; warn jsonb:='[]'::jsonb; promo jsonb:=NULL; placeholder boolean; msync integer:=NULL;
BEGIN
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF p_trigger NOT IN('manual','cron') THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 mfirst:=(p_month||'-01')::date; mlast:=(mfirst+interval '1 month - 1 day')::date; dim:=extract(day FROM mlast);
 prev_ym:=to_char(mfirst-interval '1 month','YYYY-MM');
 -- 時間檢查：台北時間必須到 M+1 月 1 號（含）以後
 unlock_at:=(mfirst+interval '1 month')::timestamp;
 IF (p_now AT TIME ZONE 'Asia/Taipei')<unlock_at THEN RAISE EXCEPTION 'WORKSPACE_TOO_EARLY'; END IF;
 IF p_store IS NOT NULL AND NOT EXISTS(SELECT 1 FROM stores WHERE id=p_store) THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 -- 同月份同時只能有一個人執行（初始化與重算共用同一把鎖，交易結束自動釋放）
 IF NOT pg_try_advisory_xact_lock(hashtext('monthly_init:'||p_month)) THEN RAISE EXCEPTION 'WORKSPACE_BUSY'; END IF;

 -- 前置：讓已生效的升遷都入歷史（會寫資料，預覽模式不執行）
 IF NOT p_dry_run THEN
  BEGIN promo:=workspace_apply_due_promotions((now() AT TIME ZONE 'Asia/Taipei')::date); -- 用真實今天；p_now 只給時間檢查用（測試注入未來時間時不會把還沒到期的升遷提前生效）
  EXCEPTION WHEN OTHERS THEN warn:=warn||to_jsonb('升遷生效前置處理失敗：'||SQLERRM); END;
 END IF;

 FOR s IN SELECT id,store_code,store_name,source_store_id FROM stores
   WHERE is_active AND store_code<>'0000' AND (p_store IS NULL OR id=p_store) ORDER BY store_code LOOP
  sr:=NULL;
  BEGIN
   -- 補丁 188：先寫「本店本月已初始化」標記（之後的寫入才過得了防護觸發器）；預覽與失敗會跟著這個子交易一起復原。
   INSERT INTO monthly_store_initializations(store_id,year_month,actor) VALUES(s.id,p_month,p_actor) ON CONFLICT(store_id,year_month) DO NOTHING;
   cls:=NULL;placeholder:=false;base_store:=s.id;src_kind:=NULL;manual:='[]'::jsonb;missing:='[]'::jsonb;skip_reason:=NULL;copied:=0;created_n:=0;filled_n:=0;applied:=NULL;
   SELECT count(*),bool_or(workspace_staff_month_locked(s.id,p_month,m.status)) INTO n_exist,n_locked FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month;
   n_locked:=coalesce(n_locked,false) OR workspace_staff_month_locked(s.id,p_month,NULL);
   -- 來源名單：本店上月；沒有就看搬遷來源門市
   SELECT count(*) INTO n_prev FROM monthly_staff_status WHERE store_id=s.id AND year_month=prev_ym;
   IF n_prev>0 THEN src_kind:='prev_month';
   ELSIF s.source_store_id IS NOT NULL THEN
    SELECT count(*) INTO n_prev FROM monthly_staff_status WHERE store_id=s.source_store_id AND year_month=prev_ym;
    IF n_prev>0 THEN base_store:=s.source_store_id;src_kind:='source_store'; END IF;
   END IF;
   prev_unconfirmed:=n_prev>0 AND (EXISTS(SELECT 1 FROM monthly_staff_status WHERE store_id=base_store AND year_month=prev_ym AND status<>'confirmed')
     OR NOT EXISTS(SELECT 1 FROM monthly_store_summary WHERE store_id=base_store AND year_month=prev_ym AND store_status='confirmed'));
   cls:=CASE WHEN n_locked THEN 'skip_locked' WHEN n_exist>0 THEN 'fill' WHEN n_prev>0 THEN 'create' ELSE 'manual' END;

   -- 補丁 188：暫存表整個交易只建一次、清空重用（每店 DROP＋CREATE 的鎖會累積到交易結束）。子交易復原時表會跟著消失，所以每次都要 IF NOT EXISTS。
   CREATE TEMP TABLE IF NOT EXISTS wi_cand (LIKE public.monthly_staff_status) ON COMMIT DROP;
   TRUNCATE pg_temp.wi_cand;
   INSERT INTO pg_temp.wi_cand
   SELECT DISTINCT ON (upper(btrim(p.employee_code))) p.* FROM monthly_staff_status p
   WHERE p.store_id=base_store AND p.year_month=prev_ym AND p.employee_code IS NOT NULL AND n_prev>0
    AND p.monthly_status NOT IN('resigned','transferred_out','leave_of_absence')
    AND NOT coalesce((SELECT h.movement_type IN('resignation','leave_without_pay') FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=upper(btrim(p.employee_code))
      AND h.movement_type IN('resignation','leave_without_pay','onboarding','return_to_work') AND (h.movement_date<mfirst OR (h.movement_type='leave_without_pay' AND h.movement_date=mfirst)) ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1),false)
    AND NOT coalesce((SELECT h.store_id IS NOT NULL AND h.store_id NOT IN(s.id,base_store) FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=upper(btrim(p.employee_code))
      AND h.movement_type='store_transfer' AND h.movement_date<mfirst ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1),false)
    AND NOT ((p.monthly_status='dual_store_manager' OR coalesce(p.is_dual_position,false) OR coalesce(p.partial_month_reason,'') IN('店長-雙','代理店長-雙')) AND coalesce(workspace_dual_state(p.employee_code,s.id,p_month),'')='ended_drop')
    AND NOT (p.monthly_status='cross_store_support' AND EXISTS(SELECT 1 FROM monthly_staff_status x WHERE x.year_month=prev_ym AND upper(btrim(x.employee_code))=upper(btrim(p.employee_code)) AND x.monthly_status='cross_store_support' AND x.store_id<>p.store_id AND coalesce(x.work_days,0)>coalesce(p.work_days,0)))
    AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(p.employee_code)))
   ORDER BY upper(btrim(p.employee_code)),p.created_at,p.id;

   IF cls='skip_locked' THEN
    skip_reason:=CASE WHEN EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.status IN('submitted','confirmed')) THEN '本月名單已送審或已確認' ELSE '本月門市已送審或已確認' END;
    SELECT coalesce(jsonb_agg(jsonb_build_object('code',x.code,'name',x.name) ORDER BY x.code),'[]'::jsonb) INTO missing FROM (
      SELECT employee_code code,employee_name name FROM wi_cand
      UNION SELECT h.employee_code,h.employee_name FROM employee_movement_history h
       WHERE h.movement_date BETWEEN (mfirst-interval '1 month') AND mlast AND h.employee_code IS NOT NULL
        AND ((h.movement_type IN('onboarding','return_to_work') AND h.store_id=s.id) OR (h.movement_type='store_transfer' AND h.store_id=s.id))
        AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(h.employee_code)))) x;
    SELECT count(*) INTO final_cnt FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month;
   ELSE
    -- 本月已有列的員編（fill 要排除掉：只補漏掉的人）
    IF cls IN('create','fill') THEN
     WITH ins AS (
      INSERT INTO monthly_staff_status(year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,start_date,monthly_status,work_days,total_days_in_month,work_hours,
        is_dual_position,has_manager_bonus,is_supervisor_rotation,is_acting_manager,newbie_level,partial_month_reason,partial_month_days,partial_month_notes,supervisor_shift_hours,
        supervisor_employee_code,supervisor_name,supervisor_position,extra_tasks,is_manually_added,status)
      SELECT p_month,s.id,p.user_id,p.employee_code,p.employee_name,p.position,p.employment_type,p.is_pharmacist,p.start_date,CASE WHEN dc.dual_carry THEN 'dual_store_manager' ELSE 'full_month' END,
        CASE WHEN p.employment_type='full_time' THEN dim END,dim,
        CASE WHEN p.employment_type='part_time' OR p.calculated_block=4 THEN 0 ELSE p.work_hours END,
        p.is_dual_position,p.has_manager_bonus,p.is_supervisor_rotation,coalesce(p.is_acting_manager,false),p.newbie_level,
        CASE WHEN dc.dual_carry THEN CASE WHEN p.partial_month_reason IN('店長-雙','代理店長-雙') THEN p.partial_month_reason WHEN p.is_acting_manager THEN '代理店長-雙' ELSE '店長-雙' END END,NULL,NULL,
        CASE WHEN p.is_supervisor_rotation OR p.calculated_block=4 THEN 0 ELSE p.supervisor_shift_hours END,
        p.supervisor_employee_code,p.supervisor_name,p.supervisor_position,p.extra_tasks,coalesce(p.is_manually_added,false),'draft'
      FROM wi_cand p
      LEFT JOIN LATERAL(SELECT (p.monthly_status='dual_store_manager' AND coalesce(workspace_dual_state(p.employee_code,s.id,p_month),'') NOT IN('ended_keep','ended_drop')) AS dual_carry) dc ON true
      ON CONFLICT DO NOTHING
      RETURNING id,employee_code,employee_name),
     lg AS (INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_label,created_by)
      SELECT s.id,p_month,i.employee_code,i.employee_name,i.id,'roster_row','未列名冊','已列入名冊（沿用上月）','全門市初始化',p_actor FROM ins i RETURNING 1)
     SELECT count(*) INTO copied FROM ins;
    END IF;
    -- 套用本月異動
    -- 新開門市（manual）本月沒有任何列也沒有月摘要，workspace_roster_recompute 找不到「這家店這個月已初始化」就不會建列；
    -- 先放一筆空的月摘要當佔位，套完異動後若仍沒有任何列就把佔位刪掉。
    IF cls='manual' AND NOT EXISTS(SELECT 1 FROM monthly_store_summary WHERE store_id=s.id AND year_month=p_month) THEN
     INSERT INTO monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status) VALUES(p_month,s.id,0,0,'pending') ON CONFLICT(year_month,store_id) DO NOTHING;
     placeholder:=true;
    END IF;
    IF cls IN('create','manual') THEN
     applied:=workspace_roster_apply_store_month(p_actor,s.id,p_month,true,false,'全門市初始化');
    ELSE
     -- fill：只對「剛補進來」與「依異動應有卻沒有列」的員編重算，既有列不動
     SELECT coalesce(array_agg(DISTINCT x.code),ARRAY[]::text[]) INTO codes FROM (
      SELECT employee_code code FROM wi_cand
      UNION SELECT h.employee_code FROM employee_movement_history h
       WHERE h.movement_date BETWEEN (mfirst-interval '1 month') AND mlast AND (h.store_id=s.id OR (h.movement_type='store_transfer' AND h.old_value=s.store_name))
        AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(h.employee_code)) AND NOT EXISTS(SELECT 1 FROM wi_cand w WHERE w.employee_code=e.employee_code))
      UNION SELECT a.employee_code FROM employee_dual_store_assignments a JOIN employee_dual_store_assignment_stores ast ON ast.assignment_id=a.id
       WHERE ast.store_id=s.id AND a.voided_at IS NULL AND to_char(a.start_date,'YYYY-MM')<=p_month AND (a.end_date IS NULL OR to_char(a.end_date,'YYYY-MM')>=p_month)
        AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(a.employee_code)))
     ) x WHERE x.code IS NOT NULL;
     applied:=jsonb_build_object('updated',0,'created',0,'removed',0,'recheck',0,'adjusted',0,'employees',0);
     FOREACH c IN ARRAY codes LOOP
      r:=workspace_roster_recompute(p_actor,c,p_month,p_month,s.id,true,false,'recompute',NULL,'全門市初始化');
      applied:=jsonb_build_object('updated',(applied->>'updated')::int+(r->>'updated')::int,'created',(applied->>'created')::int+(r->>'created')::int,
        'removed',(applied->>'removed')::int+(r->>'removed')::int,'recheck',(applied->>'recheck')::int+(r->>'recheck')::int,
        'adjusted',(applied->>'adjusted')::int+(r->>'adjusted')::int,'employees',(applied->>'employees')::int+1);
     END LOOP;
    END IF;
    SELECT count(*) INTO final_cnt FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month;
    IF cls='create' THEN created_n:=final_cnt; ELSIF cls='fill' THEN filled_n:=greatest(final_cnt-n_exist,0); ELSE created_n:=final_cnt; END IF;
    IF final_cnt=0 AND placeholder THEN
     DELETE FROM monthly_store_summary WHERE store_id=s.id AND year_month=p_month AND total_employees=0 AND store_status='pending';
    END IF;
    IF final_cnt>0 THEN
     INSERT INTO monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status)
     VALUES(p_month,s.id,final_cnt,0,'pending')
     ON CONFLICT(year_month,store_id) DO UPDATE SET total_employees=EXCLUDED.total_employees,updated_at=now();
    END IF;
    IF cls='manual' OR (cls='fill' AND n_prev=0) THEN
     -- 需人工：主檔在這家店在職、但本月名單沒有的人
     SELECT coalesce(jsonb_agg(jsonb_build_object('code',e.employee_code,'name',e.employee_name,'note','新開門市或上月無名單，請人工確認是否列入本月名單') ORDER BY e.employee_code),'[]'::jsonb) INTO manual
     FROM store_employees e WHERE e.store_id=s.id AND e.is_active
      AND NOT EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND upper(btrim(m.employee_code))=upper(btrim(e.employee_code)));
    END IF;
   END IF;

   -- 提醒清單（依結果名單與異動資料；唯讀）
   rem:=jsonb_build_object(
    'pending_transfers',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',t.employee_code,'name',t.employee_name,'effective_date',coalesce(t.effective_date,t.requested_date),'direction',CASE WHEN t.from_store_id=s.id THEN 'out' ELSE 'in' END)),'[]'::jsonb)
      FROM store_transfer_requests t WHERE t.status='pending' AND (t.from_store_id=s.id OR t.to_store_id=s.id)),
    'dual_conflict',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name,'note',
        CASE WHEN m.monthly_status='dual_store_manager' THEN '擔任雙店長'
          WHEN o.n>1 AND (SELECT count(DISTINCT x.store_id) FROM monthly_staff_status x WHERE x.year_month=prev_ym AND x.employee_code=m.employee_code AND x.monthly_status='cross_store_support')>1 THEN '跨店支援兩店天數相同，請總部確認主店'
          WHEN o.n>1 THEN '同月在多家門市有列（卡班）' ELSE '標示雙職' END)),'[]'::jsonb)
      FROM monthly_staff_status m LEFT JOIN LATERAL(SELECT count(DISTINCT x.store_id) n FROM monthly_staff_status x WHERE x.year_month=p_month AND x.employee_code=m.employee_code) o ON true
      WHERE m.store_id=s.id AND m.year_month=p_month AND (m.is_dual_position OR o.n>1)),
    'acting_and_manager',(SELECT CASE WHEN EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.position='店長' AND m.monthly_status NOT IN('resigned','transferred_out','leave_of_absence'))
        AND EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.is_acting_manager AND m.monthly_status NOT IN('resigned','transferred_out','leave_of_absence'))
       THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name,'note',CASE WHEN m.is_acting_manager THEN '代理店長' ELSE '店長' END)),'[]'::jsonb)
         FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND (m.position='店長' OR m.is_acting_manager) AND m.monthly_status NOT IN('resigned','transferred_out','leave_of_absence'))
       ELSE '[]'::jsonb END),
    'pharmacist_mismatch',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name,'note','職位「'||m.position||'」與藥師標記'||CASE WHEN m.is_pharmacist THEN '（是藥師）' ELSE '（非藥師）' END||'不一致')),'[]'::jsonb)
      FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND ((m.position LIKE '%藥師%' AND NOT coalesce(m.is_pharmacist,false)) OR (m.position='兼職助理' AND m.is_pharmacist))),
    'manually_added',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name)),'[]'::jsonb)
      FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.is_manually_added),
    'on_leave',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',x.code,'name',x.name,'note',x.note)),'[]'::jsonb) FROM (
      SELECT m.employee_code code,m.employee_name name,'本月名單為留停' note FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.monthly_status='leave_of_absence'
      UNION SELECT p.employee_code,p.employee_name,'上月為留停' FROM monthly_staff_status p WHERE p.store_id=base_store AND p.year_month=prev_ym AND p.monthly_status='leave_of_absence'
       AND NOT EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.employee_code=p.employee_code AND m.monthly_status='leave_of_absence')) x));
   sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class',cls,'source',src_kind,'source_store_id',CASE WHEN src_kind='source_store' THEN base_store END,
     'based_on_unconfirmed_prev',coalesce(prev_unconfirmed,false),'existing_rows',n_exist,'copied',copied,'final_rows',final_cnt,'created',created_n,'filled',filled_n,
     'skip_reason',skip_reason,'missing',missing,'manual',manual,'apply',applied,'reminders',rem,'error',NULL);
   IF p_dry_run THEN RAISE EXCEPTION 'dry run rollback' USING ERRCODE='DR001'; END IF;
  EXCEPTION
   WHEN SQLSTATE 'DR001' THEN NULL;
   WHEN OTHERS THEN
    sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class','error','error',SQLERRM);
  END;
  stores_out:=stores_out||sr;
 END LOOP;

 -- 停用門市本月仍有離職或調出：只列報告
 SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',st.id,'store_code',st.store_code,'store_name',st.store_name,'movements',x.mv)),'[]'::jsonb) INTO inactive_out
 FROM stores st JOIN LATERAL(SELECT jsonb_agg(jsonb_build_object('code',h.employee_code,'name',h.employee_name,'type',h.movement_type,'date',h.movement_date)) mv
   FROM employee_movement_history h WHERE h.movement_date BETWEEN mfirst AND mlast
    AND ((h.movement_type='resignation' AND h.store_id=st.id) OR (h.movement_type='store_transfer' AND h.old_value=st.store_name))) x ON x.mv IS NOT NULL
 WHERE NOT st.is_active AND st.store_code<>'0000' AND (p_store IS NULL OR st.id=p_store);

 SELECT count(*) FILTER(WHERE e->>'class'='create'),count(*) FILTER(WHERE e->>'class'='fill'),count(*) FILTER(WHERE e->>'class'='skip_locked'),
  count(*) FILTER(WHERE e->>'class'='manual'),count(*) FILTER(WHERE e->>'class'='error'),
  coalesce(sum((e->>'created')::int),0),coalesce(sum((e->>'filled')::int),0),count(*),
  coalesce(sum((SELECT sum(jsonb_array_length(v)) FROM jsonb_each(e->'reminders') k(key,v) WHERE jsonb_typeof(v)='array')),0)
 INTO n_create,n_fill,n_skip,n_manual,n_err,rows_new,sm_total,created_n,rem_total
 FROM jsonb_array_elements(stores_out) e;
 -- 上面為了一次聚合借用變數：rows_new=新建列數、sm_total=補人列數、created_n=門市數
 -- 補丁 168：名冊建好後把主檔職位對齊基準日 D（冪等；D 要「所有營業門市都建了」才會前進）。失敗只記警告，不使初始化失敗。
 IF NOT p_dry_run THEN
  BEGIN msync:=workspace_employee_master_position_sync_all();
  EXCEPTION WHEN OTHERS THEN warn:=warn||to_jsonb('主檔職位同步失敗：'||SQLERRM); END;
 END IF;
 r:=jsonb_build_object('mode','init','month',p_month,'dry_run',p_dry_run,'trigger',p_trigger,'run_id',NULL,'started_at',started,'finished_at',clock_timestamp(),
  'now_taipei',to_char(p_now AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD HH24:MI:SS'),
  'summary',jsonb_build_object('stores_total',created_n,'create',n_create,'fill',n_fill,'skip_locked',n_skip,'manual',n_manual,'errors',n_err,
    'rows_created',rows_new,'rows_filled',sm_total,'reminders_total',rem_total,'warnings',warn,'promotions',promo,'master_position_sync',msync),
  'stores',stores_out,'inactive_stores',inactive_out);
 IF NOT p_dry_run THEN
  INSERT INTO monthly_init_runs(actor,year_month,mode,trigger,dry_run,started_at,finished_at,result,summary)
  VALUES(p_actor,p_month,'init',p_trigger,false,started,clock_timestamp(),r,r->'summary') RETURNING id INTO run_id;
  r:=jsonb_set(r,'{run_id}',to_jsonb(run_id));
 END IF;
 RETURN r;
END;$function$;

CREATE OR REPLACE FUNCTION public.workspace_roster_recompute(p_actor uuid, p_code text, p_from_month text, p_to_month text DEFAULT NULL::text, p_only_store uuid DEFAULT NULL::uuid, p_log boolean DEFAULT true, p_apply_locked boolean DEFAULT false, p_move_type text DEFAULT 'sync'::text, p_source_id text DEFAULT NULL::text, p_label text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 ev record; tgt record; rw monthly_staff_status%rowtype; master store_employees%rowtype; win record;
 segs jsonb:='[]'::jsonb; marks jsonb:='[]'::jsonb; tins jsonb:='[]'::jsonb;
 state text:='unknown'; kind text; cur_store uuid; cur_from date; cur_ot text; cur_od date; from_id uuid;
 mfirst date; mlast date; dim integer; ym text; days numeric; present boolean; has_closed boolean; locked boolean; has_place boolean;
 e_kind text; e_date date; c_pos text; c_level text;
 d_status text; d_reason text; d_notes text; d_days numeric; d_pos text; d_level text; d_acting boolean; d_pharm boolean;
 d_type text; d_start date; d_hint text; has_acting boolean; has_onb boolean; fkpt boolean; onb_ph boolean;
 nd_status text; nd_reason text; nd_notes text; nd_days numeric; nd_pos text; nd_level text; nd_acting boolean; nd_pharm boolean; nd_hint text;
 diffs jsonb; fld text; ov text; nv text; sig boolean; label text; reason text;
 res_updated integer:=0; res_created integer:=0; res_removed integer:=0; res_rechecks integer:=0; res_adjust integer:=0;
 changed integer; ename text;
 dual_state text; dual_role text; dual_aid uuid; dual_start date; nd_dual boolean; nd_evd date; ins_dual boolean; keep_full boolean; rw_dualish boolean; has_dual boolean; dual_void boolean; dual_off boolean; d_dual_reason text; offs jsonb:='[]'::jsonb;
BEGIN
 IF p_code IS NULL OR p_from_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 LOCK TABLE monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 reason:='movement:'||coalesce(p_move_type,'sync');
 label:=coalesce(p_label,'異動');
 -- 1) 依異動時間軸建立「在哪家店、哪幾天」的區段（離職當天算上班，留停前一天為最後工作日，調店／復職含當天）。
 FOR ev IN SELECT h.id,h.movement_type mt,h.movement_date d,h.store_id,h.old_value,h.new_value FROM employee_movement_history h WHERE h.employee_code=p_code ORDER BY h.movement_date,h.created_at,h.id LOOP
  kind:=CASE WHEN ev.mt='promotion' AND ev.new_value='代理店長' THEN 'acting_manager' ELSE ev.mt END;
  IF kind='onboarding' THEN
   offs:=offs||jsonb_build_object('d',ev.d,'k','on');
   IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d-1,'ot',cur_ot,'od',cur_od,'ct','rehire','cd',ev.d); END IF;
   cur_store:=ev.store_id;cur_from:=ev.d;cur_ot:='onboarding';cur_od:=ev.d;state:='on';
  ELSIF kind='resignation' THEN
   offs:=offs||jsonb_build_object('d',ev.d,'k','off');
   IF state='unknown' AND ev.store_id IS NOT NULL THEN cur_store:=ev.store_id;cur_from:=NULL;cur_ot:=NULL;cur_od:=NULL; END IF;
   IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d,'ot',cur_ot,'od',cur_od,'ct','resigned','cd',ev.d); END IF;
   cur_store:=NULL;state:='off';
  ELSIF kind='leave_without_pay' THEN
   offs:=offs||jsonb_build_object('d',ev.d,'k','off');
   IF state='unknown' AND ev.store_id IS NOT NULL THEN cur_store:=ev.store_id;cur_from:=NULL;cur_ot:=NULL;cur_od:=NULL; END IF;
   IF cur_store IS NOT NULL THEN
    segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d-1,'ot',cur_ot,'od',cur_od,'ct','leave','cd',ev.d);
    marks:=marks||jsonb_build_object('store',cur_store,'d',ev.d);
   END IF;
   cur_store:=NULL;state:='off';
  ELSIF kind='return_to_work' THEN
   offs:=offs||jsonb_build_object('d',ev.d,'k','on');
   IF NOT (state='on' AND cur_store IS NOT NULL AND cur_store=ev.store_id) THEN
    IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d-1,'ot',cur_ot,'od',cur_od,'ct','return_move','cd',ev.d); END IF;
    cur_store:=ev.store_id;cur_from:=ev.d;cur_ot:='return';cur_od:=ev.d;
   END IF;
   state:='on';
  ELSIF kind='store_transfer' THEN
   IF state='unknown' THEN
    from_id:=NULL;
    SELECT id INTO from_id FROM stores WHERE store_name=ev.old_value AND (SELECT count(*) FROM stores WHERE store_name=ev.old_value)=1;
    IF from_id IS NOT NULL THEN cur_store:=from_id;cur_from:=NULL;cur_ot:=NULL;cur_od:=NULL; END IF;
   END IF;
   IF state<>'off' AND (cur_store IS NULL OR cur_store<>ev.store_id) THEN
    IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d-1,'ot',cur_ot,'od',cur_od,'ct','transfer_out','cd',ev.d,'cn',ev.new_value); END IF;
    cur_store:=ev.store_id;cur_from:=ev.d;cur_ot:='transfer_in';cur_od:=ev.d;state:='on';
    tins:=tins||jsonb_build_object('store',ev.store_id,'d',ev.d,'src',ev.old_value);
   END IF;
  ELSIF kind IN('dual_store_assign','dual_store_end') THEN NULL; -- 雙店長異動不改變「在哪家店上班」的時間軸，名單效果由下方 dual_state 處理
  ELSE
   IF state='unknown' AND ev.store_id IS NOT NULL THEN cur_store:=ev.store_id;cur_from:=NULL;cur_ot:=NULL;cur_od:=NULL;state:='on'; END IF;
  END IF;
 END LOOP;
 IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',NULL,'ot',cur_ot,'od',cur_od); END IF;
 -- 補丁 188：4 張暫存表整個交易只建一次、清空重用（每人 DROP＋CREATE 的鎖會累積到交易結束，全門市執行會 out of shared memory）。
 -- 子交易復原時表會跟著消失，所以每次都要 IF NOT EXISTS。用 TRUNCATE 清空：不會多拿鎖，也不受 safeupdate 限制。
 CREATE TEMP TABLE IF NOT EXISTS wr_seg(store uuid,f date,t date,ot text,od date,ct text,cd date,cn text) ON COMMIT DROP;
 CREATE TEMP TABLE IF NOT EXISTS wr_mark(store uuid,d date) ON COMMIT DROP;
 CREATE TEMP TABLE IF NOT EXISTS wr_tin(store uuid,d date,src text) ON COMMIT DROP;
 CREATE TEMP TABLE IF NOT EXISTS wr_off(f date,t date) ON COMMIT DROP;
 TRUNCATE pg_temp.wr_seg,pg_temp.wr_mark,pg_temp.wr_tin,pg_temp.wr_off;
 INSERT INTO pg_temp.wr_seg SELECT (e->>'store')::uuid store,(e->>'f')::date f,(e->>'t')::date t,e->>'ot' ot,(e->>'od')::date od,e->>'ct' ct,(e->>'cd')::date cd,e->>'cn' cn FROM jsonb_array_elements(segs) e;
 INSERT INTO pg_temp.wr_mark SELECT (e->>'store')::uuid store,(e->>'d')::date d FROM jsonb_array_elements(marks) e;
 INSERT INTO pg_temp.wr_tin SELECT (e->>'store')::uuid store,(e->>'d')::date d,e->>'src' src FROM jsonb_array_elements(tins) e;
 -- 離開區間：離職或留停事件日起，到下一筆入職／復職的前一天（沒有下一筆則到永遠）；與 wr_seg、wr_mark 同風格，不是單一終態日期。
 INSERT INTO pg_temp.wr_off SELECT (o.e->>'d')::date f,(SELECT min((p.e->>'d')::date)-1 FROM jsonb_array_elements(offs) WITH ORDINALITY p(e,i) WHERE p.i>o.i AND p.e->>'k'='on') t FROM jsonb_array_elements(offs) WITH ORDINALITY o(e,i) WHERE o.e->>'k'='off';

 fkpt:=p_code LIKE 'FKPT%';
 SELECT EXISTS(SELECT 1 FROM wr_seg WHERE ot IS NOT NULL OR ct IS NOT NULL) INTO has_place;
 SELECT EXISTS(SELECT 1 FROM employee_movement_history WHERE employee_code=p_code AND (movement_type='acting_manager' OR (movement_type='promotion' AND new_value='代理店長'))) INTO has_acting;
 SELECT EXISTS(SELECT 1 FROM employee_movement_history WHERE employee_code=p_code AND movement_type='onboarding') INTO has_onb;
 SELECT employee_name INTO ename FROM employee_movement_history WHERE employee_code=p_code ORDER BY movement_date DESC,created_at DESC LIMIT 1;
 SELECT EXISTS(SELECT 1 FROM employee_dual_store_assignments WHERE employee_code=upper(btrim(p_code))) INTO has_dual;

 -- 2) 逐一處理（門市, 月份）。
 FOR tgt IN
  WITH init AS (
   SELECT DISTINCT store_id,year_month FROM monthly_staff_status WHERE year_month>=p_from_month
   UNION SELECT store_id,year_month FROM monthly_store_summary WHERE year_month>=p_from_month),
  cand AS (
   SELECT store_id,year_month::text year_month FROM monthly_staff_status WHERE employee_code=p_code AND year_month>=p_from_month
   UNION SELECT i.store_id,i.year_month::text FROM init i JOIN wr_seg s ON s.store=i.store_id AND s.ot IS NOT NULL
     AND (s.od IS NULL OR to_char(s.od,'YYYY-MM')<=i.year_month) AND (s.t IS NULL OR to_char(s.t,'YYYY-MM')>=i.year_month)
   UNION SELECT i.store_id,i.year_month::text FROM init i JOIN wr_mark k ON k.store=i.store_id AND to_char(k.d,'YYYY-MM')=i.year_month
   UNION SELECT i.store_id,i.year_month::text FROM (SELECT ast.store_id,to_char(a.start_date,'YYYY-MM') sm FROM employee_dual_store_assignments a JOIN employee_dual_store_assignment_stores ast ON ast.assignment_id=a.id WHERE has_dual AND a.employee_code=upper(btrim(p_code))) ds JOIN init i ON i.store_id=ds.store_id AND i.year_month>=ds.sm)
  SELECT store_id sid,year_month ym FROM cand WHERE (p_to_month IS NULL OR year_month<=p_to_month) AND (p_only_store IS NULL OR store_id=p_only_store)
    -- 補丁 188：只處理已初始化的（門市, 月份）；2026-11（含）以前一律視為已初始化。
    AND (year_month<='2026-11' OR EXISTS(SELECT 1 FROM monthly_store_initializations mi WHERE mi.store_id=cand.store_id AND mi.year_month=cand.year_month))
  ORDER BY year_month,store_id
 LOOP
  ym:=tgt.ym;mfirst:=(ym||'-01')::date;mlast:=(mfirst+interval '1 month - 1 day')::date;dim:=extract(day FROM mlast);
  SELECT coalesce(sum(greatest(0,least(coalesce(s.t,mlast),mlast)-greatest(coalesce(s.f,mfirst),mfirst)+1)),0) INTO days FROM wr_seg s WHERE s.store=tgt.sid;
  -- 留停起始月：留停日是 1 號（前一天就是上個月）→ 當月沒有上班日，不列名冊；月中留停仍列、天數＝留停日前一天的日數。
  SELECT EXISTS(SELECT 1 FROM wr_mark k WHERE k.store=tgt.sid AND to_char(k.d,'YYYY-MM')=ym AND extract(day FROM k.d)<>1) INTO present;
  present:=present OR days>0;
  -- 雙店長：本店此月的狀態與角色；離職／留停期間（該月 1 號落在離開區間內）不套用，月中離開的月份仍算在職（與留停 1 號規則一致）。
  dual_state:=NULL;dual_role:=NULL;dual_aid:=NULL;dual_start:=NULL;dual_void:=false;dual_off:=false;
  IF has_dual THEN
   SELECT i.state,i.role,i.assignment_id INTO dual_state,dual_role,dual_aid FROM workspace_dual_info(p_code,tgt.sid,ym) i;
   IF dual_state IS NULL THEN
    -- 作廢（X4）：本店此月原本在一段後來被作廢的雙店長段內，且沒有其他有效的段；當時依該段建立或改成雙店長的列要還原（見 2a、2d）。
    SELECT ast.role INTO dual_role FROM employee_dual_store_assignments a JOIN employee_dual_store_assignment_stores ast ON ast.assignment_id=a.id WHERE a.employee_code=upper(btrim(p_code)) AND a.voided_at IS NOT NULL AND ast.store_id=tgt.sid AND to_char(a.start_date,'YYYY-MM')<=ym ORDER BY a.start_date DESC,a.created_at DESC LIMIT 1;
    dual_void:=FOUND;
   ELSIF EXISTS(SELECT 1 FROM wr_off o WHERE o.f<=mfirst AND (o.t IS NULL OR o.t>=mfirst)) THEN dual_state:=NULL;dual_aid:=NULL;dual_off:=true; END IF;
   IF dual_aid IS NOT NULL THEN SELECT a.start_date INTO dual_start FROM employee_dual_store_assignments a WHERE a.id=dual_aid; END IF;
  END IF;
  -- 留任店（ended_keep）只在本店還沒被調出時才維持在名單內；已調出（上班區段已結束於本月以前）就走 2a 移出，避免殘留草稿列。
  present:=present OR coalesce(dual_state='active' OR (dual_state='ended_keep' AND NOT EXISTS(SELECT 1 FROM wr_seg s WHERE s.store=tgt.sid AND s.t IS NOT NULL AND s.t<mfirst)),false);
  d_dual_reason:=CASE WHEN dual_role='acting_manager' THEN '代理店長-雙' ELSE '店長-雙' END;
  SELECT EXISTS(SELECT 1 FROM wr_seg s WHERE s.store=tgt.sid AND s.t IS NOT NULL AND s.t<mfirst) INTO has_closed;
  rw:=NULL;
  SELECT * INTO rw FROM monthly_staff_status WHERE employee_code=p_code AND store_id=tgt.sid AND year_month=ym ORDER BY created_at,id LIMIT 1;
  rw_dualish:=coalesce(rw.id IS NOT NULL AND (rw.monthly_status='dual_store_manager' OR coalesce(rw.is_dual_position,false) OR coalesce(rw.partial_month_reason,'') IN('店長-雙','代理店長-雙')),false);
  locked:=workspace_staff_month_locked(tgt.sid,ym,rw.status);
  master:=NULL;
  SELECT * INTO master FROM store_employees WHERE employee_code=p_code AND store_id=tgt.sid ORDER BY is_active DESC,last_movement_date DESC NULLS LAST LIMIT 1;
  IF master.id IS NULL THEN SELECT * INTO master FROM store_employees WHERE employee_code=p_code ORDER BY is_active DESC,last_movement_date DESC NULLS LAST LIMIT 1; END IF;

  -- 2a) 這家店此月份已不應列名冊（留停期間、離職後、調出後）。
  IF NOT present THEN
   -- 取消雙店長後的非留任門市（X7）：該列只要有雙店長特徵，即使是手動新增也一併移出。
   IF rw.id IS NOT NULL AND (((has_closed OR has_place) AND NOT coalesce(rw.is_manually_added,false)) OR ((dual_state='ended_drop' OR ((dual_void OR dual_off) AND NOT coalesce(rw.is_manually_added,false))) AND rw_dualish)) THEN
    IF locked AND NOT p_apply_locked THEN
     PERFORM workspace_monthly_recheck_add(p_actor,p_code,coalesce(ename,rw.employee_name),tgt.sid,ym,rw.id,'roster_row','列入名冊','應移出名冊',reason,label||'：此月份依異動不應列名冊，但已送審或已確認未更動','movement',p_source_id);
     res_rechecks:=res_rechecks+1;
    ELSE
     IF p_log THEN
      INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_id,movement_label,created_by)
      VALUES(tgt.sid,ym,p_code,coalesce(ename,rw.employee_name),rw.id,'roster_row','列入名冊','已移出名冊',p_source_id,label,p_actor);
      res_adjust:=res_adjust+1;
     END IF;
     DELETE FROM monthly_staff_status WHERE employee_code=p_code AND store_id=tgt.sid AND year_month=ym;
     UPDATE monthly_staff_recheck SET status='resolved',resolved_by=p_actor,resolved_at=now(),updated_at=now() WHERE employee_code=p_code AND store_id=tgt.sid AND year_month=ym AND source_type='movement' AND status='pending';
     res_removed:=res_removed+1;
    END IF;
   END IF;
   CONTINUE;
  END IF;

  -- 2b) 期望值。
  e_kind:=NULL;e_date:=NULL;
  SELECT x.k,x.d INTO e_kind,e_date FROM (
   SELECT 'new_hire' k,s.od d,1 pr FROM wr_seg s WHERE s.store=tgt.sid AND s.ot='onboarding' AND to_char(s.od,'YYYY-MM')=ym
   UNION ALL SELECT 'return',s.od,1 FROM wr_seg s WHERE s.store=tgt.sid AND s.ot='return' AND to_char(s.od,'YYYY-MM')=ym
   UNION ALL SELECT 'transfer_in',s.od,1 FROM wr_seg s WHERE s.store=tgt.sid AND s.ot='transfer_in' AND to_char(s.od,'YYYY-MM')=ym
   UNION ALL SELECT s.ct,s.cd,2 FROM wr_seg s WHERE s.store=tgt.sid AND s.ct IN('resigned','leave','transfer_out') AND to_char(s.cd,'YYYY-MM')=ym
  ) x ORDER BY x.d DESC,x.pr DESC LIMIT 1;
  d_hint:=NULL;d_status:=NULL;d_reason:=NULL;d_notes:=NULL;
  IF e_kind='new_hire' THEN d_status:='new_hire';d_notes:=to_char(e_date,'MM/DD')||'到職';
  ELSIF e_kind='return' THEN d_status:='leave_return';d_reason:='復職';d_notes:=to_char(e_date,'MM/DD')||'復職';
  ELSIF e_kind='transfer_in' THEN d_status:='transferred_in';d_reason:='調入店';d_notes:=to_char(e_date,'MM/DD')||'自'||coalesce((SELECT t.src FROM wr_tin t WHERE t.store=tgt.sid AND t.d=e_date LIMIT 1),'')||'調入';d_hint:='請填寫本店實際時數';
  ELSIF e_kind='resigned' THEN d_status:='resigned';d_reason:='離職';d_notes:=to_char(e_date,'MM/DD')||'離職';
  ELSIF e_kind='leave' THEN d_status:='leave_of_absence';d_reason:='留職停薪';d_notes:=to_char(e_date,'MM/DD')||'留職停薪';
  ELSIF e_kind='transfer_out' THEN d_status:='transferred_out';d_reason:='調出店';d_notes:=to_char(e_date,'MM/DD')||'調出至'||coalesce((SELECT s.cn FROM wr_seg s WHERE s.store=tgt.sid AND s.ct='transfer_out' AND s.cd=e_date LIMIT 1),'');d_hint:='請填寫本店實際時數'; END IF;
  d_days:=NULL;
  IF e_kind IS NOT NULL THEN d_days:=CASE WHEN e_kind='new_hire' AND (fkpt OR coalesce(rw.employment_type,master.employment_type)='part_time') THEN NULL ELSE days END; END IF;
  -- 職位（A.6 升職日所在月份起整月）、階段、代理、藥師
  SELECT * INTO win FROM workspace_effective_promotion(p_code,mlast);
  d_pos:=NULL;d_level:=NULL;
  IF win.pos IS NOT NULL THEN d_pos:=win.pos;d_level:=CASE WHEN win.pos IN('新人','行政') THEN win.lvl END;
  ELSIF e_kind='new_hire' THEN
   onb_ph:=NULL;SELECT onboarding_is_pharmacist INTO onb_ph FROM employee_movement_history WHERE employee_code=p_code AND movement_type='onboarding' AND movement_date=e_date ORDER BY created_at DESC,id DESC LIMIT 1;
   d_pos:=CASE WHEN fkpt THEN CASE WHEN coalesce(onb_ph,false) THEN '兼職藥師' ELSE '兼職助理' END ELSE '新人' END;
   d_level:=CASE WHEN fkpt THEN NULL ELSE '未過階新人' END;
  END IF;
  -- 新建列的預設職位／階段：沒有升職紀錄時，不論月份都依該月以前最近一次入職推導（兼職依是否藥師，其餘新人＋未過階新人）。
  c_pos:=d_pos;c_level:=d_level;
  IF c_pos IS NULL AND has_onb THEN
   onb_ph:=NULL;
   SELECT onboarding_is_pharmacist INTO onb_ph FROM employee_movement_history WHERE employee_code=p_code AND movement_type='onboarding' AND movement_date<=mlast ORDER BY movement_date DESC,created_at DESC,id DESC LIMIT 1;
   IF FOUND THEN
    c_pos:=CASE WHEN fkpt THEN CASE WHEN coalesce(onb_ph,false) THEN '兼職藥師' ELSE '兼職助理' END ELSE '新人' END;
    c_level:=CASE WHEN fkpt THEN NULL ELSE '未過階新人' END;
   END IF;
  END IF;
  d_acting:=NULL;
  -- H.5：代理店長註記在升職為店長、調店、離職、留停時自動結束（結束日＝該異動生效日，該月起名冊不標代理）。
  -- 同一天、較晚登記的代理異動（例如調店後在新店代理）不會被同日的調店結束；代理註記只標在登記代理的那家店。
  IF has_acting THEN d_acting:=EXISTS(SELECT 1 FROM employee_movement_history a WHERE a.employee_code=p_code
    AND (a.movement_type='acting_manager' OR (a.movement_type='promotion' AND a.new_value='代理店長')) AND to_char(a.movement_date,'YYYY-MM')<=ym
    AND (a.store_id IS NULL OR a.store_id=tgt.sid)
    AND NOT EXISTS(SELECT 1 FROM employee_movement_history e WHERE e.employee_code=p_code AND workspace_acting_end_event(e.movement_type,e.new_value)
      AND (e.movement_date,e.created_at,e.id)>(a.movement_date,a.created_at,a.id) AND to_char(e.movement_date,'YYYY-MM')<=ym)); END IF;
  d_pharm:=NULL;
  IF has_onb THEN SELECT onboarding_is_pharmacist INTO d_pharm FROM employee_movement_history WHERE employee_code=p_code AND movement_type='onboarding' AND onboarding_is_pharmacist IS NOT NULL AND to_char(movement_date,'YYYY-MM')<=ym ORDER BY movement_date DESC,created_at DESC LIMIT 1; END IF;
  d_type:=NULL;d_start:=NULL;
  IF e_kind='new_hire' THEN d_type:=CASE WHEN fkpt THEN 'part_time' ELSE 'full_time' END;d_start:=e_date; END IF;
  -- 雙店長套用到名冊列：同月同店若有離職、留停、調出事件，以事件為準；入職、復職、調入只覆蓋天數與備註，狀態與原因仍是雙店長。
  ins_dual:=coalesce(dual_state='active' AND (e_kind IS NULL OR e_kind IN('new_hire','return','transfer_in')),false);

  IF rw.id IS NULL THEN
   -- 2c) 新增名冊列：只有明確的起點（入職、復職、調入）才補列；其他情況不憑空新增。
   IF NOT EXISTS(SELECT 1 FROM wr_seg s WHERE s.store=tgt.sid AND s.ot IS NOT NULL AND (s.t IS NULL OR s.t>=mfirst) AND s.od<=mlast) AND dual_state IS DISTINCT FROM 'active' THEN CONTINUE; END IF;
   IF locked AND NOT p_apply_locked THEN
    PERFORM workspace_monthly_recheck_add(p_actor,p_code,ename,tgt.sid,ym,NULL,'roster_row','未列名冊','應列入名冊',reason,label||'：此月份依異動應列入名冊，但已送審或已確認未更動','movement',p_source_id);
    res_rechecks:=res_rechecks+1;CONTINUE;
   END IF;
   INSERT INTO monthly_staff_status(year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,start_date,monthly_status,work_days,total_days_in_month,work_hours,is_dual_position,has_manager_bonus,is_supervisor_rotation,is_acting_manager,newbie_level,partial_month_reason,partial_month_notes,is_manually_added,status,movement_hint,partial_month_event_date)
   VALUES(ym,tgt.sid,master.user_id,p_code,coalesce(ename,master.employee_name,''),coalesce(c_pos,master.current_position,master.position,'新人'),
    coalesce(d_type,master.employment_type,CASE WHEN fkpt THEN 'part_time' ELSE 'full_time' END),coalesce(d_pharm,master.is_pharmacist,false),coalesce(d_start,master.start_date),
    CASE WHEN ins_dual THEN 'dual_store_manager' ELSE coalesce(d_status,'full_month') END,
    CASE WHEN e_kind IS NOT NULL THEN d_days WHEN coalesce(d_type,master.employment_type,CASE WHEN fkpt THEN 'part_time' END)='part_time' THEN NULL WHEN ins_dual AND days=0 THEN dim ELSE days END,dim,
    CASE WHEN coalesce(d_type,master.employment_type,CASE WHEN fkpt THEN 'part_time' END)='part_time' THEN 0 END,coalesce(dual_state='active',false),false,false,(coalesce(ins_dual AND dual_role='acting_manager',false) OR coalesce(d_acting,false)),c_level,
    CASE WHEN ins_dual THEN d_dual_reason ELSE d_reason END,CASE WHEN ins_dual AND e_kind IS NULL THEN to_char(dual_start,'MM/DD')||'擔任雙店長' ELSE d_notes END,false,'draft',
    CASE WHEN ins_dual AND d_hint IS NULL AND to_char(dual_start,'YYYY-MM')=ym THEN '請填寫本店實際時數' ELSE d_hint END,
    CASE WHEN ins_dual THEN CASE WHEN to_char(dual_start,'YYYY-MM')=ym THEN dual_start END WHEN d_reason IS NOT NULL THEN e_date END);
   res_created:=res_created+1;
   CONTINUE;
  END IF;

  -- 2d) 既有列：比對追蹤欄位。
  sig:=has_place AND (coalesce(rw.partial_month_reason,'') IN('離職','留職停薪','復職','調出店','調入店') OR rw.monthly_status IN('new_hire','resigned','transferred_in','transferred_out','leave_of_absence','leave_return')
   OR coalesce(rw.partial_month_notes,'') ~ '\d\d/\d\d(到職|離職|留職停薪|復職)$|調出至|調入$');
  nd_status:=rw.monthly_status;nd_reason:=rw.partial_month_reason;nd_notes:=rw.partial_month_notes;nd_days:=rw.work_days;nd_evd:=rw.partial_month_event_date;nd_dual:=rw.is_dual_position;
  -- X3：事件月若這列天數滿月、狀態是整月在職（原因只是註記），重算不覆蓋狀態、原因與備註。
  keep_full:=coalesce(e_kind IS NOT NULL AND rw.monthly_status='full_month' AND days>=dim AND (rw.employment_type='part_time' OR coalesce(rw.work_days,0)>=dim),false);
  IF e_kind IS NOT NULL AND NOT keep_full THEN nd_status:=d_status;nd_reason:=d_reason;nd_notes:=d_notes;nd_days:=d_days;nd_evd:=CASE WHEN d_reason IS NOT NULL THEN e_date END;
  ELSIF e_kind IS NULL AND sig THEN nd_status:='full_month';nd_reason:=NULL;nd_notes:=NULL;nd_evd:=NULL;nd_days:=CASE WHEN rw.employment_type='part_time' THEN NULL ELSE dim END; END IF;
  nd_pos:=coalesce(d_pos,rw.position);nd_level:=CASE WHEN d_pos IS NOT NULL THEN d_level ELSE rw.newbie_level END;
  nd_acting:=coalesce(d_acting,rw.is_acting_manager);nd_pharm:=coalesce(d_pharm,rw.is_pharmacist);
  nd_hint:=CASE WHEN d_hint IS NOT NULL AND NOT keep_full THEN d_hint WHEN rw.movement_hint='請填寫本店實際時數' THEN NULL ELSE rw.movement_hint END;
  IF ins_dual THEN
   -- 擔任雙店長：本店此月狀態＝擔任雙店長、原因依角色、勾雙職務（代理店長角色同時勾代理）；天數不覆蓋（生效當月由店長填）。
   nd_status:='dual_store_manager';nd_reason:=d_dual_reason;nd_dual:=true;
   IF dual_role='acting_manager' THEN nd_acting:=true; END IF;
   nd_evd:=CASE WHEN to_char(dual_start,'YYYY-MM')=ym THEN dual_start ELSE nd_evd END;
   IF e_kind IS NULL AND to_char(dual_start,'YYYY-MM')=ym THEN
    IF nd_notes IS NULL THEN nd_notes:=to_char(dual_start,'MM/DD')||'擔任雙店長'; END IF;
    nd_hint:='請填寫本店實際時數';
   END IF;
  ELSIF rw_dualish AND (dual_void OR dual_off OR coalesce(dual_state IN('ended_keep','ended_drop'),false)) THEN
   -- 雙店長已取消（留任門市、或仍列名單的非留任門市）、被作廢、或本月 1 號起在離職／留停期間：沒有本月事件時改回整月、清原因與備註、取消雙職務；原本因雙店長角色標的代理一併取消（D6）。有本月事件時狀態以事件為準，只取消雙職務。
   IF e_kind IS NULL THEN
    nd_status:='full_month';nd_reason:=NULL;nd_notes:=NULL;nd_evd:=NULL;nd_dual:=false;
    nd_days:=CASE WHEN rw.employment_type='part_time' THEN NULL ELSE dim END;
    IF dual_role='acting_manager' THEN nd_acting:=coalesce(d_acting,false); END IF;
   ELSE nd_dual:=false; END IF;
  END IF;
  IF nd_reason IS NULL THEN nd_evd:=NULL; END IF;
  diffs:='[]'::jsonb;
  IF nd_pos IS DISTINCT FROM rw.position THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('position',rw.position,nd_pos)); END IF;
  IF nd_level IS DISTINCT FROM rw.newbie_level THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('newbie_level',rw.newbie_level,nd_level)); END IF;
  IF nd_acting IS DISTINCT FROM rw.is_acting_manager THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('is_acting_manager',rw.is_acting_manager::text,nd_acting::text)); END IF;
  IF nd_pharm IS DISTINCT FROM rw.is_pharmacist THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('is_pharmacist',rw.is_pharmacist::text,nd_pharm::text)); END IF;
  IF nd_status IS DISTINCT FROM rw.monthly_status THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('monthly_status',rw.monthly_status,nd_status)); END IF;
  IF nd_days IS DISTINCT FROM rw.work_days THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('work_days',rw.work_days::text,nd_days::text)); END IF;
  IF nd_reason IS DISTINCT FROM rw.partial_month_reason THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('partial_month_reason',rw.partial_month_reason,nd_reason)); END IF;
  IF nd_dual IS DISTINCT FROM rw.is_dual_position THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('is_dual_position',rw.is_dual_position::text,nd_dual::text)); END IF;

  IF locked AND NOT p_apply_locked THEN
   FOR fld,ov,nv IN SELECT x->>0,x->>1,x->>2 FROM jsonb_array_elements(diffs) x LOOP
    PERFORM workspace_monthly_recheck_add(p_actor,p_code,coalesce(ename,rw.employee_name),tgt.sid,ym,rw.id,fld,ov,nv,reason,label||'：此月份已送審或已確認，未更動','movement',p_source_id);
    res_rechecks:=res_rechecks+1;
   END LOOP;
   UPDATE monthly_staff_recheck SET status='resolved',resolved_by=p_actor,resolved_at=now(),updated_at=now()
   WHERE employee_code=p_code AND store_id=tgt.sid AND year_month=ym AND source_type='movement' AND status='pending' AND field<>'roster_row' AND NOT (field IN(SELECT x->>0 FROM jsonb_array_elements(diffs) x));
   CONTINUE;
  END IF;

  -- 草稿（或明確要求）：以異動為準覆蓋，並留下調整紀錄（A.3）。
  IF p_log THEN
   FOR fld,ov,nv IN SELECT x->>0,x->>1,x->>2 FROM jsonb_array_elements(diffs) x LOOP
    INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_id,movement_label,created_by)
    VALUES(tgt.sid,ym,p_code,coalesce(ename,rw.employee_name),rw.id,fld,ov,nv,p_source_id,label,p_actor);
    res_adjust:=res_adjust+1;
   END LOOP;
  END IF;
  UPDATE monthly_staff_status SET position=nd_pos,newbie_level=nd_level,is_acting_manager=nd_acting,is_pharmacist=nd_pharm,
   monthly_status=nd_status,work_days=nd_days,partial_month_reason=nd_reason,partial_month_notes=nd_notes,
   total_days_in_month=CASE WHEN e_kind IS NOT NULL OR sig THEN dim ELSE total_days_in_month END,
   employment_type=coalesce(d_type,employment_type),start_date=coalesce(d_start,start_date),
   is_manually_added=CASE WHEN e_kind IS NOT NULL AND NOT keep_full THEN false ELSE is_manually_added END,
   is_dual_position=nd_dual,partial_month_event_date=nd_evd,
   movement_hint=nd_hint,updated_at=now()
  WHERE id=rw.id AND (position IS DISTINCT FROM nd_pos OR newbie_level IS DISTINCT FROM nd_level OR is_acting_manager IS DISTINCT FROM nd_acting OR is_pharmacist IS DISTINCT FROM nd_pharm
    OR monthly_status IS DISTINCT FROM nd_status OR work_days IS DISTINCT FROM nd_days OR partial_month_reason IS DISTINCT FROM nd_reason OR partial_month_notes IS DISTINCT FROM nd_notes
    OR movement_hint IS DISTINCT FROM nd_hint OR employment_type IS DISTINCT FROM coalesce(d_type,employment_type) OR start_date IS DISTINCT FROM coalesce(d_start,start_date)
    OR is_dual_position IS DISTINCT FROM nd_dual OR partial_month_event_date IS DISTINCT FROM nd_evd
    OR (e_kind IS NOT NULL AND NOT keep_full AND is_manually_added) OR (e_kind IS NOT NULL OR sig) AND total_days_in_month IS DISTINCT FROM dim);
  GET DIAGNOSTICS changed=ROW_COUNT; res_updated:=res_updated+changed;
  UPDATE monthly_staff_recheck SET status='resolved',resolved_by=p_actor,resolved_at=now(),updated_at=now()
  WHERE employee_code=p_code AND store_id=tgt.sid AND year_month=ym AND source_type='movement' AND status='pending';
 END LOOP;
 RETURN jsonb_build_object('updated',res_updated,'created',res_created,'removed',res_removed,'recheck',res_rechecks,'adjusted',res_adjust);
END;$function$;

CREATE OR REPLACE FUNCTION public.workspace_add_monthly_employee(p_store uuid, p_month text, p_id uuid, p_employee jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare existing monthly_staff_status; result monthly_staff_status; start_day date; v_reason text; v_event date; v_notes text; v_pnotes text;
begin
  lock table monthly_store_summary in share row exclusive mode;
  lock table monthly_staff_status in share row exclusive mode;
  select * into existing from monthly_staff_status where id=p_id;
  if existing.id is not null then
    if existing.store_id<>p_store or existing.year_month<>p_month or not existing.is_manually_added or existing.employee_name<>p_employee->>'employee_name' or coalesce(existing.employee_code,'')<>coalesce(p_employee->>'employee_code','') then raise exception 'request changed'; end if;
    return to_jsonb(existing);
  end if;
  -- 補丁 188：名單未初始化不可手動新增（含系統管理員）。
  if not workspace_month_initialized(p_store,p_month) then raise exception 'WORKSPACE_NOT_INITIALIZED'; end if;
  if exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status ='confirmed') or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status ='confirmed') then raise exception 'month locked'; end if;
  if nullif(p_employee->>'employee_code','') is not null and exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and upper(employee_code)=upper(p_employee->>'employee_code')) then raise exception 'employee duplicated'; end if;
  -- 非整月原因：只收規則表內的 9 種（含跨店支援）；選了原因就必須有異動日期（X8），日期要落在該月份；說明開頭自動寫 MM/DD（已寫過就不重複）。
  v_reason := nullif(btrim(coalesce(p_employee->>'partial_month_reason','')),'');
  v_notes := nullif(btrim(coalesce(p_employee->>'notes','')),'');
  v_pnotes := nullif(btrim(coalesce(p_employee->>'partial_month_notes','')),'');
  v_event := null;
  if v_reason is not null then
    if v_reason <> all(array['入職','復職','調入店','調出店','離職','留職停薪','店長-雙','代理店長-雙','跨店支援']) then raise exception 'invalid reason'; end if;
    -- 跨店支援（2026-12-13 C2）：不要求也不存異動日期，說明不自動補 MM/DD；其他原因照舊必填。
    if v_reason <> '跨店支援' then
    if nullif(p_employee->>'partial_month_event_date','') is null then raise exception 'event date required'; end if;
    begin v_event := (p_employee->>'partial_month_event_date')::date; exception when others then raise exception 'invalid event date'; end;
    if to_char(v_event,'YYYY-MM') <> p_month then raise exception 'event date out of month'; end if;
    if v_notes is null then v_notes := to_char(v_event,'MM/DD');
    elsif left(v_notes,5) <> to_char(v_event,'MM/DD') then v_notes := to_char(v_event,'MM/DD')||' '||v_notes; end if;
    if v_pnotes is not null and left(v_pnotes,5) <> to_char(v_event,'MM/DD') then v_pnotes := to_char(v_event,'MM/DD')||' '||v_pnotes; end if;
    end if;
  end if;
  select start_date into start_day from store_employees where employee_code=p_employee->>'employee_code' order by (store_id=p_store) desc,start_date limit 1;
  insert into monthly_staff_status(id,year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,monthly_status,work_days,work_hours,total_days_in_month,notes,partial_month_reason,partial_month_notes,partial_month_event_date,status,is_manually_added,newbie_level,start_date,created_at,updated_at)
  values(p_id,p_month,p_store,null,nullif(p_employee->>'employee_code',''),p_employee->>'employee_name',p_employee->>'position',p_employee->>'employment_type',(p_employee->>'is_pharmacist')::boolean,p_employee->>'monthly_status',(p_employee->>'work_days')::numeric,(p_employee->>'work_hours')::numeric,extract(day from (to_date(p_month||'-01','YYYY-MM-DD')+interval '1 month - 1 day')),v_notes,v_reason,case when v_reason is null then null else v_pnotes end,v_event,(case when exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status='submitted') or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status='submitted') then 'submitted' else 'draft' end),true,nullif(p_employee->>'newbie_level',''),start_day,now(),now()) returning * into result;
  return to_jsonb(result);
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_save_monthly_summary(p_store uuid, p_month text, p_updates jsonb, p_version timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare before_row monthly_store_summary; k text; v jsonb;
begin
  lock table monthly_store_summary in share row exclusive mode;
  lock table monthly_staff_status in share row exclusive mode;
  -- 補丁 188：名單未初始化不可填寫門市月摘要。
  if not workspace_month_initialized(p_store,p_month) then raise exception 'WORKSPACE_NOT_INITIALIZED'; end if;
  select * into before_row from monthly_store_summary where store_id=p_store and year_month=p_month;
  if before_row.updated_at is distinct from p_version then raise exception 'data changed'; end if;
  if before_row.store_status ='confirmed' or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status ='confirmed') then raise exception 'month locked'; end if;
  if before_row.id is null then
    insert into monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status) values(p_month,p_store,0,0,'in_progress') returning * into before_row;
  end if;
  for k,v in select * from jsonb_each(p_updates) loop
    if not (k=any(array['total_staff_count','admin_staff_count','newbie_count','business_days','total_gross_profit','total_customer_count','prescription_addon_only_count','regular_prescription_count','chronic_prescription_count','support_to_other_stores_hours','support_from_other_stores_hours'])) or jsonb_typeof(v)<>'number' or v::text::numeric<0 then raise exception 'invalid field'; end if;
    execute format('update monthly_store_summary set %I=$1,updated_at=now() where id=$2',k) using v::text::numeric,before_row.id;
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_roster_preview_batch(p_actor uuid, p_month text, p_stores uuid[], p_seed jsonb DEFAULT NULL::jsonb, p_full_rows boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 mfirst date; mlast date; prev_first date; prev_ym text; now_main timestamptz;
 v_ids uuid[]; v_id uuid; v_cols text; v_excl text[]; v_seeded integer:=0;
 v_init jsonb:='[]'::jsonb; v_one jsonb; v_rows jsonb:='[]'::jsonb; v_prev jsonb:='[]'::jsonb; v_mov jsonb:='[]'::jsonb; v_full jsonb:=NULL;
 v_pre jsonb:='[]'::jsonb; v_xs jsonb:='{}'::jsonb; v_codes text[]; v_stores jsonb;
BEGIN
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID:MONTH'; END IF;
 IF p_stores IS NULL OR cardinality(p_stores)<1 OR cardinality(p_stores)>12 OR array_position(p_stores,NULL::uuid) IS NOT NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID:STORES'; END IF;
 -- 去重並保留傳入順序
 SELECT array_agg(u.id ORDER BY u.ord) INTO v_ids FROM (SELECT id,min(ord) ord FROM unnest(p_stores) WITH ORDINALITY AS t(id,ord) GROUP BY id) u;
 IF (SELECT count(*) FROM stores WHERE id=ANY(v_ids) AND is_active AND store_code<>'0000')<>cardinality(v_ids) THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 IF p_seed IS NOT NULL AND (jsonb_typeof(p_seed)<>'array') THEN RAISE EXCEPTION 'WORKSPACE_INVALID:SEED'; END IF;
 mfirst:=(p_month||'-01')::date; mlast:=(mfirst+interval '1 month - 1 day')::date;
 prev_first:=(mfirst-interval '1 month')::date; prev_ym:=to_char(prev_first,'YYYY-MM');
 -- 預覽不受「次月 1 號才開放」限制：p_now 傳該月開放的第一刻（台北時間次月 1 號 00:00）
 now_main:=(mfirst+interval '1 month')::timestamp AT TIME ZONE 'Asia/Taipei';
 -- 種子列只接受「上個月」的名單列
 IF p_seed IS NOT NULL AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_seed) e WHERE jsonb_typeof(e)<>'object' OR e->>'year_month' IS DISTINCT FROM prev_ym) THEN RAISE EXCEPTION 'WORKSPACE_INVALID:SEED'; END IF;
 -- 種子列實際插入的欄位：排除自動算出的欄位（generated／identity）、id，以及交通費兩欄（164 的觸發器在插入時會依暫存自動補回，與初始化建列時相同）；full_rows 輸出的欄位與此相同
 SELECT string_agg(quote_ident(column_name),',' ORDER BY ordinal_position) FILTER(WHERE is_generated='NEVER' AND is_identity='NO' AND column_name NOT IN('id','monthly_transport_expense','transport_expense_notes')),
        array_agg(column_name::text) FILTER(WHERE NOT(is_generated='NEVER' AND is_identity='NO' AND column_name NOT IN('id','monthly_transport_expense','transport_expense_notes')))
 INTO v_cols,v_excl FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status';
 v_excl:=coalesce(v_excl,ARRAY[]::text[])||ARRAY['id','monthly_transport_expense','transport_expense_notes'];

 -- 子區塊：真的跑初始化，把結果抄進區域變數（例外復原後變數仍保留），再丟 RP001 讓所有寫入整筆復原
 BEGIN
  IF p_seed IS NOT NULL AND jsonb_array_length(p_seed)>0 THEN
   -- 補丁 188：種子列是模擬的上個月名單，先在本子交易寫上月標記（RP001 復原時一起消失）。
   INSERT INTO monthly_store_initializations(store_id,year_month,actor)
    SELECT DISTINCT x.id,prev_ym,p_actor FROM jsonb_array_elements(p_seed) e JOIN stores x ON x.id::text=e->>'store_id' WHERE x.is_active AND x.store_code<>'0000'
    ON CONFLICT(store_id,year_month) DO NOTHING;
   -- 以「門市＋員編（upper/btrim）」為單位：該店上個月原本沒有這個人的列才插（上月已部分初始化的門市，補人補進來的列也要帶進去）；月摘要只補原本沒有摘要的門市（pending）
   EXECUTE format('WITH ins AS (INSERT INTO monthly_staff_status(%1$s) SELECT %1$s FROM jsonb_populate_recordset(NULL::monthly_staff_status,$1) r
     WHERE r.year_month=$2 AND r.store_id IN(SELECT x.id FROM stores x WHERE x.is_active AND x.store_code<>''0000'')
      AND NOT EXISTS(SELECT 1 FROM monthly_staff_status o WHERE o.store_id=r.store_id AND o.year_month=$2 AND upper(btrim(o.employee_code))=upper(btrim(r.employee_code))) RETURNING store_id),
     sm AS (INSERT INTO monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status)
      SELECT $2,i.store_id,count(*),0,''pending'' FROM ins i GROUP BY i.store_id ON CONFLICT(year_month,store_id) DO NOTHING RETURNING 1)
     SELECT count(*) FROM ins',v_cols) INTO v_seeded USING p_seed,prev_ym;
  END IF;

  -- 本月在這批門市本來就有的列（跨批提醒要分辨「原本就有」與「這次初始化新建」）
  SELECT coalesce(jsonb_agg(jsonb_build_array(m.store_id,m.employee_code) ORDER BY m.store_id,m.employee_code),'[]'::jsonb) INTO v_pre
  FROM monthly_staff_status m WHERE m.year_month=p_month AND m.store_id=ANY(v_ids) AND m.employee_code IS NOT NULL;

  FOREACH v_id IN ARRAY v_ids LOOP
   v_one:=workspace_roster_init_month(p_actor,p_month,v_id,false,'manual',now_main);
   v_init:=v_init||coalesce(v_one->'stores','[]'::jsonb);
  END LOOP;

  SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',m.store_id,'employee_code',m.employee_code,'employee_name',m.employee_name,'position',m.position,
    'employment_type',m.employment_type,'is_pharmacist',m.is_pharmacist,'monthly_status',m.monthly_status,'work_days',m.work_days,'total_days_in_month',m.total_days_in_month,
    'partial_month_reason',m.partial_month_reason,'partial_month_notes',m.partial_month_notes,'newbie_level',m.newbie_level,'is_acting_manager',m.is_acting_manager,
    'is_dual_position',m.is_dual_position,'start_date',m.start_date,'status',m.status,'is_manually_added',m.is_manually_added) ORDER BY s.store_code,m.employee_code),'[]'::jsonb)
  INTO v_rows FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id
  WHERE m.year_month=p_month AND m.store_id=ANY(v_ids);

  IF p_full_rows THEN
   SELECT coalesce(jsonb_agg(to_jsonb(m)-v_excl ORDER BY s.store_code,m.employee_code,m.id),'[]'::jsonb) INTO v_full
   FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id WHERE m.year_month=p_month AND m.store_id=ANY(v_ids);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',m.store_id,'employee_code',m.employee_code,'employee_name',m.employee_name,'position',m.position,
    'employment_type',m.employment_type,'is_pharmacist',m.is_pharmacist,'monthly_status',m.monthly_status,'work_days',m.work_days,'total_days_in_month',m.total_days_in_month,
    'partial_month_reason',m.partial_month_reason,'partial_month_notes',m.partial_month_notes,'newbie_level',m.newbie_level,'is_acting_manager',m.is_acting_manager,
    'is_dual_position',m.is_dual_position,'start_date',m.start_date,'status',m.status,'is_manually_added',m.is_manually_added) ORDER BY s.store_code,m.employee_code),'[]'::jsonb)
  INTO v_prev FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id
  WHERE m.year_month=prev_ym AND m.store_id IN(
    SELECT x.id FROM stores x WHERE x.id=ANY(v_ids)
    UNION SELECT x.source_store_id FROM stores x WHERE x.id=ANY(v_ids) AND x.source_store_id IS NOT NULL);

  -- 跨店支援兩店天數相同的提醒要看「全門市」上月跨店支援列數：回報這批員編在上月有幾家門市是跨店支援（只列大於 1 的）
  SELECT coalesce(jsonb_object_agg(q.code,q.n),'{}'::jsonb) INTO v_xs FROM (
   SELECT x.employee_code code,count(DISTINCT x.store_id) n FROM monthly_staff_status x
   WHERE x.year_month=prev_ym AND x.monthly_status='cross_store_support'
    AND x.employee_code IN(SELECT y.employee_code FROM monthly_staff_status y WHERE y.year_month=p_month AND y.store_id=ANY(v_ids))
   GROUP BY x.employee_code HAVING count(DISTINCT x.store_id)>1) q;

  SELECT coalesce(array_agg(DISTINCT upper(btrim(e->>'employee_code'))),ARRAY[]::text[]) INTO v_codes
  FROM jsonb_array_elements(v_rows||v_prev) e WHERE e->>'employee_code' IS NOT NULL;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id',h.id,'employee_code',h.employee_code,'employee_name',h.employee_name,'movement_type',h.movement_type,'movement_date',h.movement_date,
    'store_id',h.store_id,'old_value',h.old_value,'new_value',h.new_value,'created_at',h.created_at) ORDER BY h.movement_date,h.created_at,h.id),'[]'::jsonb)
  INTO v_mov FROM employee_movement_history h
  WHERE h.movement_date BETWEEN prev_first AND mlast AND h.employee_code IS NOT NULL AND upper(btrim(h.employee_code))=ANY(v_codes);

  RAISE EXCEPTION 'roster preview rollback' USING ERRCODE='RP001';
 EXCEPTION
  WHEN SQLSTATE 'RP001' THEN NULL;
 END;

 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'source_store_id',s.source_store_id) ORDER BY s.store_code),'[]'::jsonb)
 INTO v_stores FROM stores s WHERE s.id=ANY(v_ids);

 RETURN jsonb_build_object('month',p_month,'prev_month',prev_ym,'seeded_rows',v_seeded,
  'generated_at',to_char(clock_timestamp() AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD HH24:MI:SS'),
  'init',jsonb_build_object('stores',v_init),'rows',v_rows,'prev_rows',v_prev,'movements',v_mov,'stores',v_stores,
  'pre_existing',v_pre,'xs_prev',v_xs)||CASE WHEN p_full_rows THEN jsonb_build_object('full_rows',v_full) ELSE '{}'::jsonb END;
END;$function$;

-- 保留補丁 186 的時間上限（重建函式後明確再設一次）。
ALTER FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) SET statement_timeout = '110s';

-- 回填標記：已經「真的執行過」初始化（含單店）且該店沒有失敗的紀錄。
INSERT INTO public.monthly_store_initializations(store_id,year_month,initialized_at,actor)
SELECT DISTINCT ON (s.id,r.year_month) s.id,r.year_month,coalesce(r.finished_at,r.started_at),r.actor
FROM public.monthly_init_runs r
CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.result->'stores','[]'::jsonb)) e
JOIN public.stores s ON s.id::text=e->>'store_id'
WHERE r.mode='init' AND NOT r.dry_run AND e->>'class' IS DISTINCT FROM 'error'
ORDER BY s.id,r.year_month,coalesce(r.finished_at,r.started_at)
ON CONFLICT(store_id,year_month) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
