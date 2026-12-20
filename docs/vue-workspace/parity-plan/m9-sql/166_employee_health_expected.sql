-- M9 正式區補丁 166：員工主檔健檢改寫（主檔「依異動應有的值」）（2026-12-18 設計 docs/vue-workspace/parity-plan/health-expected-design.md 第 1 節＋第 6.1 節使用者決定 U2／U3）。
-- **只寫檔未套用，不連正式區；套用要使用者逐次同意。** 套用順序：167 → 168 → 166（補丁編號不等於套用順序；167b、168b 寫入資料，需另行同意）。本檔只改函式與一個 CHECK，不改任何資料。
-- 對應 DEV 遷移 supabase/workspace-dev/20261218120000_employee_health_expected.sql，四支函式本文與 DEV 逐字相同。
-- 白話：
--   1) 預設月份 default_month 與職位基準日 D 都用補丁 168 的 workspace_last_initialized_month()／workspace_master_position_cutoff()（所有營業門市都建了名單才算 M；D = M 月底）；健檢不另寫職位規則。
--   2) workspace_employee_movement_state(p_until,p_code)：依異動推算狀態／所屬門市（含未結束的雙店任職）／到職日；workspace_employee_expected(p_month,p_code)：每個範圍內員編一列的「應有值」（職位與來源 promotion／revert／part_time／roster_history／none、代理店長、門市、狀態、到職日）。只給 service_role。
--   3) workspace_employee_health(p_month)：A～R 加新類別 S（名單與異動不一致，不提供一鍵修正）；F 改與異動比（用 store_id）、H 職位與異動不一致（五種來源）、M 狀態與異動不一致、Q 到職日缺漏或與異動不同；I／N 不變但只有最新月份可修。回傳加 is_latest_month、cutoff_date。
--   4) workspace_employee_health_fix(p_actor,p_month,p_items)：H（promotion／revert）改為「依異動更新主檔」＝呼叫補丁 168 的 sync，同步後主檔仍不符就回滾該筆（sync_no_effect）；H（part_time、以及主檔寫成「代理店長」且無異動可推算者依名單最近的非代理職位，使用者決定 U3）與 I／N 沿用依名單更新。新增跳過原因 not_latest_month、not_fixable、expected_changed、sync_no_effect。
--   5) employee_health_acks.item 的 CHECK 加入 S（舊 H 標記因指紋公式改變會恢復提醒）。
-- 備份：被替換的兩支函式完整定義存 public._m9_backup_166_fn（rollback 用）。四支函式皆 SECURITY DEFINER，只授權 service_role。
-- 預檢（唯讀）：166_employee_health_expected.precheck.readonly.sql（含各類筆數預估）。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE h_health text; h_fix text;
BEGIN
  IF to_regprocedure('public.workspace_master_position_cutoff()') IS NULL OR to_regprocedure('public.workspace_last_initialized_month()') IS NULL
     OR to_regprocedure('public.workspace_employee_master_position_sync(text)') IS NULL OR to_regprocedure('public.workspace_effective_promotion(text,date)') IS NULL
     OR to_regprocedure('public.workspace_acting_active(text,uuid,date)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少補丁 168 的函式（workspace_last_initialized_month／workspace_master_position_cutoff／workspace_employee_master_position_sync）或 workspace_effective_promotion／workspace_acting_active，請先套補丁 168';
  END IF;
  IF to_regclass('public.employee_health_acks') IS NULL OR to_regclass('public.employee_health_fix_log') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少補丁 151 的資料表'; END IF;
  IF to_regprocedure('public.workspace_employee_health(text)') IS NULL OR to_regprocedure('public.workspace_employee_health_fix(uuid,text,jsonb)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少補丁 151 的健檢函式'; END IF;
  IF to_regclass('public.employee_movement_history') IS NULL OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='employee_movement_history' AND column_name='dual_assignment_id') THEN RAISE EXCEPTION '前置檢查失敗：employee_movement_history 缺少 dual_assignment_id'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status' AND column_name='is_acting_manager') THEN RAISE EXCEPTION '前置檢查失敗：monthly_staff_status 缺少 is_acting_manager'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO h_health FROM pg_proc WHERE oid=to_regprocedure('public.workspace_employee_health(text)');
  SELECT md5(replace(prosrc,E'\r','')) INTO h_fix FROM pg_proc WHERE oid=to_regprocedure('public.workspace_employee_health_fix(uuid,text,jsonb)');
  IF h_health NOT IN ('c09157e49bf9651ce333419637725e10','011937e8dfa259c9025ac776fe42c21b') THEN RAISE EXCEPTION '前置檢查失敗：workspace_employee_health 本文 md5=%，不是預期的套用前版本（c09157e49bf9651ce333419637725e10）也不是 166 版（011937e8dfa259c9025ac776fe42c21b），已中止、未做任何修改',h_health; END IF;
  IF h_fix NOT IN ('f79a78756fca9416560d99ce6dd92064','eca5e3e7fe6722849c420daf900a83e7') THEN RAISE EXCEPTION '前置檢查失敗：workspace_employee_health_fix 本文 md5=%，不是預期的套用前版本（f79a78756fca9416560d99ce6dd92064）也不是 166 版（eca5e3e7fe6722849c420daf900a83e7），已中止、未做任何修改',h_fix; END IF;
  CREATE TABLE IF NOT EXISTS public._m9_backup_166_fn (fn_name text PRIMARY KEY, definition text NOT NULL, prosrc_md5 text NOT NULL, backed_up_at timestamptz NOT NULL DEFAULT now());
  ALTER TABLE public._m9_backup_166_fn ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_166_fn FROM PUBLIC, anon, authenticated;
  -- 只在目前還是「套用前版本」時備份、已有就不覆蓋（可重複執行）
  IF h_health='c09157e49bf9651ce333419637725e10' THEN INSERT INTO public._m9_backup_166_fn(fn_name,definition,prosrc_md5) VALUES ('workspace_employee_health',pg_get_functiondef(to_regprocedure('public.workspace_employee_health(text)')),h_health) ON CONFLICT (fn_name) DO NOTHING; END IF;
  IF h_fix='f79a78756fca9416560d99ce6dd92064' THEN INSERT INTO public._m9_backup_166_fn(fn_name,definition,prosrc_md5) VALUES ('workspace_employee_health_fix',pg_get_functiondef(to_regprocedure('public.workspace_employee_health_fix(uuid,text,jsonb)')),h_fix) ON CONFLICT (fn_name) DO NOTHING; END IF;
END
$guard$;

-- ===== 新函式：依異動推算（健檢與修正共用）=====
CREATE OR REPLACE FUNCTION public.workspace_employee_movement_state(p_until date, p_code text DEFAULT NULL)
 RETURNS TABLE(ucode text, status text, status_date date, store_ids uuid[], store_date date, start_date date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- 補丁 166：員工「依異動推算」的狀態、所屬門市、到職日（到 p_until 為止，含當天）。p_code 為 NULL 時回傳所有有異動的員編（大寫去空白）。
 -- 狀態：最新一筆狀態類異動（onboarding／store_transfer／return_to_work→active；leave_without_pay；resignation→resigned），邏輯與 workspace_employee_master_resync 一致。
 -- 門市：最新一筆 onboarding／store_transfer 的 store_id（一律用 store_id，不比名稱），再加上尚未結束的雙店任職（dual_store_assign 且同 dual_assignment_id 沒有 dual_store_end）；沒有入職／調店異動者為 NULL。
 -- 到職日：最早一筆 store_id 不為 NULL 的 onboarding。
 WITH h AS (
  SELECT upper(btrim(x.employee_code)) u,x.id,x.movement_type mt,x.movement_date d,x.created_at c,x.store_id sid,x.dual_assignment_id da
  FROM employee_movement_history x
  WHERE x.employee_code IS NOT NULL AND x.movement_date<=p_until AND (p_code IS NULL OR upper(btrim(x.employee_code))=upper(btrim(p_code)))),
 st AS (
  SELECT DISTINCT ON (u) u,CASE WHEN mt='leave_without_pay' THEN 'leave_without_pay' WHEN mt='resignation' THEN 'resigned' ELSE 'active' END s,d
  FROM h WHERE mt IN('onboarding','store_transfer','return_to_work','leave_without_pay','resignation') ORDER BY u,d DESC,c DESC,id),
 sto AS (
  SELECT DISTINCT ON (u) u,sid,d FROM h WHERE mt IN('onboarding','store_transfer') AND sid IS NOT NULL ORDER BY u,d DESC,c DESC,id),
 du AS (
  SELECT a.u,array_agg(DISTINCT a.sid) ids FROM h a
  WHERE a.mt='dual_store_assign' AND a.sid IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM h e WHERE e.u=a.u AND e.mt='dual_store_end' AND e.da IS NOT NULL AND e.da IS NOT DISTINCT FROM a.da)
  GROUP BY a.u),
 sd AS (SELECT u,min(d) d FROM h WHERE mt='onboarding' AND sid IS NOT NULL GROUP BY u),
 codes AS (SELECT u FROM st UNION SELECT u FROM sto UNION SELECT u FROM sd)
 SELECT c.u AS ucode,st.s AS status,st.d AS status_date,
  CASE WHEN sto.u IS NULL THEN NULL ELSE (SELECT array_agg(DISTINCT z ORDER BY z) FROM unnest(array[sto.sid]||coalesce(du.ids,'{}'::uuid[])) z) END AS store_ids,
  sto.d AS store_date,sd.d AS start_date
 FROM codes c LEFT JOIN st ON st.u=c.u LEFT JOIN sto ON sto.u=c.u LEFT JOIN du ON du.u=c.u LEFT JOIN sd ON sd.u=c.u
$function$;

CREATE OR REPLACE FUNCTION public.workspace_employee_expected(p_month text, p_code text DEFAULT NULL)
 RETURNS TABLE(employee_code text, exp_position text, exp_pos_source text, exp_pos_date date, exp_acting boolean, exp_store_ids uuid[], exp_store_date date,
  exp_status text, exp_status_date date, exp_start_date date, exp_roster_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- 補丁 166：員工主檔「依異動應有的值」（健檢與修正共用的單一真相來源）。每個「範圍內員編」（門市人員；總部人員與 0000 門市排除）一列；p_code 不為 NULL 時只算那一個員編。
 -- 職位（只呼叫補丁 168 的 workspace_master_position_cutoff／workspace_effective_promotion，不另寫升職規則），依序：
 --   part_time      該月名單（p_month）職稱是兼職，或正兼職是 part_time：應有值＝名單職稱（exp_roster_id 為那一列）
 --   promotion      有生效日 ≤ D 的升職：workspace_effective_promotion(code, D) 的職位（已排除代理店長、同日比職等）
 --   revert         沒有 ≤ D 的升職、但有 > D 的升職：取最早一筆的原職位（old_value 為空或「代理店長」視為推算不出）
 --   roster_history 完全沒有可用的升職紀錄：近 12 個月名單最新一個職位不是「代理店長」的月份之職位（exp_roster_id 為那一列）
 --   none           都沒有（或沒有基準日 D）
 -- 門市／狀態／到職日以台北今天為基準（workspace_employee_movement_state）；exp_acting＝今天是否仍是代理店長。
 WITH prm AS (SELECT workspace_master_position_cutoff() d,(now() AT TIME ZONE 'Asia/Taipei')::date t,to_char((p_month||'-01')::date-interval '11 months','YYYY-MM') m12),
 me AS (
  SELECT upper(btrim(e.employee_code)) u,coalesce(e.is_active,false) act,(coalesce(e.staff_type,'store')<>'hq' AND coalesce(s.store_code,'')<>'0000') in_scope
  FROM store_employees e LEFT JOIN stores s ON s.id=e.store_id
  WHERE e.employee_code IS NOT NULL AND (p_code IS NULL OR upper(btrim(e.employee_code))=upper(btrim(p_code)))),
 cs AS (
  SELECT u FROM me GROUP BY u
  HAVING CASE WHEN bool_or(act) THEN coalesce(bool_or(in_scope) FILTER (WHERE act),false) ELSE bool_or(in_scope) END),
 ms AS (SELECT * FROM workspace_employee_movement_state((SELECT t FROM prm),p_code) q),
 hp AS (SELECT DISTINCT upper(btrim(h.employee_code)) u FROM employee_movement_history h WHERE h.movement_type='promotion' AND h.employee_code IS NOT NULL
  AND (p_code IS NULL OR upper(btrim(h.employee_code))=upper(btrim(p_code)))),
 pm AS (
  SELECT hp.u,ep.pos,ep.eff_date FROM hp JOIN cs ON cs.u=hp.u
  CROSS JOIN LATERAL workspace_effective_promotion(hp.u,(SELECT d FROM prm)) ep),
 fu AS (
  SELECT DISTINCT ON (upper(btrim(h.employee_code))) upper(btrim(h.employee_code)) u,h.old_value,h.movement_date md
  FROM employee_movement_history h JOIN cs ON cs.u=upper(btrim(h.employee_code))
  WHERE h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長' AND h.movement_date>(SELECT d FROM prm)
  ORDER BY upper(btrim(h.employee_code)),h.movement_date,h.created_at,h.id),
 ro AS (
  SELECT r.id,upper(btrim(r.employee_code)) u,btrim(coalesce(r.position,'')) pos,r.employment_type,r.year_month,r.created_at
  FROM monthly_staff_status r JOIN stores s ON s.id=r.store_id JOIN cs ON cs.u=upper(btrim(r.employee_code))
  WHERE r.employee_code IS NOT NULL AND s.store_code<>'0000' AND r.year_month BETWEEN (SELECT m12 FROM prm) AND p_month),
 pt AS (
  SELECT DISTINCT ON (u) u,id,pos FROM ro
  WHERE year_month=p_month AND pos<>'' AND (employment_type='part_time' OR pos IN('兼職助理','兼職專員','兼職藥師'))
  ORDER BY u,created_at DESC,id),
 rh AS (
  SELECT DISTINCT ON (u) u,id,pos FROM ro WHERE pos<>'' AND pos<>'代理店長' ORDER BY u,year_month DESC,created_at DESC,id)
 SELECT cs.u AS employee_code,
  CASE WHEN pt.u IS NOT NULL THEN pt.pos
   WHEN (SELECT d FROM prm) IS NULL THEN NULL
   WHEN pm.u IS NOT NULL THEN pm.pos
   WHEN fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長') THEN btrim(fu.old_value)
   WHEN rh.u IS NOT NULL THEN rh.pos END AS exp_position,
  CASE WHEN pt.u IS NOT NULL THEN 'part_time'
   WHEN (SELECT d FROM prm) IS NULL THEN 'none'
   WHEN pm.u IS NOT NULL THEN 'promotion'
   WHEN fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長') THEN 'revert'
   WHEN rh.u IS NOT NULL THEN 'roster_history'
   ELSE 'none' END AS exp_pos_source,
  CASE WHEN pt.u IS NOT NULL OR (SELECT d FROM prm) IS NULL THEN NULL WHEN pm.u IS NOT NULL THEN pm.eff_date
   WHEN fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長') THEN fu.md END AS exp_pos_date,
  workspace_acting_active(cs.u,NULL,(SELECT t FROM prm)) AS exp_acting,
  ms.store_ids AS exp_store_ids,ms.store_date AS exp_store_date,ms.status AS exp_status,ms.status_date AS exp_status_date,ms.start_date AS exp_start_date,
  CASE WHEN pt.u IS NOT NULL THEN pt.id
   WHEN (SELECT d FROM prm) IS NULL OR pm.u IS NOT NULL OR (fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長')) THEN NULL
   ELSE rh.id END AS exp_roster_id
 FROM cs LEFT JOIN ms ON ms.ucode=cs.u LEFT JOIN pm ON pm.u=cs.u LEFT JOIN fu ON fu.u=cs.u LEFT JOIN pt ON pt.u=cs.u LEFT JOIN rh ON rh.u=cs.u
$function$;

-- ===== 健檢與修正函式（簽名不變）=====
CREATE OR REPLACE FUNCTION public.workspace_employee_health(p_month text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 v_cur text; v_def text; v_m text; v_first date; v_last date; v_m12 text; v_months jsonb; v_out jsonb; v_d date; v_latest boolean;
BEGIN
 -- 補丁 166：預設月份 M＝workspace_last_initialized_month()（補丁 168，所有營業門市都建了名單才算）；職位基準日 D＝M 月底（workspace_master_position_cutoff）。
 v_cur:=to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM');
 v_def:=workspace_last_initialized_month();
 v_d:=workspace_master_position_cutoff();
 IF p_month IS NULL OR btrim(p_month)='' THEN
  v_m:=coalesce(v_def,v_cur);
 ELSIF p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID';
 ELSE v_m:=p_month; END IF;
 v_latest:=(v_m=coalesce(v_def,v_cur));
 v_first:=(v_m||'-01')::date; v_last:=(v_first+interval '1 month - 1 day')::date;
 v_m12:=to_char(v_first-interval '11 months','YYYY-MM');
 SELECT coalesce(jsonb_agg(x.ym ORDER BY x.ym DESC),'[]'::jsonb) INTO v_months FROM (
  SELECT DISTINCT year_month ym FROM monthly_staff_status WHERE year_month<=v_cur
  UNION SELECT v_m) x;

 WITH
 me AS (
  SELECT e.id,upper(btrim(e.employee_code)) ucode,e.employee_code raw_code,e.employee_name,e.store_id,e.position,e.current_position,e.employment_type,
   e.is_pharmacist,coalesce(e.is_active,false) act,e.employment_status,e.start_date,e.staff_type,e.created_at,
   s.store_code,s.store_name,s.is_active st_active,
   (coalesce(e.staff_type,'store')<>'hq' AND coalesce(s.store_code,'')<>'0000') in_scope
  FROM store_employees e LEFT JOIN stores s ON s.id=e.store_id WHERE e.employee_code IS NOT NULL),
 cs AS (
  SELECT ucode,CASE WHEN bool_or(act) THEN coalesce(bool_or(in_scope) FILTER (WHERE act),false) ELSE bool_or(in_scope) END in_scope
  FROM me GROUP BY ucode),
 mstc AS (SELECT me.* FROM me JOIN cs ON cs.ucode=me.ucode AND cs.in_scope),
 mst AS (SELECT * FROM mstc WHERE in_scope),
 ro AS (
  SELECT r.id,upper(btrim(r.employee_code)) ucode,r.employee_name,r.store_id,r.position,r.employment_type,coalesce(r.is_pharmacist,false) is_pharmacist,
   r.status,r.year_month,r.start_date,r.created_at,s.store_code,s.store_name,coalesce(r.is_acting_manager,false) rac
  FROM monthly_staff_status r JOIN stores s ON s.id=r.store_id
  WHERE r.employee_code IS NOT NULL AND s.store_code<>'0000' AND r.year_month BETWEEN v_m12 AND v_m
   AND NOT EXISTS (SELECT 1 FROM cs WHERE cs.ucode=upper(btrim(r.employee_code)) AND NOT cs.in_scope)),
 rm AS (SELECT * FROM ro WHERE year_month=v_m),
 ex AS (SELECT * FROM workspace_employee_expected(v_m,NULL) q),
 sd AS (SELECT * FROM workspace_employee_movement_state(v_d,NULL) q),
 pr AS (
  SELECT DISTINCT ON (m.id) m.id mid,m.ucode,m.employee_name mname,m.store_id,m.store_code,m.store_name,
   btrim(coalesce(m.current_position,m.position,'')) mpos,coalesce(m.employment_type,'') mtype,coalesce(m.is_pharmacist,false) mph,
   r.id rid,btrim(coalesce(r.position,'')) rpos,coalesce(r.employment_type,'') rtype,r.is_pharmacist rph,r.status rstatus
  FROM mst m JOIN rm r ON r.ucode=m.ucode AND r.store_id=m.store_id
  WHERE m.act
  ORDER BY m.id,(coalesce(r.employment_type,'')=coalesce(m.employment_type,'')) DESC,r.created_at DESC,r.id),
 u AS (
  -- A 名單有員編但沒主檔
  SELECT 'A'::text item,x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   '近 12 個月名單出現（'||x.year_month||'）、員工主檔沒有這個員編'::text detail,
   jsonb_build_object('year_month',x.year_month,'position',x.position,'employment_type',x.employment_type,'is_pharmacist',x.is_pharmacist,'start_date',x.start_date) data,
   md5(concat_ws('|',x.employee_name,x.store_id,x.position,x.employment_type,x.is_pharmacist,x.start_date)) fp,false fixable,NULL::uuid master_id
  FROM (SELECT DISTINCT ON (r.ucode) r.* FROM ro r WHERE NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode) ORDER BY r.ucode,r.year_month DESC,r.created_at DESC,r.id) x
  UNION ALL
  -- B 異動有員編但沒主檔
  SELECT 'B',x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   '異動紀錄有這個員編（最新：'||x.movement_type||' '||x.movement_date||'）、員工主檔沒有',
   jsonb_build_object('movement_type',x.movement_type,'movement_date',x.movement_date,
    'start_date',(SELECT min(h2.movement_date) FROM employee_movement_history h2 WHERE upper(btrim(h2.employee_code))=x.ucode AND h2.movement_type='onboarding')),
   md5(concat_ws('|',x.employee_name,x.store_id,x.movement_type,x.movement_date,x.id)),false,NULL::uuid
  FROM (SELECT * FROM (SELECT DISTINCT ON (upper(btrim(h.employee_code))) upper(btrim(h.employee_code)) ucode,h.employee_name,h.store_id,s.store_code,s.store_name,h.movement_type,h.movement_date,h.id
        FROM employee_movement_history h LEFT JOIN stores s ON s.id=h.store_id
        WHERE h.employee_code IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=upper(btrim(h.employee_code)))
        ORDER BY upper(btrim(h.employee_code)),h.movement_date DESC,h.created_at DESC,h.id) l
        WHERE coalesce(l.store_code,'')<>'0000') x
  UNION ALL
  -- C 同員編多筆在職主檔（一個員編一列，列出每一筆主檔）
  SELECT 'C',x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   '有 '||x.n||' 筆在職主檔',
   jsonb_build_object('masters',x.masters),
   md5(x.fpsrc),false,NULL::uuid
  FROM (SELECT DISTINCT ON (m.ucode) m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,g.n,g.masters,g.fpsrc
        FROM mstc m JOIN (
          SELECT ucode,count(*) n,
           jsonb_agg(jsonb_build_object('id',id,'store_code',store_code,'store_name',store_name,'employee_name',employee_name,'position',coalesce(current_position,position),'employment_type',employment_type) ORDER BY created_at,id) masters,
           string_agg(id::text||':'||coalesce(store_id::text,''),',' ORDER BY id) fpsrc
          FROM mstc WHERE act GROUP BY ucode HAVING count(*)>1) g ON g.ucode=m.ucode
        WHERE m.act ORDER BY m.ucode,m.created_at,m.id) x
  UNION ALL
  -- D 在職主檔但名單沒有
  SELECT 'D',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   v_m||' 名單沒有這個人（主檔在職，到職日 '||coalesce(m.start_date::text,'未填')||'）',
   jsonb_build_object('start_date',m.start_date),
   md5(concat_ws('|',m.id,m.store_id,m.employee_name,m.start_date)),false,m.id
  FROM mst m
  WHERE m.act AND m.employment_status='active' AND m.store_id IS NOT NULL AND (m.start_date IS NULL OR m.start_date<=v_last)
   AND EXISTS (SELECT 1 FROM rm WHERE rm.store_id=m.store_id)
   AND NOT EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode)
  UNION ALL
  -- E 名單有但主檔已離職或停用
  SELECT 'E',x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   v_m||' 名單有這個人，但主檔沒有任何在職的一筆',
   jsonb_build_object('masters',(SELECT jsonb_agg(jsonb_build_object('id',m.id,'store_code',m.store_code,'is_active',m.act,'employment_status',m.employment_status) ORDER BY m.created_at,m.id) FROM me m WHERE m.ucode=x.ucode)),
   md5(concat_ws('|',x.employee_name,x.store_id,(SELECT string_agg(m.id::text||m.act::text||coalesce(m.employment_status,''),',' ORDER BY m.id) FROM me m WHERE m.ucode=x.ucode))),false,NULL::uuid
  FROM (SELECT DISTINCT ON (r.ucode) r.* FROM rm r
        WHERE EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode) AND NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode AND me.act)
        ORDER BY r.ucode,r.created_at DESC,r.id) x
  UNION ALL
  -- F 主檔門市與異動不同（補丁 166：改與「到今天為止最新的入職／調店異動＋尚未結束的雙店任職」比，用 store_id 不比名稱；沒有入職／調店異動者不比）
  SELECT 'F',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '門市：主檔在「'||coalesce(m.store_name,m.store_code)||'」→ 依最新調店異動應在「'||(SELECT string_agg(s.store_name,'、' ORDER BY s.store_name) FROM stores s WHERE s.id=ANY(x.exp_store_ids))||'」（異動日 '||x.exp_store_date||'）',
   jsonb_build_object('master_id',m.id,'exp_store_ids',to_jsonb(x.exp_store_ids),'exp_store_date',x.exp_store_date,
    'exp_store_names',(SELECT jsonb_agg(s.store_name ORDER BY s.store_name) FROM stores s WHERE s.id=ANY(x.exp_store_ids))),
   md5(concat_ws('|',m.id,m.store_id,array_to_string(x.exp_store_ids,','))),false,m.id
  FROM mst m JOIN ex x ON x.employee_code=m.ucode
  WHERE m.act AND m.store_id IS NOT NULL AND x.exp_store_ids IS NOT NULL AND NOT (m.store_id=ANY(x.exp_store_ids))
  UNION ALL
  -- G 姓名不同
  SELECT 'G',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '主檔姓名「'||m.employee_name||'」，名單姓名「'||(SELECT r.employee_name FROM rm r WHERE r.ucode=m.ucode ORDER BY r.created_at DESC,r.id LIMIT 1)||'」',
   jsonb_build_object('master_name',m.employee_name,'roster_name',(SELECT r.employee_name FROM rm r WHERE r.ucode=m.ucode ORDER BY r.created_at DESC,r.id LIMIT 1)),
   md5(concat_ws('|',m.id,m.employee_name,(SELECT string_agg(DISTINCT btrim(r.employee_name),',') FROM rm r WHERE r.ucode=m.ucode))),false,m.id
  FROM mst m
  WHERE m.act AND EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode)
   AND NOT EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode AND btrim(rm.employee_name)=btrim(m.employee_name))
  UNION ALL
  -- H 職位與異動不一致（補丁 166：應有值由 workspace_employee_expected 決定，職位規則在補丁 168 的函式裡，這裡只比對）
  SELECT 'H',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   CASE
    WHEN x.exp_pos_source='part_time' THEN '兼職職稱：主檔「'||m.mpos||'」→ 名單為「'||x.exp_position||'」'||CASE WHEN rr.status='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END
    WHEN x.exp_pos_source='promotion' THEN '職位：主檔「'||m.mpos||'」→ 依異動應為「'||x.exp_position||'」（'||x.exp_pos_date||' 升職，基準日 '||v_d||'）'
    WHEN x.exp_pos_source='revert' THEN '職位：主檔「'||m.mpos||'」→ 依異動應維持「'||x.exp_position||'」（'||x.exp_pos_date||' 升職尚未初始化，該月名單建立後才更新主檔）'
    WHEN x.exp_pos_source='roster_history' AND m.mpos='代理店長' THEN '職位：主檔寫成「代理店長」→ 沒有異動可推算，依名單最近的非代理職位為「'||x.exp_position||'」'||CASE WHEN rr.status='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END
    WHEN x.exp_pos_source='roster_history' THEN '職位：主檔「'||m.mpos||'」，名單最近為「'||x.exp_position||'」，沒有升職異動可推算，請補登異動或到員工管理確認'
    ELSE '主檔職位為「代理店長」，沒有異動可推算，請人工指定' END
   ||CASE WHEN m.mpos='代理店長' AND x.exp_pos_source IN('promotion','revert') THEN '（代理店長不是職稱，只記代理身分）' ELSE '' END,
   jsonb_build_object('master_id',m.id,'roster_id',CASE WHEN x.exp_pos_source IN('part_time','roster_history') THEN x.exp_roster_id END,'old',m.mpos,'new',x.exp_position,
    'source',x.exp_pos_source,'exp_pos_date',x.exp_pos_date,'cutoff_date',v_d,'roster_status',CASE WHEN x.exp_pos_source IN('part_time','roster_history') THEN rr.status END,'roster_month',CASE WHEN x.exp_pos_source IN('part_time','roster_history') THEN rr.year_month END,
    'exp_acting',x.exp_acting),
   md5(concat_ws('|',m.id,m.mpos,x.exp_position,x.exp_pos_source)),
   v_latest AND v_d IS NOT NULL AND x.exp_position IS NOT NULL AND x.exp_position<>'' AND (
    x.exp_pos_source='promotion'
    -- revert：168 的 sync 只在主檔職位正是「最早一筆未生效升職的新職位」時才會退回；主檔是其他值（例如人工改過）就不列為可修，改請到員工管理處理。
    OR (x.exp_pos_source='revert' AND m.mpos IS NOT DISTINCT FROM (SELECT h.new_value FROM employee_movement_history h
         WHERE upper(btrim(h.employee_code))=m.ucode AND h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長' AND h.movement_date>v_d
         ORDER BY h.movement_date,h.created_at,h.id LIMIT 1))
    OR (x.exp_pos_source='part_time' AND rr.status='confirmed')
    OR (x.exp_pos_source='roster_history' AND m.mpos='代理店長' AND rr.status='confirmed')),
   m.id
  FROM (SELECT m0.*,btrim(coalesce(m0.current_position,m0.position,'')) mpos FROM mst m0) m
  JOIN ex x ON x.employee_code=m.ucode
  LEFT JOIN ro rr ON rr.id=x.exp_roster_id
  WHERE m.act AND m.store_id IS NOT NULL
   AND CASE
    WHEN x.exp_pos_source IN('promotion','revert') THEN coalesce(m.employment_type,'full_time')<>'part_time' AND m.mpos<>x.exp_position
    WHEN x.exp_pos_source='part_time' THEN rr.store_id=m.store_id AND m.mpos<>x.exp_position
    WHEN x.exp_pos_source='roster_history' THEN coalesce(m.employment_type,'full_time')<>'part_time' AND m.mpos<>x.exp_position
    ELSE v_d IS NOT NULL AND m.mpos='代理店長' END
  UNION ALL
  -- I 正兼職不同
  SELECT 'I',p.ucode,p.mname,p.store_id,p.store_code,p.store_name,
   '主檔「'||CASE p.mtype WHEN 'full_time' THEN '正職' WHEN 'part_time' THEN '兼職' ELSE p.mtype END||'」，名單「'||CASE p.rtype WHEN 'full_time' THEN '正職' WHEN 'part_time' THEN '兼職' ELSE p.rtype END||'」'||CASE WHEN p.rstatus='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END,
   jsonb_build_object('master_id',p.mid,'roster_id',p.rid,'old',p.mtype,'new',p.rtype,'roster_status',p.rstatus),
   md5(concat_ws('|',p.mid,p.mtype,p.rtype)),(v_latest AND p.rstatus='confirmed' AND p.rtype IN('full_time','part_time')),p.mid
  FROM pr p WHERE p.mtype<>p.rtype
  UNION ALL
  -- N 藥師身分不同
  SELECT 'N',p.ucode,p.mname,p.store_id,p.store_code,p.store_name,
   '主檔「'||CASE WHEN p.mph THEN '藥師' ELSE '非藥師' END||'」，名單「'||CASE WHEN p.rph THEN '藥師' ELSE '非藥師' END||'」'||CASE WHEN p.rstatus='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END,
   jsonb_build_object('master_id',p.mid,'roster_id',p.rid,'old',p.mph::text,'new',p.rph::text,'roster_status',p.rstatus),
   md5(concat_ws('|',p.mid,p.mph,p.rph)),(v_latest AND p.rstatus='confirmed'),p.mid
  FROM pr p WHERE p.mph<>p.rph
  UNION ALL
  -- S 名單與異動不一致（補丁 166 新增）：只比 M 月名單（預設月份），不動主檔、不給一鍵修正，只給「去處理」。原因碼 pos／acting／store／start／gone 可同列多個。
  SELECT 'S',z.ucode,z.employee_name,z.store_id,z.store_code,z.store_name,
   array_to_string(z.msgs,'；'),
   jsonb_build_object('roster_id',z.rid,'reasons',to_jsonb(z.codes),'roster_position',z.rpos,'roster_acting',z.rac,'roster_start_date',z.start_date,'exp_position',z.exp_position),
   md5(concat_ws('|',z.rid,array_to_string(z.codes,','),z.rpos,z.rac,z.store_id,z.start_date)),false,NULL::uuid
  FROM (
   SELECT y.*,
    array_remove(ARRAY[CASE WHEN y.c_pos THEN 'pos' END,CASE WHEN y.c_acting THEN 'acting' END,CASE WHEN y.c_store THEN 'store' END,CASE WHEN y.c_start THEN 'start' END,CASE WHEN y.c_gone THEN 'gone' END],NULL) codes,
    array_remove(ARRAY[
     CASE WHEN y.c_pos THEN '名單職位「'||y.rpos||'」'||CASE WHEN y.exp_position IS NOT NULL AND y.exp_pos_source IN('promotion','revert') THEN '，依異動應為「'||y.exp_position||'」' ELSE '，代理店長不是職稱' END END,
     CASE WHEN y.c_acting THEN CASE WHEN y.rac THEN '名單標了代理店長，異動顯示目前沒有代理' ELSE '名單未標代理店長，異動顯示 '||v_d||' 時仍在代理' END END,
     CASE WHEN y.c_store THEN '名單門市「'||y.store_name||'」不在依異動應在的門市' END,
     CASE WHEN y.c_start THEN '名單到職日 '||y.start_date||'，到職異動為 '||y.exp_start_date END,
     CASE WHEN y.c_gone THEN '異動顯示 '||y.gone_date||' 已離職，仍在 '||v_m||' 名單' END],NULL) msgs
   FROM (
    SELECT r.id rid,r.ucode,r.employee_name,r.store_id,r.store_code,r.store_name,btrim(coalesce(r.position,'')) rpos,r.rac,r.start_date,x.exp_position,x.exp_pos_source,x.exp_start_date,sx.status_date gone_date,
     (r.employment_type IS DISTINCT FROM 'part_time' AND btrim(coalesce(r.position,'')) NOT IN('兼職助理','兼職專員','兼職藥師')
      AND ((x.exp_pos_source IN('promotion','revert') AND btrim(coalesce(r.position,''))<>x.exp_position) OR btrim(coalesce(r.position,''))='代理店長')) c_pos,
     (r.rac IS DISTINCT FROM workspace_acting_active(r.ucode,r.store_id,v_d)) c_acting,
     (sx.store_ids IS NOT NULL AND NOT (r.store_id=ANY(sx.store_ids))) c_store,
     (r.start_date IS NOT NULL AND x.exp_start_date IS NOT NULL AND r.start_date<>x.exp_start_date) c_start,
     (sx.status='resigned' AND sx.status_date<v_first) c_gone
    FROM rm r JOIN ex x ON x.employee_code=r.ucode LEFT JOIN sd sx ON sx.ucode=r.ucode
    WHERE v_latest AND v_d IS NOT NULL) y) z
  WHERE cardinality(z.codes)>0
  UNION ALL
  SELECT 'J',m.ucode,m.employee_name,NULL::uuid,NULL::text,NULL::text,'在職門市人員，但主檔沒有門市',
   '{}'::jsonb,md5(concat_ws('|',m.id,m.employee_name)),false,m.id
  FROM mst m WHERE m.act AND m.store_id IS NULL
  UNION ALL
  -- K 狀態矛盾
  SELECT 'K',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '在職旗標 '||CASE WHEN m.act THEN '是' ELSE '否' END||'，但狀態是 '||coalesce(m.employment_status,'空'),
   jsonb_build_object('is_active',m.act,'employment_status',m.employment_status),
   md5(concat_ws('|',m.id,m.act,m.employment_status)),false,m.id
  FROM mst m WHERE (m.act AND m.employment_status='resigned') OR (NOT m.act AND m.employment_status='active')
  UNION ALL
  -- M 狀態與異動不一致（補丁 166：取代原本「最新異動是離職但主檔仍在職」）：異動推算是離職但仍有在職列；推算是留停但在職列仍是 active；推算是在職但全部主檔列都已離職或停用
  SELECT 'M',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   CASE WHEN x.exp_status='resigned' THEN '狀態：異動顯示 '||x.exp_status_date||' 已離職，主檔仍是在職'
    ELSE '狀態：異動顯示 '||x.exp_status_date||' 起留職停薪，主檔仍是在職' END,
   jsonb_build_object('master_id',m.id,'exp_status',x.exp_status,'exp_status_date',x.exp_status_date,'employment_status',m.employment_status,'is_active',m.act),
   md5(concat_ws('|',m.ucode,x.exp_status,x.exp_status_date,m.id,m.act,m.employment_status)),false,m.id
  FROM mst m JOIN ex x ON x.employee_code=m.ucode
  WHERE m.act AND ((x.exp_status='resigned') OR (x.exp_status='leave_without_pay' AND m.employment_status='active'))
  UNION ALL
  SELECT 'M',y.ucode,y.employee_name,y.store_id,y.store_code,y.store_name,
   '狀態：異動顯示目前在職（'||x.exp_status_date||'），但主檔沒有任何在職的一筆',
   jsonb_build_object('master_id',y.id,'exp_status',x.exp_status,'exp_status_date',x.exp_status_date,'employment_status',y.employment_status,'is_active',y.act),
   md5(concat_ws('|',y.ucode,x.exp_status,x.exp_status_date,(SELECT string_agg(z.id::text||z.act::text||coalesce(z.employment_status,''),',' ORDER BY z.id) FROM mstc z WHERE z.ucode=y.ucode))),false,y.id
  FROM (SELECT DISTINCT ON (c.ucode) c.* FROM mstc c ORDER BY c.ucode,c.created_at DESC,c.id) y
  JOIN ex x ON x.employee_code=y.ucode
  WHERE x.exp_status='active' AND NOT EXISTS (SELECT 1 FROM mstc z WHERE z.ucode=y.ucode AND z.act)
  UNION ALL
  -- Q 到職日缺漏或與異動不同（補丁 166：缺漏者由補丁 167b 補回；之後新增者靠「去處理」）
  SELECT 'Q',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   CASE WHEN m.start_date IS NULL THEN '到職日：主檔空白'||CASE WHEN x.exp_start_date IS NOT NULL THEN '，到職異動為 '||x.exp_start_date ELSE '，沒有到職異動可參考' END
    ELSE '到職日：主檔 '||m.start_date||'，到職異動為 '||x.exp_start_date END,
   jsonb_build_object('master_id',m.id,'reason',CASE WHEN m.start_date IS NULL THEN 'missing' ELSE 'differs' END,'start_date',m.start_date,'exp_start_date',x.exp_start_date),
   md5(concat_ws('|',m.id,m.start_date,x.exp_start_date)),false,m.id
  FROM mst m LEFT JOIN ex x ON x.employee_code=m.ucode
  WHERE m.act AND (m.start_date IS NULL OR (x.exp_start_date IS NOT NULL AND x.exp_start_date<>m.start_date))
  UNION ALL
  -- O 員編格式異常
  SELECT 'O',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,'員編「'||m.raw_code||'」不符合 FK 格式',
   '{}'::jsonb,md5(concat_ws('|',m.id,m.raw_code)),false,m.id
  FROM mst m WHERE m.raw_code !~ '^FK[A-Z]*[0-9]+$'
  UNION ALL
  -- R 停用門市上的在職主檔
  SELECT 'R',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,'在職主檔所在門市已停用',
   '{}'::jsonb,md5(concat_ws('|',m.id,m.store_id)),false,m.id
  FROM mst m WHERE m.act AND m.store_id IS NOT NULL AND m.st_active IS FALSE
 ),
 -- 同 (item,員編,門市) 只留一列（不再提醒標記的鍵）
 d AS (
  SELECT DISTINCT ON (item,ucode,coalesce(store_id,'00000000-0000-0000-0000-000000000000'::uuid)) *
  FROM u ORDER BY item,ucode,coalesce(store_id,'00000000-0000-0000-0000-000000000000'::uuid),master_id),
 f AS (
  SELECT d.*,a.reason a_reason,a.created_by a_by,a.created_at a_at,a.fingerprint a_fp,pf.full_name a_name,
   (a.id IS NOT NULL AND a.fingerprint=d.fp) acked,(a.id IS NOT NULL AND a.fingerprint<>d.fp) ack_changed,
   array_position(ARRAY['A','B','C','D','E','F','G','H','I','N','S','J','K','M','Q','O','R'],d.item) ord
  FROM d LEFT JOIN employee_health_acks a ON a.item=d.item AND a.employee_code=d.ucode AND a.store_id IS NOT DISTINCT FROM d.store_id
  LEFT JOIN profiles pf ON pf.id=a.created_by),
 cnt AS (
  SELECT i.item,count(f.item) FILTER (WHERE NOT f.acked) open_n,count(f.item) FILTER (WHERE f.acked) acked_n,count(f.item) FILTER (WHERE f.ack_changed) changed_n
  FROM unnest(ARRAY['A','B','C','D','E','F','G','H','I','N','S','J','K','M','Q','O','R']) WITH ORDINALITY i(item,o) LEFT JOIN f ON f.item=i.item GROUP BY i.item,i.o ORDER BY i.o)
 SELECT jsonb_build_object(
  'month',v_m,'default_month',coalesce(v_def,v_cur),'is_latest_month',v_latest,'cutoff_date',v_d,'months',v_months,
  'counts',(SELECT jsonb_object_agg(item,jsonb_build_object('open',open_n,'acked',acked_n,'changed',changed_n)) FROM cnt),
  'total_open',(SELECT coalesce(sum(open_n),0) FROM cnt),
  'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'item',f.item,'employee_code',f.ucode,'employee_name',f.employee_name,'store_id',f.store_id,'store_code',f.store_code,'store_name',f.store_name,
     'detail',f.detail,'data',f.data,'fingerprint',f.fp,'fixable',f.fixable,'master_id',f.master_id,'acked',f.acked,'ack_changed',f.ack_changed,
     'ack',CASE WHEN f.a_fp IS NULL THEN NULL ELSE jsonb_build_object('reason',f.a_reason,'created_by',f.a_by,'created_by_name',f.a_name,'created_at',f.a_at) END)
     ORDER BY f.ord,f.store_code NULLS FIRST,f.ucode) FROM f),'[]'::jsonb)
 ) INTO v_out;
 RETURN v_out;
