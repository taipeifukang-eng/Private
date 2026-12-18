-- 168 還原：6 支函式換回套用前版本（取自 public._m9_backup_168_fn，換回後檢查 md5 必須是舊版）、重建被刪的 trigger_auto_handle_movement、刪除 168 新增的 5 支函式與備份表。可重複執行。
-- 還原順序：若 168b 已套用，必須先跑 168b rollback（它會關閉批次對齊開關）；只還原 168b 而 168 保持套用時，開關已關，排程不會再對齊回去。
-- 還原不處理資料：168b 回補過的主檔欄位要先跑 168b_master_position_cutoff_backfill.rollback.sql（兩者獨立，但建議先還原 168b 再還原 168）。
-- 注意：若補丁 166（健檢）已套用，它依賴本補丁的 cutoff／sync，要先還原 166。auto_handle_employee_movement 會換回 167 版（不是 167 之前的版本）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE d text; n text; h text; exp_md5 text;
BEGIN
  IF to_regclass('public._m9_backup_168_fn') IS NULL THEN RAISE EXCEPTION '還原中止：找不到備份表 _m9_backup_168_fn（168 沒套用過？）'; END IF;
  IF to_regprocedure('public.workspace_employee_health(text)') IS NOT NULL AND (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.workspace_employee_health(text)')) LIKE '%workspace_master_position_cutoff%' THEN
    RAISE EXCEPTION '還原中止：補丁 166 已套用（健檢函式依賴本補丁），請先還原 166';
  END IF;
  SELECT definition, prosrc_md5 INTO d, exp_md5 FROM public._m9_backup_168_fn WHERE name = 'auto_handle_employee_movement';
  IF d IS NOT NULL THEN EXECUTE d; END IF;
  SELECT definition, prosrc_md5 INTO d, exp_md5 FROM public._m9_backup_168_fn WHERE name = 'workspace_employee_master_position_sync';
  IF d IS NOT NULL THEN EXECUTE d; END IF;
  SELECT definition, prosrc_md5 INTO d, exp_md5 FROM public._m9_backup_168_fn WHERE name = 'workspace_apply_due_promotions';
  IF d IS NOT NULL THEN EXECUTE d; END IF;
  SELECT definition, prosrc_md5 INTO d, exp_md5 FROM public._m9_backup_168_fn WHERE name = 'workspace_roster_init_month';
  IF d IS NOT NULL THEN EXECUTE d; END IF;
  SELECT definition, prosrc_md5 INTO d, exp_md5 FROM public._m9_backup_168_fn WHERE name = 'workspace_movement_delete';
  IF d IS NOT NULL THEN EXECUTE d; END IF;
  SELECT definition, prosrc_md5 INTO d, exp_md5 FROM public._m9_backup_168_fn WHERE name = 'workspace_promotion_save';
  IF d IS NOT NULL THEN EXECUTE d; END IF;
  FOR n, exp_md5 IN SELECT name, prosrc_md5 FROM public._m9_backup_168_fn LOOP
    -- 用完整簽名取函式（避免同名重載只取到第一筆）
    SELECT md5(replace(p.prosrc, E'\r', '')) INTO h FROM pg_proc p WHERE p.oid = to_regprocedure('public.' || n || CASE n
      WHEN 'auto_handle_employee_movement' THEN '()' WHEN 'workspace_employee_master_position_sync' THEN '(text)' WHEN 'workspace_apply_due_promotions' THEN '(date)'
      WHEN 'workspace_roster_init_month' THEN '(uuid,text,uuid,boolean,text,timestamptz)' WHEN 'workspace_movement_delete' THEN '(uuid,uuid)'
      WHEN 'workspace_promotion_save' THEN '(uuid,uuid,uuid,jsonb,text)' END);
    IF h IS DISTINCT FROM exp_md5 THEN RAISE EXCEPTION '還原後 % 的 md5 不是舊版（%，預期 %），已中止', n, h, exp_md5; END IF;
  END LOOP;
  DROP TRIGGER IF EXISTS trigger_auto_handle_movement ON public.employee_movement_history;
  CREATE TRIGGER trigger_auto_handle_movement AFTER INSERT ON public.employee_movement_history FOR EACH ROW EXECUTE FUNCTION public.auto_handle_employee_movement();
  DROP FUNCTION IF EXISTS public.workspace_employee_master_position_sync_all();
  DROP FUNCTION IF EXISTS public.workspace_employee_master_position_candidates();
  DROP FUNCTION IF EXISTS public.workspace_master_position_cutoff();
  DROP FUNCTION IF EXISTS public.workspace_last_initialized_month();
  DROP TABLE public._m9_backup_168_fn;
  DROP TABLE IF EXISTS public._m9_flags;
END
$rb$;
COMMIT;
