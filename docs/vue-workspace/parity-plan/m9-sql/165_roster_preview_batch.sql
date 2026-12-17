-- 正式區補丁 165「員工管理名單預覽分批函式」（2026-12-18 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261218100000_roster_preview_batch.sql（函式本文逐字相同）。規格：docs/vue-workspace/parity-plan/roster-preview-spec.md。
-- 為什麼：補丁 163 的 workspace_roster_preview_month 一次跑完全部門市，正式區 authenticator 的 statement_timeout 是 8 秒，
--   全門市單月要 10.1 秒會被中斷；兩個月模式（p_chain）更把兩輪全門市塞進同一筆交易，鎖表空間被用光（out of shared memory）。
--   這支新函式一次只做「一小批門市」，由前端分批呼叫、再合併（每批都是獨立交易，鎖與時間都不累積）。
-- 白話：新增 workspace_roster_preview_batch(p_actor, p_month, p_stores, p_seed, p_full_rows)。在子交易裡
--   （1）若有 p_seed（上個月模擬出來的名單列），以「門市＋員編」為單位，只插該店上個月原本沒有的那個人，並對原本沒有月摘要的門市補 pending 月摘要（比照初始化）；
--   （2）依 p_stores 順序逐店呼叫 workspace_roster_init_month(p_dry_run=false，p_now＝該月次月 1 號 00:00 台北)；
--   （3）把名單、上月名單、相關異動抄進區域變數後丟 RP001 例外，所有寫入整筆復原。
--   p_full_rows=true 時另回這批門市本月完整列（給下一階段當 p_seed）。
--   不修改 workspace_roster_init_month，也不修改補丁 163 的函式（163 仍保留，給整批一次做的用法）；只授權 service_role（權限在 API 檢查）。
-- 種子列與 full_rows 的欄位：排除 generated／identity、id、交通費兩欄（164 觸發器依暫存自動補回）。錯誤碼：WORKSPACE_INVALID:MONTH／:STORES／:SEED 分別是月份、門市數、種子格式不正確。
-- 前置（不符就 RAISE EXCEPTION 中止、不做任何修改）：workspace_roster_init_month 本文（忽略 CR）md5 ＝補丁 144 版 24696fce644e3fac6b30f421343aab78。
-- 一批最多 12 家門市（每家都要在職、非 0000）。
-- 可重複執行（CREATE OR REPLACE）。預檢（唯讀）：165_roster_preview_batch.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE h text;
BEGIN
  IF to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_roster_init_month（補丁 133／144）'; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)');
  IF h <> '24696fce644e3fac6b30f421343aab78' THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_init_month 本文 md5=%，不是補丁 144 版，已中止、未做任何修改', h; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.workspace_roster_preview_batch(
 p_actor uuid,p_month text,p_stores uuid[],p_seed jsonb DEFAULT NULL,p_full_rows boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 mfirst date; mlast date; prev_first date; prev_ym text; now_main timestamptz;
 v_ids uuid[]; v_id uuid; v_cols text; v_excl text[]; v_seeded integer:=0;
 v_init jsonb:='[]'::jsonb; v_one jsonb; v_rows jsonb:='[]'::jsonb; v_prev jsonb:='[]'::jsonb; v_mov jsonb:='[]'::jsonb; v_full jsonb:=NULL;
 v_pre jsonb:='[]'::jsonb; v_xs jsonb:='{}'::jsonb; v_codes text[]; v_stores jsonb;
