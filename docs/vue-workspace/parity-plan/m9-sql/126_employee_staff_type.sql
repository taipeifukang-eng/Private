-- 正式區補丁 126「員工管理：門市人員／總部人員分類」（2026-12-10 寫好；2026-12-10 使用者確認回填名單後已套用到正式區）。
-- 內容與 DEV 遷移 supabase/workspace-dev/20261210100000_employee_staff_type.sql 相同（DEV 已實跑，含觸發器、函式與回填的實測；DEV 專用的測試用 0000 seed 不在本補丁內）。規格：docs/vue-workspace/parity-plan/employee-staff-type-spec.md。
-- 白話：store_employees 新增「人員類別 staff_type（store／hq）」與「所屬單位 org_unit_id（組織單位，可空白）」。
--      觸發器 A：新增員工、或 store_id 真的有變時，類別跟著門市走（0000＝hq；其他門市＝store 並清空單位；store_id 為 NULL 保留寫入值；只改其他欄位不動，所以編輯頁手動改的類別會保留）。
--      觸發器 B：異動歷史新增「組織入職」（備註含「任職組織:<代碼> <名稱>」）時，同員編、store_id 為 NULL 的員工列設為 hq 並帶入單位（所以不必替換 workspace_movement_save，補丁 97 的 md5 守衛維持不動）。
--      回填：掛在 0000 的列＝hq；store_id 為 NULL 且有「任職組織:」入職備註＝hq；其餘 store。hq 的單位依序找：有效的主要組織成員身分 → 備註單位代碼 → profiles.department 完全等於某有效單位名稱 → 留空。
--           只會把「store 且沒單位」的列往 hq 補，不會覆蓋人工改過的類別；可重複執行。**套用前先跑 126_employee_staff_type.backfill-preview.readonly.sql，把名單與異常（同員編多筆在職列、hq 但無單位、4 位督導在 0000 的舊「新人」列）交給使用者確認。**
--      替換 5 個既有函式（簽章都不變，新欄位走 JSON，備份鍵 staff_type:）：workspace_employee_create（加 data.staff_type／data.org_unit_id）、workspace_employee_edit_state（masters 多回 staff_type、org_unit_id）、
--           workspace_employee_edit（可改類別與單位；改 store 清空單位；不動 store_id）、workspace_employee_import_check／import_save（列可帶 staff_type='hq'、org_unit_code；總部列放 0000）。
-- 前置：補丁 15（員工管理：員編規則、編輯重新確認）已套用，且組織表（organization_units、organization_memberships）已存在（下面的前置檢查會確認）；本補丁不動月結狀態、獎金、roster recompute。
-- 注意：匯入函式的基底取 DEV 現行版（P02-D：完全重複列自動略過並回報 duplicates）。若正式區目前仍是補丁 15 的舊版匯入函式（md5 7f5de90d…／f3370e0f…），本補丁會一併換成含「重複略過」的版本，API 要能處理回傳的 duplicates／skipped 欄位。
-- 守衛：5 個函式的現行 md5 必須是已知版本（補丁 15 版或 DEV 版）；已經是本版（內容含 staff_type）就略過檢查與備份，所以可重複執行。不是預期版本會整支中止、未做任何修改。
-- 還原：126_employee_staff_type.rollback.sql（函式換回備份、刪觸發器與欄位；欄位內的類別與單位資料會消失）。驗證：126_employee_staff_type.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ================================================================ 0. 前置檢查與 md5 守衛
DO $pre$
BEGIN
  IF to_regclass('public.store_employees') IS NULL OR to_regclass('public.stores') IS NULL OR to_regclass('public.organization_units') IS NULL
     OR to_regclass('public.organization_memberships') IS NULL OR to_regclass('public.employee_movement_history') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要 store_employees、stores、organization_units、organization_memberships、employee_movement_history、profiles';
  END IF;
  IF to_regprocedure('public.workspace_employee_id_valid(text)') IS NULL OR to_regprocedure('public.workspace_employee_id_type(text)') IS NULL
     OR to_regclass('public.workspace_employee_create_requests') IS NULL OR to_regclass('public.workspace_employee_edit_requests') IS NULL OR to_regclass('public.workspace_employee_import_receipts') IS NULL
     OR to_regclass('public.monthly_staff_recheck') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請先套用補丁 15（員工管理）';
  END IF;
END $pre$;

