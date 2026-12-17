-- 還原「開幕活動多天排程」（DEV）。已有開幕活動時拒絕還原（請先刪除或改類型）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $g$ BEGIN
  IF EXISTS (SELECT 1 FROM public.campaigns WHERE campaign_type = 'opening') THEN RAISE EXCEPTION '仍有開幕活動，無法還原（會讓 CHECK 失敗）'; END IF;
END $g$;
CREATE OR REPLACE FUNCTION public.workspace_campaign_replace(p_actor uuid,p_request uuid,p_kind text,p_campaign uuid,p_scope uuid,p_rows jsonb,p_version text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE payload jsonb:=jsonb_build_object('kind',p_kind,'campaign',p_campaign,'scope',p_scope,'rows',p_rows);cached workspace_campaign_requests%rowtype; item jsonb; campaign campaigns%rowtype; req campaign_support_requests%rowtype;output jsonb;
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
   IF NOT EXISTS(SELECT 1 FROM stores WHERE id=(item->>'store_id')::uuid AND is_active) OR (item->>'activity_date')::date NOT BETWEEN campaign.start_date AND campaign.end_date OR nullif(item->>'activity_date','') IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID';END IF;
  END LOOP;
  DELETE FROM campaign_schedules s WHERE campaign_id=p_campaign AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE (r->>'store_id')::uuid=s.store_id);
  INSERT INTO campaign_schedules(campaign_id,store_id,activity_date) SELECT p_campaign,(r->>'store_id')::uuid,(r->>'activity_date')::date FROM jsonb_array_elements(p_rows) r
   ON CONFLICT(campaign_id,store_id) DO UPDATE SET activity_date=excluded.activity_date,updated_at=now();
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
   DELETE FROM campaign_support_staff WHERE campaign_id=p_campaign AND support_request_id=p_scope;
   INSERT INTO campaign_support_staff(campaign_id,support_request_id,supporting_store_id,requesting_store_id,employee_code,employee_name,position,sort_order,created_by)
    SELECT p_campaign,p_scope,req.supporting_store_id,req.requesting_store_id,r->>'employee_code',r->>'employee_name',r->>'position',ordinality::integer,p_actor FROM jsonb_array_elements(p_rows) WITH ORDINALITY a(r,ordinality);
  END IF;
 END IF;
 output:=jsonb_build_object('success',true,'version',workspace_campaign_state(p_kind,p_campaign,p_scope),'count',jsonb_array_length(p_rows));
 INSERT INTO workspace_campaign_requests(request_id,actor_id,payload,result) VALUES(p_request,p_actor,payload,output);RETURN output;
END;
$$;
REVOKE ALL ON FUNCTION public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text) TO service_role;
DROP FUNCTION IF EXISTS public.workspace_campaign_support_conflicts(uuid,uuid,jsonb);
DROP TRIGGER IF EXISTS trg_campaign_schedules_resync_support_insert ON public.campaign_schedules;
DROP FUNCTION IF EXISTS public.campaign_schedules_resync_support_insert();
DROP TRIGGER IF EXISTS trg_campaign_schedules_trim_support ON public.campaign_schedules;
DROP TRIGGER IF EXISTS trg_campaign_schedules_dates_sync ON public.campaign_schedules;
DROP TRIGGER IF EXISTS trg_campaign_support_staff_dates_sync ON public.campaign_support_staff;
DROP TRIGGER IF EXISTS trg_campaigns_type_guard ON public.campaigns;
DROP FUNCTION IF EXISTS public.campaign_schedules_trim_support();
DROP FUNCTION IF EXISTS public.campaign_schedules_dates_sync();
DROP FUNCTION IF EXISTS public.campaign_support_staff_dates_sync();
DROP FUNCTION IF EXISTS public.campaigns_type_guard();
DROP INDEX IF EXISTS public.idx_campaign_schedules_activity_dates;
DROP INDEX IF EXISTS public.idx_campaign_support_staff_campaign_employee;
ALTER TABLE public.campaign_schedules DROP CONSTRAINT IF EXISTS campaign_schedules_activity_dates_check;
ALTER TABLE public.campaign_schedules DROP COLUMN IF EXISTS activity_dates;
ALTER TABLE public.campaign_support_staff DROP COLUMN IF EXISTS support_dates;
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_campaign_type_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_campaign_type_check CHECK (campaign_type IN ('promotion','inventory'));
NOTIFY pgrst,'reload schema';
COMMIT;
