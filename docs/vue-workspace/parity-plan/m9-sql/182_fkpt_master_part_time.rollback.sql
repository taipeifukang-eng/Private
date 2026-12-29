-- 還原補丁 182：只還原正兼職與 FKPT102 職位，且只還原目前仍是本補丁寫入值的欄位；備份表保留。執行需使用者同意。
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE public.store_employees e SET employment_type=b.employment_type, updated_at=now() FROM public._m9_backup_182_employee b WHERE e.id=b.id AND e.employment_type='part_time';
UPDATE public.store_employees e SET position=b.position, current_position=b.current_position FROM public._m9_backup_182_employee b WHERE e.id=b.id AND b.employee_code='FKPT102' AND e.position='兼職助理' AND e.current_position='兼職助理';
COMMIT;
