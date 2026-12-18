-- M9 正式區補丁 168b：升職主檔職位一次性回補（2026-12-18 健檢「主檔應有值」設計 3.4）。
-- **寫入資料；只寫檔未套用，未經使用者在當次對話明確同意不得套用正式區。** 先決條件：補丁 167、168 已套用（本檔只呼叫 168 的 sync_all，不重寫任何職位規則）。
-- 白話：把主檔職位與「依基準日 D（最後初始化月份月底）算出的應有職位」對不上的人對齊。候選 = workspace_employee_master_position_candidates()（只列需要的人）：
--   * revert_future_promotion：D 之後才生效的升職（例如 12/1，12 月名單還沒初始化）被舊觸發器提前寫進主檔 → 退回升職前的職位，last_promotion_date 清空（newbie_level 階段保留不清空），要等 12 月名單初始化後（初始化與每日排程 00:05 都會補做，前提是開關已打開）才改成新職位。
--   * acting_to_position：主檔職位寫成「代理店長」但有升職異動 → 改回依異動的有效職位。
--   * promotion_date_differs：主檔 last_promotion_date 與最新有效升職日不同（含空白）→ 補日期；若職位也不同則一併改回（例如舊觸發器把 12/1 升職寫了進去，但另有 D 以前的升職）。
--   不處理：兼職列（employment_type='part_time'）；沒有任何升職或代理異動史的「代理店長」（使用者決定 U3：交給健檢 166 依名單處理）；不在候選條件內的人。名冊、異動都不動。
-- 守衛（不符就 RAISE EXCEPTION 中止、整批不修改）：D 不可為 NULL；候選員編數必須等於 v_expected（套用當下填入 168 precheck 第 6 段的 total；2026-12-18 為 50（只算在職主檔列；3 代理店長、38 升職日不一致、9 退回），之後有新升職會變，要重跑 precheck 後更新）；回補後不可再有候選；實際更新員編數不可超過 v_expected。
-- 開關：168 套用後 sync_all（每日排程與初始化的批次對齊）預設關閉（public._m9_flags.master_position_sync_all=false），本檔在建好備份後才把它打開再一次對齊；所以 168 套用後、168b 同意前，排程與初始化不會批次改主檔。
-- 只處理在職主檔列（is_active）；已離職的舊店列不會被改。
-- 備份：public._m9_backup_168_employee（候選員編的所有主檔列整列＋回補後值 after_position／after_current_position／after_last_promotion_date／after_newbie_level；RLS 開啟、只有 service_role 可讀寫）。
-- 已套用過（備份表已存在）就整段跳過，可重複執行。預檢（唯讀）：168_master_position_cutoff.precheck.readonly.sql（第 6、7 段是回補清單）。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $b$
DECLARE
  v_expected integer := 50;  -- 套用當下改成 precheck 第 6 段顯示的 total
  v_cnt integer; v_changed integer; v_left integer;
BEGIN
  IF to_regclass('public._m9_backup_168_employee') IS NOT NULL THEN
    RAISE NOTICE '168b 已套用過（備份表存在），略過';
    RETURN;
  END IF;
  IF to_regprocedure('public.workspace_employee_master_position_sync_all()') IS NULL OR to_regclass('public._m9_backup_168_fn') IS NULL THEN
    RAISE EXCEPTION '168b 需要先套用補丁 168（找不到 sync_all 或 _m9_backup_168_fn），已中止';
  END IF;
  IF public.workspace_master_position_cutoff() IS NULL THEN RAISE EXCEPTION '168b 中止：基準日 D 為 NULL（沒有任何名單月份）'; END IF;
  LOCK TABLE public.store_employees, public.employee_movement_history IN SHARE ROW EXCLUSIVE MODE;

  SELECT count(*) INTO v_cnt FROM public.workspace_employee_master_position_candidates();
  IF v_cnt <> v_expected THEN RAISE EXCEPTION '168b 中止：候選員編數 % 不等於預期 %（請重跑 precheck 後更新 v_expected）', v_cnt, v_expected; END IF;

  -- 打開 sync_all 的批次對齊開關（168 套用後預設關閉；本段在備份之後才會真的批次對齊）。
  INSERT INTO public._m9_flags(key, enabled, note) VALUES ('master_position_sync_all', true, '168b 已備份並打開')
   ON CONFLICT (key) DO UPDATE SET enabled = true, updated_at = now(), note = '168b 已備份並打開';

  CREATE TABLE public._m9_backup_168_employee AS
  SELECT e.*, NULL::text AS after_position, NULL::text AS after_current_position, NULL::date AS after_last_promotion_date, NULL::text AS after_newbie_level, now() AS backed_up_at
  FROM public.store_employees e
  WHERE e.employee_code IN (SELECT public.workspace_employee_master_position_candidates());
  ALTER TABLE public._m9_backup_168_employee ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_168_employee FROM PUBLIC, anon, authenticated;

  v_changed := public.workspace_employee_master_position_sync_all();
  IF v_changed > v_expected THEN RAISE EXCEPTION '168b 中止：更新員編數 % 超過預期 %', v_changed, v_expected; END IF;

  UPDATE public._m9_backup_168_employee b
     SET after_position = e.position, after_current_position = e.current_position,
         after_last_promotion_date = e.last_promotion_date, after_newbie_level = e.newbie_level
    FROM public.store_employees e WHERE e.id = b.id;

  SELECT count(*) INTO v_left FROM public.workspace_employee_master_position_candidates();
  IF v_left <> 0 THEN RAISE EXCEPTION '168b 中止：回補後仍有 % 位候選', v_left; END IF;
  RAISE NOTICE '168b 完成：候選 % 位、實際更新 % 位', v_cnt, v_changed;
END
$b$;
COMMIT;
