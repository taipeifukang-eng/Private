-- 非整月原因加「跨店支援」（2026-12-13 規格 C1～C6）：workspace_add_monthly_employee 的原因白名單由 8 種改為 9 種，跨店支援不要求也不存異動日期（其他原因行為不變）。
-- 以 141 版函式為底；守衛：函式本文 md5 必須是 141 版或本版，否則中止。可重複執行。
-- 另查：workspace_roster_init_month／workspace_roster_recompute（144 版）沒有寫死會清掉或拒絕跨店支援的原因清單，不需修改。
DO $guard$
DECLARE v_md5 text;
BEGIN
  IF to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Missing function workspace_add_monthly_employee'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)');
  IF v_md5 NOT IN ('ae9c3d5bbe558018b83b995828789d2a','410e7d860d136a14cb2d5636ca17dbee') THEN
    RAISE EXCEPTION 'workspace_add_monthly_employee 不是 141 版也不是本版（目前 md5 = %），已中止、未做任何修改', v_md5;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.workspace_add_monthly_employee(p_store uuid, p_month text, p_id uuid, p_employee jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare existing monthly_staff_status; result monthly_staff_status; start_day date; v_reason text; v_event date; v_notes text; v_pnotes text;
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
  -- 非整月原因：只收規則表內的 9 種（含跨店支援）；選了原因就必須有異動日期（X8），日期要落在該月份；說明開頭自動寫 MM/DD（已寫過就不重複）。
  v_reason := nullif(btrim(coalesce(p_employee->>'partial_month_reason','')),'');
  v_notes := nullif(btrim(coalesce(p_employee->>'notes','')),'');
  v_pnotes := nullif(btrim(coalesce(p_employee->>'partial_month_notes','')),'');
  v_event := null;
  if v_reason is not null then
    if v_reason <> all(array['入職','復職','調入店','調出店','離職','留職停薪','店長-雙','代理店長-雙','跨店支援']) then raise exception 'invalid reason'; end if;
    -- 跨店支援（2026-12-13 C2）：不要求也不存異動日期，說明不自動補 MM/DD；其他原因照舊必填。
    if v_reason <> '跨店支援' then
    if nullif(p_employee->>'partial_month_event_date','') is null then raise exception 'event date required'; end if;
    begin v_event := (p_employee->>'partial_month_event_date')::date; exception when others then raise exception 'invalid event date'; end;
    if to_char(v_event,'YYYY-MM') <> p_month then raise exception 'event date out of month'; end if;
    if v_notes is null then v_notes := to_char(v_event,'MM/DD');
    elsif left(v_notes,5) <> to_char(v_event,'MM/DD') then v_notes := to_char(v_event,'MM/DD')||' '||v_notes; end if;
    if v_pnotes is not null and left(v_pnotes,5) <> to_char(v_event,'MM/DD') then v_pnotes := to_char(v_event,'MM/DD')||' '||v_pnotes; end if;
    end if;
  end if;
  select start_date into start_day from store_employees where employee_code=p_employee->>'employee_code' order by (store_id=p_store) desc,start_date limit 1;
  insert into monthly_staff_status(id,year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,monthly_status,work_days,work_hours,total_days_in_month,notes,partial_month_reason,partial_month_notes,partial_month_event_date,status,is_manually_added,newbie_level,start_date,created_at,updated_at)
  values(p_id,p_month,p_store,null,nullif(p_employee->>'employee_code',''),p_employee->>'employee_name',p_employee->>'position',p_employee->>'employment_type',(p_employee->>'is_pharmacist')::boolean,p_employee->>'monthly_status',(p_employee->>'work_days')::numeric,(p_employee->>'work_hours')::numeric,extract(day from (to_date(p_month||'-01','YYYY-MM-DD')+interval '1 month - 1 day')),v_notes,v_reason,case when v_reason is null then null else v_pnotes end,v_event,(case when exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status='submitted') or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status='submitted') then 'submitted' else 'draft' end),true,nullif(p_employee->>'newbie_level',''),start_day,now(),now()) returning * into result;
  return to_jsonb(result);
end $function$;

NOTIFY pgrst, 'reload schema';
