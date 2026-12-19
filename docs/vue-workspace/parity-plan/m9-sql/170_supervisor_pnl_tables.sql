-- M9 正式區補丁 170「各督導損益表資料表與函式」（2026-12-19 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261219110000_supervisor_pnl_tables.sql（本文逐字相同）。前置：補丁 169（權限碼）建議先套，但本檔不依賴它。
-- 白話：新增 6 張表（RLS 開、無 policy、只有 service_role）、7 支寫入函式（只授權 service_role）、2 支內部輔助函式、別名種子「千鎂→芊美」（查得到才插）。
--   不改任何既有資料表、不改既有函式、不授權任何角色。
-- 預檢（唯讀）：170_supervisor_pnl_tables.precheck.readonly.sql。驗證（唯讀）：.verify.sql。還原：.rollback.sql（會刪表內所有資料）。
-- 規格：docs/vue-workspace/parity-plan/supervisor-pnl-spec.md 第 3 節。可重複執行。還原：20261219110000_supervisor_pnl_tables.rollback.sql
--
-- ============================================================================================================================
-- 給 API 開發者：函式參數格式（全部只授權 service_role；p_actor 是操作者 auth user id，不可為 NULL；p_year 只收 2000～2100）
-- ============================================================================================================================
-- 錯誤：例外訊息開頭是 WORKSPACE_LOCKED（年度已鎖定）、WORKSPACE_CONFLICT（p_expected_version 與目前版本不同）、
--       WORKSPACE_INVALID（格式不正確，後面接「: 原因」），API 用 message.includes(...) 轉 409／409／400。
-- 版本：supervisor_pnl_years.row_version 初始 1；匯入總部、匯入督導、save、template、lock、unlock 每成功一次 +1。
--       年度列不存在時（還沒任何寫入）GET 請當作 version=1、locked=false、範本用預設值。
--       import_hq／import_sup／alias 不比對版本（規格如此）；save／template／lock 必須帶 p_expected_version（NULL 會 INVALID）。
-- 回傳：全部 jsonb。
--
-- 1) workspace_supervisor_pnl_import_hq(p_actor uuid, p_year int, p_file jsonb, p_rows jsonb) -> {version, upload_id, rows, stores}
--    p_file = {"file_name":"2027年度目標.json","export_date":"2026-12-10", ...任意 metadata, "summary":{...可選，會併入 uploads.summary}}
--    p_rows = [{"store_id":"<uuid>","month":1,"hq":{"daily_gp":12345,"revenue_json":1000000,"days":26,"gross_margin_pct":22.5,
--               "event_revenue":0,"opening_date":null,"is_new":false}}, ...]   每店每月一筆，(store_id,month) 不可重複，最多 1000 筆。
--    整批覆蓋：檔內出現的列寫入 hq；本年度其他列的 hq 設為 NULL（總部 JSON 重傳＝整份取代）；不動 sup／manual／pick。
--    p_rows 同時存進 supervisor_pnl_uploads.parsed；years.hq_source = p_file + {uploaded_by, uploaded_at}。
--
-- 2) workspace_supervisor_pnl_import_sup(p_actor uuid, p_year int, p_label text, p_file jsonb, p_rows jsonb) -> {version, upload_id, rows, stores, flagged}
--    p_label = 督導名稱（必填，例如 '王雅璇'）。p_file 同上（file_name、summary 等）。
--    p_rows = [{"store_id":"<uuid>","month":1,"sup":{"supervisor_label":"王雅璇","daily_gp":..,"gp_file":..,"file_days":..,"one_off":..,
--               "revenue_file":..,"revenue_source":"file|derived|estimated","implied_margin":..,"rx_general":..,"rx_chronic":..,
--               "hc_pharmacist":..,"hc_staff":..,"hc_admin":..,"hc_parttime":..,"overtime":..,"bonus":..,"rent_house":..,"rent_other":..,
--               "rent_source":"file|carried|missing","repair":..,"marketing":..,"entertainment":..,"stationery":..,"issues":["CODE",..]}}, ...]
--    覆蓋「檔內出現的門市」：該店檔內有的月份寫入 sup（缺 supervisor_label 時補 p_label）；該店檔內沒有的月份 sup 設為 NULL；其他門市不動。
--    不動 hq／manual／fixed_override／pick。若該列 pick_revenue（或 pick_gp、pick_rx）= 'sup' 且「有效值（sup 被 manual 覆蓋後）」中相關欄位改變
--    （營業額：revenue_file、revenue_source、file_days、implied_margin、daily_gp、gp_file、one_off；毛利額：daily_gp、gp_file、one_off、file_days；處方箋：rx_general、rx_chronic）
--    → sup_changed_after_pick = true（回傳 flagged = 本年度目前旗標為 true 的列數）。p_rows 存進 uploads.parsed。
--
-- 3) workspace_supervisor_pnl_save(p_actor uuid, p_year int, p_expected_version int, p_ops jsonb) -> {version, ops}
--    p_ops = [{"type":"pick","store_id":"<uuid>","month":3,"key":"revenue|gp|rx","value":"hq|sup|null"},
--             {"type":"manual","store_id":"<uuid>","month":3,"key":"<督導欄位>","value":123|null},
--             {"type":"fixed_override","store_id":"<uuid>","month":3,"key":"amortization|utilities|telecom|misc|repair|marketing|entertainment|stationery","value":123|null}]
--    一次最多 5000 筆；(type,store_id,month,key) 不可重複；value=null 表示清除（pick 取消點選、manual 取消補改、fixed_override 取消例外）。
--    manual 的 key 白名單（值必須是數字）：daily_gp, gp_file, file_days, one_off, revenue_file, implied_margin, rx_general, rx_chronic,
--      hc_pharmacist, hc_staff, hc_admin, hc_parttime, overtime, bonus, rent_house, rent_other, repair, marketing, entertainment, stationery。
--    store_id 必須存在於 stores；列不存在會自動建立。對該列做任何 pick 操作會把 sup_changed_after_pick 清成 false。
--
-- 4) workspace_supervisor_pnl_template(p_actor uuid, p_year int, p_expected_version int, p_values jsonb) -> {version, values}
--    p_values = 要改的鍵（與現有值合併，只能含下列鍵）：amortization, utilities, telecom, misc, unit_pharmacist, unit_staff, unit_admin, unit_parttime（數字 >= 0）、
--      tax_rate（0～1 的小數，預設 0.05 代表 5%）、repair, marketing, entertainment, stationery（數字 >= 0 或 null＝空白）。
--    預設值（年度列第一次被寫入時建立）：amortization 98000、utilities 20000、telecom 3500、misc 4000、tax_rate 0.05、
--      unit_pharmacist 110000、unit_staff 55000、unit_admin 48500、unit_parttime 21000、repair/marketing/entertainment/stationery = null。
--    「重新套用不覆蓋例外」：例外存在 store_months.fixed_override，範本改動不會動它。
--
-- 5) workspace_supervisor_pnl_lock(p_actor uuid, p_year int, p_expected_version int, p_snapshot jsonb) -> {version, lock_id}
--    p_snapshot = 伺服器端重算的完整定案快照（物件或陣列，不可 NULL／純量）。已鎖定 → WORKSPACE_LOCKED。寫入 supervisor_pnl_locks（action='lock'）。
--
-- 6) workspace_supervisor_pnl_unlock(p_actor uuid, p_year int, p_reason text) -> {version, lock_id}
--    p_reason 必填（去空白後不可空）；年度必須目前是鎖定，否則 WORKSPACE_INVALID: not locked。不比對版本。寫入 supervisor_pnl_locks（action='unlock'）。
--
-- 7) workspace_supervisor_pnl_alias(p_actor uuid, p_alias text, p_store_id uuid) -> {alias, store_id}
--    新增或改對照（alias 去空白後 1～50 字；store_id 必須存在）；p_store_id 為 NULL 表示刪除該別名。不看年度鎖定。
--
-- 內部輔助函式（不是 API 用）：workspace_supervisor_pnl_open_year、workspace_supervisor_pnl_sig（同樣只授權 service_role）。
-- ============================================================================================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.stores') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 stores'; END IF;
END $pre$;

