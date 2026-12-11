-- 正式區補丁 130：2 位門市人員的主檔補上門市（2026-12-11 使用者確認：兩位都還在原門市）。
-- 白話：這 2 位的員工主檔只有一筆在職列、門市是空的，所以員工管理顯示「未分店」；但最近一次月結（2026-08）在下表門市。
--   把主檔門市補成月結所在門市。觸發器 A 會讓類別維持「門市」、所屬單位清空（本來就是空的）。
--   FKF03402 文馨 → 0034 新生；FKF05003 蕭雅文 → 0050 廣福。月結只到 2026-08，使用者確認兩位仍在原門市。
-- 守衛：每位必須剛好一筆「在職、門市空白、類別 store」的主檔列，且沒有其他掛門市的在職列，否則整支中止、不做任何修改。
-- 還原：UPDATE store_employees SET store_id=NULL WHERE employee_code IN ('FKF03402','FKF05003') AND is_active AND store_id=(對應門市)；
--       （觸發器 A 在 store_id 設為 NULL 時保留類別，不影響分類。）
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE r record; n int; sid uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('FKF03402','0034'),('FKF05003','0050')) t(code, store_code) LOOP
    SELECT id INTO sid FROM public.stores WHERE store_code = r.store_code AND is_active;
    IF sid IS NULL THEN RAISE EXCEPTION '門市 % 不存在或已停用，已中止', r.store_code; END IF;
    IF EXISTS (SELECT 1 FROM public.store_employees WHERE employee_code = r.code AND is_active AND store_id IS NOT NULL) THEN
      RAISE EXCEPTION '% 已有掛門市的在職列，已中止', r.code;
    END IF;
    UPDATE public.store_employees SET store_id = sid
    WHERE employee_code = r.code AND is_active IS TRUE AND store_id IS NULL AND staff_type = 'store';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 1 THEN RAISE EXCEPTION '% 預期更新 1 列，實際 % 列，已中止', r.code, n; END IF;
  END LOOP;
END $$;
COMMIT;
