-- M9 正式區補丁 187「清除 2026-12 提早建立的 17 筆月名單，0019、0064 退回未送審」（2027-01-01 寫好；套用要使用者逐次同意）。
-- 規格：docs/vue-workspace/parity-plan/roster-init-gate-spec.md 決定 6。
-- 白話：
--   1. 刪 monthly_staff_status 2026-12 指定的 17 列（以門市代號＋員編比對），之後由初始化重建。
--   2. 0019、0064 的 2026-12 月摘要只改 store_status='pending'、清 submitted_at／submitted_by；統計數字與支援時數不動。
--   3. 相依資料：員購配對（外鍵 SET NULL）先備份；覆核與調整記錄中指向這 17 列的紀錄先備份再刪；
--      交通費暫存（這 17 人 2026-12）改回「尚未併入」（merged_at／merged_status_id 清空），初始化前看得到，初始化時再帶入。
--      名單表沒有 DELETE 觸發器，刪除不會自動改暫存。
--   任一前置條件不符就 RAISE EXCEPTION，整個交易取消。已套用過再跑一次不做任何事。
--   建議與補丁 188（防護）同一時段套用：未套防護前，異動登錄仍可能因月摘要存在而再建列。
-- 備份：_m9_backup_187_mss／_summary／_eps／_recheck／_adjlog／_pending。
-- 還原：187_dec_2026_early_roster_cleanup.rollback.sql；驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.monthly_store_summary, public.monthly_staff_status, public.monthly_transport_pending,
           public.monthly_staff_recheck, public.monthly_staff_adjustment_log, public.employee_purchase_sales,
           public.monthly_performance_details, public.monthly_init_runs IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  spec jsonb := '{"0004":["FKPT070"],"0015B":["FKF01507"],"0032":["FKPT072"],"0048":["FK0954","FK0957","FK0855","FK0389"],"0019":["FK1309","FK1295","FK0602","FK0780","FK1103","FK1233","FK0389"],"0064":["FK0882","FK1137","FK1085"]}';
  ids uuid[]; sum_ids uuid[]; n int; expect int; marked boolean := false; t text;