DO $guard$
DECLARE
  v text;
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('workspace_employee_create(uuid,uuid,jsonb)', ARRAY['b05ccc6b14aa9ddb3a21c38046a8334d', '0ab1d520ae7a9be12da5e8f9211e69ee']),
    ('workspace_employee_edit_state(text)', ARRAY['2ec85588fdd220c5ec88f23b311fb393']),
    ('workspace_employee_edit(uuid,uuid,jsonb,jsonb)', ARRAY['0ff3969fa3b67cb7107979560181cace', 'aa5e004fefa1b57a8f0819f181b8199b']),
    ('workspace_employee_import_check(jsonb,uuid[])', ARRAY['7f5de90da0221baa1b76c7740c0dceda', '6c7a29ca7b41e5288b19c264eb1b5420']),
    ('workspace_employee_import_save(uuid,uuid,jsonb,uuid[])', ARRAY['f3370e0f8a3be776dcdfbd75b4970f57', '761e800fd402c3f83f9e9611deab643d'])
  ) AS t(sig, expect) LOOP
    SELECT prosrc INTO v FROM pg_proc WHERE oid = to_regprocedure('public.' || r.sig);
    IF v IS NULL THEN RAISE EXCEPTION '找不到函式 %，已中止、未做任何修改', r.sig; END IF;
    IF position('staff_type' IN v) = 0 AND NOT (md5(replace(v, E'\r', '')) = ANY (r.expect)) THEN
      RAISE EXCEPTION '% 不是預期版本（目前 md5 = %），已中止、未做任何修改', r.sig, md5(replace(v, E'\r', ''));
    END IF;
  END LOOP;
END $guard$;

-- 備份前一版函式定義（只在現行是舊版時備份；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'staff_type:' || t.sig, pg_get_functiondef(p.oid)
FROM (VALUES
    ('workspace_employee_create(uuid,uuid,jsonb)', ARRAY['b05ccc6b14aa9ddb3a21c38046a8334d', '0ab1d520ae7a9be12da5e8f9211e69ee']),
    ('workspace_employee_edit_state(text)', ARRAY['2ec85588fdd220c5ec88f23b311fb393']),
    ('workspace_employee_edit(uuid,uuid,jsonb,jsonb)', ARRAY['0ff3969fa3b67cb7107979560181cace', 'aa5e004fefa1b57a8f0819f181b8199b']),
    ('workspace_employee_import_check(jsonb,uuid[])', ARRAY['7f5de90da0221baa1b76c7740c0dceda', '6c7a29ca7b41e5288b19c264eb1b5420']),
    ('workspace_employee_import_save(uuid,uuid,jsonb,uuid[])', ARRAY['f3370e0f8a3be776dcdfbd75b4970f57', '761e800fd402c3f83f9e9611deab643d'])
) AS t(sig, expect)
JOIN pg_proc p ON p.oid = to_regprocedure('public.' || t.sig)
WHERE position('staff_type' IN p.prosrc) = 0 AND md5(replace(p.prosrc, E'\r', '')) = ANY (t.expect)
ON CONFLICT (name) DO NOTHING;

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

-- ================================================================ 4.5 4 位督導在 0000 的舊「新人」列停用（規格 4.5；只動員編在這 4 個、門市為 0000、職位為新人的列；不刪除；他們「督導」那一列保留）
UPDATE public.store_employees e SET is_active = false
FROM public.stores s
WHERE s.id = e.store_id AND s.store_code = '0000' AND e.employee_code IN ('FK0195','FK0199','FK0359','FK0385')
  AND coalesce(e.current_position, e.position) = '新人' AND e.is_active IS TRUE;

-- ================================================================ 4.6 總部人員所屬單位：以使用者 2026-12-10 在確認頁逐人指定的為準（https://claude.ai/artifact/6g7ctbzx3dSBnc7k6cu79R，assign/v1，78 人，77 人有單位、1 人留空；2026-12-10 18:37 版）
-- 白話：這 78 個員編「在職的總部列」的所屬單位，一律改成下表指定的單位；表中為 NULL 的人清成空白（覆蓋上面第 4 段自動對到的結果）。
-- 只在欄位剛新增的那一次執行（與第 4 段相同），重跑不會覆蓋之後在員工編輯頁改過的單位。表中任一單位代碼在正式區找不到有效單位就整支中止、不做任何修改。
-- 註：正式區套用時 FK0001 仍為留空，使用者 18:37 改選 GM01 後已於 2026-12-10 單獨補寫（只更新該員在職 hq 列）。
-- 留空的人（之後在員工編輯頁補）：FK1275（林孟樺，新部門稽核室，組織樹尚未建立）。
CREATE TEMP TABLE _staff_type_assign(employee_code text PRIMARY KEY, unit_code text) ON COMMIT DROP;
INSERT INTO _staff_type_assign(employee_code, unit_code) VALUES
  ('FK0001','GM01'),('FK0002','GM01'),('FK0039','FA01002'),('FK0052','SD01'),('FK0112','PD01001'),('FK0171','SD02'),
  ('FK0188','MD01'),('FK0235','PD01'),('FK0240','GM01'),('FK0253','PD01002'),('FK0260','PD01002'),('FK0283','HR01'),
  ('FK0299','LD01001'),('FK0308','PD01003'),('FK0315','LD01001'),('FK0334','MD01003'),('FK0369','LD01002'),('FK0423','MD01001'),
  ('FK0426','PD01002'),('FK0489','AD01003'),('FK0517','PD01002'),('FK0523','LD01001'),('FK0533','LD01002'),('FK0547','HR01002'),
  ('FK0656','FD01'),('FK0705','HR01002'),('FK0713','PD01001'),('FK0733','LD01001'),('FK0736','FA01001'),('FK0748','AD01003'),
  ('FK0768','PD01002'),('FK0791','AD01004'),('FK0816','LD01002'),('FK0822','PD01003'),('FK0823','PD01003'),('FK0826','MD01001'),
  ('FK0835','LD01001'),('FK0839','MD01003'),('FK0846','HR01002'),('FK0856','HR01003'),('FK0878','FA01002'),('FK0886','FA01001'),
  ('FK0900','PD01003'),('FK0917','FA01003'),('FK0921','HR01002'),('FK0941','FA01003'),('FK0943','FA01002'),('FK0966','LD01001'),
  ('FK0973','LD01001'),('FK0975','PD01001'),('FK0977','MD01002'),('FK0983','PD01002'),('FK0986','FA01002'),('FK0990','LD01001'),
  ('FK0993','FA01001'),('FK1008','FA01001'),('FK1017','LD01002'),('FK1032','PD01003'),('FK1040','FA01001'),('FK1049','AD01004'),
  ('FK1051','MD01002'),('FK1082','BD01001'),('FK1084','HR01002'),('FK1086','LD01001'),('FK1102','HR01001'),('FK1116','LD01002'),
  ('FK1130','FA01002'),('FK1133','LD01002'),('FK1138','LD01001'),('FK1221','BD01001'),('FK1225','PD01003'),('FK1239','FA01003'),
  ('FK1250','FA01001'),('FK1261','PD01003'),('FK1268','AD01002'),('FK1273','HR01004'),('FK1275',NULL),('FK1289','FA01003');
