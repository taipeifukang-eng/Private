-- 驗證補丁 189（唯讀，單一 SELECT）：每一列的 ok 都應為 true。
WITH t AS (SELECT to_regclass('public.store_stats_import_logs') AS oid)
SELECT '紀錄表存在且欄位與型別正確' AS item, t.oid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM (VALUES ('id','uuid'),('year_month','text'),('file_name','text'),('file_month','text'),('file_sha256','text'),('actor','uuid'),('actor_name','text'),('started_at','timestamp with time zone'),('finished_at','timestamp with time zone'),('status','text'),('success_count','integer'),('failed_count','integer'),('store_codes','text[]'),('same_as_previous_confirmed','boolean')) e(name,type)
    WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=to_regclass('public.store_stats_import_logs') AND a.attname=e.name AND NOT a.attisdropped AND format_type(a.atttypid,a.atttypmod)=e.type)) AS ok FROM t
UNION ALL SELECT 'RLS 開、沒有任何 policy', coalesce(c.relrowsecurity,false) AND NOT EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=t.oid) FROM t LEFT JOIN pg_class c ON c.oid=t.oid
UNION ALL SELECT 'service_role 可讀寫', coalesce(has_table_privilege('service_role',t.oid,'SELECT') AND has_table_privilege('service_role',t.oid,'INSERT') AND has_table_privilege('service_role',t.oid,'UPDATE'),false) FROM t
UNION ALL SELECT 'anon／authenticated 無任何權限', coalesce(NOT has_table_privilege('anon',t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    AND NOT has_table_privilege('authenticated',t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),false) FROM t
UNION ALL SELECT '月份索引存在', to_regclass('public.store_stats_import_logs_month_idx') IS NOT NULL;
