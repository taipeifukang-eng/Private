-- 補丁 187 驗證（唯讀；ok 應全為 true）。請在套用後、重新初始化 2026-12 之前執行（初始化後第 1、7 項會是 false，屬正常）。
SELECT item, ok FROM (
SELECT 1 n, '2026-12 名單 0 列' item, NOT EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE year_month = '2026-12') ok
UNION ALL SELECT 2, '備份：名單 17、月摘要 2', (SELECT count(*) FROM public._m9_backup_187_mss) = 17 AND (SELECT count(*) FROM public._m9_backup_187_summary) = 2
UNION ALL SELECT 3, '0019、0064 月摘要為未送審（pending、submitted_at／by 空）',
  (SELECT count(*) FROM public.monthly_store_summary x JOIN public.stores s ON s.id = x.store_id
    WHERE x.year_month = '2026-12' AND s.store_code IN ('0019','0064') AND x.store_status = 'pending' AND x.submitted_at IS NULL AND x.submitted_by IS NULL) = 2
UNION ALL SELECT 4, '這兩列摘要的其他欄位與備份相同',
  (SELECT count(*) FROM public.monthly_store_summary x JOIN public._m9_backup_187_summary b ON b.id = x.id
    WHERE to_jsonb(x) - '{store_status,submitted_at,submitted_by,updated_at}'::text[] = to_jsonb(b) - '{store_status,submitted_at,submitted_by,updated_at}'::text[]) = 2
UNION ALL SELECT 5, '2026-12 沒有已送審或已確認的月摘要',
  NOT EXISTS (SELECT 1 FROM public.monthly_store_summary WHERE year_month = '2026-12' AND store_status IN ('submitted','confirmed'))
UNION ALL SELECT 6, '沒有殘留指向已刪名單列（績效明細／員購／覆核／調整記錄／交通費暫存）',
  NOT EXISTS (SELECT 1 FROM public.monthly_performance_details WHERE staff_status_id IN (SELECT id FROM public._m9_backup_187_mss))
  AND NOT EXISTS (SELECT 1 FROM public.employee_purchase_sales WHERE matched_staff_status_id IN (SELECT id FROM public._m9_backup_187_mss))
  AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_recheck WHERE monthly_staff_status_id IN (SELECT id FROM public._m9_backup_187_mss))
  AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_adjustment_log WHERE monthly_staff_status_id IN (SELECT id FROM public._m9_backup_187_mss))
  AND NOT EXISTS (SELECT 1 FROM public.monthly_transport_pending WHERE merged_status_id IN (SELECT id FROM public._m9_backup_187_mss))
UNION ALL SELECT 7, '交通費暫存保留原金額且為尚未併入',
  (SELECT count(*) FROM public.monthly_transport_pending p JOIN public._m9_backup_187_pending b ON b.id = p.id
    WHERE p.merged_at IS NULL AND p.merged_status_id IS NULL AND p.monthly_transport_expense = b.monthly_transport_expense)
  = (SELECT count(*) FROM public._m9_backup_187_pending)
UNION ALL SELECT 8, '備份表已啟用 RLS 且 anon／authenticated 無權限',
  (SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relrowsecurity
     AND c.relname IN ('_m9_backup_187_mss','_m9_backup_187_summary','_m9_backup_187_eps','_m9_backup_187_recheck','_m9_backup_187_adjlog','_m9_backup_187_pending')) = 6
  AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name LIKE '\_m9\_backup\_187\_%' AND grantee IN ('anon','authenticated','PUBLIC'))
) t ORDER BY n;
