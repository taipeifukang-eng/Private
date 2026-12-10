-- 正式區補丁 126 還原（員工管理門市／總部分類；只寫未套用）。內容對應 DEV 還原檔 supabase/workspace-dev/20261210100000_employee_staff_type.rollback.sql，但函式改從備份還原。
-- 白話：刪觸發器 A／B 與其函式、5 個員工函式換回備份（ga_m7m8_function_backups 鍵 staff_type:，缺一個整支中止）、刪 staff_type 與 org_unit_id 欄位（欄位內的類別與單位資料會消失，之後重套補丁 126 會重新回填，人工改過的類別不會保留）。
-- 注意：還原後員工管理的 API 若仍送 staff_type／org_unit_id，舊函式會忽略這些欄位；請先切回舊版 API 再還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.ga_m7m8_function_backups WHERE name LIKE 'staff_type:%';
  IF n < 5 THEN RAISE EXCEPTION '找不到完整的函式備份（staff_type: 只有 % 筆，需要 5 筆），已中止、未做任何修改', n; END IF;
END $guard$;

DROP TRIGGER IF EXISTS workspace_employee_staff_type_sync ON public.store_employees;
DROP TRIGGER IF EXISTS workspace_employee_staff_type_from_onboarding ON public.employee_movement_history;
DROP FUNCTION IF EXISTS public.workspace_employee_staff_type_sync();
DROP FUNCTION IF EXISTS public.workspace_employee_staff_type_from_onboarding();

DO $restore$
DECLARE r record;
BEGIN
  FOR r IN SELECT name, definition FROM public.ga_m7m8_function_backups WHERE name LIKE 'staff_type:%' ORDER BY name LOOP
    EXECUTE r.definition;
  END LOOP;
END $restore$;
REVOKE ALL ON FUNCTION public.workspace_employee_create(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_create(uuid,uuid,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_employee_edit_state(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_edit_state(text) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_employee_edit(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_edit(uuid,uuid,jsonb,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_employee_import_check(jsonb,uuid[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_employee_import_save(uuid,uuid,jsonb,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_import_check(jsonb,uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_employee_import_save(uuid,uuid,jsonb,uuid[]) TO service_role;

DROP INDEX IF EXISTS public.idx_store_employees_staff_type;
DROP INDEX IF EXISTS public.idx_store_employees_org_unit_id;
ALTER TABLE public.store_employees DROP CONSTRAINT IF EXISTS store_employees_staff_type_check;
ALTER TABLE public.store_employees DROP CONSTRAINT IF EXISTS store_employees_org_unit_id_fkey;
ALTER TABLE public.store_employees DROP COLUMN IF EXISTS staff_type;
ALTER TABLE public.store_employees DROP COLUMN IF EXISTS org_unit_id;
-- 備份保留（供稽核）；要清掉請另外手動 DELETE FROM public.ga_m7m8_function_backups WHERE name LIKE 'staff_type:%'。
NOTIFY pgrst,'reload schema';
COMMIT;
