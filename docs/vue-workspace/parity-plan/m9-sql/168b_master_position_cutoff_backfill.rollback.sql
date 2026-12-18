-- 168b 還原：以備份表 id 為鍵，把 position、current_position、last_promotion_date、newbie_level 還原為備份值；
-- 同時把 public._m9_flags 的 master_position_sync_all 關掉（否則 168 的每日排程與初始化會再把職位對齊回去；要重新啟用需使用者同意）。
-- 條件為「目前值仍等於回補寫入的值」（避免覆蓋回補之後人工在員工管理改的職位）。可重複執行。還原後備份表保留，確認無誤再手動刪除。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE v_n integer;
BEGIN
  IF to_regclass('public._m9_backup_168_employee') IS NULL THEN RAISE EXCEPTION '還原中止：找不到備份表 _m9_backup_168_employee（168b 沒套用過？）'; END IF;
  UPDATE public.store_employees e
     SET position = b.position, current_position = b.current_position, last_promotion_date = b.last_promotion_date, newbie_level = b.newbie_level, updated_at = now()
    FROM public._m9_backup_168_employee b
   WHERE e.id = b.id
     AND (e.position, e.current_position, e.last_promotion_date, e.newbie_level) IS NOT DISTINCT FROM (b.after_position, b.after_current_position, b.after_last_promotion_date, b.after_newbie_level)
     AND (b.position, b.current_position, b.last_promotion_date, b.newbie_level) IS DISTINCT FROM (b.after_position, b.after_current_position, b.after_last_promotion_date, b.after_newbie_level);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF to_regclass('public._m9_flags') IS NOT NULL THEN UPDATE public._m9_flags SET enabled = false, updated_at = now(), note = '168b 還原後關閉' WHERE key = 'master_position_sync_all'; END IF;
  RAISE NOTICE '168b 還原 % 列', v_n;
END
$rb$;
COMMIT;
