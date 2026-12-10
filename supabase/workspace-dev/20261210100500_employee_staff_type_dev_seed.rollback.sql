-- 還原 20261210100500_employee_staff_type_dev_seed.sql：刪除 DEV 測試用 0000（只刪名稱帶「DEV 測試總部」的那間；若還有員工或其他資料引用會因外鍵失敗而中止，請先清掉）。
-- 要連同 20261210100000_employee_staff_type 一起還原時，順序是：先還原本檔，再還原 20261210100000。
BEGIN;
DELETE FROM public.stores WHERE store_code = '0000' AND store_name LIKE '%DEV 測試總部%';
COMMIT;
