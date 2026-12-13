-- M9 正式區補丁 160：非整月原因加「跨店支援」＋王品涵 2026-01 兩列補原因（2026-12-13 使用者問卷：非整月原因加跨店支援，規格 C1～C6）
-- 白話：
--   (a) 手動新增人員函式 workspace_add_monthly_employee：原因白名單由 8 種改為 9 種（加「跨店支援」）；原因是跨店支援時不要求也不存異動日期、說明不自動補 MM/DD。
--       其他原因（入職、復職…）行為完全不變，仍必填異動日期。以補丁 141 版函式本文為底。
--   (b) 資料（C5）：王品涵 FK0855 2026-01 兩列（門市 0048、0019，狀態都已是 cross_store_support）補原因「跨店支援」。
--       只改 partial_month_reason 一個欄位；天數、說明、異動日期、狀態、確認狀態都不動。獎金區塊由 trigger_update_calculated_block 重算，
--       但 calculate_bonus_block 不看原因，所以區塊不變（0048 = 3、0019 維持原值）；檔內有檢查，不符就整批中止。
-- 前置：141～144 已套用（本檔檢查 CHECK 含 cross_store_support、欄位 partial_month_event_date 存在）。
-- 守衛：
--   * 函式本文（忽略 CR）md5 必須是 141 版（ae9c3d5bbe558018b83b995828789d2a）或本版（410e7d860d136a14cb2d5636ca17dbee），否則整批中止、不改任何東西。
--   * 資料：以「員編＋月份＋門市代碼＋狀態 cross_store_support」找列，必須剛好 2 列、分屬 0048 與 0019；目前原因必須是空白，或是該列既有的舊原因
--     （0048＝調入店、0019＝調出店；2026-12-13 唯讀確認正式區現況就是這兩個值，不是空白）。其他值一律中止。
--   * 已套用過（備份 2 筆且兩列原因都已是跨店支援）就跳過資料段；函式已是本版就不重複備份。可重複執行。
-- 備份：函式原文存 public._m9_backup_160_fn（只在目前是 141 版時備份、已有就不覆蓋）；兩列整列存 public.monthly_status_fix_backups（patch='160'）。
-- 紀錄：每列寫一筆 monthly_staff_adjustment_log（標籤「補丁160：跨店支援補原因（2026-12-13 規格 C5）」）。
-- 還原：160_monthly_reason_cross_store.rollback.sql。驗證（唯讀）：160_monthly_reason_cross_store.verify.sql。套用前預檢（唯讀）：160_monthly_reason_cross_store.precheck.readonly.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ===== (a) 函式 =====
DO $guard$
DECLARE v_md5 text;
BEGIN
  IF to_regclass('public.monthly_staff_status') IS NULL THEN RAISE EXCEPTION 'Missing table monthly_staff_status'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.monthly_staff_status'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%cross_store_support%') THEN
    RAISE EXCEPTION '160 需要先套用 141（monthly_status CHECK 還沒有 cross_store_support），已中止';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status' AND column_name='partial_month_event_date') THEN
    RAISE EXCEPTION '160 需要先套用 141（缺少 partial_month_event_date 欄位），已中止';
  END IF;
  IF to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'Missing function workspace_add_monthly_employee'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)');
  IF v_md5 NOT IN ('ae9c3d5bbe558018b83b995828789d2a','410e7d860d136a14cb2d5636ca17dbee') THEN
    RAISE EXCEPTION 'workspace_add_monthly_employee 不是 141 版也不是 160 版（目前 md5 = %），已中止、未做任何修改', v_md5;
  END IF;
END
$guard$;

CREATE TABLE IF NOT EXISTS public._m9_backup_160_fn (
  name text PRIMARY KEY,
  definition text NOT NULL,
  prosrc_md5 text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public._m9_backup_160_fn ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._m9_backup_160_fn FROM PUBLIC, anon, authenticated;
GRANT ALL ON public._m9_backup_160_fn TO service_role;

-- 只在目前還是 141 版時備份原文（已有備份不覆蓋）
INSERT INTO public._m9_backup_160_fn (name, definition, prosrc_md5)
SELECT 'workspace_add_monthly_employee', pg_get_functiondef(p.oid), md5(replace(p.prosrc,E'\r',''))
  FROM pg_proc p WHERE p.oid = to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)') AND md5(replace(p.prosrc,E'\r','')) = 'ae9c3d5bbe558018b83b995828789d2a'