END $$;

CREATE OR REPLACE FUNCTION public.workspace_employee_health_fix(p_actor uuid,p_month text,p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 it jsonb; v_item text; v_code text; v_master uuid; v_roster uuid; v_old text; v_new text;
 me record; ro record; ex record; sc text; cur_v text; ros_v text; res jsonb:='[]'::jsonb; n_upd integer:=0; n_skip integer:=0; reason text; flds jsonb;
 v_def text; v_cur text; b record; snap jsonb; fld text; ov text; nv text;
BEGIN
 IF p_actor IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)=0 OR jsonb_array_length(p_items)>500 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('employee_health_fix'));
 -- 補丁 166：只有「最後已初始化月份 M」可以一鍵更新（避免拿舊月份的名單改現在的主檔）。
 v_cur:=to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM');
 v_def:=workspace_last_initialized_month();
 FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
  reason:=NULL; flds:='[]'::jsonb; v_roster:=NULL;
  v_item:=it->>'item'; v_code:=upper(btrim(coalesce(it->>'employee_code','')));
  v_old:=it->>'old'; v_new:=it->>'new';
  BEGIN v_master:=(it->>'master_id')::uuid; v_roster:=nullif(it->>'roster_id','')::uuid;
  EXCEPTION WHEN OTHERS THEN v_master:=NULL; v_roster:=NULL; reason:='invalid_item'; END;
  IF reason IS NULL AND (v_item IS NULL OR v_item NOT IN('H','I','N')) THEN reason:='invalid_item';
  ELSIF reason IS NULL AND (v_master IS NULL OR v_code='') THEN reason:='invalid_item';
  ELSIF reason IS NULL AND v_item IN('I','N') AND v_roster IS NULL THEN reason:='invalid_item';
  END IF;
  IF reason IS NULL THEN
   SELECT * INTO me FROM store_employees WHERE id=v_master FOR UPDATE;
   IF NOT FOUND THEN reason:='master_missing'; END IF;
  END IF;
  IF reason IS NULL THEN
   SELECT store_code INTO sc FROM stores WHERE id=me.store_id;
   IF upper(btrim(me.employee_code))<>v_code THEN reason:='mismatch';
   ELSIF coalesce(me.staff_type,'store')='hq' OR coalesce(sc,'')='0000' OR me.store_id IS NULL THEN reason:='out_of_scope';
   ELSIF NOT coalesce(me.is_active,false) THEN reason:='master_inactive';
   ELSIF v_def IS NULL OR p_month<>v_def THEN reason:='not_latest_month';
   END IF;
  END IF;
  IF reason IS NULL AND v_item='H' THEN
   -- H：伺服器端重算應有值（不信任前端），依來源分兩種修法。
   cur_v:=btrim(coalesce(me.current_position,me.position,''));
   SELECT * INTO ex FROM workspace_employee_expected(p_month,v_code) LIMIT 1;
   IF NOT FOUND OR ex.exp_position IS NULL OR ex.exp_position='' THEN reason:='not_fixable';
   ELSIF ex.exp_pos_source IN('promotion','revert') THEN
    IF coalesce(me.employment_type,'full_time')='part_time' THEN reason:='not_fixable';
    ELSIF cur_v IS DISTINCT FROM v_old THEN reason:='master_changed';
    ELSIF ex.exp_position IS DISTINCT FROM v_new THEN reason:='expected_changed';
    ELSIF cur_v=ex.exp_position THEN reason:='already_same';
    ELSE
     -- 依異動更新主檔：呼叫補丁 168 的同步函式（職位規則只在那裡）；同步後主檔仍不符就回滾這一筆。
     SELECT coalesce(jsonb_object_agg(s.id::text,jsonb_build_object('position',s.position,'current_position',s.current_position,'last_promotion_date',s.last_promotion_date::text,'newbie_level',s.newbie_level)),'{}'::jsonb)
      INTO snap FROM store_employees s WHERE upper(btrim(s.employee_code))=v_code;
     BEGIN
      PERFORM workspace_employee_master_position_sync(v_code);
      SELECT * INTO me FROM store_employees WHERE id=v_master;
      IF btrim(coalesce(me.current_position,me.position,'')) IS DISTINCT FROM ex.exp_position THEN RAISE EXCEPTION 'EH_SYNC_NOEFFECT'; END IF;
      FOR b IN SELECT s.* FROM store_employees s WHERE snap ? s.id::text LOOP
       FOR fld,ov,nv IN SELECT t.f,t.o,t.n FROM (VALUES
         ('position',snap->(b.id::text)->>'position',b.position),('current_position',snap->(b.id::text)->>'current_position',b.current_position),
         ('last_promotion_date',snap->(b.id::text)->>'last_promotion_date',b.last_promotion_date::text),('newbie_level',snap->(b.id::text)->>'newbie_level',b.newbie_level)) t(f,o,n)
        WHERE t.o IS DISTINCT FROM t.n LOOP
        INSERT INTO employee_health_fix_log(item,employee_code,master_id,field,old_value,new_value,roster_id,year_month,actor) VALUES ('H',v_code,b.id,fld,ov,nv,NULL,p_month,p_actor);
        IF b.id=v_master THEN flds:=flds||to_jsonb(fld); END IF;
       END LOOP;
      END LOOP;
     EXCEPTION WHEN raise_exception THEN
      IF SQLERRM='EH_SYNC_NOEFFECT' THEN reason:='sync_no_effect'; flds:='[]'::jsonb; ELSE RAISE; END IF;
     END;
    END IF;
   ELSIF ex.exp_pos_source IN('part_time','roster_history') THEN
    -- 依名單更新主檔：兼職職稱以名單為準；主檔寫成「代理店長」且無異動可推算者，用名單最近的非代理職位（使用者決定 U3）。
    IF ex.exp_pos_source='roster_history' AND cur_v<>'代理店長' THEN reason:='not_fixable';
    ELSIF coalesce(me.employment_type,'full_time')='part_time' AND ex.exp_pos_source='roster_history' THEN reason:='not_fixable';
    ELSIF v_roster IS NULL THEN reason:='invalid_item';
    ELSE
     SELECT * INTO ro FROM monthly_staff_status WHERE id=v_roster FOR SHARE;
     IF NOT FOUND THEN reason:='roster_missing';
     ELSIF upper(btrim(coalesce(ro.employee_code,'')))<>v_code OR v_roster IS DISTINCT FROM ex.exp_roster_id
      OR (ex.exp_pos_source='part_time' AND (ro.year_month<>p_month OR ro.store_id IS DISTINCT FROM me.store_id)) THEN reason:='mismatch';
     ELSIF ro.status IS DISTINCT FROM 'confirmed' THEN reason:='not_confirmed';
     ELSIF btrim(coalesce(ro.position,'')) IS DISTINCT FROM v_new THEN reason:='roster_changed';
     ELSIF cur_v IS DISTINCT FROM v_old THEN reason:='master_changed';
     ELSIF cur_v=v_new THEN reason:='already_same';
     ELSIF v_new='' THEN reason:='empty_value';
     ELSE
      INSERT INTO employee_health_fix_log(item,employee_code,master_id,field,old_value,new_value,roster_id,year_month,actor) VALUES
       ('H',v_code,me.id,'position',me.position,v_new,ro.id,p_month,p_actor),
       ('H',v_code,me.id,'current_position',me.current_position,v_new,ro.id,p_month,p_actor);
      UPDATE store_employees SET position=v_new,current_position=v_new WHERE id=me.id;
      flds:=jsonb_build_array('position','current_position');
     END IF;
    END IF;
   ELSE reason:='not_fixable';
   END IF;
  ELSIF reason IS NULL THEN
   -- I 正兼職、N 藥師：沿用 151 的邏輯（名單已確認、更新前重新比對）。
   SELECT * INTO ro FROM monthly_staff_status WHERE id=v_roster FOR SHARE;
   IF NOT FOUND THEN reason:='roster_missing';
   ELSIF upper(btrim(coalesce(ro.employee_code,'')))<>v_code OR ro.year_month<>p_month OR ro.store_id IS DISTINCT FROM me.store_id THEN reason:='mismatch';
   ELSIF ro.status IS DISTINCT FROM 'confirmed' THEN reason:='not_confirmed';
   END IF;
   IF reason IS NULL THEN
    IF v_item='I' THEN cur_v:=coalesce(me.employment_type,''); ros_v:=coalesce(ro.employment_type,'');
    ELSE cur_v:=coalesce(me.is_pharmacist,false)::text; ros_v:=coalesce(ro.is_pharmacist,false)::text; END IF;
    IF ros_v IS DISTINCT FROM v_new THEN reason:='roster_changed';
    ELSIF cur_v IS DISTINCT FROM v_old THEN reason:='master_changed';
    ELSIF cur_v=ros_v THEN reason:='already_same';
    ELSIF ros_v='' OR (v_item='I' AND ros_v NOT IN('full_time','part_time')) THEN reason:='empty_value';
    ELSIF v_item='I' THEN
     INSERT INTO employee_health_fix_log(item,employee_code,master_id,field,old_value,new_value,roster_id,year_month,actor) VALUES
      ('I',v_code,me.id,'employment_type',me.employment_type,ros_v,ro.id,p_month,p_actor);
     UPDATE store_employees SET employment_type=ros_v WHERE id=me.id;
     flds:=jsonb_build_array('employment_type');
    ELSE
     INSERT INTO employee_health_fix_log(item,employee_code,master_id,field,old_value,new_value,roster_id,year_month,actor) VALUES
      ('N',v_code,me.id,'is_pharmacist',me.is_pharmacist::text,ros_v,ro.id,p_month,p_actor);
     UPDATE store_employees SET is_pharmacist=ros_v::boolean WHERE id=me.id;
     flds:=jsonb_build_array('is_pharmacist');
    END IF;
   END IF;
  END IF;
  IF reason IS NULL THEN
   n_upd:=n_upd+1;
   res:=res||jsonb_build_object('item',v_item,'employee_code',v_code,'master_id',v_master,'status','updated','reason',NULL,'fields',flds);
  ELSE
   n_skip:=n_skip+1;
   res:=res||jsonb_build_object('item',v_item,'employee_code',v_code,'master_id',v_master,'status','skipped','reason',reason,'fields','[]'::jsonb);
  END IF;
 END LOOP;
 RETURN jsonb_build_object('month',p_month,'updated',n_upd,'skipped',n_skip,'results',res);
END $$;

REVOKE ALL ON FUNCTION public.workspace_employee_movement_state(date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_movement_state(date,text) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_employee_expected(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_expected(text,text) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_employee_health(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_health(text) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_employee_health_fix(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_health_fix(uuid,text,jsonb) TO service_role;

-- ===== 不再提醒標記：項目代碼加入 S（名單與異動不一致）=====
DO $ck$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='public.employee_health_acks'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%''A''%' LOOP
    EXECUTE format('ALTER TABLE public.employee_health_acks DROP CONSTRAINT %I',c);
  END LOOP;
  ALTER TABLE public.employee_health_acks ADD CONSTRAINT employee_health_acks_item_check CHECK (item IN ('A','B','C','D','E','F','G','H','I','N','S','J','K','M','Q','O','R'));
END $ck$;

COMMIT;
