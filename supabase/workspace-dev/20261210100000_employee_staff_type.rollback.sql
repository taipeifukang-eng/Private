-- Rollback of 20261210100000_employee_staff_type.sql：刪觸發器 A／B 與其函式，把 5 個員工函式還原成「套用前的 DEV 生效版」，再刪 staff_type、org_unit_id 欄位（欄位內的類別與單位資料會消失）。
-- 還原的版本：create＝20261105200000_w05_employee_id_rule、edit_state＝20261029210000_vue_employee_edit、edit＝20261105200100_w05_employee_edit_recheck、import_check／import_save＝20261106200000_p02_d_batch_transfer。
-- 若同時套用了 DEV 測試總部 seed（20261210100500），先還原 seed 之前，要先把掛在 0000 的員工列處理掉。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TRIGGER IF EXISTS workspace_employee_staff_type_sync ON public.store_employees;
DROP TRIGGER IF EXISTS workspace_employee_staff_type_from_onboarding ON public.employee_movement_history;
DROP FUNCTION IF EXISTS public.workspace_employee_staff_type_sync();
DROP FUNCTION IF EXISTS public.workspace_employee_staff_type_from_onboarding();

CREATE OR REPLACE FUNCTION workspace_employee_create(p_actor uuid,p_request uuid,p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE cached workspace_employee_create_requests%rowtype; code text; employee_id uuid; result jsonb; birth date; started date; kind text;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 code:=p_data->>'employee_code';
 IF NOT workspace_employee_id_valid(code) OR coalesce(btrim(p_data->>'employee_name'),'')='' OR length(p_data->>'employee_name')>100 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 kind:=workspace_employee_id_type(code);
 birth:=nullif(p_data->>'birthday','')::date;started:=nullif(p_data->>'start_date','')::date;
 IF birth<'1900-01-01'::date OR birth>(now() AT TIME ZONE 'Asia/Taipei')::date OR started<'1900-01-01'::date OR (birth IS NOT NULL AND started IS NOT NULL AND birth>started) THEN RAISE EXCEPTION 'WORKSPACE_DATE'; END IF;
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
 INSERT INTO store_employees(employee_code,employee_name,position,current_position,start_date,birthday,employment_type,employment_status,is_active,store_id)
 VALUES(code,btrim(p_data->>'employee_name'),nullif(p_data->>'current_position',''),nullif(p_data->>'current_position',''),started,birth,kind,'active',true,null) RETURNING id INTO employee_id;
 result:=jsonb_build_object('id',employee_id,'employee_code',code,'employment_type',kind);
 INSERT INTO workspace_employee_create_requests(request_id,actor_id,payload,result) VALUES(p_request,p_actor,p_data,result);
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION workspace_employee_create(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION workspace_employee_create(uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION workspace_employee_edit_state(p_code text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT jsonb_build_object(
  'masters',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM (SELECT id,employee_code,employee_name,start_date,birthday,position,current_position,is_active,employment_status,last_movement_date FROM store_employees WHERE employee_code=p_code) t),'[]'::jsonb),
  'statuses',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY year_month DESC,id) FROM (SELECT id,employee_code,employee_name,position,year_month,monthly_status,start_date FROM monthly_staff_status WHERE employee_code=p_code) t),'[]'::jsonb),
  'movements',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY movement_date DESC,created_at DESC,id) FROM (SELECT id,employee_code,employee_name,movement_type,new_value,movement_date,created_at FROM employee_movement_history WHERE employee_code=p_code) t),'[]'::jsonb)
 );
