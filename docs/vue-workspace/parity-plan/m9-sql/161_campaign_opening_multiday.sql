-- M9 正式區補丁 161：開幕活動多天排程（2026-12-16 使用者問卷 a4783858，規格 S1～S11）【2026-12-17 已套用正式區】
-- 白話：
--   (1) campaigns.campaign_type 的 CHECK 加 'opening'（以定義查找原 CHECK，不寫死名稱）。
--   (2) campaign_schedules 加 activity_dates date[]（1～7 天，activity_date 永遠等於最早日；UNIQUE(campaign_id, store_id) 不變），全部回填成 ARRAY[activity_date]。
--   (3) campaign_support_staff 加 support_dates date[]，回填為前往門市的排程日期。
--   (4) 觸發器：排程日期整理（排序去重、非開幕不得多天）、舊版只改 activity_date 時整組平移、排程日期變動時修剪支援日、支援日必須是排程日子集、開幕改類型保護。
--   (5) workspace_campaign_replace 重寫（以補丁 40 版為底）：schedules 吃 activity_dates；supportStaff 吃 support_dates 並做開幕活動的逐日同人衝突檢查；新增 workspace_campaign_support_conflicts。
-- 前置：補丁 40（活動營運 3 個函式）已套用。
-- 守衛：workspace_campaign_replace 本文 md5（去掉 CR）必須是補丁 40 版（02b9613de5b3f62e08d715654cc4b00a）或本版（9f820db91e387fa71f363a28f4e6c143），否則整批中止。
-- 備份：函式原文存 public._m9_backup_161_fn（只在目前是 40 版時備份、已有就不覆蓋）。欄位與觸發器是新增，還原時刪除。
-- 還原：161_campaign_opening_multiday.rollback.sql。驗證（唯讀）：161_campaign_opening_multiday.verify.sql。預檢（唯讀）：161_campaign_opening_multiday.precheck.readonly.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE v_md5 text;
BEGIN
  IF to_regclass('public.campaigns') IS NULL OR to_regclass('public.campaign_schedules') IS NULL OR to_regclass('public.campaign_support_staff') IS NULL OR to_regclass('public.campaign_support_requests') IS NULL OR to_regclass('public.workspace_campaign_requests') IS NULL THEN
    RAISE EXCEPTION '161 需要先套用補丁 40（缺少活動相關表），已中止';
  END IF;
  IF to_regprocedure('public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text)') IS NULL OR to_regprocedure('public.workspace_campaign_state(text,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '161 需要先套用補丁 40（缺少 workspace_campaign_replace／state），已中止';
  END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text)');
  IF v_md5 NOT IN ('02b9613de5b3f62e08d715654cc4b00a','9f820db91e387fa71f363a28f4e6c143') THEN
    RAISE EXCEPTION 'workspace_campaign_replace 不是補丁 40 版也不是 161 版（目前 md5 = %），已中止、未做任何修改', v_md5;
  END IF;
END
$guard$;

CREATE TABLE IF NOT EXISTS public._m9_backup_161_fn (
  name text PRIMARY KEY,
  definition text NOT NULL,
  prosrc_md5 text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public._m9_backup_161_fn ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._m9_backup_161_fn FROM PUBLIC, anon, authenticated;
GRANT ALL ON public._m9_backup_161_fn TO service_role;

INSERT INTO public._m9_backup_161_fn (name, definition, prosrc_md5)
SELECT 'workspace_campaign_replace', pg_get_functiondef(p.oid), md5(replace(p.prosrc,E'\r',''))
FROM pg_proc p WHERE p.oid = to_regprocedure('public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text)')
  AND md5(replace(p.prosrc,E'\r','')) = '02b9613de5b3f62e08d715654cc4b00a'
ON CONFLICT (name) DO NOTHING;

-- ===== 1) 活動類型 CHECK（以定義查找，不寫死名稱） =====
DO $do$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='public.campaigns'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%campaign_type%' LOOP
    EXECUTE format('ALTER TABLE public.campaigns DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_campaign_type_check CHECK (campaign_type IN ('promotion','inventory','opening'));
END
$do$;

-- ===== 2) 排程日期清單 =====
ALTER TABLE public.campaign_schedules ADD COLUMN IF NOT EXISTS activity_dates date[];
UPDATE public.campaign_schedules SET activity_dates = ARRAY[activity_date] WHERE activity_dates IS NULL;
ALTER TABLE public.campaign_schedules ALTER COLUMN activity_dates SET NOT NULL;
ALTER TABLE public.campaign_schedules DROP CONSTRAINT IF EXISTS campaign_schedules_activity_dates_check;
ALTER TABLE public.campaign_schedules ADD CONSTRAINT campaign_schedules_activity_dates_check
  CHECK (cardinality(activity_dates) BETWEEN 1 AND 7 AND activity_date = activity_dates[1]);
