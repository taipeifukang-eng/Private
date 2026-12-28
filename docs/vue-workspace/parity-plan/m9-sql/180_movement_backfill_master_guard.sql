-- M9 正式區補丁 180：補登過去的人員異動不得改壞員工主檔。
-- **只寫檔未套用，不連正式區；套用要使用者逐次同意。** 本檔只改兩支函式、建一張函式備份表，不改任何資料。
-- 白話：
--   問題：異動歷史每新增一筆，觸發器不看日期就直接改員工主檔。例如 FK0409：9/30 離職後補登 7/1 調店，新店又多出一筆在職主檔。
--   做法：(1) auto_handle_employee_movement()（以 168 版為底）：入職、調店、留停、復職、離職若已有「日期更晚」的同類狀態異動，
--             只寫歷史（同一批次一起寫入的紀錄彼此不算），主檔的在職狀態、門市、最後異動不變、不建新列（完全沒有主檔列的入職仍照舊建列）；
--             補登後最新狀態是離職時，停用該員所有在職列。離職、留停、復職只看已到期（<= 台北今天）的較晚異動。同日維持原行為。
--             過試用期只在日期不早於現有最後異動日時才寫最後異動。
--         (2) workspace_movement_update()（以 143 版為底）：編輯離職（即使只改備註）且它是最新狀態異動時，停用該員所有在職列（已登記的未來回任算較晚，不停用）。
-- 不回頭修正已經錯掉的主檔（預檢會列人數）。
-- 前置守衛（忽略 CR 的函式本文 md5；不符整批中止）：auto = d34e1e9ecebeb7ef57c15e76f27db325（168 版）或 41e275da5ac410f599b6e4f6d260cfe7（本版）；
--   movement_update = 8e1fc27c0dd26936dbb78897934d4c69（143 版）或 9caca45ead3d5d5354e8759879247f6a（本版）。可重複執行。
-- 備份：舊版完整定義存 public._m9_backup_180_fn（只在目前是套用前版本時備份、已有就不覆蓋）。
-- 預檢（唯讀）：180_movement_backfill_master_guard.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE h_auto text; h_upd text;
BEGIN
  SELECT md5(replace(prosrc,E'\r','')) INTO h_auto FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()');
  SELECT md5(replace(prosrc,E'\r','')) INTO h_upd FROM pg_proc WHERE oid = to_regprocedure('public.workspace_movement_update(uuid,uuid,jsonb)');
  IF h_auto IS NULL OR h_auto NOT IN ('d34e1e9ecebeb7ef57c15e76f27db325', '41e275da5ac410f599b6e4f6d260cfe7') THEN RAISE EXCEPTION '前置檢查失敗：auto_handle_employee_movement 本文 md5=%，不是 168 版（d34e1e9ecebeb7ef57c15e76f27db325）也不是 180 版（41e275da5ac410f599b6e4f6d260cfe7），已中止、未做任何修改', h_auto; END IF;
  IF h_upd IS NULL OR h_upd NOT IN ('8e1fc27c0dd26936dbb78897934d4c69', '9caca45ead3d5d5354e8759879247f6a') THEN RAISE EXCEPTION '前置檢查失敗：workspace_movement_update 本文 md5=%，不是 143 版（8e1fc27c0dd26936dbb78897934d4c69）也不是 180 版（9caca45ead3d5d5354e8759879247f6a），已中止、未做任何修改', h_upd; END IF;
  CREATE TABLE IF NOT EXISTS public._m9_backup_180_fn (
    name text PRIMARY KEY, definition text NOT NULL, prosrc_md5 text NOT NULL, backed_up_at timestamptz NOT NULL DEFAULT now());
  ALTER TABLE public._m9_backup_180_fn ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_180_fn FROM PUBLIC, anon, authenticated;
  IF h_auto = 'd34e1e9ecebeb7ef57c15e76f27db325' THEN
    INSERT INTO public._m9_backup_180_fn(name, definition, prosrc_md5)
    VALUES ('auto_handle_employee_movement', pg_get_functiondef(to_regprocedure('public.auto_handle_employee_movement()')), h_auto) ON CONFLICT (name) DO NOTHING;
  END IF;
  IF h_upd = '8e1fc27c0dd26936dbb78897934d4c69' THEN
    INSERT INTO public._m9_backup_180_fn(name, definition, prosrc_md5)
    VALUES ('workspace_movement_update', pg_get_functiondef(to_regprocedure('public.workspace_movement_update(uuid,uuid,jsonb)')), h_upd) ON CONFLICT (name) DO NOTHING;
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
  -- 補丁 180：補登過去的異動用
  v_superseded boolean := false;
  v_last_type employee_movement_history.movement_type%TYPE;
  v_last_date employee_movement_history.movement_date%TYPE;
