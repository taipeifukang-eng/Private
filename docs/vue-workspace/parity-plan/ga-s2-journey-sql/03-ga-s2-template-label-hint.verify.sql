-- 03-ga-s2-template-label-hint 只讀驗證（型號貼標位置說明與範例圖）：每列回 pass 或 fail，全部 pass 才算套用成功。只有 SELECT，沒有任何寫入。
SELECT 'ga_equipment_templates 有 label_position_note（text）' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment_templates' AND column_name = 'label_position_note' AND data_type = 'text') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '說明字數 ≤200 的 CHECK 存在' AS check_name,
  CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_templates_label_note_len' AND conrelid = 'public.ga_equipment_templates'::regclass) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '範例圖資料表存在，且 RLS 已開啟' AS check_name,
  CASE WHEN to_regclass('public.ga_equipment_template_label_images') IS NOT NULL
    AND (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ga_equipment_template_label_images'::regclass) THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '一個型號只有一張有效範例圖的唯一索引存在' AS check_name,
  CASE WHEN to_regclass('public.uq_ga_template_label_image_active') IS NOT NULL THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '範例圖資料表只開放登入者讀取（匿名沒有任何權限、登入者沒有寫入權限）' AS check_name,
  CASE WHEN to_regclass('public.ga_equipment_template_label_images') IS NOT NULL
    AND has_table_privilege('authenticated', 'public.ga_equipment_template_label_images', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_template_label_images', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_template_label_images', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.ga_equipment_template_label_images', 'DELETE')
    AND NOT has_table_privilege('anon', 'public.ga_equipment_template_label_images', 'SELECT') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '三個新函式存在，只開放給登入者（匿名不能執行）' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamptz)') IS NOT NULL
    AND to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)') IS NOT NULL
    AND to_regprocedure('public.ga_ws_template_label_image_clear(uuid)') IS NOT NULL
    AND has_function_privilege('authenticated', 'public.ga_ws_template_label_note_set(uuid,text,timestamptz)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.ga_ws_template_label_image_clear(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_template_label_note_set(uuid,text,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ga_ws_template_label_image_clear(uuid)', 'EXECUTE') THEN 'pass' ELSE 'fail' END AS result
UNION ALL
SELECT '三個新函式都要求設備型號管理權限' AS check_name,
  CASE WHEN to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamptz)') IS NOT NULL
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_template_label_note_set(uuid,text,timestamptz)'::regprocedure) LIKE '%equipment_template.manage%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)'::regprocedure) LIKE '%equipment_template.manage%'
    AND (SELECT prosrc FROM pg_proc WHERE oid = 'public.ga_ws_template_label_image_clear(uuid)'::regprocedure) LIKE '%equipment_template.manage%' THEN 'pass' ELSE 'fail' END AS result;
