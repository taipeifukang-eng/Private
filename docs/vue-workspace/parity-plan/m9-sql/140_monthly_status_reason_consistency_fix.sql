-- 140 月結狀態與非整月原因依新規則更正（2026-12-11 使用者第二份勾選清單逐筆確認；王品涵 FK0855 2026-01 兩列另待新狀態「跨店支援」）
-- 動作：逐筆把狀態與非整月原因改成勾選結果（30 筆：16 個狀態、26 個原因）；唯讀試算區塊全部不變。
-- 守衛：每筆目前的狀態與原因必須和勾選時相同，否則整批中止；已套用過（備份 30 筆且都已是目標值）就不動；套用後區塊有變就中止。
-- 每個有變動的欄位寫 monthly_staff_adjustment_log（標籤「補丁140：月結狀態與原因一致性更正（2026-12-11 第二份勾選）」）；改動前整列備份到 monthly_status_fix_backups（patch='140'）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $fix$
DECLARE
  v_expected constant integer := 30;
  v_label constant text := '補丁140：月結狀態與原因一致性更正（2026-12-11 第二份勾選）';
  v_n integer; v_bad integer; v_done integer;
BEGIN
  IF to_regclass('public.monthly_status_fix_backups') IS NULL THEN RAISE EXCEPTION '140 需要先套用 138（備份表不存在）'; END IF;
  CREATE TEMP TABLE _p140 (id uuid PRIMARY KEY, code text, ym text, from_status text, from_reason text, to_status text, to_reason text) ON COMMIT DROP;
  INSERT INTO _p140 VALUES
    ('c5c7904f-bcaf-4216-a4c3-63f7e4b5f7a3'::uuid, 'FK0351', '2026-01', 'transferred_in', '調出店', 'transferred_in', '調入店'),
    ('2f4399a4-a60b-440c-a55c-61e17de850bb'::uuid, 'FK0378', '2026-01', 'leave_of_absence', '復職', 'leave_return', '復職'),
    ('ccb069d2-3642-4cc5-975e-146cc97869d2'::uuid, 'FK0882', '2026-10', 'full_month', '調出店', 'support_rotation', NULL),
    ('c5c4e39f-eeba-4fc2-b8b0-ff84043bd195'::uuid, 'FK1222', '2026-06', 'new_hire', '復職', 'new_hire', '入職'),
    ('e6af22b9-fb74-4793-99c2-5c679a059803'::uuid, 'FKF01506', '2026-09', 'full_month', '入職', 'full_month', NULL),
    ('309abc14-d876-4e6c-9a2d-4cd4878bacc5'::uuid, 'FKF01506', '2026-10', 'full_month', '入職', 'full_month', NULL),
    ('ce5b56ff-43a3-4191-9156-e602a135f98e'::uuid, 'FKF01506', '2026-11', 'full_month', '入職', 'full_month', NULL),
    ('d112cf9c-af0f-418a-bb40-2ae50f77674d'::uuid, 'FKPT082', '2026-07', 'full_month', '入職', 'full_month', NULL),
    ('2544400e-0ed5-475f-87a7-c1bbc22cc8b0'::uuid, 'FKPT082', '2026-08', 'full_month', '入職', 'full_month', NULL),
    ('f20025d6-8cab-4f00-91e5-1ecbda04c7c2'::uuid, 'FKPT082', '2026-09', 'full_month', '入職', 'full_month', NULL),
    ('a8e5469f-40a3-4c71-b0ae-c4068b5af065'::uuid, 'FKPT082', '2026-10', 'full_month', '入職', 'full_month', NULL),
    ('b4091ef9-1728-4348-8af1-e6dd17d91199'::uuid, 'FKPT082', '2026-11', 'full_month', '入職', 'full_month', NULL),
    ('f174b125-1d97-4dad-860f-08ac007b65c2'::uuid, 'FKPT085', '2026-07', 'full_month', '入職', 'full_month', NULL),
    ('af5ed5d3-2e06-4ed5-8036-4d65ce00ca6b'::uuid, 'FKPT092', '2026-10', 'full_month', '調入店', 'full_month', NULL),
    ('49ca73a6-d770-4050-aad1-f8b0603ff1aa'::uuid, 'FKPT100', '2026-10', 'full_month', '入職', 'full_month', NULL),
    ('33e861a8-2e8b-4ee2-92ab-f7643deb905d'::uuid, 'FKPT100', '2026-11', 'full_month', '入職', 'full_month', NULL),
    ('0aa95add-a272-4573-b08a-109b3fd4a58f'::uuid, 'FK0129', '2025-12', 'full_month', NULL, 'dual_store_manager', '代理店長-雙'),
    ('71e55989-66a2-460a-bae6-3a444b490214'::uuid, 'FK0129', '2025-12', 'full_month', NULL, 'dual_store_manager', '代理店長-雙'),
    ('ba606c79-ba70-45d1-85b8-1f1f6521b027'::uuid, 'FK0129', '2026-04', 'full_month', '代理店長-雙', 'dual_store_manager', '代理店長-雙'),
    ('90368145-6c92-43fd-850a-f02c0a192472'::uuid, 'FK0195', '2025-12', 'full_month', NULL, 'dual_store_manager', '代理店長-雙'),
    ('9c4b7e4e-85a3-4244-80a7-3baa075104cd'::uuid, 'FK0389', '2025-12', 'full_month', NULL, 'dual_store_manager', '代理店長-雙'),
    ('e79fe47c-56f9-4742-b0bd-84da49bf019d'::uuid, 'FK0389', '2025-12', 'full_month', NULL, 'dual_store_manager', '代理店長-雙'),
    ('fff1a26e-1a5c-45df-9152-c49c69fd77e9'::uuid, 'FK0389', '2026-05', 'full_month', NULL, 'dual_store_manager', '代理店長-雙'),
    ('8fbacf0d-dda1-402a-98c8-9cbb28a230a5'::uuid, 'FK0389', '2026-05', 'full_month', '店長-雙', 'dual_store_manager', '店長-雙'),
    ('5df8db79-3627-4904-8be5-46a27511aa48'::uuid, 'FK0389', '2026-06', 'full_month', NULL, 'dual_store_manager', '代理店長-雙'),
    ('a8517c31-6bad-4fc3-ae63-a607ffbbb0cb'::uuid, 'FK0389', '2026-06', 'full_month', '店長-雙', 'dual_store_manager', '店長-雙'),
    ('b626efbc-2dc9-4152-9249-06a921677acb'::uuid, 'FK0425', '2025-12', 'full_month', NULL, 'dual_store_manager', '店長-雙'),
    ('a13857a1-9945-4d00-ac2a-6b6996951254'::uuid, 'FK0425', '2025-12', 'full_month', NULL, 'dual_store_manager', '店長-雙'),
    ('ccc77d58-2295-4994-ab08-e5ea07203e4e'::uuid, 'FK0482', '2026-10', 'full_month', NULL, 'dual_store_manager', '店長-雙'),
    ('530dcd8c-07d5-40de-8e7c-90e06904aef4'::uuid, 'FK0482', '2026-12', 'full_month', NULL, 'dual_store_manager', '店長-雙');

  SELECT count(*) INTO v_done FROM public.monthly_status_fix_backups WHERE patch = '140';
  IF v_done = v_expected AND NOT EXISTS (SELECT 1 FROM _p140 p JOIN public.monthly_staff_status m ON m.id = p.id
       WHERE m.monthly_status IS DISTINCT FROM p.to_status OR m.partial_month_reason IS DISTINCT FROM p.to_reason) THEN
    RAISE NOTICE '140 已套用過（備份 % 筆、都已是目標值），不動', v_done; RETURN;
  END IF;
  IF v_done <> 0 THEN RAISE EXCEPTION '140 已有 % 筆備份但資料不是目標值，請先檢查或執行 rollback', v_done; END IF;

  SELECT count(*) INTO v_n FROM _p140 p JOIN public.monthly_staff_status m ON m.id = p.id
   WHERE upper(btrim(m.employee_code)) = p.code AND m.year_month = p.ym
     AND m.monthly_status = p.from_status AND m.partial_month_reason IS NOT DISTINCT FROM p.from_reason;
  IF v_n <> v_expected THEN
    RAISE EXCEPTION '140 預期 % 筆和勾選時相同，實際 % 筆，資料已被改過，已中止、未做任何修改', v_expected, v_n;
  END IF;

  INSERT INTO public.monthly_status_fix_backups (patch, row_id, row_data)
  SELECT '140', m.id, to_jsonb(m) FROM public.monthly_staff_status m WHERE m.id IN (SELECT id FROM _p140);

  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'monthly_status', p.from_status, p.to_status, v_label
    FROM _p140 p JOIN public.monthly_staff_status m ON m.id = p.id WHERE p.from_status <> p.to_status;
  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'partial_month_reason', p.from_reason, p.to_reason, v_label
    FROM _p140 p JOIN public.monthly_staff_status m ON m.id = p.id WHERE p.from_reason IS DISTINCT FROM p.to_reason;

  UPDATE public.monthly_staff_status m SET monthly_status = p.to_status, partial_month_reason = p.to_reason
    FROM _p140 p WHERE m.id = p.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> v_expected THEN RAISE EXCEPTION '140 實際更新 % 筆，預期 %，已中止', v_n, v_expected; END IF;

  SELECT count(*) INTO v_bad FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '140' AND b.row_id = m.id
   WHERE m.calculated_block IS DISTINCT FROM (b.row_data->>'calculated_block')::integer;
  IF v_bad <> 0 THEN RAISE EXCEPTION '140 有 % 筆獎金區塊改變，與試算不符，已中止', v_bad; END IF;
  RAISE NOTICE '140 已更正 % 筆', v_n;
END
$fix$;

COMMIT;
