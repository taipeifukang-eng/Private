-- 正式區補丁 163「員工管理名單預覽函式」（2026-12-17 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261217110000_roster_preview.sql（函式本文逐字相同）。規格：docs/vue-workspace/parity-plan/roster-preview-spec.md（第 1～3 題、資料庫函式契約）。
-- 白話：新增 workspace_roster_preview_month(p_actor, p_month, p_store, p_chain)。在子交易裡以 p_dry_run=false 呼叫正式的 workspace_roster_init_month
--   （p_now 傳該月次月 1 號 00:00 台北，所以不受「次月 1 號才開放」限制；p_chain=true 時先以上個月 1 號當 p_now 對全門市跑上個月），
--   把名單、上月名單與相關異動抄進區域變數後丟 RP001 例外，所有寫入（名單、月摘要、調整紀錄、待重新確認、執行紀錄、升遷生效）整筆復原。
--   不修改 workspace_roster_init_month；只授權 service_role（權限在 API 檢查，需 admin 或 employees.roster_preview）。
-- 前置（不符就 RAISE EXCEPTION 中止、不做任何修改）：workspace_roster_init_month 本文（忽略 CR）md5 ＝補丁 144 版 24696fce644e3fac6b30f421343aab78。
-- 注意：重算期間 workspace_roster_recompute 會對 monthly_staff_status、employee_movement_history 上 SHARE ROW EXCLUSIVE 鎖，預覽執行期間異動存檔會稍等（與現有「預覽初始化」相同）；
--   同月份已有人在初始化時回 WORKSPACE_BUSY。
-- 可重複執行（CREATE OR REPLACE）。預檢（唯讀）：163_roster_preview.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE h text;
BEGIN
  IF to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_roster_init_month（補丁 133／144）'; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)');
  IF h <> '24696fce644e3fac6b30f421343aab78' THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_init_month 本文 md5=%，不是補丁 144 版，已中止、未做任何修改', h; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.workspace_roster_preview_month(
 p_actor uuid,p_month text,p_store uuid DEFAULT NULL,p_chain boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 mfirst date; mlast date; prev_first date; prev_ym text; now_chain timestamptz; now_main timestamptz;
 v_init jsonb:=NULL; v_chain jsonb:=NULL; v_rows jsonb:='[]'::jsonb; v_prev jsonb:='[]'::jsonb; v_mov jsonb:='[]'::jsonb; v_codes text[];
 v_stores jsonb;
BEGIN
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF p_store IS NOT NULL AND NOT EXISTS(SELECT 1 FROM stores WHERE id=p_store AND is_active AND store_code<>'0000') THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 mfirst:=(p_month||'-01')::date; mlast:=(mfirst+interval '1 month - 1 day')::date;
 prev_first:=(mfirst-interval '1 month')::date; prev_ym:=to_char(prev_first,'YYYY-MM');
 -- 預覽不受「次月 1 號才開放」限制：p_now 一律傳入該月開放的第一刻（台北時間次月 1 號 00:00）
 now_chain:=mfirst::timestamp AT TIME ZONE 'Asia/Taipei';
 now_main:=(mfirst+interval '1 month')::timestamp AT TIME ZONE 'Asia/Taipei';

 -- 子區塊：真的跑初始化，把結果抄進區域變數（例外復原後變數仍保留），再丟 RP001 讓所有寫入整筆復原
 BEGIN
  IF p_chain THEN
   v_chain:=(workspace_roster_init_month(p_actor,prev_ym,NULL,false,'manual',now_chain))->'summary';
  END IF;
  v_init:=workspace_roster_init_month(p_actor,p_month,p_store,false,'manual',now_main);

  SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',m.store_id,'employee_code',m.employee_code,'employee_name',m.employee_name,'position',m.position,
    'employment_type',m.employment_type,'is_pharmacist',m.is_pharmacist,'monthly_status',m.monthly_status,'work_days',m.work_days,'total_days_in_month',m.total_days_in_month,
    'partial_month_reason',m.partial_month_reason,'partial_month_notes',m.partial_month_notes,'newbie_level',m.newbie_level,'is_acting_manager',m.is_acting_manager,
    'is_dual_position',m.is_dual_position,'start_date',m.start_date,'status',m.status,'is_manually_added',m.is_manually_added) ORDER BY s.store_code,m.employee_code),'[]'::jsonb)
  INTO v_rows FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id
  WHERE m.year_month=p_month AND s.is_active AND s.store_code<>'0000' AND (p_store IS NULL OR m.store_id=p_store);

  SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',m.store_id,'employee_code',m.employee_code,'employee_name',m.employee_name,'position',m.position,
    'employment_type',m.employment_type,'is_pharmacist',m.is_pharmacist,'monthly_status',m.monthly_status,'work_days',m.work_days,'total_days_in_month',m.total_days_in_month,
    'partial_month_reason',m.partial_month_reason,'partial_month_notes',m.partial_month_notes,'newbie_level',m.newbie_level,'is_acting_manager',m.is_acting_manager,
    'is_dual_position',m.is_dual_position,'start_date',m.start_date,'status',m.status,'is_manually_added',m.is_manually_added) ORDER BY s.store_code,m.employee_code),'[]'::jsonb)
  INTO v_prev FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id
  WHERE m.year_month=prev_ym AND m.store_id IN(
    SELECT x.id FROM stores x WHERE x.is_active AND x.store_code<>'0000' AND (p_store IS NULL OR x.id=p_store)
    UNION SELECT x.source_store_id FROM stores x WHERE x.is_active AND x.store_code<>'0000' AND (p_store IS NULL OR x.id=p_store) AND x.source_store_id IS NOT NULL);

  SELECT coalesce(array_agg(DISTINCT upper(btrim(e->>'employee_code'))),ARRAY[]::text[]) INTO v_codes
  FROM jsonb_array_elements(v_rows||v_prev) e WHERE e->>'employee_code' IS NOT NULL;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id',h.id,'employee_code',h.employee_code,'employee_name',h.employee_name,'movement_type',h.movement_type,'movement_date',h.movement_date,
    'store_id',h.store_id,'old_value',h.old_value,'new_value',h.new_value,'created_at',h.created_at) ORDER BY h.movement_date,h.created_at,h.id),'[]'::jsonb)
  INTO v_mov FROM employee_movement_history h
  WHERE h.movement_date BETWEEN prev_first AND mlast AND h.employee_code IS NOT NULL AND upper(btrim(h.employee_code))=ANY(v_codes);

  RAISE EXCEPTION 'roster preview rollback' USING ERRCODE='RP001';
 EXCEPTION
  WHEN SQLSTATE 'RP001' THEN NULL;
 END;

 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'store_code',s.store_code,'store_name',s.store_name,'source_store_id',s.source_store_id) ORDER BY s.store_code),'[]'::jsonb)
 INTO v_stores FROM stores s WHERE s.is_active AND s.store_code<>'0000';

 RETURN jsonb_build_object('month',p_month,'prev_month',prev_ym,'chained',coalesce(p_chain,false),
  'generated_at',to_char(clock_timestamp() AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD HH24:MI:SS'),
  'init',v_init,'chain_summary',v_chain,'rows',v_rows,'prev_rows',v_prev,'movements',v_mov,'stores',v_stores);
END;$$;
REVOKE ALL ON FUNCTION public.workspace_roster_preview_month(uuid,text,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_preview_month(uuid,text,uuid,boolean) TO service_role;

COMMIT;
