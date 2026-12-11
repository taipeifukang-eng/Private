-- 還原順序：144、143、142、141（本檔開頭會檢查 144 是否仍在使用）。
-- 還原補丁 143：兩支函式還原成補丁 80 版、刪雙店長函式與兩張表、employee_movement_history.dual_assignment_id、valid_movement_type 還原成原 8 種。
-- 還有任何雙店長異動（歷史列或未作廢的段）時會中止，請先用 workspace_dual_store_void 逐筆作廢。已作廢段的稽核紀錄會隨資料表刪除。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE h text; n integer; h144 text;
BEGIN
  SELECT md5(replace(prosrc,E'\r','')) INTO h144 FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)');
  IF h144='fa42a903ba96ee1ac6075314a9a4bb63' THEN RAISE EXCEPTION '還原中止：補丁 144（名單函式新版）仍在使用本補丁的欄位與函式，請先還原 144（還原順序：144、143、142、141）'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO h144 FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)');
  IF h144='24696fce644e3fac6b30f421343aab78' THEN RAISE EXCEPTION '還原中止：補丁 144（全門市初始化新版）仍在使用本補丁的欄位與函式，請先還原 144（還原順序：144、143、142、141）'; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_movement_update(uuid,uuid,jsonb)');
  IF h IS NOT NULL AND h NOT IN ('c0a6174fb62b401a742c27946e3c05c2','8e1fc27c0dd26936dbb78897934d4c69') THEN RAISE EXCEPTION '還原中止：workspace_movement_update 本文 md5=%，不是補丁 80 版也不是 143 版', h; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_movement_delete(uuid,uuid)');
  IF h IS NOT NULL AND h NOT IN ('fd5a511e8eea4f922ae26fc0cf36dbe4','90039e3dd616f19973ebd2d9c70a96a1') THEN RAISE EXCEPTION '還原中止：workspace_movement_delete 本文 md5=%，不是補丁 80 版也不是 143 版', h; END IF;
  IF to_regclass('public.employee_movement_history') IS NOT NULL THEN
    SELECT count(*) INTO n FROM public.employee_movement_history WHERE movement_type IN ('dual_store_assign','dual_store_end');
    IF n > 0 THEN RAISE EXCEPTION '還原中止：employee_movement_history 還有 % 筆雙店長異動，請先逐筆作廢（workspace_dual_store_void）再還原', n; END IF;
  END IF;
  IF to_regclass('public.employee_dual_store_assignments') IS NOT NULL THEN
    SELECT count(*) INTO n FROM public.employee_dual_store_assignments WHERE voided_at IS NULL;
    IF n > 0 THEN RAISE EXCEPTION '還原中止：還有 % 段未作廢的雙店長紀錄，請先逐筆作廢再還原', n; END IF;
  END IF;
