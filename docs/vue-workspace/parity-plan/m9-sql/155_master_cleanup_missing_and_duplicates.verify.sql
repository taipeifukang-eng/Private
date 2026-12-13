-- 補丁 155 檢查（唯讀）
SELECT e.employee_code, e.employee_name, s.store_code, e.is_active, e.employment_status, to_char(e.start_date,'YYYY-MM-DD') start_date, e.last_movement_type
FROM public.store_employees e LEFT JOIN public.stores s ON s.id=e.store_id
WHERE e.employee_code IN ('FKF01505','FKF04507','FK1289','FK1143','FK0425','FK0855','FK0482','FK0888','FK1293')
ORDER BY 1, 4 DESC, 3;
