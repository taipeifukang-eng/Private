-- 員工管理「門市人員／總部人員」分類（DEV 專用，可重複套用；規格 docs/vue-workspace/parity-plan/employee-staff-type-spec.md 第 2 節；還原用 .rollback.sql）。
-- 白話：store_employees 新增「人員類別 staff_type（store／hq）」與「所屬單位 org_unit_id（組織單位，可空白）」。
--   觸發器 A：新增員工、或 store_id 真的有變時，類別跟著門市走（0000＝hq；其他門市＝store 並清空單位；store_id 為 NULL 保留寫入值；只改其他欄位不動）。
--   觸發器 B：異動歷史新增「組織入職」（備註含「任職組織:<代碼> <名稱>」）時，同員編、store_id 為 NULL 的員工列設為 hq 並帶入單位（所以不必替換 workspace_movement_save）。
--   回填：0000 的列＝hq；store_id 為 NULL 且有「任職組織:」入職備註＝hq；其餘 store。hq 的單位依序找：有效的主要組織成員身分 → 備註單位代碼 → profiles.department 完全等於某單位名稱 → 留空。
--   函式（簽章都不變，新欄位走 JSON）：workspace_employee_create／edit／edit_state／import_check／import_save。基底是目前 DEV 生效版（create＝W05 員編規則、edit＝W05 重新確認、import＝P02-D 批次）。
-- 不替換 workspace_movement_save（補丁 97 的 md5 守衛維持不動）。月結狀態、獎金、roster recompute 都不改。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.store_employees') IS NULL OR to_regclass('public.stores') IS NULL OR to_regclass('public.organization_units') IS NULL
     OR to_regclass('public.organization_memberships') IS NULL OR to_regclass('public.employee_movement_history') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要 store_employees、stores、organization_units、organization_memberships、employee_movement_history、profiles';
  END IF;
  IF to_regprocedure('public.workspace_employee_id_valid(text)') IS NULL OR to_regprocedure('public.workspace_employee_id_type(text)') IS NULL
     OR to_regclass('public.workspace_employee_create_requests') IS NULL OR to_regclass('public.workspace_employee_edit_requests') IS NULL OR to_regclass('public.workspace_employee_import_receipts') IS NULL
     OR to_regclass('public.monthly_staff_recheck') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請先套用 W05 員編規則與員工編輯（20261105200000、20261105200100）';
  END IF;
END $pre$;

