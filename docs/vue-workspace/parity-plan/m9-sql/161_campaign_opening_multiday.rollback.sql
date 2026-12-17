-- 還原補丁 161（開幕活動多天排程）。還原順序：先還原網站程式（或確認沒人用多天排程），再跑本檔。
-- 守衛：仍有開幕活動時拒絕（否則 CHECK 會失敗）；函式備份必須存在且是補丁 40 版。
-- 注意：刪除 activity_dates／support_dates 欄位會丟失多天日期與支援日（activity_date 仍保留最早日）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $g$
DECLARE v_def text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.campaigns WHERE campaign_type = 'opening') THEN RAISE EXCEPTION '仍有開幕活動，無法還原（請先刪除或改類型）'; END IF;
  SELECT definition INTO v_def FROM public._m9_backup_161_fn WHERE name = 'workspace_campaign_replace' AND prosrc_md5 = '02b9613de5b3f62e08d715654cc4b00a';
  IF v_def IS NULL THEN RAISE EXCEPTION '找不到補丁 40 版函式備份（_m9_backup_161_fn），已中止'; END IF;
  EXECUTE v_def;
  IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text)')),E'\r','')) <> '02b9613de5b3f62e08d715654cc4b00a' THEN RAISE EXCEPTION '還原後函式 md5 不符，已中止'; END IF;
END
$g$;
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