ON CONFLICT (name) DO NOTHING;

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

-- ===== (b) 資料 C5：王品涵 FK0855 2026-01 兩列補原因 =====
CREATE TABLE IF NOT EXISTS public.monthly_status_fix_backups (
  patch text NOT NULL,
  row_id uuid NOT NULL,
  row_data jsonb NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (patch, row_id)
);
ALTER TABLE public.monthly_status_fix_backups ENABLE ROW LEVEL SECURITY;

DO $fix$
DECLARE
  v_label constant text := '補丁160：跨店支援補原因（2026-12-13 規格 C5）';
  v_n integer; v_done integer; v_ids uuid[];
BEGIN
  SELECT count(*) INTO v_done FROM public.monthly_status_fix_backups WHERE patch = '160';
  IF v_done = 2 AND (SELECT count(*) FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '160' AND b.row_id = m.id
                      WHERE m.partial_month_reason = '跨店支援') = 2 THEN
    RAISE NOTICE '160 資料段已套用過（備份 2 筆、兩列原因都已是跨店支援），不動'; RETURN;
  END IF;
  IF v_done <> 0 THEN RAISE EXCEPTION '160 已有 % 筆備份但資料不是目標值，請先檢查或執行 rollback', v_done; END IF;

  SELECT array_agg(m.id) INTO v_ids
    FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id
   WHERE upper(btrim(m.employee_code)) = 'FK0855' AND m.year_month = '2026-01' AND s.store_code IN ('0048','0019')
     AND m.monthly_status = 'cross_store_support'
     AND ( nullif(btrim(coalesce(m.partial_month_reason,'')),'') IS NULL
        OR (s.store_code = '0048' AND m.partial_month_reason = '調入店')
        OR (s.store_code = '0019' AND m.partial_month_reason = '調出店') );
  IF coalesce(array_length(v_ids, 1), 0) <> 2 THEN
    RAISE EXCEPTION '160 預期找到 2 列（FK0855 2026-01：0048、0019，狀態 cross_store_support，原因空白或既有的調入店／調出店），實際 % 列，資料已被改過，已中止、未做任何修改', coalesce(array_length(v_ids, 1), 0);
  END IF;
  IF (SELECT count(DISTINCT store_id) FROM public.monthly_staff_status WHERE id = ANY(v_ids)) <> 2 THEN RAISE EXCEPTION '160 兩列必須在不同門市，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id WHERE m.id = ANY(v_ids) AND s.store_code = '0048' AND m.calculated_block IS DISTINCT FROM 3) THEN
    RAISE EXCEPTION '160 門市 0048 的獎金區塊現況不是 3，已中止'; END IF;

  INSERT INTO public.monthly_status_fix_backups (patch, row_id, row_data)
  SELECT '160', m.id, to_jsonb(m) FROM public.monthly_staff_status m WHERE m.id = ANY(v_ids);

  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'partial_month_reason', m.partial_month_reason, '跨店支援', v_label
    FROM public.monthly_staff_status m WHERE m.id = ANY(v_ids);

  UPDATE public.monthly_staff_status SET partial_month_reason = '跨店支援' WHERE id = ANY(v_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 2 THEN RAISE EXCEPTION '160 實際更新 % 筆，預期 2，已中止', v_n; END IF;

  -- 檢查：只有原因一個欄位變；區塊、狀態、天數、說明、異動日期、確認狀態都和備份相同
  SELECT count(*) INTO v_n FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '160' AND b.row_id = m.id
   WHERE m.calculated_block IS DISTINCT FROM (b.row_data->>'calculated_block')::integer
      OR m.monthly_status IS DISTINCT FROM b.row_data->>'monthly_status'
      OR m.work_days IS DISTINCT FROM (b.row_data->>'work_days')::numeric
      OR m.partial_month_notes IS DISTINCT FROM b.row_data->>'partial_month_notes'
      OR m.partial_month_event_date IS DISTINCT FROM (b.row_data->>'partial_month_event_date')::date
      OR m.status IS DISTINCT FROM b.row_data->>'status'
      OR m.partial_month_reason IS DISTINCT FROM '跨店支援';
  IF v_n <> 0 THEN RAISE EXCEPTION '160 有 % 筆除原因外還有欄位或獎金區塊變動，已中止', v_n; END IF;
  RAISE NOTICE '160 已為 2 列補原因「跨店支援」';
END
$fix$;

COMMIT;
