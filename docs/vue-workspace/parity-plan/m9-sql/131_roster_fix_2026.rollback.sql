-- 補丁 131 還原：把受影響門市月份的名單列、彙總列、異動、主檔還原成套用前的備份，最後刪除備份表。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN IF to_regclass('public._m9_backup_131_mss') IS NULL THEN RAISE EXCEPTION '找不到補丁 131 備份表，無法還原'; END IF; END $$;
DELETE FROM public.monthly_staff_status m USING public._m9_backup_131_pairs p WHERE p.store_id=m.store_id AND p.year_month=m.year_month;
INSERT INTO public.monthly_staff_status SELECT * FROM public._m9_backup_131_mss;
DELETE FROM public.monthly_store_summary x USING public._m9_backup_131_pairs p WHERE p.store_id=x.store_id AND p.year_month=x.year_month AND NOT EXISTS (SELECT 1 FROM public._m9_backup_131_summary b WHERE b.id=x.id);
UPDATE public.monthly_store_summary x SET total_employees=b.total_employees, confirmed_count=b.confirmed_count, updated_at=b.updated_at FROM public._m9_backup_131_summary b WHERE b.id=x.id;
UPDATE public.employee_movement_history h SET notes=b.notes, onboarding_is_pharmacist=b.onboarding_is_pharmacist FROM public._m9_backup_131_movement b WHERE b.id=h.id;
DELETE FROM public.employee_movement_history WHERE id='13100000-0000-4000-8000-000000000062';
DELETE FROM public.store_employees WHERE employee_code='FKF04507' AND NOT EXISTS (SELECT 1 FROM public._m9_backup_131_employee b WHERE b.employee_code='FKF04507');
UPDATE public.store_employees e SET is_pharmacist=b.is_pharmacist, position=b.position, employment_type=b.employment_type, is_active=b.is_active, employment_status=b.employment_status FROM public._m9_backup_131_employee b WHERE b.id=e.id;
DROP TABLE public._m9_backup_131_pairs, public._m9_backup_131_mss, public._m9_backup_131_summary, public._m9_backup_131_movement, public._m9_backup_131_employee;
COMMIT;
