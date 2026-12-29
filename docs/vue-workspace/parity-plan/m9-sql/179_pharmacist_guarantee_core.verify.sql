-- 驗證補丁 179（唯讀，單一 SELECT）：8 張表（RLS 開、無 policy、一般角色無任何權限、service_role 可讀寫）、19 支函式（只授權 service_role）、
--   私有儲存桶（無 storage policy）、狀態列與金額表。共 30 列，ok 應全部為 true。
SELECT 'table' AS kind, t.name AS name,
       COALESCE(to_regclass('public.' || t.name) IS NOT NULL
         AND (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t.name))
         AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass('public.' || t.name))
         AND NOT has_table_privilege('authenticated', 'public.' || t.name, 'SELECT,INSERT,UPDATE,DELETE')
         AND NOT has_table_privilege('anon', 'public.' || t.name, 'SELECT,INSERT,UPDATE,DELETE')
         AND has_table_privilege('service_role', 'public.' || t.name, 'SELECT,INSERT,UPDATE,DELETE'), false) AS ok
FROM (VALUES ('pharmacist_guarantee_state'), ('pharmacist_guarantee_rates'), ('pharmacist_guarantee_contracts'), ('pharmacist_guarantee_runs'), ('pharmacist_guarantee_lines'), ('pharmacist_guarantee_adjustments'), ('pharmacist_guarantee_refunds'), ('pharmacist_guarantee_events')) AS t(name)
UNION ALL
SELECT 'function', f.sig,
       COALESCE(to_regprocedure('public.' || f.sig) IS NOT NULL
         AND has_function_privilege('service_role', to_regprocedure('public.' || f.sig), 'EXECUTE')
         AND NOT has_function_privilege('authenticated', to_regprocedure('public.' || f.sig), 'EXECUTE')
         AND NOT has_function_privilege('anon', to_regprocedure('public.' || f.sig), 'EXECUTE'), false)
FROM (VALUES ('workspace_pg_rate_save(uuid,integer,jsonb)'), ('workspace_pg_rate_delete(uuid,integer,uuid)'), ('workspace_pg_contract_create(uuid,integer,jsonb)'), ('workspace_pg_contract_update(uuid,integer,uuid,jsonb)'), ('workspace_pg_contract_end(uuid,integer,uuid,jsonb)'), ('workspace_pg_contract_reopen(uuid,integer,uuid,text)'), ('workspace_pg_contract_void(uuid,integer,uuid,text)'), ('workspace_pg_adjust_save(uuid,integer,jsonb)'), ('workspace_pg_adjust_delete(uuid,integer,uuid)'), ('workspace_pg_month_confirm(uuid,integer,text,jsonb,integer,integer)'), ('workspace_pg_month_unlock(uuid,integer,text,text)'), ('workspace_pg_refund_step(uuid,integer,uuid,jsonb)'), ('workspace_pg_import(uuid,integer,jsonb)'), ('workspace_pg_lock(uuid,integer)'), ('workspace_pg_commit(uuid,text,uuid,text,jsonb)'), ('workspace_pg_is_month(text)'), ('workspace_pg_add_month(text,integer)'), ('workspace_pg_approval_ok(jsonb)'), ('workspace_pg_contract_insert(uuid,jsonb,text,uuid,jsonb)')) AS f(sig)
UNION ALL SELECT 'bucket', 'private_10mb', EXISTS(SELECT 1 FROM storage.buckets WHERE id = 'pharmacist-guarantee-files' AND NOT public AND file_size_limit = 10485760)
UNION ALL SELECT 'bucket', 'no_policy', NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND (coalesce(qual, '') || coalesce(with_check, '')) LIKE '%pharmacist-guarantee-files%')
UNION ALL SELECT 'data', 'state_and_rates', (SELECT count(*) = 1 FROM public.pharmacist_guarantee_state WHERE id = 1) AND (SELECT count(*) > 0 FROM public.pharmacist_guarantee_rates);
