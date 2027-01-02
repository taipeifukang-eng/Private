-- 還原補丁 190（要使用者同意）。若已套補丁 188 且 0062B 2027-01 尚未初始化，防護觸發器會擋下寫回。
BEGIN;
INSERT INTO public.monthly_staff_status SELECT * FROM public._m9_backup_190_mss b
  WHERE NOT EXISTS (SELECT 1 FROM public.monthly_staff_status m WHERE m.id = b.id);
COMMIT;
