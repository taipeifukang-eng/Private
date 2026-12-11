-- 還原順序：144、143、142、141（本檔開頭會檢查 144 是否仍在使用）。
-- 141 還原：函式換回補丁 98 版、CHECK 回 10 值、刪除 partial_month_event_date。仍有 cross_store_support 資料時中止（請先還原 142）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $rb$
DECLARE v_n integer; v_md5 text; v_name text; h144 text;
BEGIN
  SELECT md5(replace(prosrc,E'\r','')) INTO h144 FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)');
  IF h144='fa42a903ba96ee1ac6075314a9a4bb63' THEN RAISE EXCEPTION '還原中止：補丁 144（名單函式新版）仍在使用本補丁的欄位與函式，請先還原 144（還原順序：144、143、142、141）'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO h144 FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)');
  IF h144='24696fce644e3fac6b30f421343aab78' THEN RAISE EXCEPTION '還原中止：補丁 144（全門市初始化新版）仍在使用本補丁的欄位與函式，請先還原 144（還原順序：144、143、142、141）'; END IF;
  SELECT count(*) INTO v_n FROM public.monthly_staff_status WHERE monthly_status = 'cross_store_support';
  IF v_n <> 0 THEN RAISE EXCEPTION '還原中止：仍有 % 筆人員狀態是 cross_store_support，請先改成別的狀態（例如先還原 142）', v_n; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)');
  IF v_md5 IS NULL OR v_md5 NOT IN ('7372c5785d3da55b03d0491a13b45a45','ae9c3d5bbe558018b83b995828789d2a') THEN RAISE EXCEPTION 'workspace_add_monthly_employee 不是補丁 98 版也不是 141 版（目前 md5 = %），已中止', v_md5; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status' AND column_name='partial_month_event_date') THEN
    EXECUTE 'SELECT count(*) FROM public.monthly_staff_status WHERE partial_month_event_date IS NOT NULL' INTO v_n;
  ELSE v_n := 0; END IF;
  IF v_n <> 0 THEN RAISE NOTICE '注意：有 % 筆異動日期會隨欄位一併刪除', v_n; END IF;
END
$rb$;
ALTER TABLE public.monthly_staff_status DROP CONSTRAINT IF EXISTS monthly_staff_status_monthly_status_check;
ALTER TABLE public.monthly_staff_status ADD CONSTRAINT monthly_staff_status_monthly_status_check CHECK (monthly_status IN ('full_month','new_hire','resigned','leave_of_absence','transferred_in','transferred_out','promoted','support_rotation','dual_store_manager','leave_return'));
ALTER TABLE public.monthly_staff_status DROP COLUMN IF EXISTS partial_month_event_date;

CREATE OR REPLACE FUNCTION public.workspace_add_monthly_employee(p_store uuid, p_month text, p_id uuid, p_employee jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare existing monthly_staff_status; result monthly_staff_status; start_day date;
begin
  lock table monthly_store_summary in share row exclusive mode;
  lock table monthly_staff_status in share row exclusive mode;
  select * into existing from monthly_staff_status where id=p_id;
  if existing.id is not null then
    if existing.store_id<>p_store or existing.year_month<>p_month or not existing.is_manually_added or existing.employee_name<>p_employee->>'employee_name' or coalesce(existing.employee_code,'')<>coalesce(p_employee->>'employee_code','') then raise exception 'request changed'; end if;
    return to_jsonb(existing);
  end if;
  if exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status ='confirmed') or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status ='confirmed') then raise exception 'month locked'; end if;
  if nullif(p_employee->>'employee_code','') is not null and exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and upper(employee_code)=upper(p_employee->>'employee_code')) then raise exception 'employee duplicated'; end if;
  select start_date into start_day from store_employees where employee_code=p_employee->>'employee_code' order by (store_id=p_store) desc,start_date limit 1;
  insert into monthly_staff_status(id,year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,monthly_status,work_days,work_hours,total_days_in_month,notes,status,is_manually_added,newbie_level,start_date,created_at,updated_at)
  values(p_id,p_month,p_store,null,nullif(p_employee->>'employee_code',''),p_employee->>'employee_name',p_employee->>'position',p_employee->>'employment_type',(p_employee->>'is_pharmacist')::boolean,p_employee->>'monthly_status',(p_employee->>'work_days')::numeric,(p_employee->>'work_hours')::numeric,extract(day from (to_date(p_month||'-01','YYYY-MM-DD')+interval '1 month - 1 day')),nullif(p_employee->>'notes',''),(case when exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status='submitted') or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status='submitted') then 'submitted' else 'draft' end),true,nullif(p_employee->>'newbie_level',''),start_day,now(),now()) returning * into result;
  return to_jsonb(result);
end $function$;

COMMIT;
