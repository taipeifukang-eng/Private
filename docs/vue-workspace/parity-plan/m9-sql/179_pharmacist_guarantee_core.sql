-- M9 正式區補丁 179「藥師服務保證金資料表與函式」（2026-12-28 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261228140000_pharmacist_guarantee_core.sql（本文逐字相同）。前置：補丁 178（權限碼）建議先套，但本檔不依賴它。
-- 白話：新增 8 張表（RLS 開、無 policy、只有 service_role）、13 支寫入函式與 6 支內部函式（只授權 service_role）、
--   金額表種子（2025-05-01）、私有儲存桶 pharmacist-guarantee-files。不改任何既有資料表與函式，不授權任何角色。
-- 預檢（唯讀）：179_pharmacist_guarantee_core.precheck.readonly.sql。驗證（唯讀）：.verify.sql。還原：.rollback.sql（會刪表內所有資料）。
-- 規格：docs/vue-workspace/parity-plan/pharmacist-guarantee-spec.md 第 3、5 節。
--
-- ============================================================================================================================
-- 給 API 開發者（全部只授權 service_role；第一、二參數固定是 p_actor uuid、p_expected_version int，兩者不可為 NULL）
-- ============================================================================================================================
-- 版本：pharmacist_guarantee_state.row_version（id=1）。任何寫入成功 +1；不符丟 WORKSPACE_CONFLICT。回傳 jsonb 一律含新 version。
-- 錯誤（用 message.includes 判斷）：WORKSPACE_CONFLICT（409）、WORKSPACE_LOCKED: 中文原因（409）、WORKSPACE_INVALID: 中文原因（400）。
-- 月份一律 'YYYY-MM'，日期 'YYYY-MM-DD'，金額整數。approval／exception／waiver 格式：{"approver":"..","approved_on":"YYYY-MM-DD","reason":".."}。
-- jsonb 的鍵名與資料表欄位相同（snake_case）。
--
--  1) workspace_pg_rate_save(p_actor, p_expected_version, p_rate) -> {id, version}
--     p_rate = {id?（有＝修改）, effective_from, renewal_use_new, regions:[{key,name,counties:[..],y1,y2}], note}
--     生效日（修改時連舊生效日）要晚於最後確認月份的月底（否則 LOCKED）；已被合約使用的版本不可改。
--  2) workspace_pg_rate_delete(p_actor, p_expected_version, p_id uuid) -> {id, version}
--  3) workspace_pg_contract_create(p_actor, p_expected_version, p_contract) -> {id, version}
--     p_contract = {employee_code, employee_name, store_id, store_code, store_name, region_key, term_years, sign_date, start_month,
--                   monthly_amount, rate_id, exception?（破例起算）, file_path?, note?}
--     資料庫會核對：monthly_amount＝rate_id 該區 y1/y2 且該版本生效日 <= sign_date；start_month＝簽約日 1 號當月、否則次月（有 exception 為簽約當月）；
--     同一人沒有進行中合約；start_month 晚於所有未作廢舊約的 last_month。origin 固定 'new'。
--  4) workspace_pg_contract_update(p_actor, p_expected_version, p_id, p_patch) -> {id, version}；p_patch 只能含 file_path、note、end_date。
--     end_date 只用於補填：合約是 resigned／breach 且原本離職日空白（匯入資料），不早於起算月；不改最後服務月與金額。
--  5) workspace_pg_contract_end(p_actor, p_expected_version, p_id, p_end) -> {id, new_contract_id, refund_id, version}
--     p_end = {type:'resigned'|'breach'|'converted'|'expired', last_month, end_date, info:{notice_date?, approval?, ...任意說明},
--              refund:null|{term_no, amount, detail:[{month, amount, ...}], status?:'pending'|'waived', waiver?, note?},
--              new_contract:null|{同 p_contract，employee_code 必須相同}}
--     converted：必須有 new_contract 與 info.approval（新約 origin='renegotiated'）。expired：必須有 info.notice_date，晚於「last_month 前一個月月底」要有 info.approval；
--     可帶 new_contract（origin='term_change'）。refund 只用於 resigned／breach，amount 不可超過本合約已確認明細合計。
--  6) workspace_pg_contract_reopen(p_actor, p_expected_version, p_id, p_reason text) -> {id, version}（之後沒有新約、退款沒有或 pending；pending 退款一併刪除）
--  7) workspace_pg_contract_void(p_actor, p_expected_version, p_id, p_reason text) -> {id, version}（不可有確認明細、補發扣回、退款）
--  8) workspace_pg_adjust_save(p_actor, p_expected_version, p_adjust) -> {id, version}
--     p_adjust = {id?, contract_id, pay_month, target_month, amount, kind:'makeup'|'clawback'|'leave_clawback', reason}
--     makeup 為正、其餘為負；target_month <= pay_month；pay_month 要晚於最後確認月份；leave_clawback 的 target_month 要有 status='pay' 的確認明細，每月一筆。
--  9) workspace_pg_adjust_delete(p_actor, p_expected_version, p_id) -> {id, version}
-- 10) workspace_pg_month_confirm(p_actor, p_expected_version, p_month text, p_lines jsonb, p_people int, p_total int) -> {month, people, total, version}
--     p_lines = [{contract_id, employee_code, employee_name, store_id|null, store_code, store_name, base, adjust, amount,
--                 status:'pay'|'paused'|'makeup_only', term_no, auto_renewed, note|null}]（paused、makeup_only 的 base 必須 0）
--     p_total＝amount 合計；p_people＝amount>0 的不重複員編數。adjust＝該合約本月未套用補扣合計，有補扣的合約一定要有一列。
--     月份要＝最後確認月份+1（還沒有任何確認月份時不限）、且台灣時間已結束。待處理（跨區、起訖矛盾）由 API 擋，資料庫不判斷。
-- 11) workspace_pg_month_unlock(p_actor, p_expected_version, p_month text, p_reason text) -> {month, version}
--     只能解最後一個月且非匯入；本月名單上的合約若之後有退款（或退款明細含本月）、或本月已有留停扣回 -> LOCKED。
-- 12) workspace_pg_refund_step(p_actor, p_expected_version, p_id, p_step) -> {id, status, version}
--     p_step = {to, date?, reason?, waiver?}。允許：pending>confirmed>collected、pending>waived、退回 confirmed>pending、collected>confirmed、waived>pending（退回要 reason）。
--     往前到 confirmed／collected 要 date（不可未來、收回日不早於確認日）；to='waived' 要 waiver。
-- 13) workspace_pg_import(p_actor, p_expected_version, p_payload) -> {contracts, runs, lines, adjustments, refunds, through, version}
--     p_payload = {through, contracts:[{id（呼叫端產生的 uuid）, employee_code, employee_name, store_id|null, store_code, store_name, region_key, term_years, sign_date|null,
--                    start_month, monthly_amount, rate_id|null, previous_contract_id|null, exception, approval, schedule_override, note, end_type|null, last_month, end_date, end_info}],
--                  runs:[{month, people, total}]（連續到 through）, lines:[{month, ...同第 10 支的明細}], adjustments:[{contract_id, pay_month, target_month, amount, kind, reason}]
--                  （pay_month<=through 自動標已套用）, refunds:[{contract_id, term_no, amount, detail, status, confirmed_on, collected_on, waiver, note}]}
--     五個陣列都必須存在（可空，但 contracts、runs 不可空）。origin 固定 'import'。只能在沒有任何未作廢合約與確認月份時執行。
-- ============================================================================================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.stores') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 stores'; END IF;
  IF to_regclass('storage.buckets') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 storage.buckets'; END IF;
END $pre$;

