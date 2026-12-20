-- 168b 驗證（唯讀；ok 全 true）。
SELECT '備份表存在且有資料（RLS 開啟）' AS item,
       COALESCE((SELECT c.relrowsecurity AND (SELECT count(*) > 0 FROM public._m9_backup_168_employee) FROM pg_class c WHERE c.oid = to_regclass('public._m9_backup_168_employee')), false) AS ok
UNION ALL SELECT '回補後沒有任何候選（主檔職位都已對齊基準日 D）',
       COALESCE((SELECT count(*) = 0 FROM public.workspace_employee_master_position_candidates()), false)
UNION ALL SELECT '備份表每一列都已記錄回補後值（after_current_position 非空）',
       COALESCE((SELECT bool_and(after_current_position IS NOT NULL) FROM public._m9_backup_168_employee), false)
UNION ALL SELECT '備份的員編都還在主檔（逐列 id 對得上）',
       COALESCE((SELECT bool_and(EXISTS (SELECT 1 FROM public.store_employees e WHERE e.id = b.id)) FROM public._m9_backup_168_employee b), false)
UNION ALL SELECT '回補後在職非兼職列沒有因升職而為「代理店長」的人（沒有升職或代理異動史者除外，由健檢 166 處理）',
       COALESCE((SELECT count(*) = 0 FROM public.store_employees e WHERE e.is_active AND btrim(coalesce(e.current_position, e.position, '')) = '代理店長' AND coalesce(e.employment_type, 'full_time') <> 'part_time'
         AND EXISTS (SELECT 1 FROM public.employee_movement_history h WHERE h.employee_code = e.employee_code AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長'
           AND h.movement_date <= public.workspace_master_position_cutoff())), false)
UNION ALL SELECT '備份值與回補後值只差 position／current_position／last_promotion_date／newbie_level（其餘欄位逐欄與備份相同）',
       COALESCE((SELECT bool_and(e.employee_code = b.employee_code AND e.store_id IS NOT DISTINCT FROM b.store_id AND e.is_active IS NOT DISTINCT FROM b.is_active
         AND e.employment_status IS NOT DISTINCT FROM b.employment_status AND e.start_date IS NOT DISTINCT FROM b.start_date AND e.birthday IS NOT DISTINCT FROM b.birthday
         AND e.employment_type IS NOT DISTINCT FROM b.employment_type AND e.is_pharmacist IS NOT DISTINCT FROM b.is_pharmacist) FROM public._m9_backup_168_employee b JOIN public.store_employees e ON e.id = b.id), false);
