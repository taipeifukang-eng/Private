-- 補丁 182 驗證（唯讀）：前 4 欄應全為 true；p101、p102 為目前值。
SELECT (SELECT count(*) FROM public._m9_backup_182_employee)=23 AS backup_23,
 NOT EXISTS(SELECT 1 FROM public.store_employees WHERE upper(btrim(employee_code)) LIKE 'FKPT%' AND employment_type IS DISTINCT FROM 'part_time') AS all_fkpt_part_time,
 (SELECT count(*) FROM public._m9_backup_182_employee b JOIN public.store_employees e ON e.id=b.id WHERE e.employment_type='part_time')=23 AS changed_23,
 NOT EXISTS(SELECT 1 FROM public._m9_backup_182_employee b LEFT JOIN public.store_employees e ON e.id=b.id
  WHERE (to_jsonb(e)-ARRAY['employment_type','updated_at']-CASE WHEN b.employee_code='FKPT102' THEN ARRAY['position','current_position'] ELSE ARRAY[]::text[] END)
   IS DISTINCT FROM (to_jsonb(b)-ARRAY['employment_type','updated_at']-CASE WHEN b.employee_code='FKPT102' THEN ARRAY['position','current_position'] ELSE ARRAY[]::text[] END)) AS other_columns_same,
 (SELECT employment_type||'／'||current_position FROM public.store_employees WHERE employee_code='FKPT101') AS p101,
 (SELECT employment_type||'／'||current_position||'／'||position FROM public.store_employees WHERE employee_code='FKPT102') AS p102;
