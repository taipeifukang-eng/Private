-- Rollback of 20261218120000_employee_health_expected.sql：換回 151 版的兩支健檢函式（取自 _m9_backup_166_fn）、刪新函式、還原 CHECK、刪備份表。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE d text; r record;
BEGIN
  IF to_regclass('public._m9_backup_166_fn') IS NULL THEN RAISE EXCEPTION '還原中止：找不到備份表 _m9_backup_166_fn（166 沒套用過？）'; END IF;
  FOR r IN SELECT fn_name,definition,prosrc_md5 FROM public._m9_backup_166_fn ORDER BY fn_name LOOP
    EXECUTE r.definition;
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname=r.fn_name AND pronamespace='public'::regnamespace AND md5(replace(prosrc,E'\r',''))=r.prosrc_md5) THEN
      RAISE EXCEPTION '還原中止：% 還原後 md5 不符（預期 %）',r.fn_name,r.prosrc_md5;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public._m9_backup_166_fn)<>2 THEN RAISE EXCEPTION '還原中止：備份表應有 2 筆舊版函式定義'; END IF;
END
$rb$;
DROP FUNCTION IF EXISTS public.workspace_employee_expected(text,text);
DROP FUNCTION IF EXISTS public.workspace_employee_movement_state(date,text);
-- S 的不再提醒標記要先刪才能把 CHECK 改回去（S 是 166 新增的項目）
DELETE FROM public.employee_health_acks WHERE item='S';
DO $ck$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='public.employee_health_acks'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%''A''%' LOOP
    EXECUTE format('ALTER TABLE public.employee_health_acks DROP CONSTRAINT %I',c);
  END LOOP;
  ALTER TABLE public.employee_health_acks ADD CONSTRAINT employee_health_acks_item_check CHECK (item IN ('A','B','C','D','E','F','G','H','I','N','J','K','M','Q','O','R'));
END $ck$;
DROP TABLE IF EXISTS public._m9_backup_166_fn;
COMMIT;
