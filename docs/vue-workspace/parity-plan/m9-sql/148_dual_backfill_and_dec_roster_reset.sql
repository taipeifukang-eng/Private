-- 正式區補丁 148：補登兩位雙店長紀錄、刪除提早建立的 2026-12 月結名單（2026-12-13 使用者勾選清單定案）
-- 白話：
--   A. 補登雙店長（只寫紀錄，不呼叫 workspace_roster_recompute、不改任何月結名單列）：
--      1. 陳寬祐 FK0482：0017（店長）＋0047（店長），生效日 2025-12-01。
--      2. 蔡佳妤 FK0389：0048（店長）＋0019（代理店長），生效日 2026-09-01。
--      寫入內容與 workspace_dual_store_save（補丁 143）的 assign 分支一致：
--      employee_dual_store_assignments 一列、employee_dual_store_assignment_stores 每店一列、
--      employee_movement_history 每店一列（movement_type='dual_store_assign'，new_value＝店長／代理店長，created_by＝補丁 145 同一個 actor）。
--      異動觸發器 auto_handle_employee_movement 對 dual_store_assign 只會 RAISE NOTICE（落在 ELSE 分支），不會改 store_employees；
--      本補丁仍備份兩人主檔並在結尾比對，若有任何差異就中止整個交易。
--      可重複執行：同員編、同生效日、notes 相同的未作廢雙店長段已存在就跳過。
--   B. 刪除提早建立的 2026-12 月結名單（使用者選「全部刪掉，1/1 重新初始化」）：
--      刪 monthly_staff_status 2026-12 全部列（8 家門市 46 列）、monthly_store_summary 2026-12（8 列）、
--      monthly_staff_adjustment_log 2026-12（2 列，補丁 140 對 0017 FK0482 的紀錄，名單列已不存在）。
--      守衛：名單剛好 46 列、全部 draft、業績與交易數全 0、沒有 submitted／confirmed、門市剛好是 8 家、彙總剛好 8 列，
--            且沒有任何列被 monthly_performance_details／employee_purchase_sales／monthly_staff_recheck 參照；任一不符就中止。
--      不刪：support_staff_bonus（2026-12 共 15 列）、pharmacist_monthly_snapshot（及 sync_log）、store_performance 的 2026-12 資料。
--            support_staff_bonus 理由：它是以 門市＋員編 手動登錄的支援獎金，對名單沒有外鍵；實測 15 列中 12 列本來就沒有對應的名單列，
--            名單刪除後不會變成新的孤列，1/1 重新初始化也不會動它（初始化函式只讀取它來顯示）。
--      交通費提醒：0030 的 FK0972、FK1025 的 monthly_transport_expense=40 會隨名單一起刪除（備份與還原都涵蓋），1/1 重新初始化後需重新填。
--      鎖表：先鎖 store_employees、月結三張表、異動歷史、雙店長兩張表（SHARE ROW EXCLUSIVE，與補丁 143 的順序一致），守衛與刪除之間不會有人改資料。
--      可重複執行：備份表已存在且 2026-12 名單／彙總／調整記錄都已是 0 列就跳過 B；
--            備份表若已存在，守衛會雙向比對備份 id 與現有列 id，不一致就中止（避免新列沒有備份）。
-- 備份：_m9_backup_148_mss、_m9_backup_148_summary、_m9_backup_148_adjlog、_m9_backup_148_employee、_m9_backup_148_dual。
-- 還原：148_dual_backfill_and_dec_roster_reset.rollback.sql；驗證（唯讀）：148_dual_backfill_and_dec_roster_reset.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.store_employees, public.monthly_staff_status, public.monthly_store_summary,
           public.monthly_staff_adjustment_log, public.employee_movement_history IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.employee_dual_store_assignments, public.employee_dual_store_assignment_stores IN SHARE ROW EXCLUSIVE MODE;

-- ===== 備份（B 的三張表與兩人主檔；已存在就保留原備份） =====
CREATE TABLE IF NOT EXISTS public._m9_backup_148_mss AS
  SELECT * FROM public.monthly_staff_status WHERE year_month = '2026-12';
CREATE TABLE IF NOT EXISTS public._m9_backup_148_summary AS
  SELECT * FROM public.monthly_store_summary WHERE year_month = '2026-12';
CREATE TABLE IF NOT EXISTS public._m9_backup_148_adjlog AS
  SELECT * FROM public.monthly_staff_adjustment_log WHERE year_month = '2026-12';
CREATE TABLE IF NOT EXISTS public._m9_backup_148_employee AS
  SELECT * FROM public.store_employees WHERE employee_code IN ('FK0482','FK0389');
