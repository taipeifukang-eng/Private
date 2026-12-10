-- 唯讀驗證 109_ga_part_category_optional.sql（只有 SELECT）。每列 ok 應為 true。
SELECT 'ga_parts.category_id 可空' AS item, COALESCE((SELECT is_nullable = 'YES' FROM information_schema.columns WHERE table_schema='public' AND table_name='ga_parts' AND column_name='category_id'), false) AS ok
UNION ALL SELECT 'ga_validate_part 是 109 版', COALESCE((SELECT md5(replace(prosrc,E'\r','')) = '0f93817339fc1c643debb0355601cbd2' FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_part()')), false)
UNION ALL SELECT 'ga_validate_part 只在分類有值時才檢查', COALESCE((SELECT position('NEW.category_id IS NOT NULL AND NOT ga_is_active_part_category' IN prosrc) > 0 FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_part()')), false);
