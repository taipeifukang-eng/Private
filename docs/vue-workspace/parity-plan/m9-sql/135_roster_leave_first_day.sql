-- M9 正式區補丁 135：留停日是 1 號、當月不列月結名單（依異動重算）。2026-12-11 寫好，**尚未套用到正式區；套用要使用者逐次同意**。
-- 規則（使用者 2026-12-11 定案）：留停且未復職的人不列在名單上；留停起始月當月有上班日才列、天數＝留停日前一天的日數（12/5 留停 → 列 leave_of_absence、4 天）；
--   留停日是 1 號（例 12/1）→ 當月不列；之後月份都不列；復職月由復職異動建列；同月內留停又復職照現行規則。
-- 內容：只改 workspace_roster_recompute 一處（本文其餘與補丁 80 逐字相同）：判斷「這個月是否列名冊」時，留停標記要排除留停日是 1 號的情況。
--   workspace_roster_apply_store_month 不動（它呼叫 recompute）。全門市初始化 workspace_roster_init_month 的同一項修正已併入補丁 133（複製來源名單時，1 號留停的人也不複製）。
-- 對應 DEV 遷移：supabase/workspace-dev/20261211120000_roster_leave_first_day.sql（函式本文逐字相同）。
-- 套用順序：**133 先、135 後**。理由：133 的前置檢查比對 recompute 本文 md5 必須是補丁 80 版（75a567e4da17618b44c8487dc9530a3d）；135 先套的話 recompute 已變成新版，133 會中止。
--   133 本身不改 recompute，所以先套 133 再套 135 兩邊都通過；135 的前置檢查也只要求 recompute 還是補丁 80 版。
--   若 135 已先套用，要先跑 135 的 rollback 才能套 133。
-- 前置（不符就 RAISE EXCEPTION 中止、不做任何修改）：public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text) 存在、回傳 jsonb、SECURITY DEFINER、本文 md5（忽略 CR）＝補丁 80 版 75a567e4da17618b44c8487dc9530a3d；
--   若已是新版（49664794c27169a92b9f27d3137510ee）則視為已套用，直接略過本文更新（可重複執行）。
-- 新版本文 md5：49664794c27169a92b9f27d3137510ee。
-- 正式區既有資料不在本補丁修改範圍（2026-12-11 唯讀查詢）：
--   - 留停日是 1 號、且該月名單仍有此人列：0 筆（唯一的 1 號留停是 FK0391 林品妤 2025-12-01，名單上沒有她的列）。
--   - 留停未復職、但留停起始月之後（排除 2026-12）仍有列：0 筆（FK0587、FK1143、FK0430 最後一列都是留停起始月，天數都等於留停日前一天的日數）。
--   - 另發現 3 筆 leave_of_absence 列沒有對應的留停異動（2026-01 FK1067 陳若詠 0 天、FK0409 林琬淳 天數空白、FK0378 王冠真 13 天，都是已確認列），不在本補丁範圍，待另案問使用者。
-- 不會改任何資料列：本補丁只換函式本文，之後使用者按「依異動重算」或全門市初始化時才會依新規則處理。
-- 預檢／驗證（唯讀）：135_roster_leave_first_day.verify.sql。還原：135_roster_leave_first_day.rollback.sql（函式本文還原成補丁 80 版）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE h text;
BEGIN
  IF to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_roster_recompute（補丁 80）'; END IF;
  IF pg_get_function_result(to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)')) <> 'jsonb' THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_recompute 回傳型別應為 jsonb'; END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)')) THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_recompute 應為 SECURITY DEFINER'; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)');
  IF h NOT IN ('75a567e4da17618b44c8487dc9530a3d','49664794c27169a92b9f27d3137510ee') THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_recompute 本文 md5=%，不是補丁 80 版（75a567e4da17618b44c8487dc9530a3d），已中止', h; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.workspace_roster_recompute(
 p_actor uuid,p_code text,p_from_month text,p_to_month text DEFAULT NULL,p_only_store uuid DEFAULT NULL,
 p_log boolean DEFAULT true,p_apply_locked boolean DEFAULT false,
 p_move_type text DEFAULT 'sync',p_source_id text DEFAULT NULL,p_label text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
