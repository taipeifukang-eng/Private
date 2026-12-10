-- 補丁 131 檢查（唯讀）：重複列、彙總人數、12 月未動、李怡靜無主檔、黃昭儒藥師
SELECT 'dup' k, count(*) FROM (SELECT store_id,year_month,employee_code FROM public.monthly_staff_status m JOIN public._m9_backup_131_pairs p USING (store_id,year_month) GROUP BY 1,2,3 HAVING count(*)>1) d
UNION ALL SELECT 'summary_mismatch', count(*) FROM public.monthly_store_summary x JOIN public._m9_backup_131_pairs p USING (store_id,year_month) WHERE x.total_employees <> (SELECT count(*) FROM public.monthly_staff_status m WHERE m.store_id=x.store_id AND m.year_month=x.year_month)
UNION ALL SELECT 'rows_before', count(*) FROM public._m9_backup_131_mss
UNION ALL SELECT 'rows_after', count(*) FROM public.monthly_staff_status m JOIN public._m9_backup_131_pairs p USING (store_id,year_month)
UNION ALL SELECT 'dec_pairs', count(*) FROM public._m9_backup_131_pairs WHERE year_month>='2026-12'
UNION ALL SELECT 'fkf04507_master', count(*) FROM public.store_employees WHERE employee_code='FKF04507'
UNION ALL SELECT 'fkpt094_pharm', count(*) FROM public.store_employees WHERE employee_code='FKPT094' AND is_pharmacist;
