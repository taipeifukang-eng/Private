-- M9 正式區補丁 133：全門市一鍵初始化（資料層）。2026-12-11 寫好，**尚未套用到正式區；套用要使用者逐次同意**。規格 docs/vue-workspace/parity-plan/monthly-bulk-init-spec.md 第 2 節。
-- 內容對應 DEV 遷移 supabase/workspace-dev/20261211100000_monthly_bulk_init.sql（含審查後修正：留停不複製、同月 advisory lock、fill 日期下限、新開門市空摘要佔位等），函式本文與 DEV 逐字相同。
-- 2026-12-11 追加：全門市初始化複製上月名單時，「留停日剛好是本月 1 號」的人也不複製（當月沒有上班日、不列名單）；函式本文 md5 = c5136606c8d70e5ac584fc666e1b95ff。
-- 套用順序：133 先、補丁 135（留停 1 號當月不列，改 workspace_roster_recompute）後。本檔前置檢查要求 recompute 還是補丁 80 版，所以 135 不可先套；135 套完後 recompute 為新版，133 的預檢與前置檢查（比對補丁 80 版 md5）會不符。
-- 白話：
--   0) 先清掉 0020 2025-12 FK0842 謝秉睿的重複列（兩列內容完全相同；刪 c57537d0…、保留 63fd1e83…，刪前整列備份到 public._m9_backup_133_dup，並依實際列數更正該月月摘要，摘要先備份到 public._m9_backup_133_dup_summary；使用者 2026-12-11 決定）。
--   1) monthly_staff_status 加唯一索引 monthly_staff_status_store_month_code_type_uk（store_id,year_month,employee_code,employment_type，employee_code 不為空時）：同店同月同員編同僱用型態只能有一列；同人同月正職、兼職各一列（例如 0025 2026-03 FK1006 羅玉涵月中轉兼職）允許。
--   2) 新增 monthly_init_runs 執行紀錄表（RLS：service_role 或有 monthly.status.init_all 權限的人可讀）。
--   3) 新增 workspace_roster_init_month：總部於次月 1 號（台北時間）之後，預覽／一次建立所有門市當月人員名單（建立、補漏人、已送審跳過、新開門市需人工）。
--      留停規則（使用者 2026-12-11 定案）：留停未復職者只列留停起始月，之後不複製。
--   4) 新增 workspace_roster_recompute_month_all：全門市依異動重算（只動草稿）。
--   兩支函式只授權 service_role，權限由 API 端（monthly.status.init_all）檢查。
-- 前置（任一不符就 RAISE EXCEPTION 中止、不做任何修改）：
--   補丁 15／98：workspace_staff_month_locked(uuid,text,text) 本文為已知版本；
--   補丁 30／80：workspace_apply_due_promotions(date)、workspace_roster_apply_store_month(uuid,uuid,text,boolean,boolean,text)、workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text) 簽章、回傳型別與本文 md5 為補丁 80 版；
--   stores.source_store_id、monthly_staff_status.calculated_block 等函式用到的欄位都在；
--   補丁 132：權限碼 monthly.status.init_all 存在且啟用（RLS 政策用得到；請先套 132）；
--   monthly_staff_status 以新鍵 (store_id,year_month,employee_code,employment_type)（含 upper(btrim(employee_code)) 後）沒有重複列（謝秉睿那組待刪的 c57537d0 不算）；有就中止並列出；
--   謝秉睿兩列（63fd1e83…、c57537d0…）都在，且除 id、created_at、updated_at 外內容完全相同（比對 to_jsonb），否則中止、不刪任何資料。
-- 正式區特性：has_permission(uuid,varchar) 不檢查 roles.is_active（只看 user_roles.is_active、permissions.is_active）；本補丁不新增任何授權，不受影響。
-- monthly_store_summary 的 total_chronic_prescription_count 是 generated column，函式 INSERT 不指定它，不受影響。
-- 可重複執行（索引、資料表、政策都是 IF NOT EXISTS／DROP 再建；函式 CREATE OR REPLACE；刪除重複列那一步若備份表已存在且該列已不在就略過）。**會改資料**：只刪 c57537d0… 一列，並在月摘要與實際列數不符時更正 0020 2025-12 的人數；其餘既有資料列不動。
-- 預檢（唯讀）：133_monthly_bulk_init.precheck.readonly.sql。還原：133_monthly_bulk_init.rollback.sql。驗證（唯讀）：133_monthly_bulk_init.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE v text; n integer; lst text;
BEGIN
  -- 1) 依賴函式：簽章、回傳型別、SECURITY DEFINER、本文 md5（忽略 CR）
  IF to_regprocedure('public.workspace_staff_month_locked(uuid,text,text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_staff_month_locked(uuid,text,text)（補丁 15／98）'; END IF;
  IF to_regprocedure('public.workspace_apply_due_promotions(date)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_apply_due_promotions(date)（補丁 30／80）'; END IF;
  IF to_regprocedure('public.workspace_roster_apply_store_month(uuid,uuid,text,boolean,boolean,text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_roster_apply_store_month（補丁 80）'; END IF;
  IF to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_roster_recompute（補丁 80）'; END IF;
  IF to_regprocedure('public.has_permission(uuid,character varying)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 has_permission(uuid,varchar)'; END IF;
  FOR v IN SELECT unnest(ARRAY[
    'public.workspace_staff_month_locked(uuid,text,text)|boolean',
    'public.workspace_apply_due_promotions(date)|jsonb',
    'public.workspace_roster_apply_store_month(uuid,uuid,text,boolean,boolean,text)|jsonb',
    'public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)|jsonb']) LOOP
    IF pg_get_function_result(to_regprocedure(split_part(v,'|',1))) <> split_part(v,'|',2) THEN
      RAISE EXCEPTION '前置檢查失敗：% 回傳型別應為 %，目前為 %', split_part(v,'|',1), split_part(v,'|',2), pg_get_function_result(to_regprocedure(split_part(v,'|',1)));
    END IF;
  END LOOP;
  SELECT md5(replace(prosrc,chr(13),'')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.workspace_staff_month_locked(uuid,text,text)');
  IF v <> '32dc10a746478e18a82cb7187252f6b0' THEN RAISE EXCEPTION '前置檢查失敗：workspace_staff_month_locked 本文不是已知版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.workspace_apply_due_promotions(date)');
  IF v <> 'cb74a5923d6e566c5651e7f151bec358' THEN RAISE EXCEPTION '前置檢查失敗：workspace_apply_due_promotions 本文不是補丁 80 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_apply_store_month(uuid,uuid,text,boolean,boolean,text)');
  IF v <> 'f9d7cc7d897a2c05eafce5debb5445e1' THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_apply_store_month 本文不是補丁 80 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)');
  IF v <> '75a567e4da17618b44c8487dc9530a3d' THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_recompute 本文不是補丁 80 版（目前 md5 = %），已中止、未做任何修改', v; END IF;

  -- 2) 函式用到的資料表與欄位
  SELECT string_agg(t.tbl||'.'||t.col, '、') INTO lst FROM (VALUES
    ('stores','id'),('stores','store_code'),('stores','store_name'),('stores','is_active'),('stores','source_store_id'),
    ('store_employees','store_id'),('store_employees','employee_code'),('store_employees','employee_name'),('store_employees','is_active'),
    ('store_transfer_requests','status'),('store_transfer_requests','from_store_id'),('store_transfer_requests','to_store_id'),('store_transfer_requests','employee_code'),('store_transfer_requests','employee_name'),('store_transfer_requests','effective_date'),('store_transfer_requests','requested_date'),
    ('employee_movement_history','id'),('employee_movement_history','employee_code'),('employee_movement_history','employee_name'),('employee_movement_history','movement_type'),('employee_movement_history','movement_date'),('employee_movement_history','store_id'),('employee_movement_history','old_value'),('employee_movement_history','created_at'),
    ('monthly_store_summary','year_month'),('monthly_store_summary','store_id'),('monthly_store_summary','total_employees'),('monthly_store_summary','confirmed_count'),('monthly_store_summary','store_status'),('monthly_store_summary','updated_at'),
    ('monthly_staff_adjustment_log','store_id'),('monthly_staff_adjustment_log','year_month'),('monthly_staff_adjustment_log','employee_code'),('monthly_staff_adjustment_log','employee_name'),('monthly_staff_adjustment_log','monthly_staff_status_id'),('monthly_staff_adjustment_log','field'),('monthly_staff_adjustment_log','old_value'),('monthly_staff_adjustment_log','new_value'),('monthly_staff_adjustment_log','movement_label'),('monthly_staff_adjustment_log','created_by'),
    ('monthly_staff_status','id'),('monthly_staff_status','year_month'),('monthly_staff_status','store_id'),('monthly_staff_status','user_id'),('monthly_staff_status','employee_code'),('monthly_staff_status','employee_name'),('monthly_staff_status','position'),('monthly_staff_status','employment_type'),('monthly_staff_status','is_pharmacist'),('monthly_staff_status','start_date'),('monthly_staff_status','monthly_status'),('monthly_staff_status','work_days'),('monthly_staff_status','total_days_in_month'),('monthly_staff_status','work_hours'),('monthly_staff_status','is_dual_position'),('monthly_staff_status','has_manager_bonus'),('monthly_staff_status','is_supervisor_rotation'),('monthly_staff_status','is_acting_manager'),('monthly_staff_status','newbie_level'),('monthly_staff_status','partial_month_reason'),('monthly_staff_status','partial_month_days'),('monthly_staff_status','partial_month_notes'),('monthly_staff_status','supervisor_shift_hours'),('monthly_staff_status','supervisor_employee_code'),('monthly_staff_status','supervisor_name'),('monthly_staff_status','supervisor_position'),('monthly_staff_status','extra_tasks'),('monthly_staff_status','is_manually_added'),('monthly_staff_status','status'),('monthly_staff_status','calculated_block'),('monthly_staff_status','created_at')
  ) t(tbl,col) WHERE NOT EXISTS(SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t.tbl AND c.column_name=t.col);
  IF lst IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少欄位 %', lst; END IF;
  -- monthly_store_summary 需有 (year_month,store_id) 唯一約束（函式 ON CONFLICT(year_month,store_id) 用）
  IF NOT EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid='public.monthly_store_summary'::regclass AND i.indisunique AND i.indpred IS NULL AND i.indnatts=2
      AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a WHERE a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey))=ARRAY['store_id','year_month']) THEN
    RAISE EXCEPTION '前置檢查失敗：monthly_store_summary 缺少 (year_month,store_id) 唯一約束';
  END IF;

  -- 3) 補丁 132：權限碼 monthly.status.init_all 存在且啟用
  IF NOT EXISTS(SELECT 1 FROM public.permissions WHERE code='monthly.status.init_all' AND is_active) THEN
    RAISE EXCEPTION '前置檢查失敗：權限碼 monthly.status.init_all 不存在或未啟用，請先套用補丁 132（docs/vue-workspace/parity-plan/m9-sql/132_monthly_init_all_permission.sql）';
  END IF;

  -- 4) 唯一索引前先查重複列（新鍵：門市、月份、員編、僱用型態；完全相同，以及 upper(btrim) 後相同）；有就列出並中止
  --    c57537d0 是下一步（2.0）要刪的謝秉睿重複列，這裡先不算；同人正職＋兼職各一列不算重複
  SELECT count(*), string_agg(x.d, '；') INTO n, lst FROM (
    SELECT s.store_code||' '||m.year_month||' '||m.employee_code||' '||m.employment_type||' ×'||count(*) AS d
    FROM public.monthly_staff_status m JOIN public.stores s ON s.id=m.store_id
    WHERE m.employee_code IS NOT NULL AND m.id<>'c57537d0-368e-40c5-8f4a-b5a765c7e587'::uuid GROUP BY s.store_code,m.year_month,m.employee_code,m.employment_type HAVING count(*)>1 ORDER BY 1 LIMIT 20) x;
  IF n>0 THEN RAISE EXCEPTION '前置檢查失敗：monthly_staff_status 有重複列（門市 月份 員編 僱用型態 ×列數）：%。請先處理再套用，已中止、未做任何修改', lst; END IF;
  SELECT count(*), string_agg(x.d, '；') INTO n, lst FROM (
    SELECT s.store_code||' '||m.year_month||' '||upper(btrim(m.employee_code))||' '||m.employment_type||' ×'||count(*) AS d
    FROM public.monthly_staff_status m JOIN public.stores s ON s.id=m.store_id
    WHERE m.employee_code IS NOT NULL AND m.id<>'c57537d0-368e-40c5-8f4a-b5a765c7e587'::uuid GROUP BY s.store_code,m.year_month,upper(btrim(m.employee_code)),m.employment_type HAVING count(*)>1 ORDER BY 1 LIMIT 20) x;
  IF n>0 THEN RAISE EXCEPTION '前置檢查失敗：monthly_staff_status 有大小寫或空白不同的重複員編：%。請先處理再套用，已中止、未做任何修改', lst; END IF;