-- 1) 年度主表：鎖定狀態＋樂觀鎖版本。updated_by／locked_by 刻意不加外鍵（不卡帳號刪除）。
CREATE TABLE IF NOT EXISTS public.supervisor_pnl_years (
  year integer PRIMARY KEY CHECK (year BETWEEN 2000 AND 2100),
  locked boolean NOT NULL DEFAULT false,
  locked_at timestamptz,
  locked_by uuid,
  row_version integer NOT NULL DEFAULT 1,
  hq_source jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

-- 2) 統一費用範本（每年一列）。
CREATE TABLE IF NOT EXISTS public.supervisor_pnl_template (
  year integer PRIMARY KEY REFERENCES public.supervisor_pnl_years(year) ON DELETE CASCADE,
  "values" jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

-- 3) 每店每月：總部目標、督導預算、補改、範本例外、點選。
CREATE TABLE IF NOT EXISTS public.supervisor_pnl_store_months (
  year integer NOT NULL REFERENCES public.supervisor_pnl_years(year) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  month integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  hq jsonb,
  sup jsonb,
  manual jsonb NOT NULL DEFAULT '{}'::jsonb,
  fixed_override jsonb NOT NULL DEFAULT '{}'::jsonb,
  pick_revenue text CHECK (pick_revenue IN ('hq', 'sup')),
  pick_gp text CHECK (pick_gp IN ('hq', 'sup')),
  pick_rx text CHECK (pick_rx IN ('hq', 'sup')),
  sup_changed_after_pick boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  PRIMARY KEY (year, store_id, month)
);
CREATE INDEX IF NOT EXISTS supervisor_pnl_store_months_store_idx ON public.supervisor_pnl_store_months (store_id);

