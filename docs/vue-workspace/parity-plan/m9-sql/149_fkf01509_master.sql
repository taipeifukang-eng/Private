-- 正式區補丁 149：FKF01509 蘇毓陵補員工主檔（2026-12-13 使用者確認要補）
-- 白話：她 2026-08 起都在 0015B 百福新豐活力藥局（加盟店）名單上，也有 10/1 升一階新人的異動，
--   但正式區沒有員工主檔，所以 12 月起初始化不會帶到她、異動頁也查不到。
--   依名單與異動建一筆 0015B 門市人員主檔：在職、新人、正職、非藥師、到職日 2026-08-11（8 月名單「8/11到職」）、
--   新人等級一階新人、最後異動＝2026-10-01 升職。生日不明留空。不動名單與異動。
-- 守衛：門市要存在、主檔必須不存在、名單與升職異動要和查核時相同，否則整支中止。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE sid uuid;
BEGIN
  SELECT id INTO sid FROM public.stores WHERE store_code='0015B';
  IF sid IS NULL THEN RAISE EXCEPTION '找不到門市 0015B，已中止'; END IF;
  IF EXISTS (SELECT 1 FROM public.store_employees WHERE employee_code='FKF01509') THEN RAISE EXCEPTION 'FKF01509 已有主檔，已中止'; END IF;
  IF (SELECT count(*) FROM public.monthly_staff_status WHERE employee_code='FKF01509' AND store_id=sid AND employee_name='蘇毓陵') <> 4 THEN RAISE EXCEPTION 'FKF01509 名單列數與查核時不同，已中止'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employee_movement_history WHERE id='e8afd2f0-3a42-44fa-862e-51d2487796c9' AND employee_code='FKF01509' AND movement_type='promotion') THEN RAISE EXCEPTION 'FKF01509 升職異動與查核時不同，已中止'; END IF;

  INSERT INTO public.store_employees (id, store_id, employee_code, employee_name, position, current_position, employment_type, is_pharmacist,
    is_active, employment_status, staff_type, start_date, newbie_level, last_movement_date, last_movement_type)
  VALUES ('14900000-0000-4000-8000-000000001509', sid, 'FKF01509', '蘇毓陵', '新人', '新人', 'full_time', false,
    true, 'active', 'store', '2026-08-11', '一階新人', '2026-10-01', 'promotion');
END $$;
COMMIT;
