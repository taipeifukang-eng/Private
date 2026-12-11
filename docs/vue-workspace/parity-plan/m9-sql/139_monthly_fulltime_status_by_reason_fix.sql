-- 139 正職歷史月份「到職」狀態依非整月原因更正（2026-12-11 使用者在勾選清單逐筆確認，20 筆全照建議）
-- 背景：舊版個人編輯頁在天數不滿月時自動把狀態改成 new_hire，使用者再選原因（調入店／調出店／離職／復職／留職停薪／店長-雙）卻沒改狀態，
--       造成「狀態到職、原因是別的」。勾選清單另有 1 筆（FK0668 2026-02 留停復職）確認維持現狀，不在本補丁。
-- 動作：逐筆把狀態（與空白原因）改成勾選結果；全部都是非整月狀態，唯讀試算區塊全部不變（正職 3／4、兼職 6），獎金不受影響。
-- 守衛：每筆目前的狀態與原因必須和勾選時相同，否則整批中止；已套用過（備份 20 筆且狀態都已是目標值）就不動。
-- 每個有變動的欄位寫 monthly_staff_adjustment_log（標籤「補丁139：正職到職狀態依原因更正（2026-12-11 使用者逐筆勾選）」）；改動前整列備份到 monthly_status_fix_backups（patch='139'）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $fix$
DECLARE
  v_expected constant integer := 20;
  v_label constant text := '補丁139：正職到職狀態依原因更正（2026-12-11 使用者逐筆勾選）';
  v_n integer; v_bad integer; v_done integer;
