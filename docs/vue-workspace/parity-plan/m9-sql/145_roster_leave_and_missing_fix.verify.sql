-- 補丁 145 檢查（唯讀）
SELECT 'roster' k, s.store_code, m.year_month, m.employee_code, m.monthly_status, m.work_days::text, m.partial_month_reason, m.partial_month_notes, m.newbie_level, m.status, m.calculated_block::text
FROM public.monthly_staff_status m JOIN public.stores s ON s.id=m.store_id
WHERE m.employee_code='FK1256' OR (m.employee_code IN ('FK1067','FK0378') AND m.year_month BETWEEN '2025-11' AND '2026-02')
UNION ALL
SELECT 'movement', s.store_code, to_char(h.movement_date,'YYYY-MM-DD'), h.employee_code, h.movement_type, NULL, NULL, NULL, NULL, NULL, NULL
FROM public.employee_movement_history h JOIN public.stores s ON s.id=h.store_id WHERE h.employee_code IN ('FK1067','FK0378')
UNION ALL
SELECT 'master', s.store_code, e.employment_status, e.employee_code, e.is_active::text, NULL, NULL, NULL, NULL, NULL, NULL
FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.employee_code IN ('FK1067','FK0378','FK1256')
UNION ALL
SELECT 'summary', s.store_code, x.year_month, NULL, x.store_status, x.total_employees::text, x.confirmed_count::text,
  (SELECT count(*) FROM public.monthly_staff_status m WHERE m.store_id=x.store_id AND m.year_month=x.year_month)::text, NULL, NULL, NULL
FROM public.monthly_store_summary x JOIN public.stores s ON s.id=x.store_id
WHERE (s.store_code, x.year_month) IN (('0032','2026-07'),('0032','2026-09'),('0017','2026-01'),('0041B','2025-12'))
ORDER BY 1,2,3,4;