-- 1) 單列狀態：所有寫入的樂觀鎖版本與匯入範圍。
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_state (
  id integer PRIMARY KEY CHECK (id = 1),
  row_version integer NOT NULL DEFAULT 1,
  imported_through text CHECK (imported_through ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.pharmacist_guarantee_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 2) 金額表版本。
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from date NOT NULL UNIQUE,
  renewal_use_new boolean NOT NULL DEFAULT false,
  regions jsonb NOT NULL CHECK (jsonb_typeof(regions) = 'array'),
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.pharmacist_guarantee_rates (effective_from, renewal_use_new, regions)
SELECT DATE '2025-05-01', false,
  '[{"key":"north","name":"北北基桃竹","counties":["臺北市","新北市","基隆市","桃園市","新竹市","新竹縣"],"y1":5000,"y2":7000},
    {"key":"south","name":"台南高雄屏東","counties":["臺南市","高雄市","屏東縣"],"y1":2000,"y2":4000}]'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM public.pharmacist_guarantee_rates);

-- 3) 合約。end_type 為 NULL 表示進行中。
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code text NOT NULL CHECK (employee_code <> '' AND employee_code = upper(btrim(employee_code))),
  employee_name text NOT NULL CHECK (btrim(employee_name) <> ''),
  store_id uuid REFERENCES public.stores(id) ON DELETE SET NULL,
  store_code text NOT NULL,
  store_name text NOT NULL,
  region_key text NOT NULL,
  term_years integer NOT NULL CHECK (term_years IN (1, 2)),
  sign_date date,
  start_month text NOT NULL CHECK (start_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  monthly_amount integer NOT NULL CHECK (monthly_amount > 0),
  rate_id uuid REFERENCES public.pharmacist_guarantee_rates(id),
  origin text NOT NULL CHECK (origin IN ('new', 'renegotiated', 'term_change', 'import')),
  previous_contract_id uuid REFERENCES public.pharmacist_guarantee_contracts(id) ON DELETE SET NULL,
  exception jsonb,
  approval jsonb,
  schedule_override jsonb,
  file_path text,
  note text,
  end_type text CHECK (end_type IN ('resigned', 'breach', 'converted', 'expired', 'void')),
  last_month text CHECK (last_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  end_date date,
  end_info jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pharmacist_guarantee_contracts_end CHECK (
    (end_type IS NULL AND last_month IS NULL AND end_date IS NULL)
    OR (end_type = 'void') OR (end_type IS NOT NULL AND last_month IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS pharmacist_guarantee_contracts_one_open ON public.pharmacist_guarantee_contracts (employee_code) WHERE end_type IS NULL;
CREATE INDEX IF NOT EXISTS pharmacist_guarantee_contracts_emp_idx ON public.pharmacist_guarantee_contracts (employee_code);

-- 4) 已確認月份與明細。
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_runs (
  month text PRIMARY KEY CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  source text NOT NULL CHECK (source IN ('system', 'import')),
  confirmed_by uuid,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  people integer NOT NULL CHECK (people >= 0),
  total integer NOT NULL CHECK (total >= 0)
);
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_lines (
  month text NOT NULL REFERENCES public.pharmacist_guarantee_runs(month) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES public.pharmacist_guarantee_contracts(id),
  employee_code text NOT NULL,
  employee_name text NOT NULL,
  store_id uuid REFERENCES public.stores(id) ON DELETE SET NULL,
  store_code text NOT NULL,
  store_name text NOT NULL,
  base integer NOT NULL CHECK (base >= 0),
  adjust integer NOT NULL,
  amount integer NOT NULL CHECK (amount >= 0),
  status text NOT NULL CHECK (status IN ('pay', 'paused', 'makeup_only')),
  term_no integer NOT NULL CHECK (term_no >= 1),
  auto_renewed boolean NOT NULL DEFAULT false,
  note text,
  PRIMARY KEY (month, contract_id),
  CONSTRAINT pharmacist_guarantee_lines_sum CHECK (amount = base + adjust),
  CONSTRAINT pharmacist_guarantee_lines_base CHECK (status = 'pay' OR base = 0)
);
CREATE INDEX IF NOT EXISTS pharmacist_guarantee_lines_contract_idx ON public.pharmacist_guarantee_lines (contract_id);

-- 5) 補發扣回。
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id uuid NOT NULL REFERENCES public.pharmacist_guarantee_contracts(id),
  employee_code text NOT NULL,
  pay_month text NOT NULL CHECK (pay_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  target_month text NOT NULL CHECK (target_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount integer NOT NULL CHECK (amount <> 0),
  kind text NOT NULL CHECK (kind IN ('makeup', 'clawback', 'leave_clawback')),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  applied boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pharmacist_guarantee_adjustments_month_idx ON public.pharmacist_guarantee_adjustments (pay_month);
CREATE UNIQUE INDEX IF NOT EXISTS pharmacist_guarantee_adjustments_one_leave ON public.pharmacist_guarantee_adjustments (contract_id, target_month) WHERE kind = 'leave_clawback';

-- 6) 退款（一份合約一筆，不可分次）。
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id uuid NOT NULL UNIQUE REFERENCES public.pharmacist_guarantee_contracts(id),
  term_no integer NOT NULL CHECK (term_no >= 1),
  amount integer NOT NULL CHECK (amount >= 0),
  detail jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'collected', 'waived')),
  confirmed_on date,
  confirmed_by uuid,
  collected_on date,
  collected_by uuid,
  waiver jsonb,
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 7) 稽核（刻意不加外鍵：合約或月份刪掉紀錄仍在）。
CREATE TABLE IF NOT EXISTS public.pharmacist_guarantee_events (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor uuid NOT NULL,
  action text NOT NULL,
  contract_id uuid,
  month text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS pharmacist_guarantee_events_contract_idx ON public.pharmacist_guarantee_events (contract_id);

-- RLS 全開、不建任何 policy、收回一般角色權限：只有 service_role（API 檢查權限碼後）能讀寫。
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pharmacist_guarantee_state', 'pharmacist_guarantee_rates', 'pharmacist_guarantee_contracts', 'pharmacist_guarantee_runs',
                           'pharmacist_guarantee_lines', 'pharmacist_guarantee_adjustments', 'pharmacist_guarantee_refunds', 'pharmacist_guarantee_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
  REVOKE ALL ON SEQUENCE public.pharmacist_guarantee_events_id_seq FROM PUBLIC, anon, authenticated;
  GRANT USAGE, SELECT ON SEQUENCE public.pharmacist_guarantee_events_id_seq TO service_role;
END $rls$;

-- 私有儲存桶（合約掃描檔；不建任何 storage policy，只有 service_role 能存取）。
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('pharmacist-guarantee-files', 'pharmacist-guarantee-files', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 內部輔助函式
CREATE OR REPLACE FUNCTION public.workspace_pg_lock(p_actor uuid, p_expected integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_ver integer;
begin
  if p_actor is null or p_expected is null then raise exception 'WORKSPACE_INVALID: 缺少操作者或版本號'; end if;
  select row_version into v_ver from pharmacist_guarantee_state where id = 1 for update;
  if v_ver is null then raise exception 'WORKSPACE_INVALID: 系統狀態列不存在'; end if;
  if v_ver <> p_expected then raise exception 'WORKSPACE_CONFLICT'; end if;
end $function$;

-- 版本 +1 並寫稽核，回傳新版本。
CREATE OR REPLACE FUNCTION public.workspace_pg_commit(p_actor uuid, p_action text, p_contract uuid, p_month text, p_detail jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_ver integer;
begin
  insert into pharmacist_guarantee_events (actor, action, contract_id, month, detail) values (p_actor, p_action, p_contract, p_month, coalesce(p_detail, '{}'::jsonb));
  update pharmacist_guarantee_state set row_version = row_version + 1, updated_at = now(), updated_by = p_actor where id = 1 returning row_version into v_ver;
  return v_ver;
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_is_month(p text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$ select coalesce(p ~ '^[0-9]{4}-(0[1-9]|1[0-2])$', false) $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_add_month(p text, n integer)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select lpad((x / 12)::text, 4, '0') || '-' || lpad((x % 12 + 1)::text, 2, '0')
  from (select split_part(p, '-', 1)::integer * 12 + split_part(p, '-', 2)::integer - 1 + n as x) t
$function$;

-- 經理同意格式：{approver, approved_on:'YYYY-MM-DD', reason} 三項都要有。
CREATE OR REPLACE FUNCTION public.workspace_pg_approval_ok(p jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(jsonb_typeof(p) = 'object' and btrim(coalesce(p ->> 'approver', '')) <> ''
    and coalesce(p ->> 'approved_on', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and btrim(coalesce(p ->> 'reason', '')) <> '', false)
$function$;

-- 建立一份合約（contract_create 與 contract_end 共用；呼叫者已持有 state 鎖）。
CREATE OR REPLACE FUNCTION public.workspace_pg_contract_insert(p_actor uuid, p jsonb, p_origin text, p_prev uuid, p_approval jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_code text; v_name text; v_term integer; v_sign date; v_start text; v_amount integer; v_rate uuid; v_region jsonb; v_exc jsonb; v_expected text; v_id uuid;
begin
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'WORKSPACE_INVALID: 合約資料格式不正確'; end if;
  v_code := upper(btrim(coalesce(p ->> 'employee_code', '')));
  v_name := btrim(coalesce(p ->> 'employee_name', ''));
  v_term := (p ->> 'term_years')::integer;
  v_sign := (p ->> 'sign_date')::date;
  v_start := p ->> 'start_month';
  v_amount := (p ->> 'monthly_amount')::integer;
  v_rate := (p ->> 'rate_id')::uuid;
  v_exc := nullif(p -> 'exception', 'null'::jsonb);
  if v_code = '' or v_name = '' then raise exception 'WORKSPACE_INVALID: 缺少員編或姓名'; end if;
  if v_term is null or v_term not in (1, 2) then raise exception 'WORKSPACE_INVALID: 年限只能是 1 或 2 年'; end if;
  if v_sign is null then raise exception 'WORKSPACE_INVALID: 缺少簽約日'; end if;
  if not workspace_pg_is_month(v_start) then raise exception 'WORKSPACE_INVALID: 起算月格式不正確'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'WORKSPACE_INVALID: 月額不正確'; end if;
  if not exists (select 1 from stores where id = (p ->> 'store_id')::uuid) then raise exception 'WORKSPACE_INVALID: 找不到門市'; end if;
  if btrim(coalesce(p ->> 'store_code', '')) = '' or btrim(coalesce(p ->> 'store_name', '')) = '' then raise exception 'WORKSPACE_INVALID: 缺少門市代號或名稱'; end if;
  select x into v_region from pharmacist_guarantee_rates r, jsonb_array_elements(r.regions) x
   where r.id = v_rate and r.effective_from <= v_sign and x ->> 'key' = p ->> 'region_key';
  if v_region is null then raise exception 'WORKSPACE_INVALID: 找不到簽約日適用的金額表與區域'; end if;
  if (v_region ->> (case v_term when 1 then 'y1' else 'y2' end))::integer is distinct from v_amount then
    raise exception 'WORKSPACE_INVALID: 月額與金額表不符，請重新整理';
  end if;
  if v_exc is not null and not workspace_pg_approval_ok(v_exc) then raise exception 'WORKSPACE_INVALID: 破例起算要填同意經理、日期與原因'; end if;
  if p_origin = 'new' then
    v_expected := to_char(v_sign, 'YYYY-MM');
    if v_exc is null and extract(day from v_sign) <> 1 then v_expected := workspace_pg_add_month(v_expected, 1); end if;
    if v_start <> v_expected then raise exception 'WORKSPACE_INVALID: 起算月與簽約日不符（應為 %）', v_expected; end if;
  end if;
  if exists (select 1 from pharmacist_guarantee_contracts where employee_code = v_code and end_type is null) then
    raise exception 'WORKSPACE_INVALID: 此人已有進行中的合約';
  end if;
  if exists (select 1 from pharmacist_guarantee_contracts where employee_code = v_code and end_type is distinct from 'void' and last_month >= v_start) then
    raise exception 'WORKSPACE_INVALID: 起算月必須晚於舊約的最後服務月份';
  end if;
  insert into pharmacist_guarantee_contracts (employee_code, employee_name, store_id, store_code, store_name, region_key, term_years, sign_date, start_month,
    monthly_amount, rate_id, origin, previous_contract_id, exception, approval, file_path, note, created_by, updated_by)
  values (v_code, v_name, (p ->> 'store_id')::uuid, p ->> 'store_code', p ->> 'store_name', p ->> 'region_key', v_term, v_sign, v_start,
    v_amount, v_rate, p_origin, p_prev, v_exc, p_approval, nullif(p ->> 'file_path', ''), nullif(p ->> 'note', ''), p_actor, p_actor)
  returning id into v_id;
  return v_id;
end $function$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 金額表
CREATE OR REPLACE FUNCTION public.workspace_pg_rate_save(p_actor uuid, p_expected_version integer, p_rate jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_id uuid; v_from date; v_old pharmacist_guarantee_rates%rowtype; v_regions jsonb; v_frozen date; v_new pharmacist_guarantee_rates%rowtype;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if jsonb_typeof(p_rate) is distinct from 'object' then raise exception 'WORKSPACE_INVALID: 金額表格式不正確'; end if;
  v_id := (p_rate ->> 'id')::uuid;
  v_from := (p_rate ->> 'effective_from')::date;
  v_regions := p_rate -> 'regions';
  if v_from is null then raise exception 'WORKSPACE_INVALID: 缺少生效日'; end if;
  if jsonb_typeof(v_regions) is distinct from 'array' or jsonb_array_length(v_regions) = 0 then raise exception 'WORKSPACE_INVALID: 至少要有一個區域'; end if;
  if exists (select 1 from jsonb_array_elements(v_regions) r where not coalesce(
       jsonb_typeof(r) = 'object' and btrim(r ->> 'key') <> '' and btrim(r ->> 'name') <> ''
       and case when jsonb_typeof(r -> 'counties') = 'array' then jsonb_array_length(r -> 'counties') > 0 else false end
       and jsonb_typeof(r -> 'y1') = 'number' and jsonb_typeof(r -> 'y2') = 'number'
       and (r ->> 'y1') ~ '^[1-9][0-9]{0,6}$' and (r ->> 'y2') ~ '^[1-9][0-9]{0,6}$', false)) then
    raise exception 'WORKSPACE_INVALID: 區域要有代號、名稱、縣市，金額要是正整數';
  end if;
  if (select count(*) <> count(distinct r ->> 'key') from jsonb_array_elements(v_regions) r) then raise exception 'WORKSPACE_INVALID: 區域代號重複'; end if;
  if (select count(*) <> count(distinct replace(btrim(c), '台', '臺')) from jsonb_array_elements(v_regions) r, jsonb_array_elements_text(r -> 'counties') c) then
    raise exception 'WORKSPACE_INVALID: 縣市不可重複';
  end if;
  -- 最後確認月份的月底；生效日在此之前的版本不可新增或修改。
  select ((max(month) || '-01')::date + interval '1 month' - interval '1 day')::date into v_frozen from pharmacist_guarantee_runs;
  if v_frozen is not null and v_from <= v_frozen then raise exception 'WORKSPACE_LOCKED: 生效日必須晚於最後確認月份的月底（%）', v_frozen; end if;
  if exists (select 1 from pharmacist_guarantee_rates where effective_from = v_from and id is distinct from v_id) then
    raise exception 'WORKSPACE_INVALID: 這個生效日已經有金額表';
  end if;
  if v_id is null then
    insert into pharmacist_guarantee_rates (effective_from, renewal_use_new, regions, note, created_by, updated_by)
    values (v_from, coalesce((p_rate ->> 'renewal_use_new')::boolean, false), v_regions, nullif(p_rate ->> 'note', ''), p_actor, p_actor)
    returning * into v_new;
  else
    select * into v_old from pharmacist_guarantee_rates where id = v_id;
    if not found then raise exception 'WORKSPACE_INVALID: 找不到金額表版本'; end if;
    if v_frozen is not null and v_old.effective_from <= v_frozen then raise exception 'WORKSPACE_LOCKED: 已用於確認月份的版本不可修改'; end if;
    if exists (select 1 from pharmacist_guarantee_contracts where rate_id = v_id and end_type is distinct from 'void') then raise exception 'WORKSPACE_INVALID: 已被合約使用的版本不可修改'; end if;
    update pharmacist_guarantee_rates set effective_from = v_from, renewal_use_new = coalesce((p_rate ->> 'renewal_use_new')::boolean, false),
      regions = v_regions, note = nullif(p_rate ->> 'note', ''), updated_by = p_actor, updated_at = now() where id = v_id returning * into v_new;
  end if;
  return jsonb_build_object('id', v_new.id, 'version', workspace_pg_commit(p_actor, 'rate_save', null, null,
    jsonb_build_object('before', case when v_id is null then null else to_jsonb(v_old) end, 'after', to_jsonb(v_new))));
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow or datatype_mismatch or invalid_parameter_value then
  raise exception 'WORKSPACE_INVALID: 資料格式不正確';
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_rate_delete(p_actor uuid, p_expected_version integer, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old pharmacist_guarantee_rates%rowtype; v_frozen date;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  select * into v_old from pharmacist_guarantee_rates where id = p_id;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到金額表版本'; end if;
  select ((max(month) || '-01')::date + interval '1 month' - interval '1 day')::date into v_frozen from pharmacist_guarantee_runs;
  if v_frozen is not null and v_old.effective_from <= v_frozen then raise exception 'WORKSPACE_LOCKED: 已用於確認月份的版本不可刪除'; end if;
  if exists (select 1 from pharmacist_guarantee_contracts where rate_id = p_id and end_type is distinct from 'void') then raise exception 'WORKSPACE_INVALID: 已被合約使用的版本不可刪除'; end if;
  -- 作廢的合約不算使用中；先解除參照才能刪版本（原版本內容留在稽核紀錄）。
  update pharmacist_guarantee_contracts set rate_id = null where rate_id = p_id;
  delete from pharmacist_guarantee_rates where id = p_id;
  return jsonb_build_object('id', p_id, 'version', workspace_pg_commit(p_actor, 'rate_delete', null, null, jsonb_build_object('before', to_jsonb(v_old))));
end $function$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 合約
CREATE OR REPLACE FUNCTION public.workspace_pg_contract_create(p_actor uuid, p_expected_version integer, p_contract jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_id uuid; v_row jsonb;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  v_id := workspace_pg_contract_insert(p_actor, p_contract, 'new', null, null);
  select to_jsonb(c) into v_row from pharmacist_guarantee_contracts c where c.id = v_id;
  return jsonb_build_object('id', v_id, 'version', workspace_pg_commit(p_actor, 'contract_create', v_id, null, jsonb_build_object('after', v_row)));
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow or datatype_mismatch or invalid_parameter_value
            or not_null_violation or check_violation or unique_violation or foreign_key_violation then
  raise exception 'WORKSPACE_INVALID: 資料格式不正確或與現有資料衝突';
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_contract_update(p_actor uuid, p_expected_version integer, p_id uuid, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old pharmacist_guarantee_contracts%rowtype; v_new pharmacist_guarantee_contracts%rowtype; v_date date;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if jsonb_typeof(p_patch) is distinct from 'object' or p_patch = '{}'::jsonb or (p_patch - 'file_path' - 'note' - 'end_date') <> '{}'::jsonb then
    raise exception 'WORKSPACE_INVALID: 只能修改檔案、備註，或補填離職日';
  end if;
  select * into v_old from pharmacist_guarantee_contracts where id = p_id;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到合約'; end if;
  if p_patch ? 'end_date' then
    if coalesce(v_old.end_type, '') not in ('resigned', 'breach') or v_old.end_date is not null then
      raise exception 'WORKSPACE_INVALID: 只有離職日空白的離職或違約合約可以補填離職日';
    end if;
    v_date := (p_patch ->> 'end_date')::date;
    if v_date is null or v_date < (v_old.start_month || '-01')::date then raise exception 'WORKSPACE_INVALID: 離職日不可早於起算月'; end if;
  end if;
  update pharmacist_guarantee_contracts set
    file_path = case when p_patch ? 'file_path' then nullif(p_patch ->> 'file_path', '') else file_path end,
    note = case when p_patch ? 'note' then nullif(p_patch ->> 'note', '') else note end,
    end_date = case when p_patch ? 'end_date' then v_date else end_date end,
    updated_by = p_actor, updated_at = now() where id = p_id returning * into v_new;
  return jsonb_build_object('id', p_id, 'version', workspace_pg_commit(p_actor, 'contract_update', p_id, null,
    jsonb_build_object('before', jsonb_build_object('file_path', v_old.file_path, 'note', v_old.note, 'end_date', v_old.end_date),
      'after', jsonb_build_object('file_path', v_new.file_path, 'note', v_new.note, 'end_date', v_new.end_date))));
exception when invalid_datetime_format or datetime_field_overflow then
  raise exception 'WORKSPACE_INVALID: 日期格式不正確';
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_contract_end(p_actor uuid, p_expected_version integer, p_id uuid, p_end jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_old pharmacist_guarantee_contracts%rowtype; v_new pharmacist_guarantee_contracts%rowtype;
  v_type text; v_last text; v_date date; v_info jsonb; v_refund jsonb; v_next jsonb; v_approval jsonb; v_notice date;
  v_new_id uuid; v_refund_id uuid; v_status text; v_amount integer; v_paid integer; v_late boolean := false;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if jsonb_typeof(p_end) is distinct from 'object' then raise exception 'WORKSPACE_INVALID: 終止資料格式不正確'; end if;
  select * into v_old from pharmacist_guarantee_contracts where id = p_id;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到合約'; end if;
  if v_old.end_type is not null then raise exception 'WORKSPACE_INVALID: 合約已經結束'; end if;
  v_type := p_end ->> 'type';
  v_last := p_end ->> 'last_month';
  v_date := (p_end ->> 'end_date')::date;
  v_info := coalesce(nullif(p_end -> 'info', 'null'::jsonb), '{}'::jsonb);
  v_refund := nullif(p_end -> 'refund', 'null'::jsonb);
  v_next := nullif(p_end -> 'new_contract', 'null'::jsonb);
  if v_type is null or v_type not in ('resigned', 'breach', 'converted', 'expired') then raise exception 'WORKSPACE_INVALID: 終止原因不正確'; end if;
  if not workspace_pg_is_month(v_last) or v_date is null then raise exception 'WORKSPACE_INVALID: 缺少最後服務月份或終止日'; end if;
  if v_last < workspace_pg_add_month(v_old.start_month, -1) then raise exception 'WORKSPACE_INVALID: 最後服務月份早於起算月'; end if;
  if jsonb_typeof(v_info) is distinct from 'object' then raise exception 'WORKSPACE_INVALID: 終止說明格式不正確'; end if;
  v_approval := nullif(v_info -> 'approval', 'null'::jsonb);
  if v_type in ('converted', 'expired') and v_refund is not null then raise exception 'WORKSPACE_INVALID: 改約或期滿不需退款'; end if;
  if v_type in ('resigned', 'breach') and v_next is not null then raise exception 'WORKSPACE_INVALID: 離職或違約不可同時建立新約'; end if;
  if v_type = 'converted' then
    if v_next is null then raise exception 'WORKSPACE_INVALID: 改約必須同時建立新約'; end if;
    if not workspace_pg_approval_ok(v_approval) then raise exception 'WORKSPACE_INVALID: 改約要填同意經理、日期與原因'; end if;
  end if;
  if v_type = 'expired' then
    v_notice := (v_info ->> 'notice_date')::date;
    if v_notice is null then raise exception 'WORKSPACE_INVALID: 缺少通知日'; end if;
    if v_last < workspace_pg_add_month(v_old.start_month, v_old.term_years * 12 - 1) then raise exception 'WORKSPACE_INVALID: 合約尚未做滿一期'; end if;
    -- 期限＝期滿日前一個月的月底。
    v_late := v_notice > (v_last || '-01')::date - 1;
    if v_late and not workspace_pg_approval_ok(v_approval) then raise exception 'WORKSPACE_INVALID: 通知已逾期，要填同意經理、日期與原因'; end if;
  end if;
  if v_type = 'breach' and (v_date < coalesce(v_old.sign_date, (v_old.start_month || '-01')::date) or v_date > (now() at time zone 'Asia/Taipei')::date) then
    raise exception 'WORKSPACE_INVALID: 違約終止日不可早於簽約日，也不可是未來日期';
  end if;
  -- 除離職（日期由人員異動決定，事後補登時後面可能已發）外，最後服務月份之後不可已有確認發放的本薪。
  if v_type <> 'resigned' and exists (select 1 from pharmacist_guarantee_lines where contract_id = p_id and month > v_last and base > 0) then
    raise exception 'WORKSPACE_LOCKED: 最後服務月份之後已有確認發放的紀錄';
  end if;

  update pharmacist_guarantee_contracts set end_type = v_type, last_month = v_last, end_date = v_date, end_info = v_info, updated_by = p_actor, updated_at = now()
   where id = p_id returning * into v_new;

  if v_refund is not null then
    v_status := coalesce(v_refund ->> 'status', 'pending');
    v_amount := (v_refund ->> 'amount')::integer;
    if v_status not in ('pending', 'waived') then raise exception 'WORKSPACE_INVALID: 退款狀態只能是待確認或免退'; end if;
    if v_status = 'waived' and not workspace_pg_approval_ok(v_refund -> 'waiver') then raise exception 'WORKSPACE_INVALID: 免退要填同意經理、日期與原因'; end if;
    if v_amount is null or v_amount < 0 or jsonb_typeof(v_refund -> 'detail') is distinct from 'array' then raise exception 'WORKSPACE_INVALID: 退款金額或明細不正確'; end if;
    select coalesce(sum(amount), 0) into v_paid from pharmacist_guarantee_lines where contract_id = p_id;
    if v_amount > v_paid then raise exception 'WORKSPACE_INVALID: 退款金額超過本合約已確認發放的金額'; end if;
    insert into pharmacist_guarantee_refunds (contract_id, term_no, amount, detail, status, waiver, note, created_by, updated_by)
    values (p_id, (v_refund ->> 'term_no')::integer, v_amount, v_refund -> 'detail', v_status,
      case when v_status = 'waived' then v_refund -> 'waiver' end, nullif(v_refund ->> 'note', ''), p_actor, p_actor)
    returning id into v_refund_id;
  end if;

  if v_next is not null then
    if jsonb_typeof(v_next) is distinct from 'object' or upper(btrim(coalesce(v_next ->> 'employee_code', ''))) <> v_old.employee_code then
      raise exception 'WORKSPACE_INVALID: 新約員編必須與舊約相同';
    end if;
    v_new_id := workspace_pg_contract_insert(p_actor, v_next, case v_type when 'converted' then 'renegotiated' else 'term_change' end, p_id,
      case when v_type = 'converted' or v_late then v_approval end);
  end if;

  return jsonb_build_object('id', p_id, 'new_contract_id', v_new_id, 'refund_id', v_refund_id, 'version', workspace_pg_commit(p_actor, 'contract_end', p_id, v_last,
    jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new), 'refund', v_refund,
      'new_contract', (select to_jsonb(c) from pharmacist_guarantee_contracts c where c.id = v_new_id))));
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow or datatype_mismatch or invalid_parameter_value
            or not_null_violation or check_violation or unique_violation or foreign_key_violation then
  raise exception 'WORKSPACE_INVALID: 資料格式不正確或與現有資料衝突';
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_contract_reopen(p_actor uuid, p_expected_version integer, p_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old pharmacist_guarantee_contracts%rowtype; v_refund pharmacist_guarantee_refunds%rowtype; v_has_refund boolean;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'WORKSPACE_INVALID: 請填撤銷原因'; end if;
  select * into v_old from pharmacist_guarantee_contracts where id = p_id;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到合約'; end if;
  if v_old.end_type is null or v_old.end_type = 'void' then raise exception 'WORKSPACE_INVALID: 只有已終止的合約可以撤銷終止'; end if;
  if exists (select 1 from pharmacist_guarantee_contracts c where c.id <> p_id and c.employee_code = v_old.employee_code and c.end_type is distinct from 'void'
             and (c.end_type is null or c.previous_contract_id = p_id or c.start_month > v_old.start_month)) then
    raise exception 'WORKSPACE_INVALID: 之後已有新約，不可撤銷終止';
  end if;
  select * into v_refund from pharmacist_guarantee_refunds where contract_id = p_id;
  v_has_refund := found;
  if v_has_refund and v_refund.status <> 'pending' then raise exception 'WORKSPACE_INVALID: 退款已處理，請先退回待確認'; end if;
  delete from pharmacist_guarantee_refunds where contract_id = p_id;
  update pharmacist_guarantee_contracts set end_type = null, last_month = null, end_date = null, end_info = null, updated_by = p_actor, updated_at = now() where id = p_id;
  return jsonb_build_object('id', p_id, 'version', workspace_pg_commit(p_actor, 'contract_reopen', p_id, null,
    jsonb_build_object('reason', p_reason, 'before', to_jsonb(v_old), 'refund_removed', case when v_has_refund then to_jsonb(v_refund) end)));
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_contract_void(p_actor uuid, p_expected_version integer, p_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old pharmacist_guarantee_contracts%rowtype;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'WORKSPACE_INVALID: 請填作廢原因'; end if;
  select * into v_old from pharmacist_guarantee_contracts where id = p_id;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到合約'; end if;
  if v_old.end_type = 'void' then raise exception 'WORKSPACE_INVALID: 合約已經作廢'; end if;
  if exists (select 1 from pharmacist_guarantee_lines where contract_id = p_id) then raise exception 'WORKSPACE_LOCKED: 已有確認月份的明細，不可作廢'; end if;
  if exists (select 1 from pharmacist_guarantee_adjustments where contract_id = p_id) then raise exception 'WORKSPACE_INVALID: 請先刪除這份合約的補發扣回'; end if;
  if exists (select 1 from pharmacist_guarantee_refunds where contract_id = p_id) then raise exception 'WORKSPACE_INVALID: 這份合約有退款紀錄，請先撤銷終止'; end if;
  update pharmacist_guarantee_contracts set end_type = 'void', last_month = null, end_date = (now() at time zone 'Asia/Taipei')::date,
    end_info = jsonb_build_object('reason', p_reason), updated_by = p_actor, updated_at = now() where id = p_id;
  return jsonb_build_object('id', p_id, 'version', workspace_pg_commit(p_actor, 'contract_void', p_id, null, jsonb_build_object('reason', p_reason, 'before', to_jsonb(v_old))));
end $function$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 補發扣回
CREATE OR REPLACE FUNCTION public.workspace_pg_adjust_save(p_actor uuid, p_expected_version integer, p_adjust jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_old pharmacist_guarantee_adjustments%rowtype; v_new pharmacist_guarantee_adjustments%rowtype; v_c pharmacist_guarantee_contracts%rowtype;
  v_id uuid; v_pay text; v_target text; v_amount integer; v_kind text; v_reason text; v_last text;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if jsonb_typeof(p_adjust) is distinct from 'object' then raise exception 'WORKSPACE_INVALID: 補發扣回格式不正確'; end if;
  v_id := (p_adjust ->> 'id')::uuid;
  v_pay := p_adjust ->> 'pay_month';
  v_target := p_adjust ->> 'target_month';
  v_amount := (p_adjust ->> 'amount')::integer;
  v_kind := p_adjust ->> 'kind';
  v_reason := btrim(coalesce(p_adjust ->> 'reason', ''));
  select * into v_c from pharmacist_guarantee_contracts where id = (p_adjust ->> 'contract_id')::uuid;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到合約'; end if;
  if v_c.end_type = 'void' then raise exception 'WORKSPACE_INVALID: 作廢的合約不可補發扣回'; end if;
  if not workspace_pg_is_month(v_pay) or not workspace_pg_is_month(v_target) then raise exception 'WORKSPACE_INVALID: 月份格式不正確'; end if;
  if v_target > v_pay then raise exception 'WORKSPACE_INVALID: 對應服務月份不可晚於併入月份'; end if;
  if v_kind is null or v_kind not in ('makeup', 'clawback', 'leave_clawback') then raise exception 'WORKSPACE_INVALID: 類型不正確'; end if;
  if v_amount is null or v_amount = 0 or (v_kind = 'makeup') <> (v_amount > 0) then raise exception 'WORKSPACE_INVALID: 補發要填正數、扣回要填負數'; end if;
  if v_reason = '' then raise exception 'WORKSPACE_INVALID: 請填原因'; end if;
  select max(month) into v_last from pharmacist_guarantee_runs;
  if v_id is not null then
    select * into v_old from pharmacist_guarantee_adjustments where id = v_id;
    if not found then raise exception 'WORKSPACE_INVALID: 找不到補發扣回紀錄'; end if;
    if v_old.applied or v_old.pay_month <= v_last then raise exception 'WORKSPACE_LOCKED: 併入月份已確認，不可修改'; end if;
    if v_old.contract_id <> v_c.id then raise exception 'WORKSPACE_INVALID: 不可改掛到別的合約'; end if;
  end if;
  if v_pay <= v_last then raise exception 'WORKSPACE_LOCKED: 併入月份已確認'; end if;
  if v_kind = 'leave_clawback' then
    if not exists (select 1 from pharmacist_guarantee_lines where contract_id = v_c.id and month = v_target and status = 'pay') then
      raise exception 'WORKSPACE_INVALID: 留停扣回只能針對已確認發放的月份';
    end if;
    if exists (select 1 from pharmacist_guarantee_adjustments where contract_id = v_c.id and target_month = v_target and kind = 'leave_clawback' and id is distinct from v_id) then
      raise exception 'WORKSPACE_INVALID: 這個月份已經登錄過留停扣回';
    end if;
  end if;
  if v_id is null then
    insert into pharmacist_guarantee_adjustments (contract_id, employee_code, pay_month, target_month, amount, kind, reason, created_by, updated_by)
    values (v_c.id, v_c.employee_code, v_pay, v_target, v_amount, v_kind, v_reason, p_actor, p_actor) returning * into v_new;
  else
    update pharmacist_guarantee_adjustments set pay_month = v_pay, target_month = v_target, amount = v_amount, kind = v_kind, reason = v_reason,
      updated_by = p_actor, updated_at = now() where id = v_id returning * into v_new;
  end if;
  return jsonb_build_object('id', v_new.id, 'version', workspace_pg_commit(p_actor, 'adjust_save', v_c.id, v_pay,
    jsonb_build_object('before', case when v_id is null then null else to_jsonb(v_old) end, 'after', to_jsonb(v_new))));
exception when invalid_text_representation or numeric_value_out_of_range or datatype_mismatch or invalid_parameter_value then
  raise exception 'WORKSPACE_INVALID: 資料格式不正確';
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_adjust_delete(p_actor uuid, p_expected_version integer, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old pharmacist_guarantee_adjustments%rowtype;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  select * into v_old from pharmacist_guarantee_adjustments where id = p_id;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到補發扣回紀錄'; end if;
  if v_old.applied or exists (select 1 from pharmacist_guarantee_runs where month >= v_old.pay_month) then
    raise exception 'WORKSPACE_LOCKED: 併入月份已確認，不可刪除';
  end if;
  delete from pharmacist_guarantee_adjustments where id = p_id;
  return jsonb_build_object('id', p_id, 'version', workspace_pg_commit(p_actor, 'adjust_delete', v_old.contract_id, v_old.pay_month, jsonb_build_object('before', to_jsonb(v_old))));
end $function$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 每月確認與解除
CREATE OR REPLACE FUNCTION public.workspace_pg_month_confirm(p_actor uuid, p_expected_version integer, p_month text, p_lines jsonb, p_people integer, p_total integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_last text; v_n integer; v_bad integer; v_total bigint; v_people integer; v_today date;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if not workspace_pg_is_month(p_month) or jsonb_typeof(p_lines) is distinct from 'array' or p_people is null or p_total is null then
    raise exception 'WORKSPACE_INVALID: 確認資料格式不正確';
  end if;
  if exists (select 1 from pharmacist_guarantee_runs where month = p_month) then raise exception 'WORKSPACE_LOCKED: 這個月份已經確認'; end if;
  select max(month) into v_last from pharmacist_guarantee_runs;
  if v_last is not null and p_month <> workspace_pg_add_month(v_last, 1) then
    raise exception 'WORKSPACE_INVALID: 必須依序確認，下一個可確認的月份是 %', workspace_pg_add_month(v_last, 1);
  end if;
  v_today := (now() at time zone 'Asia/Taipei')::date;
  if p_month >= to_char(v_today, 'YYYY-MM') then raise exception 'WORKSPACE_INVALID: 服務月份還沒結束，不能確認'; end if;
  if exists (select 1 from pharmacist_guarantee_adjustments where not applied and pay_month < p_month) then
    raise exception 'WORKSPACE_INVALID: 有更早月份尚未併入的補發扣回，請先改併入月份';
  end if;
  v_n := jsonb_array_length(p_lines);
  if exists (select 1 from jsonb_to_recordset(p_lines) as x(base integer, adjust integer, amount integer)
             where x.base is null or x.adjust is null or x.amount is distinct from x.base + x.adjust) then
    raise exception 'WORKSPACE_INVALID: 實發金額必須等於本薪加補扣';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_lines) as x(amount integer) where x.amount < 0) then
    raise exception 'WORKSPACE_INVALID: 有人當月淨額小於 0，請把扣回拆到不同月份';
  end if;
  if (select count(*) - count(distinct x.contract_id) from jsonb_to_recordset(p_lines) as x(contract_id uuid)) <> 0 then
    raise exception 'WORKSPACE_INVALID: 同一份合約重複';
  end if;
  select count(*) into v_bad from jsonb_to_recordset(p_lines) as x(contract_id uuid, employee_code text, base integer, status text)
    left join pharmacist_guarantee_contracts c on c.id = x.contract_id
    where c.id is null or c.end_type is not distinct from 'void' or c.employee_code is distinct from x.employee_code
       or x.status is null or x.status not in ('pay', 'paused', 'makeup_only') or x.base < 0 or (x.status <> 'pay' and x.base <> 0)
       or (x.status <> 'makeup_only' and (
         -- 接在期滿舊約後的新約：起算月跟著舊約順延後的期滿次月移動，但不早於舊約最早可能的期滿次月
         (p_month < c.start_month and not (c.origin in ('term_change', 'import') and exists (
            select 1 from pharmacist_guarantee_contracts p where p.id = c.previous_contract_id and p.end_type = 'expired'
              and p_month >= workspace_pg_add_month(p.start_month, p.term_years * 12))))
         -- 期滿結束後才登錄的留停會讓期滿順延：要有留停紀錄才可超過最後服務月
         or (p_month > c.last_month and not (c.end_type = 'expired' and (x.status = 'paused'
            or exists (select 1 from pharmacist_guarantee_lines l where l.contract_id = c.id and l.status = 'paused')
            or exists (select 1 from pharmacist_guarantee_adjustments a where a.contract_id = c.id and a.kind = 'leave_clawback'))))));
  if v_bad > 0 then raise exception 'WORKSPACE_INVALID: 名單內容與合約不符，請重新整理'; end if;
  -- 每份合約的補扣必須等於本月未套用的補發扣回合計；有補發扣回的合約一定要在名單上。
  if exists (
    select 1 from (select contract_id, sum(amount) as s from pharmacist_guarantee_adjustments where pay_month = p_month and not applied group by contract_id) a
    full join jsonb_to_recordset(p_lines) as x(contract_id uuid, adjust integer) on x.contract_id = a.contract_id
    where (a.contract_id is not null and x.contract_id is null) or coalesce(x.adjust, 0) <> coalesce(a.s, 0)
  ) then raise exception 'WORKSPACE_INVALID: 補扣金額與補發扣回紀錄不符，請重新整理'; end if;
  select coalesce(sum(x.amount), 0), count(distinct x.employee_code) filter (where x.amount > 0) into v_total, v_people
    from jsonb_to_recordset(p_lines) as x(employee_code text, amount integer);
  if v_total <> p_total or v_people <> p_people then raise exception 'WORKSPACE_INVALID: 合計或人數不符，請重新整理'; end if;

  insert into pharmacist_guarantee_runs (month, source, confirmed_by, people, total) values (p_month, 'system', p_actor, p_people, p_total);
  insert into pharmacist_guarantee_lines (month, contract_id, employee_code, employee_name, store_id, store_code, store_name, base, adjust, amount, status, term_no, auto_renewed, note)
  select p_month, x.contract_id, x.employee_code, x.employee_name, x.store_id, x.store_code, x.store_name, x.base, x.adjust, x.amount, x.status, x.term_no, coalesce(x.auto_renewed, false), x.note
    from jsonb_to_recordset(p_lines) as x(contract_id uuid, employee_code text, employee_name text, store_id uuid, store_code text, store_name text,
      base integer, adjust integer, amount integer, status text, term_no integer, auto_renewed boolean, note text);
  update pharmacist_guarantee_adjustments set applied = true where pay_month = p_month;
  return jsonb_build_object('month', p_month, 'people', p_people, 'total', p_total, 'version',
    workspace_pg_commit(p_actor, 'month_confirm', null, p_month, jsonb_build_object('people', p_people, 'total', p_total, 'lines', v_n)));
exception when invalid_text_representation or numeric_value_out_of_range or datatype_mismatch or invalid_parameter_value
            or not_null_violation or check_violation or unique_violation or foreign_key_violation then
  raise exception 'WORKSPACE_INVALID: 名單資料格式不正確';
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_pg_month_unlock(p_actor uuid, p_expected_version integer, p_month text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_run pharmacist_guarantee_runs%rowtype; v_lines jsonb;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'WORKSPACE_INVALID: 請填解除鎖定原因'; end if;
  select * into v_run from pharmacist_guarantee_runs order by month desc limit 1;
  if v_run.month is null or v_run.month is distinct from p_month then raise exception 'WORKSPACE_INVALID: 只能解除最後一個確認月份'; end if;
  if v_run.source <> 'system' then raise exception 'WORKSPACE_LOCKED: 匯入的歷史月份不可解除鎖定'; end if;
  if exists (select 1 from pharmacist_guarantee_refunds r join pharmacist_guarantee_lines l on l.contract_id = r.contract_id and l.month = p_month
             where r.created_at >= v_run.confirmed_at
                or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(r.detail) = 'array' then r.detail else '[]'::jsonb end) d where d ->> 'month' = p_month)) then
    raise exception 'WORKSPACE_LOCKED: 之後已有依據本月金額計算的退款，請先撤銷終止';
  end if;
  if exists (select 1 from pharmacist_guarantee_adjustments where kind = 'leave_clawback' and target_month = p_month) then
    raise exception 'WORKSPACE_LOCKED: 本月已有留停扣回，請先刪除';
  end if;
  select coalesce(jsonb_agg(to_jsonb(l) order by l.employee_code), '[]'::jsonb) into v_lines from pharmacist_guarantee_lines l where l.month = p_month;
  delete from pharmacist_guarantee_runs where month = p_month;
  update pharmacist_guarantee_adjustments set applied = false where pay_month = p_month;
  return jsonb_build_object('month', p_month, 'version', workspace_pg_commit(p_actor, 'month_unlock', null, p_month,
    jsonb_build_object('reason', p_reason, 'run', to_jsonb(v_run), 'lines', v_lines)));
end $function$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 退款流轉
CREATE OR REPLACE FUNCTION public.workspace_pg_refund_step(p_actor uuid, p_expected_version integer, p_id uuid, p_step jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old pharmacist_guarantee_refunds%rowtype; v_new pharmacist_guarantee_refunds%rowtype; v_to text; v_date date; v_reason text; v_waiver jsonb; v_move text;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if jsonb_typeof(p_step) is distinct from 'object' then raise exception 'WORKSPACE_INVALID: 退款步驟格式不正確'; end if;
  select * into v_old from pharmacist_guarantee_refunds where id = p_id;
  if not found then raise exception 'WORKSPACE_INVALID: 找不到退款紀錄'; end if;
  v_to := p_step ->> 'to';
  v_date := (p_step ->> 'date')::date;
  v_reason := btrim(coalesce(p_step ->> 'reason', ''));
  v_waiver := nullif(p_step -> 'waiver', 'null'::jsonb);
  v_move := v_old.status || '>' || coalesce(v_to, '');
  if v_move not in ('pending>confirmed', 'confirmed>collected', 'pending>waived', 'confirmed>pending', 'collected>confirmed', 'waived>pending') then
    raise exception 'WORKSPACE_INVALID: 目前的退款狀態不能這樣變更';
  end if;
  if v_move in ('confirmed>pending', 'collected>confirmed', 'waived>pending') and v_reason = '' then raise exception 'WORKSPACE_INVALID: 退回上一步要寫原因'; end if;
  if v_move in ('pending>confirmed', 'confirmed>collected') then
    if v_date is null or v_date > (now() at time zone 'Asia/Taipei')::date then raise exception 'WORKSPACE_INVALID: 日期必填且不可是未來'; end if;
    if v_to = 'collected' and v_date < v_old.confirmed_on then raise exception 'WORKSPACE_INVALID: 收回日不可早於確認日'; end if;
  end if;
  if v_to = 'waived' and not workspace_pg_approval_ok(v_waiver) then raise exception 'WORKSPACE_INVALID: 免退要填同意經理、日期與原因'; end if;
  update pharmacist_guarantee_refunds set
    status = v_to,
    confirmed_on = case v_move when 'pending>confirmed' then v_date when 'confirmed>pending' then null else confirmed_on end,
    confirmed_by = case v_move when 'pending>confirmed' then p_actor when 'confirmed>pending' then null else confirmed_by end,
    collected_on = case v_move when 'confirmed>collected' then v_date when 'collected>confirmed' then null else collected_on end,
    collected_by = case v_move when 'confirmed>collected' then p_actor when 'collected>confirmed' then null else collected_by end,
    waiver = case v_move when 'pending>waived' then v_waiver when 'waived>pending' then null else waiver end,
    updated_by = p_actor, updated_at = now()
  where id = p_id returning * into v_new;
  return jsonb_build_object('id', p_id, 'status', v_new.status, 'version', workspace_pg_commit(p_actor, 'refund_step', v_old.contract_id, null,
    jsonb_build_object('before', to_jsonb(v_old), 'after', to_jsonb(v_new), 'date', v_date, 'reason', nullif(v_reason, ''))));
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise exception 'WORKSPACE_INVALID: 日期格式不正確';
end $function$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 匯入舊資料（只能在完全沒有合約與確認月份時；整批單一交易）
CREATE OR REPLACE FUNCTION public.workspace_pg_import(p_actor uuid, p_expected_version integer, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_through text; v_c integer; v_r integer; v_l integer; v_a integer; v_f integer; k text;
begin
  perform workspace_pg_lock(p_actor, p_expected_version);
  if exists (select 1 from pharmacist_guarantee_contracts where end_type is distinct from 'void') or exists (select 1 from pharmacist_guarantee_runs) then
    raise exception 'WORKSPACE_LOCKED: 已經有合約或確認月份，不能再匯入';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'WORKSPACE_INVALID: 匯入資料格式不正確'; end if;
  foreach k in array array['contracts', 'runs', 'lines', 'adjustments', 'refunds'] loop
    if jsonb_typeof(p_payload -> k) is distinct from 'array' then raise exception 'WORKSPACE_INVALID: 匯入資料缺少 %', k; end if;
  end loop;
  v_through := p_payload ->> 'through';
  if not workspace_pg_is_month(v_through) or v_through >= to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM') then
    raise exception 'WORKSPACE_INVALID: 已發放到的月份不正確';
  end if;
  v_c := jsonb_array_length(p_payload -> 'contracts');
  v_r := jsonb_array_length(p_payload -> 'runs');
  if v_c = 0 or v_r = 0 then raise exception 'WORKSPACE_INVALID: 沒有可匯入的合約或月份'; end if;
  -- 月份必須連續且最後一個等於 through。
  if exists (select 1 from jsonb_to_recordset(p_payload -> 'runs') as x(month text) where not workspace_pg_is_month(x.month) or x.month > v_through)
     or (select count(distinct x.month) <> v_r or max(x.month) <> v_through or workspace_pg_add_month(min(x.month), v_r - 1) <> v_through
           from jsonb_to_recordset(p_payload -> 'runs') as x(month text)) then
    raise exception 'WORKSPACE_INVALID: 匯入月份必須連續到已發放月份';
  end if;

  insert into pharmacist_guarantee_contracts (id, employee_code, employee_name, store_id, store_code, store_name, region_key, term_years, sign_date, start_month,
    monthly_amount, rate_id, origin, previous_contract_id, exception, approval, schedule_override, note, end_type, last_month, end_date, end_info, created_by, updated_by)
  select x.id, upper(btrim(x.employee_code)), x.employee_name, x.store_id, x.store_code, x.store_name, x.region_key, x.term_years, x.sign_date, x.start_month,
    x.monthly_amount, x.rate_id, 'import', x.previous_contract_id, x.exception, x.approval, x.schedule_override, x.note, x.end_type, x.last_month, x.end_date, x.end_info, p_actor, p_actor
    from jsonb_to_recordset(p_payload -> 'contracts') as x(id uuid, employee_code text, employee_name text, store_id uuid, store_code text, store_name text, region_key text,
      term_years integer, sign_date date, start_month text, monthly_amount integer, rate_id uuid, previous_contract_id uuid, exception jsonb, approval jsonb,
      schedule_override jsonb, note text, end_type text, last_month text, end_date date, end_info jsonb);

  if exists (select 1 from jsonb_to_recordset(p_payload -> 'lines') as x(month text, contract_id uuid, employee_code text)
             left join pharmacist_guarantee_contracts c on c.id = x.contract_id
             where c.id is null or c.end_type is not distinct from 'void' or c.employee_code is distinct from x.employee_code
                or not exists (select 1 from jsonb_to_recordset(p_payload -> 'runs') as r(month text) where r.month = x.month)) then
    raise exception 'WORKSPACE_INVALID: 明細與合約或月份不符';
  end if;
  -- 每月合計與人數要等於明細。
  if exists (
    select 1 from jsonb_to_recordset(p_payload -> 'runs') as r(month text, people integer, total integer)
    left join (select x.month, sum(x.amount) as total, count(distinct x.employee_code) filter (where x.amount > 0) as people
                 from jsonb_to_recordset(p_payload -> 'lines') as x(month text, employee_code text, amount integer) group by x.month) l on l.month = r.month
    where r.total is distinct from coalesce(l.total, 0) or r.people is distinct from coalesce(l.people, 0)
  ) then raise exception 'WORKSPACE_INVALID: 月份合計或人數與明細不符'; end if;

  insert into pharmacist_guarantee_runs (month, source, confirmed_by, people, total)
  select x.month, 'import', p_actor, x.people, x.total from jsonb_to_recordset(p_payload -> 'runs') as x(month text, people integer, total integer);
  insert into pharmacist_guarantee_lines (month, contract_id, employee_code, employee_name, store_id, store_code, store_name, base, adjust, amount, status, term_no, auto_renewed, note)
  select x.month, x.contract_id, x.employee_code, x.employee_name, x.store_id, x.store_code, x.store_name, x.base, x.adjust, x.amount, x.status, x.term_no, coalesce(x.auto_renewed, false), x.note
    from jsonb_to_recordset(p_payload -> 'lines') as x(month text, contract_id uuid, employee_code text, employee_name text, store_id uuid, store_code text, store_name text,
      base integer, adjust integer, amount integer, status text, term_no integer, auto_renewed boolean, note text);
  get diagnostics v_l = row_count;

  if exists (select 1 from jsonb_to_recordset(p_payload -> 'adjustments') as x(contract_id uuid)
             left join pharmacist_guarantee_contracts c on c.id = x.contract_id where c.id is null or c.end_type is not distinct from 'void') then
    raise exception 'WORKSPACE_INVALID: 補發扣回找不到合約';
  end if;
  insert into pharmacist_guarantee_adjustments (contract_id, employee_code, pay_month, target_month, amount, kind, reason, applied, created_by, updated_by)
  select c.id, c.employee_code, x.pay_month, x.target_month, x.amount, x.kind, x.reason, x.pay_month <= v_through, p_actor, p_actor
    from jsonb_to_recordset(p_payload -> 'adjustments') as x(contract_id uuid, pay_month text, target_month text, amount integer, kind text, reason text)
    join pharmacist_guarantee_contracts c on c.id = x.contract_id;
  get diagnostics v_a = row_count;

  insert into pharmacist_guarantee_refunds (contract_id, term_no, amount, detail, status, confirmed_on, collected_on, waiver, note, created_by, updated_by)
  select x.contract_id, x.term_no, x.amount, coalesce(x.detail, '[]'::jsonb), coalesce(x.status, 'pending'), x.confirmed_on, x.collected_on, x.waiver, x.note, p_actor, p_actor
    from jsonb_to_recordset(p_payload -> 'refunds') as x(contract_id uuid, term_no integer, amount integer, detail jsonb, status text, confirmed_on date, collected_on date, waiver jsonb, note text);
  get diagnostics v_f = row_count;

  update pharmacist_guarantee_state set imported_through = v_through where id = 1;
  return jsonb_build_object('contracts', v_c, 'runs', v_r, 'lines', v_l, 'adjustments', v_a, 'refunds', v_f, 'through', v_through, 'version',
    workspace_pg_commit(p_actor, 'import', null, v_through, jsonb_build_object('contracts', v_c, 'runs', v_r, 'lines', v_l, 'adjustments', v_a, 'refunds', v_f)));
exception
  when unique_violation then raise exception 'WORKSPACE_INVALID: 匯入資料重複（例如同一人有兩份進行中的合約）';
  when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow or datatype_mismatch or invalid_parameter_value
       or not_null_violation or check_violation or foreign_key_violation then
    raise exception 'WORKSPACE_INVALID: 匯入資料格式不正確';
end $function$;

-- 函式一律只給 service_role。
DO $grant$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname LIKE 'workspace\_pg\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $grant$;

COMMIT;
