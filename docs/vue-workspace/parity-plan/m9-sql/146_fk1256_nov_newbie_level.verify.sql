-- 補丁 146 檢查（唯讀）
SELECT year_month, position, newbie_level, monthly_status, calculated_block, status FROM public.monthly_staff_status WHERE employee_code='FK1256' ORDER BY year_month;