CREATE INDEX IF NOT EXISTS idx_campaign_schedules_activity_dates ON public.campaign_schedules USING gin (activity_dates);

-- ===== 3) 支援人員分天 =====
ALTER TABLE public.campaign_support_staff ADD COLUMN IF NOT EXISTS support_dates date[];
UPDATE public.campaign_support_staff s SET support_dates = cs.activity_dates
  FROM public.campaign_schedules cs WHERE cs.campaign_id = s.campaign_id AND cs.store_id = s.requesting_store_id AND s.support_dates IS NULL;
CREATE INDEX IF NOT EXISTS idx_campaign_support_staff_campaign_employee ON public.campaign_support_staff (campaign_id, employee_code);

-- ===== 4) 觸發器 =====
-- 排程：整理日期清單；舊版只改 activity_date 時整組平移（保持間隔）
CREATE OR REPLACE FUNCTION public.campaign_schedules_dates_sync() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE v_type text; v_delta integer; v_norm date[];
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.activity_dates IS NOT DISTINCT FROM OLD.activity_dates AND NEW.activity_date IS DISTINCT FROM OLD.activity_date AND NEW.activity_date IS NOT NULL THEN
    v_delta := NEW.activity_date - OLD.activity_date;
    SELECT array_agg(d + v_delta ORDER BY d) INTO NEW.activity_dates FROM unnest(OLD.activity_dates) d;
  END IF;
  IF NEW.activity_dates IS NULL OR cardinality(NEW.activity_dates) = 0 THEN
    NEW.activity_dates := ARRAY[NEW.activity_date];
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(NEW.activity_dates) d WHERE d IS NULL) THEN RAISE EXCEPTION 'CAMPAIGN_DATES_INVALID' USING DETAIL = '活動日期不可為空'; END IF;
  SELECT array_agg(DISTINCT d ORDER BY d) INTO v_norm FROM unnest(NEW.activity_dates) d;
  IF v_norm IS NULL OR cardinality(v_norm) NOT BETWEEN 1 AND 7 THEN RAISE EXCEPTION 'CAMPAIGN_DATES_INVALID' USING DETAIL = '活動日期須為 1～7 天'; END IF;
  NEW.activity_dates := v_norm;
  NEW.activity_date := v_norm[1];
  IF cardinality(v_norm) > 1 THEN
    SELECT campaign_type INTO v_type FROM public.campaigns WHERE id = NEW.campaign_id;
    IF v_type IS DISTINCT FROM 'opening' THEN RAISE EXCEPTION 'CAMPAIGN_MULTIDAY_NOT_ALLOWED' USING DETAIL = '只有開幕活動可以排多天'; END IF;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_campaign_schedules_dates_sync ON public.campaign_schedules;
CREATE TRIGGER trg_campaign_schedules_dates_sync BEFORE INSERT OR UPDATE ON public.campaign_schedules FOR EACH ROW EXECUTE FUNCTION public.campaign_schedules_dates_sync();

