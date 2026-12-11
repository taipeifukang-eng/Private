-- M9 正式區補丁 141：月結狀態「跨店支援」與手動新增人員的非整月原因／異動日期（2026-12-11 使用者規格 X1、X8、R6）
-- 白話：(1) 每月人員狀態可選新狀態「跨店支援」cross_store_support（正職同月分在兩家店上班但不是雙店長；獎金區塊自動算 3）。
--       (2) 新增欄位 partial_month_event_date（異動日期，可空）；選了非整月原因就必填，用來判斷 1 號／月底，並自動寫進說明開頭 MM/DD。
--       (3) 手動新增人員函式 workspace_add_monthly_employee 接受原因（8 種規則表內原因）、說明、異動日期（以補丁 98 版為底）。
-- 守衛：monthly_status CHECK 現行值集合必須剛好是 10 值（原版）或 11 值（已套用）；函式本文（忽略 CR）md5 必須是補丁 98 版（7372c5785d3da55b03d0491a13b45a45）或本版。
--       不符就整批中止、不改任何東西。不改任何資料列。可重複執行。
-- 還原：141_monthly_status_cross_store.rollback.sql。驗證（唯讀）：141_monthly_status_cross_store.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $guard$
DECLARE
  v_def text; v_name text; v_n integer; v_set text[]; v_md5 text;
  v_old constant text[] := ARRAY['dual_store_manager','full_month','leave_of_absence','leave_return','new_hire','promoted','resigned','support_rotation','transferred_in','transferred_out'];
  v_new constant text[] := ARRAY['cross_store_support','dual_store_manager','full_month','leave_of_absence','leave_return','new_hire','promoted','resigned','support_rotation','transferred_in','transferred_out'];
BEGIN
  IF to_regclass('public.monthly_staff_status') IS NULL THEN RAISE EXCEPTION 'Missing table monthly_staff_status'; END IF;
  SELECT count(*), min(conname), min(pg_get_constraintdef(oid)) INTO v_n, v_name, v_def
    FROM pg_constraint WHERE conrelid = 'public.monthly_staff_status'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%monthly_status%' AND pg_get_constraintdef(oid) LIKE '%support_rotation%';
  IF v_n <> 1 THEN RAISE EXCEPTION '找不到唯一的 monthly_status CHECK（找到 % 個），已中止、未做任何修改', v_n; END IF;
  SELECT array_agg(DISTINCT x[1] ORDER BY x[1]) INTO v_set FROM regexp_matches(v_def, '''([a-z_]+)''::', 'g') AS x;
  IF v_set IS DISTINCT FROM v_old AND v_set IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION 'monthly_status CHECK 的值集合不是預期的 10 值或 11 值（目前：%），已中止、未做任何修改', v_set;
  END IF;
  IF to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Missing function workspace_add_monthly_employee'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)');
  IF v_md5 NOT IN ('7372c5785d3da55b03d0491a13b45a45','ae9c3d5bbe558018b83b995828789d2a') THEN
    RAISE EXCEPTION 'workspace_add_monthly_employee 不是補丁 98 版也不是 141 版（目前 md5 = %），已中止、未做任何修改', v_md5;
  END IF;
  IF v_set = v_old THEN
    EXECUTE format('ALTER TABLE public.monthly_staff_status DROP CONSTRAINT %I', v_name);
    EXECUTE $q$ALTER TABLE public.monthly_staff_status ADD CONSTRAINT monthly_staff_status_monthly_status_check CHECK (monthly_status IN ('cross_store_support','full_month','new_hire','resigned','leave_of_absence','transferred_in','transferred_out','promoted','support_rotation','dual_store_manager','leave_return'))$q$;
  END IF;
END
$guard$;

ALTER TABLE public.monthly_staff_status ADD COLUMN IF NOT EXISTS partial_month_event_date date;
COMMENT ON COLUMN public.monthly_staff_status.partial_month_event_date IS '非整月原因的異動日期（選了非整月原因就必填）；用來判斷兼職或手動新增是否 1 號／月底，並寫進說明開頭 MM/DD';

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
  -- 非整月原因：只收規則表內的 8 種；選了原因就必須有異動日期（X8），日期要落在該月份；說明開頭自動寫 MM/DD（已寫過就不重複）。
  v_reason := nullif(btrim(coalesce(p_employee->>'partial_month_reason','')),'');
  v_notes := nullif(btrim(coalesce(p_employee->>'notes','')),'');
  v_pnotes := nullif(btrim(coalesce(p_employee->>'partial_month_notes','')),'');
  v_event := null;
  if v_reason is not null then
    if v_reason <> all(array['入職','復職','調入店','調出店','離職','留職停薪','店長-雙','代理店長-雙']) then raise exception 'invalid reason'; end if;
    if nullif(p_employee->>'partial_month_event_date','') is null then raise exception 'event date required'; end if;
    begin v_event := (p_employee->>'partial_month_event_date')::date; exception when others then raise exception 'invalid event date'; end;
    if to_char(v_event,'YYYY-MM') <> p_month then raise exception 'event date out of month'; end if;
    if v_notes is null then v_notes := to_char(v_event,'MM/DD');
    elsif left(v_notes,5) <> to_char(v_event,'MM/DD') then v_notes := to_char(v_event,'MM/DD')||' '||v_notes; end if;
    if v_pnotes is not null and left(v_pnotes,5) <> to_char(v_event,'MM/DD') then v_pnotes := to_char(v_event,'MM/DD')||' '||v_pnotes; end if;
  end if;
  select start_date into start_day from store_employees where employee_code=p_employee->>'employee_code' order by (store_id=p_store) desc,start_date limit 1;
  insert into monthly_staff_status(id,year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,monthly_status,work_days,work_hours,total_days_in_month,notes,partial_month_reason,partial_month_notes,partial_month_event_date,status,is_manually_added,newbie_level,start_date,created_at,updated_at)
  values(p_id,p_month,p_store,null,nullif(p_employee->>'employee_code',''),p_employee->>'employee_name',p_employee->>'position',p_employee->>'employment_type',(p_employee->>'is_pharmacist')::boolean,p_employee->>'monthly_status',(p_employee->>'work_days')::numeric,(p_employee->>'work_hours')::numeric,extract(day from (to_date(p_month||'-01','YYYY-MM-DD')+interval '1 month - 1 day')),v_notes,v_reason,case when v_reason is null then null else v_pnotes end,v_event,(case when exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status='submitted') or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status='submitted') then 'submitted' else 'draft' end),true,nullif(p_employee->>'newbie_level',''),start_day,now(),now()) returning * into result;
  return to_jsonb(result);
end $function$;

COMMIT;
