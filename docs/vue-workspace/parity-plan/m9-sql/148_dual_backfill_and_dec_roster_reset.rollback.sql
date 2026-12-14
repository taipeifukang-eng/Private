-- 補丁 148 還原：刪掉補登的雙店長三種列，放回刪除的 2026-12 名單、彙總與調整記錄
-- 前置：備份表 _m9_backup_148_* 必須存在；雙店長段若已被取消／作廢或有後續異動就中止（請先處理）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE cols text; n int;
BEGIN
  IF to_regclass('public._m9_backup_148_mss') IS NULL OR to_regclass('public._m9_backup_148_summary') IS NULL
     OR to_regclass('public._m9_backup_148_adjlog') IS NULL OR to_regclass('public._m9_backup_148_dual') IS NULL THEN
    RAISE EXCEPTION '找不到補丁 148 的備份表，已中止';
  END IF;

  -- 1. 雙店長：歷史列 → 門市段 → 主段（還原前確認沒被動過）
  IF EXISTS (SELECT 1 FROM public.employee_dual_store_assignments a WHERE a.id IN (SELECT id FROM public._m9_backup_148_dual WHERE kind='assignment')
             AND (a.end_date IS NOT NULL OR a.voided_at IS NOT NULL)) THEN RAISE EXCEPTION '補登的雙店長段已被取消或作廢，請先處理再還原'; END IF;
  IF EXISTS (SELECT 1 FROM public.employee_movement_history h WHERE h.dual_assignment_id IN (SELECT id FROM public._m9_backup_148_dual WHERE kind='assignment')
             AND h.id NOT IN (SELECT id FROM public._m9_backup_148_dual WHERE kind='history')) THEN RAISE EXCEPTION '補登的雙店長段有其他異動，請先處理再還原'; END IF;
  DELETE FROM public.employee_movement_history WHERE id IN (SELECT id FROM public._m9_backup_148_dual WHERE kind='history');
  DELETE FROM public.employee_dual_store_assignment_stores WHERE assignment_id IN (SELECT id FROM public._m9_backup_148_dual WHERE kind='assignment');
  DELETE FROM public.employee_dual_store_assignments WHERE id IN (SELECT id FROM public._m9_backup_148_dual WHERE kind='assignment');

  -- 2. 放回 2026-12 名單（不可與現有列衝突；欄位逐一列出以避開產生欄位）
  IF EXISTS (SELECT 1 FROM public.monthly_staff_status m WHERE m.year_month = '2026-12') THEN RAISE EXCEPTION '現在已有 2026-12 名單，不能放回備份，已中止'; END IF;
  SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) INTO cols FROM information_schema.columns
    WHERE table_schema='public' AND table_name='monthly_staff_status' AND is_generated='NEVER';
  EXECUTE format('INSERT INTO public.monthly_staff_status (%1$s) SELECT %1$s FROM public._m9_backup_148_mss', cols);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 46 THEN RAISE EXCEPTION '名單還原預期 46 列，實際 % 列，已中止', n; END IF;

  -- 3. 彙總（有產生欄位 total_chronic_prescription_count，不能直接 SELECT *）
  IF EXISTS (SELECT 1 FROM public.monthly_store_summary x WHERE x.year_month = '2026-12') THEN RAISE EXCEPTION '現在已有 2026-12 彙總，已中止'; END IF;
  SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) INTO cols FROM information_schema.columns
    WHERE table_schema='public' AND table_name='monthly_store_summary' AND is_generated='NEVER';
  EXECUTE format('INSERT INTO public.monthly_store_summary (%1$s) SELECT %1$s FROM public._m9_backup_148_summary', cols);
  GET DIAGNOSTICS n = ROW_COUNT; IF n <> 8 THEN RAISE EXCEPTION '彙總還原預期 8 列，實際 % 列，已中止', n; END IF;

  -- 4. 調整記錄
  SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) INTO cols FROM information_schema.columns
    WHERE table_schema='public' AND table_name='monthly_staff_adjustment_log' AND is_generated='NEVER';
  EXECUTE format('INSERT INTO public.monthly_staff_adjustment_log (%1$s) SELECT %1$s FROM public._m9_backup_148_adjlog b WHERE NOT EXISTS (SELECT 1 FROM public.monthly_staff_adjustment_log l WHERE l.id = b.id)', cols);
END $$;
COMMIT;
