-- 167b 驗證（唯讀；ok 全 true）。
SELECT '備份表存在且有資料' AS item, COALESCE((SELECT count(*) > 0 FROM public._m9_backup_167_employee), false) AS ok
UNION ALL SELECT '備份表開啟 RLS 且 anon／authenticated 無權限', COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = 'public._m9_backup_167_employee'::regclass), false)
   AND NOT has_table_privilege('anon', 'public._m9_backup_167_employee', 'SELECT') AND NOT has_table_privilege('authenticated', 'public._m9_backup_167_employee', 'SELECT')
UNION ALL SELECT '備份的候選列到職日原本全是空', COALESCE((SELECT bool_and(start_date IS NULL) FROM public._m9_backup_167_employee), false)
UNION ALL SELECT '補回後這些列的 start_date 全非空且等於補入值（除非人工改過：不等的列數 = 0）',
   (SELECT count(*) FROM public._m9_backup_167_employee b JOIN public.store_employees e ON e.id = b.id WHERE e.start_date IS DISTINCT FROM b.applied_start_date) = 0
UNION ALL SELECT '補入值 = 同員編非在職舊列的非空到職日最小值', (SELECT count(*) FROM public._m9_backup_167_employee b WHERE b.applied_start_date IS DISTINCT FROM
   (SELECT min(o.start_date) FROM public.store_employees o WHERE o.employee_code = b.employee_code AND o.id <> b.id AND NOT o.is_active AND o.start_date IS NOT NULL)) = 0
UNION ALL SELECT '有入職異動者：補入值 = 入職異動日（不一致的人數 = 0）', (SELECT count(*) FROM public._m9_backup_167_employee b
   WHERE EXISTS (SELECT 1 FROM public.employee_movement_history h WHERE h.employee_code = b.employee_code AND h.movement_type = 'onboarding' AND h.store_id IS NOT NULL)
     AND b.applied_start_date IS DISTINCT FROM (SELECT min(h.movement_date) FROM public.employee_movement_history h WHERE h.employee_code = b.employee_code AND h.movement_type = 'onboarding' AND h.store_id IS NOT NULL)) = 0
UNION ALL SELECT '名冊（monthly_staff_status）有到職日者與補入值相同（不一致的人數 = 0）', (SELECT count(*) FROM public._m9_backup_167_employee b
   WHERE EXISTS (SELECT 1 FROM public.monthly_staff_status m WHERE m.employee_code = b.employee_code AND m.start_date IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_status m WHERE m.employee_code = b.employee_code AND m.start_date = b.applied_start_date)) = 0
UNION ALL SELECT '除 start_date／birthday／newbie_level／user_id／updated_at 外，所有欄位與備份相同（不同的列數 = 0）', (SELECT count(*) FROM public._m9_backup_167_employee b JOIN public.store_employees e ON e.id = b.id
   WHERE (to_jsonb(e) - ARRAY['start_date','birthday','newbie_level','user_id','updated_at'])
      <> (to_jsonb(b) - ARRAY['start_date','birthday','newbie_level','user_id','updated_at','applied_start_date','applied_birthday','applied_newbie_level','applied_user_id','backed_up_at'])) = 0
UNION ALL SELECT '原本就有值的 birthday／newbie_level／user_id 沒被覆蓋', (SELECT count(*) FROM public._m9_backup_167_employee b JOIN public.store_employees e ON e.id = b.id
   WHERE (b.birthday IS NOT NULL AND e.birthday IS DISTINCT FROM b.birthday) OR (b.newbie_level IS NOT NULL AND e.newbie_level IS DISTINCT FROM b.newbie_level) OR (b.user_id IS NOT NULL AND e.user_id IS DISTINCT FROM b.user_id)) = 0
UNION ALL SELECT '同一個 user_id 沒有出現在兩筆以上在職列（補 user_id 的衝突檢查）', (SELECT count(*) FROM public.store_employees x JOIN public._m9_backup_167_employee b ON b.applied_user_id = x.user_id WHERE x.is_active AND x.id <> b.id) = 0;
