-- 驗證補丁 188（唯讀，單一 SELECT）：每一列的 ok 都應為 true。
WITH f(name,sig,old_md5,new_md5) AS (VALUES
  ('workspace_roster_init_month','public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)','0c961a4a9eebd63bef624068c2458c96','750b016c9c869976b84abdb4e328dcda'),
  ('workspace_roster_recompute','public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)','fa42a903ba96ee1ac6075314a9a4bb63','f71b1d8677c98450e9c33d6ae020340d'),
  ('workspace_add_monthly_employee','public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)','410e7d860d136a14cb2d5636ca17dbee','08db5ea6c8186aff9fe0ef2b5d395a35'),
  ('workspace_save_monthly_summary','public.workspace_save_monthly_summary(uuid,text,jsonb,timestamp with time zone)','d160247411f17b848d87b1aea99ddcec','99e12d90ab377cc1e9c43376a19530b4'),
  ('workspace_roster_preview_batch','public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean)','f352b3ca73968ca9509b6068dd0216f8','8ba2b2cce1e09122b7f7598a505d2fa8'))
SELECT f.name||' 本文為 188 版' AS item, coalesce(md5(replace(p.prosrc,chr(13),''))=f.new_md5,false) AS ok FROM f LEFT JOIN pg_proc p ON p.oid=to_regprocedure(f.sig)
UNION ALL SELECT f.name||' 仍為 security definer、固定 search_path、只開 service_role', coalesce(p.prosecdef AND EXISTS(SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%')
    AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE'),false)
  FROM f LEFT JOIN pg_proc p ON p.oid=to_regprocedure(f.sig)
UNION ALL SELECT t.name||' statement_timeout=110s（補丁 186）', coalesce('statement_timeout=110s'=ANY(p.proconfig),false)
  FROM (VALUES ('workspace_roster_init_month','public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)'),
               ('workspace_roster_recompute_month_all','public.workspace_roster_recompute_month_all(uuid,text,boolean)')) t(name,sig)
  LEFT JOIN pg_proc p ON p.oid=to_regprocedure(t.sig)
UNION ALL SELECT '標記表存在、RLS 開、anon／authenticated 無權限、service_role 可讀寫', coalesce(c.relrowsecurity AND has_table_privilege('service_role',c.oid,'SELECT,INSERT')
    AND NOT has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') AND NOT has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'),false)
  FROM (SELECT to_regclass('public.monthly_store_initializations') oid) x LEFT JOIN pg_class c ON c.oid=x.oid
UNION ALL SELECT '兩個防護觸發器已啟用', count(*)=2 FROM pg_trigger WHERE tgname='workspace_guard_month_initialized' AND tgenabled='O'
  AND tgrelid IN ('public.monthly_staff_status'::regclass,'public.monthly_store_summary'::regclass)
UNION ALL SELECT '成功初始化過的門市月份都有標記', NOT EXISTS(
  SELECT 1 FROM public.monthly_init_runs r CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.result->'stores','[]'::jsonb)) e
  JOIN public.stores s ON s.id::text=e->>'store_id'
  WHERE r.mode='init' AND NOT r.dry_run AND e->>'class' IS DISTINCT FROM 'error'
    AND NOT EXISTS(SELECT 1 FROM public.monthly_store_initializations i WHERE i.store_id=s.id AND i.year_month=r.year_month));