BEGIN
  IF to_regclass('public.monthly_status_fix_backups') IS NULL THEN RAISE EXCEPTION '139 需要先套用 138（備份表不存在）'; END IF;
  CREATE TEMP TABLE _p139 (id uuid PRIMARY KEY, code text, ym text, from_status text, from_reason text, to_status text, to_reason text) ON COMMIT DROP;
  INSERT INTO _p139 VALUES
    ('dfe03ad8-979d-4c09-9940-3aab7f504e70'::uuid, 'FK0378', '2025-12', 'new_hire', NULL, 'leave_of_absence', '留職停薪'),
    ('a0feb7d1-d47d-46e2-b981-835b99ce42e2'::uuid, 'FK0389', '2026-01', 'new_hire', NULL, 'support_rotation', NULL),
    ('28090c75-04f1-4867-9ede-b26cd317c68b'::uuid, 'FK0389', '2026-11', 'new_hire', '代理店長-雙', 'dual_store_manager', '代理店長-雙'),
    ('f1dd7554-714e-4e7d-908b-dc0a3c12dd0b'::uuid, 'FK0389', '2026-11', 'new_hire', '店長-雙', 'dual_store_manager', '店長-雙'),
    ('25c13965-c25c-485a-93c0-55d00c8dcab8'::uuid, 'FK0482', '2025-12', 'new_hire', '店長-雙', 'dual_store_manager', '店長-雙'),
    ('9466a111-606a-4632-bd40-bc57427b8ba0'::uuid, 'FK0482', '2025-12', 'new_hire', '店長-雙', 'dual_store_manager', '店長-雙'),
    ('501d9d3a-057a-4ecd-9b52-776b8b69ce06'::uuid, 'FK0482', '2026-05', 'new_hire', NULL, 'dual_store_manager', '店長-雙'),
    ('444ad7bc-67ec-496b-8628-9593f8ab6f22'::uuid, 'FK0659', '2026-11', 'transferred_in', NULL, 'transferred_in', '調入店'),
    ('080146a6-de05-4628-98b4-21c7314f8079'::uuid, 'FK0776', '2025-12', 'new_hire', '調入店', 'transferred_in', '調入店'),
    ('f93394a2-434b-43f0-92a8-7db5fa42a9ff'::uuid, 'FK0776', '2025-12', 'new_hire', '調出店', 'transferred_out', '調出店'),
    ('27ba3bbf-8959-4130-9dc8-b74851c9a68b'::uuid, 'FK0802', '2025-12', 'new_hire', '調出店', 'transferred_out', '調出店'),
    ('6fafbfe2-3b27-44a0-96fd-bb9a27679ff4'::uuid, 'FK0802', '2025-12', 'new_hire', '調入店', 'transferred_in', '調入店'),
    ('23b0a61c-10eb-423e-a8a1-54a337d8f7db'::uuid, 'FK0838', '2026-01', 'new_hire', '調出店', 'transferred_out', '調出店'),
    ('0b672c60-b582-43e4-b02f-90aec3816b71'::uuid, 'FK0842', '2026-03', 'new_hire', '調入店', 'transferred_in', '調入店'),
    ('5a946a01-9e6f-4016-97f0-0a34992b2c67'::uuid, 'FK0855', '2025-12', 'new_hire', NULL, 'transferred_out', '調出店'),
    ('8fa7dc42-b512-4061-b8f2-1394e75ed2c7'::uuid, 'FK0855', '2025-12', 'new_hire', NULL, 'transferred_in', '調入店'),
    ('a9bd5d61-edc6-475a-b64d-15fee53cc529'::uuid, 'FK0963', '2026-01', 'new_hire', '離職', 'resigned', '離職'),
    ('25aa1444-173d-4c16-8b65-d5aa4eacda16'::uuid, 'FK1012', '2026-01', 'new_hire', '復職', 'leave_return', '復職'),
    ('0670557b-c6ad-4e04-af34-0e801b57850f'::uuid, 'FK1067', '2025-12', 'new_hire', '留職停薪', 'leave_of_absence', '留職停薪'),
    ('a6e47d58-0a27-46fe-ae44-6de8a62da095'::uuid, 'FK1067', '2026-04', 'new_hire', '復職', 'leave_return', '復職');

  SELECT count(*) INTO v_done FROM public.monthly_status_fix_backups WHERE patch = '139';
  IF v_done = v_expected AND NOT EXISTS (SELECT 1 FROM _p139 p JOIN public.monthly_staff_status m ON m.id = p.id
       WHERE m.monthly_status IS DISTINCT FROM p.to_status OR m.partial_month_reason IS DISTINCT FROM p.to_reason) THEN
    RAISE NOTICE '139 已套用過（備份 % 筆、狀態都已是目標值），不動', v_done; RETURN;
  END IF;
  IF v_done <> 0 THEN RAISE EXCEPTION '139 已有 % 筆備份但資料不是目標值，請先檢查或執行 rollback', v_done; END IF;

  SELECT count(*) INTO v_n FROM _p139 p JOIN public.monthly_staff_status m ON m.id = p.id
   WHERE upper(btrim(m.employee_code)) = p.code AND m.year_month = p.ym
     AND m.monthly_status = p.from_status AND m.partial_month_reason IS NOT DISTINCT FROM p.from_reason;
  IF v_n <> v_expected THEN
    RAISE EXCEPTION '139 預期 % 筆和勾選時相同，實際 % 筆，資料已被改過，已中止、未做任何修改', v_expected, v_n;
  END IF;

  INSERT INTO public.monthly_status_fix_backups (patch, row_id, row_data)
  SELECT '139', m.id, to_jsonb(m) FROM public.monthly_staff_status m WHERE m.id IN (SELECT id FROM _p139);

  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'monthly_status', p.from_status, p.to_status, v_label
    FROM _p139 p JOIN public.monthly_staff_status m ON m.id = p.id WHERE p.from_status <> p.to_status;
  INSERT INTO public.monthly_staff_adjustment_log (store_id, year_month, employee_code, employee_name, monthly_staff_status_id, field, old_value, new_value, movement_label)
  SELECT m.store_id, m.year_month, m.employee_code, m.employee_name, m.id, 'partial_month_reason', p.from_reason, p.to_reason, v_label
    FROM _p139 p JOIN public.monthly_staff_status m ON m.id = p.id WHERE p.from_reason IS DISTINCT FROM p.to_reason;

  UPDATE public.monthly_staff_status m SET monthly_status = p.to_status, partial_month_reason = p.to_reason
    FROM _p139 p WHERE m.id = p.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> v_expected THEN RAISE EXCEPTION '139 實際更新 % 筆，預期 %，已中止', v_n, v_expected; END IF;

  SELECT count(*) INTO v_bad FROM public.monthly_staff_status m JOIN public.monthly_status_fix_backups b ON b.patch = '139' AND b.row_id = m.id
   WHERE m.calculated_block IS DISTINCT FROM (b.row_data->>'calculated_block')::integer;
  IF v_bad <> 0 THEN RAISE EXCEPTION '139 有 % 筆獎金區塊改變，與試算不符，已中止', v_bad; END IF;
  RAISE NOTICE '139 已更正 % 筆', v_n;
END
$fix$;

COMMIT;
