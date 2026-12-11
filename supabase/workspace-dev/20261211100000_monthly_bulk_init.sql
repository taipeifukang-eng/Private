-- 全門市一鍵初始化（DEV）：規格 docs/vue-workspace/parity-plan/monthly-bulk-init-spec.md 第 2 節。
--   2.1 monthly_staff_status 唯一索引（store_id,year_month,employee_code,employment_type；DEV 已查無重複列）
--   2.2 monthly_init_runs 執行紀錄表（RLS：service role 或有 monthly.status.init_all 的人可讀）
--   2.3 workspace_roster_init_month(p_actor,p_month,p_store,p_dry_run,p_trigger,p_now)
--   2.4 workspace_roster_recompute_month_all(p_actor,p_month,p_dry_run)
-- 兩支函式只授權 service_role，權限由 API 端檢查。可重複套用。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 2.1 唯一索引（含 employment_type：同人同月可正職、兼職各一列，例如月中轉兼職；若有完全相同的重複列，這一步會失敗並整個回滾，請先處理資料）
-- 舊版索引名稱 monthly_staff_status_store_month_code_uk（不含 employment_type）若存在先拿掉
DROP INDEX IF EXISTS public.monthly_staff_status_store_month_code_uk;
CREATE UNIQUE INDEX IF NOT EXISTS monthly_staff_status_store_month_code_type_uk
 ON public.monthly_staff_status(store_id,year_month,employee_code,employment_type) WHERE employee_code IS NOT NULL;

-- 2.2 執行紀錄
CREATE TABLE IF NOT EXISTS public.monthly_init_runs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor uuid,
 year_month text NOT NULL CHECK (year_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
 mode text NOT NULL CHECK (mode IN ('init','recompute')),
 trigger text NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual','cron')),
 dry_run boolean NOT NULL DEFAULT false,
 started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 result jsonb,
 summary jsonb
);
CREATE INDEX IF NOT EXISTS monthly_init_runs_month_idx ON public.monthly_init_runs(year_month,started_at DESC);
ALTER TABLE public.monthly_init_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_init_runs FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.monthly_init_runs TO service_role;
GRANT SELECT ON public.monthly_init_runs TO authenticated;
DROP POLICY IF EXISTS monthly_init_runs_read ON public.monthly_init_runs;
CREATE POLICY monthly_init_runs_read ON public.monthly_init_runs FOR SELECT TO authenticated
 USING (auth.role()='service_role' OR public.has_permission(auth.uid(),'monthly.status.init_all'));

-- 2.3 全門市初始化
-- 回傳 jsonb：{mode,month,dry_run,trigger,run_id,started_at,finished_at,now_taipei,summary{...},stores[...],inactive_stores[...]}
CREATE OR REPLACE FUNCTION public.workspace_roster_init_month(
 p_actor uuid,p_month text,p_store uuid DEFAULT NULL,p_dry_run boolean DEFAULT true,p_trigger text DEFAULT 'manual',p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 s record; mfirst date; mlast date; dim integer; prev_ym text; unlock_at timestamp;
 started timestamptz:=clock_timestamp(); run_id uuid;
 stores_out jsonb:='[]'::jsonb; inactive_out jsonb:='[]'::jsonb; sr jsonb;
 cls text; base_store uuid; src_kind text; n_exist integer; n_locked boolean; n_prev integer; prev_unconfirmed boolean;
 copied integer; final_cnt integer; applied jsonb; codes text[]; c text; r jsonb; rem jsonb; manual jsonb; missing jsonb; skip_reason text;
 sm_total integer:=0; n_create integer:=0; n_fill integer:=0; n_skip integer:=0; n_manual integer:=0; n_err integer:=0; rows_new integer:=0; rem_total integer:=0;
 created_n integer; filled_n integer; warn jsonb:='[]'::jsonb; promo jsonb:=NULL; placeholder boolean;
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

   DROP TABLE IF EXISTS pg_temp.wi_cand;
   CREATE TEMP TABLE wi_cand ON COMMIT DROP AS
   SELECT DISTINCT ON (upper(btrim(p.employee_code))) p.* FROM monthly_staff_status p
   WHERE p.store_id=base_store AND p.year_month=prev_ym AND p.employee_code IS NOT NULL AND n_prev>0
    AND p.monthly_status NOT IN('resigned','transferred_out','leave_of_absence')
    AND NOT coalesce((SELECT h.movement_type IN('resignation','leave_without_pay') FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=upper(btrim(p.employee_code))
      AND h.movement_type IN('resignation','leave_without_pay','onboarding','return_to_work') AND (h.movement_date<mfirst OR (h.movement_type='leave_without_pay' AND h.movement_date=mfirst)) ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1),false)
    AND NOT coalesce((SELECT h.store_id IS NOT NULL AND h.store_id NOT IN(s.id,base_store) FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=upper(btrim(p.employee_code))
      AND h.movement_type='store_transfer' AND h.movement_date<mfirst ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1),false)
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
      SELECT p_month,s.id,p.user_id,p.employee_code,p.employee_name,p.position,p.employment_type,p.is_pharmacist,p.start_date,'full_month',
        CASE WHEN p.employment_type='full_time' THEN dim END,dim,
        CASE WHEN p.employment_type='part_time' OR p.calculated_block=4 THEN 0 ELSE p.work_hours END,
        p.is_dual_position,p.has_manager_bonus,p.is_supervisor_rotation,coalesce(p.is_acting_manager,false),p.newbie_level,NULL,NULL,NULL,
        CASE WHEN p.is_supervisor_rotation OR p.calculated_block=4 THEN 0 ELSE p.supervisor_shift_hours END,
        p.supervisor_employee_code,p.supervisor_name,p.supervisor_position,p.extra_tasks,coalesce(p.is_manually_added,false),'draft'
      FROM wi_cand p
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
        CASE WHEN o.n>1 THEN '同月在多家門市有列（卡班）' ELSE '標示雙職' END)),'[]'::jsonb)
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
 r:=jsonb_build_object('mode','init','month',p_month,'dry_run',p_dry_run,'trigger',p_trigger,'run_id',NULL,'started_at',started,'finished_at',clock_timestamp(),
  'now_taipei',to_char(p_now AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD HH24:MI:SS'),
  'summary',jsonb_build_object('stores_total',created_n,'create',n_create,'fill',n_fill,'skip_locked',n_skip,'manual',n_manual,'errors',n_err,
    'rows_created',rows_new,'rows_filled',sm_total,'reminders_total',rem_total,'warnings',warn,'promotions',promo),
  'stores',stores_out,'inactive_stores',inactive_out);
 IF NOT p_dry_run THEN
  INSERT INTO monthly_init_runs(actor,year_month,mode,trigger,dry_run,started_at,finished_at,result,summary)
  VALUES(p_actor,p_month,'init',p_trigger,false,started,clock_timestamp(),r,r->'summary') RETURNING id INTO run_id;
  r:=jsonb_set(r,'{run_id}',to_jsonb(run_id));
 END IF;
 RETURN r;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) TO service_role;