DO $asg$
DECLARE bad text;
BEGIN
  IF NOT (SELECT fresh FROM _staff_type_fresh) THEN RETURN; END IF;
  SELECT string_agg(a.unit_code, '、') INTO bad FROM _staff_type_assign a
  WHERE a.unit_code IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.organization_units u WHERE u.code = a.unit_code AND u.status = 'active' AND u.type <> 'company');
  IF bad IS NOT NULL THEN RAISE EXCEPTION '指定單位在正式區找不到有效單位：%，已中止、未做任何修改', bad; END IF;
END $asg$;
UPDATE public.store_employees e SET org_unit_id = u.id
FROM _staff_type_assign a LEFT JOIN public.organization_units u ON u.code = a.unit_code AND u.status = 'active' AND u.type <> 'company'
WHERE e.employee_code = a.employee_code AND e.staff_type = 'hq' AND e.is_active IS TRUE
  AND e.org_unit_id IS DISTINCT FROM u.id AND (SELECT fresh FROM _staff_type_fresh);

-- ================================================================ 5. 函式（簽章不變）
-- 新增員工：data.staff_type（store／hq，預設 store）、data.org_unit_id（只在 hq 有效，可空白；必須是有效且非公司層的單位，否則 WORKSPACE_ORGANIZATION）。
CREATE OR REPLACE FUNCTION public.workspace_employee_create(p_actor uuid,p_request uuid,p_data jsonb) RETURNS jsonb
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
CREATE OR REPLACE FUNCTION public.workspace_employee_edit_state(p_code text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT jsonb_build_object(
  'masters',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM (SELECT id,employee_code,employee_name,start_date,birthday,position,current_position,is_active,employment_status,last_movement_date,staff_type,org_unit_id FROM store_employees WHERE employee_code=p_code) t),'[]'::jsonb),
  'statuses',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY year_month DESC,id) FROM (SELECT id,employee_code,employee_name,position,year_month,monthly_status,start_date FROM monthly_staff_status WHERE employee_code=p_code) t),'[]'::jsonb),
  'movements',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY movement_date DESC,created_at DESC,id) FROM (SELECT id,employee_code,employee_name,movement_type,new_value,movement_date,created_at FROM employee_movement_history WHERE employee_code=p_code) t),'[]'::jsonb)
 );
$$;

-- 編輯員工：data.staff_type（有帶才改；store／hq，否則 WORKSPACE_INVALID）、data.org_unit_id（有帶才改；空字串或 null＝清空；無效單位 WORKSPACE_ORGANIZATION）。
-- 改成 store 一律清空單位；不動 store_id（換門市仍走人員異動）；類別與單位只改在職的主檔列（同員編都已停用時才改全部），停用的舊列不動，避免調店復用舊列時帶回錯的類別；姓名、生日等其他欄位仍同員編全改。單位沒變時不重新驗證（單位日後被停用也能存其他欄位）。兩個欄位都沒帶時行為與舊版完全相同。
CREATE OR REPLACE FUNCTION public.workspace_employee_edit(p_actor uuid,p_request uuid,p_data jsonb,p_expected jsonb) RETURNS jsonb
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
