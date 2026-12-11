-- 補丁 134 檢查（唯讀）
SELECT e.employee_code, s.store_code, e.is_active, e.employment_status, e.staff_type,
  (SELECT string_agg(movement_type||' '||movement_date, '、' ORDER BY movement_date) FROM public.employee_movement_history WHERE employee_code='FK0391') movements,
  (SELECT count(*) FROM public.monthly_staff_status WHERE employee_code='FK0391') roster_rows
FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.employee_code='FK0391';