$$;
REVOKE ALL ON FUNCTION workspace_employee_edit_state(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION workspace_employee_edit_state(text) TO service_role;

CREATE OR REPLACE FUNCTION workspace_employee_edit(p_actor uuid,p_request uuid,p_data jsonb,p_expected jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE cached workspace_employee_edit_requests%rowtype; code text; snapshot jsonb; result jsonb; birth date; started date; changed integer;
 new_name text; new_pos text; m record; updated_months integer:=0; rechecks jsonb:='[]'::jsonb;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 code:=p_data->>'employee_code';
 IF coalesce(code,'') !~ '^[A-Z0-9_-]{1,30}$' OR coalesce(btrim(p_data->>'employee_name'),'')='' OR length(p_data->>'employee_name')>100 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 birth:=nullif(p_data->>'birthday','')::date;started:=nullif(p_data->>'start_date','')::date;
 IF birth<'1900-01-01'::date OR birth>(now() AT TIME ZONE 'Asia/Taipei')::date OR started<'1900-01-01'::date OR (birth IS NOT NULL AND started IS NOT NULL AND birth>started) THEN RAISE EXCEPTION 'WORKSPACE_DATE'; END IF;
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
 -- H.4：階段只屬於新人／行政，且跟升職異動走；改成其他職位就清空，職位不變則保留。
 UPDATE store_employees SET employee_name=new_name,start_date=started,birthday=birth,position=new_pos,current_position=new_pos,
  newbie_level=CASE WHEN new_pos IN('新人','行政') AND current_position IS NOT DISTINCT FROM new_pos THEN newbie_level ELSE NULL END WHERE employee_code=code;
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed=0 THEN
  INSERT INTO store_employees(employee_code,employee_name,position,current_position,start_date,birthday,employment_type,employment_status,is_active,store_id)
  VALUES(code,new_name,new_pos,new_pos,started,birth,'full_time','active',true,null);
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
REVOKE ALL ON FUNCTION workspace_employee_edit(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION workspace_employee_edit(uuid,uuid,jsonb,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.workspace_employee_import_check(p_rows jsonb,p_visible uuid[]) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb; errors jsonb:='[]'; dups jsonb:='[]'; n int:=0; msg text; sid uuid; dt date; code text; seen text[]:='{}';
 positions text[]:=ARRAY['總經理','副總經理','資深經理','經理','督導','店長','副店長','主任','資深副理','副理','組長','資深專員','高級專員','專員','出納專員','助理','新人','行政','兼職專員','兼職藥師','兼職藥師專員','兼職助理'];
BEGIN
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows)<1 OR jsonb_array_length(p_rows)>10000 THEN RAISE EXCEPTION 'IMPORT_INVALID';END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  n:=n+1;msg:=NULL;code:=r->>'employee_code';
  BEGIN
   IF code LIKE 'FKI%' THEN RAISE EXCEPTION '實習生不納入系統，員編不可為 FKI 開頭';END IF;
   IF NOT workspace_employee_id_valid(code) THEN RAISE EXCEPTION '員編格式錯誤，正確格式：FK+4碼數字、FKF+5碼數字、FKPT+3碼數字';END IF;
   IF nullif(btrim(r->>'employee_name'),'') IS NULL OR length(r->>'employee_name')>200 OR nullif(btrim(r->>'position'),'') IS NULL OR length(r->>'position')>100 THEN RAISE EXCEPTION '欄位不完整或姓名、職位過長';END IF;
   IF NOT (r->>'position'=ANY(positions)) THEN RAISE EXCEPTION '職位不在公司職位清單內';END IF;
   sid:=(r->>'store_id')::uuid;dt:=(r->>'start_date')::date;
   IF dt IS NULL OR r->>'start_date' !~ '^\d{4}-\d{2}-\d{2}$' OR dt<'1900-01-01' OR dt>'2099-12-31' THEN RAISE EXCEPTION '到職日期不正確';END IF;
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
DECLARE cached workspace_employee_import_receipts; checked jsonb; result jsonb; r jsonb; total int:=0; skipped jsonb:='[]';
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
 checked:=workspace_employee_import_check(p_rows,p_visible);
 IF NOT (checked->>'valid')::boolean THEN RAISE EXCEPTION 'IMPORT_CONFLICT';END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(checked->'duplicates') d WHERE d->>'row'=coalesce(r->>'row','')) THEN skipped:=skipped||jsonb_build_array(jsonb_build_object('row',r->>'row','employee_code',r->>'employee_code'));CONTINUE;END IF;
  INSERT INTO store_employees(store_id,employee_code,employee_name,position,current_position,start_date,employment_type,is_active,employment_status)
  VALUES((r->>'store_id')::uuid,r->>'employee_code',r->>'employee_name',r->>'position',r->>'position',(r->>'start_date')::date,workspace_employee_id_type(r->>'employee_code'),true,'active');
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

DROP INDEX IF EXISTS public.idx_store_employees_staff_type;
DROP INDEX IF EXISTS public.idx_store_employees_org_unit_id;
ALTER TABLE public.store_employees DROP CONSTRAINT IF EXISTS store_employees_staff_type_check;
ALTER TABLE public.store_employees DROP CONSTRAINT IF EXISTS store_employees_org_unit_id_fkey;
ALTER TABLE public.store_employees DROP COLUMN IF EXISTS staff_type;
ALTER TABLE public.store_employees DROP COLUMN IF EXISTS org_unit_id;
NOTIFY pgrst,'reload schema';
COMMIT;