-- ================================================================ 1. 欄位
-- 記下「欄位是不是這次才新增」：回填只在第一次（欄位剛新增）執行，重跑不會把人工改過的類別或單位蓋回去。
CREATE TEMP TABLE _staff_type_fresh ON COMMIT DROP AS SELECT NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='store_employees' AND column_name='staff_type') AS fresh;
ALTER TABLE public.store_employees ADD COLUMN IF NOT EXISTS staff_type text NOT NULL DEFAULT 'store';
ALTER TABLE public.store_employees ADD COLUMN IF NOT EXISTS org_unit_id uuid;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_employees_staff_type_check' AND conrelid = 'public.store_employees'::regclass) THEN
    ALTER TABLE public.store_employees ADD CONSTRAINT store_employees_staff_type_check CHECK (staff_type IN ('store','hq'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_employees_org_unit_id_fkey' AND conrelid = 'public.store_employees'::regclass) THEN
    ALTER TABLE public.store_employees ADD CONSTRAINT store_employees_org_unit_id_fkey FOREIGN KEY (org_unit_id) REFERENCES public.organization_units(id) ON DELETE SET NULL;
  END IF;
END $c$;
CREATE INDEX IF NOT EXISTS idx_store_employees_staff_type ON public.store_employees(staff_type);
CREATE INDEX IF NOT EXISTS idx_store_employees_org_unit_id ON public.store_employees(org_unit_id) WHERE org_unit_id IS NOT NULL;

-- ================================================================ 2. 觸發器 A：類別跟著門市走
CREATE OR REPLACE FUNCTION public.workspace_employee_staff_type_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.store_id IS NOT DISTINCT FROM OLD.store_id THEN RETURN NEW; END IF;
 IF NEW.store_id IS NULL THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM stores WHERE id=NEW.store_id AND store_code='0000') THEN NEW.staff_type:='hq';
 ELSE NEW.staff_type:='store';NEW.org_unit_id:=NULL; END IF;
 RETURN NEW;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_employee_staff_type_sync() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_staff_type_sync() TO service_role;
DROP TRIGGER IF EXISTS workspace_employee_staff_type_sync ON public.store_employees;
CREATE TRIGGER workspace_employee_staff_type_sync BEFORE INSERT OR UPDATE OF store_id ON public.store_employees FOR EACH ROW EXECUTE FUNCTION public.workspace_employee_staff_type_sync();

-- ================================================================ 3. 觸發器 B：組織入職 → 總部
CREATE OR REPLACE FUNCTION public.workspace_employee_staff_type_from_onboarding() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m text[]; uid uuid;
BEGIN
 IF NEW.movement_type IS DISTINCT FROM 'onboarding' OR NEW.notes IS NULL THEN RETURN NEW; END IF;
 m:=regexp_match(NEW.notes,'任職組織[:：]\s*([^\s；]+)');
 IF m IS NULL THEN RETURN NEW; END IF;
 SELECT ou.id INTO uid FROM organization_units ou WHERE ou.code=m[1] AND ou.status='active' AND ou.type<>'company';
 UPDATE store_employees SET staff_type='hq',org_unit_id=coalesce(uid,org_unit_id) WHERE employee_code=NEW.employee_code AND store_id IS NULL AND (staff_type<>'hq' OR (uid IS NOT NULL AND org_unit_id IS DISTINCT FROM uid));
 RETURN NEW;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_employee_staff_type_from_onboarding() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_staff_type_from_onboarding() TO service_role;
DROP TRIGGER IF EXISTS workspace_employee_staff_type_from_onboarding ON public.employee_movement_history;
CREATE TRIGGER workspace_employee_staff_type_from_onboarding AFTER INSERT ON public.employee_movement_history FOR EACH ROW EXECUTE FUNCTION public.workspace_employee_staff_type_from_onboarding();

-- ================================================================ 4. 回填（只在欄位剛新增的那一次執行；重跑不會動任何資料，所以不會覆蓋人工改過的類別或單位）
CREATE TEMP TABLE _staff_type_plan ON COMMIT DROP AS
WITH base AS (
  SELECT e.id, e.employee_code, e.store_id, e.user_id,
         EXISTS (SELECT 1 FROM stores s WHERE s.id = e.store_id AND s.store_code = '0000') AS in_hq,
         (SELECT h.notes FROM employee_movement_history h WHERE h.employee_code = e.employee_code AND h.movement_type = 'onboarding' AND h.notes ~ '任職組織[:：]'
           ORDER BY h.movement_date DESC, h.created_at DESC, h.id DESC LIMIT 1) AS org_note
  FROM store_employees e
), typed AS (
  SELECT b.*, CASE WHEN b.in_hq THEN 'hq' WHEN b.store_id IS NULL AND b.org_note IS NOT NULL THEN 'hq' ELSE 'store' END AS st,
         CASE WHEN b.in_hq THEN '掛在總部門市 0000' WHEN b.store_id IS NULL AND b.org_note IS NOT NULL THEN '無門市且有組織入職備註' ELSE '其餘' END AS basis,
         (regexp_match(b.org_note, '任職組織[:：]\s*([^\s；]+)'))[1] AS note_code
  FROM base b
)
SELECT t.id, t.st, t.basis,
       COALESCE(mem.uid, nu.id, du.id) AS unit_id,
       CASE WHEN mem.uid IS NOT NULL THEN '主要組織成員身分' WHEN nu.id IS NOT NULL THEN '入職備註單位代碼' WHEN du.id IS NOT NULL THEN '部門名稱完全相符' END AS unit_basis
FROM typed t
LEFT JOIN LATERAL (SELECT min(p.id::text)::uuid AS pid, min(p.department) AS dept FROM profiles p WHERE p.employee_code = t.employee_code HAVING count(*) = 1) pr ON true
LEFT JOIN LATERAL (SELECT m.organization_unit_id AS uid FROM organization_memberships m JOIN organization_units u ON u.id = m.organization_unit_id AND u.status = 'active' AND u.type <> 'company'
                    WHERE m.user_id = COALESCE(t.user_id, pr.pid) AND m.is_primary AND m.status = 'active' AND m.effective_to IS NULL ORDER BY m.effective_from DESC NULLS LAST, m.id LIMIT 1) mem ON true
LEFT JOIN organization_units nu ON nu.code = t.note_code AND nu.status = 'active' AND nu.type <> 'company'
LEFT JOIN LATERAL (SELECT min(u.id::text)::uuid AS id FROM organization_units u WHERE u.status = 'active' AND u.type <> 'company' AND u.name = pr.dept HAVING count(*) = 1) du ON true
WHERE t.st = 'hq';
UPDATE public.store_employees e SET staff_type = 'hq', org_unit_id = COALESCE(e.org_unit_id, p.unit_id)
FROM _staff_type_plan p WHERE e.id = p.id AND e.staff_type = 'store' AND e.org_unit_id IS NULL AND (SELECT fresh FROM _staff_type_fresh);
UPDATE public.store_employees e SET org_unit_id = p.unit_id
FROM _staff_type_plan p WHERE e.id = p.id AND e.staff_type = 'hq' AND e.org_unit_id IS NULL AND p.unit_id IS NOT NULL AND (SELECT fresh FROM _staff_type_fresh);

-- ================================================================ 5. 函式（簽章不變）
-- 新增員工：data.staff_type（store／hq，預設 store）、data.org_unit_id（只在 hq 有效，可空白；必須是有效且非公司層的單位，否則 WORKSPACE_ORGANIZATION）。
CREATE OR REPLACE FUNCTION workspace_employee_create(p_actor uuid,p_request uuid,p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE cached workspace_employee_create_requests%rowtype; code text; employee_id uuid; result jsonb; birth date; started date; kind text;
 stype text; unit_id uuid; hq_store uuid; unit_raw text;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 code:=p_data->>'employee_code';
 IF NOT workspace_employee_id_valid(code) OR coalesce(btrim(p_data->>'employee_name'),'')='' OR length(p_data->>'employee_name')>100 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 kind:=workspace_employee_id_type(code);
 birth:=nullif(p_data->>'birthday','')::date;started:=nullif(p_data->>'start_date','')::date;
 IF birth<'1900-01-01'::date OR birth>(now() AT TIME ZONE 'Asia/Taipei')::date OR started<'1900-01-01'::date OR (birth IS NOT NULL AND started IS NOT NULL AND birth>started) THEN RAISE EXCEPTION 'WORKSPACE_DATE'; END IF;
 stype:=coalesce(nullif(btrim(p_data->>'staff_type'),''),'store');
 IF stype NOT IN('store','hq') THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF stype='hq' THEN
  unit_raw:=nullif(btrim(coalesce(p_data->>'org_unit_id','')),'');
  IF unit_raw IS NOT NULL THEN
   IF unit_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'WORKSPACE_ORGANIZATION'; END IF;
   unit_id:=unit_raw::uuid;
   IF NOT EXISTS(SELECT 1 FROM organization_units WHERE id=unit_id AND status='active' AND type<>'company') THEN RAISE EXCEPTION 'WORKSPACE_ORGANIZATION'; END IF;
  END IF;
  SELECT id INTO hq_store FROM stores WHERE store_code='0000' ORDER BY is_active DESC,id LIMIT 1;
 END IF;
 -- Same order as promotion writes. Checking every source also protects history-only codes.
 LOCK TABLE store_employees,employee_movement_history,monthly_staff_status IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO cached FROM workspace_employee_create_requests WHERE request_id=p_request;
 IF FOUND THEN
  IF cached.actor_id<>p_actor OR cached.payload IS DISTINCT FROM p_data THEN RAISE EXCEPTION 'WORKSPACE_REQUEST_REUSED'; END IF;
  RETURN cached.result;
 END IF;
 IF EXISTS(SELECT 1 FROM store_employees WHERE upper(btrim(employee_code))=code)
 OR EXISTS(SELECT 1 FROM employee_movement_history WHERE upper(btrim(employee_code))=code)
 OR EXISTS(SELECT 1 FROM monthly_staff_status WHERE upper(btrim(employee_code))=code) THEN RAISE EXCEPTION 'WORKSPACE_DUPLICATE'; END IF;
 INSERT INTO store_employees(employee_code,employee_name,position,current_position,start_date,birthday,employment_type,employment_status,is_active,store_id,staff_type,org_unit_id)
 VALUES(code,btrim(p_data->>'employee_name'),nullif(p_data->>'current_position',''),nullif(p_data->>'current_position',''),started,birth,kind,'active',true,CASE WHEN stype='hq' THEN hq_store END,stype,CASE WHEN stype='hq' THEN unit_id END) RETURNING id INTO employee_id;
 result:=jsonb_build_object('id',employee_id,'employee_code',code,'employment_type',kind,'staff_type',stype,'org_unit_id',CASE WHEN stype='hq' THEN unit_id END);
 INSERT INTO workspace_employee_create_requests(request_id,actor_id,payload,result) VALUES(p_request,p_actor,p_data,result);
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION workspace_employee_create(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION workspace_employee_create(uuid,uuid,jsonb) TO service_role;

-- 編輯快照多回 staff_type、org_unit_id（編輯 API 用它當 expected 核對，所以類別或單位被別人改過會 WORKSPACE_CHANGED）。
CREATE OR REPLACE FUNCTION workspace_employee_edit_state(p_code text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT jsonb_build_object(
  'masters',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM (SELECT id,employee_code,employee_name,start_date,birthday,position,current_position,is_active,employment_status,last_movement_date,staff_type,org_unit_id FROM store_employees WHERE employee_code=p_code) t),'[]'::jsonb),
  'statuses',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY year_month DESC,id) FROM (SELECT id,employee_code,employee_name,position,year_month,monthly_status,start_date FROM monthly_staff_status WHERE employee_code=p_code) t),'[]'::jsonb),
  'movements',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY movement_date DESC,created_at DESC,id) FROM (SELECT id,employee_code,employee_name,movement_type,new_value,movement_date,created_at FROM employee_movement_history WHERE employee_code=p_code) t),'[]'::jsonb)
 );
