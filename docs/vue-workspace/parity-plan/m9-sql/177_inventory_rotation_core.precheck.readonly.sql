-- 唯讀預檢（補丁 177，只有 SELECT）：前置表存在（前四欄 true）；本功能尚未套用（table_already_applied、fn_already_applied 應為 0）。
-- has_ga_is_workday 為 false 時，支援日的工作天檢查只由網站 API 負責。
SELECT to_regclass('public.profiles') IS NOT NULL AS has_profiles, to_regclass('public.stores') IS NOT NULL AS has_stores,
       to_regclass('public.user_roles') IS NOT NULL AS has_user_roles, to_regclass('public.role_permissions') IS NOT NULL AS has_role_permissions,
       to_regprocedure('public.ga_is_workday(date)') IS NOT NULL AS has_ga_is_workday,
       (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'inventory\_rotation\_%') AS table_already_applied,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'workspace\_inv\_rotation\_%') AS fn_already_applied;
