-- 正式區補丁 127：周伊黛（FK0309）員工主檔修正（2026-12-10 使用者確認）。
-- 白話：她 2026-10-01 入職 0044B 通河並擔任店長（store_managers 與 10、11 月月結都是 0044B 店長），
--   但主檔有兩筆在職列：0044B 那筆職位還停在入職時的「新人」，另一筆沒有門市的「督導」是 9 月以前的舊資料。
--   1. 停用沒有門市的舊「督導」列（is_active=false，不刪除）。
--   2. 0044B 那筆的 position／current_position 從「新人」改成「店長」。
-- 守衛：兩列都必須還是 2026-12-10 查到的狀態（以 id 指定），否則整支中止、不做任何修改。
-- 還原：UPDATE store_employees SET is_active=true WHERE id='ff54d907-4ede-42be-89e0-ae6e997ba946';
--       UPDATE store_employees SET position='新人',current_position='新人' WHERE id='48d28d30-d833-46ae-b745-2484bbf9a6ad';
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE n int;
BEGIN
  UPDATE public.store_employees SET is_active = false
  WHERE id = 'ff54d907-4ede-42be-89e0-ae6e997ba946' AND employee_code = 'FK0309' AND store_id IS NULL
    AND current_position = '督導' AND is_active IS TRUE;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FK0309 舊督導列預期更新 1 列，實際 % 列，已中止', n; END IF;

  UPDATE public.store_employees e SET position = '店長', current_position = '店長'
  FROM public.stores s
  WHERE e.id = '48d28d30-d833-46ae-b745-2484bbf9a6ad' AND e.employee_code = 'FK0309' AND s.id = e.store_id AND s.store_code = '0044B'
    AND e.current_position = '新人' AND e.is_active IS TRUE;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'FK0309 0044B 列預期更新 1 列，實際 % 列，已中止', n; END IF;
END $$;
COMMIT;
