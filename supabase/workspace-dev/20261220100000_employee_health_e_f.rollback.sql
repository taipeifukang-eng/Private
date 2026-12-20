-- Rollback of 20261220100000_employee_health_e_f.sql（171 還原）：workspace_employee_health 換回 166 版（取自 public._m9_backup_171_fn，換回後檢查 md5 必須是備份當時的 166 版）並刪除備份表。可重複執行：備份表已不存在時中止（表示已還原過）。不改任何資料。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE r record;
BEGIN
  IF to_regclass('public._m9_backup_171_fn') IS NULL THEN RAISE EXCEPTION '還原中止：找不到備份表 _m9_backup_171_fn（171 沒套用過？）'; END IF;
  IF (SELECT count(*) FROM public._m9_backup_171_fn)<>1 THEN RAISE EXCEPTION '還原中止：備份表應有 1 筆舊版函式定義'; END IF;
  FOR r IN SELECT fn_name,definition,prosrc_md5 FROM public._m9_backup_171_fn LOOP
    EXECUTE r.definition;
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname=r.fn_name AND pronamespace='public'::regnamespace AND md5(replace(prosrc,E'\r',''))=r.prosrc_md5) THEN
      RAISE EXCEPTION '還原中止：% 還原後 md5 不符（預期 %）',r.fn_name,r.prosrc_md5;
    END IF;
  END LOOP;
END
$rb$;
DROP TABLE IF EXISTS public._m9_backup_171_fn;
COMMIT;