END $pre$;

-- 2.0 清掉 0020 2025-12 FK0842 謝秉睿的重複列（c57537d0… 與保留的 63fd1e83… 內容完全相同）
--     守衛：兩列都在、同店（0020）同月（2025-12）同員編（FK0842），且除 id、created_at、updated_at 外 to_jsonb 完全相同，否則中止；
--     流程：整列備份 → 備份月摘要 → 刪 c57537d0 → 月摘要人數／已確認人數與實際列數不符就依實際列數更正。已處理過（備份表在、該列已不在）則略過。
DO $dedup$
DECLARE a public.monthly_staff_status%ROWTYPE; b public.monthly_staff_status%ROWTYPE; sc text; n integer; c integer; sm public.monthly_store_summary%ROWTYPE;
BEGIN
  IF to_regclass('public._m9_backup_133_dup') IS NOT NULL THEN
    IF EXISTS(SELECT 1 FROM public.monthly_staff_status WHERE id='c57537d0-368e-40c5-8f4a-b5a765c7e587'::uuid) THEN
      RAISE EXCEPTION '備份表 _m9_backup_133_dup 已存在但 c57537d0 還在，狀態異常，已中止、未做任何修改';
    END IF;
    RAISE NOTICE '補丁 133：謝秉睿重複列已處理過（備份表已存在、c57537d0 已不在），略過';
  ELSE
    SELECT * INTO a FROM public.monthly_staff_status WHERE id='63fd1e83-76b2-45df-b69c-74a563eed06d'::uuid;
    SELECT * INTO b FROM public.monthly_staff_status WHERE id='c57537d0-368e-40c5-8f4a-b5a765c7e587'::uuid;
    IF a.id IS NULL OR b.id IS NULL THEN RAISE EXCEPTION '謝秉睿重複列守衛失敗：63fd1e83 或 c57537d0 不存在，已中止、未做任何修改'; END IF;
    SELECT store_code INTO sc FROM public.stores WHERE id=a.store_id;
    IF sc<>'0020' OR a.year_month<>'2025-12' OR a.employee_code<>'FK0842' OR b.store_id<>a.store_id OR b.year_month<>a.year_month OR b.employee_code<>a.employee_code THEN
      RAISE EXCEPTION '謝秉睿重複列守衛失敗：兩列不是 0020 2025-12 FK0842，已中止、未做任何修改';
    END IF;
    IF (to_jsonb(a)-'id'-'created_at'-'updated_at') IS DISTINCT FROM (to_jsonb(b)-'id'-'created_at'-'updated_at') THEN
      RAISE EXCEPTION '謝秉睿重複列守衛失敗：兩列內容不完全相同（比對 to_jsonb 去掉 id、created_at、updated_at），已中止、未做任何修改';
    END IF;
    CREATE TABLE public._m9_backup_133_dup AS SELECT * FROM public.monthly_staff_status WHERE id='c57537d0-368e-40c5-8f4a-b5a765c7e587'::uuid;
    CREATE TABLE public._m9_backup_133_dup_summary AS SELECT * FROM public.monthly_store_summary WHERE store_id=a.store_id AND year_month=a.year_month;
    REVOKE ALL ON public._m9_backup_133_dup, public._m9_backup_133_dup_summary FROM anon, authenticated;
    ALTER TABLE public._m9_backup_133_dup ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public._m9_backup_133_dup_summary ENABLE ROW LEVEL SECURITY;
    DELETE FROM public.monthly_staff_status WHERE id='c57537d0-368e-40c5-8f4a-b5a765c7e587'::uuid;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n<>1 THEN RAISE EXCEPTION '刪除謝秉睿重複列失敗（影響 % 列，應為 1），已中止', n; END IF;
    SELECT count(*), count(*) FILTER (WHERE status='confirmed') INTO n, c FROM public.monthly_staff_status WHERE store_id=a.store_id AND year_month=a.year_month;
    SELECT * INTO sm FROM public.monthly_store_summary WHERE store_id=a.store_id AND year_month=a.year_month;
    IF sm.id IS NOT NULL AND (sm.total_employees IS DISTINCT FROM n OR sm.confirmed_count IS DISTINCT FROM c) THEN
      UPDATE public.monthly_store_summary SET total_employees=n, confirmed_count=c WHERE id=sm.id;
    END IF;
  END IF;
