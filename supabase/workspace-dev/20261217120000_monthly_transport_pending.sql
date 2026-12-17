-- 名單未初始化月份先填交通費（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/164_monthly_transport_pending.sql，本文逐字相同）。
-- 暫存表 monthly_transport_pending＋儲存函式 workspace_save_monthly_transport_pending＋monthly_staff_status INSERT 觸發器自動併入；不改 workspace_roster_init_month。
-- 可重複執行。還原：20261217120000_monthly_transport_pending.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.monthly_staff_status') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 monthly_staff_status'; END IF;
  IF to_regclass('public.stores') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 stores'; END IF;
END $pre$;

-- 1) 暫存表：名單未建時先填的交通費；唯一鍵＝門市＋年月＋員編。created_by／updated_by 刻意不加外鍵（不卡帳號刪除）。
CREATE TABLE IF NOT EXISTS public.monthly_transport_pending (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  year_month varchar(7) NOT NULL CHECK (year_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  employee_code varchar(50) NOT NULL,
  employee_name text NOT NULL DEFAULT '',
  monthly_transport_expense integer NOT NULL CHECK (monthly_transport_expense >= 0 AND monthly_transport_expense <= 10000000),
  transport_expense_notes text,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  merged_at timestamptz,
  merged_status_id uuid,
  CONSTRAINT monthly_transport_pending_key UNIQUE (store_id, year_month, employee_code)
);
CREATE INDEX IF NOT EXISTS monthly_transport_pending_month_idx ON public.monthly_transport_pending (year_month, store_id) WHERE merged_at IS NULL;
ALTER TABLE public.monthly_transport_pending ENABLE ROW LEVEL SECURITY;
-- 不建任何 policy、收回一般角色權限：只有 service_role（API 檢查 monthly.allowance.edit_support_bonus）能讀寫。
REVOKE ALL ON public.monthly_transport_pending FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.monthly_transport_pending TO service_role;

-- 2) 儲存函式：整份取代某門市某月份「尚未併入」的暫存交通費（比照 workspace_save_monthly_allowance：鎖表、已確認擋、版本比對）。
CREATE OR REPLACE FUNCTION public.workspace_save_monthly_transport_pending(p_actor uuid, p_store uuid, p_month text, p_rows jsonb, p_expected jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare current_rows jsonb; expected_rows jsonb; r jsonb; code text;
begin
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'invalid month'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 1500 or jsonb_typeof(p_expected) <> 'array' then raise exception 'invalid rows'; end if;
  lock table monthly_store_summary in share row exclusive mode;
  lock table monthly_staff_status in share row exclusive mode;
  lock table monthly_transport_pending in share row exclusive mode;
  -- 只有已確認才鎖（已送審仍可補登，與補丁 98 一致）。
  if exists(select 1 from monthly_store_summary where store_id=p_store and year_month=p_month and store_status='confirmed')
     or exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and status='confirmed') then raise exception 'month locked'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('employee_code',employee_code,'monthly_transport_expense',monthly_transport_expense,'transport_expense_notes',coalesce(transport_expense_notes,'')) order by employee_code),'[]'::jsonb)
    into current_rows from monthly_transport_pending where store_id=p_store and year_month=p_month and merged_at is null;
  select coalesce(jsonb_agg(jsonb_build_object('employee_code',x->>'employee_code','monthly_transport_expense',(x->>'monthly_transport_expense')::numeric::integer,'transport_expense_notes',coalesce(x->>'transport_expense_notes','')) order by x->>'employee_code'),'[]'::jsonb)
    into expected_rows from jsonb_array_elements(p_expected) x;
  if current_rows is distinct from expected_rows then raise exception 'data changed'; end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    code := upper(btrim(r->>'employee_code'));
    -- 已在本月名冊的人走名冊交通費，不進暫存。
    if exists(select 1 from monthly_staff_status where store_id=p_store and year_month=p_month and upper(employee_code)=code) then raise exception 'on roster: %', code; end if;
  end loop;
  delete from monthly_transport_pending where store_id=p_store and year_month=p_month and merged_at is null;
  for r in select value from jsonb_array_elements(p_rows) loop
    insert into monthly_transport_pending(store_id,year_month,employee_code,employee_name,monthly_transport_expense,transport_expense_notes,created_by,updated_by)
    values(p_store,p_month,upper(btrim(r->>'employee_code')),coalesce(r->>'employee_name',''),(r->>'monthly_transport_expense')::numeric::integer,r->>'transport_expense_notes',p_actor,p_actor)
    on conflict (store_id,year_month,employee_code) do update
      set employee_name=excluded.employee_name,monthly_transport_expense=excluded.monthly_transport_expense,transport_expense_notes=excluded.transport_expense_notes,
          updated_by=excluded.updated_by,updated_at=now(),merged_at=null,merged_status_id=null;
  end loop;
end $function$;
REVOKE ALL ON FUNCTION public.workspace_save_monthly_transport_pending(uuid,uuid,text,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_save_monthly_transport_pending(uuid,uuid,text,jsonb,jsonb) TO service_role;

-- 3) 併入名單：不改 workspace_roster_init_month。名單列 INSERT 時（初始化、補漏、手動新增都一樣）依門市＋年月＋員編帶入暫存交通費。
--    BEFORE：本列交通費沒填（NULL 或 0）才帶入；AFTER：只有真的寫入的列（ON CONFLICT DO NOTHING 略過的不算）才把暫存標為已併入。
--    名單預覽函式在子交易裡真的跑初始化再丟例外復原，標記一起復原，不留痕。
CREATE OR REPLACE FUNCTION public.workspace_pending_transport_apply() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
declare p monthly_transport_pending;
begin
  if NEW.employee_code is null or coalesce(NEW.monthly_transport_expense,0) <> 0 then return NEW; end if;
  select * into p from monthly_transport_pending where store_id=NEW.store_id and year_month=NEW.year_month and upper(employee_code)=upper(NEW.employee_code) and merged_at is null;
  if p.id is not null and p.monthly_transport_expense > 0 then
    NEW.monthly_transport_expense := p.monthly_transport_expense;
    NEW.transport_expense_notes := coalesce(nullif(NEW.transport_expense_notes,''), p.transport_expense_notes);
  end if;
  return NEW;
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pending_transport_mark() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if NEW.employee_code is null then return NEW; end if;
  update monthly_transport_pending set merged_at=now(), merged_status_id=NEW.id, updated_at=now()
   where store_id=NEW.store_id and year_month=NEW.year_month and upper(employee_code)=upper(NEW.employee_code) and merged_at is null;
  return NEW;
end $function$;
REVOKE ALL ON FUNCTION public.workspace_pending_transport_apply() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workspace_pending_transport_mark() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS workspace_pending_transport_apply ON public.monthly_staff_status;
CREATE TRIGGER workspace_pending_transport_apply BEFORE INSERT ON public.monthly_staff_status FOR EACH ROW EXECUTE FUNCTION public.workspace_pending_transport_apply();
DROP TRIGGER IF EXISTS workspace_pending_transport_mark ON public.monthly_staff_status;
CREATE TRIGGER workspace_pending_transport_mark AFTER INSERT ON public.monthly_staff_status FOR EACH ROW EXECUTE FUNCTION public.workspace_pending_transport_mark();

COMMIT;
