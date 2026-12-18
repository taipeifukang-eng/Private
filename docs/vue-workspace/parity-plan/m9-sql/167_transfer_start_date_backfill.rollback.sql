-- 167 還原：兩支函式換回套用前的正式區版本（取自 public._m9_backup_167_fn，換回後檢查 md5 必須是舊版）。可重複執行。
-- 函式還原不影響資料；167b 補回的資料另有 167b_transfer_start_date_backfill_data.rollback.sql（要先還原 167b 再還原 167 不是必須，兩者互相獨立）。
-- 注意：若補丁 168 已套用（168 以本檔函式為底再改過），要先還原 168 再還原 167；本檔會檢查目前版本必須是 167 版，否則中止。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE h_auto text; h_conf text; d text;
BEGIN
  IF to_regclass('public._m9_backup_167_fn') IS NULL THEN RAISE EXCEPTION '還原中止：找不到備份表 _m9_backup_167_fn（167 沒套用過？）'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO h_auto FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()');
  SELECT md5(replace(prosrc,E'\r','')) INTO h_conf FROM pg_proc WHERE oid = to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)');
  IF h_auto = '39c44835e54fb9a33ac9db58602906b9' AND h_conf = '126542bf046e14d68471f43eacaeaa54' THEN RAISE NOTICE '兩支函式已是套用前版本，無需還原'; RETURN; END IF;
  IF h_auto <> '0881497951b27535771aee98f50cd7b2' THEN RAISE EXCEPTION '還原中止：auto_handle_employee_movement 目前不是 167 版（md5=%）；若 168 已套用請先還原 168', h_auto; END IF;
  IF h_conf <> '0ceedeb24c522fcbb9b8f47196576378' THEN RAISE EXCEPTION '還原中止：workspace_transfer_confirm 目前不是 167 版（md5=%）', h_conf; END IF;
  SELECT definition INTO d FROM public._m9_backup_167_fn WHERE name = 'auto_handle_employee_movement' AND prosrc_md5 = '39c44835e54fb9a33ac9db58602906b9';
  IF d IS NULL THEN RAISE EXCEPTION '還原中止：備份表沒有 auto_handle_employee_movement 舊版'; END IF;
  EXECUTE d;
  SELECT definition INTO d FROM public._m9_backup_167_fn WHERE name = 'workspace_transfer_confirm' AND prosrc_md5 = '126542bf046e14d68471f43eacaeaa54';
  IF d IS NULL THEN RAISE EXCEPTION '還原中止：備份表沒有 workspace_transfer_confirm 舊版'; END IF;
  EXECUTE d;
  SELECT md5(replace(prosrc,E'\r','')) INTO h_auto FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()');
  SELECT md5(replace(prosrc,E'\r','')) INTO h_conf FROM pg_proc WHERE oid = to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)');
  IF h_auto <> '39c44835e54fb9a33ac9db58602906b9' OR h_conf <> '126542bf046e14d68471f43eacaeaa54' THEN RAISE EXCEPTION '還原後 md5 不是舊版（auto=%，confirm=%），已中止', h_auto, h_conf; END IF;
  DROP TABLE public._m9_backup_167_fn;
END
$rb$;
COMMIT;