END $dedup$;

-- 2.1 唯一索引（含 employment_type：同人同月正職、兼職各一列允許；前置檢查與 2.0 已確認新鍵沒有重複列）
CREATE UNIQUE INDEX IF NOT EXISTS monthly_staff_status_store_month_code_type_uk
 ON public.monthly_staff_status(store_id,year_month,employee_code,employment_type) WHERE employee_code IS NOT NULL;

-- 2.2 執行紀錄
CREATE TABLE IF NOT EXISTS public.monthly_init_runs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor uuid,
 year_month text NOT NULL CHECK (year_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
 mode text NOT NULL CHECK (mode IN ('init','recompute')),
 trigger text NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual','cron')),
 dry_run boolean NOT NULL DEFAULT false,
 started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 result jsonb,
 summary jsonb
);
CREATE INDEX IF NOT EXISTS monthly_init_runs_month_idx ON public.monthly_init_runs(year_month,started_at DESC);
ALTER TABLE public.monthly_init_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_init_runs FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.monthly_init_runs TO service_role;
GRANT SELECT ON public.monthly_init_runs TO authenticated;
DROP POLICY IF EXISTS monthly_init_runs_read ON public.monthly_init_runs;
CREATE POLICY monthly_init_runs_read ON public.monthly_init_runs FOR SELECT TO authenticated
 USING (auth.role()='service_role' OR public.has_permission(auth.uid(),'monthly.status.init_all'));