-- 雙店長新增列的 id（還原用）
CREATE TABLE IF NOT EXISTS public._m9_backup_148_dual (kind text NOT NULL, id uuid NOT NULL, employee_code text, store_id uuid);
ALTER TABLE public._m9_backup_148_mss ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._m9_backup_148_summary ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._m9_backup_148_adjlog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._m9_backup_148_employee ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._m9_backup_148_dual ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._m9_backup_148_mss, public._m9_backup_148_summary, public._m9_backup_148_adjlog,
              public._m9_backup_148_employee, public._m9_backup_148_dual FROM anon, authenticated;

-- ===== A. 補登雙店長 =====
DO $$
DECLARE
  actor uuid := 'cdc187e8-0f82-46b7-8247-5782d1dcc259';
  nt text := '補丁148：上線補登（X6）';
  spec jsonb := jsonb_build_array(
    jsonb_build_object('aid','14800000-0000-4000-8000-000000000482','code','FK0482','name','陳寬祐','date','2025-12-01',
      'stores', jsonb_build_array(jsonb_build_object('sc','0017','role','manager'), jsonb_build_object('sc','0047','role','manager'))),
    jsonb_build_object('aid','14800000-0000-4000-8000-000000000389','code','FK0389','name','蔡佳妤','date','2026-09-01',
      'stores', jsonb_build_array(jsonb_build_object('sc','0048','role','manager'), jsonb_build_object('sc','0019','role','acting_manager'))));
  ins int := 0; p jsonb; st jsonb; aid uuid; code text; nm text; dt date; sid uuid; n int; srow record; hid uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = actor) THEN RAISE EXCEPTION '找不到 actor 帳號（補丁 145 同一個），已中止'; END IF;

  FOR p IN SELECT value FROM jsonb_array_elements(spec) LOOP
    aid := (p->>'aid')::uuid; code := p->>'code'; nm := p->>'name'; dt := (p->>'date')::date;

    -- 已補過（同員編、同生效日、notes 相同、未作廢）就跳過，但要確認內容完整
    IF EXISTS (SELECT 1 FROM public.employee_dual_store_assignments a
               WHERE a.employee_code = code AND a.start_date = dt AND a.notes IS NOT DISTINCT FROM nt AND a.voided_at IS NULL) THEN
      SELECT count(*) INTO n FROM public.employee_dual_store_assignment_stores s
        JOIN public.employee_dual_store_assignments a ON a.id = s.assignment_id
        WHERE a.employee_code = code AND a.start_date = dt AND a.notes = nt AND a.voided_at IS NULL;
      IF n <> jsonb_array_length(p->'stores') THEN RAISE EXCEPTION '% 已有補登段但門市數不符，已中止', code; END IF;
      RAISE NOTICE '% 雙店長已補登過，跳過', code;
      CONTINUE;
    END IF;

    IF (SELECT count(*) FROM public._m9_backup_148_employee) <> 4 THEN RAISE EXCEPTION '兩人主檔備份不是預期 4 筆（陳寬祐 2、蔡佳妤 2），已中止'; END IF;

    -- 守衛：此人目前沒有任何雙店長紀錄、員工姓名與主檔一致、門市都存在且啟用
    IF EXISTS (SELECT 1 FROM public.employee_dual_store_assignments WHERE employee_code = code) THEN RAISE EXCEPTION '% 已有雙店長紀錄，已中止', code; END IF;
    IF EXISTS (SELECT 1 FROM public.employee_movement_history WHERE employee_code = code AND movement_type IN ('dual_store_assign','dual_store_end')) THEN RAISE EXCEPTION '% 已有雙店長異動，已中止', code; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.store_employees e WHERE e.employee_code = code AND e.is_active AND e.employee_name = nm) THEN RAISE EXCEPTION '% 主檔沒有在職且姓名為「%」的資料，已中止', code, nm; END IF;
    IF EXISTS (SELECT 1 FROM public.store_employees e WHERE e.employee_code = code AND e.employee_name <> nm) THEN RAISE EXCEPTION '% 主檔有姓名不一致的列，已中止', code; END IF;
    FOR st IN SELECT value FROM jsonb_array_elements(p->'stores') LOOP
      SELECT id INTO sid FROM public.stores WHERE store_code = st->>'sc' AND is_active;
      IF sid IS NULL THEN RAISE EXCEPTION '找不到啟用中的門市 %，已中止', st->>'sc'; END IF;
    END LOOP;

    -- 一段雙店長期間（含門市與角色）
    INSERT INTO public.employee_dual_store_assignments (id, employee_code, employee_name, start_date, notes, created_by)
    VALUES (aid, code, nm, dt, nt, actor);
    INSERT INTO public.employee_dual_store_assignment_stores (assignment_id, store_id, role)
    SELECT aid, s.id, x->>'role' FROM jsonb_array_elements(p->'stores') x JOIN public.stores s ON s.store_code = x->>'sc';
    GET DIAGNOSTICS n = ROW_COUNT; IF n <> 2 THEN RAISE EXCEPTION '% 門市段預期 2 列，實際 % 列，已中止', code, n; END IF;

    -- 每店一筆歷史列（與 workspace_dual_store_save 相同：依門市代碼排序、new_value 店長／代理店長）
    FOR srow IN SELECT s.store_id, s.role FROM public.employee_dual_store_assignment_stores s
                JOIN public.stores t ON t.id = s.store_id WHERE s.assignment_id = aid ORDER BY t.store_code, s.store_id LOOP
      INSERT INTO public.employee_movement_history (employee_code, employee_name, store_id, movement_type, movement_date, old_value, new_value, notes, created_by, dual_assignment_id, created_at)
      VALUES (code, nm, srow.store_id, 'dual_store_assign', dt, NULL, CASE srow.role WHEN 'manager' THEN '店長' ELSE '代理店長' END, nt, actor, aid, clock_timestamp())
      RETURNING id INTO hid;
      INSERT INTO public._m9_backup_148_dual (kind, id, employee_code, store_id) VALUES ('history', hid, code, srow.store_id);
    END LOOP;
    INSERT INTO public._m9_backup_148_dual (kind, id, employee_code) VALUES ('assignment', aid, code);
    ins := ins + 1;
  END LOOP;

  -- 本次有實際寫入才比對主檔（重複執行跳過時，主檔可能已被正常修改）
  IF ins > 0 AND EXISTS (SELECT 1 FROM (SELECT * FROM public.store_employees WHERE employee_code IN ('FK0482','FK0389')
                            EXCEPT SELECT * FROM public._m9_backup_148_employee) d) THEN
    RAISE EXCEPTION '陳寬祐／蔡佳妤主檔在補登後與備份不同，已中止（觸發器改了主檔）';
  END IF;
