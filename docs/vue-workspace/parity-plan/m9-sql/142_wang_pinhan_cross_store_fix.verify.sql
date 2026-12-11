-- 142 驗證（唯讀；ok 全 true）
SELECT '備份 2 筆' AS item, (SELECT count(*) FROM public.monthly_status_fix_backups WHERE patch = '142')::text AS actual,
       (SELECT count(*) FROM public.monthly_status_fix_backups WHERE patch = '142') = 2 AS ok
UNION ALL SELECT 'FK0855 2026-01 兩列（0048、0019）都是跨店支援', (SELECT count(*) FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id WHERE upper(btrim(m.employee_code)) = 'FK0855' AND m.year_month = '2026-01' AND s.store_code IN ('0048','0019') AND m.monthly_status = 'cross_store_support')::text,
       (SELECT count(*) FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id WHERE upper(btrim(m.employee_code)) = 'FK0855' AND m.year_month = '2026-01' AND s.store_code IN ('0048','0019') AND m.monthly_status = 'cross_store_support') = 2
UNION ALL SELECT '兩列區塊都是 3', (SELECT count(*) FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '142' AND b.row_id = m.id WHERE m.calculated_block = 3)::text,
       (SELECT count(*) FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '142' AND b.row_id = m.id WHERE m.calculated_block = 3) = 2
UNION ALL SELECT '調整紀錄 2 筆', (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁142：王品涵跨店支援更正（2026-12-11 規格 X1）')::text,
       (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁142：王品涵跨店支援更正（2026-12-11 規格 X1）') = 2;
