-- 補丁 148 驗證（唯讀；ok 應全為 true）
SELECT item, ok FROM (
SELECT 1 n, '2026-12 名單 0 列' item, NOT EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE year_month='2026-12') ok
UNION ALL SELECT 2, '2026-12 彙總 0 列', NOT EXISTS (SELECT 1 FROM public.monthly_store_summary WHERE year_month='2026-12')
UNION ALL SELECT 3, '2026-12 調整記錄 0 列', NOT EXISTS (SELECT 1 FROM public.monthly_staff_adjustment_log WHERE year_month='2026-12')
UNION ALL SELECT 4, '備份：名單 46、彙總 8、調整記錄 2', (SELECT count(*) FROM public._m9_backup_148_mss)=46 AND (SELECT count(*) FROM public._m9_backup_148_summary)=8 AND (SELECT count(*) FROM public._m9_backup_148_adjlog)=2
UNION ALL SELECT 5, '備份名單原本全是 draft、業績交易數 0', (SELECT count(*) FROM public._m9_backup_148_mss WHERE status='draft' AND coalesce(sales_amount,0)=0 AND coalesce(transaction_count,0)=0)=46
UNION ALL SELECT 6, '沒有殘留參照已刪名單列（績效明細／員購配對／覆核）',
  NOT EXISTS (SELECT 1 FROM public.monthly_performance_details WHERE staff_status_id IN (SELECT id FROM public._m9_backup_148_mss))
  AND NOT EXISTS (SELECT 1 FROM public.employee_purchase_sales WHERE matched_staff_status_id IN (SELECT id FROM public._m9_backup_148_mss))
  AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_recheck WHERE monthly_staff_status_id IN (SELECT id FROM public._m9_backup_148_mss))
UNION ALL SELECT 7, '陳寬祐：一筆未作廢進行中的雙店長段，生效日 2025-12-01，0017 店長＋0047 店長',
  (SELECT count(*) FROM public.employee_dual_store_assignments WHERE employee_code='FK0482' AND voided_at IS NULL)=1
  AND EXISTS (SELECT 1 FROM public.employee_dual_store_assignments a WHERE a.employee_code='FK0482' AND a.voided_at IS NULL AND a.end_date IS NULL AND a.start_date='2025-12-01' AND a.employee_name='陳寬祐'
    AND (SELECT string_agg(t.store_code||':'||s.role, ',' ORDER BY t.store_code) FROM public.employee_dual_store_assignment_stores s JOIN public.stores t ON t.id=s.store_id WHERE s.assignment_id=a.id) = '0017:manager,0047:manager')
UNION ALL SELECT 8, '蔡佳妤：一筆未作廢進行中的雙店長段，生效日 2026-09-01，0048 店長＋0019 代理店長',
  (SELECT count(*) FROM public.employee_dual_store_assignments WHERE employee_code='FK0389' AND voided_at IS NULL)=1
  AND EXISTS (SELECT 1 FROM public.employee_dual_store_assignments a WHERE a.employee_code='FK0389' AND a.voided_at IS NULL AND a.end_date IS NULL AND a.start_date='2026-09-01' AND a.employee_name='蔡佳妤'
    AND (SELECT string_agg(t.store_code||':'||s.role, ',' ORDER BY t.store_code) FROM public.employee_dual_store_assignment_stores s JOIN public.stores t ON t.id=s.store_id WHERE s.assignment_id=a.id) = '0019:acting_manager,0048:manager')
UNION ALL SELECT 9, '陳寬祐歷史列 2 筆（dual_store_assign、2025-12-01、店長）',
  (SELECT string_agg(t.store_code||':'||h.new_value, ',' ORDER BY t.store_code) FROM public.employee_movement_history h JOIN public.stores t ON t.id=h.store_id
    WHERE h.employee_code='FK0482' AND h.movement_type='dual_store_assign' AND h.movement_date='2025-12-01' AND h.old_value IS NULL AND h.dual_assignment_id IS NOT NULL)='0017:店長,0047:店長'
  AND (SELECT count(*) FROM public.employee_movement_history h WHERE h.employee_code='FK0482' AND h.movement_type IN ('dual_store_assign','dual_store_end'))=2
