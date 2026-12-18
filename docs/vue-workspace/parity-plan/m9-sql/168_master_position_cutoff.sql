-- M9 正式區補丁 168：升職更新主檔的時點改為「最後初始化月份月底」（2026-12-18 健檢「主檔應有值」設計 第 3 節＋使用者決定 U2）。
-- **只寫檔未套用，不連正式區；套用要使用者逐次同意。** 本檔只改函式與觸發器、新建開關表（預設關閉），不改任何主檔資料；一次性回補資料在 168b_master_position_cutoff_backfill.sql（寫入，需另行同意）。
-- 套用順序：167 → 168 → 166（補丁編號不等於套用順序；本檔的前置守衛要求 auto_handle_employee_movement 已是 167 版）。補丁 166（健檢）會呼叫本檔的 cutoff／sync。
-- 白話：
--   問題：升職一登錄、生效日一到就立刻寫進員工主檔，但主檔職位應該只反映「已初始化月份」之前生效的升職
--         （例如 12/1 生效的升職，12 月名單還沒初始化時，主檔要維持舊職位；12 月初始化後才更新）。
--   做法（使用者決定 U2：D 要「所有營業門市都建了」才前進，單店先初始化不會提前改主檔）：
--     (1) 新函式 workspace_last_initialized_month()：M = 台北本月以前最大的 m，且 m-1 月有名單的每家營業門市（stores.is_active、store_code<>'0000'）m 月也都有名單；
--         第一個有名單的月份沒有上月可比，視為成立。workspace_master_position_cutoff() = M 月底 = 基準日 D；沒有任何名單月份時為 NULL（所有依 D 的邏輯一律不動）。
--     (2) workspace_employee_master_position_sync(code) 改以 D 為基準（原本是今天）：有 ≤D 升職 → 更新非兼職主檔列的職位／current_position／last_promotion_date／newbie_level（含把「代理店長」覆蓋成有效職位）；
--         沒有 ≤D 升職但有 >D 升職，且主檔職位正是其中最早一筆升職的新職位 → 退回該筆的原職位（舊版提前寫入的）。兼職列不處理。
--     (3) 新函式 workspace_employee_master_position_candidates()（只列需要對齊的員編，不寫入）與 workspace_employee_master_position_sync_all()（逐一同步並回傳更新員編數；冪等）。
--         條件外的人不碰，保護員工管理手動改過的職位；只看在職主檔列（已離職的舊店列不動）。
--         **sync_all 有開關**：public._m9_flags 的 master_position_sync_all 預設關閉（本檔建表時 false），關閉時 sync_all 直接回 0，所以 168 套用後每日排程與初始化「不會」批次改主檔；
--         要等 168b（備份後打開並一次對齊）或使用者同意後手動 UPDATE 打開才生效。單一員編的 sync(code)（升遷頁登錄、異動寫入、健檢修正）不受開關影響。
--     (4) 舊觸發器函式 auto_handle_employee_movement()（以 167 版為底）只改升職分支：改呼叫 sync，不再整批覆蓋月人員名冊、不寫代理店長、不寫 last_movement_*。其他分支原樣。
--         並刪除重複觸發器 trigger_auto_handle_movement（保留 trg_auto_handle_employee_movement）；函式本身不停用（舊版調店確認與批次路由靠它）。
--     (5) workspace_promotion_save：結尾改呼叫 sync，移除「生效日 ≤ 今天就直接寫主檔」。
--     (6) workspace_apply_due_promotions：最前面（early return 之前）先呼叫 sync_all（開關關閉時回 0）；mastersUpdated 含它更新的人數。每日排程（5 16 * * *）不變。
--     (7) workspace_roster_init_month：非預覽成功路徑、寫 monthly_init_runs 之前呼叫 sync_all（開關關閉時回 0），筆數放 summary.master_position_sync；失敗只記警告。
--     (8) workspace_movement_delete：兩處「今天」改為 D。workspace_movement_update／movement_save 不改（它們呼叫 sync，改日期跨過 D 時靠退回分支處理）。
--   不動：workspace_effective_promotion（本來就排除代理店長）、workspace_roster_recompute、workspace_transfer_confirm、workspace_employee_edit、舊版 Next 路由。
--   補丁本身只改函式、觸發器與新建開關表 _m9_flags（開關預設關閉）；不改任何主檔資料。一次性回補資料在 168b_master_position_cutoff_backfill.sql（寫入，需使用者另行同意）。
-- 注意：開關關閉期間（168 套用後、168b 同意前），12 月名單初始化與每日排程都不會把升職寫進主檔；請在 12 月初始化之前處理 168b，或在同意後手動打開開關。
-- 前置守衛（忽略 CR 的函式本文 md5；不符就整批中止）：套用前版本是正式區 2026-12-18 現行版（auto 為 167 版）或本版（可重複執行）。
-- 備份：被替換的 6 支函式完整定義存 public._m9_backup_168_fn（只在目前是套用前版本時備份、已有就不覆蓋）。
-- 預檢（唯讀）：168_master_position_cutoff.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
-- 注意：正式區 workspace-promotion-activation 每天一次（台北 00:05），DEV 與補丁 30 原檔是每分鐘；不新增排程。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE h_auto text; h_sync text; h_due text; h_init text; h_del text; h_psave text;
BEGIN
  IF to_regprocedure('public.workspace_effective_promotion(text,date)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 workspace_effective_promotion'; END IF;
  IF to_regprocedure('public.auto_handle_employee_movement()') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少函式 auto_handle_employee_movement()'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO h_auto FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()');
  IF to_regprocedure('public.workspace_employee_master_position_sync(text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少函式 workspace_employee_master_position_sync(text)'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO h_sync FROM pg_proc WHERE oid = to_regprocedure('public.workspace_employee_master_position_sync(text)');
  IF to_regprocedure('public.workspace_apply_due_promotions(date)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少函式 workspace_apply_due_promotions(date)'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO h_due FROM pg_proc WHERE oid = to_regprocedure('public.workspace_apply_due_promotions(date)');
  IF to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少函式 workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz)'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO h_init FROM pg_proc WHERE oid = to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz)');
  IF to_regprocedure('public.workspace_movement_delete(uuid,uuid)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少函式 workspace_movement_delete(uuid,uuid)'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO h_del FROM pg_proc WHERE oid = to_regprocedure('public.workspace_movement_delete(uuid,uuid)');
  IF to_regprocedure('public.workspace_promotion_save(uuid,uuid,uuid,jsonb,text)') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少函式 workspace_promotion_save(uuid,uuid,uuid,jsonb,text)'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO h_psave FROM pg_proc WHERE oid = to_regprocedure('public.workspace_promotion_save(uuid,uuid,uuid,jsonb,text)');
  IF h_auto NOT IN ('0881497951b27535771aee98f50cd7b2', 'd34e1e9ecebeb7ef57c15e76f27db325') THEN RAISE EXCEPTION '前置檢查失敗：auto_handle_employee_movement 本文 md5=%，不是預期的套用前版本（0881497951b27535771aee98f50cd7b2）也不是 168 版（d34e1e9ecebeb7ef57c15e76f27db325）（需先套補丁 167；39c44835… 是 167 之前的版本），已中止、未做任何修改', h_auto; END IF;
  IF h_sync NOT IN ('92fffda520ee333ec7043d5e5f9d9ef2', '5fc34c223bef4794b5a34b780d3bafe8') THEN RAISE EXCEPTION '前置檢查失敗：workspace_employee_master_position_sync 本文 md5=%，不是預期的套用前版本（92fffda520ee333ec7043d5e5f9d9ef2）也不是 168 版（5fc34c223bef4794b5a34b780d3bafe8），已中止、未做任何修改', h_sync; END IF;
  IF h_due NOT IN ('cb74a5923d6e566c5651e7f151bec358', '3b9e528d8c62359f74328563d3f278cc') THEN RAISE EXCEPTION '前置檢查失敗：workspace_apply_due_promotions 本文 md5=%，不是預期的套用前版本（cb74a5923d6e566c5651e7f151bec358）也不是 168 版（3b9e528d8c62359f74328563d3f278cc），已中止、未做任何修改', h_due; END IF;
  IF h_init NOT IN ('24696fce644e3fac6b30f421343aab78', '0c961a4a9eebd63bef624068c2458c96') THEN RAISE EXCEPTION '前置檢查失敗：workspace_roster_init_month 本文 md5=%，不是預期的套用前版本（24696fce644e3fac6b30f421343aab78）也不是 168 版（0c961a4a9eebd63bef624068c2458c96），已中止、未做任何修改', h_init; END IF;
  IF h_del NOT IN ('90039e3dd616f19973ebd2d9c70a96a1', '207c3f98796e194ecb3c975288938fa8') THEN RAISE EXCEPTION '前置檢查失敗：workspace_movement_delete 本文 md5=%，不是預期的套用前版本（90039e3dd616f19973ebd2d9c70a96a1）也不是 168 版（207c3f98796e194ecb3c975288938fa8），已中止、未做任何修改', h_del; END IF;
  IF h_psave NOT IN ('e28ee33069e7ed8a2829ca2cd569adc8', 'ec755f5155ea4dfcc80d6b5ae47b4130') THEN RAISE EXCEPTION '前置檢查失敗：workspace_promotion_save 本文 md5=%，不是預期的套用前版本（e28ee33069e7ed8a2829ca2cd569adc8）也不是 168 版（ec755f5155ea4dfcc80d6b5ae47b4130），已中止、未做任何修改', h_psave; END IF;
  CREATE TABLE IF NOT EXISTS public._m9_backup_168_fn (
    name text PRIMARY KEY, definition text NOT NULL, prosrc_md5 text NOT NULL, backed_up_at timestamptz NOT NULL DEFAULT now());
  ALTER TABLE public._m9_backup_168_fn ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_168_fn FROM PUBLIC, anon, authenticated;
  IF h_auto = '0881497951b27535771aee98f50cd7b2' THEN
    INSERT INTO public._m9_backup_168_fn(name, definition, prosrc_md5)
    VALUES ('auto_handle_employee_movement', pg_get_functiondef(to_regprocedure('public.auto_handle_employee_movement()')), h_auto) ON CONFLICT (name) DO NOTHING;
  END IF;
  IF h_sync = '92fffda520ee333ec7043d5e5f9d9ef2' THEN
    INSERT INTO public._m9_backup_168_fn(name, definition, prosrc_md5)
    VALUES ('workspace_employee_master_position_sync', pg_get_functiondef(to_regprocedure('public.workspace_employee_master_position_sync(text)')), h_sync) ON CONFLICT (name) DO NOTHING;
  END IF;
  IF h_due = 'cb74a5923d6e566c5651e7f151bec358' THEN
    INSERT INTO public._m9_backup_168_fn(name, definition, prosrc_md5)
    VALUES ('workspace_apply_due_promotions', pg_get_functiondef(to_regprocedure('public.workspace_apply_due_promotions(date)')), h_due) ON CONFLICT (name) DO NOTHING;
  END IF;
  IF h_init = '24696fce644e3fac6b30f421343aab78' THEN
    INSERT INTO public._m9_backup_168_fn(name, definition, prosrc_md5)
    VALUES ('workspace_roster_init_month', pg_get_functiondef(to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz)')), h_init) ON CONFLICT (name) DO NOTHING;
  END IF;
  IF h_del = '90039e3dd616f19973ebd2d9c70a96a1' THEN
    INSERT INTO public._m9_backup_168_fn(name, definition, prosrc_md5)
    VALUES ('workspace_movement_delete', pg_get_functiondef(to_regprocedure('public.workspace_movement_delete(uuid,uuid)')), h_del) ON CONFLICT (name) DO NOTHING;
  END IF;
  IF h_psave = 'e28ee33069e7ed8a2829ca2cd569adc8' THEN
    INSERT INTO public._m9_backup_168_fn(name, definition, prosrc_md5)
    VALUES ('workspace_promotion_save', pg_get_functiondef(to_regprocedure('public.workspace_promotion_save(uuid,uuid,uuid,jsonb,text)')), h_psave) ON CONFLICT (name) DO NOTHING;
  END IF;
END
$guard$;

-- ===== 批次對齊開關（見 sync_all 說明）=====
CREATE TABLE IF NOT EXISTS public._m9_flags (key text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false, note text, updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public._m9_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._m9_flags FROM PUBLIC, anon, authenticated;
INSERT INTO public._m9_flags(key, enabled, note) VALUES ('master_position_sync_all', false, '補丁 168：預設關閉；168b 備份後打開，或使用者同意後手動打開')
 ON CONFLICT (key) DO NOTHING;

-- ===== 新函式 =====
CREATE OR REPLACE FUNCTION public.workspace_last_initialized_month()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- 補丁 168（使用者決定 U2）：M = 台北本月以前（含）最大的 m，且「m-1 月名單有列的每一家營業門市（stores.is_active、store_code<>'0000'）在 m 月也都有名單列」。
 -- 第一個有名單的月份（m-1 沒有任何營業門市的名單）沒有上月可比，視為成立。主檔已經沒有任何在職員工的門市（人全走光但 stores.is_active 還沒關）初始化不會替它建列，不納入要求，以免 M 永遠卡住。單店先初始化下個月不會讓 M 前進。沒有任何名單月份時回 NULL。
 SELECT max(x.m) FROM (
  SELECT DISTINCT s.year_month AS m FROM monthly_staff_status s
  WHERE s.year_month <= to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') AND s.year_month ~ '^\d{4}-\d{2}$'
 ) x
 WHERE NOT EXISTS (
  SELECT 1 FROM monthly_staff_status p JOIN stores st ON st.id=p.store_id
  WHERE p.year_month = to_char((x.m||'-01')::date - interval '1 month','YYYY-MM') AND st.is_active AND st.store_code<>'0000'
   AND EXISTS (SELECT 1 FROM store_employees se WHERE se.store_id=p.store_id AND se.is_active)
   AND NOT EXISTS (SELECT 1 FROM monthly_staff_status c WHERE c.store_id=p.store_id AND c.year_month=x.m)
 )
$function$;

CREATE OR REPLACE FUNCTION public.workspace_master_position_cutoff()
 RETURNS date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- 補丁 168：升職更新主檔的基準日 D = M（workspace_last_initialized_month()）月底；沒有任何月份時為 NULL（所有依 D 的邏輯一律不動）。
 SELECT ((m||'-01')::date + interval '1 month - 1 day')::date FROM (SELECT public.workspace_last_initialized_month() AS m) x WHERE m IS NOT NULL
$function$;

CREATE OR REPLACE FUNCTION public.workspace_employee_master_position_sync(p_code text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record; fut record; d date; changed integer:=0;
BEGIN
 -- 補丁 168：基準日 D = 最後初始化月份月底（workspace_master_position_cutoff）；沒有 D 就不動。只處理在職列（is_active；已離職的舊店列不動）；兼職（employment_type='part_time'）的列不處理，兼職職稱以名單為準。
 d:=workspace_master_position_cutoff();
 IF p_code IS NULL OR d IS NULL THEN RETURN false; END IF;
 SELECT * INTO r FROM workspace_effective_promotion(p_code,d);
 IF r.pos IS NOT NULL THEN
  -- H.4：階段（新人：未過階／一階／二階新人；行政：未過階／過階行政）跟著同一筆有效升職；其他職位沒有階段。也會把「代理店長」覆蓋成有效職位。
  UPDATE store_employees SET position=r.pos,current_position=r.pos,last_promotion_date=r.eff_date,
   newbie_level=CASE WHEN r.pos IN('新人','行政') THEN coalesce(r.lvl,newbie_level) END,updated_at=now()
  WHERE employee_code=p_code AND is_active AND coalesce(employment_type,'full_time')<>'part_time'
   AND (position IS DISTINCT FROM r.pos OR current_position IS DISTINCT FROM r.pos OR last_promotion_date IS DISTINCT FROM r.eff_date
    OR newbie_level IS DISTINCT FROM CASE WHEN r.pos IN('新人','行政') THEN coalesce(r.lvl,newbie_level) END);
  GET DIAGNOSTICS changed=ROW_COUNT;
  RETURN changed>0;
 END IF;
 -- 退回分支：D 以前沒有升職、D 之後有升職（例如 12/1 升職但 12 月名單尚未初始化），而主檔職位正是其中最早一筆升職的新職位（舊版立刻寫進去的）→ 退回該筆的原職位。
 SELECT h.old_value,h.new_value INTO fut FROM employee_movement_history h
  WHERE h.employee_code=p_code AND h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長' AND h.movement_date>d
  ORDER BY h.movement_date,h.created_at,h.id LIMIT 1;
 IF fut.new_value IS NULL OR coalesce(btrim(fut.old_value),'') IN('','代理店長') THEN RETURN false; END IF;
 UPDATE store_employees SET position=fut.old_value,current_position=fut.old_value,last_promotion_date=NULL,updated_at=now()
 WHERE employee_code=p_code AND is_active AND coalesce(employment_type,'full_time')<>'part_time' AND current_position IS NOT DISTINCT FROM fut.new_value;
 GET DIAGNOSTICS changed=ROW_COUNT;
 RETURN changed>0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_employee_master_position_candidates()
 RETURNS SETOF text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d date; c text; r record; fut record;
BEGIN
 -- 補丁 168：需要依基準日對齊主檔職位的員編（只列候選，不寫入）。不在條件內的人不碰，保護員工管理手動改過的職位（workspace_employee_edit 不動 last_promotion_date）。
 --  (a) 有 ≤D 升職，且某筆非兼職主檔列的 last_promotion_date ≠ 最新有效升職日；
 --  (c) 有 ≤D 升職，且某筆非兼職主檔列職位是「代理店長」；
 --  (b) 沒有 ≤D 升職、有 >D 升職，且某筆非兼職主檔列的職位等於其中最早一筆升職的新職位（舊版提前寫入，要退回）。
 d:=workspace_master_position_cutoff();
 IF d IS NULL THEN RETURN; END IF;
 FOR c IN SELECT DISTINCT h.employee_code FROM employee_movement_history h
   WHERE h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長' ORDER BY 1 LOOP
  SELECT * INTO r FROM workspace_effective_promotion(c,d);
  IF r.pos IS NOT NULL THEN
   IF EXISTS(SELECT 1 FROM store_employees e WHERE e.employee_code=c AND e.is_active AND coalesce(e.employment_type,'full_time')<>'part_time'
     AND (e.last_promotion_date IS DISTINCT FROM r.eff_date OR btrim(coalesce(e.current_position,e.position,''))='代理店長')) THEN
    RETURN NEXT c;
   END IF;
  ELSE
   SELECT h.old_value,h.new_value INTO fut FROM employee_movement_history h
    WHERE h.employee_code=c AND h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長' AND h.movement_date>d
    ORDER BY h.movement_date,h.created_at,h.id LIMIT 1;
   IF fut.new_value IS NOT NULL AND coalesce(btrim(fut.old_value),'') NOT IN('','代理店長')
     AND EXISTS(SELECT 1 FROM store_employees e WHERE e.employee_code=c AND e.is_active AND coalesce(e.employment_type,'full_time')<>'part_time' AND e.current_position IS NOT DISTINCT FROM fut.new_value) THEN
    RETURN NEXT c;
   END IF;
  END IF;
 END LOOP;
 RETURN;
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_employee_master_position_sync_all()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c text; n integer:=0;
BEGIN
 -- 補丁 168：只處理 workspace_employee_master_position_candidates() 列出的人，回傳實際更新的員編數；冪等。D 為 NULL 時回 0。
 -- 開關：public._m9_flags 的 master_position_sync_all 沒有打開時直接回 0（每日排程與初始化都不會批次對齊主檔）。
 -- 正式區 168 套用後預設關閉，要等 168b（備份後打開並一次對齊）或使用者同意後手動打開；DEV 遷移預設打開。單一員編的 sync(code) 不受開關影響。
 IF NOT coalesce((SELECT f.enabled FROM public._m9_flags f WHERE f.key='master_position_sync_all'),false) THEN RETURN 0; END IF;
 FOR c IN SELECT x FROM workspace_employee_master_position_candidates() x LOOP
  IF workspace_employee_master_position_sync(c) THEN n:=n+1; END IF;
 END LOOP;
 RETURN n;
END;
$function$;

-- ===== 舊觸發器函式：以 167 版為底，只改升職分支 =====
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

-- ===== 既有函式改寫 =====
CREATE OR REPLACE FUNCTION public.workspace_promotion_save(p_actor uuid, p_request uuid, p_store uuid, p_rows jsonb, p_expected text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE cached workspace_promotion_requests%rowtype; item jsonb; emp store_employees%rowtype;
 code text; start_month text; start_date date; previous_position text; level text; position_row record;
 ids jsonb:='[]'::jsonb; new_id uuid; output jsonb; monthly_count integer:=0; changed integer;
 today date:=(now() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
 IF p_actor IS NULL OR p_request IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 -- Lock before checking both the receipt and snapshot. Legacy writers also take row-exclusive table locks.
 LOCK TABLE stores,store_employees,employee_movement_history,monthly_staff_status IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO cached FROM workspace_promotion_requests WHERE request_id=p_request;
 IF FOUND THEN
  IF cached.actor_id<>p_actor OR cached.store_id<>p_store OR cached.payload IS DISTINCT FROM p_rows THEN RAISE EXCEPTION 'WORKSPACE_REQUEST_REUSED'; END IF;
  RETURN cached.result;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM stores WHERE id=p_store AND is_active) THEN RAISE EXCEPTION 'WORKSPACE_INACTIVE'; END IF;
 IF workspace_promotion_snapshot(p_store,p_rows) IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'WORKSPACE_CONFLICT'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r GROUP BY r->>'employee_code',r->>'effective_date',r->>'position',r->>'newbie_level' HAVING count(*)>1) THEN RAISE EXCEPTION 'WORKSPACE_DUPLICATE'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_rows) WITH ORDINALITY ORDER BY value->>'effective_date',CASE value->>'newbie_level' WHEN '二階新人' THEN 2 WHEN '一階新人' THEN 1 ELSE 0 END,ordinality LOOP
  code:=item->>'employee_code';level:=nullif(item->>'newbie_level','');
  IF coalesce(code,'')='' OR code<>upper(btrim(code)) OR length(code)>20 OR coalesce(item->>'employee_name','')='' OR
     coalesce(item->>'effective_date','') !~ '^\d{4}-\d{2}-\d{2}$' OR (item->>'effective_date')::date<'1912-01-01'::date OR
     coalesce(item->>'position','') NOT IN ('總經理','副總經理','資深經理','經理','督導','店長','副店長','主任','資深副理','副理','組長','資深專員','高級專員','專員','出納專員','助理','新人','行政','兼職專員','兼職藥師','兼職藥師專員','兼職助理','代理店長') THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
  IF item->>'position'='新人' AND coalesce(level,'') NOT IN ('未過階新人','一階新人','二階新人') OR item->>'position'='行政' AND coalesce(level,'') NOT IN ('未過階行政','過階行政') THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
  IF (SELECT count(*) FROM store_employees WHERE store_id=p_store AND employee_code=code)<>1 THEN RAISE EXCEPTION 'WORKSPACE_EMPLOYEE'; END IF;
  SELECT * INTO emp FROM store_employees WHERE store_id=p_store AND employee_code=code;
  IF emp.employee_name IS DISTINCT FROM item->>'employee_name' THEN RAISE EXCEPTION 'WORKSPACE_EMPLOYEE'; END IF;
  IF EXISTS(SELECT 1 FROM employee_movement_history h WHERE h.employee_code=code AND h.movement_type='promotion' AND h.movement_date=(item->>'effective_date')::date AND h.new_value=item->>'position'
    AND coalesce(substring(h.notes FROM '(?:新人等級|行政階級)[:：]([^；\n]+)'),'')=coalesce(level,'')) THEN RAISE EXCEPTION 'WORKSPACE_DUPLICATE'; END IF;
  -- The previous official position follows chronology, never an acting appointment.
  SELECT h.new_value INTO previous_position FROM employee_movement_history h WHERE h.employee_code=code AND h.movement_type='promotion' AND h.new_value<>'代理店長' AND h.movement_date<=(item->>'effective_date')::date
   ORDER BY h.movement_date DESC,CASE WHEN h.new_value='新人' AND h.notes LIKE '%新人等級:二階新人%' THEN 2 WHEN h.new_value='新人' AND h.notes LIKE '%新人等級:一階新人%' THEN 1 ELSE 0 END DESC,h.created_at DESC,h.id DESC LIMIT 1;
  IF previous_position IS NULL THEN
   SELECT m.position INTO previous_position FROM monthly_staff_status m WHERE m.employee_code=code AND m.year_month<left(item->>'effective_date',7) AND m.position<>'代理店長' ORDER BY m.year_month DESC,m.id LIMIT 1;
  END IF;
  IF previous_position IS NULL THEN
   SELECT nullif(h.old_value,'代理店長') INTO previous_position FROM employee_movement_history h WHERE h.employee_code=code AND h.movement_type='promotion' AND h.new_value<>'代理店長' AND h.movement_date>(item->>'effective_date')::date ORDER BY h.movement_date,h.created_at,h.id LIMIT 1;
  END IF;
  IF previous_position IS NULL THEN previous_position:=nullif(coalesce(emp.current_position,emp.position),'代理店長'); END IF;
  INSERT INTO employee_movement_history(employee_code,employee_name,store_id,movement_type,movement_date,old_value,new_value,notes,created_by,created_at)
   VALUES(code,item->>'employee_name',p_store,'promotion',(item->>'effective_date')::date,previous_position,item->>'position',nullif(concat_ws('；',nullif(item->>'notes',''),CASE WHEN item->>'position'='新人' THEN '新人等級:'||level WHEN item->>'position'='行政' THEN '行政階級:'||level END),''),p_actor,clock_timestamp()) RETURNING id INTO new_id;
  ids:=ids||jsonb_build_array(new_id);
 END LOOP;
 -- Recompute complete affected monthly intervals, so a backdated insert cannot overwrite a later promotion.
 FOR code,start_month,start_date IN SELECT value->>'employee_code',min(left(value->>'effective_date',7)),min((value->>'effective_date')::date) FROM jsonb_array_elements(p_rows) GROUP BY value->>'employee_code' LOOP
  WITH desired AS (
   SELECT m.id,h.new_value,substring(h.notes FROM '(?:新人等級|行政階級)[:：]([^；\n]+)') AS new_level,
    EXISTS(SELECT 1 FROM employee_movement_history a WHERE a.employee_code=code AND (a.movement_type='acting_manager' OR (a.movement_type='promotion' AND a.new_value='代理店長')) AND to_char(a.movement_date,'YYYY-MM')<=m.year_month) AS acting
   FROM monthly_staff_status m LEFT JOIN LATERAL (
    SELECT h.new_value,h.notes FROM employee_movement_history h WHERE h.employee_code=code AND h.movement_type='promotion' AND h.new_value<>'代理店長' AND to_char(h.movement_date,'YYYY-MM')<=m.year_month
    ORDER BY h.movement_date DESC,CASE WHEN h.new_value='新人' AND h.notes LIKE '%新人等級:二階新人%' THEN 2 WHEN h.new_value='新人' AND h.notes LIKE '%新人等級:一階新人%' THEN 1 ELSE 0 END DESC,h.created_at DESC,h.id DESC LIMIT 1
   ) h ON true WHERE m.employee_code=code AND m.year_month>=start_month
  ) UPDATE monthly_staff_status m SET position=coalesce(d.new_value,m.position),
     newbie_level=CASE WHEN d.new_value IS NULL THEN m.newbie_level WHEN d.new_value IN ('新人','行政') THEN d.new_level ELSE NULL END,
     is_acting_manager=CASE WHEN d.acting THEN true ELSE m.is_acting_manager END,updated_at=now()
    FROM desired d WHERE d.id=m.id;
  GET DIAGNOSTICS changed=ROW_COUNT; monthly_count:=monthly_count+changed;
  -- 補丁 168：主檔職位交給 sync（依基準日 D = 最後初始化月份月底；生效日在 D 之後的升職不會提前寫入主檔，要等該月名單初始化）。
  PERFORM workspace_employee_master_position_sync(code);
 END LOOP;
 output:=jsonb_build_object('created',jsonb_array_length(ids),'ids',ids,'monthlyUpdated',monthly_count);
 INSERT INTO workspace_promotion_requests(request_id,actor_id,store_id,payload,result) VALUES(p_request,p_actor,p_store,p_rows,output);
 RETURN output;
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_apply_due_promotions(p_as_of date DEFAULT ((now() AT TIME ZONE 'Asia/Taipei'::text))::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET lock_timeout TO '5s'
AS $function$
DECLARE rec jsonb; code text; latest record; first_month text; master_count integer:=0; monthly_count integer:=0; processed_count integer:=0; changed integer; msync integer:=0;
BEGIN
 IF p_as_of IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID_DATE'; END IF;
 -- 補丁 168：主檔職位由 workspace_employee_master_position_sync 依「最後初始化月份月底 D」決定，p_as_of 不再決定主檔；每次先把主檔對齊一次（冪等，沒有佇列也會做）。
 msync:=workspace_employee_master_position_sync_all();
 IF NOT EXISTS(SELECT 1 FROM workspace_promotion_activation q JOIN employee_movement_history h ON h.id=q.history_id WHERE q.processed_at IS NULL AND h.movement_date<=p_as_of) THEN
  RETURN jsonb_build_object('processed',0,'mastersUpdated',msync,'monthlyUpdated',0);
 END IF;
 LOCK TABLE stores,store_employees,employee_movement_history,monthly_staff_status IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE workspace_promotion_activation IN SHARE ROW EXCLUSIVE MODE;
 FOR code IN SELECT DISTINCT h.employee_code FROM workspace_promotion_activation q JOIN employee_movement_history h ON h.id=q.history_id WHERE q.processed_at IS NULL AND h.movement_date<=p_as_of ORDER BY h.employee_code LIMIT 500 LOOP
  SELECT min(to_char(h.movement_date,'YYYY-MM')) INTO first_month FROM workspace_promotion_activation q JOIN employee_movement_history h ON h.id=q.history_id WHERE q.processed_at IS NULL AND h.employee_code=code AND h.movement_date<=p_as_of;
  SELECT e.move_id id,e.pos new_value,e.eff_date movement_date INTO latest FROM workspace_effective_promotion(code,p_as_of) e;
  IF FOUND AND workspace_employee_master_position_sync(code) THEN master_count:=master_count+1; END IF;
  -- A.2：已送審／已確認月份不動，記入需重新確認清單。
  rec:=workspace_roster_recompute(NULL,code,first_month,NULL,NULL,true,false,'promotion',NULL,'升職生效');
  monthly_count:=monthly_count+(rec->>'updated')::int+(rec->>'created')::int;
  UPDATE workspace_promotion_activation q SET processed_at=now(),applied_history_id=latest.id
   FROM employee_movement_history h WHERE h.id=q.history_id AND q.processed_at IS NULL AND h.employee_code=code AND h.movement_date<=p_as_of;
  GET DIAGNOSTICS changed=ROW_COUNT;processed_count:=processed_count+changed;
 END LOOP;
 RETURN jsonb_build_object('processed',processed_count,'mastersUpdated',master_count+msync,'monthlyUpdated',monthly_count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.workspace_roster_init_month(p_actor uuid, p_month text, p_store uuid DEFAULT NULL::uuid, p_dry_run boolean DEFAULT true, p_trigger text DEFAULT 'manual'::text, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 s record; mfirst date; mlast date; dim integer; prev_ym text; unlock_at timestamp;
 started timestamptz:=clock_timestamp(); run_id uuid;
 stores_out jsonb:='[]'::jsonb; inactive_out jsonb:='[]'::jsonb; sr jsonb;
 cls text; base_store uuid; src_kind text; n_exist integer; n_locked boolean; n_prev integer; prev_unconfirmed boolean;
 copied integer; final_cnt integer; applied jsonb; codes text[]; c text; r jsonb; rem jsonb; manual jsonb; missing jsonb; skip_reason text;
 sm_total integer:=0; n_create integer:=0; n_fill integer:=0; n_skip integer:=0; n_manual integer:=0; n_err integer:=0; rows_new integer:=0; rem_total integer:=0;
 created_n integer; filled_n integer; warn jsonb:='[]'::jsonb; promo jsonb:=NULL; placeholder boolean; msync integer:=NULL;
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
    AND NOT ((p.monthly_status='dual_store_manager' OR coalesce(p.is_dual_position,false) OR coalesce(p.partial_month_reason,'') IN('店長-雙','代理店長-雙')) AND coalesce(workspace_dual_state(p.employee_code,s.id,p_month),'')='ended_drop')
    AND NOT (p.monthly_status='cross_store_support' AND EXISTS(SELECT 1 FROM monthly_staff_status x WHERE x.year_month=prev_ym AND upper(btrim(x.employee_code))=upper(btrim(p.employee_code)) AND x.monthly_status='cross_store_support' AND x.store_id<>p.store_id AND coalesce(x.work_days,0)>coalesce(p.work_days,0)))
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
      SELECT p_month,s.id,p.user_id,p.employee_code,p.employee_name,p.position,p.employment_type,p.is_pharmacist,p.start_date,CASE WHEN dc.dual_carry THEN 'dual_store_manager' ELSE 'full_month' END,
        CASE WHEN p.employment_type='full_time' THEN dim END,dim,
        CASE WHEN p.employment_type='part_time' OR p.calculated_block=4 THEN 0 ELSE p.work_hours END,
        p.is_dual_position,p.has_manager_bonus,p.is_supervisor_rotation,coalesce(p.is_acting_manager,false),p.newbie_level,
        CASE WHEN dc.dual_carry THEN CASE WHEN p.partial_month_reason IN('店長-雙','代理店長-雙') THEN p.partial_month_reason WHEN p.is_acting_manager THEN '代理店長-雙' ELSE '店長-雙' END END,NULL,NULL,
        CASE WHEN p.is_supervisor_rotation OR p.calculated_block=4 THEN 0 ELSE p.supervisor_shift_hours END,
        p.supervisor_employee_code,p.supervisor_name,p.supervisor_position,p.extra_tasks,coalesce(p.is_manually_added,false),'draft'
      FROM wi_cand p
      LEFT JOIN LATERAL(SELECT (p.monthly_status='dual_store_manager' AND coalesce(workspace_dual_state(p.employee_code,s.id,p_month),'') NOT IN('ended_keep','ended_drop')) AS dual_carry) dc ON true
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
      UNION SELECT a.employee_code FROM employee_dual_store_assignments a JOIN employee_dual_store_assignment_stores ast ON ast.assignment_id=a.id
       WHERE ast.store_id=s.id AND a.voided_at IS NULL AND to_char(a.start_date,'YYYY-MM')<=p_month AND (a.end_date IS NULL OR to_char(a.end_date,'YYYY-MM')>=p_month)
        AND NOT EXISTS(SELECT 1 FROM monthly_staff_status e WHERE e.store_id=s.id AND e.year_month=p_month AND upper(btrim(e.employee_code))=upper(btrim(a.employee_code)))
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
        CASE WHEN m.monthly_status='dual_store_manager' THEN '擔任雙店長'
          WHEN o.n>1 AND (SELECT count(DISTINCT x.store_id) FROM monthly_staff_status x WHERE x.year_month=prev_ym AND x.employee_code=m.employee_code AND x.monthly_status='cross_store_support')>1 THEN '跨店支援兩店天數相同，請總部確認主店'
          WHEN o.n>1 THEN '同月在多家門市有列（卡班）' ELSE '標示雙職' END)),'[]'::jsonb)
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
 -- 補丁 168：名冊建好後把主檔職位對齊基準日 D（冪等；D 要「所有營業門市都建了」才會前進）。失敗只記警告，不使初始化失敗。
 IF NOT p_dry_run THEN
  BEGIN msync:=workspace_employee_master_position_sync_all();
  EXCEPTION WHEN OTHERS THEN warn:=warn||to_jsonb('主檔職位同步失敗：'||SQLERRM); END;
 END IF;
 r:=jsonb_build_object('mode','init','month',p_month,'dry_run',p_dry_run,'trigger',p_trigger,'run_id',NULL,'started_at',started,'finished_at',clock_timestamp(),
  'now_taipei',to_char(p_now AT TIME ZONE 'Asia/Taipei','YYYY-MM-DD HH24:MI:SS'),
  'summary',jsonb_build_object('stores_total',created_n,'create',n_create,'fill',n_fill,'skip_locked',n_skip,'manual',n_manual,'errors',n_err,
    'rows_created',rows_new,'rows_filled',sm_total,'reminders_total',rem_total,'warnings',warn,'promotions',promo,'master_position_sync',msync),
  'stores',stores_out,'inactive_stores',inactive_out);
 IF NOT p_dry_run THEN
  INSERT INTO monthly_init_runs(actor,year_month,mode,trigger,dry_run,started_at,finished_at,result,summary)
  VALUES(p_actor,p_month,'init',p_trigger,false,started,clock_timestamp(),r,r->'summary') RETURNING id INTO run_id;
  r:=jsonb_set(r,'{run_id}',to_jsonb(run_id));
 END IF;
 RETURN r;
END;$function$;

CREATE OR REPLACE FUNCTION public.workspace_movement_delete(p_actor uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE m employee_movement_history%rowtype; newer employee_movement_history%rowtype; kind text; rec jsonb; ym text; eff record; restored boolean:=false;
 cutoff date:=workspace_master_position_cutoff(); prev_onb employee_movement_history%rowtype; rr record; gen uuid;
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
 -- 職位：升職、代理、過試用期刪除後，主檔職位＝基準日 D（最後初始化月份月底）以前最新有效升職；已沒有任何升職時退回被刪升職的原職位。
 IF kind IN('promotion','acting_manager','pass_probation') THEN
  SELECT * INTO eff FROM workspace_effective_promotion(m.employee_code,cutoff);
  IF eff.pos IS NOT NULL THEN
   restored:=workspace_employee_master_position_sync(m.employee_code) OR restored;
  ELSIF kind='promotion' AND m.old_value IS NOT NULL AND m.old_value<>'代理店長' AND m.movement_date<=cutoff THEN
   -- 被刪升職已經生效過（主檔曾同步到它），且沒有其他已生效升職：退回原職位。尚未生效的升職從未寫入主檔，不動。
   UPDATE store_employees SET position=m.old_value,current_position=m.old_value,last_promotion_date=NULL,updated_at=now()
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
END;$function$;

-- ===== 刪除重複觸發器（保留 trg_auto_handle_employee_movement；函式不停用）=====
DROP TRIGGER IF EXISTS trigger_auto_handle_movement ON public.employee_movement_history;

-- ===== 權限（只給 service_role）=====
REVOKE ALL ON FUNCTION public.workspace_last_initialized_month() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workspace_master_position_cutoff() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workspace_employee_master_position_sync(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workspace_employee_master_position_candidates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workspace_employee_master_position_sync_all() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_last_initialized_month() TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_master_position_cutoff() TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_employee_master_position_sync(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_employee_master_position_candidates() TO service_role;
GRANT EXECUTE ON FUNCTION public.workspace_employee_master_position_sync_all() TO service_role;
REVOKE ALL ON FUNCTION public.workspace_apply_due_promotions(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_apply_due_promotions(date) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_roster_init_month(uuid, text, uuid, boolean, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_roster_init_month(uuid, text, uuid, boolean, text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_movement_delete(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_movement_delete(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.workspace_promotion_save(uuid, uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_promotion_save(uuid, uuid, uuid, jsonb, text) TO service_role;

COMMIT;
