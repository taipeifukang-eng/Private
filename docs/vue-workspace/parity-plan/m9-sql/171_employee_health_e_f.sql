-- M9 正式區補丁 171：員工主檔健檢 E／F 假警報修正＋S 加「離職但名單狀態不是離職」（2026-12-20 使用者決定）。
-- **只寫檔未套用，不連正式區；套用要使用者逐次同意。** 前置：補丁 166 已套用（health 本文 md5 = 011937e8dfa259c9025ac776fe42c21b）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261220100000_employee_health_e_f.sql，函式本文與 DEV 逐字相同。
-- 白話（只改 workspace_employee_health 一支函式，其餘三支與資料表都不動；不改任何資料）：
--   E「名單有但主檔已離職或停用」：離職（resignation 異動，或主檔離職狀態／最後異動日）落在該名單月份內（含）或之後的人，本來就該在那個月名單，不再列 E；E 只留「名單月份開始前就已離職或停用，卻還在名單上」的人。
--   S「名單與異動不一致」新增原因碼 resign：該月內有離職異動，但名單的 monthly_status 不是 resigned（例：離職日已過、名單仍是整月或草稿）。
--   F「主檔門市與異動不同」：主檔門市等於「已確認、生效日在基準日 D 之後」的調店目的門市時不列 F（employee_movement_history 的 store_transfer，或 store_transfer_requests status=confirmed 且 effective_date > D）。
-- 備份：被替換的函式完整定義存 public._m9_backup_171_fn（rollback 用）。授權仍只給 service_role。
-- 預檢（唯讀）：171_employee_health_e_f.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE h_health text;
BEGIN
  IF to_regprocedure('public.workspace_employee_health(text)') IS NULL OR to_regprocedure('public.workspace_employee_expected(text,text)') IS NULL OR to_regprocedure('public.workspace_employee_movement_state(date,text)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少補丁 166 的健檢函式，請先套補丁 166';
  END IF;
  IF to_regclass('public.store_transfer_requests') IS NULL OR to_regclass('public.employee_movement_history') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 store_transfer_requests 或 employee_movement_history'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='store_employees' AND column_name='last_movement_date')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='store_employees' AND column_name='last_movement_type') THEN RAISE EXCEPTION '前置檢查失敗：store_employees 缺少 last_movement_date／last_movement_type'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO h_health FROM pg_proc WHERE oid=to_regprocedure('public.workspace_employee_health(text)');
  IF h_health NOT IN ('011937e8dfa259c9025ac776fe42c21b','b799bc0d5be327c600a5fa41bb8be419') THEN RAISE EXCEPTION '前置檢查失敗：workspace_employee_health 本文 md5=%，不是 166 版（011937e8dfa259c9025ac776fe42c21b）也不是 171 版（b799bc0d5be327c600a5fa41bb8be419），已中止、未做任何修改',h_health; END IF;
  CREATE TABLE IF NOT EXISTS public._m9_backup_171_fn (fn_name text PRIMARY KEY, definition text NOT NULL, prosrc_md5 text NOT NULL, backed_up_at timestamptz NOT NULL DEFAULT now());
  ALTER TABLE public._m9_backup_171_fn ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_171_fn FROM PUBLIC, anon, authenticated;
  -- 只在目前還是 166 版時備份、已有就不覆蓋（可重複執行）
  IF h_health='011937e8dfa259c9025ac776fe42c21b' THEN INSERT INTO public._m9_backup_171_fn(fn_name,definition,prosrc_md5) VALUES ('workspace_employee_health',pg_get_functiondef(to_regprocedure('public.workspace_employee_health(text)')),h_health) ON CONFLICT (fn_name) DO NOTHING; END IF;
END
$guard$;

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
   e.is_pharmacist,coalesce(e.is_active,false) act,e.employment_status,e.start_date,e.staff_type,e.created_at,e.last_movement_date,e.last_movement_type,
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
   r.status,r.year_month,r.start_date,r.created_at,s.store_code,s.store_name,coalesce(r.is_acting_manager,false) rac,r.monthly_status rms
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
         -- 補丁 171：離職落在名單月份內（含）或之後的人本來就該在這個月名單，不列 E（名單狀態與離職異動不一致者改由 S 的 resign 處理）；E 只留名單月份開始前就已離職或停用的人
         AND NOT EXISTS (SELECT 1 FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=r.ucode AND h.movement_type='resignation' AND h.movement_date>=v_first)
         AND NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode AND me.last_movement_date>=v_first AND (me.employment_status='resigned' OR me.last_movement_type='resignation'))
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
   -- 補丁 171：主檔門市等於「已確認、生效日在基準日 D 之後」的調店目的門市時不列 F（主檔已先搬到未來生效的門市）
   AND NOT EXISTS (SELECT 1 FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=m.ucode AND h.movement_type='store_transfer' AND h.store_id=m.store_id AND h.movement_date>v_d)
   AND NOT EXISTS (SELECT 1 FROM store_transfer_requests t WHERE upper(btrim(t.employee_code))=m.ucode AND t.status='confirmed' AND t.to_store_id=m.store_id AND t.effective_date>v_d)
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
   jsonb_build_object('roster_id',z.rid,'reasons',to_jsonb(z.codes),'roster_position',z.rpos,'roster_acting',z.rac,'roster_start_date',z.start_date,'roster_monthly_status',z.rms,'exp_position',z.exp_position),
   md5(concat_ws('|',z.rid,array_to_string(z.codes,','),z.rpos,z.rac,z.store_id,z.start_date,z.rms)),false,NULL::uuid
  FROM (
   SELECT y.*,
    array_remove(ARRAY[CASE WHEN y.c_pos THEN 'pos' END,CASE WHEN y.c_acting THEN 'acting' END,CASE WHEN y.c_store THEN 'store' END,CASE WHEN y.c_start THEN 'start' END,CASE WHEN y.c_gone THEN 'gone' END,CASE WHEN y.c_resign THEN 'resign' END],NULL) codes,
    array_remove(ARRAY[
     CASE WHEN y.c_pos THEN '名單職位「'||y.rpos||'」'||CASE WHEN y.exp_position IS NOT NULL AND y.exp_pos_source IN('promotion','revert') THEN '，依異動應為「'||y.exp_position||'」' ELSE '，代理店長不是職稱' END END,
     CASE WHEN y.c_acting THEN CASE WHEN y.rac THEN '名單標了代理店長，異動顯示目前沒有代理' ELSE '名單未標代理店長，異動顯示 '||v_d||' 時仍在代理' END END,
     CASE WHEN y.c_store THEN '名單門市「'||y.store_name||'」不在依異動應在的門市' END,
     CASE WHEN y.c_start THEN '名單到職日 '||y.start_date||'，到職異動為 '||y.exp_start_date END,
     CASE WHEN y.c_gone THEN '異動顯示 '||y.gone_date||' 已離職，仍在 '||v_m||' 名單' END,
     CASE WHEN y.c_resign THEN '異動顯示 '||y.gone_date||' 離職，但名單狀態是「'||coalesce(y.rms,'空白')||'」不是離職' END],NULL) msgs
   FROM (
    SELECT r.id rid,r.ucode,r.employee_name,r.store_id,r.store_code,r.store_name,btrim(coalesce(r.position,'')) rpos,r.rac,r.rms,r.start_date,x.exp_position,x.exp_pos_source,x.exp_start_date,sx.status_date gone_date,
     (r.employment_type IS DISTINCT FROM 'part_time' AND btrim(coalesce(r.position,'')) NOT IN('兼職助理','兼職專員','兼職藥師')
      AND ((x.exp_pos_source IN('promotion','revert') AND btrim(coalesce(r.position,''))<>x.exp_position) OR btrim(coalesce(r.position,''))='代理店長')) c_pos,
     (r.rac IS DISTINCT FROM workspace_acting_active(r.ucode,r.store_id,v_d)) c_acting,
     (sx.store_ids IS NOT NULL AND NOT (r.store_id=ANY(sx.store_ids))) c_store,
     (r.start_date IS NOT NULL AND x.exp_start_date IS NOT NULL AND r.start_date<>x.exp_start_date) c_start,
     (sx.status='resigned' AND sx.status_date<v_first) c_gone,
     -- 補丁 171：該月內有離職異動，但名單狀態不是 resigned
     (sx.status='resigned' AND sx.status_date>=v_first AND sx.status_date<=v_last AND r.rms IS DISTINCT FROM 'resigned') c_resign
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


REVOKE ALL ON FUNCTION public.workspace_employee_health(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_health(text) TO service_role;
COMMIT;
