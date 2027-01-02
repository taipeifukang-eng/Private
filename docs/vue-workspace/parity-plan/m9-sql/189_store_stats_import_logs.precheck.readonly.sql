-- 唯讀預檢（補丁 189，單一 SELECT）：ok 全部應為 true（ok 為 NULL 的列只供參考）。
SELECT '紀錄表是否已存在' AS item, coalesce(to_regclass('public.store_stats_import_logs')::text,'尚未建立') AS value, NULL::boolean AS ok
UNION ALL SELECT '紀錄表不存在，或已是本補丁的欄位結構', '', to_regclass('public.store_stats_import_logs') IS NULL OR NOT EXISTS (SELECT 1 FROM (VALUES ('id','uuid'),('year_month','text'),('file_name','text'),('file_month','text'),('file_sha256','text'),('actor','uuid'),('actor_name','text'),('started_at','timestamp with time zone'),('finished_at','timestamp with time zone'),('status','text'),('success_count','integer'),('failed_count','integer'),('store_codes','text[]'),('same_as_previous_confirmed','boolean')) e(name,type)
    WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=to_regclass('public.store_stats_import_logs') AND a.attname=e.name AND NOT a.attisdropped AND format_type(a.atttypid,a.atttypmod)=e.type))
UNION ALL SELECT 'service_role／anon／authenticated 角色存在', count(*)::text, count(*)=3 FROM pg_roles WHERE rolname IN ('service_role','anon','authenticated')
UNION ALL SELECT '比對上月用的欄位存在（monthly_store_summary）', count(*)::text, count(*)=4 FROM information_schema.columns
  WHERE table_schema='public' AND table_name='monthly_store_summary' AND column_name IN ('store_id','year_month','total_gross_profit','total_customer_count');
