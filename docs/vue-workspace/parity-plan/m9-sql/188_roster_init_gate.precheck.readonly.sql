-- 唯讀預檢（補丁 188，單一 SELECT）：ok 全部應為 true（ok 為 NULL 的列只供參考）。
-- 「沒有成功初始化紀錄卻已有名單」為 false 時先不要套用：那些門市月份套用後不會依異動重算、也不能新增人員。
WITH f(name,sig,old_md5,new_md5) AS (VALUES
  ('workspace_roster_init_month','public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)','0c961a4a9eebd63bef624068c2458c96','750b016c9c869976b84abdb4e328dcda'),
  ('workspace_roster_recompute','public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)','fa42a903ba96ee1ac6075314a9a4bb63','f71b1d8677c98450e9c33d6ae020340d'),
  ('workspace_add_monthly_employee','public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)','410e7d860d136a14cb2d5636ca17dbee','08db5ea6c8186aff9fe0ef2b5d395a35'),
  ('workspace_save_monthly_summary','public.workspace_save_monthly_summary(uuid,text,jsonb,timestamp with time zone)','d160247411f17b848d87b1aea99ddcec','99e12d90ab377cc1e9c43376a19530b4'),
  ('workspace_roster_preview_batch','public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean)','f352b3ca73968ca9509b6068dd0216f8','8ba2b2cce1e09122b7f7598a505d2fa8')),
ok_runs AS (
  SELECT DISTINCT s.id AS store_id, r.year_month, s.store_code
  FROM public.monthly_init_runs r
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.result->'stores','[]'::jsonb)) e
  JOIN public.stores s ON s.id::text=e->>'store_id'
  WHERE r.mode='init' AND NOT r.dry_run AND e->>'class' IS DISTINCT FROM 'error' AND r.year_month>'2026-11'
)
SELECT f.name||' 本文 md5' AS item, md5(replace(p.prosrc,chr(13),'')) AS value, coalesce(md5(replace(p.prosrc,chr(13),'')) IN (f.old_md5,f.new_md5),false) AS ok
FROM f LEFT JOIN pg_proc p ON p.oid=to_regprocedure(f.sig)
UNION ALL SELECT '初始化函式時間上限（補丁 186）', array_to_string(p.proconfig,' | '), coalesce('statement_timeout=110s'=ANY(p.proconfig),false)
  FROM pg_proc p WHERE p.oid=to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)')
UNION ALL SELECT '標記表是否已存在', coalesce(to_regclass('public.monthly_store_initializations')::text,'尚未建立'), NULL::boolean
UNION ALL SELECT '套用時將回填的（門市, 月份）數', count(*)::text, NULL::boolean FROM ok_runs
UNION ALL SELECT '2026-12 以後、沒有成功初始化紀錄卻已有名單的（門市, 月份）', coalesce(string_agg(q.k,', ' ORDER BY q.k),'無'), count(*)=0
  FROM (SELECT DISTINCT s.store_code||' '||m.year_month AS k FROM public.monthly_staff_status m JOIN public.stores s ON s.id=m.store_id
        WHERE m.year_month>'2026-11' AND NOT EXISTS(SELECT 1 FROM ok_runs o WHERE o.store_id=m.store_id AND o.year_month=m.year_month)) q;