BEGIN
  -- 已套用過：備份完整、2026-12 沒有名單列、沒有已送審摘要 → 什麼都不做
  IF to_regclass('public._m9_backup_187_mss') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE year_month = '2026-12')
     AND NOT EXISTS (SELECT 1 FROM public.monthly_store_summary WHERE year_month = '2026-12' AND store_status = 'submitted') THEN
    RAISE NOTICE '補丁 187 已套用過，不做任何事';
    RETURN;
  END IF;

  -- ===== 前置檢查 =====
  SELECT count(*), array_agg(m.id) INTO n, ids FROM public.monthly_staff_status m WHERE m.year_month = '2026-12';
  IF n <> 17 THEN RAISE EXCEPTION '2026-12 名單不是 17 列（實際 % 列），已中止', n; END IF;
  IF EXISTS (
       (SELECT k.key, v.value FROM jsonb_each(spec) k, jsonb_array_elements_text(k.value) v
        EXCEPT SELECT s.store_code::text, m.employee_code::text FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id WHERE m.year_month = '2026-12')
       UNION ALL
       (SELECT s.store_code::text, m.employee_code::text FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id WHERE m.year_month = '2026-12'
        EXCEPT SELECT k.key, v.value FROM jsonb_each(spec) k, jsonb_array_elements_text(k.value) v)) THEN
    RAISE EXCEPTION '2026-12 名單的門市＋員編與指定的 17 組不一致，已中止';
  END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE id = ANY(ids) AND status = 'confirmed')
     OR EXISTS (SELECT 1 FROM public.monthly_store_summary WHERE year_month = '2026-12' AND (store_status = 'confirmed' OR confirmed_at IS NOT NULL)) THEN
    RAISE EXCEPTION '2026-12 有已確認的名單或月摘要，已中止';
  END IF;
  SELECT array_agg(x.id), string_agg(s.store_code, ',' ORDER BY s.store_code) INTO sum_ids, t
    FROM public.monthly_store_summary x JOIN public.stores s ON s.id = x.store_id
    WHERE x.year_month = '2026-12' AND x.store_status = 'submitted';
  IF t IS DISTINCT FROM '0019,0064' THEN RAISE EXCEPTION '2026-12 已送審的月摘要不是 0019、0064（實際：%），已中止', coalesce(t, '無'); END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_init_runs WHERE year_month = '2026-12' AND NOT dry_run) THEN
    RAISE EXCEPTION 'monthly_init_runs 已有 2026-12 非預覽紀錄，已中止';
  END IF;
  IF to_regclass('public.monthly_store_initializations') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.monthly_store_initializations WHERE year_month = ''2026-12'')' INTO marked;
    IF marked THEN RAISE EXCEPTION '2026-12 已有門市初始化標記，已中止'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_performance_details WHERE staff_status_id = ANY(ids)) THEN
    RAISE EXCEPTION 'monthly_performance_details 有參照這些名單列（刪除會連帶刪除），已中止';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND confrelid = 'public.monthly_staff_status'::regclass
             AND conrelid NOT IN ('public.monthly_performance_details'::regclass, 'public.employee_purchase_sales'::regclass)) THEN
    RAISE EXCEPTION '有未知的外鍵指向 monthly_staff_status，已中止';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND NOT tgisinternal AND (tgtype & 8) = 8) THEN
    RAISE EXCEPTION 'monthly_staff_status 有未知的 DELETE 觸發器，已中止';
  END IF;

  -- ===== 備份（已存在代表曾套用又還原；內容必須與現況一致才沿用） =====
  CREATE TABLE IF NOT EXISTS public._m9_backup_187_mss AS
    SELECT * FROM public.monthly_staff_status WHERE id = ANY(ids);
  CREATE TABLE IF NOT EXISTS public._m9_backup_187_summary AS
    SELECT * FROM public.monthly_store_summary WHERE id = ANY(sum_ids);
  CREATE TABLE IF NOT EXISTS public._m9_backup_187_eps AS
    SELECT * FROM public.employee_purchase_sales WHERE matched_staff_status_id = ANY(ids);
  CREATE TABLE IF NOT EXISTS public._m9_backup_187_recheck AS
    SELECT * FROM public.monthly_staff_recheck r WHERE r.monthly_staff_status_id = ANY(ids)
      OR (r.year_month = '2026-12' AND EXISTS (SELECT 1 FROM public.monthly_staff_status m WHERE m.id = ANY(ids) AND m.store_id = r.store_id AND upper(btrim(m.employee_code)) = upper(btrim(r.employee_code))));
  CREATE TABLE IF NOT EXISTS public._m9_backup_187_adjlog AS
    SELECT * FROM public.monthly_staff_adjustment_log a WHERE a.monthly_staff_status_id = ANY(ids)
      OR (a.year_month = '2026-12' AND EXISTS (SELECT 1 FROM public.monthly_staff_status m WHERE m.id = ANY(ids) AND m.store_id = a.store_id AND upper(btrim(m.employee_code)) = upper(btrim(a.employee_code))));
  CREATE TABLE IF NOT EXISTS public._m9_backup_187_pending AS
    SELECT * FROM public.monthly_transport_pending p WHERE p.merged_status_id = ANY(ids)
      OR (p.year_month = '2026-12' AND EXISTS (SELECT 1 FROM public.monthly_staff_status m WHERE m.id = ANY(ids) AND m.store_id = p.store_id AND upper(btrim(m.employee_code)) = upper(btrim(p.employee_code))));
  FOREACH t IN ARRAY ARRAY['mss','summary','eps','recheck','adjlog','pending'] LOOP
    EXECUTE format('ALTER TABLE public._m9_backup_187_%s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public._m9_backup_187_%s FROM PUBLIC, anon, authenticated', t);
  END LOOP;

  IF EXISTS ((SELECT to_jsonb(m) FROM public.monthly_staff_status m WHERE m.id = ANY(ids) EXCEPT SELECT to_jsonb(b) FROM public._m9_backup_187_mss b)
             UNION ALL (SELECT to_jsonb(b) FROM public._m9_backup_187_mss b EXCEPT SELECT to_jsonb(m) FROM public.monthly_staff_status m WHERE m.id = ANY(ids))) THEN
    RAISE EXCEPTION '既有的名單備份與現況不一致（舊備份？請確認後改名或移除 _m9_backup_187_*），已中止';
  END IF;
  IF EXISTS ((SELECT id, store_status, submitted_at, submitted_by FROM public.monthly_store_summary WHERE id = ANY(sum_ids)
              EXCEPT SELECT id, store_status, submitted_at, submitted_by FROM public._m9_backup_187_summary)
             UNION ALL (SELECT id, store_status, submitted_at, submitted_by FROM public._m9_backup_187_summary
              EXCEPT SELECT id, store_status, submitted_at, submitted_by FROM public.monthly_store_summary WHERE id = ANY(sum_ids))) THEN
    RAISE EXCEPTION '既有的月摘要備份與現況不一致，已中止';
  END IF;
  -- 參照資料：現有的每一筆都要在備份內
  IF EXISTS (SELECT 1 FROM public.employee_purchase_sales x WHERE x.matched_staff_status_id = ANY(ids)
               AND NOT EXISTS (SELECT 1 FROM public._m9_backup_187_eps b WHERE b.id = x.id AND b.matched_staff_status_id = x.matched_staff_status_id))
     OR EXISTS (SELECT 1 FROM public.monthly_staff_recheck x WHERE x.monthly_staff_status_id = ANY(ids)
               AND NOT EXISTS (SELECT 1 FROM public._m9_backup_187_recheck b WHERE b.id = x.id))
     OR EXISTS (SELECT 1 FROM public.monthly_staff_adjustment_log x WHERE x.monthly_staff_status_id = ANY(ids)
               AND NOT EXISTS (SELECT 1 FROM public._m9_backup_187_adjlog b WHERE b.id = x.id))
     OR EXISTS (SELECT 1 FROM public.monthly_transport_pending x WHERE x.merged_status_id = ANY(ids)
               AND NOT EXISTS (SELECT 1 FROM public._m9_backup_187_pending b WHERE b.id = x.id)) THEN
    RAISE EXCEPTION '既有的參照備份不完整，已中止';
  END IF;

  -- ===== 執行 =====
  DELETE FROM public.monthly_staff_recheck WHERE id IN (SELECT id FROM public._m9_backup_187_recheck);
  GET DIAGNOSTICS n = ROW_COUNT; SELECT count(*) INTO expect FROM public._m9_backup_187_recheck;
  IF n <> expect THEN RAISE EXCEPTION '覆核刪除預期 % 筆，實際 % 筆，已中止', expect, n; END IF;
  DELETE FROM public.monthly_staff_adjustment_log WHERE id IN (SELECT id FROM public._m9_backup_187_adjlog);
  GET DIAGNOSTICS n = ROW_COUNT; SELECT count(*) INTO expect FROM public._m9_backup_187_adjlog;
  IF n <> expect THEN RAISE EXCEPTION '調整記錄刪除預期 % 筆，實際 % 筆，已中止', expect, n; END IF;

  DELETE FROM public.monthly_staff_status WHERE id = ANY(ids);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 17 THEN RAISE EXCEPTION '名單刪除預期 17 列，實際 % 列，已中止', n; END IF;

  UPDATE public.monthly_transport_pending SET merged_at = NULL, merged_status_id = NULL
    WHERE id IN (SELECT id FROM public._m9_backup_187_pending);
  GET DIAGNOSTICS n = ROW_COUNT; SELECT count(*) INTO expect FROM public._m9_backup_187_pending;
  IF n <> expect THEN RAISE EXCEPTION '交通費暫存更新預期 % 筆，實際 % 筆，已中止', expect, n; END IF;

  UPDATE public.monthly_store_summary SET store_status = 'pending', submitted_at = NULL, submitted_by = NULL
    WHERE id = ANY(sum_ids);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 2 THEN RAISE EXCEPTION '月摘要更新預期 2 列，實際 % 列，已中止', n; END IF;
END $$;
COMMIT;