-- 2.4 全門市依異動重算（只動草稿；已送審／已確認的列照 workspace_roster_recompute 規則只記「需重新確認」）
-- 回傳 jsonb：{mode,month,dry_run,run_id,summary{stores_total,recomputed,no_roster,errors,updated,created,removed,recheck,adjusted},stores[{store_id,store_code,store_name,class,locked,result,error}]}
CREATE OR REPLACE FUNCTION public.workspace_roster_recompute_month_all(p_actor uuid,p_month text,p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s record; started timestamptz:=clock_timestamp(); run_id uuid; stores_out jsonb:='[]'::jsonb; sr jsonb; res jsonb; has_rows boolean; locked boolean; r jsonb;
 t_ok integer:=0; t_none integer:=0; t_err integer:=0; u integer:=0; c integer:=0; d integer:=0; k integer:=0; a integer:=0;
BEGIN
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('monthly_init:'||p_month)) THEN RAISE EXCEPTION 'WORKSPACE_BUSY'; END IF;
 FOR s IN SELECT id,store_code,store_name FROM stores WHERE is_active AND store_code<>'0000' ORDER BY store_code LOOP
  sr:=NULL;
  BEGIN
   SELECT EXISTS(SELECT 1 FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month) INTO has_rows;
   locked:=workspace_staff_month_locked(s.id,p_month,NULL) OR EXISTS(SELECT 1 FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month AND status IN('submitted','confirmed'));
   IF NOT has_rows THEN
    sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class','no_roster','locked',false,'result',NULL,'error',NULL);
   ELSE
    res:=workspace_roster_apply_store_month(p_actor,s.id,p_month,true,false,'全門市依異動重算');
    sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class',CASE WHEN locked THEN 'recomputed_locked' ELSE 'recomputed' END,'locked',locked,'result',res,'error',NULL);
   END IF;
   IF p_dry_run THEN RAISE EXCEPTION 'dry run rollback' USING ERRCODE='DR001'; END IF;
  EXCEPTION
   WHEN SQLSTATE 'DR001' THEN NULL;
   WHEN OTHERS THEN sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class','error','locked',NULL,'result',NULL,'error',SQLERRM);
  END;
  stores_out:=stores_out||sr;
  IF sr->>'class' IN('recomputed','recomputed_locked') THEN
   t_ok:=t_ok+1;u:=u+(sr#>>'{result,updated}')::int;c:=c+(sr#>>'{result,created}')::int;d:=d+(sr#>>'{result,removed}')::int;k:=k+(sr#>>'{result,recheck}')::int;a:=a+(sr#>>'{result,adjusted}')::int;
  ELSIF sr->>'class'='no_roster' THEN t_none:=t_none+1; ELSE t_err:=t_err+1; END IF;
 END LOOP;
 r:=jsonb_build_object('mode','recompute','month',p_month,'dry_run',p_dry_run,'trigger','manual','run_id',NULL,'started_at',started,'finished_at',clock_timestamp(),
  'summary',jsonb_build_object('stores_total',jsonb_array_length(stores_out),'recomputed',t_ok,'no_roster',t_none,'errors',t_err,'updated',u,'created',c,'removed',d,'recheck',k,'adjusted',a),
  'stores',stores_out);
 IF NOT p_dry_run THEN
  INSERT INTO monthly_init_runs(actor,year_month,mode,trigger,dry_run,started_at,finished_at,result,summary)
  VALUES(p_actor,p_month,'recompute','manual',false,started,clock_timestamp(),r,r->'summary') RETURNING id INTO run_id;
  r:=jsonb_set(r,'{run_id}',to_jsonb(run_id));
 END IF;
 RETURN r;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_roster_recompute_month_all(uuid,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_recompute_month_all(uuid,text,boolean) TO service_role;

COMMIT;