-- 2.3 全門市初始化
-- 回傳 jsonb：{mode,month,dry_run,trigger,run_id,started_at,finished_at,now_taipei,summary{...},stores[...],inactive_stores[...]}
CREATE OR REPLACE FUNCTION public.workspace_roster_init_month(
 p_actor uuid,p_month text,p_store uuid DEFAULT NULL,p_dry_run boolean DEFAULT true,p_trigger text DEFAULT 'manual',p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 s record; mfirst date; mlast date; dim integer; prev_ym text; unlock_at timestamp;
 started timestamptz:=clock_timestamp(); run_id uuid;
 stores_out jsonb:='[]'::jsonb; inactive_out jsonb:='[]'::jsonb; sr jsonb;
 cls text; base_store uuid; src_kind text; n_exist integer; n_locked boolean; n_prev integer; prev_unconfirmed boolean;
 copied integer; final_cnt integer; applied jsonb; codes text[]; c text; r jsonb; rem jsonb; manual jsonb; missing jsonb; skip_reason text;
 sm_total integer:=0; n_create integer:=0; n_fill integer:=0; n_skip integer:=0; n_manual integer:=0; n_err integer:=0; rows_new integer:=0; rem_total integer:=0;
 created_n integer; filled_n integer; warn jsonb:='[]'::jsonb; promo jsonb:=NULL; placeholder boolean;
BEGIN
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF p_trigger NOT IN('manual','cron') THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 mfirst:=(p_month||'-01')::date; mlast:=(mfirst+interval '1 month - 1 day')::date; dim:=extract(day FROM mlast);
 prev_ym:=to_char(mfirst-interval '1 month','YYYY-MM');
 -- 時間檢查：台北時間必須到 M+1 月 1 號（含）以後
 unlock_at:=(mfirst+interval '1 month')::timestamp;
 IF (p_now AT TIME ZONE 'Asia/Taipei')<unlock_at THEN RAISE EXCEPTION 'WORKSPACE_TOO_EARLY'; END IF;
 IF p_store IS NOT NULL AND NOT EXISTS(SELECT 1 FROM stores WHERE id=p_store) THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 -- 同月份同時只能有一個人執行（初始化與重算共用同一把鎖，交易結束自動釋放）
 IF NOT pg_try_advisory_xact_lock(hashtext('monthly_init:'||p_month)) THEN RAISE EXCEPTION 'WORKSPACE_BUSY'; END IF;

 -- 前置：讓已生效的升遷都入歷史（會寫資料，預覽模式不執行）
 IF NOT p_dry_run THEN
  BEGIN promo:=workspace_apply_due_promotions((now() AT TIME ZONE 'Asia/Taipei')::date); -- 用真實今天；p_now 只給時間檢查用（測試注入未來時間時不會把還沒到期的升遷提前生效）
  EXCEPTION WHEN OTHERS THEN warn:=warn||to_jsonb('升遷生效前置處理失敗：'||SQLERRM); END;
 END IF;

 FOR s IN SELECT id,store_code,store_name,source_store_id FROM stores
   WHERE is_active AND store_code<>'0000' AND (p_store IS NULL OR id=p_store) ORDER BY store_code LOOP
  sr:=NULL;
  BEGIN
   cls:=NULL;placeholder:=false;base_store:=s.id;src_kind:=NULL;manual:='[]'::jsonb;missing:='[]'::jsonb;skip_reason:=NULL;copied:=0;created_n:=0;filled_n:=0;applied:=NULL;
   SELECT count(*),bool_or(workspace_staff_month_locked(s.id,p_month,m.status)) INTO n_exist,n_locked FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month;
   n_locked:=coalesce(n_locked,false) OR workspace_staff_month_locked(s.id,p_month,NULL);
   -- 來源名單：本店上月；沒有就看搬遷來源門市
   SELECT count(*) INTO n_prev FROM monthly_staff_status WHERE store_id=s.id AND year_month=prev_ym;
   IF n_prev>0 THEN src_kind:='prev_month';
   ELSIF s.source_store_id IS NOT NULL THEN
    SELECT count(*) INTO n_prev FROM monthly_staff_status WHERE store_id=s.source_store_id AND year_month=prev_ym;
    IF n_prev>0 THEN base_store:=s.source_store_id;src_kind:='source_store'; END IF;
   END IF;
   prev_unconfirmed:=n_prev>0 AND (EXISTS(SELECT 1 FROM monthly_staff_status WHERE store_id=base_store AND year_month=prev_ym AND status<>'confirmed')
     OR NOT EXISTS(SELECT 1 FROM monthly_store_summary WHERE store_id=base_store AND year_month=prev_ym AND store_status='confirmed'));
   cls:=CASE WHEN n_locked THEN 'skip_locked' WHEN n_exist>0 THEN 'fill' WHEN n_prev>0 THEN 'create' ELSE 'manual' END;

   DROP TABLE IF EXISTS pg_temp.wi_cand;
   CREATE TEMP TABLE wi_cand ON COMMIT DROP AS
   SELECT DISTINCT ON (upper(btrim(p.employee_code))) p.* FROM monthly_staff_status p
   WHERE p.store_id=base_store AND p.year_month=prev_ym AND p.employee_code IS NOT NULL AND n_prev>0
    AND p.monthly_status NOT IN('resigned','transferred_out','leave_of_absence')
    AND NOT coalesce((SELECT h.movement_type IN('resignation','leave_without_pay') FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=upper(btrim(p.employee_code))
      AND h.movement_type IN('resignation','leave_without_pay','onboarding','return_to_work') AND (h.movement_date<mfirst OR (h.movement_type='leave_without_pay' AND h.movement_date=mfirst)) ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1),false)
    AND NOT coalesce((SELECT h.store_id IS NOT NULL AND h.store_id NOT IN(s.id,base_store) FROM employee_movement_history h WHERE upper(btrim(h.employee_code))=upper(btrim(p.employee_code))
      AND h.movement_type='store_transfer' AND h.movement_date<mfirst ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1),false)
    AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(p.employee_code)))
   ORDER BY upper(btrim(p.employee_code)),p.created_at,p.id;

   IF cls='skip_locked' THEN
    skip_reason:=CASE WHEN EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.status IN('submitted','confirmed')) THEN '本月名單已送審或已確認' ELSE '本月門市已送審或已確認' END;
    SELECT coalesce(jsonb_agg(jsonb_build_object('code',x.code,'name',x.name) ORDER BY x.code),'[]'::jsonb) INTO missing FROM (
      SELECT employee_code code,employee_name name FROM wi_cand
      UNION SELECT h.employee_code,h.employee_name FROM employee_movement_history h
       WHERE h.movement_date BETWEEN (mfirst-interval '1 month') AND mlast AND h.employee_code IS NOT NULL
        AND ((h.movement_type IN('onboarding','return_to_work') AND h.store_id=s.id) OR (h.movement_type='store_transfer' AND h.store_id=s.id))
        AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(h.employee_code)))) x;
    SELECT count(*) INTO final_cnt FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month;
   ELSE
    -- 本月已有列的員編（fill 要排除掉：只補漏掉的人）
    IF cls IN('create','fill') THEN
     WITH ins AS (
      INSERT INTO monthly_staff_status(year_month,store_id,user_id,employee_code,employee_name,position,employment_type,is_pharmacist,start_date,monthly_status,work_days,total_days_in_month,work_hours,
        is_dual_position,has_manager_bonus,is_supervisor_rotation,is_acting_manager,newbie_level,partial_month_reason,partial_month_days,partial_month_notes,supervisor_shift_hours,
        supervisor_employee_code,supervisor_name,supervisor_position,extra_tasks,is_manually_added,status)
      SELECT p_month,s.id,p.user_id,p.employee_code,p.employee_name,p.position,p.employment_type,p.is_pharmacist,p.start_date,'full_month',
        CASE WHEN p.employment_type='full_time' THEN dim END,dim,
        CASE WHEN p.employment_type='part_time' OR p.calculated_block=4 THEN 0 ELSE p.work_hours END,
        p.is_dual_position,p.has_manager_bonus,p.is_supervisor_rotation,coalesce(p.is_acting_manager,false),p.newbie_level,NULL,NULL,NULL,
        CASE WHEN p.is_supervisor_rotation OR p.calculated_block=4 THEN 0 ELSE p.supervisor_shift_hours END,
        p.supervisor_employee_code,p.supervisor_name,p.supervisor_position,p.extra_tasks,coalesce(p.is_manually_added,false),'draft'
      FROM wi_cand p
      ON CONFLICT DO NOTHING
      RETURNING id,employee_code,employee_name),
     lg AS (INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_label,created_by)
      SELECT s.id,p_month,i.employee_code,i.employee_name,i.id,'roster_row','未列名冊','已列入名冊（沿用上月）','全門市初始化',p_actor FROM ins i RETURNING 1)
     SELECT count(*) INTO copied FROM ins;
    END IF;
    -- 套用本月異動
    -- 新開門市（manual）本月沒有任何列也沒有月摘要，workspace_roster_recompute 找不到「這家店這個月已初始化」就不會建列；
    -- 先放一筆空的月摘要當佔位，套完異動後若仍沒有任何列就把佔位刪掉。
    IF cls='manual' AND NOT EXISTS(SELECT 1 FROM monthly_store_summary WHERE store_id=s.id AND year_month=p_month) THEN
     INSERT INTO monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status) VALUES(p_month,s.id,0,0,'pending') ON CONFLICT(year_month,store_id) DO NOTHING;
     placeholder:=true;
    END IF;
    IF cls IN('create','manual') THEN
     applied:=workspace_roster_apply_store_month(p_actor,s.id,p_month,true,false,'全門市初始化');
    ELSE
     -- fill：只對「剛補進來」與「依異動應有卻沒有列」的員編重算，既有列不動
     SELECT coalesce(array_agg(DISTINCT x.code),ARRAY[]::text[]) INTO codes FROM (
      SELECT employee_code code FROM wi_cand
      UNION SELECT h.employee_code FROM employee_movement_history h
       WHERE h.movement_date BETWEEN (mfirst-interval '1 month') AND mlast AND (h.store_id=s.id OR (h.movement_type='store_transfer' AND h.old_value=s.store_name))
        AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(h.employee_code)) AND NOT EXISTS(SELECT 1 FROM wi_cand w WHERE w.employee_code=e.employee_code))
     ) x WHERE x.code IS NOT NULL;
     applied:=jsonb_build_object('updated',0,'created',0,'removed',0,'recheck',0,'adjusted',0,'employees',0);
     FOREACH c IN ARRAY codes LOOP
      r:=workspace_roster_recompute(p_actor,c,p_month,p_month,s.id,true,false,'recompute',NULL,'全門市初始化');
      applied:=jsonb_build_object('updated',(applied->>'updated')::int+(r->>'updated')::int,'created',(applied->>'created')::int+(r->>'created')::int,
        'removed',(applied->>'removed')::int+(r->>'removed')::int,'recheck',(applied->>'recheck')::int+(r->>'recheck')::int,
        'adjusted',(applied->>'adjusted')::int+(r->>'adjusted')::int,'employees',(applied->>'employees')::int+1);
     END LOOP;
    END IF;
    SELECT count(*) INTO final_cnt FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month;
    IF cls='create' THEN created_n:=final_cnt; ELSIF cls='fill' THEN filled_n:=greatest(final_cnt-n_exist,0); ELSE created_n:=final_cnt; END IF;
    IF final_cnt=0 AND placeholder THEN
     DELETE FROM monthly_store_summary WHERE store_id=s.id AND year_month=p_month AND total_employees=0 AND store_status='pending';
    END IF;
    IF final_cnt>0 THEN
     INSERT INTO monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status)
     VALUES(p_month,s.id,final_cnt,0,'pending')
     ON CONFLICT(year_month,store_id) DO UPDATE SET total_employees=EXCLUDED.total_employees,updated_at=now();
    END IF;
    IF cls='manual' OR (cls='fill' AND n_prev=0) THEN
     -- 需人工：主檔在這家店在職、但本月名單沒有的人
     SELECT coalesce(jsonb_agg(jsonb_build_object('code',e.employee_code,'name',e.employee_name,'note','新開門市或上月無名單，請人工確認是否列入本月名單') ORDER BY e.employee_code),'[]'::jsonb) INTO manual
     FROM store_employees e WHERE e.store_id=s.id AND e.is_active
      AND NOT EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND upper(btrim(m.employee_code))=upper(btrim(e.employee_code)));
    END IF;
   END IF;

   -- 提醒清單（依結果名單與異動資料；唯讀）
   rem:=jsonb_build_object(
    'pending_transfers',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',t.employee_code,'name',t.employee_name,'effective_date',coalesce(t.effective_date,t.requested_date),'direction',CASE WHEN t.from_store_id=s.id THEN 'out' ELSE 'in' END)),'[]'::jsonb)
      FROM store_transfer_requests t WHERE t.status='pending' AND (t.from_store_id=s.id OR t.to_store_id=s.id)),
    'dual_conflict',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name,'note',
        CASE WHEN o.n>1 THEN '同月在多家門市有列（卡班）' ELSE '標示雙職' END)),'[]'::jsonb)
      FROM monthly_staff_status m LEFT JOIN LATERAL(SELECT count(DISTINCT x.store_id) n FROM monthly_staff_status x WHERE x.year_month=p_month AND x.employee_code=m.employee_code) o ON true
      WHERE m.store_id=s.id AND m.year_month=p_month AND (m.is_dual_position OR o.n>1)),
    'acting_and_manager',(SELECT CASE WHEN EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.position='店長' AND m.monthly_status NOT IN('resigned','transferred_out','leave_of_absence'))
        AND EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.is_acting_manager AND m.monthly_status NOT IN('resigned','transferred_out','leave_of_absence'))
       THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name,'note',CASE WHEN m.is_acting_manager THEN '代理店長' ELSE '店長' END)),'[]'::jsonb)
         FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND (m.position='店長' OR m.is_acting_manager) AND m.monthly_status NOT IN('resigned','transferred_out','leave_of_absence'))
       ELSE '[]'::jsonb END),
    'pharmacist_mismatch',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name,'note','職位「'||m.position||'」與藥師標記'||CASE WHEN m.is_pharmacist THEN '（是藥師）' ELSE '（非藥師）' END||'不一致')),'[]'::jsonb)
      FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND ((m.position LIKE '%藥師%' AND NOT coalesce(m.is_pharmacist,false)) OR (m.position='兼職助理' AND m.is_pharmacist))),
    'manually_added',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.employee_code,'name',m.employee_name)),'[]'::jsonb)
      FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.is_manually_added),
    'on_leave',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',x.code,'name',x.name,'note',x.note)),'[]'::jsonb) FROM (
      SELECT m.employee_code code,m.employee_name name,'本月名單為留停' note FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.monthly_status='leave_of_absence'
      UNION SELECT p.employee_code,p.employee_name,'上月為留停' FROM monthly_staff_status p WHERE p.store_id=base_store AND p.year_month=prev_ym AND p.monthly_status='leave_of_absence'
       AND NOT EXISTS(SELECT 1 FROM monthly_staff_status m WHERE m.store_id=s.id AND m.year_month=p_month AND m.employee_code=p.employee_code AND m.monthly_status='leave_of_absence')) x));
   sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class',cls,'source',src_kind,'source_store_id',CASE WHEN src_kind='source_store' THEN base_store END,
     'based_on_unconfirmed_prev',coalesce(prev_unconfirmed,false),'existing_rows',n_exist,'copied',copied,'final_rows',final_cnt,'created',created_n,'filled',filled_n,
     'skip_reason',skip_reason,'missing',missing,'manual',manual,'apply',applied,'reminders',rem,'error',NULL);
   IF p_dry_run THEN RAISE EXCEPTION 'dry run rollback' USING ERRCODE='DR001'; END IF;
  EXCEPTION
   WHEN SQLSTATE 'DR001' THEN NULL;
   WHEN OTHERS THEN
    sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class','error','error',SQLERRM);
  END;
  stores_out:=stores_out||sr;
 END LOOP;

 -- 停用門市本月仍有離職或調出：只列報告
 SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',st.id,'store_code',st.store_code,'store_name',st.store_name,'movements',x.mv)),'[]'::jsonb) INTO inactive_out
 FROM stores st JOIN LATERAL(SELECT jsonb_agg(jsonb_build_object('code',h.employee_code,'name',h.employee_name,'type',h.movement_type,'date',h.movement_date)) mv
   FROM employee_movement_history h WHERE h.movement_date BETWEEN mfirst AND mlast
    AND ((h.movement_type='resignation' AND h.store_id=st.id) OR (h.movement_type='store_transfer' AND h.old_value=st.store_name))) x ON x.mv IS NOT NULL
 WHERE NOT st.is_active AND st.store_code<>'0000' AND (p_store IS NULL OR st.id=p_store);

 SELECT count(*) FILTER(WHERE e->>'class'='create'),count(*) FILTER(WHERE e->>'class'='fill'),count(*) FILTER(WHERE e->>'class'='skip_locked'),
  count(*) FILTER(WHERE e->>'class'='manual'),count(*) FILTER(WHERE e->>'class'='error'),
  coalesce(sum((e->>'created')::int),0),coalesce(sum((e->>'filled')::int),0),count(*),
  coalesce(sum((SELECT sum(jsonb_array_length(v)) FROM jsonb_each(e->'reminders') k(key,v) WHERE jsonb_typeof(v)='array')),0)
 INTO n_create,n_fill,n_skip,n_manual,n_err,rows_new,sm_total,created_n,rem_total
 FROM jsonb_array_elements(stores_out) e;
 -- 上面為了一次聚合借用變數：rows_new=新建列數、sm_total=補人列數、created_n=門市數
 r:=jsonb_build_object('mode','init','month',p_month,'dry_run',p_dry_run,'trigger',p_trigger,'run_id',NULL,'started_at',started,'finished_at',clock_timestamp(),
  'now_taipei',to_char(p_now AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD HH24:MI:SS'),
  'summary',jsonb_build_object('stores_total',created_n,'create',n_create,'fill',n_fill,'skip_locked',n_skip,'manual',n_manual,'errors',n_err,
    'rows_created',rows_new,'rows_filled',sm_total,'reminders_total',rem_total,'warnings',warn,'promotions',promo),
  'stores',stores_out,'inactive_stores',inactive_out);
 IF NOT p_dry_run THEN
  INSERT INTO monthly_init_runs(actor,year_month,mode,trigger,dry_run,started_at,finished_at,result,summary)
  VALUES(p_actor,p_month,'init',p_trigger,false,started,clock_timestamp(),r,r->'summary') RETURNING id INTO run_id;
  r:=jsonb_set(r,'{run_id}',to_jsonb(run_id));
 END IF;
 RETURN r;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) TO service_role;

