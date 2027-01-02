-- 補丁 187 還原：放回 17 列名單、0019／0064 的送審狀態、員購配對、覆核、調整記錄、交通費暫存。備份表保留。
-- 以下情況中止：之後已初始化或已有 2026-12 名單列；兩店摘要已重新送審／確認；刪除後有人改過這 17 人的交通費暫存。
-- 放回時暫停名單與月摘要的使用者觸發器，讓資料（含 updated_at、計算區塊）與刪除前完全相同，也不受補丁 188 防護觸發器阻擋。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.monthly_store_summary, public.monthly_staff_status, public.monthly_transport_pending,
           public.monthly_staff_recheck, public.monthly_staff_adjustment_log, public.employee_purchase_sales,
           public.monthly_init_runs IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE cols text; n int; expect int; marked boolean := false; t record;
BEGIN
  IF to_regclass('public._m9_backup_187_mss') IS NULL OR to_regclass('public._m9_backup_187_summary') IS NULL
     OR to_regclass('public._m9_backup_187_eps') IS NULL OR to_regclass('public._m9_backup_187_recheck') IS NULL
     OR to_regclass('public._m9_backup_187_adjlog') IS NULL OR to_regclass('public._m9_backup_187_pending') IS NULL THEN
    RAISE EXCEPTION '找不到補丁 187 的備份表，已中止';
  END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_init_runs WHERE year_month = '2026-12' AND NOT dry_run) THEN
    RAISE EXCEPTION '2026-12 已初始化過（monthly_init_runs），不能放回備份，已中止';
  END IF;
  IF to_regclass('public.monthly_store_initializations') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.monthly_store_initializations WHERE year_month = ''2026-12'')' INTO marked;
    IF marked THEN RAISE EXCEPTION '2026-12 已有門市初始化標記，不能放回備份，已中止'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.monthly_staff_status WHERE year_month = '2026-12') THEN
    RAISE EXCEPTION '現在已有 2026-12 名單列（已初始化、手動新增或已還原過），已中止';
  END IF;
  IF (SELECT count(*) FROM public.monthly_store_summary x JOIN public._m9_backup_187_summary b ON b.id = x.id
        WHERE x.store_status IN ('pending','in_progress') AND x.submitted_at IS NULL AND x.confirmed_at IS NULL) <> 2 THEN
    RAISE EXCEPTION '0019／0064 月摘要已重新送審、確認或不存在，已中止';
  END IF;
  -- 交通費暫存：刪除後若有人改過金額或原因，不覆蓋
  IF EXISTS (
    WITH keys AS (SELECT store_id, upper(btrim(employee_code)) code FROM public._m9_backup_187_mss),
    cur AS (SELECT p.store_id, upper(btrim(p.employee_code)) code, p.monthly_transport_expense amt, coalesce(p.transport_expense_notes,'') note
            FROM public.monthly_transport_pending p JOIN keys k ON k.store_id = p.store_id AND k.code = upper(btrim(p.employee_code))
            WHERE p.year_month = '2026-12'),
    old AS (SELECT store_id, upper(btrim(employee_code)) code, monthly_transport_expense amt, coalesce(transport_expense_notes,'') note
            FROM public._m9_backup_187_pending WHERE year_month = '2026-12')
    SELECT 1 FROM cur FULL JOIN old USING (store_id, code)
    WHERE coalesce(cur.amt,0) <> coalesce(old.amt,0) OR (coalesce(cur.amt,0) <> 0 AND cur.note IS DISTINCT FROM old.note)) THEN
    RAISE EXCEPTION '刪除後有人改過這些人員的交通費暫存，請先處理再還原，已中止';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid IN ('public.monthly_staff_status'::regclass, 'public.monthly_store_summary'::regclass)
             AND NOT tgisinternal AND tgenabled <> 'O') THEN
    RAISE EXCEPTION '名單或月摘要有停用中的觸發器，已中止（避免還原後被一併啟用）';
  END IF;

  ALTER TABLE public.monthly_staff_status DISABLE TRIGGER USER;
  ALTER TABLE public.monthly_store_summary DISABLE TRIGGER USER;

  -- 名單（欄位逐一列出以避開產生欄位）
  SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) INTO cols FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'monthly_staff_status' AND is_generated = 'NEVER';
  EXECUTE format('INSERT INTO public.monthly_staff_status (%1$s) SELECT %1$s FROM public._m9_backup_187_mss', cols);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 17 THEN RAISE EXCEPTION '名單還原預期 17 列，實際 % 列，已中止', n; END IF;

  UPDATE public.monthly_store_summary x SET store_status = b.store_status, submitted_at = b.submitted_at, submitted_by = b.submitted_by, updated_at = b.updated_at
    FROM public._m9_backup_187_summary b WHERE b.id = x.id;
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 2 THEN RAISE EXCEPTION '月摘要還原預期 2 列，實際 % 列，已中止', n; END IF;

  ALTER TABLE public.monthly_staff_status ENABLE TRIGGER USER;
  ALTER TABLE public.monthly_store_summary ENABLE TRIGGER USER;

  -- 交通費暫存：換回刪除前的列
  DELETE FROM public.monthly_transport_pending p USING public._m9_backup_187_mss m
    WHERE p.year_month = '2026-12' AND p.store_id = m.store_id AND upper(btrim(p.employee_code)) = upper(btrim(m.employee_code));
  DELETE FROM public.monthly_transport_pending WHERE id IN (SELECT id FROM public._m9_backup_187_pending);

  FOR t IN SELECT * FROM (VALUES ('monthly_transport_pending','pending'), ('monthly_staff_recheck','recheck'), ('monthly_staff_adjustment_log','adjlog')) v(tbl, bk) LOOP
    SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) INTO cols FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t.tbl AND is_generated = 'NEVER';
    EXECUTE format('INSERT INTO public.%I (%s) SELECT %s FROM public._m9_backup_187_%s', t.tbl, cols, cols, t.bk);
    GET DIAGNOSTICS n = ROW_COUNT;
    EXECUTE format('SELECT count(*) FROM public._m9_backup_187_%s', t.bk) INTO expect;
    IF n <> expect THEN RAISE EXCEPTION '% 還原預期 % 筆，實際 % 筆，已中止', t.tbl, expect, n; END IF;
  END LOOP;

  -- 員購配對（只補回仍為空白的；銷售資料若已重新匯入就略過並提示）
  UPDATE public.employee_purchase_sales e SET matched_staff_status_id = b.matched_staff_status_id
    FROM public._m9_backup_187_eps b WHERE b.id = e.id AND e.matched_staff_status_id IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; SELECT count(*) INTO expect FROM public._m9_backup_187_eps;
  IF n <> expect THEN RAISE NOTICE '員購配對備份 % 筆，補回 % 筆（其餘已重新匯入或重新配對）', expect, n; END IF;
END $$;
COMMIT;
