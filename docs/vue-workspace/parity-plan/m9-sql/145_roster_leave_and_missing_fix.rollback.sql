-- 補丁 145 還原：刪補上的名單與異動，放回刪掉的名單，主檔與彙總依備份還原
BEGIN;
DELETE FROM public.monthly_staff_status WHERE id IN ('14500000-0000-4000-8000-000000202607','14500000-0000-4000-8000-000000202609');
DELETE FROM public.employee_movement_history WHERE id IN ('14500000-0000-4000-8000-000000001067','14500000-0000-4000-8000-000000000378','14500000-0000-4000-8000-000000010378');
INSERT INTO public.monthly_staff_status SELECT * FROM public._m9_backup_145_mss;
UPDATE public.store_employees e SET employment_status=b.employment_status, is_active=b.is_active,
  last_movement_date=b.last_movement_date, last_movement_type=b.last_movement_type, position=b.position, current_position=b.current_position
FROM public._m9_backup_145_employee b WHERE b.id=e.id;
UPDATE public.monthly_store_summary x SET total_employees=b.total_employees, confirmed_count=b.confirmed_count
FROM public._m9_backup_145_summary b WHERE b.id=x.id;
COMMIT;