BEGIN
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID:MONTH'; END IF;
 IF p_stores IS NULL OR cardinality(p_stores)<1 OR cardinality(p_stores)>12 OR array_position(p_stores,NULL::uuid) IS NOT NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID:STORES'; END IF;
 -- 去重並保留傳入順序
 SELECT array_agg(u.id ORDER BY u.ord) INTO v_ids FROM (SELECT id,min(ord) ord FROM unnest(p_stores) WITH ORDINALITY AS t(id,ord) GROUP BY id) u;
 IF (SELECT count(*) FROM stores WHERE id=ANY(v_ids) AND is_active AND store_code<>'0000')<>cardinality(v_ids) THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 IF p_seed IS NOT NULL AND (jsonb_typeof(p_seed)<>'array') THEN RAISE EXCEPTION 'WORKSPACE_INVALID:SEED'; END IF;
 mfirst:=(p_month||'-01')::date; mlast:=(mfirst+interval '1 month - 1 day')::date;
 prev_first:=(mfirst-interval '1 month')::date; prev_ym:=to_char(prev_first,'YYYY-MM');
 -- 預覽不受「次月 1 號才開放」限制：p_now 傳該月開放的第一刻（台北時間次月 1 號 00:00）
 now_main:=(mfirst+interval '1 month')::timestamp AT TIME ZONE 'Asia/Taipei';
 -- 種子列只接受「上個月」的名單列
 IF p_seed IS NOT NULL AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_seed) e WHERE jsonb_typeof(e)<>'object' OR e->>'year_month' IS DISTINCT FROM prev_ym) THEN RAISE EXCEPTION 'WORKSPACE_INVALID:SEED'; END IF;
 -- 種子列實際插入的欄位：排除自動算出的欄位（generated／identity）、id，以及交通費兩欄（164 的觸發器在插入時會依暫存自動補回，與初始化建列時相同）；full_rows 輸出的欄位與此相同
 SELECT string_agg(quote_ident(column_name),',' ORDER BY ordinal_position) FILTER(WHERE is_generated='NEVER' AND is_identity='NO' AND column_name NOT IN('id','monthly_transport_expense','transport_expense_notes')),
        array_agg(column_name::text) FILTER(WHERE NOT(is_generated='NEVER' AND is_identity='NO' AND column_name NOT IN('id','monthly_transport_expense','transport_expense_notes')))
 INTO v_cols,v_excl FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status';
 v_excl:=coalesce(v_excl,ARRAY[]::text[])||ARRAY['id','monthly_transport_expense','transport_expense_notes'];

 -- 子區塊：真的跑初始化，把結果抄進區域變數（例外復原後變數仍保留），再丟 RP001 讓所有寫入整筆復原
 BEGIN
  IF p_seed IS NOT NULL AND jsonb_array_length(p_seed)>0 THEN
   -- 以「門市＋員編（upper/btrim）」為單位：該店上個月原本沒有這個人的列才插（上月已部分初始化的門市，補人補進來的列也要帶進去）；月摘要只補原本沒有摘要的門市（pending）
   EXECUTE format('WITH ins AS (INSERT INTO monthly_staff_status(%1$s) SELECT %1$s FROM jsonb_populate_recordset(NULL::monthly_staff_status,$1) r
     WHERE r.year_month=$2 AND r.store_id IN(SELECT x.id FROM stores x WHERE x.is_active AND x.store_code<>''0000'')
      AND NOT EXISTS(SELECT 1 FROM monthly_staff_status o WHERE o.store_id=r.store_id AND o.year_month=$2 AND upper(btrim(o.employee_code))=upper(btrim(r.employee_code))) RETURNING store_id),
     sm AS (INSERT INTO monthly_store_summary(year_month,store_id,total_employees,confirmed_count,store_status)
      SELECT $2,i.store_id,count(*),0,''pending'' FROM ins i GROUP BY i.store_id ON CONFLICT(year_month,store_id) DO NOTHING RETURNING 1)
     SELECT count(*) FROM ins',v_cols) INTO v_seeded USING p_seed,prev_ym;
  END IF;

  -- 本月在這批門市本來就有的列（跨批提醒要分辨「原本就有」與「這次初始化新建」）
  SELECT coalesce(jsonb_agg(jsonb_build_array(m.store_id,m.employee_code) ORDER BY m.store_id,m.employee_code),'[]'::jsonb) INTO v_pre
  FROM monthly_staff_status m WHERE m.year_month=p_month AND m.store_id=ANY(v_ids) AND m.employee_code IS NOT NULL;

  FOREACH v_id IN ARRAY v_ids LOOP
   v_one:=workspace_roster_init_month(p_actor,p_month,v_id,false,'manual',now_main);
   v_init:=v_init||coalesce(v_one->'stores','[]'::jsonb);
  END LOOP;

  SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',m.store_id,'employee_code',m.employee_code,'employee_name',m.employee_name,'position',m.position,
    'employment_type',m.employment_type,'is_pharmacist',m.is_pharmacist,'monthly_status',m.monthly_status,'work_days',m.work_days,'total_days_in_month',m.total_days_in_month,
    'partial_month_reason',m.partial_month_reason,'partial_month_notes',m.partial_month_notes,'newbie_level',m.newbie_level,'is_acting_manager',m.is_acting_manager,
    'is_dual_position',m.is_dual_position,'start_date',m.start_date,'status',m.status,'is_manually_added',m.is_manually_added) ORDER BY s.store_code,m.employee_code),'[]'::jsonb)
  INTO v_rows FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id
  WHERE m.year_month=p_month AND m.store_id=ANY(v_ids);

  IF p_full_rows THEN
   SELECT coalesce(jsonb_agg(to_jsonb(m)-v_excl ORDER BY s.store_code,m.employee_code,m.id),'[]'::jsonb) INTO v_full
   FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id WHERE m.year_month=p_month AND m.store_id=ANY(v_ids);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',m.store_id,'employee_code',m.employee_code,'employee_name',m.employee_name,'position',m.position,
    'employment_type',m.employment_type,'is_pharmacist',m.is_pharmacist,'monthly_status',m.monthly_status,'work_days',m.work_days,'total_days_in_month',m.total_days_in_month,
    'partial_month_reason',m.partial_month_reason,'partial_month_notes',m.partial_month_notes,'newbie_level',m.newbie_level,'is_acting_manager',m.is_acting_manager,
    'is_dual_position',m.is_dual_position,'start_date',m.start_date,'status',m.status,'is_manually_added',m.is_manually_added) ORDER BY s.store_code,m.employee_code),'[]'::jsonb)
  INTO v_prev FROM monthly_staff_status m JOIN stores s ON s.id=m.store_id
  WHERE m.year_month=prev_ym AND m.store_id IN(
    SELECT x.id FROM stores x WHERE x.id=ANY(v_ids)
    UNION SELECT x.source_store_id FROM stores x WHERE x.id=ANY(v_ids) AND x.source_store_id IS NOT NULL);

  -- 跨店支援兩店天數相同的提醒要看「全門市」上月跨店支援列數：回報這批員編在上月有幾家門市是跨店支援（只列大於 1 的）
  SELECT coalesce(jsonb_object_agg(q.code,q.n),'{}'::jsonb) INTO v_xs FROM (
   SELECT x.employee_code code,count(DISTINCT x.store_id) n FROM monthly_staff_status x
   WHERE x.year_month=prev_ym AND x.monthly_status='cross_store_support'
    AND x.employee_code IN(SELECT y.employee_code FROM monthly_staff_status y WHERE y.year_month=p_month AND y.store_id=ANY(v_ids))
   GROUP BY x.employee_code HAVING count(DISTINCT x.store_id)>1) q;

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
 INTO v_stores FROM stores s WHERE s.id=ANY(v_ids);

 RETURN jsonb_build_object('month',p_month,'prev_month',prev_ym,'seeded_rows',v_seeded,
  'generated_at',to_char(clock_timestamp() AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD HH24:MI:SS'),
  'init',jsonb_build_object('stores',v_init),'rows',v_rows,'prev_rows',v_prev,'movements',v_mov,'stores',v_stores,
  'pre_existing',v_pre,'xs_prev',v_xs)||CASE WHEN p_full_rows THEN jsonb_build_object('full_rows',v_full) ELSE '{}'::jsonb END;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean) TO service_role;

COMMIT;
