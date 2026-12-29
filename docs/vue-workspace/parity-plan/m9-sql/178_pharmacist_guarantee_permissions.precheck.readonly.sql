-- 唯讀預檢（補丁 178，只有一個 SELECT）：permissions／role_permissions 都在；already_applied_count 應為 0（不是 0 代表補丁已套過）。
SELECT to_regclass('public.permissions') IS NOT NULL AS has_permissions, to_regclass('public.role_permissions') IS NOT NULL AS has_role_permissions,
       (SELECT count(*) FROM public.permissions WHERE code IN ('pharmacist.guarantee.view', 'pharmacist.guarantee.edit', 'pharmacist.guarantee.confirm', 'pharmacist.guarantee.admin')) AS already_applied_count;
