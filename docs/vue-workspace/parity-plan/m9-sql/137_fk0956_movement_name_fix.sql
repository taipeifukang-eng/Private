-- 正式區補丁 137：FK0956 陸芷妍 2026-12-01 升職異動姓名異體字更正（2026-12-11 使用者同意）
-- 白話：舊版介面匯入時 Excel 的姓名用了異體字「姸」（U+59F8），主檔與其他異動都是「妍」（U+598D）。
--   只把這一筆異動的 employee_name 改回「陸芷妍」，其他欄位不動（UPDATE 不觸發異動回寫）。
-- 還原：UPDATE employee_movement_history SET employee_name=U&'\9678\82B7\59F8' WHERE id='dc2a1058-47a8-4ae6-a4ea-859583cb6226';
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE n int;
BEGIN
  UPDATE public.employee_movement_history SET employee_name=U&'\9678\82B7\598D'
  WHERE id='dc2a1058-47a8-4ae6-a4ea-859583cb6226' AND employee_code='FK0956' AND movement_type='promotion'
    AND movement_date='2026-12-01' AND employee_name=U&'\9678\82B7\59F8';
  GET DIAGNOSTICS n = ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'FK0956 異動預期 1 列，實際 % 列，已中止', n; END IF;
END $$;
COMMIT;
