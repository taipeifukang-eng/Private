-- 補丁 161 套用前預檢（唯讀，只有 SELECT）。第 1 段 ok 欄應全為 true 才可套用（套用檔本身也有同樣守衛）。
SELECT '表 campaigns / campaign_schedules / campaign_support_staff / campaign_support_requests 存在' AS item,
       (to_regclass('public.campaigns') IS NOT NULL AND to_regclass('public.campaign_schedules') IS NOT NULL AND to_regclass('public.campaign_support_staff') IS NOT NULL AND to_regclass('public.campaign_support_requests') IS NOT NULL) AS ok
UNION ALL SELECT 'workspace_campaign_replace 本文為補丁 40 版（02b9613de5b3f62e08d715654cc4b00a）或 161 版（9f820db91e387fa71f363a28f4e6c143）',
  COALESCE((SELECT md5(replace(prosrc,E'\r','')) IN ('02b9613de5b3f62e08d715654cc4b00a','9f820db91e387fa71f363a28f4e6c143') FROM pg_proc WHERE oid = to_regprocedure('public.workspace_campaign_replace(uuid,uuid,text,uuid,uuid,jsonb,text)')), false)
UNION ALL SELECT 'campaigns 有針對 campaign_type 的 CHECK（會被替換）', EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.campaigns'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%campaign_type%')
UNION ALL SELECT 'activity_dates 尚未存在，或已存在且為 NOT NULL（重複套用也安全）', COALESCE((SELECT is_nullable='NO' FROM information_schema.columns WHERE table_schema='public' AND table_name='campaign_schedules' AND column_name='activity_dates'), true);

-- 第 2 段：資訊用——現有活動類型分布與排程、支援人員筆數
SELECT campaign_type, count(*) AS n FROM public.campaigns GROUP BY 1 ORDER BY 1;
SELECT (SELECT count(*) FROM public.campaign_schedules) AS n_schedules, (SELECT count(*) FROM public.campaign_support_staff) AS n_support_staff,
       (SELECT count(*) FROM public.campaign_support_staff s WHERE NOT EXISTS (SELECT 1 FROM public.campaign_schedules c WHERE c.campaign_id=s.campaign_id AND c.store_id=s.requesting_store_id)) AS n_support_without_schedule;
