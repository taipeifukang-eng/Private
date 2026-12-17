-- 驗證補丁 164（唯讀）：表與 RLS、一般角色無權限、儲存函式只授權 service_role、兩個觸發器存在且時機正確。全部應為 true。
SELECT
  to_regclass('public.monthly_transport_pending') IS NOT NULL AS table_ok,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.monthly_transport_pending'::regclass) AS rls_on,
  (SELECT count(*) = 0 FROM pg_policy WHERE polrelid = 'public.monthly_transport_pending'::regclass) AS no_policy,
  NOT has_table_privilege('authenticated', 'public.monthly_transport_pending', 'SELECT') AS authenticated_no_select,
  NOT has_table_privilege('anon', 'public.monthly_transport_pending', 'SELECT') AS anon_no_select,
  has_table_privilege('service_role', 'public.monthly_transport_pending', 'SELECT,INSERT,UPDATE,DELETE') AS service_role_ok,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.monthly_transport_pending'::regclass AND conname = 'monthly_transport_pending_key' AND contype = 'u') AS unique_key_ok,
  has_function_privilege('service_role', 'public.workspace_save_monthly_transport_pending(uuid,uuid,text,jsonb,jsonb)', 'EXECUTE') AS save_fn_service_role,
  NOT has_function_privilege('authenticated', 'public.workspace_save_monthly_transport_pending(uuid,uuid,text,jsonb,jsonb)', 'EXECUTE') AS save_fn_no_authenticated,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND tgname = 'workspace_pending_transport_apply' AND (tgtype & 2) = 2 AND (tgtype & 4) = 4) AS before_insert_trigger_ok,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND tgname = 'workspace_pending_transport_sync_ins' AND (tgtype & 2) = 0 AND (tgtype & 4) = 4) AS after_insert_trigger_ok,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND tgname = 'workspace_pending_transport_sync_upd' AND (tgtype & 2) = 0 AND (tgtype & 16) = 16) AS after_update_trigger_ok,
  NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND tgname = 'workspace_pending_transport_mark') AS old_mark_trigger_gone;
