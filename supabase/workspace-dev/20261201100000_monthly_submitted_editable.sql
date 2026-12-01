-- DEV（同正式區補丁 98_monthly_submitted_editable.sql）：每月人員狀態「已送審」到「已確認」之前仍可補登與編輯（照舊版）。2026-12-01 使用者問卷決定。
-- 白話：新版原本一送審就整月鎖住（交通費、單品獎金、育才、春節、誤餐費、手動新增員工、門市統計與支援時數都存不進去），
--   舊版要到「已確認」才鎖。本檔把三個存檔函式的鎖定條件從「已送審或已確認」改成「只有已確認」：
--   workspace_save_monthly_allowance（五種補登）、workspace_save_monthly_summary（統計、支援時數）、workspace_add_monthly_employee（手動新增員工）。
--   另外：手動新增員工時，若該門市本月已送審，新的人員直接標為「已送審」（不是草稿），避免同店混合狀態讓審核者無法確認。
--   刪除人員、初始化、依異動重算、異動自動回寫（workspace_staff_month_locked）都不變，仍只限草稿。
-- 守衛：每個函式本文（忽略 CR）md5 必須是原版或已是 98 版才會執行，否則中止、不做任何修改。不改任何資料列。可重複執行。
-- 還原：98_monthly_submitted_editable.rollback.sql。驗證（唯讀）：98_monthly_submitted_editable.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE v text;
BEGIN
  IF to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Missing function workspace_add_monthly_employee'; END IF;
  SELECT md5(replace(prosrc,E'','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)');
  IF v NOT IN ('a8805e34a26e2bd630c4373087844fa1','7372c5785d3da55b03d0491a13b45a45') THEN RAISE EXCEPTION 'workspace_add_monthly_employee 不是原版也不是 98 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  IF to_regprocedure('public.workspace_save_monthly_allowance(uuid,uuid,text,text,jsonb,jsonb)') IS NULL THEN RAISE EXCEPTION 'Missing function workspace_save_monthly_allowance'; END IF;
  SELECT md5(replace(prosrc,E'','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.workspace_save_monthly_allowance(uuid,uuid,text,text,jsonb,jsonb)');
  IF v NOT IN ('f4113e538331db829c26c9c88c17501f','021cd825e780ad753be60fd7412916d4') THEN RAISE EXCEPTION 'workspace_save_monthly_allowance 不是原版也不是 98 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  IF to_regprocedure('public.workspace_save_monthly_summary(uuid,text,jsonb,timestamp with time zone)') IS NULL THEN RAISE EXCEPTION 'Missing function workspace_save_monthly_summary'; END IF;
  SELECT md5(replace(prosrc,E'','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.workspace_save_monthly_summary(uuid,text,jsonb,timestamp with time zone)');
  IF v NOT IN ('385e026ecb5b9f2f8986ea8ef32d0d40','d160247411f17b848d87b1aea99ddcec') THEN RAISE EXCEPTION 'workspace_save_monthly_summary 不是原版也不是 98 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $$;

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

CREATE OR REPLACE FUNCTION public.workspace_save_monthly_allowance(p_actor uuid, p_store uuid, p_month text, p_kind text, p_rows jsonb, p_expected jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare t text; current_rows jsonb; r jsonb; n integer;
begin
  t := case p_kind when 'support' then 'support_staff_bonus' when 'transport' then 'monthly_staff_status' when 'talent' then 'talent_cultivation_bonus' when 'spring' then 'spring_festival_bonus' when 'meal' then 'meal_allowance_records' end;
  if t is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows)>1500 then raise exception 'invalid rows'; end if;
  -- Shared order with summary saving; also blocks legacy status updates during commit.
  lock table monthly_store_summary in share row exclusive mode;
  lock table monthly_staff_status in share row exclusive mode;
  execute format('lock table %I in share row exclusive mode',t);
  if exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status ='confirmed')
     or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status ='confirmed') then raise exception 'month locked'; end if;
  execute format('select coalesce(jsonb_agg(to_jsonb(x) order by id),''[]''::jsonb) from %I x where store_id=$1 and year_month=$2',t) into current_rows using p_store,p_month;
  if current_rows is distinct from p_expected then raise exception 'data changed'; end if;
  if p_kind='transport' then
    for r in select value from jsonb_array_elements(p_rows) loop
      update monthly_staff_status set monthly_transport_expense=(r->>'monthly_transport_expense')::numeric,transport_expense_notes=r->>'transport_expense_notes',updated_at=now()
      where store_id=p_store and year_month=p_month and employee_code=r->>'employee_code';
      get diagnostics n=row_count;
      if n<>1 then raise exception 'employee missing or duplicated'; end if;
    end loop;
  else
    execute format('delete from %I where store_id=$1 and year_month=$2',t) using p_store,p_month;
    for r in select value from jsonb_array_elements(p_rows) loop
      if p_kind='support' then
        insert into support_staff_bonus(year_month,store_id,employee_code,employee_name,bonus_amount,created_by)
        values(p_month,p_store,r->>'employee_code',r->>'employee_name',(r->>'bonus_amount')::numeric,p_actor);
      elsif p_kind='talent' then
        insert into talent_cultivation_bonus(year_month,store_id,employee_code,employee_name,cultivation_bonus,cultivation_target,created_by)
        values(p_month,p_store,r->>'employee_code',r->>'employee_name',(r->>'cultivation_bonus')::integer,r->>'cultivation_target',p_actor);
      elsif p_kind='spring' then
        insert into spring_festival_bonus(year_month,store_id,employee_code,employee_name,attendance_date,category,bonus_amount,created_by)
        values(p_month,p_store,r->>'employee_code',r->>'employee_name',(r->>'attendance_date')::date,r->>'category',(r->>'bonus_amount')::integer,p_actor);
      else
        insert into meal_allowance_records(year_month,store_id,employee_code,employee_name,record_date,work_hours,meal_period,employee_type)
        values(p_month,p_store,r->>'employee_code',r->>'employee_name',r->>'record_date',r->>'work_hours',r->>'meal_period',r->>'employee_type');
      end if;
    end loop;
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_save_monthly_summary(p_store uuid, p_month text, p_updates jsonb, p_version timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare before_row monthly_store_summary; k text; v jsonb;
begin
  lock table monthly_store_summary in share row exclusive mode;
  lock table monthly_staff_status in share row exclusive mode;
  select * into before_row from monthly_store_summary where store_id=p_store and year_month=p_month;
  if before_row.updated_at is distinct from p_version then raise exception 'data changed'; end if;
  if before_row.store_status ='confirmed' or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status ='confirmed') then raise exception 'month locked'; end if;
  if before_row.id is null then
    insert into monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status) values(p_month,p_store,0,0,'in_progress') returning * into before_row;
  end if;
  for k,v in select * from jsonb_each(p_updates) loop
    if not (k=any(array['total_staff_count','admin_staff_count','newbie_count','business_days','total_gross_profit','total_customer_count','prescription_addon_only_count','regular_prescription_count','chronic_prescription_count','support_to_other_stores_hours','support_from_other_stores_hours'])) or jsonb_typeof(v)<>'number' or v::text::numeric<0 then raise exception 'invalid field'; end if;
    execute format('update monthly_store_summary set %I=$1,updated_at=now() where id=$2',k) using v::text::numeric,before_row.id;
  end loop;
end $function$;

COMMIT;