BEGIN
 IF p_code IS NULL OR p_from_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 LOCK TABLE monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 reason:='movement:'||coalesce(p_move_type,'sync');
 label:=coalesce(p_label,'異動');
 -- 1) 依異動時間軸建立「在哪家店、哪幾天」的區段（離職當天算上班，留停前一天為最後工作日，調店／復職含當天）。
 FOR ev IN SELECT h.id,h.movement_type mt,h.movement_date d,h.store_id,h.old_value,h.new_value FROM employee_movement_history h WHERE h.employee_code=p_code ORDER BY h.movement_date,h.created_at,h.id LOOP
  kind:=CASE WHEN ev.mt='promotion' AND ev.new_value='代理店長' THEN 'acting_manager' ELSE ev.mt END;
  IF kind='onboarding' THEN
   IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d-1,'ot',cur_ot,'od',cur_od,'ct','rehire','cd',ev.d); END IF;
   cur_store:=ev.store_id;cur_from:=ev.d;cur_ot:='onboarding';cur_od:=ev.d;state:='on';
  ELSIF kind='resignation' THEN
   IF state='unknown' AND ev.store_id IS NOT NULL THEN cur_store:=ev.store_id;cur_from:=NULL;cur_ot:=NULL;cur_od:=NULL; END IF;
   IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d,'ot',cur_ot,'od',cur_od,'ct','resigned','cd',ev.d); END IF;
   cur_store:=NULL;state:='off';
  ELSIF kind='leave_without_pay' THEN
   IF state='unknown' AND ev.store_id IS NOT NULL THEN cur_store:=ev.store_id;cur_from:=NULL;cur_ot:=NULL;cur_od:=NULL; END IF;
   IF cur_store IS NOT NULL THEN
    segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',ev.d-1,'ot',cur_ot,'od',cur_od,'ct','leave','cd',ev.d);
    marks:=marks||jsonb_build_object('store',cur_store,'d',ev.d);
   END IF;
   cur_store:=NULL;state:='off';
  ELSIF kind='return_to_work' THEN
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
  ELSE
   IF state='unknown' AND ev.store_id IS NOT NULL THEN cur_store:=ev.store_id;cur_from:=NULL;cur_ot:=NULL;cur_od:=NULL;state:='on'; END IF;
  END IF;
 END LOOP;
 IF cur_store IS NOT NULL THEN segs:=segs||jsonb_build_object('store',cur_store,'f',cur_from,'t',NULL,'ot',cur_ot,'od',cur_od); END IF;
 DROP TABLE IF EXISTS pg_temp.wr_seg;
 CREATE TEMP TABLE wr_seg ON COMMIT DROP AS SELECT (e->>'store')::uuid store,(e->>'f')::date f,(e->>'t')::date t,e->>'ot' ot,(e->>'od')::date od,e->>'ct' ct,(e->>'cd')::date cd,e->>'cn' cn FROM jsonb_array_elements(segs) e;
 DROP TABLE IF EXISTS pg_temp.wr_mark;
 CREATE TEMP TABLE wr_mark ON COMMIT DROP AS SELECT (e->>'store')::uuid store,(e->>'d')::date d FROM jsonb_array_elements(marks) e;
 DROP TABLE IF EXISTS pg_temp.wr_tin;
 CREATE TEMP TABLE wr_tin ON COMMIT DROP AS SELECT (e->>'store')::uuid store,(e->>'d')::date d,e->>'src' src FROM jsonb_array_elements(tins) e;

 fkpt:=p_code LIKE 'FKPT%';
 SELECT EXISTS(SELECT 1 FROM wr_seg WHERE ot IS NOT NULL OR ct IS NOT NULL) INTO has_place;
 SELECT EXISTS(SELECT 1 FROM employee_movement_history WHERE employee_code=p_code AND (movement_type='acting_manager' OR (movement_type='promotion' AND new_value='代理店長'))) INTO has_acting;
 SELECT EXISTS(SELECT 1 FROM employee_movement_history WHERE employee_code=p_code AND movement_type='onboarding') INTO has_onb;
 SELECT employee_name INTO ename FROM employee_movement_history WHERE employee_code=p_code ORDER BY movement_date DESC,created_at DESC LIMIT 1;

 -- 2) 逐一處理（門市, 月份）。
 FOR tgt IN
  WITH init AS (
   SELECT DISTINCT store_id,year_month FROM monthly_staff_status WHERE year_month>=p_from_month
   UNION SELECT store_id,year_month FROM monthly_store_summary WHERE year_month>=p_from_month),
  cand AS (
   SELECT store_id,year_month::text year_month FROM monthly_staff_status WHERE employee_code=p_code AND year_month>=p_from_month
   UNION SELECT i.store_id,i.year_month::text FROM init i JOIN wr_seg s ON s.store=i.store_id AND s.ot IS NOT NULL
     AND (s.od IS NULL OR to_char(s.od,'YYYY-MM')<=i.year_month) AND (s.t IS NULL OR to_char(s.t,'YYYY-MM')>=i.year_month)
   UNION SELECT i.store_id,i.year_month::text FROM init i JOIN wr_mark k ON k.store=i.store_id AND to_char(k.d,'YYYY-MM')=i.year_month)
  SELECT store_id sid,year_month ym FROM cand WHERE (p_to_month IS NULL OR year_month<=p_to_month) AND (p_only_store IS NULL OR store_id=p_only_store) ORDER BY year_month,store_id
 LOOP
  ym:=tgt.ym;mfirst:=(ym||'-01')::date;mlast:=(mfirst+interval '1 month - 1 day')::date;dim:=extract(day FROM mlast);
  SELECT coalesce(sum(greatest(0,least(coalesce(s.t,mlast),mlast)-greatest(coalesce(s.f,mfirst),mfirst)+1)),0) INTO days FROM wr_seg s WHERE s.store=tgt.sid;
  -- 留停起始月：留停日是 1 號（前一天就是上個月）→ 當月沒有上班日，不列名冊；月中留停仍列、天數＝留停日前一天的日數。
  SELECT EXISTS(SELECT 1 FROM wr_mark k WHERE k.store=tgt.sid AND to_char(k.d,'YYYY-MM')=ym AND extract(day FROM k.d)<>1) INTO present;
  present:=present OR days>0;
  SELECT EXISTS(SELECT 1 FROM wr_seg s WHERE s.store=tgt.sid AND s.t IS NOT NULL AND s.t<mfirst) INTO has_closed;
  rw:=NULL;
  SELECT * INTO rw FROM monthly_staff_status WHERE employee_code=p_code AND store_id=tgt.sid AND year_month=ym ORDER BY created_at,id LIMIT 1;
  locked:=workspace_staff_month_locked(tgt.sid,ym,rw.status);
  master:=NULL;
  SELECT * INTO master FROM store_employees WHERE employee_code=p_code AND store_id=tgt.sid ORDER BY is_active DESC,last_movement_date DESC NULLS LAST LIMIT 1;
  IF master.id IS NULL THEN SELECT * INTO master FROM store_employees WHERE employee_code=p_code ORDER BY is_active DESC,last_movement_date DESC NULLS LAST LIMIT 1; END IF;

  -- 2a) 這家店此月份已不應列名冊（留停期間、離職後、調出後）。
  IF NOT present THEN
   IF (has_closed OR has_place) AND rw.id IS NOT NULL AND NOT coalesce(rw.is_manually_added,false) THEN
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
  ELSIF e_kind='return' THEN d_status:='full_month';d_reason:='復職';d_notes:=to_char(e_date,'MM/DD')||'復職';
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

  IF rw.id IS NULL THEN
   -- 2c) 新增名冊列：只有明確的起點（入職、復職、調入）才補列；其他情況不憑空新增。
   IF NOT EXISTS(SELECT 1 FROM wr_seg s WHERE s.store=tgt.sid AND s.ot IS NOT NULL AND (s.t IS NULL OR s.t>=mfirst) AND s.od<=mlast) THEN CONTINUE; END IF;
   IF locked AND NOT p_apply_locked THEN
    PERFORM workspace_monthly_recheck_add(p_actor,p_code,ename,tgt.sid,ym,NULL,'roster_row','未列名冊','應列入名冊',reason,label||'：此月份依異動應列入名冊，但已送審或已確認未更動','movement',p_source_id);
    res_rechecks:=res_rechecks+1;CONTINUE;
   END IF;
   INSERT INTO monthly_staff_status(year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,start_date,monthly_status,work_days,total_days_in_month,work_hours,is_dual_position,has_manager_bonus,is_supervisor_rotation,is_acting_manager,newbie_level,partial_month_reason,partial_month_notes,is_manually_added,status,movement_hint)
   VALUES(ym,tgt.sid,master.user_id,p_code,coalesce(ename,master.employee_name,''),coalesce(c_pos,master.current_position,master.position,'新人'),
    coalesce(d_type,master.employment_type,CASE WHEN fkpt THEN 'part_time' ELSE 'full_time' END),coalesce(d_pharm,master.is_pharmacist,false),coalesce(d_start,master.start_date),
    coalesce(d_status,'full_month'),
    CASE WHEN e_kind IS NOT NULL THEN d_days WHEN coalesce(d_type,master.employment_type,CASE WHEN fkpt THEN 'part_time' END)='part_time' THEN NULL ELSE days END,dim,
    CASE WHEN coalesce(d_type,master.employment_type,CASE WHEN fkpt THEN 'part_time' END)='part_time' THEN 0 END,false,false,false,coalesce(d_acting,false),c_level,d_reason,d_notes,false,'draft',d_hint);
   res_created:=res_created+1;
   CONTINUE;
  END IF;

  -- 2d) 既有列：比對追蹤欄位。
  sig:=has_place AND (coalesce(rw.partial_month_reason,'') IN('離職','留職停薪','復職','調出店','調入店') OR rw.monthly_status IN('new_hire','resigned','transferred_in','transferred_out','leave_of_absence')
   OR coalesce(rw.partial_month_notes,'') ~ '\d\d/\d\d(到職|離職|留職停薪|復職)$|調出至|調入$');
  nd_status:=rw.monthly_status;nd_reason:=rw.partial_month_reason;nd_notes:=rw.partial_month_notes;nd_days:=rw.work_days;
  IF e_kind IS NOT NULL THEN nd_status:=d_status;nd_reason:=d_reason;nd_notes:=d_notes;nd_days:=d_days;
  ELSIF sig THEN nd_status:='full_month';nd_reason:=NULL;nd_notes:=NULL;nd_days:=CASE WHEN rw.employment_type='part_time' THEN NULL ELSE dim END; END IF;
  nd_pos:=coalesce(d_pos,rw.position);nd_level:=CASE WHEN d_pos IS NOT NULL THEN d_level ELSE rw.newbie_level END;
  nd_acting:=coalesce(d_acting,rw.is_acting_manager);nd_pharm:=coalesce(d_pharm,rw.is_pharmacist);
  nd_hint:=CASE WHEN d_hint IS NOT NULL THEN d_hint WHEN rw.movement_hint='請填寫本店實際時數' THEN NULL ELSE rw.movement_hint END;
  diffs:='[]'::jsonb;
  IF nd_pos IS DISTINCT FROM rw.position THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('position',rw.position,nd_pos)); END IF;
  IF nd_level IS DISTINCT FROM rw.newbie_level THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('newbie_level',rw.newbie_level,nd_level)); END IF;
  IF nd_acting IS DISTINCT FROM rw.is_acting_manager THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('is_acting_manager',rw.is_acting_manager::text,nd_acting::text)); END IF;
  IF nd_pharm IS DISTINCT FROM rw.is_pharmacist THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('is_pharmacist',rw.is_pharmacist::text,nd_pharm::text)); END IF;
  IF nd_status IS DISTINCT FROM rw.monthly_status THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('monthly_status',rw.monthly_status,nd_status)); END IF;
  IF nd_days IS DISTINCT FROM rw.work_days THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('work_days',rw.work_days::text,nd_days::text)); END IF;
  IF nd_reason IS DISTINCT FROM rw.partial_month_reason THEN diffs:=diffs||jsonb_build_array(jsonb_build_array('partial_month_reason',rw.partial_month_reason,nd_reason)); END IF;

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
   is_manually_added=CASE WHEN e_kind IS NOT NULL THEN false ELSE is_manually_added END,
   movement_hint=nd_hint,updated_at=now()
  WHERE id=rw.id AND (position IS DISTINCT FROM nd_pos OR newbie_level IS DISTINCT FROM nd_level OR is_acting_manager IS DISTINCT FROM nd_acting OR is_pharmacist IS DISTINCT FROM nd_pharm
    OR monthly_status IS DISTINCT FROM nd_status OR work_days IS DISTINCT FROM nd_days OR partial_month_reason IS DISTINCT FROM nd_reason OR partial_month_notes IS DISTINCT FROM nd_notes
    OR movement_hint IS DISTINCT FROM nd_hint OR employment_type IS DISTINCT FROM coalesce(d_type,employment_type) OR start_date IS DISTINCT FROM coalesce(d_start,start_date)
    OR (e_kind IS NOT NULL AND is_manually_added) OR (e_kind IS NOT NULL OR sig) AND total_days_in_month IS DISTINCT FROM dim);
  GET DIAGNOSTICS changed=ROW_COUNT; res_updated:=res_updated+changed;
  UPDATE monthly_staff_recheck SET status='resolved',resolved_by=p_actor,resolved_at=now(),updated_at=now()
  WHERE employee_code=p_code AND store_id=tgt.sid AND year_month=ym AND source_type='movement' AND status='pending';
 END LOOP;
 RETURN jsonb_build_object('updated',res_updated,'created',res_created,'removed',res_removed,'recheck',res_rechecks,'adjusted',res_adjust);
END;$$;
REVOKE ALL ON FUNCTION public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text) TO service_role;

COMMIT;
