-- 唯讀預檢（補丁 151，只有 SELECT）：套用前先看現況。
-- 1) 是否已套過（兩張表、兩支函式）
SELECT to_regclass('public.employee_health_acks') IS NOT NULL AS acks_exists, to_regclass('public.employee_health_fix_log') IS NOT NULL AS fix_log_exists,
       to_regprocedure('public.workspace_employee_health(text)') IS NOT NULL AS health_fn_exists, to_regprocedure('public.workspace_employee_health_fix(uuid,text,jsonb)') IS NOT NULL AS fix_fn_exists;
-- 2) 相依欄位是否齊全（缺欄位的話，補丁的前置檢查會中止）
SELECT t.tbl, t.col, EXISTS(SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t.tbl AND c.column_name=t.col) AS present
FROM (VALUES ('store_employees','staff_type'),('store_employees','employment_status'),('store_employees','current_position'),('monthly_staff_status','status'),('employee_movement_history','movement_type'),('profiles','full_name')) AS t(tbl,col);
-- 3) 範圍：門市人員與總部人員的在職主檔數
SELECT coalesce(e.staff_type,'store') AS staff_type, (s.store_code='0000') AS at_hq_store, count(*) AS active_masters
FROM public.store_employees e LEFT JOIN public.stores s ON s.id=e.store_id WHERE e.is_active GROUP BY 1,2 ORDER BY 1,2;
