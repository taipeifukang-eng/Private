-- 補丁 149 檢查（唯讀）
SELECT e.employee_code, e.employee_name, s.store_code, e.position, e.employment_type, e.is_active, e.employment_status, e.staff_type, e.start_date, e.newbie_level,
  (SELECT count(*) FROM public.store_employees WHERE employee_code='FKF01509') masters
FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.employee_code='FKF01509';