UNION ALL SELECT 10, '蔡佳妤歷史列 2 筆（2026-09-01；0048 店長、0019 代理店長）',
  (SELECT string_agg(t.store_code||':'||h.new_value, ',' ORDER BY t.store_code) FROM public.employee_movement_history h JOIN public.stores t ON t.id=h.store_id
    WHERE h.employee_code='FK0389' AND h.movement_type='dual_store_assign' AND h.movement_date='2026-09-01' AND h.old_value IS NULL AND h.dual_assignment_id IS NOT NULL)='0019:代理店長,0048:店長'
  AND (SELECT count(*) FROM public.employee_movement_history h WHERE h.employee_code='FK0389' AND h.movement_type IN ('dual_store_assign','dual_store_end'))=2
UNION ALL SELECT 11, '歷史列的 dual_assignment_id 與各自雙店長段一致',
  (SELECT count(*) FROM public.employee_movement_history h JOIN public.employee_dual_store_assignments a ON a.id=h.dual_assignment_id AND a.employee_code=h.employee_code
    WHERE h.employee_code IN ('FK0482','FK0389') AND h.movement_type='dual_store_assign'
      AND h.store_id IN (SELECT store_id FROM public.employee_dual_store_assignment_stores WHERE assignment_id=a.id))=4
UNION ALL SELECT 17, '4 筆歷史列與 2 個雙店長段：notes 為補丁148 補登、created_by 為 actor',
  (SELECT count(*) FROM public.employee_movement_history h WHERE h.employee_code IN ('FK0482','FK0389') AND h.movement_type='dual_store_assign'
     AND h.notes='補丁148：上線補登（X6）' AND h.created_by='cdc187e8-0f82-46b7-8247-5782d1dcc259')=4
  AND (SELECT count(*) FROM public.employee_dual_store_assignments a WHERE a.employee_code IN ('FK0482','FK0389')
     AND a.notes='補丁148：上線補登（X6）' AND a.created_by='cdc187e8-0f82-46b7-8247-5782d1dcc259')=2
UNION ALL SELECT 12, 'workspace_dual_state 2026-12 對 4 個門市都回 active',
  (SELECT count(*) FROM (VALUES ('FK0482','0017'),('FK0482','0047'),('FK0389','0048'),('FK0389','0019')) v(c,sc) JOIN public.stores s ON s.store_code=v.sc
    WHERE public.workspace_dual_state(v.c, s.id, '2026-12')='active')=4
UNION ALL SELECT 13, 'workspace_dual_state 角色：0017／0047／0048 店長、0019 代理店長（manager／acting_manager）',
  (SELECT string_agg(v.sc||':'||coalesce(public.workspace_dual_role(v.c, s.id, '2026-12'),'-'), ',' ORDER BY v.sc) FROM (VALUES ('FK0482','0017'),('FK0482','0047'),('FK0389','0048'),('FK0389','0019')) v(c,sc) JOIN public.stores s ON s.store_code=v.sc)
   = '0017:manager,0019:acting_manager,0047:manager,0048:manager'
UNION ALL SELECT 14, '兩人主檔與備份完全相同（未被觸發器改動）',
  NOT EXISTS (SELECT 1 FROM (SELECT * FROM public.store_employees WHERE employee_code IN ('FK0482','FK0389') EXCEPT SELECT * FROM public._m9_backup_148_employee) d)
  AND NOT EXISTS (SELECT 1 FROM (SELECT * FROM public._m9_backup_148_employee EXCEPT SELECT * FROM public.store_employees WHERE employee_code IN ('FK0482','FK0389')) d)
UNION ALL SELECT 15, '還原用 id 備份：2 段、4 歷史列，且都還存在',
  (SELECT count(*) FROM public._m9_backup_148_dual WHERE kind='assignment' AND id IN (SELECT id FROM public.employee_dual_store_assignments))=2
  AND (SELECT count(*) FROM public._m9_backup_148_dual WHERE kind='history' AND id IN (SELECT id FROM public.employee_movement_history))=4
UNION ALL SELECT 16, '備份表已啟用 RLS 且 anon／authenticated 無權限',
  coalesce((SELECT bool_and(c.relrowsecurity) FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN ('_m9_backup_148_mss','_m9_backup_148_summary','_m9_backup_148_adjlog','_m9_backup_148_employee','_m9_backup_148_dual')),false)
  AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE table_schema='public' AND table_name LIKE '\_m9\_backup\_148\_%' AND grantee IN ('anon','authenticated'))
) t ORDER BY n;
