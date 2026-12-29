-- 唯讀預檢（補丁 179，只有一個 SELECT）：前置表 stores 與 storage.buckets 存在；表、函式、儲存桶是否已套用（已套用代表可重跑）。
SELECT to_regclass('public.stores') IS NOT NULL AS has_stores,
       to_regclass('storage.buckets') IS NOT NULL AS has_storage,
       to_regclass('public.pharmacist_guarantee_contracts') IS NOT NULL AS contracts_already_applied,
       (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'workspace\_pg\_%') AS functions_already_applied,
       EXISTS(SELECT 1 FROM storage.buckets WHERE id = 'pharmacist-guarantee-files') AS bucket_already_exists;
