-- DEV 專用（絕對不可套用到正式區：正式區本來就有 0000「富康活力醫藥股份有限公司」）。可重複套用。還原用 .rollback.sql。
-- 白話：DEV 沒有總部門市 0000，員工分類（門市／總部）的觸發器、回填與總部匯入都要靠它，所以補一間測試用 0000（名稱帶「DEV 測試總部」）。
-- 已經有 store_code='0000' 就什麼都不做。
BEGIN;
INSERT INTO public.stores (store_code, store_name, is_active)
SELECT '0000', '富康活力醫藥股份有限公司（DEV 測試總部）', true
WHERE NOT EXISTS (SELECT 1 FROM public.stores WHERE store_code = '0000');
COMMIT;
