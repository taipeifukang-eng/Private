-- M9 正式區補丁 143：雙店長人員異動的資料模型與函式（2026-12-11 寫好，**尚未套用到正式區；套用要使用者逐次同意**）。
-- 規格：docs/vue-workspace/parity-plan/monthly-status-rules-spec.md 第 5、6 節（D1～D9、X4、X5、X9）；技術設計：monthly-status-rules-design.md C1、C2。
-- 對應 DEV 遷移：supabase/workspace-dev/20261212110000_dual_store_movement.sql（函式本文逐字相同）。
-- 內容：
--   1) 新表 employee_dual_store_assignments（一段雙店長期間）、employee_dual_store_assignment_stores（該段的門市與角色 manager／acting_manager）；同一人同時只能有一段進行中（部分唯一索引）；RLS 啟用，只授 service_role。
--   2) employee_movement_history 新增 dual_assignment_id；valid_movement_type 加 dual_store_assign、dual_store_end（原 8 種不變）。
--   3) 唯讀函式 workspace_dual_info／workspace_dual_state／workspace_dual_role（名單函式用）、workspace_dual_active_on（X5 判斷某日是否在雙店長期間）、workspace_dual_status（畫面用）。
--   4) workspace_dual_store_save（擔任／取消，單交易、重送冪等、每店一筆歷史列、呼叫 workspace_roster_recompute）、workspace_dual_store_void（X4：只能作廢該員最新一筆雙店長異動，作廢後重算）。
--   5) 整支替換 workspace_movement_update／workspace_movement_delete：雙店長異動不算進「最新一筆」、不阻擋同員其他異動的編輯與刪除（X9）；雙店長列本身不可直接改刪（WORKSPACE_DUAL_MOVEMENT，請用作廢）。
-- 前置（不符就中止、不做任何修改）：補丁 80 已套用；workspace_movement_update 本文 md5（忽略 CR）= 補丁 80 版（c0a6174fb62b401a742c27946e3c05c2）或 143 版（8e1fc27c0dd26936dbb78897934d4c69）；
--   workspace_movement_delete 本文 md5 = 補丁 80 版（fd5a511e8eea4f922ae26fc0cf36dbe4）或 143 版（90039e3dd616f19973ebd2d9c70a96a1）；valid_movement_type 允許值恰為原 8 種或 143 版 10 種。
--   （2026-12-11 以 DEV 對照：DEV 兩支函式與補丁 80 逐字相同。正式區現行版以 m9-sql 裡最後一次定義這兩支函式的補丁 80 為準。）
-- 不改任何既有資料列；不改 workspace_roster_recompute／init_month（補丁 144 才處理名單效果）。可重複執行（建表與欄位 IF NOT EXISTS、函式 CREATE OR REPLACE、約束重建同值）。
-- 還原：143_dual_store_movement.rollback.sql（有任何雙店長異動時會拒絕還原，請先逐筆作廢）。驗證（唯讀）：143_dual_store_movement.verify.sql。
-- 注意：本補丁的資料模型已涵蓋所有欄位，補丁 144 之前雙店長異動只會記錄在歷史與新表，名單不會自動反映。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $pre$
DECLARE h text; vals text[]; def text;
BEGIN
  IF to_regclass('public.employee_movement_history') IS NULL OR to_regclass('public.workspace_movement_requests') IS NULL OR to_regclass('public.stores') IS NULL OR to_regclass('public.store_employees') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 employee_movement_history／workspace_movement_requests／stores／store_employees／profiles（需先套用補丁 80）'; END IF;
  IF to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_roster_recompute（補丁 80）'; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_movement_update(uuid,uuid,jsonb)');
  IF h IS NULL OR h NOT IN ('c0a6174fb62b401a742c27946e3c05c2','8e1fc27c0dd26936dbb78897934d4c69') THEN RAISE EXCEPTION '前置檢查失敗：workspace_movement_update 本文 md5=%，不是補丁 80 版也不是 143 版，已中止、未做任何修改', h; END IF;
  SELECT md5(replace(prosrc,chr(13),'')) INTO h FROM pg_proc WHERE oid=to_regprocedure('public.workspace_movement_delete(uuid,uuid)');
  IF h IS NULL OR h NOT IN ('fd5a511e8eea4f922ae26fc0cf36dbe4','90039e3dd616f19973ebd2d9c70a96a1') THEN RAISE EXCEPTION '前置檢查失敗：workspace_movement_delete 本文 md5=%，不是補丁 80 版也不是 143 版，已中止、未做任何修改', h; END IF;
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid='public.employee_movement_history'::regclass AND conname='valid_movement_type';
  IF def IS NULL THEN RAISE EXCEPTION '前置檢查失敗：valid_movement_type 約束不存在'; END IF;
  SELECT array_agg(x[1] ORDER BY x[1]) INTO vals FROM regexp_matches(def,'''([a-z_]+)''::','g') x;
  IF vals IS DISTINCT FROM ARRAY['acting_manager','leave_without_pay','onboarding','pass_probation','promotion','resignation','return_to_work','store_transfer']
     AND vals IS DISTINCT FROM ARRAY['acting_manager','dual_store_assign','dual_store_end','leave_without_pay','onboarding','pass_probation','promotion','resignation','return_to_work','store_transfer'] THEN
    RAISE EXCEPTION '前置檢查失敗：valid_movement_type 目前允許的值不是已知的 8 種或 143 版 10 種（%），已中止、未做任何修改', vals; END IF;
END $pre$;

-- ===== A. 資料表與欄位 =====
CREATE TABLE IF NOT EXISTS public.employee_dual_store_assignments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 employee_code text NOT NULL,
 employee_name text NOT NULL,
 start_date date NOT NULL,
 end_date date,
 keep_store_id uuid REFERENCES public.stores(id),
 notes text,
 end_notes text,
 created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 ended_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
 ended_at timestamptz,
 voided_at timestamptz,
 voided_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
 void_reason text,
 CONSTRAINT dual_assign_end_after_start CHECK (end_date IS NULL OR end_date >= start_date),
 CONSTRAINT dual_assign_end_has_keep CHECK ((end_date IS NULL) = (keep_store_id IS NULL))
);
CREATE TABLE IF NOT EXISTS public.employee_dual_store_assignment_stores (
 assignment_id uuid NOT NULL REFERENCES public.employee_dual_store_assignments(id) ON DELETE CASCADE,
 store_id uuid NOT NULL REFERENCES public.stores(id),
 role text NOT NULL,
 PRIMARY KEY (assignment_id, store_id),
 CONSTRAINT dual_assign_store_role CHECK (role IN ('manager','acting_manager'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_dual_assignment_active ON public.employee_dual_store_assignments (employee_code) WHERE end_date IS NULL AND voided_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dual_assignment_employee ON public.employee_dual_store_assignments (employee_code, start_date);
CREATE INDEX IF NOT EXISTS idx_dual_assignment_stores_store ON public.employee_dual_store_assignment_stores (store_id);
ALTER TABLE public.employee_dual_store_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_dual_store_assignment_stores ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employee_dual_store_assignments FROM PUBLIC,anon,authenticated;
REVOKE ALL ON public.employee_dual_store_assignment_stores FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.employee_dual_store_assignments TO service_role;
GRANT ALL ON public.employee_dual_store_assignment_stores TO service_role;

ALTER TABLE public.employee_movement_history ADD COLUMN IF NOT EXISTS dual_assignment_id uuid;
DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.employee_movement_history'::regclass AND conname='employee_movement_history_dual_assignment_fkey') THEN
    ALTER TABLE public.employee_movement_history ADD CONSTRAINT employee_movement_history_dual_assignment_fkey FOREIGN KEY (dual_assignment_id) REFERENCES public.employee_dual_store_assignments(id);
  END IF;
END $fk$;
CREATE INDEX IF NOT EXISTS idx_movement_dual_assignment ON public.employee_movement_history (dual_assignment_id) WHERE dual_assignment_id IS NOT NULL;

-- movement_type 約束：加入 dual_store_assign、dual_store_end（原本 8 種保持不變）
ALTER TABLE public.employee_movement_history DROP CONSTRAINT IF EXISTS valid_movement_type;
ALTER TABLE public.employee_movement_history ADD CONSTRAINT valid_movement_type CHECK(movement_type IN('onboarding','promotion','acting_manager','leave_without_pay','return_to_work','pass_probation','resignation','store_transfer','dual_store_assign','dual_store_end'));

-- ===== B. 輔助函式（唯讀） =====
-- 某員在某門市某月的雙店長資訊：state＝active（擔任中，含取消生效當月）／ended_keep（取消後留任門市，取消次月起）／ended_drop（取消後非留任門市，取消次月起）／NULL（與雙店長無關）。
-- 同月「取消（留 A）＋擔任（A＋C）」並存時：active 優先，其次 ended_keep，再依生效日、建立時間取最新一段。作廢過的段不算。
CREATE OR REPLACE FUNCTION public.workspace_dual_info(p_code text,p_store uuid,p_ym text)
RETURNS TABLE(state text,role text,assignment_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT x.st,x.rl,x.aid FROM (
  SELECT a.id AS aid,a.start_date AS sd,a.created_at AS ca,s.role AS rl,
   CASE WHEN p_ym < to_char(a.start_date,'YYYY-MM') THEN NULL
        WHEN a.end_date IS NULL OR p_ym <= to_char(a.end_date,'YYYY-MM') THEN 'active'
        WHEN s.store_id = a.keep_store_id THEN 'ended_keep'
        ELSE 'ended_drop' END AS st
  FROM public.employee_dual_store_assignments a
  JOIN public.employee_dual_store_assignment_stores s ON s.assignment_id=a.id
  WHERE a.employee_code=upper(btrim(p_code)) AND s.store_id=p_store AND a.voided_at IS NULL
 ) x
 WHERE x.st IS NOT NULL
 ORDER BY (x.st='active') DESC,(x.st='ended_keep') DESC,x.sd DESC,x.ca DESC,x.aid DESC
 LIMIT 1;
$$;
CREATE OR REPLACE FUNCTION public.workspace_dual_state(p_code text,p_store uuid,p_ym text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT i.state FROM public.workspace_dual_info(p_code,p_store,p_ym) i; $$;
CREATE OR REPLACE FUNCTION public.workspace_dual_role(p_code text,p_store uuid,p_ym text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT i.role FROM public.workspace_dual_info(p_code,p_store,p_ym) i; $$;
-- 給其他功能（X5：擋調店、離職、留停）判斷「某員某日是否在雙店長期間」：生效日當天起算、取消生效日當天已不算（取消後同日可登記調店）；作廢過的段不算。
CREATE OR REPLACE FUNCTION public.workspace_dual_active_on(p_code text,p_date date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.employee_dual_store_assignments a
  WHERE a.employee_code=upper(btrim(p_code)) AND a.voided_at IS NULL AND a.start_date<=p_date AND (a.end_date IS NULL OR p_date<a.end_date));
$$;
-- 某員目前雙店長狀態（給畫面與 API）：進行中的一段（含各門市角色）、最近一次取消日、最新一筆雙店長異動（可作廢的那筆，含歷史列 id）。
CREATE OR REPLACE FUNCTION public.workspace_dual_status(p_code text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c text:=upper(btrim(coalesce(p_code,''))); act jsonb; lastend date; latest jsonb;
BEGIN
 SELECT jsonb_build_object('assignment_id',a.id,'start_date',a.start_date,'notes',a.notes,
   'stores',(SELECT coalesce(jsonb_agg(jsonb_build_object('store_id',s.store_id,'store_code',t.store_code,'store_name',t.store_name,'role',s.role) ORDER BY t.store_code),'[]'::jsonb)
             FROM public.employee_dual_store_assignment_stores s JOIN public.stores t ON t.id=s.store_id WHERE s.assignment_id=a.id))
  INTO act FROM public.employee_dual_store_assignments a WHERE a.employee_code=c AND a.end_date IS NULL AND a.voided_at IS NULL;
 SELECT max(a.end_date) INTO lastend FROM public.employee_dual_store_assignments a WHERE a.employee_code=c AND a.voided_at IS NULL;
 SELECT jsonb_build_object('action',CASE h.movement_type WHEN 'dual_store_assign' THEN 'assign' ELSE 'end' END,'assignment_id',h.dual_assignment_id,'date',h.movement_date,
   'history_ids',(SELECT jsonb_agg(x.id ORDER BY x.created_at,x.id) FROM public.employee_movement_history x WHERE x.dual_assignment_id=h.dual_assignment_id AND x.movement_type=h.movement_type))
  INTO latest FROM public.employee_movement_history h WHERE h.employee_code=c AND h.movement_type IN('dual_store_assign','dual_store_end')
  ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1;
 RETURN jsonb_build_object('active',act,'last_end_date',lastend,'latest_action',latest);
END;$$;

-- ===== C. 擔任／取消雙店長 =====
-- p_ops：陣列（1～10 個動作，依序處理，同一交易）。
--  擔任：{"action":"assign","employee_code","employee_name","effective_date":"YYYY-MM-DD","stores":[{"store_id","role":"manager|acting_manager"},…至少 2 間],"notes"}
--  取消：{"action":"end","employee_code","employee_name","effective_date","keep_store_id","notes"}
--  同日改組（A＋B 改 A＋C）＝先 end（留 A）再 assign（A＋C）兩個動作放同一個呼叫。
-- 錯誤碼：WORKSPACE_INVALID、WORKSPACE_FORBIDDEN、WORKSPACE_REQUEST_REUSED、WORKSPACE_EMPLOYEE、WORKSPACE_EMPLOYEE_CHANGED、WORKSPACE_STORE_CHANGED、
--  WORKSPACE_DUAL_STORES（門市去重後不足 2 間）、WORKSPACE_DUAL_OVERLAP（已有進行中的一段）、WORKSPACE_DUAL_NOT_ACTIVE（沒有進行中的一段可取消）、
--  WORKSPACE_DUAL_KEEP_INVALID（留任門市不在該段內）、WORKSPACE_DUAL_DATE（生效日早於上一段取消日，或取消日早於起始日）。DETAIL 帶 op=第幾個動作。
CREATE OR REPLACE FUNCTION public.workspace_dual_store_save(p_actor uuid,p_request uuid,p_ops jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cached workspace_movement_requests%rowtype; entry record; op jsonb; idx integer; act text; code text; nm text; dt date; nt text;
 a employee_dual_store_assignments%rowtype; last_end date; stores_in jsonb; st jsonb; sid uuid; rl text; keep uuid; hid uuid; first_hid uuid; hids jsonb;
 srow record; out_ops jsonb:='[]'::jsonb; output jsonb; rec jsonb; lbl text;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL OR jsonb_typeof(p_ops) IS DISTINCT FROM 'array' OR jsonb_array_length(p_ops) NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 -- 鎖順序與 workspace_roster_recompute 開頭一致（先 monthly_staff_status、employee_movement_history，再雙店長兩張表），避免死結。
 LOCK TABLE monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE employee_dual_store_assignments,employee_dual_store_assignment_stores IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO cached FROM workspace_movement_requests WHERE request_id=p_request;
 IF FOUND THEN
  IF cached.actor_id<>p_actor OR cached.payload IS DISTINCT FROM p_ops THEN RAISE EXCEPTION 'WORKSPACE_REQUEST_REUSED'; END IF;
  RETURN cached.result;
 END IF;
 FOR entry IN SELECT value,ordinality FROM jsonb_array_elements(p_ops) WITH ORDINALITY ORDER BY ordinality LOOP
  op:=entry.value;idx:=entry.ordinality;
  BEGIN
   IF jsonb_typeof(op) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
   act:=op->>'action';
   code:=upper(btrim(coalesce(op->>'employee_code','')));
   nm:=btrim(coalesce(op->>'employee_name',''));
   IF act NOT IN('assign','end') OR code !~ '^[A-Z0-9_-]{1,20}$' OR nm='' OR length(nm)>100 OR coalesce(op->>'effective_date','') !~ '^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
   BEGIN dt:=(op->>'effective_date')::date; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END;
   IF dt<'1912-01-01' OR dt>='2200-01-01' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
   nt:=nullif(btrim(coalesce(op->>'notes','')),'');
   IF nt IS NOT NULL AND length(nt)>2000 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
   -- 員工：主檔有在職資料，且姓名與主檔一致
   IF NOT EXISTS(SELECT 1 FROM store_employees e WHERE e.employee_code=code AND e.is_active) THEN RAISE EXCEPTION 'WORKSPACE_EMPLOYEE'; END IF;
   IF NOT EXISTS(SELECT 1 FROM store_employees e WHERE e.employee_code=code AND e.is_active AND e.employee_name=nm) THEN RAISE EXCEPTION 'WORKSPACE_EMPLOYEE_CHANGED'; END IF;
   IF act='assign' THEN
    IF jsonb_typeof(op->'stores') IS DISTINCT FROM 'array' OR jsonb_array_length(op->'stores') NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
    stores_in:='[]'::jsonb;
    FOR st IN SELECT value FROM jsonb_array_elements(op->'stores') LOOP
     IF jsonb_typeof(st) IS DISTINCT FROM 'object' OR coalesce(st->>'store_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR coalesce(st->>'role','') NOT IN('manager','acting_manager') THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
     sid:=(st->>'store_id')::uuid;rl:=st->>'role';
     IF EXISTS(SELECT 1 FROM jsonb_array_elements(stores_in) e WHERE e->>'store_id'=sid::text) THEN
      IF EXISTS(SELECT 1 FROM jsonb_array_elements(stores_in) e WHERE e->>'store_id'=sid::text AND e->>'role'<>rl) THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
     ELSE
      stores_in:=stores_in||jsonb_build_array(jsonb_build_object('store_id',sid::text,'role',rl));
     END IF;
    END LOOP;
    IF jsonb_array_length(stores_in)<2 THEN RAISE EXCEPTION 'WORKSPACE_DUAL_STORES'; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(stores_in) e WHERE NOT EXISTS(SELECT 1 FROM stores s WHERE s.id=(e->>'store_id')::uuid AND s.is_active)) THEN RAISE EXCEPTION 'WORKSPACE_STORE_CHANGED'; END IF;
    IF EXISTS(SELECT 1 FROM employee_dual_store_assignments x WHERE x.employee_code=code AND x.end_date IS NULL AND x.voided_at IS NULL) THEN RAISE EXCEPTION 'WORKSPACE_DUAL_OVERLAP'; END IF;
    SELECT max(x.end_date) INTO last_end FROM employee_dual_store_assignments x WHERE x.employee_code=code AND x.voided_at IS NULL;
    IF last_end IS NOT NULL AND dt<last_end THEN RAISE EXCEPTION 'WORKSPACE_DUAL_DATE' USING DETAIL='last_end='||last_end; END IF;
    INSERT INTO employee_dual_store_assignments(employee_code,employee_name,start_date,notes,created_by) VALUES(code,nm,dt,nt,p_actor) RETURNING * INTO a;
    INSERT INTO employee_dual_store_assignment_stores(assignment_id,store_id,role) SELECT a.id,(e->>'store_id')::uuid,e->>'role' FROM jsonb_array_elements(stores_in) e;
    hids:='[]'::jsonb;first_hid:=NULL;
    FOR srow IN SELECT s.store_id,s.role FROM employee_dual_store_assignment_stores s JOIN stores t ON t.id=s.store_id WHERE s.assignment_id=a.id ORDER BY t.store_code,s.store_id LOOP
     INSERT INTO employee_movement_history(employee_code,employee_name,store_id,movement_type,movement_date,old_value,new_value,notes,created_by,dual_assignment_id,created_at)
     VALUES(code,nm,srow.store_id,'dual_store_assign',dt,NULL,CASE srow.role WHEN 'manager' THEN '店長' ELSE '代理店長' END,nt,p_actor,a.id,clock_timestamp()) RETURNING id INTO hid;
     hids:=hids||jsonb_build_array(hid);
     IF first_hid IS NULL THEN first_hid:=hid; END IF;
    END LOOP;
    lbl:='擔任雙店長（'||dt||'）';
   ELSE
    SELECT * INTO a FROM employee_dual_store_assignments x WHERE x.employee_code=code AND x.end_date IS NULL AND x.voided_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_DUAL_NOT_ACTIVE'; END IF;
    IF coalesce(op->>'keep_store_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'WORKSPACE_DUAL_KEEP_INVALID'; END IF;
    keep:=(op->>'keep_store_id')::uuid;
    IF NOT EXISTS(SELECT 1 FROM employee_dual_store_assignment_stores s WHERE s.assignment_id=a.id AND s.store_id=keep) THEN RAISE EXCEPTION 'WORKSPACE_DUAL_KEEP_INVALID'; END IF;
    IF dt<a.start_date THEN RAISE EXCEPTION 'WORKSPACE_DUAL_DATE' USING DETAIL='start='||a.start_date; END IF;
    UPDATE employee_dual_store_assignments SET end_date=dt,keep_store_id=keep,ended_by=p_actor,ended_at=now(),end_notes=nt WHERE id=a.id;
    hids:='[]'::jsonb;first_hid:=NULL;
    FOR srow IN SELECT s.store_id,s.role FROM employee_dual_store_assignment_stores s JOIN stores t ON t.id=s.store_id WHERE s.assignment_id=a.id ORDER BY t.store_code,s.store_id LOOP
     INSERT INTO employee_movement_history(employee_code,employee_name,store_id,movement_type,movement_date,old_value,new_value,notes,created_by,dual_assignment_id,created_at)
     VALUES(code,nm,srow.store_id,'dual_store_end',dt,CASE srow.role WHEN 'manager' THEN '店長' ELSE '代理店長' END,CASE WHEN srow.store_id=keep THEN '留任' ELSE '不再兼任' END,nt,p_actor,a.id,clock_timestamp()) RETURNING id INTO hid;
     hids:=hids||jsonb_build_array(hid);
     IF first_hid IS NULL THEN first_hid:=hid; END IF;
    END LOOP;
    lbl:='取消雙店長（'||dt||'）';
   END IF;
   rec:=workspace_roster_recompute(p_actor,code,to_char(dt,'YYYY-MM'),NULL,NULL,true,false,'dual_store',first_hid::text,lbl);
   out_ops:=out_ops||jsonb_build_array(jsonb_build_object('op',idx,'action',act,'assignment_id',a.id,'employee_code',code,'effective_date',dt,'history_ids',hids,'roster',rec));
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION USING MESSAGE=SQLERRM,DETAIL='op='||idx;
  END;
 END LOOP;
 output:=jsonb_build_object('created',jsonb_array_length(out_ops),'ops',out_ops,'requestId',p_request);
 INSERT INTO workspace_movement_requests(request_id,actor_id,payload,result) VALUES(p_request,p_actor,p_ops,output);
 RETURN output;
END;$$;

-- ===== D. 作廢最新一筆雙店長異動（X4） =====
-- p_history_id：要作廢的那筆異動（擔任或取消的任一歷史列 id，同一次登記的各店歷史列一併處理）。只能是該員最新一筆雙店長異動，否則 WORKSPACE_NOT_LATEST。
-- 作廢擔任：刪除該段歷史列、該段標記作廢（保留紀錄）；作廢取消：該段回到進行中、刪除取消歷史列。之後呼叫 workspace_roster_recompute 重算草稿（已送審／已確認月份只記需重新確認）。
CREATE OR REPLACE FUNCTION public.workspace_dual_store_void(p_actor uuid,p_history_id uuid,p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m employee_movement_history%rowtype; lt employee_movement_history%rowtype; a employee_dual_store_assignments%rowtype; rsn text; fm text; n integer; rec jsonb; act text; eff date;
BEGIN
 IF p_actor IS NULL OR p_history_id IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 LOCK TABLE monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE employee_dual_store_assignments,employee_dual_store_assignment_stores IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO m FROM employee_movement_history WHERE id=p_history_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 IF m.movement_type NOT IN('dual_store_assign','dual_store_end') OR m.dual_assignment_id IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 rsn:=nullif(btrim(coalesce(p_reason,'')),'');
 IF rsn IS NOT NULL AND length(rsn)>500 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 SELECT * INTO lt FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type IN('dual_store_assign','dual_store_end') ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1;
 IF lt.dual_assignment_id IS DISTINCT FROM m.dual_assignment_id OR lt.movement_type<>m.movement_type THEN
  RAISE EXCEPTION 'WORKSPACE_NOT_LATEST' USING DETAIL='newer='||lt.id||';date='||lt.movement_date||';type='||lt.movement_type;
 END IF;
 SELECT * INTO a FROM employee_dual_store_assignments WHERE id=m.dual_assignment_id;
 IF NOT FOUND OR a.voided_at IS NOT NULL THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 IF m.movement_type='dual_store_assign' THEN
  IF a.end_date IS NOT NULL THEN RAISE EXCEPTION 'WORKSPACE_NOT_LATEST'; END IF;
  act:='assign';eff:=a.start_date;fm:=to_char(a.start_date,'YYYY-MM');
  DELETE FROM employee_movement_history WHERE dual_assignment_id=a.id AND movement_type='dual_store_assign';
  GET DIAGNOSTICS n=ROW_COUNT;
  UPDATE employee_dual_store_assignments SET voided_at=now(),voided_by=p_actor,void_reason=rsn WHERE id=a.id;
 ELSE
  IF a.end_date IS NULL THEN RAISE EXCEPTION 'WORKSPACE_NOT_LATEST'; END IF;
  act:='end';eff:=a.end_date;fm:=to_char(a.end_date,'YYYY-MM');
  DELETE FROM employee_movement_history WHERE dual_assignment_id=a.id AND movement_type='dual_store_end';
  GET DIAGNOSTICS n=ROW_COUNT;
  UPDATE employee_dual_store_assignments SET end_date=NULL,keep_store_id=NULL,ended_by=NULL,ended_at=NULL,end_notes=NULL WHERE id=a.id;
 END IF;
 rec:=workspace_roster_recompute(p_actor,m.employee_code,fm,NULL,NULL,true,false,'dual_store_void',m.id::text,'作廢'||CASE act WHEN 'assign' THEN '擔任' ELSE '取消' END||'雙店長（'||eff||'）');
 RETURN jsonb_build_object('action',act,'assignment_id',a.id,'employee_code',m.employee_code,'employee_name',m.employee_name,'effective_date',eff,'deleted',n,'fromMonth',fm,'roster',rec);
END;$$;

-- ===== E. 授權 =====
REVOKE ALL ON FUNCTION public.workspace_dual_info(text,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_dual_state(text,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_dual_role(text,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_dual_active_on(text,date) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_dual_status(text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_dual_store_save(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_dual_store_void(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_dual_info(text,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_dual_state(text,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_dual_role(text,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_dual_active_on(text,date) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_dual_status(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_dual_store_save(uuid,uuid,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_dual_store_void(uuid,uuid,text) TO service_role;

-- ===== F. 修改／刪除異動函式：雙店長異動不算進「最新一筆」判斷（X9），也不能直接修改或刪除（請用「作廢」） =====
CREATE OR REPLACE FUNCTION public.workspace_movement_update(p_actor uuid,p_id uuid,p_fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m employee_movement_history%rowtype; nm text; nd date; nn text; npos text; nlevel text; newv text; oldv text; pharm boolean; kind text;
 rec jsonb; from_ym text; old_ym text; new_ym text; lbl text; prior text;
BEGIN
 IF p_actor IS NULL OR p_id IS NULL OR jsonb_typeof(p_fields) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 LOCK TABLE store_employees,monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO m FROM employee_movement_history WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 IF m.movement_type IN('dual_store_assign','dual_store_end') THEN RAISE EXCEPTION 'WORKSPACE_DUAL_MOVEMENT'; END IF;
 kind:=CASE WHEN m.movement_type='promotion' AND m.new_value='代理店長' THEN 'acting_manager' ELSE m.movement_type END;
 nm:=btrim(coalesce(p_fields->>'employee_name',m.employee_name,''));
 nd:=coalesce(nullif(p_fields->>'movement_date','')::date,m.movement_date);
 IF nm='' OR length(nm)>100 OR nd<'1912-01-01' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 nn:=CASE WHEN p_fields ? 'notes' THEN nullif(btrim(coalesce(p_fields->>'notes','')),'') ELSE m.notes END;
 pharm:=CASE WHEN jsonb_typeof(p_fields->'onboarding_is_pharmacist')='boolean' THEN (p_fields->>'onboarding_is_pharmacist')::boolean ELSE m.onboarding_is_pharmacist END;
 newv:=m.new_value;oldv:=m.old_value;
 IF kind='promotion' THEN
  npos:=btrim(coalesce(p_fields->>'position',m.new_value,''));nlevel:=nullif(btrim(coalesce(p_fields->>'newbie_level','')),'');
  IF npos='行政(過階)' OR (nlevel='過階行政' AND npos='行政') THEN npos:='行政';nlevel:='過階行政';
  ELSIF npos='行政(未過階)' THEN npos:='行政';nlevel:='未過階行政'; END IF;
  IF NOT (p_fields ? 'newbie_level') AND npos IN('新人','行政') THEN nlevel:=substring(m.notes FROM '(?:新人等級|行政階級)[:：]([^；\n]+)'); END IF;
  IF npos='' OR npos='代理店長' OR (npos IN('新人','行政') AND nlevel IS NULL) THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
  newv:=npos;
  SELECT string_agg(btrim(x),'；') INTO nn FROM unnest(string_to_array(coalesce(nn,''),'；')) x WHERE btrim(x)<>'' AND btrim(x) !~ '^(行政階級|新人等級)[:：]';
  IF npos='行政' AND nlevel IS NOT NULL THEN nn:=concat_ws('；',nn,'行政階級:'||nlevel); END IF;
  IF npos='新人' AND nlevel IS NOT NULL THEN nn:=concat_ws('；',nn,'新人等級:'||nlevel); END IF;
  IF oldv='代理店長' THEN
   SELECT h.new_value INTO prior FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='promotion' AND h.new_value<>'代理店長' AND h.movement_date<nd AND h.id<>m.id ORDER BY h.movement_date DESC,h.created_at DESC LIMIT 1;
   IF prior IS NOT NULL THEN oldv:=prior; END IF;
  END IF;
 ELSIF kind='acting_manager' THEN newv:='代理店長';
 ELSIF kind='onboarding' THEN
  -- 備註內的「是否藥師」標記跟著藥師身分走（歷史頁備註欄會顯示它）。
  SELECT string_agg(btrim(x),'；') INTO nn FROM unnest(string_to_array(coalesce(nn,''),'；')) x WHERE btrim(x)<>'' AND btrim(x) !~ '^是否藥師[:：]';
  IF pharm IS NOT NULL THEN nn:=concat_ws('；',nn,'是否藥師:'||CASE WHEN pharm THEN '是' ELSE '否' END); END IF;
 END IF;
 IF nn IS NOT NULL AND length(nn)>5000 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_date=nd AND h.id<>m.id AND
   CASE WHEN h.movement_type='promotion' AND h.new_value='代理店長' THEN 'acting_manager' ELSE h.movement_type END=kind AND
   (kind<>'promotion' OR h.new_value IS NOT DISTINCT FROM newv)) THEN RAISE EXCEPTION 'WORKSPACE_DUPLICATE'; END IF;
 IF kind IN('leave_without_pay','return_to_work') AND EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_date=nd AND h.id<>m.id AND h.movement_type=CASE WHEN kind='leave_without_pay' THEN 'return_to_work' ELSE 'leave_without_pay' END) THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 UPDATE employee_movement_history SET employee_name=nm,movement_date=nd,new_value=newv,old_value=oldv,notes=nn,
  onboarding_is_pharmacist=CASE WHEN kind='onboarding' THEN pharm ELSE onboarding_is_pharmacist END WHERE id=m.id;
 old_ym:=to_char(m.movement_date,'YYYY-MM');new_ym:=to_char(nd,'YYYY-MM');from_ym:=least(old_ym,new_ym);
 -- 主檔：姓名一律同步；入職日期與藥師身分只在這是該員工最新一次入職時同步；最後異動日期跟著改。
 IF nm IS DISTINCT FROM m.employee_name THEN
  UPDATE store_employees SET employee_name=nm,updated_at=now() WHERE employee_code=m.employee_code AND employee_name IS DISTINCT FROM nm;
  -- H.9：名冊姓名一律同步全部月份（含已送審、已確認，不列需重新確認）。
  UPDATE monthly_staff_status s SET employee_name=nm,updated_at=now() WHERE s.employee_code=m.employee_code AND s.employee_name IS DISTINCT FROM nm;
 END IF;
 IF kind='onboarding' AND NOT EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='onboarding' AND h.id<>m.id AND (h.movement_date,h.created_at)>(nd,m.created_at)) THEN
  UPDATE store_employees SET start_date=nd,is_pharmacist=coalesce(pharm,is_pharmacist),updated_at=now()
   WHERE employee_code=m.employee_code AND store_id IS NOT DISTINCT FROM m.store_id AND (start_date IS DISTINCT FROM nd OR is_pharmacist IS DISTINCT FROM coalesce(pharm,is_pharmacist));
 END IF;
 -- H.5：調店確認時自動登記的新店代理異動，生效日跟著調店修改。
 IF nd IS DISTINCT FROM m.movement_date AND m.movement_type='store_transfer' THEN
  UPDATE employee_movement_history h SET movement_date=nd FROM store_transfer_requests q WHERE q.movement_history_id=m.id AND h.id=q.acting_movement_id;
 END IF;
 IF nd IS DISTINCT FROM m.movement_date THEN
  UPDATE store_employees SET last_movement_date=nd,updated_at=now() WHERE employee_code=m.employee_code AND last_movement_date=m.movement_date AND last_movement_type=m.movement_type;
  IF m.movement_type IN('onboarding','leave_without_pay','return_to_work','resignation','store_transfer') THEN PERFORM workspace_employee_master_resync(m.employee_code); END IF;
 END IF;
 lbl:='修改異動（'||nd||'）';
 rec:=workspace_roster_recompute(p_actor,m.employee_code,from_ym,NULL,NULL,true,false,kind,m.id::text,lbl);
 IF kind IN('promotion','acting_manager','pass_probation') THEN PERFORM workspace_employee_master_position_sync(m.employee_code); END IF;
 RETURN jsonb_build_object('id',m.id,'roster',rec,'fromMonth',from_ym);
END;$$;
REVOKE ALL ON FUNCTION public.workspace_movement_update(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_movement_update(uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.workspace_movement_delete(p_actor uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m employee_movement_history%rowtype; newer employee_movement_history%rowtype; kind text; rec jsonb; ym text; eff record; restored boolean:=false;
 today date:=(now() AT TIME ZONE 'Asia/Taipei')::date; prev_onb employee_movement_history%rowtype; rr record; gen uuid;
BEGIN
 IF p_actor IS NULL OR p_id IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 LOCK TABLE store_employees,monthly_staff_status,employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO m FROM employee_movement_history WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 IF m.movement_type IN('dual_store_assign','dual_store_end') THEN RAISE EXCEPTION 'WORKSPACE_DUAL_MOVEMENT'; END IF;

 -- H.5：調店確認時自動登記的新店代理異動算調店的一部分：刪調店時一併還原，不算「更晚的異動」。
 IF m.movement_type='store_transfer' THEN SELECT acting_movement_id INTO gen FROM store_transfer_requests WHERE movement_history_id=m.id; END IF;
 SELECT * INTO newer FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.id<>m.id AND h.id IS DISTINCT FROM gen AND h.movement_type NOT IN('dual_store_assign','dual_store_end') AND (h.movement_date,h.created_at,h.id)>(m.movement_date,m.created_at,m.id) ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1;
 IF FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_LATEST' USING DETAIL='newer='||newer.id||';date='||newer.movement_date||';type='||newer.movement_type; END IF;
 kind:=CASE WHEN m.movement_type='promotion' AND m.new_value='代理店長' THEN 'acting_manager' ELSE m.movement_type END;
 ym:=to_char(m.movement_date,'YYYY-MM');
 -- 已確認的調店申請：異動被刪除後標記為已撤銷（rejected），保留申請紀錄與原因，不再指向已不存在的異動。
 IF m.movement_type='store_transfer' THEN
  UPDATE store_transfer_requests SET status='rejected',movement_history_id=NULL,
   notes=concat_ws('；',nullif(notes,''),'調店異動已於 '||to_char(now() AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD')||' 刪除（原生效日 '||m.movement_date||'），申請已撤銷')
  WHERE movement_history_id=m.id AND status='confirmed';
 END IF;
 DELETE FROM employee_movement_history WHERE id=m.id;
 IF gen IS NOT NULL THEN DELETE FROM employee_movement_history WHERE id=gen; END IF;
 -- 自動登記的代理異動本身被刪掉時，申請上的連結一併清除。
 UPDATE store_transfer_requests SET acting_movement_id=NULL WHERE acting_movement_id=m.id;
 -- 主檔狀態與門市：依剩餘異動重建（沒有任何狀態類異動時不動）。
 restored:=workspace_employee_master_resync(m.employee_code);
 -- 入職：恢復上一次入職的到職日與藥師身分。
 IF kind='onboarding' THEN
  SELECT * INTO prev_onb FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='onboarding' ORDER BY h.movement_date DESC,h.created_at DESC,h.id DESC LIMIT 1;
  IF FOUND THEN
   UPDATE store_employees SET start_date=prev_onb.movement_date,is_pharmacist=coalesce(prev_onb.onboarding_is_pharmacist,is_pharmacist),updated_at=now()
    WHERE employee_code=m.employee_code AND store_id IS NOT DISTINCT FROM prev_onb.store_id;
  END IF;
 END IF;
 -- 職位：升職、代理、過試用期刪除後，主檔職位＝今天以前最新有效升職；已沒有任何升職時退回被刪升職的原職位。
 IF kind IN('promotion','acting_manager','pass_probation') THEN
  SELECT * INTO eff FROM workspace_effective_promotion(m.employee_code,today);
  IF eff.pos IS NOT NULL THEN
   restored:=workspace_employee_master_position_sync(m.employee_code) OR restored;
  ELSIF kind='promotion' AND m.old_value IS NOT NULL AND m.old_value<>'代理店長' AND m.movement_date<=today THEN
   -- 被刪升職已經生效過（主檔曾同步到它），且沒有其他已生效升職：退回原職位。尚未生效的升職從未寫入主檔，不動。
   UPDATE store_employees SET position=m.old_value,current_position=m.old_value,last_promotion_date=NULL,newbie_level=NULL,updated_at=now()
    WHERE employee_code=m.employee_code AND current_position IS NOT DISTINCT FROM m.new_value;
   restored:=true;
  END IF;
 END IF;
 -- 名冊職位：已經沒有任何升職紀錄時，重算沒有依據可以還原，草稿月份把被這筆升職改過的職位退回原職位（寫入近期調整紀錄；已送審月份本來就沒被改過，不動）。
 IF kind='promotion' AND m.old_value IS NOT NULL AND m.old_value<>'代理店長' AND m.new_value IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長') THEN
  WITH u AS (
   UPDATE monthly_staff_status s SET position=m.old_value,newbie_level=NULL,updated_at=now()
   WHERE s.employee_code=m.employee_code AND s.year_month>=ym AND s.position IS NOT DISTINCT FROM m.new_value AND NOT workspace_staff_month_locked(s.store_id,s.year_month,s.status)
   RETURNING s.store_id,s.year_month,s.employee_name,s.id)
  INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_id,movement_label,created_by)
  SELECT u.store_id,u.year_month,m.employee_code,u.employee_name,u.id,'position',m.new_value,m.old_value,m.id::text,'刪除異動（'||m.movement_date||'）',p_actor FROM u;
 END IF;
 rec:=workspace_roster_recompute(p_actor,m.employee_code,ym,NULL,NULL,true,false,kind,m.id::text,'刪除異動（'||m.movement_date||'）');
 -- 這位員工已經沒有任何異動：沒有東西再提議更動名冊，這筆異動留下的待確認項目一併結案。
 IF NOT EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.movement_type NOT IN('dual_store_assign','dual_store_end')) THEN
  UPDATE monthly_staff_recheck SET status='resolved',resolved_by=p_actor,resolved_at=now(),updated_at=now()
  WHERE employee_code=m.employee_code AND source_type='movement' AND status='pending' AND year_month>=ym;
  -- 刪掉唯一一筆入職：入職產生的名冊列一併移出（未鎖定月份直接刪並留調整紀錄，已送審或已確認月份記需重新確認），主檔停用。
  IF kind='onboarding' THEN
   FOR rr IN SELECT s.* FROM monthly_staff_status s WHERE s.employee_code=m.employee_code AND s.year_month>=ym AND NOT coalesce(s.is_manually_added,false) LOOP
    IF workspace_staff_month_locked(rr.store_id,rr.year_month,rr.status) THEN
     PERFORM workspace_monthly_recheck_add(p_actor,m.employee_code,coalesce(rr.employee_name,m.employee_name),rr.store_id,rr.year_month,rr.id,'roster_row','列入名冊','應移出名冊','movement:onboarding','刪除異動（'||m.movement_date||'）：入職已刪除，但此月份已送審或已確認未更動','movement',m.id::text);
    ELSE
     INSERT INTO monthly_staff_adjustment_log(store_id,year_month,employee_code,employee_name,monthly_staff_status_id,field,old_value,new_value,movement_id,movement_label,created_by)
     VALUES(rr.store_id,rr.year_month,m.employee_code,coalesce(rr.employee_name,m.employee_name),rr.id,'roster_row','列入名冊','已移出名冊',m.id::text,'刪除異動（'||m.movement_date||'）',p_actor);
     DELETE FROM monthly_staff_status WHERE id=rr.id;
    END IF;
   END LOOP;
   UPDATE store_employees SET is_active=false,employment_status='resigned',updated_at=now()
    WHERE employee_code=m.employee_code AND is_active AND last_movement_type='onboarding' AND last_movement_date=m.movement_date;
   restored:=true;
  END IF;
 END IF;
 RETURN jsonb_build_object('id',m.id,'employee_code',m.employee_code,'employee_name',m.employee_name,'movement_type',kind,'roster',rec,'fromMonth',ym,'masterRestored',restored);
END;$$;
REVOKE ALL ON FUNCTION public.workspace_movement_delete(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_movement_delete(uuid,uuid) TO service_role;

COMMIT;