END $$;

-- ===== B. 刪除 2026-12 月結名單 =====
DO $$
DECLARE n int; stores_ok text; r record;
BEGIN
  -- 已做過：備份已存在、現在 2026-12 名單與彙總都是 0 列 → 跳過
  IF NOT EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE year_month = '2026-12')
     AND NOT EXISTS (SELECT 1 FROM public.monthly_store_summary WHERE year_month = '2026-12')
     AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_adjustment_log WHERE year_month = '2026-12')
     AND (SELECT count(*) FROM public._m9_backup_148_mss) = 46 THEN
    RAISE NOTICE '2026-12 名單已刪除過，跳過 B';
    RETURN;
  END IF;

  -- 守衛
  -- 備份與現有列 id 必須雙向一致（備份表若是舊的，新列沒有備份就不能刪）
  IF EXISTS ((SELECT id FROM public.monthly_staff_status WHERE year_month = '2026-12' EXCEPT SELECT id FROM public._m9_backup_148_mss)
             UNION ALL (SELECT id FROM public._m9_backup_148_mss EXCEPT SELECT id FROM public.monthly_staff_status WHERE year_month = '2026-12')) THEN
    RAISE EXCEPTION '名單備份與現有 2026-12 名單的 id 不一致，已中止'; END IF;
  IF EXISTS ((SELECT id FROM public.monthly_store_summary WHERE year_month = '2026-12' EXCEPT SELECT id FROM public._m9_backup_148_summary)
             UNION ALL (SELECT id FROM public._m9_backup_148_summary EXCEPT SELECT id FROM public.monthly_store_summary WHERE year_month = '2026-12')) THEN
    RAISE EXCEPTION '彙總備份與現有 2026-12 彙總的 id 不一致，已中止'; END IF;
  IF EXISTS ((SELECT id FROM public.monthly_staff_adjustment_log WHERE year_month = '2026-12' EXCEPT SELECT id FROM public._m9_backup_148_adjlog)
             UNION ALL (SELECT id FROM public._m9_backup_148_adjlog EXCEPT SELECT id FROM public.monthly_staff_adjustment_log WHERE year_month = '2026-12')) THEN
    RAISE EXCEPTION '調整記錄備份與現有 2026-12 調整記錄的 id 不一致，已中止'; END IF;
  IF (SELECT count(*) FROM public.monthly_staff_status WHERE year_month = '2026-12') <> 46 THEN RAISE EXCEPTION '2026-12 名單不是 46 列，已中止'; END IF;
  IF (SELECT count(*) FROM public._m9_backup_148_mss) <> 46 THEN RAISE EXCEPTION '名單備份不是 46 列，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE year_month = '2026-12'
             AND (status IS DISTINCT FROM 'draft' OR coalesce(sales_amount,0) <> 0 OR coalesce(transaction_count,0) <> 0
                  OR submitted_at IS NOT NULL OR confirmed_at IS NOT NULL)) THEN
    RAISE EXCEPTION '2026-12 名單有非 draft、已送審／確認、或業績／交易數不為 0 的列，已中止';
  END IF;
  SELECT string_agg(s.store_code, ',' ORDER BY s.store_code) INTO stores_ok
    FROM (SELECT DISTINCT store_id FROM public.monthly_staff_status WHERE year_month = '2026-12') d JOIN public.stores s ON s.id = d.store_id;
  IF stores_ok IS DISTINCT FROM '0004,0017,0021,0024B,0029B,0030,0049,0053' THEN RAISE EXCEPTION '2026-12 名單門市不是預期 8 家（實際：%），已中止', stores_ok; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_store_summary WHERE year_month = '2026-12'
             AND (store_status NOT IN ('pending','in_progress') OR submitted_at IS NOT NULL OR confirmed_at IS NOT NULL
                  OR coalesce(total_gross_profit,0) <> 0 OR coalesce(total_customer_count,0) <> 0
                  OR coalesce(regular_prescription_count,0) <> 0 OR coalesce(chronic_prescription_count,0) <> 0
                  OR coalesce(prescription_addon_only_count,0) <> 0 OR prescription_data_updated_at IS NOT NULL)) THEN
    RAISE EXCEPTION '2026-12 彙總有已送審／確認、或業績／處方資料不為 0 的列，已中止'; END IF;
  IF (SELECT count(*) FROM public.monthly_store_summary WHERE year_month = '2026-12') <> 8 THEN RAISE EXCEPTION '2026-12 彙總不是 8 列，已中止'; END IF;
  IF (SELECT count(*) FROM public._m9_backup_148_summary) <> 8 THEN RAISE EXCEPTION '彙總備份不是 8 列，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_store_summary x WHERE x.year_month = '2026-12'
             AND x.store_id NOT IN (SELECT DISTINCT store_id FROM public.monthly_staff_status WHERE year_month = '2026-12')) THEN
    RAISE EXCEPTION '2026-12 彙總有名單以外的門市，已中止';
  END IF;
  IF (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE year_month = '2026-12') <> 2
     OR (SELECT count(*) FROM public._m9_backup_148_adjlog) <> 2 THEN RAISE EXCEPTION '2026-12 調整記錄不是預期 2 列，已中止'; END IF;
  -- 相依資料：不可有任何列參照這 46 列
  IF EXISTS (SELECT 1 FROM public.monthly_performance_details WHERE staff_status_id IN (SELECT id FROM public._m9_backup_148_mss)) THEN RAISE EXCEPTION 'monthly_performance_details 有參照 2026-12 名單的列，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.employee_purchase_sales WHERE matched_staff_status_id IN (SELECT id FROM public._m9_backup_148_mss)) THEN RAISE EXCEPTION 'employee_purchase_sales 有參照 2026-12 名單的列，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_staff_recheck WHERE year_month = '2026-12' OR monthly_staff_status_id IN (SELECT id FROM public._m9_backup_148_mss)) THEN RAISE EXCEPTION 'monthly_staff_recheck 有 2026-12 資料，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_staff_adjustment_log WHERE monthly_staff_status_id IN (SELECT id FROM public._m9_backup_148_mss) AND year_month <> '2026-12') THEN RAISE EXCEPTION '其他月份調整記錄參照 2026-12 名單列，已中止'; END IF;

  -- 提醒：有手填交通費／支援時數／手動新增的列，刪除後需重新填（備份涵蓋）
  FOR r IN SELECT s.store_code, m.employee_code, m.monthly_transport_expense FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id
           WHERE m.year_month = '2026-12' AND (coalesce(m.monthly_transport_expense,0) <> 0 OR coalesce(m.is_manually_added,false)) LOOP
    RAISE NOTICE '將刪除含手填資料的列：門市 % 員編 % 交通費 %', r.store_code, r.employee_code, r.monthly_transport_expense;
  END LOOP;

  -- 刪除
  DELETE FROM public.monthly_staff_adjustment_log WHERE year_month = '2026-12';
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 2 THEN RAISE EXCEPTION '調整記錄刪除預期 2 列，實際 % 列，已中止', n; END IF;
  DELETE FROM public.monthly_staff_status WHERE year_month = '2026-12';
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 46 THEN RAISE EXCEPTION '名單刪除預期 46 列，實際 % 列，已中止', n; END IF;
  DELETE FROM public.monthly_store_summary WHERE year_month = '2026-12';
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 8 THEN RAISE EXCEPTION '彙總刪除預期 8 列，實際 % 列，已中止', n; END IF;
END $$;
COMMIT;
