-- 藥師服務保證金權限碼 pharmacist.guarantee.view／edit／confirm／admin（DEV；正式區對應 m9-sql/178_pharmacist_guarantee_permissions.sql）。
-- DEV 另建四個測試角色 vue_workspace_pg_view|edit|confirm|admin（各只勾一碼），不授權給 admin 或任何既有角色。
-- 可重複執行。還原：20261228130000_pharmacist_guarantee_permissions.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
END $pre$;

INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.view', 'view', '藥師服務保證金：檢視與匯出'),
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.edit', 'edit', '藥師服務保證金：合約、改約、終止、退款、補發扣回、上傳檔案（含檢視）'),
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.confirm', 'confirm', '藥師服務保證金：確認每月名單（含檢視）'),
  ('pharmacist', 'guarantee', 'pharmacist.guarantee.admin', 'admin', '藥師服務保證金：解除鎖定、金額表、匯入舊資料（含檢視）')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

-- DEV 專用測試角色（各只勾單一碼）。已存在就只更新名稱並重設授權，不碰其他角色。
DO $dev$
DECLARE
  v_def jsonb := jsonb_build_object(
    'vue_workspace_pg_view', jsonb_build_array('測試 藥師保證金 檢視', 'pharmacist.guarantee.view'),
    'vue_workspace_pg_edit', jsonb_build_array('測試 藥師保證金 編輯', 'pharmacist.guarantee.edit'),
    'vue_workspace_pg_confirm', jsonb_build_array('測試 藥師保證金 確認', 'pharmacist.guarantee.confirm'),
    'vue_workspace_pg_admin', jsonb_build_array('測試 藥師保證金 管理', 'pharmacist.guarantee.admin'));
  v_code text;
  v_role_id uuid;
BEGIN
  FOR v_code IN SELECT jsonb_object_keys(v_def) LOOP
    INSERT INTO public.roles (code, name, description, is_active, is_system)
    VALUES (v_code, v_def -> v_code ->> 0, '藥師服務保證金 DEV 測試角色（正式區不建）', true, false)
    ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, is_active = true
    RETURNING id INTO v_role_id;
    DELETE FROM public.role_permissions WHERE role_id = v_role_id;
    INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
    SELECT v_role_id, p.id, true FROM public.permissions p WHERE p.code = v_def -> v_code ->> 1;
  END LOOP;
END $dev$;

COMMIT;
