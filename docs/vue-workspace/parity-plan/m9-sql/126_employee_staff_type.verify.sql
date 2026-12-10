-- 唯讀驗證 126_employee_staff_type.sql（只有 SELECT；每列 ok 應為 true；info 開頭的列只供參考，ok 恆為 true）。
SELECT '欄位 staff_type（text、NOT NULL、預設 store）' AS item,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'store_employees' AND column_name = 'staff_type' AND data_type = 'text' AND is_nullable = 'NO' AND column_default LIKE '%store%') AS ok
UNION ALL SELECT '欄位 org_unit_id（uuid，可空白）',
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'store_employees' AND column_name = 'org_unit_id' AND data_type = 'uuid' AND is_nullable = 'YES')
UNION ALL SELECT 'staff_type 只能是 store／hq（檢查限制）',
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_employees_staff_type_check' AND conrelid = 'public.store_employees'::regclass AND pg_get_constraintdef(oid) LIKE '%store%' AND pg_get_constraintdef(oid) LIKE '%hq%')
UNION ALL SELECT 'org_unit_id 外鍵指向 organization_units，刪單位時設為空白',
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_employees_org_unit_id_fkey' AND conrelid = 'public.store_employees'::regclass AND pg_get_constraintdef(oid) LIKE '%organization_units%' AND pg_get_constraintdef(oid) LIKE '%SET NULL%')
UNION ALL SELECT '觸發器 A（store_employees，新增或 store_id 變更）存在且啟用',
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'workspace_employee_staff_type_sync' AND tgrelid = 'public.store_employees'::regclass AND NOT tgisinternal AND tgenabled = 'O')
UNION ALL SELECT '觸發器 B（employee_movement_history，新增後）存在且啟用',
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'workspace_employee_staff_type_from_onboarding' AND tgrelid = 'public.employee_movement_history'::regclass AND NOT tgisinternal AND tgenabled = 'O')
UNION ALL SELECT '五個員工函式都是本版（內容含 staff_type）',
  (SELECT count(*) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.workspace_employee_create(uuid,uuid,jsonb)'), to_regprocedure('public.workspace_employee_edit_state(text)'),
     to_regprocedure('public.workspace_employee_edit(uuid,uuid,jsonb,jsonb)'), to_regprocedure('public.workspace_employee_import_check(jsonb,uuid[])'),
     to_regprocedure('public.workspace_employee_import_save(uuid,uuid,jsonb,uuid[])')) AND position('staff_type' IN p.prosrc) > 0) = 5
UNION ALL SELECT '兩個觸發器函式與五個員工函式只有 service_role 能執行（登入者與匿名不能）',
  (SELECT count(*) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.workspace_employee_create(uuid,uuid,jsonb)'), to_regprocedure('public.workspace_employee_edit_state(text)'),
     to_regprocedure('public.workspace_employee_edit(uuid,uuid,jsonb,jsonb)'), to_regprocedure('public.workspace_employee_import_check(jsonb,uuid[])'),
     to_regprocedure('public.workspace_employee_import_save(uuid,uuid,jsonb,uuid[])'), to_regprocedure('public.workspace_employee_staff_type_sync()'), to_regprocedure('public.workspace_employee_staff_type_from_onboarding()'))
     AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) = 7
UNION ALL SELECT '五個舊版函式都已備份（staff_type: 鍵 5 筆）',
  COALESCE((SELECT count(*) FROM public.ga_m7m8_function_backups WHERE name LIKE 'staff_type:%'), 0) = 5
UNION ALL SELECT '沒有「類別是 hq，但掛在 0000 以外的某間門市」的列（觸發器 A 會擋；有的話是人工直接改資料）',
  NOT EXISTS (SELECT 1 FROM public.store_employees e JOIN public.stores s ON s.id = e.store_id WHERE e.staff_type = 'hq' AND s.store_code <> '0000')
UNION ALL SELECT '沒有「類別是 store，但有所屬單位」的列',
  NOT EXISTS (SELECT 1 FROM public.store_employees WHERE staff_type = 'store' AND org_unit_id IS NOT NULL)
UNION ALL SELECT '掛在 0000 的列全部都是 hq（回填規則 1）',
  NOT EXISTS (SELECT 1 FROM public.store_employees e JOIN public.stores s ON s.id = e.store_id WHERE s.store_code = '0000' AND e.staff_type <> 'hq')
UNION ALL SELECT 'info：總部門市 0000 存在（筆數）' || ' = ' || (SELECT count(*) FROM public.stores WHERE store_code = '0000'), true
UNION ALL SELECT 'info：門市人員列數 = ' || (SELECT count(*) FROM public.store_employees WHERE staff_type = 'store'), true
UNION ALL SELECT 'info：總部人員列數 = ' || (SELECT count(*) FROM public.store_employees WHERE staff_type = 'hq') || '（在職 ' || (SELECT count(*) FROM public.store_employees WHERE staff_type = 'hq' AND is_active) || '）', true
UNION ALL SELECT 'info：總部人員未設定單位的列數 = ' || (SELECT count(*) FROM public.store_employees WHERE staff_type = 'hq' AND org_unit_id IS NULL), true;
