-- 166 還原：兩支健檢函式換回套用前版本（取自 public._m9_backup_166_fn，換回後檢查 md5 必須是舊版）、刪除 166 新增的兩支函式、不再提醒標記的 CHECK 還原（S 類標記會被刪除）、刪除備份表。可重複執行：備份表已不存在時中止（表示已還原過）。
-- 已經由「依異動更新主檔」改過的 store_employees 值不會被還原：請依 employee_health_fix_log（H 的 position／current_position／last_promotion_date／newbie_level 的 old_value）逐欄處理（先備份該表再執行本檔）。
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
