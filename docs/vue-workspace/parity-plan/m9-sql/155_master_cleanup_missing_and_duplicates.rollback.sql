-- 補丁 155 還原：刪補上的兩筆主檔，其他 5 筆依備份還原
BEGIN;
DELETE FROM public.store_employees WHERE id IN ('15500000-0000-4000-8000-000000001505','15500000-0000-4000-8000-000000004507');
UPDATE public.store_employees e SET is_active=b.is_active, employment_status=b.employment_status, start_date=b.start_date,
  last_movement_date=b.last_movement_date, last_movement_type=b.last_movement_type
FROM public._m9_backup_155_employee b WHERE b.id=e.id;
COMMIT;