END $rb$;
-- 兩支函式還原成補丁 80 版
CREATE OR REPLACE FUNCTION public.workspace_movement_update(p_actor uuid,p_id uuid,p_fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m employee_movement_history%rowtype; nm text; nd date; nn text; npos text; nlevel text; newv text; oldv text; pharm boolean; kind text;
 rec jsonb; from_ym text; old_ym text; new_ym text; lbl text; prior text;
BEGIN
 IF p_actor IS NULL OR p_id IS NULL OR jsonb_typeof(p_fields) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 LOCK TABLE store_employees,monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO m FROM employee_movement_history WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 kind:=CASE WHEN m.movement_type='promotion' AND m.new_value='代理店長' THEN 'acting_manager' ELSE m.movement_type END;
 nm:=btrim(coalesce(p_fields->>'employee_name',m.employee_name,''));
 nd:=coalesce(nullif(p_fields->>'movement_date','')::date,m.movement_date);
 IF nm='' OR length(nm)>100 OR nd<'1912-01-01' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 nn:=CASE WHEN p_fields ? 'notes' THEN nullif(btrim(coalesce(p_fields->>'notes','')),'') ELSE m.notes END;
 pharm:=CASE WHEN jsonb_typeof(p_fields->'onboarding_is_pharmacist')='boolean' THEN (p_fields->>'onboarding_is_pharmacist')::boolean ELSE m.onboarding_is_pharmacist END;
 newv:=m.new_value;oldv:=m.old_value;
 IF kind='promotion' THEN
  npos:=btrim(coalesce(p_fields->>'position',m.new_value,''));nlevel:=nullif(btrim(coalesce(p_fields->>'newbie_level','')),'');
  IF npos='行政(過階)' OR (nlevel='過階行政' AND npos='行政') THEN npos:='行政';nlevel:='過階行政';
  ELSIF npos='行政(未過階)' THEN npos:='行政';nlevel:='未過階行政'; END IF;
  IF NOT (p_fields ? 'newbie_level') AND npos IN('新人','行政') THEN nlevel:=substring(m.notes FROM '(?:新人等級|行政階級)[:：]([^；\n]+)'); END IF;
  IF npos='' OR npos='代理店長' OR (npos IN('新人','行政') AND nlevel IS NULL) THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
  newv:=npos;
  SELECT string_agg(btrim(x),'；') INTO nn FROM unnest(string_to_array(coalesce(nn,''),'；')) x WHERE btrim(x)<>'' AND btrim(x) !~ '^(行政階級|新人等級)[:：]';
  IF npos='行政' AND nlevel IS NOT NULL THEN nn:=concat_ws('；',nn,'行政階級:'||nlevel); END IF;
  IF npos='新人' AND nlevel IS NOT NULL THEN nn:=concat_ws('；',nn,'新人等級:'||nlevel); END IF;
  IF oldv='代理店長' THEN
   SELECT h.new_value INTO prior FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='promotion' AND h.new_value<>'代理店長' AND h.movement_date<nd AND h.id<>m.id ORDER BY h.movement_date DESC,h.created_at DESC LIMIT 1;
   IF prior IS NOT NULL THEN oldv:=prior; END IF;
  END IF;
 ELSIF kind='acting_manager' THEN newv:='代理店長';
 ELSIF kind='onboarding' THEN
  -- 備註內的「是否藥師」標記跟著藥師身分走（歷史頁備註欄會顯示它）。
  SELECT string_agg(btrim(x),'；') INTO nn FROM unnest(string_to_array(coalesce(nn,''),'；')) x WHERE btrim(x)<>'' AND btrim(x) !~ '^是否藥師[:：]';
  IF pharm IS NOT NULL THEN nn:=concat_ws('；',nn,'是否藥師:'||CASE WHEN pharm THEN '是' ELSE '否' END); END IF;
 END IF;
 IF nn IS NOT NULL AND length(nn)>5000 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_date=nd AND h.id<>m.id AND
   CASE WHEN h.movement_type='promotion' AND h.new_value='代理店長' THEN 'acting_manager' ELSE h.movement_type END=kind AND
   (kind<>'promotion' OR h.new_value IS NOT DISTINCT FROM newv)) THEN RAISE EXCEPTION 'WORKSPACE_DUPLICATE'; END IF;
 IF kind IN('leave_without_pay','return_to_work') AND EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_date=nd AND h.id<>m.id AND h.movement_type=CASE WHEN kind='leave_without_pay' THEN 'return_to_work' ELSE 'leave_without_pay' END) THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 UPDATE employee_movement_history SET employee_name=nm,movement_date=nd,new_value=newv,old_value=oldv,notes=nn,
  onboarding_is_pharmacist=CASE WHEN kind='onboarding' THEN pharm ELSE onboarding_is_pharmacist END WHERE id=m.id;
 old_ym:=to_char(m.movement_date,'YYYY-MM');new_ym:=to_char(nd,'YYYY-MM');from_ym:=least(old_ym,new_ym);
 -- 主檔：姓名一律同步；入職日期與藥師身分只在這是該員工最新一次入職時同步；最後異動日期跟著改。
 IF nm IS DISTINCT FROM m.employee_name THEN
  UPDATE store_employees SET employee_name=nm,updated_at=now() WHERE employee_code=m.employee_code AND employee_name IS DISTINCT FROM nm;
  -- H.9：名冊姓名一律同步全部月份（含已送審、已確認，不列需重新確認）。
  UPDATE monthly_staff_status s SET employee_name=nm,updated_at=now() WHERE s.employee_code=m.employee_code AND s.employee_name IS DISTINCT FROM nm;
 END IF;
 IF kind='onboarding' AND NOT EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='onboarding' AND h.id<>m.id AND (h.movement_date,h.created_at)>(nd,m.created_at)) THEN
  UPDATE store_employees SET start_date=nd,is_pharmacist=coalesce(pharm,is_pharmacist),updated_at=now()
   WHERE employee_code=m.employee_code AND store_id IS NOT DISTINCT FROM m.store_id AND (start_date IS DISTINCT FROM nd OR is_pharmacist IS DISTINCT FROM coalesce(pharm,is_pharmacist));
 END IF;
 -- H.5：調店確認時自動登記的新店代理異動，生效日跟著調店修改。
 IF nd IS DISTINCT FROM m.movement_date AND m.movement_type='store_transfer' THEN
  UPDATE employee_movement_history h SET movement_date=nd FROM store_transfer_requests q WHERE q.movement_history_id=m.id AND h.id=q.acting_movement_id;
 END IF;
 IF nd IS DISTINCT FROM m.movement_date THEN
  UPDATE store_employees SET last_movement_date=nd,updated_at=now() WHERE employee_code=m.employee_code AND last_movement_date=m.movement_date AND last_movement_type=m.movement_type;
  IF m.movement_type IN('onboarding','leave_without_pay','return_to_work','resignation','store_transfer') THEN PERFORM workspace_employee_master_resync(m.employee_code); END IF;
 END IF;
 lbl:='修改異動（'||nd||'）';
 rec:=workspace_roster_recompute(p_actor,m.employee_code,from_ym,NULL,NULL,true,false,kind,m.id::text,lbl);
 IF kind IN('promotion','acting_manager','pass_probation') THEN PERFORM workspace_employee_master_position_sync(m.employee_code); END IF;
 RETURN jsonb_build_object('id',m.id,'roster',rec,'fromMonth',from_ym);
