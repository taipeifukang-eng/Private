-- 138 驗證（唯讀；ok 全 true）
SELECT '備份 36 筆' AS item, (SELECT count(*) FROM public.monthly_status_fix_backups WHERE patch = '138')::text AS actual,
       (SELECT count(*) FROM public.monthly_status_fix_backups WHERE patch = '138') = 36 AS ok
UNION ALL SELECT '備份的 36 筆現在都是整月在職、沒有「入職」原因', (SELECT count(*) FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '138' AND b.row_id = m.id WHERE m.monthly_status = 'full_month' AND coalesce(m.partial_month_reason, '') <> '入職')::text,
       (SELECT count(*) FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '138' AND b.row_id = m.id WHERE m.monthly_status = 'full_month' AND coalesce(m.partial_month_reason, '') <> '入職') = 36
UNION ALL SELECT '區塊都沒有改變', (SELECT count(*) FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '138' AND b.row_id = m.id WHERE m.calculated_block IS DISTINCT FROM (b.row_data->>'calculated_block')::integer)::text,
       NOT EXISTS (SELECT 1 FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '138' AND b.row_id = m.id WHERE m.calculated_block IS DISTINCT FROM (b.row_data->>'calculated_block')::integer)
UNION ALL SELECT '調整紀錄：狀態 36 筆', (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁138：兼職到職狀態沿用修正（2026-12-11）' AND field = 'monthly_status')::text,
       (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁138：兼職到職狀態沿用修正（2026-12-11）' AND field = 'monthly_status') = 36
UNION ALL SELECT '調整紀錄：清除「入職」原因 13 筆', (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁138：兼職到職狀態沿用修正（2026-12-11）' AND field = 'partial_month_reason')::text,
       (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE movement_label = '補丁138：兼職到職狀態沿用修正（2026-12-11）' AND field = 'partial_month_reason') = 13
UNION ALL SELECT '已無兼職到職被沿用的資料', (SELECT count(*) FROM public.monthly_staff_status m
        WHERE m.monthly_status = 'new_hire' AND m.employment_type = 'part_time'
          AND to_char((m.start_date AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM') < m.year_month
          AND NOT EXISTS (SELECT 1 FROM public.employee_movement_history h WHERE upper(btrim(h.employee_code)) = upper(btrim(m.employee_code)) AND h.movement_type = 'onboarding'
                          AND to_char((h.movement_date AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM') = m.year_month))::text,
       NOT EXISTS (SELECT 1 FROM public.monthly_staff_status m
        WHERE m.monthly_status = 'new_hire' AND m.employment_type = 'part_time'
          AND to_char((m.start_date AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM') < m.year_month
          AND NOT EXISTS (SELECT 1 FROM public.employee_movement_history h WHERE upper(btrim(h.employee_code)) = upper(btrim(m.employee_code)) AND h.movement_type = 'onboarding'
                          AND to_char((h.movement_date AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM') = m.year_month));