BEGIN
  -- 計算異動生效的年月 (YYYY-MM 格式)
  target_year_month := TO_CHAR(NEW.movement_date, 'YYYY-MM');
  
  -- 補丁 180：狀態類異動（入職、調店、留停、復職、離職）若同員編已有「日期更晚」的狀態類異動，就是補登過去的紀錄，
  -- 只寫歷史，目前狀態以最新一筆為準。同日不算較晚。NEW 是離職、留停、復職時，只看已到期（<= 台北今天）的較晚異動。
  IF NEW.movement_type IN ('onboarding','store_transfer','leave_without_pay','return_to_work','resignation') THEN
    v_superseded := EXISTS (
      SELECT 1 FROM employee_movement_history h
      WHERE h.employee_code = NEW.employee_code
        AND h.id <> NEW.id
        AND h.movement_type IN ('onboarding','store_transfer','leave_without_pay','return_to_work','resignation')
        AND h.movement_date > NEW.movement_date
        -- 同一敘述批次寫入的列 created_at 相同（now()），彼此不算取代，行為與 168 版一致。
        AND h.created_at IS DISTINCT FROM NEW.created_at
        AND (NEW.movement_type IN ('onboarding','store_transfer') OR h.movement_date <= (now() AT TIME ZONE 'Asia/Taipei')::date)
    );
  END IF;

  IF v_superseded AND NOT (
    NEW.movement_type = 'onboarding'
    AND NOT EXISTS (SELECT 1 FROM store_employees WHERE employee_code = NEW.employee_code)
  ) THEN
    -- 被取代：不改在職狀態、門市、last_movement_*，也不建新列。補登入職只在該門市的列補空值。
    IF NEW.movement_type = 'onboarding' THEN
      UPDATE store_employees
      SET 
        position = COALESCE(NULLIF(position, ''), '新人'),
        current_position = COALESCE(NULLIF(current_position, ''), NULLIF(position, ''), '新人'),
        start_date = COALESCE(start_date, NEW.movement_date),
        employment_type = COALESCE(employment_type, 'full_time')
      WHERE 
        employee_code = NEW.employee_code
        AND store_id IS NOT DISTINCT FROM NEW.store_id;
    END IF;
    RAISE NOTICE '員工 % 補登 % 的 % 異動，已有較晚的異動，主檔狀態不變', NEW.employee_code, NEW.movement_date, NEW.movement_type;
  ELSE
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
      -- 補丁 168：主檔職位交給 workspace_employee_master_position_sync（以基準日 D = 最後初始化月份月底為準，
      -- 代理店長不寫入主檔）；不再整批覆蓋月人員名冊（新版 promotion_save／roster_recompute 與舊路由自己處理名冊），
      -- 也不再寫 last_movement_*。呼叫者沒有執行權限時（非 service_role）略過，由每日排程與初始化後的同步補齊。
      BEGIN
        PERFORM workspace_employee_master_position_sync(NEW.employee_code);
      EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE '員工 % 升職主檔同步沒有執行權限，改由排程補齊', NEW.employee_code;
      END;
      
      RAISE NOTICE '已記錄員工 % 從 % 起的升職為 %（主檔依基準日同步）', NEW.employee_code, target_year_month, NEW.new_value;
    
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
        employee_code = NEW.employee_code
        -- 補丁 180：較早日期不蓋掉較新的最後異動
        AND (last_movement_date IS NULL OR last_movement_date <= NEW.movement_date);
      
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
  END IF;

  -- 補丁 180：補登的收尾。其他狀態類異動中最新一筆若是離職，不可留下在職的主檔列
  -- （workspace_movement_save 補登較早入職時會先插一筆在職列）。
  IF v_superseded THEN
    SELECT h.movement_type, h.movement_date INTO v_last_type, v_last_date
    FROM employee_movement_history h
    WHERE h.employee_code = NEW.employee_code
      AND h.id <> NEW.id
      AND h.movement_type IN ('onboarding','store_transfer','leave_without_pay','return_to_work','resignation')
    ORDER BY h.movement_date DESC, h.created_at DESC NULLS LAST, h.id DESC
    LIMIT 1;
    IF v_last_type = 'resignation' THEN
      UPDATE store_employees
      SET 
        is_active = false,
        employment_status = 'resigned',
        last_movement_date = v_last_date,
        last_movement_type = 'resignation',
        updated_at = now()
      WHERE 
        employee_code = NEW.employee_code
        AND is_active = true;
    END IF;
  END IF;
  
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_movement_update(p_actor uuid,p_id uuid,p_fields jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE m employee_movement_history%rowtype; nm text; nd date; nn text; npos text; nlevel text; newv text; oldv text; pharm boolean; kind text;
 rec jsonb; from_ym text; old_ym text; new_ym text; lbl text; prior text;
 today date:=(now() AT TIME ZONE 'Asia/Taipei')::date;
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
 -- 補丁 180：編輯的是離職（不論有沒有改日期），且它是最新一筆狀態類異動時，停用所有仍在職的主檔列。
 -- 未來日期的調店、留停不算較晚；已登記的回任（入職、復職）即使是未來日期也算較晚，避免停掉回任者的在職列。
 IF m.movement_type='resignation' AND NOT EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=m.employee_code AND h.id<>m.id AND
   h.movement_type IN('onboarding','store_transfer','leave_without_pay','return_to_work','resignation') AND
   (h.movement_date<=today OR h.movement_type IN('onboarding','return_to_work')) AND
   (h.movement_date,h.created_at,h.id)>(nd,m.created_at,m.id)) THEN
  UPDATE store_employees SET is_active=false,employment_status='resigned',last_movement_date=nd,last_movement_type='resignation',updated_at=now()
   WHERE employee_code=m.employee_code AND is_active;
 END IF;
 lbl:='修改異動（'||nd||'）';
 rec:=workspace_roster_recompute(p_actor,m.employee_code,from_ym,NULL,NULL,true,false,kind,m.id::text,lbl);
 IF kind IN('promotion','acting_manager','pass_probation') THEN PERFORM workspace_employee_master_position_sync(m.employee_code); END IF;
 RETURN jsonb_build_object('id',m.id,'roster',rec,'fromMonth',from_ym);
END;$$;
REVOKE ALL ON FUNCTION public.workspace_movement_update(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_movement_update(uuid,uuid,jsonb) TO service_role;
COMMIT;
