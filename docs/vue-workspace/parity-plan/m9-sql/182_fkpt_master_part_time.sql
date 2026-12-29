-- M9 正式區補丁 182：FKPT 員編卻存成正職的員工主檔 23 筆改為兼職（在職 5、離職 18）；FKPT102 主檔職位「新人」改「兼職助理」。
-- 使用者 2026-12-29 同意。原因：補丁 167 之前，入職異動觸發器一律建成「新人／full_time」。
-- 只改 store_employees 的 employment_type（23 筆）與 FKPT102 的 position、current_position；不動每月名單與異動紀錄。
-- 備份：public._m9_backup_182_employee（整列）。任何一筆與查核時不同就整批中止；不可重複執行。還原：.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE TEMP TABLE t182(id uuid PRIMARY KEY, code text NOT NULL) ON COMMIT DROP;
INSERT INTO t182 VALUES
  ('055c14dc-3c05-446d-99ab-65b312e384c0'::uuid,'FKPT073'),
  ('60958803-85c2-4b3b-bd24-94fd9da3cab4'::uuid,'FKPT093'),
  ('4d33ad15-e6ec-4e45-a280-a69c78dee24f'::uuid,'FKPT094'),
  ('fdb81c3d-890f-48dc-89e9-2952bc3ccb2c'::uuid,'FKPT101'),
  ('2fbcd330-78b6-4a7e-bf04-9d57a67dae08'::uuid,'FKPT102'),
  ('c8e32ccf-5f15-4fd0-a417-de38ae8bf4fd'::uuid,'FKPT068'),
  ('24138b1b-edcc-47c2-9330-a95380e7d723'::uuid,'FKPT069'),
  ('71e97bbe-da7d-4265-961c-a70c0712b266'::uuid,'FKPT071'),
  ('b3d33322-f61d-4d7c-8195-b1c484a13690'::uuid,'FKPT074'),
  ('c3f2dcfb-9ffb-454e-a4e1-89388d0680d3'::uuid,'FKPT075'),
  ('9c2e2e07-bdf1-4342-8d09-f75634ed6cef'::uuid,'FKPT076'),
  ('a09248e0-b7ed-444d-817c-038264f1a80d'::uuid,'FKPT077'),
  ('9b14e394-ef42-4791-8d39-9d67f052825c'::uuid,'FKPT078'),
  ('e6bd71f5-0205-4258-ba27-b4e994e0a151'::uuid,'FKPT079'),
  ('2d818c54-9797-4dfe-85d4-194a58d796d0'::uuid,'FKPT080'),
  ('f5af85b6-00ef-4d7e-94a4-35ad70a2692a'::uuid,'FKPT081'),
  ('1650dd13-73f2-4dce-9350-5ee7c6c1876c'::uuid,'FKPT083'),
  ('6560c6f7-aabe-4caa-82c9-3718e4cd3526'::uuid,'FKPT085'),
  ('0fc3a374-f4e3-4545-83aa-662952b57b38'::uuid,'FKPT087'),
  ('93efdb6a-8d95-4a3a-bfbf-cc16f06f1702'::uuid,'FKPT092'),
  ('e491a91b-61c3-4545-8082-ef5f0117006b'::uuid,'FKPT095'),
  ('6f949e58-3d29-4a8b-b566-3b6e3e9f6c50'::uuid,'FKPT097'),
  ('a7a5493e-528a-4404-966b-49d65380a1dc'::uuid,'FKPT100');
LOCK TABLE public.store_employees IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE public._m9_backup_182_employee AS SELECT e.* FROM public.store_employees e JOIN t182 t ON t.id=e.id;
REVOKE ALL ON public._m9_backup_182_employee FROM anon, authenticated;
ALTER TABLE public._m9_backup_182_employee ENABLE ROW LEVEL SECURITY;
DO $do$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.store_employees WHERE upper(btrim(employee_code)) LIKE 'FKPT%' AND employment_type IS DISTINCT FROM 'part_time';
  IF n<>23 THEN RAISE EXCEPTION '預期 23 筆，實際 % 筆，已中止', n; END IF;
  UPDATE public.store_employees e SET employment_type='part_time', updated_at=now() FROM t182 t WHERE e.id=t.id AND e.employee_code=t.code AND e.employment_type='full_time';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>23 THEN RAISE EXCEPTION '正兼職預期 23 筆，實際 % 筆，已中止', n; END IF;
  UPDATE public.store_employees SET position='兼職助理', current_position='兼職助理' WHERE id='2fbcd330-78b6-4a7e-bf04-9d57a67dae08' AND employee_code='FKPT102' AND position='新人' AND current_position='新人' AND is_pharmacist IS FALSE;
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'FKPT102 職位預期 1 筆，實際 % 筆，已中止', n; END IF;
END $do$;
COMMIT;
