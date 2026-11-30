-- 唯讀驗證 97_movement_hq_onboarding_no_profile.sql（只有 SELECT）。每列 ok 應為 true。
SELECT 'workspace_movement_save 存在' AS item, to_regprocedure('public.workspace_movement_save(uuid,uuid,jsonb,text)') IS NOT NULL AS ok
UNION ALL SELECT '函式本文（忽略 CR）md5 = 97 版（48a7564463ccebbd5dcd5c46ac015ec3）',
  COALESCE((SELECT md5(replace(prosrc,E'\r',''))='48a7564463ccebbd5dcd5c46ac015ec3' FROM pg_proc WHERE oid=to_regprocedure('public.workspace_movement_save(uuid,uuid,jsonb,text)')),false)
UNION ALL SELECT '函式不再含 WORKSPACE_ORG_PROFILE、含 uid IS NOT NULL 守衛',
  COALESCE((SELECT prosrc NOT LIKE '%WORKSPACE_ORG_PROFILE%' AND prosrc LIKE '%IF uid IS NOT NULL THEN%' FROM pg_proc WHERE oid=to_regprocedure('public.workspace_movement_save(uuid,uuid,jsonb,text)')),false)
UNION ALL SELECT 'workspace_movement_preview 仍存在',
  to_regprocedure('public.workspace_movement_preview(uuid,jsonb,text)') IS NOT NULL
UNION ALL SELECT '函式只有 service_role 可執行（anon/authenticated 不可）',
  to_regprocedure('public.workspace_movement_save(uuid,uuid,jsonb,text)') IS NOT NULL
  AND NOT has_function_privilege('anon','public.workspace_movement_save(uuid,uuid,jsonb,text)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.workspace_movement_save(uuid,uuid,jsonb,text)','EXECUTE')
  AND has_function_privilege('service_role','public.workspace_movement_save(uuid,uuid,jsonb,text)','EXECUTE');
