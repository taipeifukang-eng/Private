-- M9 正式區補丁 167：調店新建員工主檔時帶到職日等欄位（2026-12-18 健檢「主檔應有值」設計 第 2 節＋使用者決定 U1）。
-- **只寫檔未套用，不連正式區；套用要使用者逐次同意。** 本檔只改兩支函式、不改任何資料；補回資料在 167b_transfer_start_date_backfill_data.sql（寫入，需另行同意）。
-- 套用順序：167 → 168 → 166（補丁編號不等於套用順序）。補丁 168 會以本檔的 auto_handle_employee_movement() 為底再改升職分支。
-- 白話：
--   問題：正式區調店後新店主檔列的到職日、生日是空的（今天 46 位在職者到職日空白）。
--   實測結論（2026-12-18，DEV 補建與正式區同樣的函式與兩個觸發器後實測，詳見 verify 檔註解）：
--     * 舊版路由（app/api/store-transfer-requests/[id]/confirm、employee-movements/batch）只寫一筆 employee_movement_history，
--       新店列是觸發器 auto_handle_employee_movement() 的 store_transfer 分支建的；它的 INSERT 沒有帶 start_date、birthday、user_id、newbie_level、last_promotion_date，所以新列這些欄位全空。
--       正式區 46 位到職日空白者全是這種形狀（新列 created_at = updated_at、生日也空），44 位對應有已確認的調店申請（走舊版路由）。
--     * 新版 workspace_transfer_confirm 的 target 是「寫異動歷史前」查的；寫歷史時觸發器已經建好新店列，之後它又 INSERT 了一次完整列，
--       結果是新店出現兩筆在職列（一筆觸發器建的缺欄位、一筆完整）。正式區目前沒有這種重複（只有 2 組歷史上的同店同員編重複，與本補丁無關），因為新版確認功能尚未在正式區上線。
--   修正：
--     (1) auto_handle_employee_movement() 整支 CREATE OR REPLACE（以正式區現行本文為底，其他分支不變）：
--         - store_transfer：新店沒有列時，從「同員編、非在職、last_movement_date 最新」的舊列複製職位等欄位，另帶 user_id、birthday、newbie_level、last_promotion_date，
--           start_date = 同員編所有列非空到職日的最小值，全空則取入職異動（有門市者）最早日；新店已有列時，這五個欄位只在空值時補，不覆蓋。
--           user_id 只在沒有其他員編的在職列用同一個 user_id 時才帶。
--         - onboarding（U1）：已存在的列不再把職位改成「新人」、僱用型態改成 full_time、到職日改成異動日（只補空值）；新建列 FKPT 員編建為兼職（兼職助理／兼職藥師、part_time），與 workspace_movement_save 一致。
--     (2) workspace_transfer_confirm：寫完異動歷史後重新查新店列；已有（觸發器建的）就只補空欄位，沒有才 INSERT 完整列；新店原本就有列時維持整列以原店為準，但原店欄位為空時不洗掉新店既有值。
--   兩個重複觸發器（trg_auto_handle_employee_movement、trigger_auto_handle_movement）本補丁不動，由補丁 168 處理；本檔的函式可重複執行。
-- 前置守衛：兩支函式本文（忽略 CR）md5 必須是正式區 2026-12-18 現行版（auto 39c44835e54fb9a33ac9db58602906b9、confirm 126542bf046e14d68471f43eacaeaa54）或本版（auto 0881497951b27535771aee98f50cd7b2、confirm 0ceedeb24c522fcbb9b8f47196576378），否則整批中止。
-- 備份：舊函式完整定義存 public._m9_backup_167_fn（只在目前是舊版時備份、已有就不覆蓋）。
-- 預檢（唯讀）：167_transfer_start_date_backfill.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE h_auto text; h_conf text;
BEGIN
  IF to_regprocedure('public.auto_handle_employee_movement()') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 auto_handle_employee_movement()'; END IF;
  IF to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_transfer_confirm'; END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO h_auto FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()');
  SELECT md5(replace(prosrc,E'\r','')) INTO h_conf FROM pg_proc WHERE oid = to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)');
  IF h_auto NOT IN ('39c44835e54fb9a33ac9db58602906b9','0881497951b27535771aee98f50cd7b2') THEN RAISE EXCEPTION '前置檢查失敗：auto_handle_employee_movement 本文 md5=%，不是 2026-12-18 現行版也不是 167 版，已中止、未做任何修改', h_auto; END IF;
  IF h_conf NOT IN ('126542bf046e14d68471f43eacaeaa54','0ceedeb24c522fcbb9b8f47196576378') THEN RAISE EXCEPTION '前置檢查失敗：workspace_transfer_confirm 本文 md5=%，不是 2026-12-18 現行版也不是 167 版，已中止、未做任何修改', h_conf; END IF;

  CREATE TABLE IF NOT EXISTS public._m9_backup_167_fn (
    name text PRIMARY KEY, definition text NOT NULL, prosrc_md5 text NOT NULL, backed_up_at timestamptz NOT NULL DEFAULT now());
  ALTER TABLE public._m9_backup_167_fn ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_167_fn FROM PUBLIC, anon, authenticated;
  IF h_auto = '39c44835e54fb9a33ac9db58602906b9' THEN
    INSERT INTO public._m9_backup_167_fn(name, definition, prosrc_md5)
    VALUES ('auto_handle_employee_movement', pg_get_functiondef(to_regprocedure('public.auto_handle_employee_movement()')), h_auto) ON CONFLICT (name) DO NOTHING;
  END IF;
  IF h_conf = '126542bf046e14d68471f43eacaeaa54' THEN
    INSERT INTO public._m9_backup_167_fn(name, definition, prosrc_md5)
    VALUES ('workspace_transfer_confirm', pg_get_functiondef(to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)')), h_conf) ON CONFLICT (name) DO NOTHING;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.auto_handle_employee_movement()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  target_year_month TEXT;
  from_store_name TEXT;
  to_store_name TEXT;
  to_store_id UUID;
  -- 補丁 167：調店新建／補齊主檔欄位用
  v_src store_employees%ROWTYPE;
  v_sd store_employees.start_date%TYPE;
  v_bd store_employees.birthday%TYPE;
  v_nl store_employees.newbie_level%TYPE;
  v_lp store_employees.last_promotion_date%TYPE;
  v_uid store_employees.user_id%TYPE;
  v_part boolean;
BEGIN
  -- 計算異動生效的年月 (YYYY-MM 格式)
  target_year_month := TO_CHAR(NEW.movement_date, 'YYYY-MM');
  
  -- 根據異動類型執行不同操作
  CASE NEW.movement_type
    WHEN 'onboarding' THEN
      -- 入職：在指定門市建立員工記錄
      -- 檢查是否已有該員工在該門市的記錄
      IF EXISTS (
        SELECT 1 FROM store_employees 
        WHERE employee_code = NEW.employee_code 
        AND store_id = NEW.store_id
      ) THEN
        -- 補丁 167（U1）：已存在的列只更新在職狀態與異動資訊；職位、到職日、僱用型態只補空值，不再覆蓋
        -- （新路徑 workspace_movement_save 已先建好列，舊版這裡會把兼職改成「新人／full_time」、到職日改成異動日）。
        UPDATE store_employees
        SET 
          is_active = true,
          employment_status = 'active',
          position = COALESCE(NULLIF(position, ''), '新人'),
          current_position = COALESCE(NULLIF(current_position, ''), NULLIF(position, ''), '新人'),
          start_date = COALESCE(start_date, NEW.movement_date),
          employment_type = COALESCE(employment_type, 'full_time'),
          last_movement_date = NEW.movement_date,
          last_movement_type = 'onboarding'
        WHERE 
          employee_code = NEW.employee_code
          AND store_id = NEW.store_id;
      ELSE
        -- 建立新員工記錄（補丁 167：FKPT 員編建為兼職，與 workspace_movement_save 一致）
        v_part := NEW.employee_code LIKE 'FKPT%';
        INSERT INTO store_employees (
          employee_code, employee_name, store_id, position, current_position,
          is_pharmacist, is_active, employment_status, employment_type,
          start_date, last_movement_date, last_movement_type
        )
        VALUES (
          NEW.employee_code,
          NEW.employee_name,
          NEW.store_id,
          CASE WHEN v_part THEN CASE WHEN COALESCE(NEW.onboarding_is_pharmacist, false) THEN '兼職藥師' ELSE '兼職助理' END ELSE '新人' END,
          CASE WHEN v_part THEN CASE WHEN COALESCE(NEW.onboarding_is_pharmacist, false) THEN '兼職藥師' ELSE '兼職助理' END ELSE '新人' END,
          CASE WHEN v_part THEN COALESCE(NEW.onboarding_is_pharmacist, false) ELSE false END,
          true,
          'active',
          CASE WHEN v_part THEN 'part_time' ELSE 'full_time' END,
          NEW.movement_date,
          NEW.movement_date,
          'onboarding'
        );
      END IF;
      
      RAISE NOTICE '員工 % 於 % 入職至門市 %', NEW.employee_code, NEW.movement_date, NEW.store_id;
    
    WHEN 'promotion' THEN
      -- 升職：更新該員工在該年月及之後所有月份的職位
      UPDATE monthly_staff_status
      SET 
        position = NEW.new_value,
        updated_at = TIMEZONE('utc', NOW())
      WHERE 
        employee_code = NEW.employee_code
        AND monthly_staff_status.year_month >= target_year_month;
      
      -- 更新 store_employees 的當前職位
      UPDATE store_employees
      SET 
        current_position = NEW.new_value,
        position = NEW.new_value,
        last_promotion_date = NEW.movement_date,
        last_movement_date = NEW.movement_date,
        last_movement_type = 'promotion'
      WHERE 
        employee_code = NEW.employee_code;
      
      RAISE NOTICE '已更新員工 % 從 % 起的職位為 %', NEW.employee_code, target_year_month, NEW.new_value;
    
    WHEN 'store_transfer' THEN
      -- 調店：將員工從原門市移到新門市
      UPDATE store_employees
      SET 
        is_active = false,
        employment_status = 'resigned',
        last_movement_date = NEW.movement_date,
        last_movement_type = 'store_transfer'
      WHERE 
        employee_code = NEW.employee_code
        AND store_id != NEW.store_id
        AND is_active = true;
      
      -- 補丁 167：算出要帶到新店主檔的欄位（同員編所有列）。
      --   到職日 = 非空到職日的最小值；全部為空時退取入職異動（有門市者）最早日。
      --   生日、新人等級、最後升職日 = last_movement_date 最新的非空值。
      --   user_id = 最新的非空值，且沒有「其他員編」的在職主檔列用同一個 user_id 才帶。
      SELECT * INTO v_src
      FROM store_employees
      WHERE employee_code = NEW.employee_code
        AND is_active = false
      ORDER BY last_movement_date DESC NULLS LAST
      LIMIT 1;

      SELECT min(start_date) INTO v_sd
      FROM store_employees
      WHERE employee_code = NEW.employee_code AND start_date IS NOT NULL;
      IF v_sd IS NULL THEN
        SELECT min(movement_date) INTO v_sd
        FROM employee_movement_history
        WHERE employee_code = NEW.employee_code
          AND movement_type = 'onboarding'
          AND store_id IS NOT NULL;
      END IF;
      SELECT birthday INTO v_bd FROM store_employees
      WHERE employee_code = NEW.employee_code AND birthday IS NOT NULL
      ORDER BY last_movement_date DESC NULLS LAST LIMIT 1;
      SELECT newbie_level INTO v_nl FROM store_employees
      WHERE employee_code = NEW.employee_code AND newbie_level IS NOT NULL
      ORDER BY last_movement_date DESC NULLS LAST LIMIT 1;
      SELECT last_promotion_date INTO v_lp FROM store_employees
      WHERE employee_code = NEW.employee_code AND last_promotion_date IS NOT NULL
      ORDER BY last_movement_date DESC NULLS LAST LIMIT 1;
      SELECT u.user_id INTO v_uid FROM store_employees u
      WHERE u.employee_code = NEW.employee_code AND u.user_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM store_employees o
          WHERE o.user_id = u.user_id AND o.is_active = true AND o.employee_code <> NEW.employee_code
        )
      ORDER BY u.last_movement_date DESC NULLS LAST LIMIT 1;

      IF EXISTS (
        SELECT 1 FROM store_employees 
        WHERE employee_code = NEW.employee_code 
        AND store_id = NEW.store_id
      ) THEN
        -- 新店已有列：除原本的狀態更新外，空欄位才補值，不覆蓋既有資料
        UPDATE store_employees
        SET 
          is_active = true,
          employment_status = 'active',
          start_date = COALESCE(start_date, v_sd),
          birthday = COALESCE(birthday, v_bd),
          user_id = COALESCE(user_id, v_uid),
          newbie_level = COALESCE(newbie_level, v_nl),
          last_promotion_date = COALESCE(last_promotion_date, v_lp),
          last_movement_date = NEW.movement_date,
          last_movement_type = 'store_transfer'
        WHERE 
          employee_code = NEW.employee_code
          AND store_id = NEW.store_id;
      ELSIF v_src.id IS NOT NULL THEN
        INSERT INTO store_employees (
          employee_code, employee_name, store_id, position, current_position,
          is_pharmacist, is_active, employment_status, employment_type,
          start_date, birthday, user_id, newbie_level, last_promotion_date,
          last_movement_date, last_movement_type
        )
        VALUES (
          v_src.employee_code, v_src.employee_name, NEW.store_id, v_src.position, v_src.current_position,
          v_src.is_pharmacist, true, 'active', COALESCE(v_src.employment_type, 'full_time'),
          v_sd, v_bd, v_uid, v_nl, v_lp,
          NEW.movement_date, 'store_transfer'
        );
      END IF;
      
      RAISE NOTICE '員工 % 自 % 起從 % 調至 %', NEW.employee_code, NEW.movement_date, NEW.old_value, NEW.new_value;
    
    WHEN 'leave_without_pay' THEN
      UPDATE store_employees
      SET 
        employment_status = 'leave_without_pay',
        last_movement_date = NEW.movement_date,
        last_movement_type = 'leave_without_pay'
      WHERE 
        employee_code = NEW.employee_code;
      
      RAISE NOTICE '員工 % 自 % 起留職停薪', NEW.employee_code, NEW.movement_date;
    
    WHEN 'return_to_work' THEN
      UPDATE store_employees
      SET 
        employment_status = 'active',
        last_movement_date = NEW.movement_date,
        last_movement_type = 'return_to_work'
      WHERE 
        employee_code = NEW.employee_code;
      
      RAISE NOTICE '員工 % 自 % 起復職', NEW.employee_code, NEW.movement_date;
    
    WHEN 'pass_probation' THEN
      UPDATE store_employees
      SET 
        last_movement_date = NEW.movement_date,
        last_movement_type = 'pass_probation'
      WHERE 
        employee_code = NEW.employee_code;
      
      RAISE NOTICE '員工 % 於 % 過試用期', NEW.employee_code, NEW.movement_date;
    
    WHEN 'resignation' THEN
      UPDATE store_employees
      SET 
        employment_status = 'resigned',
        is_active = false,
        last_movement_date = NEW.movement_date,
        last_movement_type = 'resignation'
      WHERE 
        employee_code = NEW.employee_code;
      
      RAISE NOTICE '員工 % 於 % 離職', NEW.employee_code, NEW.movement_date;
    
    ELSE
      RAISE NOTICE '未知的異動類型: %', NEW.movement_type;
  END CASE;
  
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_transfer_confirm(p_actor uuid, p_id uuid, p_date date, p_version text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE req store_transfer_requests%rowtype; source store_employees%rowtype; target store_employees%rowtype;
 sup_from boolean; sup_to boolean; conf_side text; from_name text;to_name text;mid uuid;effective_month text;is_admin boolean;is_latest boolean;was_acting boolean;keep_acting boolean;acting_id uuid;cur_pos text;target2 store_employees%rowtype;v_sd date;
BEGIN
 IF p_actor IS NULL OR p_id IS NULL OR (p_date IS NOT NULL AND p_date<'1912-01-01'::date) THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 -- 權限：正式區 has_permission 語意（不檢查 roles.is_active、沒有 admin 角色代碼放行）。
 IF NOT EXISTS(
  SELECT 1 FROM user_roles ur
  JOIN role_permissions rp ON rp.role_id=ur.role_id AND rp.is_allowed=true
  JOIN permissions p ON p.id=rp.permission_id AND p.is_active=true AND p.code='employee.store_transfer.confirm'
  WHERE ur.user_id=p_actor AND ur.is_active=true AND (ur.expires_at IS NULL OR ur.expires_at>now())
 ) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 SELECT role='admin' INTO is_admin FROM profiles WHERE id=p_actor;
 -- Same ordering as employee and promotion transactions; serialize duplicate checks and monthly initialization.
 LOCK TABLE store_employees,employee_movement_history,monthly_staff_status,store_transfer_requests IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO req FROM store_transfer_requests WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
 IF req.status='confirmed' AND req.confirmed_by=p_actor AND req.effective_date=p_date AND req.movement_history_id IS NOT NULL THEN
  RETURN jsonb_build_object('id',p_id,'status','confirmed','movement_history_id',req.movement_history_id,'alreadyConfirmed',true,'actingEnded',coalesce(req.acting_ended,false),'actingContinued',req.acting_movement_id IS NOT NULL);
 END IF;
 IF req.status<>'pending' THEN RAISE EXCEPTION 'WORKSPACE_CONFLICT'; END IF;
 -- H.1／H.7：原店或新店任一位督導（role_type=supervisor，主責或代理）確認即成立；系統管理員可代確認並留下紀錄；店長與其他人不能確認。
 sup_from:=EXISTS(SELECT 1 FROM store_managers WHERE user_id=p_actor AND role_type='supervisor' AND store_id=req.from_store_id);
 sup_to:=EXISTS(SELECT 1 FROM store_managers WHERE user_id=p_actor AND role_type='supervisor' AND store_id=req.to_store_id);
 IF NOT sup_from AND NOT sup_to AND NOT coalesce(is_admin,false) THEN RAISE EXCEPTION 'WORKSPACE_FORBIDDEN'; END IF;
 conf_side:=CASE WHEN sup_from AND sup_to THEN 'both' WHEN sup_from THEN 'from' WHEN sup_to THEN 'to' ELSE 'admin' END;
 IF p_date IS NULL OR p_version IS NULL THEN RAISE EXCEPTION 'WORKSPACE_DATE_REQUIRED'; END IF;
 PERFORM id FROM stores WHERE id IN(req.from_store_id,req.to_store_id) ORDER BY id FOR SHARE;
 IF p_version IS DISTINCT FROM workspace_transfer_snapshot(p_id) THEN RAISE EXCEPTION 'WORKSPACE_STALE'; END IF;
 IF req.from_store_id=req.to_store_id THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 SELECT store_name INTO from_name FROM stores WHERE id=req.from_store_id AND is_active=true;
 SELECT store_name INTO to_name FROM stores WHERE id=req.to_store_id AND is_active=true;
 IF from_name IS NULL OR to_name IS NULL THEN RAISE EXCEPTION 'WORKSPACE_STORE_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM employee_movement_history WHERE employee_code=req.employee_code AND movement_type='store_transfer' AND movement_date=p_date) THEN RAISE EXCEPTION 'WORKSPACE_DUPLICATE'; END IF;
 -- B.1：補登過去的調店只寫歷史；員工目前狀態以最新一筆為準，月份名冊依生效日重新計算。
 is_latest:=NOT EXISTS(SELECT 1 FROM employee_movement_history WHERE employee_code=req.employee_code AND movement_date>p_date)
  AND NOT EXISTS(SELECT 1 FROM store_employees WHERE employee_code=req.employee_code AND last_movement_date>p_date);
 IF is_latest AND (SELECT count(*) FROM store_employees WHERE employee_code=req.employee_code AND is_active=true)<>1 THEN RAISE EXCEPTION 'WORKSPACE_EMPLOYEE_CHANGED'; END IF;
 SELECT * INTO source FROM store_employees WHERE employee_code=req.employee_code AND store_id=req.from_store_id AND is_active=true;
 IF is_latest AND (NOT FOUND OR source.employee_name IS DISTINCT FROM req.employee_name) THEN RAISE EXCEPTION 'WORKSPACE_EMPLOYEE_CHANGED'; END IF;
 IF (SELECT count(*) FROM store_employees WHERE employee_code=req.employee_code AND store_id=req.to_store_id)>1 THEN RAISE EXCEPTION 'WORKSPACE_EMPLOYEE_CHANGED'; END IF;
 SELECT * INTO target FROM store_employees WHERE employee_code=req.employee_code AND store_id=req.to_store_id;
 effective_month:=to_char(p_date,'YYYY-MM');
 -- A.2：已送審／已確認月份不動，改記到需重新確認清單（由 workspace_roster_recompute 處理）。
 IF EXISTS(SELECT 1 FROM monthly_staff_status WHERE employee_code=req.employee_code AND store_id IN(req.from_store_id,req.to_store_id) AND year_month>=effective_month GROUP BY store_id,year_month HAVING count(*)>1) THEN RAISE EXCEPTION 'WORKSPACE_MONTH_DUPLICATE'; END IF;
 -- H.5：調店生效時，原店仍是代理店長者代理註記隨調店結束；申請上答了「新店續任代理」者，確認後在新店自動登記代理店長異動（生效日同調店日）。
 was_acting:=workspace_acting_active(req.employee_code,req.from_store_id,p_date);
 keep_acting:=was_acting AND coalesce(req.continue_acting,false);
 -- H.1：確認紀錄只留一筆（由哪一方、哪位督導確認，或管理員代確認）。
 DELETE FROM store_transfer_confirmations WHERE request_id=p_id;
 INSERT INTO store_transfer_confirmations(request_id,side,confirmed_by,is_proxy) VALUES(p_id,conf_side,p_actor,conf_side='admin');
 INSERT INTO employee_movement_history(employee_code,employee_name,store_id,movement_type,movement_date,old_value,new_value,notes,created_by)
 VALUES(req.employee_code,req.employee_name,req.to_store_id,'store_transfer',p_date,from_name,to_name,req.notes,p_actor) RETURNING id INTO mid;
 IF is_latest THEN
 UPDATE store_employees SET is_active=false,employment_status='resigned',last_movement_date=p_date,last_movement_type='store_transfer' WHERE id=source.id;
 -- 補丁 167：到職日來源 = 原店列到職日；原店列也是空的就退取同員編所有列非空到職日的最小值。
 v_sd:=coalesce(source.start_date,(SELECT min(start_date) FROM store_employees WHERE employee_code=req.employee_code AND start_date IS NOT NULL));
 IF target.id IS NULL THEN
  -- 補丁 167：寫完異動歷史時，觸發器 auto_handle_employee_movement 可能已在新店建好列（target 是寫異動前查的過期值），所以重新查一次。
  -- 已有列只補空欄位（到職日、生日、user_id、新人等級、最後升職日），不覆蓋；沒有才 INSERT 帶全欄位。
  SELECT * INTO target2 FROM store_employees WHERE employee_code=req.employee_code AND store_id=req.to_store_id ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
   UPDATE store_employees SET user_id=coalesce(user_id,source.user_id),start_date=coalesce(start_date,v_sd),birthday=coalesce(birthday,source.birthday),newbie_level=coalesce(newbie_level,source.newbie_level),last_promotion_date=coalesce(last_promotion_date,source.last_promotion_date) WHERE id=target2.id;
  ELSE
   INSERT INTO store_employees(store_id,user_id,employee_code,employee_name,position,current_position,newbie_level,employment_type,is_pharmacist,is_active,start_date,birthday,employment_status,last_promotion_date,last_movement_date,last_movement_type)
   VALUES(req.to_store_id,source.user_id,req.employee_code,req.employee_name,source.position,source.current_position,source.newbie_level,source.employment_type,source.is_pharmacist,true,v_sd,source.birthday,source.employment_status,source.last_promotion_date,p_date,'store_transfer');
  END IF;
 ELSE
  -- 新店本來就有列：整列以原店為準（原行為）；補丁 167 只防止原店欄位是空值時把新店既有值洗成空。
  UPDATE store_employees SET user_id=coalesce(source.user_id,target.user_id),employee_name=req.employee_name,position=source.position,current_position=source.current_position,newbie_level=coalesce(source.newbie_level,target.newbie_level),employment_type=source.employment_type,is_pharmacist=source.is_pharmacist,is_active=true,start_date=coalesce(v_sd,target.start_date),birthday=coalesce(source.birthday,target.birthday),employment_status=source.employment_status,last_promotion_date=coalesce(source.last_promotion_date,target.last_promotion_date),last_movement_date=p_date,last_movement_type='store_transfer' WHERE id=target.id;
 END IF;
 END IF;

 IF keep_acting THEN
  -- 異動歷史以 created_at 排序：新店代理要排在調店之後，才不會被同日的調店結束。
  UPDATE employee_movement_history SET created_at=clock_timestamp() WHERE id=mid;
  SELECT coalesce(current_position,position) INTO cur_pos FROM store_employees WHERE employee_code=req.employee_code ORDER BY is_active DESC,last_movement_date DESC NULLS LAST LIMIT 1;
  INSERT INTO employee_movement_history(employee_code,employee_name,store_id,movement_type,movement_date,old_value,new_value,notes,created_by,created_at)
  VALUES(req.employee_code,req.employee_name,req.to_store_id,'acting_manager',p_date,nullif(cur_pos,'代理店長'),'代理店長','調店時續任代理店長（隨調店申請自動登記）',p_actor,clock_timestamp()+interval '1 millisecond') RETURNING id INTO acting_id;
 END IF;
 PERFORM workspace_roster_recompute(p_actor,req.employee_code,effective_month,NULL,NULL,true,false,'store_transfer',mid::text,'調店（'||p_date||'）');
 UPDATE store_transfer_requests SET status='confirmed',confirmed_by=p_actor,confirmed_at=now(),effective_date=p_date,movement_history_id=mid,acting_ended=(was_acting AND NOT keep_acting),acting_movement_id=acting_id WHERE id=p_id;
 RETURN jsonb_build_object('id',p_id,'status','confirmed','movement_history_id',mid,'side',conf_side,'actingEnded',(was_acting AND NOT keep_acting),'actingContinued',keep_acting,'employee_code',req.employee_code,'to_store_id',req.to_store_id,'effective_date',p_date);
END;
$function$;

DO $chk$
DECLARE h_auto text; h_conf text;
BEGIN
  SELECT md5(replace(prosrc,E'\r','')) INTO h_auto FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()');
  SELECT md5(replace(prosrc,E'\r','')) INTO h_conf FROM pg_proc WHERE oid = to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)');
  IF h_auto <> '0881497951b27535771aee98f50cd7b2' THEN RAISE EXCEPTION '套用後 auto_handle_employee_movement md5=%，不是 167 版', h_auto; END IF;
  IF h_conf <> '0ceedeb24c522fcbb9b8f47196576378' THEN RAISE EXCEPTION '套用後 workspace_transfer_confirm md5=%，不是 167 版', h_conf; END IF;
END
$chk$;
COMMIT;