-- 2.4 全門市依異動重算（只動草稿；已送審／已確認的列照 workspace_roster_recompute 規則只記「需重新確認」）
-- 回傳 jsonb：{mode,month,dry_run,run_id,summary{stores_total,recomputed,no_roster,errors,updated,created,removed,recheck,adjusted},stores[{store_id,store_code,store_name,class,locked,result,error}]}
CREATE OR REPLACE FUNCTION public.workspace_roster_recompute_month_all(p_actor uuid,p_month text,p_dry_run boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s record; started timestamptz:=clock_timestamp(); run_id uuid; stores_out jsonb:='[]'::jsonb; sr jsonb; res jsonb; has_rows boolean; locked boolean; r jsonb;
 t_ok integer:=0; t_none integer:=0; t_err integer:=0; u integer:=0; c integer:=0; d integer:=0; k integer:=0; a integer:=0;
BEGIN
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('monthly_init:'||p_month)) THEN RAISE EXCEPTION 'WORKSPACE_BUSY'; END IF;
 FOR s IN SELECT id,store_code,store_name FROM stores WHERE is_active AND store_code<>'0000' ORDER BY store_code LOOP
  sr:=NULL;
  BEGIN
   SELECT EXISTS(SELECT 1 FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month) INTO has_rows;
   locked:=workspace_staff_month_locked(s.id,p_month,NULL) OR EXISTS(SELECT 1 FROM monthly_staff_status WHERE store_id=s.id AND year_month=p_month AND status IN('submitted','confirmed'));
   IF NOT has_rows THEN
    sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class','no_roster','locked',false,'result',NULL,'error',NULL);
   ELSE
    res:=workspace_roster_apply_store_month(p_actor,s.id,p_month,true,false,'全門市依異動重算');
    sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class',CASE WHEN locked THEN 'recomputed_locked' ELSE 'recomputed' END,'locked',locked,'result',res,'error',NULL);
   END IF;
   IF p_dry_run THEN RAISE EXCEPTION 'dry run rollback' USING ERRCODE='DR001'; END IF;
  EXCEPTION
   WHEN SQLSTATE 'DR001' THEN NULL;
   WHEN OTHERS THEN sr:=jsonb_build_object('store_id',s.id,'store_code',s.store_code,'store_name',s.store_name,'class','error','locked',NULL,'result',NULL,'error',SQLERRM);
  END;
  stores_out:=stores_out||sr;
  IF sr->>'class' IN('recomputed','recomputed_locked') THEN
   t_ok:=t_ok+1;u:=u+(sr#>>'{result,updated}')::int;c:=c+(sr#>>'{result,created}')::int;d:=d+(sr#>>'{result,removed}')::int;k:=k+(sr#>>'{result,recheck}')::int;a:=a+(sr#>>'{result,adjusted}')::int;
  ELSIF sr->>'class'='no_roster' THEN t_none:=t_none+1; ELSE t_err:=t_err+1; END IF;
 END LOOP;
 r:=jsonb_build_object('mode','recompute','month',p_month,'dry_run',p_dry_run,'trigger','manual','run_id',NULL,'started_at',started,'finished_at',clock_timestamp(),
  'summary',jsonb_build_object('stores_total',jsonb_array_length(stores_out),'recomputed',t_ok,'no_roster',t_none,'errors',t_err,'updated',u,'created',c,'removed',d,'recheck',k,'adjusted',a),
  'stores',stores_out);
 IF NOT p_dry_run THEN
  INSERT INTO monthly_init_runs(actor,year_month,mode,trigger,dry_run,started_at,finished_at,result,summary)
  VALUES(p_actor,p_month,'recompute','manual',false,started,clock_timestamp(),r,r->'summary') RETURNING id INTO run_id;
  r:=jsonb_set(r,'{run_id}',to_jsonb(run_id));
 END IF;
 RETURN r;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_roster_recompute_month_all(uuid,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_recompute_month_all(uuid,text,boolean) TO service_role;

COMMIT;