$$;

-- 編輯員工：data.staff_type（有帶才改；store／hq，否則 WORKSPACE_INVALID）、data.org_unit_id（有帶才改；空字串或 null＝清空；無效單位 WORKSPACE_ORGANIZATION）。
-- 改成 store 一律清空單位；不動 store_id（換門市仍走人員異動）；類別與單位只改在職的主檔列（同員編都已停用時才改全部），停用的舊列不動，避免調店復用舊列時帶回錯的類別；姓名、生日等其他欄位仍同員編全改。單位沒變時不重新驗證（單位日後被停用也能存其他欄位）。兩個欄位都沒帶時行為與舊版完全相同。
CREATE OR REPLACE FUNCTION workspace_employee_edit(p_actor uuid,p_request uuid,p_data jsonb,p_expected jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE cached workspace_employee_edit_requests%rowtype; code text; snapshot jsonb; result jsonb; birth date; started date; changed integer;
 new_name text; new_pos text; m record; updated_months integer:=0; rechecks jsonb:='[]'::jsonb;
 has_type boolean:=false; has_unit boolean:=false; new_type text; unit_id uuid; unit_raw text; any_active boolean;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 code:=p_data->>'employee_code';
 IF coalesce(code,'') !~ '^[A-Z0-9_-]{1,30}$' OR coalesce(btrim(p_data->>'employee_name'),'')='' OR length(p_data->>'employee_name')>100 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 birth:=nullif(p_data->>'birthday','')::date;started:=nullif(p_data->>'start_date','')::date;
 IF birth<'1900-01-01'::date OR birth>(now() AT TIME ZONE 'Asia/Taipei')::date OR started<'1900-01-01'::date OR (birth IS NOT NULL AND started IS NOT NULL AND birth>started) THEN RAISE EXCEPTION 'WORKSPACE_DATE'; END IF;
 has_type:=p_data ? 'staff_type';has_unit:=p_data ? 'org_unit_id';
 IF has_type THEN
  new_type:=nullif(btrim(coalesce(p_data->>'staff_type','')),'');
  IF new_type IS NULL OR new_type NOT IN('store','hq') THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 END IF;
 IF has_unit THEN
  unit_raw:=nullif(btrim(coalesce(p_data->>'org_unit_id','')),'');
  IF unit_raw IS NOT NULL THEN
   IF unit_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'WORKSPACE_ORGANIZATION'; END IF;
   unit_id:=unit_raw::uuid;
   IF new_type IS DISTINCT FROM 'store' AND NOT EXISTS(SELECT 1 FROM organization_units WHERE id=unit_id AND status='active' AND type<>'company') AND NOT EXISTS(SELECT 1 FROM store_employees WHERE employee_code=code AND org_unit_id=unit_id) THEN RAISE EXCEPTION 'WORKSPACE_ORGANIZATION'; END IF;
  END IF;
 END IF;
 LOCK TABLE store_employees,employee_movement_history,monthly_staff_status IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO cached FROM workspace_employee_edit_requests WHERE request_id=p_request;
 IF FOUND THEN
  IF cached.actor_id<>p_actor OR cached.payload IS DISTINCT FROM p_data THEN RAISE EXCEPTION 'WORKSPACE_REQUEST_REUSED'; END IF;
  RETURN cached.result;
 END IF;
 snapshot:=workspace_employee_edit_state(code);
 IF snapshot IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'WORKSPACE_CHANGED'; END IF;
 IF jsonb_array_length(snapshot->'masters')+jsonb_array_length(snapshot->'statuses')+jsonb_array_length(snapshot->'movements')=0 THEN RAISE EXCEPTION 'WORKSPACE_MISSING'; END IF;
 new_name:=btrim(p_data->>'employee_name');new_pos:=nullif(p_data->>'current_position','');
 any_active:=EXISTS(SELECT 1 FROM store_employees WHERE employee_code=code AND is_active IS TRUE);
 -- H.4：階段只屬於新人／行政，且跟升職異動走；改成其他職位就清空，職位不變則保留。
 UPDATE store_employees SET employee_name=new_name,start_date=started,birthday=birth,position=new_pos,current_position=new_pos,
  newbie_level=CASE WHEN new_pos IN('新人','行政') AND current_position IS NOT DISTINCT FROM new_pos THEN newbie_level ELSE NULL END,
  staff_type=CASE WHEN is_active IS TRUE OR NOT any_active THEN coalesce(new_type,staff_type) ELSE staff_type END,
  org_unit_id=CASE WHEN NOT (is_active IS TRUE OR NOT any_active) OR (NOT has_type AND NOT has_unit) THEN org_unit_id WHEN coalesce(new_type,staff_type)='store' THEN NULL WHEN has_unit THEN unit_id ELSE org_unit_id END
 WHERE employee_code=code;
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed=0 THEN
  INSERT INTO store_employees(employee_code,employee_name,position,current_position,start_date,birthday,employment_type,employment_status,is_active,store_id,staff_type,org_unit_id)
  VALUES(code,new_name,new_pos,new_pos,started,birth,'full_time','active',true,null,coalesce(new_type,'store'),CASE WHEN coalesce(new_type,'store')='hq' THEN unit_id END);
 END IF;
 -- 姓名：所有月份同步。
 UPDATE monthly_staff_status SET employee_name=new_name WHERE employee_code=code AND employee_name IS DISTINCT FROM new_name;
 -- 職位：只改未送審、未確認的月份；已送審／已確認的月份不動，記錄到需重新確認清單。
 IF new_pos IS NOT NULL THEN
  FOR m IN SELECT id,store_id,year_month,position,status FROM monthly_staff_status WHERE employee_code=code AND position IS DISTINCT FROM new_pos ORDER BY year_month,id LOOP
   IF workspace_staff_month_locked(m.store_id,m.year_month,m.status) THEN
    PERFORM workspace_monthly_recheck_add(p_actor,code,new_name,m.store_id,m.year_month,m.id,'position',m.position,new_pos,'employee_edit_position','員工管理修改職位，此月份已送審或已確認未更動','employee_edit',p_request::text);
    rechecks:=rechecks||jsonb_build_array(jsonb_build_object('store_id',m.store_id,'year_month',m.year_month,'old',m.position,'new',new_pos));
   ELSE
    UPDATE monthly_staff_status SET position=new_pos WHERE id=m.id;
    updated_months:=updated_months+1;
   END IF;
  END LOOP;
  -- 之前登記的待確認項目，若該月份職位現在已等於新職位（例如改回原職位），自動結案。
  UPDATE monthly_staff_recheck r SET status='resolved',resolved_by=p_actor,resolved_at=now(),updated_at=now()
  WHERE r.employee_code=code AND r.field='position' AND r.reason='employee_edit_position' AND r.status='pending'
   AND EXISTS(SELECT 1 FROM monthly_staff_status s WHERE s.employee_code=code AND s.store_id=r.store_id AND s.year_month=r.year_month AND s.position=new_pos);
 END IF;
 result:=jsonb_build_object('success',true,'employee_code',code,'position_updated_months',updated_months,'recheck_count',jsonb_array_length(rechecks),'recheck',rechecks);
 INSERT INTO workspace_employee_edit_requests(request_id,actor_id,payload,result) VALUES(p_request,p_actor,p_data,result);
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION workspace_employee_edit_state(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION workspace_employee_edit_state(text) TO service_role;
REVOKE ALL ON FUNCTION workspace_employee_edit(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION workspace_employee_edit(uuid,uuid,jsonb,jsonb) TO service_role;

-- 匯入檢查：列可帶 staff_type（'hq'＝總部範本；其他值報錯，沒帶＝store 舊行為）、org_unit_code（總部列選填；有填必須是有效且非公司層的單位代碼）。
-- 總部列的 store_id 可省略（自動用 0000），有帶就必須是 0000；其他檢查（可匯入範圍、重複員編、P02-D 完全重複略過）與舊版相同。
CREATE OR REPLACE FUNCTION public.workspace_employee_import_check(p_rows jsonb,p_visible uuid[]) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb; errors jsonb:='[]'; dups jsonb:='[]'; n int:=0; msg text; sid uuid; dt date; code text; seen text[]:='{}'; stype text; ucode text; hq_sid uuid;
 positions text[]:=ARRAY['總經理','副總經理','資深經理','經理','督導','店長','副店長','主任','資深副理','副理','組長','資深專員','高級專員','專員','出納專員','助理','新人','行政','兼職專員','兼職藥師','兼職藥師專員','兼職助理'];
BEGIN
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows)<1 OR jsonb_array_length(p_rows)>10000 THEN RAISE EXCEPTION 'IMPORT_INVALID';END IF;
 SELECT id INTO hq_sid FROM stores WHERE store_code='0000' ORDER BY is_active DESC,id LIMIT 1;
 FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  n:=n+1;msg:=NULL;code:=r->>'employee_code';
  BEGIN
   IF code LIKE 'FKI%' THEN RAISE EXCEPTION '實習生不納入系統，員編不可為 FKI 開頭';END IF;
   IF NOT workspace_employee_id_valid(code) THEN RAISE EXCEPTION '員編格式錯誤，正確格式：FK+4碼數字、FKF+5碼數字、FKPT+3碼數字';END IF;
   IF nullif(btrim(r->>'employee_name'),'') IS NULL OR length(r->>'employee_name')>200 OR nullif(btrim(r->>'position'),'') IS NULL OR length(r->>'position')>100 THEN RAISE EXCEPTION '欄位不完整或姓名、職位過長';END IF;
   IF NOT (r->>'position'=ANY(positions)) THEN RAISE EXCEPTION '職位不在公司職位清單內';END IF;
   stype:=coalesce(nullif(btrim(r->>'staff_type'),''),'store');
   IF stype NOT IN('store','hq') THEN RAISE EXCEPTION '人員類別不正確';END IF;
   sid:=(r->>'store_id')::uuid;dt:=(r->>'start_date')::date;
   IF dt IS NULL OR r->>'start_date' !~ '^\d{4}-\d{2}-\d{2}$' OR dt<'1900-01-01' OR dt>'2099-12-31' THEN RAISE EXCEPTION '到職日期不正確';END IF;
   IF stype='hq' THEN
    IF sid IS NULL THEN sid:=hq_sid;END IF;
    IF sid IS NULL OR NOT EXISTS(SELECT 1 FROM stores WHERE id=sid AND store_code='0000') THEN RAISE EXCEPTION '總部人員必須放在總部（門市代號 0000）';END IF;
    ucode:=nullif(btrim(coalesce(r->>'org_unit_code','')),'');
    IF ucode IS NOT NULL AND NOT EXISTS(SELECT 1 FROM organization_units ou WHERE upper(ou.code)=upper(ucode) AND ou.status='active' AND ou.type<>'company') THEN RAISE EXCEPTION '單位代碼不存在、已停用或是公司層級';END IF;
   END IF;
   IF sid IS NULL OR NOT(sid=ANY(coalesce(p_visible,'{}'::uuid[]))) OR NOT EXISTS(SELECT 1 FROM stores WHERE id=sid AND is_active=true) THEN RAISE EXCEPTION '門市不在可匯入範圍或已停用';END IF;
   IF code=ANY(seen) THEN RAISE EXCEPTION '檔案內員編重複';END IF;
   -- D.1：完全重複（員編、門市、姓名、職位、到職日都相同）且已存在的列自動略過並列在結果；其餘已存在的員編仍是錯誤。
   IF EXISTS(SELECT 1 FROM store_employees WHERE upper(btrim(employee_code))=code) THEN
    IF EXISTS(SELECT 1 FROM store_employees WHERE upper(btrim(employee_code))=code AND store_id=sid AND employee_name=btrim(r->>'employee_name') AND coalesce(current_position,position)=r->>'position' AND start_date=dt) THEN
     dups:=dups||jsonb_build_array(jsonb_build_object('row',coalesce(r->>'row',n::text),'employee_code',code,'message','員工已存在且內容完全相同，將自動略過'));
     seen:=array_append(seen,code);CONTINUE;
    END IF;
    RAISE EXCEPTION '員編已存在，不會覆寫既有資料';
   END IF;
  EXCEPTION WHEN OTHERS THEN msg:=SQLERRM;END;
  seen:=array_append(seen,code);
  IF msg IS NOT NULL THEN errors:=errors||jsonb_build_array(jsonb_build_object('row',coalesce(r->>'row',n::text),'message',msg));END IF;
 END LOOP;
 RETURN jsonb_build_object('valid',jsonb_array_length(errors)=0,'errors',errors,'duplicates',dups);
END;$$;

CREATE OR REPLACE FUNCTION public.workspace_employee_import_save(p_actor uuid,p_request uuid,p_rows jsonb,p_visible uuid[]) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cached workspace_employee_import_receipts; checked jsonb; result jsonb; r jsonb; total int:=0; skipped jsonb:='[]'; stype text; ucode text; unit_id uuid; hq_sid uuid; sid uuid;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL THEN RAISE EXCEPTION 'IMPORT_INVALID';END IF;
 LOCK TABLE workspace_employee_import_receipts IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO cached FROM workspace_employee_import_receipts WHERE request_id=p_request;
 IF FOUND THEN
  IF cached.actor_id<>p_actor OR cached.payload IS DISTINCT FROM p_rows THEN RAISE EXCEPTION 'IMPORT_REQUEST_REUSED';END IF;
  RETURN cached.result;
 END IF;
 LOCK TABLE stores IN SHARE MODE;
 LOCK TABLE store_employees IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE organization_units IN SHARE MODE;
 checked:=workspace_employee_import_check(p_rows,p_visible);
 IF NOT (checked->>'valid')::boolean THEN RAISE EXCEPTION 'IMPORT_CONFLICT';END IF;
 SELECT id INTO hq_sid FROM stores WHERE store_code='0000' ORDER BY is_active DESC,id LIMIT 1;
 FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(checked->'duplicates') d WHERE d->>'row'=coalesce(r->>'row','')) THEN skipped:=skipped||jsonb_build_array(jsonb_build_object('row',r->>'row','employee_code',r->>'employee_code'));CONTINUE;END IF;
  stype:=coalesce(nullif(btrim(r->>'staff_type'),''),'store');unit_id:=NULL;sid:=(r->>'store_id')::uuid;
  IF stype='hq' THEN
   sid:=coalesce(sid,hq_sid);ucode:=nullif(btrim(coalesce(r->>'org_unit_code','')),'');
   IF ucode IS NOT NULL THEN SELECT ou.id INTO unit_id FROM organization_units ou WHERE upper(ou.code)=upper(ucode) AND ou.status='active' AND ou.type<>'company'; END IF;
  END IF;
  INSERT INTO store_employees(store_id,employee_code,employee_name,position,current_position,start_date,employment_type,is_active,employment_status,staff_type,org_unit_id)
  VALUES(sid,r->>'employee_code',r->>'employee_name',r->>'position',r->>'position',(r->>'start_date')::date,workspace_employee_id_type(r->>'employee_code'),true,'active',stype,unit_id);
  total:=total+1;
 END LOOP;
 result:=jsonb_build_object('success',true,'imported',total,'skipped',skipped,'requestId',p_request);
 INSERT INTO workspace_employee_import_receipts(request_id,actor_id,payload,result) VALUES(p_request,p_actor,p_rows,result);
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION public.workspace_employee_import_check(jsonb,uuid[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.workspace_employee_import_save(uuid,uuid,jsonb,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_import_check(jsonb,uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_employee_import_save(uuid,uuid,jsonb,uuid[]) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