-- 排程日期變動後：修剪該門市支援人員的支援日（整組平移者支援日跟著平移；原本是全部日期者跟著新日期；否則取交集，交集為空就移除該指派）
CREATE OR REPLACE FUNCTION public.campaign_schedules_trim_support() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE v_delta integer;
BEGIN
  IF NEW.activity_dates IS NOT DISTINCT FROM OLD.activity_dates THEN RETURN NEW; END IF;
  -- 整組平移（天數相同、每天位移相同；舊版只改 activity_date 就是這種）：支援日跟著平移同樣天數，人不會消失
  IF cardinality(NEW.activity_dates) = cardinality(OLD.activity_dates) AND NEW.activity_dates[1] <> OLD.activity_dates[1]
     AND NOT EXISTS (SELECT 1 FROM generate_subscripts(NEW.activity_dates,1) i WHERE NEW.activity_dates[i] - OLD.activity_dates[i] <> NEW.activity_dates[1] - OLD.activity_dates[1]) THEN
    v_delta := NEW.activity_dates[1] - OLD.activity_dates[1];
    UPDATE public.campaign_support_staff s SET support_dates = ARRAY(SELECT d + v_delta FROM unnest(s.support_dates) d ORDER BY d)
     WHERE s.campaign_id = NEW.campaign_id AND s.requesting_store_id = NEW.store_id AND s.support_dates IS NOT NULL AND s.support_dates <@ OLD.activity_dates;
  END IF;
  UPDATE public.campaign_support_staff s SET support_dates = NEW.activity_dates
   WHERE s.campaign_id = NEW.campaign_id AND s.requesting_store_id = NEW.store_id AND (s.support_dates IS NULL OR s.support_dates = OLD.activity_dates);
  DELETE FROM public.campaign_support_staff s
   WHERE s.campaign_id = NEW.campaign_id AND s.requesting_store_id = NEW.store_id AND s.support_dates IS NOT NULL AND NOT (s.support_dates && NEW.activity_dates);
  UPDATE public.campaign_support_staff s SET support_dates = ARRAY(SELECT d FROM unnest(s.support_dates) d WHERE d = ANY(NEW.activity_dates) ORDER BY d)
   WHERE s.campaign_id = NEW.campaign_id AND s.requesting_store_id = NEW.store_id AND s.support_dates IS NOT NULL AND NOT (s.support_dates <@ NEW.activity_dates);
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_campaign_schedules_trim_support ON public.campaign_schedules;
CREATE TRIGGER trg_campaign_schedules_trim_support AFTER UPDATE ON public.campaign_schedules FOR EACH ROW WHEN (OLD.activity_dates IS DISTINCT FROM NEW.activity_dates) EXECUTE FUNCTION public.campaign_schedules_trim_support();

-- 舊版「先刪全部再插入」流程：排程重新插入後，支援日若不在新日期內，就改成新排程的全部日期（人不會消失）
CREATE OR REPLACE FUNCTION public.campaign_schedules_resync_support_insert() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
BEGIN
  UPDATE public.campaign_support_staff s SET support_dates = NEW.activity_dates
   WHERE s.campaign_id = NEW.campaign_id AND s.requesting_store_id = NEW.store_id AND (s.support_dates IS NULL OR NOT (s.support_dates <@ NEW.activity_dates));
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_campaign_schedules_resync_support_insert ON public.campaign_schedules;
CREATE TRIGGER trg_campaign_schedules_resync_support_insert AFTER INSERT ON public.campaign_schedules FOR EACH ROW EXECUTE FUNCTION public.campaign_schedules_resync_support_insert();

