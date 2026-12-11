-- 正式區補丁 136：停用 0050 兩筆重複的在職主檔（2026-12-11 使用者同意）
-- 白話：
--   1. 蕭雅文在 0050 有 FK0888、FKF05003 兩筆在職主檔；月結名單已統一用 FKF05003（補丁 131），停用 FK0888 那筆。
--   2. 胡仕杰 FK1293 在 0062B（10/9 入職異動、10/11 月名單都在 0062B）與 0050 各有一筆在職主檔；0050 那筆 10/8 建立、無任何異動對應，是多建的，停用。
--   只設 is_active=false（比照補丁 127），不刪除、不動異動與名單。
-- 還原：UPDATE store_employees SET is_active=true WHERE id IN ('5cb46094-46f8-48d9-96d0-f506d9e30b98','bbf384a8-2e31-482f-a6a9-a4ab7490a5a7');
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE n int;
BEGIN
  UPDATE public.store_employees e SET is_active=false FROM public.stores s
  WHERE e.id='5cb46094-46f8-48d9-96d0-f506d9e30b98' AND e.employee_code='FK0888' AND s.id=e.store_id AND s.store_code='0050' AND e.is_active IS TRUE;
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'FK0888 0050 主檔預期 1 列，實際 % 列，已中止', n; END IF;
  UPDATE public.store_employees e SET is_active=false FROM public.stores s
  WHERE e.id='bbf384a8-2e31-482f-a6a9-a4ab7490a5a7' AND e.employee_code='FK1293' AND s.id=e.store_id AND s.store_code='0050' AND e.is_active IS TRUE;
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'FK1293 0050 主檔預期 1 列，實際 % 列，已中止', n; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_employees WHERE employee_code='FKF05003' AND is_active) THEN RAISE EXCEPTION 'FKF05003 已不是在職，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_employees e JOIN public.stores s ON s.id=e.store_id WHERE e.employee_code='FK1293' AND s.store_code='0062B' AND e.is_active) THEN RAISE EXCEPTION 'FK1293 0062B 主檔已不是在職，已中止'; END IF;
END $$;
COMMIT;
