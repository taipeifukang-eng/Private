-- 唯讀驗證補丁 151（只有 SELECT）。每列 ok 應為 true。
SELECT 'employee_health_acks 存在、啟用 RLS、anon／authenticated 無權限、service_role 可寫' AS item,
  COALESCE((SELECT relrowsecurity FROM pg_class WHERE relname='employee_health_acks' AND relnamespace='public'::regnamespace),false)
  AND NOT has_table_privilege('anon','public.employee_health_acks','SELECT') AND NOT has_table_privilege('authenticated','public.employee_health_acks','SELECT')
  AND NOT has_table_privilege('authenticated','public.employee_health_acks','INSERT') AND has_table_privilege('service_role','public.employee_health_acks','INSERT') AS ok
UNION ALL SELECT 'employee_health_fix_log 存在、啟用 RLS、anon／authenticated 無權限、service_role 可寫',
  COALESCE((SELECT relrowsecurity FROM pg_class WHERE relname='employee_health_fix_log' AND relnamespace='public'::regnamespace),false)
  AND NOT has_table_privilege('anon','public.employee_health_fix_log','SELECT') AND NOT has_table_privilege('authenticated','public.employee_health_fix_log','SELECT')
  AND NOT has_table_privilege('authenticated','public.employee_health_fix_log','INSERT') AND has_table_privilege('service_role','public.employee_health_fix_log','INSERT')
UNION ALL SELECT '不再提醒唯一鍵 employee_health_acks_key_uk（項目、員編、門市）存在且有效',
  COALESCE((SELECT i.indisvalid AND i.indisunique FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='employee_health_acks_key_uk' AND c.relnamespace='public'::regnamespace),false)
UNION ALL SELECT 'workspace_employee_health 本文 md5 = DEV 版（c09157e49bf9651ce333419637725e10）',
  COALESCE((SELECT md5(replace(prosrc,chr(13),''))='c09157e49bf9651ce333419637725e10' FROM pg_proc WHERE oid=to_regprocedure('public.workspace_employee_health(text)')),false)
UNION ALL SELECT 'workspace_employee_health_fix 本文 md5 = DEV 版（f79a78756fca9416560d99ce6dd92064）',
  COALESCE((SELECT md5(replace(prosrc,chr(13),''))='f79a78756fca9416560d99ce6dd92064' FROM pg_proc WHERE oid=to_regprocedure('public.workspace_employee_health_fix(uuid,text,jsonb)')),false)
UNION ALL SELECT '兩支函式都是 SECURITY DEFINER',
  COALESCE((SELECT bool_and(prosecdef) AND count(*)=2 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN('workspace_employee_health','workspace_employee_health_fix')),false)
UNION ALL SELECT 'workspace_employee_health 只有 service_role 可執行',
  COALESCE(NOT has_function_privilege('anon','public.workspace_employee_health(text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.workspace_employee_health(text)','EXECUTE') AND has_function_privilege('service_role','public.workspace_employee_health(text)','EXECUTE'),false)
UNION ALL SELECT 'workspace_employee_health_fix 只有 service_role 可執行',
  COALESCE(NOT has_function_privilege('anon','public.workspace_employee_health_fix(uuid,text,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.workspace_employee_health_fix(uuid,text,jsonb)','EXECUTE') AND has_function_privilege('service_role','public.workspace_employee_health_fix(uuid,text,jsonb)','EXECUTE'),false)
UNION ALL SELECT '權限碼 employees.health_check 存在（補丁 150）', EXISTS(SELECT 1 FROM public.permissions WHERE code='employees.health_check' AND is_active)
UNION ALL SELECT '函式可執行：回傳 16 項筆數（以目前月份試跑，只讀）', COALESCE((SELECT (SELECT count(*) FROM jsonb_object_keys(r->'counts'))=16 FROM (SELECT public.workspace_employee_health(NULL) r) x),false);
