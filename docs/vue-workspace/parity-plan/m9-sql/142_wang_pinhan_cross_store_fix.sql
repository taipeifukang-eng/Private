-- 142 王品涵 FK0855 2026-01 兩列改為「跨店支援」（2026-12-11 使用者規格：正職同月分在兩家店上班、不是雙店長）
-- 動作：門市 0048（目前 full_month、區塊 1）與門市 0019（目前 support_rotation）兩列的 monthly_status 都改成 cross_store_support；原因、天數、備註不動。
--       正職非整月狀態由觸發器重算區塊：0048 區塊 1 -> 3（使用者已同意改變已確認月份的獎金區塊）；0019 區塊維持。
-- 守衛：必須先套用 141（CHECK 已有 cross_store_support）；以「員編＋月份＋門市代碼＋目前狀態」找列，筆數必須剛好 2，否則整批中止；
--       已套用過（備份 2 筆且兩列都已是 cross_store_support）就不動。不寫死列 id，直接 UPDATE 這 2 個列 id（不經依異動重算）。
-- 每個有變動的欄位寫 monthly_staff_adjustment_log（標籤「補丁142：王品涵跨店支援更正（2026-12-11 規格 X1）」）；改動前整列備份到 monthly_status_fix_backups（patch='142'）。可重複執行。
-- 還原：142_wang_pinhan_cross_store_fix.rollback.sql。驗證（唯讀）：142_wang_pinhan_cross_store_fix.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.monthly_status_fix_backups (
  patch text NOT NULL,
  row_id uuid NOT NULL,
  row_data jsonb NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (patch, row_id)
);
ALTER TABLE public.monthly_status_fix_backups ENABLE ROW LEVEL SECURITY;

DO $fix$
DECLARE
  v_label constant text := '補丁142：王品涵跨店支援更正（2026-12-11 規格 X1）';
  v_n integer; v_done integer; v_ids uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.monthly_staff_status'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%cross_store_support%') THEN
    RAISE EXCEPTION '142 需要先套用 141（monthly_status CHECK 還沒有 cross_store_support）';
  END IF;
  CREATE TEMP TABLE _p142 (store_code text, from_status text, from_block integer) ON COMMIT DROP;
  INSERT INTO _p142 VALUES ('0048', 'full_month', 1), ('0019', 'support_rotation', NULL);

  SELECT count(*) INTO v_done FROM public.monthly_status_fix_backups WHERE patch = '142';
  IF v_done = 2 AND (SELECT count(*) FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '142' AND b.row_id = m.id
                      WHERE m.monthly_status = 'cross_store_support') = 2 THEN
    RAISE NOTICE '142 已套用過（備份 2 筆、兩列都已是跨店支援），不動'; RETURN;
  END IF;
  IF v_done <> 0 THEN RAISE EXCEPTION '142 已有 % 筆備份但資料不是目標值，請先檢查或執行 rollback', v_done; END IF;

  SELECT array_agg(m.id) INTO v_ids
    FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id JOIN _p142 p ON p.store_code = s.store_code
   WHERE upper(btrim(m.employee_code)) = 'FK0855' AND m.year_month = '2026-01' AND m.monthly_status = p.from_status
     AND (p.from_block IS NULL OR m.calculated_block = p.from_block);
  IF coalesce(array_length(v_ids, 1), 0) <> 2 THEN
    RAISE EXCEPTION '142 預期找到 2 列（FK0855 2026-01：0048 full_month 區塊1、0019 support_rotation），實際 % 列，資料已被改過，已中止、未做任何修改', coalesce(array_length(v_ids, 1), 0);
  END IF;
  IF (SELECT count(DISTINCT store_id) FROM public.monthly_staff_status WHERE id = ANY(v_ids)) <> 2 THEN RAISE EXCEPTION '142 兩列必須在不同門市，已中止'; END IF;

  INSERT INTO public.monthly_status_fix_backups (patch, row_id, row_data)
  SELECT '142', m.id, to_jsonb(m) FROM public.monthly_staff_status m WHERE m.id = ANY(v_ids);

  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'monthly_status', m.monthly_status, 'cross_store_support', v_label
    FROM public.monthly_staff_status m WHERE m.id = ANY(v_ids);

  UPDATE public.monthly_staff_status SET monthly_status = 'cross_store_support' WHERE id = ANY(v_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 2 THEN RAISE EXCEPTION '142 實際更新 % 筆，預期 2，已中止', v_n; END IF;

  -- 區塊檢查：0048 區塊 1 -> 3；0019 維持原區塊；兩列都不能掉到 0（未分類）。
  SELECT count(*) INTO v_n FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '142' AND b.row_id = m.id
   WHERE m.calculated_block IS DISTINCT FROM (CASE WHEN (b.row_data->>'calculated_block')::integer = 1 THEN 3 ELSE (b.row_data->>'calculated_block')::integer END);
  IF v_n <> 0 THEN RAISE EXCEPTION '142 有 % 筆獎金區塊不是預期值（區塊 1 應變 3、其他不變），已中止', v_n; END IF;
  RAISE NOTICE '142 已更正 2 列為跨店支援';
END
$fix$;

COMMIT;