-- 4) 上傳紀錄（parsed 存該次解析結果，供查歷史與前後差；不存原檔）。
CREATE TABLE IF NOT EXISTS public.supervisor_pnl_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('hq_json', 'sup_excel')),
  supervisor_label text,
  file_name text,
  uploaded_by uuid,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  parsed jsonb
);
CREATE INDEX IF NOT EXISTS supervisor_pnl_uploads_year_idx ON public.supervisor_pnl_uploads (year, uploaded_at DESC);

-- 5) 鎖定／解鎖紀錄（lock 時 snapshot 存完整定案快照；unlock 必有原因）。
CREATE TABLE IF NOT EXISTS public.supervisor_pnl_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year integer NOT NULL,
  action text NOT NULL CHECK (action IN ('lock', 'unlock')),
  reason text,
  actor uuid,
  at timestamptz NOT NULL DEFAULT now(),
  snapshot jsonb,
  CONSTRAINT supervisor_pnl_locks_unlock_reason CHECK (action <> 'unlock' OR length(btrim(coalesce(reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS supervisor_pnl_locks_year_idx ON public.supervisor_pnl_locks (year, at DESC);

-- 6) 門市別名對照（Excel 店名 → 門市）。
CREATE TABLE IF NOT EXISTS public.supervisor_pnl_store_aliases (
  alias text PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- RLS 全開、不建任何 policy、收回一般角色權限：只有 service_role（API 檢查權限碼後）能讀寫。
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supervisor_pnl_years', 'supervisor_pnl_template', 'supervisor_pnl_store_months', 'supervisor_pnl_uploads', 'supervisor_pnl_locks', 'supervisor_pnl_store_aliases'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
END $rls$;

-- 別名種子：千鎂＝芊美（以 stores.short_name 查，short_name 可能是「芊美」或「芊美店」都試；查不到不插；多筆時優先啟用中、非總部）。
INSERT INTO public.supervisor_pnl_store_aliases (alias, store_id)
SELECT '千鎂', s.id FROM public.stores s
WHERE s.short_name IN ('芊美', '芊美店') AND s.store_code <> '0000'
ORDER BY s.is_active DESC, (s.short_name = '芊美') DESC, s.created_at
LIMIT 1
ON CONFLICT (alias) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 內部：開年度（不存在就建年度列與預設範本）、鎖列、檢查鎖定與版本。回傳目前版本。p_expected 為 NULL 表示不比對版本。
CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_open_year(p_year integer, p_expected integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_locked boolean; v_ver integer;
begin
  if p_year is null or p_year < 2000 or p_year > 2100 then raise exception 'WORKSPACE_INVALID: year'; end if;
  insert into supervisor_pnl_years(year) values (p_year) on conflict (year) do nothing;
  insert into supervisor_pnl_template(year, "values") values (p_year, jsonb_build_object(
    'amortization', 98000, 'utilities', 20000, 'telecom', 3500, 'misc', 4000, 'tax_rate', 0.05,
    'unit_pharmacist', 110000, 'unit_staff', 55000, 'unit_admin', 48500, 'unit_parttime', 21000,
    'repair', null, 'marketing', null, 'entertainment', null, 'stationery', null)) on conflict (year) do nothing;
  select locked, row_version into v_locked, v_ver from supervisor_pnl_years where year = p_year for update;
  if v_locked then raise exception 'WORKSPACE_LOCKED'; end if;
  if p_expected is not null and p_expected <> v_ver then raise exception 'WORKSPACE_CONFLICT'; end if;
  return v_ver;
end $function$;

-- 內部：點選比對用的「有效值簽章」（sup 被 manual 覆蓋後，只取與該欄點選相關的鍵）。
CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_sig(p_sup jsonb, p_manual jsonb, p_kind text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
  from jsonb_each(coalesce(p_sup, '{}'::jsonb) || coalesce(p_manual, '{}'::jsonb)) e
  where e.key = any (case p_kind
    when 'revenue' then array['revenue_file','revenue_source','file_days','implied_margin','daily_gp','gp_file','one_off']
    when 'gp' then array['daily_gp','gp_file','one_off','file_days']
    else array['rx_general','rx_chronic'] end);
$function$;

-- ---------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_import_hq(p_actor uuid, p_year integer, p_file jsonb, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_ver integer; v_bad integer; v_dupe integer; v_n integer; v_stores integer; v_upload uuid;
begin
  if p_actor is null or jsonb_typeof(p_file) is distinct from 'object' or jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'WORKSPACE_INVALID: arguments'; end if;
  v_n := jsonb_array_length(p_rows);
  if v_n < 1 or v_n > 1000 then raise exception 'WORKSPACE_INVALID: rows count'; end if;
  begin
    select count(*) filter (where not coalesce(x.store_id is not null and x.month between 1 and 12 and jsonb_typeof(x.hq) = 'object'
                                             and exists (select 1 from stores s where s.id = x.store_id), false)),
           count(*) - count(distinct (x.store_id, x.month)),
           count(distinct x.store_id)
      into v_bad, v_dupe, v_stores
      from jsonb_to_recordset(p_rows) as x(store_id uuid, month integer, hq jsonb);
  exception when invalid_text_representation or numeric_value_out_of_range or datatype_mismatch or invalid_parameter_value then
    raise exception 'WORKSPACE_INVALID: row format';
  end;
  if v_bad > 0 then raise exception 'WORKSPACE_INVALID: row content'; end if;
  if v_dupe > 0 then raise exception 'WORKSPACE_INVALID: duplicate store/month'; end if;
  v_ver := workspace_supervisor_pnl_open_year(p_year, null);

  insert into supervisor_pnl_store_months as t (year, store_id, month, hq, updated_by)
  select p_year, x.store_id, x.month, x.hq, p_actor from jsonb_to_recordset(p_rows) as x(store_id uuid, month integer, hq jsonb)
  on conflict (year, store_id, month) do update set hq = excluded.hq, updated_at = now(), updated_by = excluded.updated_by;
  -- 重傳＝整份取代：本次檔內沒有的列，總部資料清掉（督導資料與點選不動）。
  update supervisor_pnl_store_months t set hq = null, updated_at = now(), updated_by = p_actor
   where t.year = p_year and t.hq is not null
     and not exists (select 1 from jsonb_to_recordset(p_rows) as x(store_id uuid, month integer) where x.store_id = t.store_id and x.month = t.month);

  insert into supervisor_pnl_uploads(year, kind, file_name, uploaded_by, summary, parsed)
  values (p_year, 'hq_json', p_file ->> 'file_name', p_actor,
          case when jsonb_typeof(p_file -> 'summary') = 'object' then p_file -> 'summary' else '{}'::jsonb end || jsonb_build_object('stores', v_stores, 'rows', v_n),
          p_rows)
  returning id into v_upload;
  update supervisor_pnl_years set hq_source = (p_file - 'summary') || jsonb_build_object('uploaded_by', p_actor, 'uploaded_at', now()),
         row_version = row_version + 1, updated_at = now(), updated_by = p_actor where year = p_year returning row_version into v_ver;
  return jsonb_build_object('version', v_ver, 'upload_id', v_upload, 'rows', v_n, 'stores', v_stores);
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_import_sup(p_actor uuid, p_year integer, p_label text, p_file jsonb, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_ver integer; v_bad integer; v_dupe integer; v_n integer; v_stores integer; v_upload uuid; v_flagged integer; v_label text;
begin
  v_label := btrim(coalesce(p_label, ''));
  if p_actor is null or v_label = '' or jsonb_typeof(p_file) is distinct from 'object' or jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'WORKSPACE_INVALID: arguments'; end if;
  v_n := jsonb_array_length(p_rows);
  if v_n < 1 or v_n > 1000 then raise exception 'WORKSPACE_INVALID: rows count'; end if;
  begin
    select count(*) filter (where not coalesce(x.store_id is not null and x.month between 1 and 12 and jsonb_typeof(x.sup) = 'object'
                                             and exists (select 1 from stores s where s.id = x.store_id), false)),
           count(*) - count(distinct (x.store_id, x.month)),
           count(distinct x.store_id)
      into v_bad, v_dupe, v_stores
      from jsonb_to_recordset(p_rows) as x(store_id uuid, month integer, sup jsonb);
  exception when invalid_text_representation or numeric_value_out_of_range or datatype_mismatch or invalid_parameter_value then
    raise exception 'WORKSPACE_INVALID: row format';
  end;
  if v_bad > 0 then raise exception 'WORKSPACE_INVALID: row content'; end if;
  if v_dupe > 0 then raise exception 'WORKSPACE_INVALID: duplicate store/month'; end if;
  v_ver := workspace_supervisor_pnl_open_year(p_year, null);

  -- 檔內出現的列：寫入 sup；已被點選為 sup 且相關有效值改變 → 標「督導數字已變更」。
  insert into supervisor_pnl_store_months as t (year, store_id, month, sup, updated_by)
  select p_year, x.store_id, x.month, jsonb_build_object('supervisor_label', v_label) || x.sup, p_actor
    from jsonb_to_recordset(p_rows) as x(store_id uuid, month integer, sup jsonb)
  on conflict (year, store_id, month) do update set
    sup_changed_after_pick = t.sup_changed_after_pick
      or (t.pick_revenue is not distinct from 'sup' and workspace_supervisor_pnl_sig(t.sup, t.manual, 'revenue') is distinct from workspace_supervisor_pnl_sig(excluded.sup, t.manual, 'revenue'))
      or (t.pick_gp is not distinct from 'sup' and workspace_supervisor_pnl_sig(t.sup, t.manual, 'gp') is distinct from workspace_supervisor_pnl_sig(excluded.sup, t.manual, 'gp'))
      or (t.pick_rx is not distinct from 'sup' and workspace_supervisor_pnl_sig(t.sup, t.manual, 'rx') is distinct from workspace_supervisor_pnl_sig(excluded.sup, t.manual, 'rx')),
    sup = excluded.sup, updated_at = now(), updated_by = excluded.updated_by;
  -- 檔內出現的門市，但該月份檔內沒有：督導資料清掉（同樣檢查點選旗標）。
  update supervisor_pnl_store_months t set
    sup_changed_after_pick = t.sup_changed_after_pick
      or (t.pick_revenue is not distinct from 'sup' and workspace_supervisor_pnl_sig(t.sup, t.manual, 'revenue') is distinct from workspace_supervisor_pnl_sig(null, t.manual, 'revenue'))
      or (t.pick_gp is not distinct from 'sup' and workspace_supervisor_pnl_sig(t.sup, t.manual, 'gp') is distinct from workspace_supervisor_pnl_sig(null, t.manual, 'gp'))
      or (t.pick_rx is not distinct from 'sup' and workspace_supervisor_pnl_sig(t.sup, t.manual, 'rx') is distinct from workspace_supervisor_pnl_sig(null, t.manual, 'rx')),
    sup = null, updated_at = now(), updated_by = p_actor
   where t.year = p_year and t.sup is not null
     and t.store_id in (select x.store_id from jsonb_to_recordset(p_rows) as x(store_id uuid))
     and not exists (select 1 from jsonb_to_recordset(p_rows) as x(store_id uuid, month integer) where x.store_id = t.store_id and x.month = t.month);

  insert into supervisor_pnl_uploads(year, kind, supervisor_label, file_name, uploaded_by, summary, parsed)
  values (p_year, 'sup_excel', v_label, p_file ->> 'file_name', p_actor,
          case when jsonb_typeof(p_file -> 'summary') = 'object' then p_file -> 'summary' else '{}'::jsonb end || jsonb_build_object('stores', v_stores, 'rows', v_n),
          p_rows)
  returning id into v_upload;
  update supervisor_pnl_years set row_version = row_version + 1, updated_at = now(), updated_by = p_actor where year = p_year returning row_version into v_ver;
  select count(*) into v_flagged from supervisor_pnl_store_months where year = p_year and sup_changed_after_pick;
  return jsonb_build_object('version', v_ver, 'upload_id', v_upload, 'rows', v_n, 'stores', v_stores, 'flagged', v_flagged);
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_save(p_actor uuid, p_year integer, p_expected_version integer, p_ops jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_ver integer; v_bad integer; v_dupe integer; v_n integer;
  v_manual_keys text[] := array['daily_gp','gp_file','file_days','one_off','revenue_file','implied_margin','rx_general','rx_chronic','hc_pharmacist','hc_staff','hc_admin','hc_parttime','overtime','bonus','rent_house','rent_other','repair','marketing','entertainment','stationery'];
  v_fixed_keys text[] := array['amortization','utilities','telecom','misc','repair','marketing','entertainment','stationery'];
begin
  if p_actor is null or p_expected_version is null or jsonb_typeof(p_ops) is distinct from 'array' then raise exception 'WORKSPACE_INVALID: arguments'; end if;
  v_n := jsonb_array_length(p_ops);
  if v_n < 1 or v_n > 5000 then raise exception 'WORKSPACE_INVALID: ops count'; end if;
  begin
    select count(*) filter (where not coalesce(
             o.store_id is not null and o.month between 1 and 12 and exists (select 1 from stores s where s.id = o.store_id) and (
               (o.type = 'pick' and o.key in ('revenue', 'gp', 'rx') and (o.value is null or jsonb_typeof(o.value) = 'null' or o.value in ('"hq"'::jsonb, '"sup"'::jsonb)))
               or (o.type = 'manual' and o.key = any (v_manual_keys) and (o.value is null or jsonb_typeof(o.value) in ('null', 'number')))
               or (o.type = 'fixed_override' and o.key = any (v_fixed_keys) and (o.value is null or jsonb_typeof(o.value) in ('null', 'number')))), false)),
           count(*) - count(distinct (o.type, o.store_id, o.month, o.key))
      into v_bad, v_dupe
      from jsonb_to_recordset(p_ops) as o(type text, store_id uuid, month integer, key text, value jsonb);
  exception when invalid_text_representation or numeric_value_out_of_range or datatype_mismatch or invalid_parameter_value then
    raise exception 'WORKSPACE_INVALID: op format';
  end;
  v_ver := workspace_supervisor_pnl_open_year(p_year, p_expected_version);
  if v_bad > 0 then raise exception 'WORKSPACE_INVALID: op content'; end if;
  if v_dupe > 0 then raise exception 'WORKSPACE_INVALID: duplicate op'; end if;

  -- 先補齊不存在的列。
  insert into supervisor_pnl_store_months (year, store_id, month, updated_by)
  select distinct p_year, o.store_id, o.month, p_actor from jsonb_to_recordset(p_ops) as o(store_id uuid, month integer)
  on conflict (year, store_id, month) do nothing;

  -- 點選（營業額／毛利額／處方箋分開）；有點選操作的列清掉「督導數字已變更」。
  update supervisor_pnl_store_months t set
    pick_revenue = case when a.has_rev then a.rev else t.pick_revenue end,
    pick_gp = case when a.has_gp then a.gp else t.pick_gp end,
    pick_rx = case when a.has_rx then a.rx else t.pick_rx end,
    sup_changed_after_pick = false, updated_at = now(), updated_by = p_actor
  from (select o.store_id, o.month,
               bool_or(o.key = 'revenue') as has_rev, max(case when o.key = 'revenue' then o.value #>> '{}' end) as rev,
               bool_or(o.key = 'gp') as has_gp, max(case when o.key = 'gp' then o.value #>> '{}' end) as gp,
               bool_or(o.key = 'rx') as has_rx, max(case when o.key = 'rx' then o.value #>> '{}' end) as rx
          from jsonb_to_recordset(p_ops) as o(type text, store_id uuid, month integer, key text, value jsonb)
         where o.type = 'pick' group by o.store_id, o.month) a
  where t.year = p_year and t.store_id = a.store_id and t.month = a.month;

  -- 補改督導欄值。
  update supervisor_pnl_store_months t set
    manual = (coalesce(t.manual, '{}'::jsonb) - a.dels) || a.sets, updated_at = now(), updated_by = p_actor
  from (select o.store_id, o.month,
               coalesce(jsonb_object_agg(o.key, o.value) filter (where jsonb_typeof(o.value) = 'number'), '{}'::jsonb) as sets,
               coalesce(array_agg(o.key) filter (where o.value is null or jsonb_typeof(o.value) = 'null'), '{}'::text[]) as dels
          from jsonb_to_recordset(p_ops) as o(type text, store_id uuid, month integer, key text, value jsonb)
         where o.type = 'manual' group by o.store_id, o.month) a
  where t.year = p_year and t.store_id = a.store_id and t.month = a.month;

  -- 範本科目的門市例外。
  update supervisor_pnl_store_months t set
    fixed_override = (coalesce(t.fixed_override, '{}'::jsonb) - a.dels) || a.sets, updated_at = now(), updated_by = p_actor
  from (select o.store_id, o.month,
               coalesce(jsonb_object_agg(o.key, o.value) filter (where jsonb_typeof(o.value) = 'number'), '{}'::jsonb) as sets,
               coalesce(array_agg(o.key) filter (where o.value is null or jsonb_typeof(o.value) = 'null'), '{}'::text[]) as dels
          from jsonb_to_recordset(p_ops) as o(type text, store_id uuid, month integer, key text, value jsonb)
         where o.type = 'fixed_override' group by o.store_id, o.month) a
  where t.year = p_year and t.store_id = a.store_id and t.month = a.month;

  update supervisor_pnl_years set row_version = row_version + 1, updated_at = now(), updated_by = p_actor where year = p_year returning row_version into v_ver;
  return jsonb_build_object('version', v_ver, 'ops', v_n);
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_template(p_actor uuid, p_year integer, p_expected_version integer, p_values jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_ver integer; v_vals jsonb;
  v_num text[] := array['amortization','utilities','telecom','misc','unit_pharmacist','unit_staff','unit_admin','unit_parttime'];
  v_blank text[] := array['repair','marketing','entertainment','stationery'];
  v_bad integer;
begin
  if p_actor is null or p_expected_version is null or jsonb_typeof(p_values) is distinct from 'object' or p_values = '{}'::jsonb then raise exception 'WORKSPACE_INVALID: arguments'; end if;
  select count(*) into v_bad from jsonb_each(p_values) e
   where not coalesce(case
     when e.key = any (v_num) then case when jsonb_typeof(e.value) = 'number' then (e.value #>> '{}')::numeric >= 0 else false end
     when e.key = 'tax_rate' then case when jsonb_typeof(e.value) = 'number' then (e.value #>> '{}')::numeric between 0 and 1 else false end
     when e.key = any (v_blank) then case when jsonb_typeof(e.value) = 'null' then true when jsonb_typeof(e.value) = 'number' then (e.value #>> '{}')::numeric >= 0 else false end
     else false end, false);
  v_ver := workspace_supervisor_pnl_open_year(p_year, p_expected_version);
  if v_bad > 0 then raise exception 'WORKSPACE_INVALID: template values'; end if;
  update supervisor_pnl_template set "values" = "values" || p_values, updated_at = now(), updated_by = p_actor where year = p_year returning "values" into v_vals;
  update supervisor_pnl_years set row_version = row_version + 1, updated_at = now(), updated_by = p_actor where year = p_year returning row_version into v_ver;
  return jsonb_build_object('version', v_ver, 'values', v_vals);
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_lock(p_actor uuid, p_year integer, p_expected_version integer, p_snapshot jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_ver integer; v_id uuid;
begin
  if p_actor is null or p_expected_version is null or coalesce(jsonb_typeof(p_snapshot), '') not in ('object', 'array') then raise exception 'WORKSPACE_INVALID: arguments'; end if;
  v_ver := workspace_supervisor_pnl_open_year(p_year, p_expected_version);
  insert into supervisor_pnl_locks(year, action, actor, snapshot) values (p_year, 'lock', p_actor, p_snapshot) returning id into v_id;
  update supervisor_pnl_years set locked = true, locked_at = now(), locked_by = p_actor, row_version = row_version + 1, updated_at = now(), updated_by = p_actor
   where year = p_year returning row_version into v_ver;
  return jsonb_build_object('version', v_ver, 'lock_id', v_id);
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_unlock(p_actor uuid, p_year integer, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_ver integer; v_locked boolean; v_id uuid; v_reason text;
begin
  v_reason := btrim(coalesce(p_reason, ''));
  if p_actor is null or v_reason = '' then raise exception 'WORKSPACE_INVALID: reason required'; end if;
  if p_year is null or p_year < 2000 or p_year > 2100 then raise exception 'WORKSPACE_INVALID: year'; end if;
  select locked into v_locked from supervisor_pnl_years where year = p_year for update;
  if v_locked is distinct from true then raise exception 'WORKSPACE_INVALID: not locked'; end if;
  insert into supervisor_pnl_locks(year, action, reason, actor) values (p_year, 'unlock', v_reason, p_actor) returning id into v_id;
  update supervisor_pnl_years set locked = false, locked_at = null, locked_by = null, row_version = row_version + 1, updated_at = now(), updated_by = p_actor
   where year = p_year returning row_version into v_ver;
  return jsonb_build_object('version', v_ver, 'lock_id', v_id);
end $function$;

CREATE OR REPLACE FUNCTION public.workspace_supervisor_pnl_alias(p_actor uuid, p_alias text, p_store_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_alias text;
begin
  v_alias := btrim(coalesce(p_alias, ''));
  if p_actor is null or length(v_alias) < 1 or length(v_alias) > 50 then raise exception 'WORKSPACE_INVALID: alias'; end if;
  if p_store_id is null then
    delete from supervisor_pnl_store_aliases where alias = v_alias;
    return jsonb_build_object('alias', v_alias, 'store_id', null);
  end if;
  -- 別名是跨年度的全域對照，不受年度鎖定影響（沒有 year 參數）；門市必須存在
  if not exists (select 1 from stores where id = p_store_id) then raise exception 'WORKSPACE_INVALID: store'; end if;
  insert into supervisor_pnl_store_aliases(alias, store_id, created_by) values (v_alias, p_store_id, p_actor)
  on conflict (alias) do update set store_id = excluded.store_id, created_by = excluded.created_by, created_at = now();
  return jsonb_build_object('alias', v_alias, 'store_id', p_store_id);
end $function$;

-- 函式權限：只有 service_role 能呼叫。
DO $grant$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'workspace_supervisor_pnl_open_year(integer,integer)',
    'workspace_supervisor_pnl_sig(jsonb,jsonb,text)',
    'workspace_supervisor_pnl_import_hq(uuid,integer,jsonb,jsonb)',
    'workspace_supervisor_pnl_import_sup(uuid,integer,text,jsonb,jsonb)',
    'workspace_supervisor_pnl_save(uuid,integer,integer,jsonb)',
    'workspace_supervisor_pnl_template(uuid,integer,integer,jsonb)',
    'workspace_supervisor_pnl_lock(uuid,integer,integer,jsonb)',
    'workspace_supervisor_pnl_unlock(uuid,integer,text)',
    'workspace_supervisor_pnl_alias(uuid,text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $grant$;

COMMIT;