-- 支援人員：支援日預設為前往門市全部日期；必須是該門市排程日期的子集、至少 1 天
CREATE OR REPLACE FUNCTION public.campaign_support_staff_dates_sync() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
DECLARE v_sched date[]; v_norm date[];
BEGIN
  SELECT activity_dates INTO v_sched FROM public.campaign_schedules WHERE campaign_id = NEW.campaign_id AND store_id = NEW.requesting_store_id;
  IF NEW.support_dates IS NULL OR cardinality(NEW.support_dates) = 0 THEN
    IF TG_OP = 'UPDATE' AND NEW.support_dates IS NOT NULL THEN RAISE EXCEPTION 'SUPPORT_DATES_INVALID' USING DETAIL = '支援日至少要有 1 天'; END IF;
    NEW.support_dates := v_sched;
    RETURN NEW;
  END IF;
  SELECT array_agg(DISTINCT d ORDER BY d) INTO v_norm FROM unnest(NEW.support_dates) d WHERE d IS NOT NULL;
  IF v_norm IS NULL THEN RAISE EXCEPTION 'SUPPORT_DATES_INVALID' USING DETAIL = '支援日至少要有 1 天'; END IF;
  IF v_sched IS NULL OR NOT (v_norm <@ v_sched) THEN RAISE EXCEPTION 'SUPPORT_DATES_NOT_SUBSET' USING DETAIL = '支援日必須是前往門市的活動日期'; END IF;
  NEW.support_dates := v_norm;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_campaign_support_staff_dates_sync ON public.campaign_support_staff;
CREATE TRIGGER trg_campaign_support_staff_dates_sync BEFORE INSERT OR UPDATE ON public.campaign_support_staff FOR EACH ROW EXECUTE FUNCTION public.campaign_support_staff_dates_sync();

-- 活動類型：開幕改成其他類型前，不能還有多天排程
CREATE OR REPLACE FUNCTION public.campaigns_type_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $fn$
BEGIN
  IF NEW.campaign_type IS DISTINCT FROM OLD.campaign_type AND OLD.campaign_type = 'opening'
     AND EXISTS (SELECT 1 FROM public.campaign_schedules WHERE campaign_id = NEW.id AND cardinality(activity_dates) > 1) THEN
    RAISE EXCEPTION 'CAMPAIGN_MULTIDAY_NOT_ALLOWED' USING DETAIL = '此活動有多天排程，不能改成促銷或盤點';
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_campaigns_type_guard ON public.campaigns;
CREATE TRIGGER trg_campaigns_type_guard BEFORE UPDATE OF campaign_type ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.campaigns_type_guard();