END;$$;
REVOKE ALL ON FUNCTION public.workspace_movement_update(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_movement_update(uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.workspace_movement_delete(p_actor uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m employee_movement_history%rowtype; newer employee_movement_history%rowtype; kind text; rec jsonb; ym text; eff record; restored boolean:=false;
 today date:=(now() AT TIME ZONE 'Asia/Taipei')::date; prev_onb employee_movement_history%rowtype; rr record; gen uuid;
BEGIN
 IF p_actor IS NULL OR p_id IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 LOCK TABLE store_employees,monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO m FROM employee_movement_history WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;

 -- H.5：調店確認時自動登記的新店代理異動算調店的一部分：刪調店時一併還原，不算「更晚的異動」。
 IF m.movement_type='store_transfer' THEN SELECT acting_movement_id INTO gen FROM store_transfer_requests WHERE movement_history_id=m.id; END IF;
 SELECT * INTO newer FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.id<>m.id AND h.id IS DISTINCT FROM gen AND (h.movement_date,h.created_at,h.id)>(m.movement_date,m.created_at,m.id) ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1;
 IF FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_LATEST' USING DETAIL='newer='||newer.id||';date='||newer.movement_date||';type='||newer.movement_type; END IF;
 kind:=CASE WHEN m.movement_type='promotion' AND m.new_value='代理店長' THEN 'acting_manager' ELSE m.movement_type END;
 ym:=to_char(m.movement_date,'YYYY-MM');
 -- 已確認的調店申請：異動被刪除後標記為已撤銷（rejected），保留申請紀錄與原因，不再指向已不存在的異動。
 IF m.movement_type='store_transfer' THEN
  UPDATE store_transfer_requests SET status='rejected',movement_history_id=NULL,
   notes=concat_ws('；',nullif(notes,''),'調店異動已於 '||to_char(now() AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD')||' 刪除（原生效日 '||m.movement_date||'），申請已撤銷')
  WHERE movement_history_id=m.id AND status='confirmed';
 END IF;
 DELETE FROM employee_movement_history WHERE id=m.id;
 IF gen IS NOT NULL THEN DELETE FROM employee_movement_history WHERE id=gen; END IF;
 -- 自動登記的代理異動本身被刪掉時，申請上的連結一併清除。
 UPDATE store_transfer_requests SET acting_movement_id=NULL WHERE acting_movement_id=m.id;
 -- 主檔狀態與門市：依剩餘異動重建（沒有任何狀態類異動時不動）。
 restored:=workspace_employee_master_resync(m.employee_code);
 -- 入職：恢復上一次入職的到職日與藥師身分。
 IF kind='onboarding' THEN
  SELECT * INTO prev_onb FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='onboarding' ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1;
  IF FOUND THEN
   UPDATE store_employees SET start_date=prev_onb.movement_date,is_pharmacist=coalesce(prev_onb.onboarding_is_pharmacist,is_pharmacist),updated_at=now()
    WHERE employee_code=m.employee_code AND store_id IS NOT DISTINCT FROM prev_onb.store_id;
  END IF;
 END IF;
 -- 職位：升職、代理、過試用期刪除後，主檔職位＝今天以前最新有效升職；已沒有任何升職時退回被刪升職的原職位。
 IF kind IN('promotion','acting_manager','pass_probation') THEN
  SELECT * INTO eff FROM workspace_effective_promotion(m.employee_code,today);
  IF eff.pos IS NOT NULL THEN
   restored:=workspace_employee_master_position_sync(m.employee_code) OR restored;
  ELSIF kind='promotion' AND m.old_value IS NOT NULL AND m.old_value<>'代理店長' AND m.movement_date<=today THEN
   -- 被刪升職已經生效過（主檔曾同步到它），且沒有其他已生效升職：退回原職位。尚未生效的升職從未寫入主檔，不動。
   UPDATE store_employees SET position=m.old_value,current_position=m.old_value,last_promotion_date=NULL,newbie_level=NULL,updated_at=now()
    WHERE employee_code=m.employee_code AND current_position IS NOT DISTINCT FROM m.new_value;
   restored:=true;
  END IF;
 END IF;
 -- 名冊職位：已經沒有任何升職紀錄時，重算沒有依據可以還原，草稿月份把被這筆升職改過的職位退回原職位（寫入近期調整紀錄；已送審月份本來就沒被改過，不動）。
 IF kind='promotion' AND m.old_value IS NOT NULL AND m.old_value<>'代理店長' AND m.new_value IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長') THEN
  WITH u AS (
   UPDATE monthly_staff_status s SET position=m.old_value,newbie_level=NULL,updated_at=now()
   WHERE s.employee_code=m.employee_code AND s.year_month>=ym AND s.position IS NOT DISTINCT FROM m.new_value AND NOT workspace_staff_month_locked(s.store_id,s.year_month,s.status)
   RETURNING s.store_id,s.year_month,s.employee_name,s.id)
  INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_id,movement_label,created_by)
  SELECT u.store_id,u.year_month,m.employee_code,u.employee_name,u.id,'position',m.new_value,m.old_value,m.id::text,'刪除異動（'||m.movement_date||'）',p_actor FROM u;
 END IF;
 rec:=workspace_roster_recompute(p_actor,m.employee_code,ym,NULL,NULL,true,false,kind,m.id::text,'刪除異動（'||m.movement_date||'）');
 -- 這位員工已經沒有任何異動：沒有東西再提議更動名冊，這筆異動留下的待確認項目一併結案。
 IF NOT EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code) THEN
  UPDATE monthly_staff_recheck SET status='resolved',resolved_by=p_actor,resolved_at=now(),updated_at=now()
  WHERE employee_code=m.employee_code AND source_type='movement' AND status='pending' AND year_month>=ym;
  -- 刪掉唯一一筆入職：入職產生的名冊列一併移出（未鎖定月份直接刪並留調整紀錄，已送審或已確認月份記需重新確認），主檔停用。
  IF kind='onboarding' THEN
   FOR rr IN SELECT s.* FROM monthly_staff_status s WHERE s.employee_code=m.employee_code AND s.year_month>=ym AND NOT coalesce(s.is_manually_added,false) LOOP
    IF workspace_staff_month_locked(rr.store_id,rr.year_month,rr.status) THEN
     PERFORM workspace_monthly_recheck_add(p_actor,m.employee_code,coalesce(rr.employee_name,m.employee_name),rr.store_id,rr.year_month,rr.id,'roster_row','列入名冊','應移出名冊','movement:onboarding','刪除異動（'||m.movement_date||'）：入職已刪除，但此月份已送審或已確認未更動','movement',m.id::text);
    ELSE
     INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_id,movement_label,created_by)
     VALUES(rr.store_id,rr.year_month,m.employee_code,coalesce(rr.employee_name,m.employee_name),rr.id,'roster_row','列入名冊','已移出名冊',m.id::text,'刪除異動（'||m.movement_date||'）',p_actor);
     DELETE FROM monthly_staff_status WHERE id=rr.id;
    END IF;
   END LOOP;
   UPDATE store_employees SET is_active=false,employment_status='resigned',updated_at=now()
    WHERE employee_code=m.employee_code AND is_active AND last_movement_type='onboarding' AND last_movement_date=m.movement_date;
   restored:=true;
  END IF;
 END IF;
 RETURN jsonb_build_object('id',m.id,'employee_code',m.employee_code,'employee_name',m.employee_name,'movement_type',kind,'roster',rec,'fromMonth',ym,'masterRestored',restored);
END;$$;
REVOKE ALL ON FUNCTION public.workspace_movement_delete(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_movement_delete(uuid,uuid) TO service_role;

DROP FUNCTION IF EXISTS public.workspace_dual_store_void(uuid,uuid,text);
DROP FUNCTION IF EXISTS public.workspace_dual_store_save(uuid,uuid,jsonb);
DROP FUNCTION IF EXISTS public.workspace_dual_status(text);
DROP FUNCTION IF EXISTS public.workspace_dual_active_on(text,date);
DROP FUNCTION IF EXISTS public.workspace_dual_role(text,uuid,text);
DROP FUNCTION IF EXISTS public.workspace_dual_state(text,uuid,text);
DROP FUNCTION IF EXISTS public.workspace_dual_info(text,uuid,text);
ALTER TABLE public.employee_movement_history DROP CONSTRAINT IF EXISTS employee_movement_history_dual_assignment_fkey;
DROP INDEX IF EXISTS public.idx_movement_dual_assignment;
ALTER TABLE public.employee_movement_history DROP COLUMN IF EXISTS dual_assignment_id;
-- 已作廢的段（只剩稽核紀錄）隨資料表一併刪除
DROP TABLE IF EXISTS public.employee_dual_store_assignment_stores;
DROP TABLE IF EXISTS public.employee_dual_store_assignments;
ALTER TABLE public.employee_movement_history DROP CONSTRAINT IF EXISTS valid_movement_type;
ALTER TABLE public.employee_movement_history ADD CONSTRAINT valid_movement_type CHECK(movement_type IN('onboarding','promotion','acting_manager','leave_without_pay','return_to_work','pass_probation','resignation','store_transfer'));
COMMIT;
