-- 167b 還原：把補丁補入的欄位還原成空值（依備份表 public._m9_backup_167_employee，id 為鍵）。
-- 只有「目前值仍等於補丁補入的值」才還原，避免蓋掉之後人工改過的值。還原後刪除備份表。可重複執行（備份表不存在就略過）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE v_n integer;
BEGIN
  IF to_regclass('public._m9_backup_167_employee') IS NULL THEN RAISE NOTICE '沒有備份表，無需還原'; RETURN; END IF;
  UPDATE public.store_employees e
     SET start_date = CASE WHEN b.applied_start_date IS NOT NULL AND e.start_date = b.applied_start_date THEN NULL ELSE e.start_date END,
         birthday = CASE WHEN b.applied_birthday IS NOT NULL AND e.birthday = b.applied_birthday THEN NULL ELSE e.birthday END,
         newbie_level = CASE WHEN b.applied_newbie_level IS NOT NULL AND e.newbie_level = b.applied_newbie_level THEN NULL ELSE e.newbie_level END,
         user_id = CASE WHEN b.applied_user_id IS NOT NULL AND e.user_id = b.applied_user_id THEN NULL ELSE e.user_id END
    FROM public._m9_backup_167_employee b
   WHERE b.id = e.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DROP TABLE public._m9_backup_167_employee;
  RAISE NOTICE '167b 已還原 % 列', v_n;
END
$rb$;
COMMIT;