-- ===== 5) 逐日同人衝突（只對開幕活動；其他類型一律回 0 列，行為不變） =====
CREATE OR REPLACE FUNCTION public.workspace_campaign_support_conflicts(p_campaign uuid,p_request uuid,p_rows jsonb)
RETURNS TABLE(employee_code text,employee_name text,conflict_date date,store_name text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
 WITH req AS (SELECT requesting_store_id FROM campaign_support_requests WHERE id=p_request AND campaign_id=p_campaign),
 mine AS (
  SELECT upper(btrim(r->>'employee_code')) AS code, r->>'employee_name' AS nm, u.day
  FROM jsonb_array_elements(p_rows) r
  CROSS JOIN LATERAL unnest(CASE WHEN jsonb_typeof(r->'support_dates')='array' AND jsonb_array_length(r->'support_dates')>0
      THEN ARRAY(SELECT jsonb_array_elements_text(r->'support_dates'))::date[]
      ELSE coalesce((SELECT cs.activity_dates FROM campaign_schedules cs,req WHERE cs.campaign_id=p_campaign AND cs.store_id=req.requesting_store_id),'{}'::date[]) END) AS u(day)
 )
 SELECT DISTINCT m.code::text, m.nm::text, m.day, st.store_name::text
 FROM mine m
 JOIN campaign_support_staff o ON o.campaign_id=p_campaign AND upper(btrim(o.employee_code))=m.code AND o.support_request_id<>p_request
   AND o.requesting_store_id<>(SELECT requesting_store_id FROM req) AND o.support_dates IS NOT NULL AND m.day=ANY(o.support_dates)
 LEFT JOIN stores st ON st.id=o.requesting_store_id
 WHERE (SELECT campaign_type FROM campaigns WHERE id=p_campaign)='opening'
 ORDER BY 3,1;
$fn$;
REVOKE ALL ON FUNCTION public.workspace_campaign_support_conflicts(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_campaign_support_conflicts(uuid,uuid,jsonb) TO service_role;

-- ===== 6) 整批儲存 RPC（以 20261030000000 版為底；schedules、supportStaff 兩個分支改寫） =====
CREATE OR REPLACE FUNCTION public.workspace_campaign_replace(p_actor uuid,p_request uuid,p_kind text,p_campaign uuid,p_scope uuid,p_rows jsonb,p_version text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE payload jsonb:=jsonb_build_object('kind',p_kind,'campaign',p_campaign,'scope',p_scope,'rows',p_rows);cached workspace_campaign_requests%rowtype; item jsonb; campaign campaigns%rowtype; req campaign_support_requests%rowtype;output jsonb;
 dates date[]; norm jsonb:='[]'::jsonb; sched date[]; sdates date[]; srows jsonb:='[]'::jsonb; conflict record;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL OR p_kind NOT IN('schedules','ownStaff','supportStaff') OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows)>1000 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 LOCK TABLE campaigns,campaign_schedules,campaign_store_own_staff,campaign_support_requests,campaign_support_staff IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO cached FROM workspace_campaign_requests WHERE request_id=p_request;
 IF FOUND THEN IF cached.actor_id<>p_actor OR cached.payload IS DISTINCT FROM payload THEN RAISE EXCEPTION 'WORKSPACE_REQUEST_REUSED';END IF;RETURN cached.result;END IF;
 SELECT * INTO campaign FROM campaigns WHERE id=p_campaign;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND';END IF;
 IF p_version IS NULL OR workspace_campaign_state(p_kind,p_campaign,p_scope) IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'WORKSPACE_STALE';END IF;
 IF p_kind='schedules' THEN
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r GROUP BY r->>'store_id' HAVING count(*)>1) THEN RAISE EXCEPTION 'WORKSPACE_DUPLICATE';END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
   IF NOT EXISTS(SELECT 1 FROM stores WHERE id=(item->>'store_id')::uuid AND is_active) THEN RAISE EXCEPTION 'WORKSPACE_INVALID';END IF;
   BEGIN
    IF jsonb_typeof(item->'activity_dates')='array' THEN
     SELECT array_agg(DISTINCT x::date ORDER BY x::date) INTO dates FROM jsonb_array_elements_text(item->'activity_dates') x;
    ELSE
     dates:=ARRAY[(item->>'activity_date')::date];
    END IF;
   EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN RAISE EXCEPTION 'WORKSPACE_DATES_INVALID';
   END;
   IF dates IS NULL OR cardinality(dates) NOT BETWEEN 1 AND 7 OR EXISTS(SELECT 1 FROM unnest(dates) d WHERE d IS NULL) THEN RAISE EXCEPTION 'WORKSPACE_DATES_INVALID';END IF;
   IF campaign.campaign_type<>'opening' THEN
    IF cardinality(dates)>1 THEN RAISE EXCEPTION 'WORKSPACE_MULTIDAY_NOT_ALLOWED';END IF;
    IF dates[1] NOT BETWEEN campaign.start_date AND campaign.end_date THEN RAISE EXCEPTION 'WORKSPACE_INVALID';END IF;
   END IF;
   norm:=norm||jsonb_build_object('store_id',item->>'store_id','dates',to_jsonb(dates));
  END LOOP;
  DELETE FROM campaign_schedules s WHERE campaign_id=p_campaign AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(norm) r WHERE (r->>'store_id')::uuid=s.store_id);
  INSERT INTO campaign_schedules(campaign_id,store_id,activity_date,activity_dates) SELECT p_campaign,(r->>'store_id')::uuid,((r->'dates'->>0))::date,ARRAY(SELECT jsonb_array_elements_text(r->'dates'))::date[] FROM jsonb_array_elements(norm) r
   ON CONFLICT(campaign_id,store_id) DO UPDATE SET activity_date=excluded.activity_date,activity_dates=excluded.activity_dates,updated_at=now();
 ELSE
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE coalesce(r->>'employee_code','')='' OR coalesce(r->>'employee_name','')='') OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r GROUP BY r->>'employee_code' HAVING count(*)>1) THEN RAISE EXCEPTION 'WORKSPACE_INVALID';END IF;
  IF p_kind='ownStaff' THEN
   IF NOT EXISTS(SELECT 1 FROM stores WHERE id=p_scope AND is_active) THEN RAISE EXCEPTION 'WORKSPACE_INVALID';END IF;
   DELETE FROM campaign_store_own_staff WHERE campaign_id=p_campaign AND store_id=p_scope;
   INSERT INTO campaign_store_own_staff(campaign_id,store_id,employee_code,employee_name,position,is_manually_added,sort_order,created_by)
    SELECT p_campaign,p_scope,r->>'employee_code',r->>'employee_name',r->>'position',coalesce((r->>'is_manually_added')::boolean,false),ordinality::integer,p_actor FROM jsonb_array_elements(p_rows) WITH ORDINALITY a(r,ordinality);
  ELSE
   SELECT * INTO req FROM campaign_support_requests WHERE id=p_scope AND campaign_id=p_campaign;
   IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND';END IF;
   SELECT activity_dates INTO sched FROM campaign_schedules WHERE campaign_id=p_campaign AND store_id=req.requesting_store_id;
   FOR item IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    sdates:=NULL;
    IF jsonb_typeof(item->'support_dates')='array' THEN
     BEGIN
      SELECT array_agg(DISTINCT x::date ORDER BY x::date) INTO sdates FROM jsonb_array_elements_text(item->'support_dates') x;
     EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN RAISE EXCEPTION 'WORKSPACE_SUPPORT_DATES_INVALID';
     END;
     IF sdates IS NULL OR cardinality(sdates)=0 OR sched IS NULL OR NOT (sdates<@sched) THEN RAISE EXCEPTION 'WORKSPACE_SUPPORT_DATES_INVALID' USING DETAIL=item->>'employee_code';END IF;
    ELSE
     sdates:=sched;
    END IF;
    srows:=srows||jsonb_build_object('employee_code',item->>'employee_code','employee_name',item->>'employee_name','position',item->>'position','support_dates',to_jsonb(sdates));
   END LOOP;
   SELECT * INTO conflict FROM workspace_campaign_support_conflicts(p_campaign,p_scope,srows) LIMIT 1;
   IF FOUND THEN RAISE EXCEPTION 'WORKSPACE_SUPPORT_CONFLICT' USING DETAIL=conflict.employee_code||' '||coalesce(conflict.employee_name,'')||' 在 '||conflict.conflict_date||' 已支援 '||coalesce(conflict.store_name,'其他門市');END IF;
   DELETE FROM campaign_support_staff WHERE campaign_id=p_campaign AND support_request_id=p_scope;
   INSERT INTO campaign_support_staff(campaign_id,support_request_id,supporting_store_id,requesting_store_id,employee_code,employee_name,position,sort_order,created_by,support_dates)
    SELECT p_campaign,p_scope,req.supporting_store_id,req.requesting_store_id,r->>'employee_code',r->>'employee_name',r->>'position',ordinality::integer,p_actor,
     CASE WHEN jsonb_typeof(r->'support_dates')='array' THEN ARRAY(SELECT jsonb_array_elements_text(r->'support_dates'))::date[] END
     FROM jsonb_array_elements(srows) WITH ORDINALITY a(r,ordinality);
  END IF;
 END IF;
 output:=jsonb_build_object('success',true,'version',workspace_campaign_state(p_kind,p_campaign,p_scope),'count',jsonb_array_length(p_rows));
 INSERT INTO workspace_campaign_requests(request_id,actor_id,payload,result) VALUES(p_request,p_actor,payload,output);RETURN output;
END;
$$;
REVOKE ALL ON FUNCTION public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
