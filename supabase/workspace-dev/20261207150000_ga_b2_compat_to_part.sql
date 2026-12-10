-- 總務整併第二批 M6「型號範本與相容性併入品號」（DEV；對應正式區補丁 117_ga_b2_compat_to_part.sql；套用腳本 scripts/apply-workspace-ga-b2-compat-to-part-dev.cjs，加 --rollback 還原；還原檔 20261207150000_ga_b2_compat_to_part.rollback.sql；計畫 ga-consolidation-batch2-plan.md 第 2.2 節 M6；使用者定稿 D7、D18、D23）。
-- 白話：型號範本與相容性併入品號。品牌、型號、保固月數、貼標位置說明與範例圖已在 M1（112）放到品號；這支把舊的「設備型號範本」入口全部關掉，相容性只留「主設備品號 → 適用耗材品號」。
--   1. ga_part_target_compatibilities：target_type 只允許 PART（target_id = 主設備品號、part_id = 適用耗材品號）；ga_validate_part_target_compatibility 重寫（軟刪除不驗證、主設備與耗材不能相同、兩邊都要是存在且啟用的品號）。
--   2. ga_ws_replace_target_compat（簽章不變）：只收 target_type = PART；權限改成 general_affairs.part.manage 或 general_affairs.item_master.manage；先檢查主設備品號存在、耗材清單都是啟用品號且不含自己；版本衝突 409 STALE 不變。ga_ws_target_compat_version 本來就通用，不動。
--   3. ga_soft_delete_part、ga_ws_delete_part：品號刪除時改成軟刪除 ga_part_target_compatibilities 裡「這個品號當主設備或當耗材」的列（回傳仍含 deleted_compatibilities），不再碰舊 ga_part_compatibilities。
--   4. ga_validate_part：不再檢查舊料件分類（category_id）；新增：品類勾「必填保固」時品號必須填預設保固月數（新增、換品類或改保固月數時檢查，錯誤訊息以 WARRANTY_REQUIRED: 開頭、SQLSTATE 23514）。
--   5. ga_ws_update_part_guarded（簽章不變）：可改欄位拿掉 category_id、equipment_template_id，加入 default_warranty_months、label_position_note；23514 錯誤回 422，code 為 WARRANTY_REQUIRED（保固月數必填）或 PART_INVALID（原 TEMPLATE_INVALID）。
--   6. 7 個範本相關 RPC（ga_ws_save_template、ga_ws_delete_template、ga_ws_link_equipment_to_template、ga_soft_delete_equipment_template、ga_ws_template_label_note_set／image_set／image_clear）簽章與授權不變，一律回 410 TEMPLATE_RETIRED「設備型號範本已停用」（表與函式留到 M8 才刪）。
-- 守衛：相容性表不能有 PART 以外的資料；被替換函式 md5 必須是前一版或本版；先備份在 ga_m7m8_function_backups（鍵 ga_b2m6:<簽章>）。可重複執行。不新增權限碼。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：需要已套用 112（品號保固月數、貼標說明欄位、品類保固旗標）。
DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'default_warranty_months')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'label_position_note')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name = 'requires_warranty') THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 112（ga_b2_foundation）';
  END IF;
END $pre$;

-- 資料守衛：相容性表還有 PART 以外的資料時，收緊約束會失敗，先中止。
DO $data$
DECLARE v_n integer;
BEGIN
  SELECT count(*) INTO v_n FROM public.ga_part_target_compatibilities WHERE target_type <> 'PART';
  IF v_n > 0 THEN RAISE EXCEPTION '相容性表還有 % 筆不是 PART 的資料（設備、設備型號、設施、架型），已中止、未做任何修改', v_n; END IF;
END $data$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」或「本版」，否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE v text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_part_target_compatibility()');
  IF v IS NULL OR v NOT IN ('aa2533bdc8c2bed85a17f52411461ade', 'cfda129a7154e244e473680cd953228a') THEN RAISE EXCEPTION 'ga_validate_part_target_compatibility 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_replace_target_compat(text,uuid,uuid[],text)');
  IF v IS NULL OR v NOT IN ('6cdd4854d2e0eff7bca97aa3797dcb29', '54b784acc35db156b66a7fa16a2884db') THEN RAISE EXCEPTION 'ga_ws_replace_target_compat 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_soft_delete_part(uuid,text)');
  IF v IS NULL OR v NOT IN ('3ec180c3861431b60d4e7a61f6af7c46', '8fe17a1c247209210d250c53c49576af') THEN RAISE EXCEPTION 'ga_soft_delete_part 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_delete_part(uuid,text)');
  IF v IS NULL OR v NOT IN ('787238d3c804d3cd719ed5ce2648209d', 'ce54624470490e11153d29a56f3d979e') THEN RAISE EXCEPTION 'ga_ws_delete_part 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_part()');
  IF v IS NULL OR v NOT IN ('0f93817339fc1c643debb0355601cbd2', 'f974aba1775cef5b3b10f6bafa544fa4') THEN RAISE EXCEPTION 'ga_validate_part 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_update_part_guarded(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('f7a97dea226d453e906fb97c2b48b4dc', '1a5e1a314b9aa0a742d919a25d155fbd') THEN RAISE EXCEPTION 'ga_ws_update_part_guarded 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)');
  IF v IS NULL OR v NOT IN ('efcad5e1dfed085dfb26d3d1710d0d3c', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_save_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_delete_template(text,uuid,text)');
  IF v IS NULL OR v NOT IN ('9ac8d1827b08c8283ee0ef7333616b18', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_delete_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('459e96df20eb4536989ec04ed960990f', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_link_equipment_to_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)');
  IF v IS NULL OR v NOT IN ('118698ce2a4179a20e281e2f0a04f9b7', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_soft_delete_equipment_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('724cf0d4a54937b87db4e5058921a2a7', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_template_label_note_set 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)');
  IF v IS NULL OR v NOT IN ('276c53c6e839048be567186cc0464846', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_template_label_image_set 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_image_clear(uuid)');
  IF v IS NULL OR v NOT IN ('5ada40f907dd49966b5ffa4248f4fbdc', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_template_label_image_clear 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $guard$;

-- 備份前一版函式定義（只在現行是前一版時備份；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_validate_part_target_compatibility()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_validate_part_target_compatibility()') AND md5(replace(p.prosrc, E'\r', '')) IN ('aa2533bdc8c2bed85a17f52411461ade')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_replace_target_compat(text,uuid,uuid[],text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_replace_target_compat(text,uuid,uuid[],text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('6cdd4854d2e0eff7bca97aa3797dcb29')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_soft_delete_part(uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_soft_delete_part(uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('3ec180c3861431b60d4e7a61f6af7c46')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_delete_part(uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_delete_part(uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('787238d3c804d3cd719ed5ce2648209d')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_validate_part()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_validate_part()') AND md5(replace(p.prosrc, E'\r', '')) IN ('0f93817339fc1c643debb0355601cbd2')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_update_part_guarded(uuid,jsonb,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_update_part_guarded(uuid,jsonb,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('f7a97dea226d453e906fb97c2b48b4dc')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('efcad5e1dfed085dfb26d3d1710d0d3c')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_delete_template(text,uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_delete_template(text,uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('9ac8d1827b08c8283ee0ef7333616b18')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('459e96df20eb4536989ec04ed960990f')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_soft_delete_equipment_template(uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('118698ce2a4179a20e281e2f0a04f9b7')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_template_label_note_set(uuid,text,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('724cf0d4a54937b87db4e5058921a2a7')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_template_label_image_set(uuid,text,text,text,bigint)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)') AND md5(replace(p.prosrc, E'\r', '')) IN ('276c53c6e839048be567186cc0464846')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m6:ga_ws_template_label_image_clear(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_template_label_image_clear(uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('5ada40f907dd49966b5ffa4248f4fbdc')
ON CONFLICT (name) DO NOTHING;

-- 相容性只留 PART
ALTER TABLE public.ga_part_target_compatibilities DROP CONSTRAINT IF EXISTS ga_part_target_compatibilities_target_type_check;
ALTER TABLE public.ga_part_target_compatibilities ADD CONSTRAINT ga_part_target_compatibilities_target_type_check CHECK (target_type = 'PART'::text);

CREATE OR REPLACE FUNCTION public.ga_validate_part_target_compatibility()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- 軟刪除的列不再驗證（對象已停用也要能刪掉相容性）。
  IF NEW.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  -- 第二批 D23：只保留 PART（target_id = 主設備品號、part_id = 適用耗材品號）。
  IF NEW.target_type IS DISTINCT FROM 'PART' THEN RAISE EXCEPTION '相容性對象類型錯誤：只保留「主設備品號 → 適用耗材品號」（target_type 必須是 PART）'; END IF;
  IF NEW.target_id = NEW.part_id THEN RAISE EXCEPTION '主設備品號與適用耗材品號不能是同一個'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ga_parts WHERE id = NEW.target_id AND deleted_at IS NULL AND is_active) THEN RAISE EXCEPTION '相容性的主設備品號不存在、已刪除或未啟用'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ga_parts WHERE id = NEW.part_id AND deleted_at IS NULL AND is_active) THEN RAISE EXCEPTION '相容料件不存在、已刪除或未啟用'; END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_replace_target_compat(p_target_type text, p_target_id uuid, p_part_ids uuid[], p_expected_version text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_ids uuid[] := COALESCE((SELECT array_agg(DISTINCT x) FROM unnest(p_part_ids) x), ARRAY[]::uuid[]);
  v_removed integer := 0;
  v_added integer := 0;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT (has_permission(v_uid, 'general_affairs.part.manage') OR has_permission(v_uid, 'general_affairs.item_master.manage')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有商品主檔或料件管理權限');
  END IF;
  IF p_target_type IS DISTINCT FROM 'PART' THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '相容性對象類型錯誤：只保留「主設備品號 → 適用耗材品號」（target_type 必須是 PART）');
  END IF;
  IF p_target_id IS NULL OR NOT EXISTS (SELECT 1 FROM ga_parts WHERE id = p_target_id AND deleted_at IS NULL AND is_active) THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到主設備品號（或已停用）');
  END IF;
  IF p_target_id = ANY(v_ids) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '主設備品號不能同時是自己的適用耗材');
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x WHERE NOT EXISTS (SELECT 1 FROM ga_parts p WHERE p.id = x AND p.deleted_at IS NULL AND p.is_active)) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '適用料件中有不存在、已刪除或已停用的品號');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ga_ws_compat:' || p_target_type || ':' || p_target_id::text));
  IF p_expected_version IS NOT NULL AND ga_ws_target_compat_version(p_target_type, p_target_id) IS DISTINCT FROM p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '適用料件已被其他人修改，請重新載入後再儲存');
  END IF;
  UPDATE ga_part_target_compatibilities
     SET deleted_at = now(), deleted_by = v_uid, deletion_reason = 'REPLACED_BY_COMPATIBILITY_MANAGEMENT', updated_by = v_uid
   WHERE target_type = p_target_type AND target_id = p_target_id AND deleted_at IS NULL AND NOT (part_id = ANY(v_ids));
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  INSERT INTO ga_part_target_compatibilities (target_type, target_id, part_id, created_by, updated_by)
    SELECT p_target_type, p_target_id, x, v_uid, v_uid FROM unnest(v_ids) x
     WHERE NOT EXISTS (SELECT 1 FROM ga_part_target_compatibilities c
                        WHERE c.target_type = p_target_type AND c.target_id = p_target_id AND c.part_id = x AND c.deleted_at IS NULL);
  GET DIAGNOSTICS v_added = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'added', v_added, 'removed', v_removed, 'part_ids', to_jsonb(v_ids),
    'version', ga_ws_target_compat_version(p_target_type, p_target_id)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_soft_delete_part(p_part_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_reason TEXT := ga_normalize_optional_text(p_reason);
  v_deleted_at TIMESTAMPTZ := NOW();
  v_updated_count INTEGER := 0;
  v_child_count INTEGER := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入');
  END IF;

  IF NOT current_user_has_permission('general_affairs.part.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有料件管理權限');
  END IF;

  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入刪除原因');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM ga_parts WHERE id = p_part_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到料件');
  END IF;

  IF EXISTS (SELECT 1 FROM ga_parts WHERE id = p_part_id AND deleted_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '此料件已被刪除');
  END IF;

  -- 相容性只剩 ga_part_target_compatibilities（主設備品號 → 適用耗材品號）：這個品號當主設備或當耗材的列一併軟刪除。
  UPDATE ga_part_target_compatibilities
  SET
    deleted_at = v_deleted_at,
    deleted_by = v_user_id,
    deletion_reason = '父料件刪除衍生：' || v_reason,
    updated_by = v_user_id
  WHERE (part_id = p_part_id OR (target_type = 'PART' AND target_id = p_part_id))
    AND deleted_at IS NULL;
  GET DIAGNOSTICS v_child_count = ROW_COUNT;

  PERFORM set_config('app.ga_soft_delete_part', 'true', true);
  UPDATE ga_parts
  SET
    is_active = false,
    deleted_at = v_deleted_at,
    deleted_by = v_user_id,
    deletion_reason = v_reason,
    updated_by = v_user_id
  WHERE id = p_part_id
    AND deleted_at IS NULL;

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF v_updated_count = 0 THEN
    RAISE EXCEPTION '料件 soft delete 失敗，交易已中止';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 200,
    'data', jsonb_build_object(
      'id', p_part_id,
      'is_active', false,
      'deleted_at', v_deleted_at,
      'deleted_by', v_user_id,
      'deletion_reason', v_reason,
      'deleted_compatibilities', v_child_count
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_delete_part(p_part_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := ga_normalize_optional_text(p_reason);
  v_now timestamptz := now();
  v_usage jsonb;
  v_n integer;
  v_loc integer := 0;
  v_compat integer := 0;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.part.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有料件管理權限');
  END IF;
  IF v_reason IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入刪除原因'); END IF;
  IF length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '刪除原因不可超過 200 字'); END IF;
  SELECT count(*)::integer INTO v_n FROM (SELECT 1 FROM ga_parts WHERE id = p_part_id FOR UPDATE) s;
  IF v_n = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到料件'); END IF;
  IF EXISTS (SELECT 1 FROM ga_parts WHERE id = p_part_id AND deleted_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', '此料件已被刪除');
  END IF;
  v_usage := (ga_ws_part_usage(p_part_id))->'data';
  IF (v_usage->>'stock_locations')::integer > 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'HAS_STOCK', 'usage', v_usage,
      'error', format('此料件在 %s 個位置仍有庫存，不能刪除；請先調整庫存為 0，或改用停用', v_usage->>'stock_locations'));
  END IF;
  IF (v_usage->>'open_requests')::integer + (v_usage->>'open_transfers')::integer + (v_usage->>'open_fulfillments')::integer > 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'HAS_OPEN_ORDERS', 'usage', v_usage,
      'error', format('此料件還有未結單（需求單 %s、調撥單 %s、料件處理單 %s），不能刪除；請先結案或取消，或改用停用',
                      v_usage->>'open_requests', v_usage->>'open_transfers', v_usage->>'open_fulfillments'));
  END IF;

  PERFORM set_config('app.ga_soft_delete_inventory_location_part', 'true', true);
  UPDATE ga_inventory_location_parts
     SET is_active = false, deleted_at = v_now, deleted_by = v_uid,
         deletion_reason = '父料件刪除衍生：' || v_reason, updated_by = v_uid
   WHERE part_id = p_part_id AND deleted_at IS NULL;
  GET DIAGNOSTICS v_loc = ROW_COUNT;

  UPDATE ga_part_target_compatibilities
     SET deleted_at = v_now, deleted_by = v_uid, deletion_reason = '父料件刪除衍生：' || v_reason, updated_by = v_uid
   WHERE (part_id = p_part_id OR (target_type = 'PART' AND target_id = p_part_id)) AND deleted_at IS NULL;
  GET DIAGNOSTICS v_compat = ROW_COUNT;

  PERFORM set_config('app.ga_soft_delete_part', 'true', true);
  UPDATE ga_parts
     SET is_active = false, deleted_at = v_now, deleted_by = v_uid, deletion_reason = v_reason, updated_by = v_uid
   WHERE id = p_part_id AND deleted_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION '料件刪除失敗，交易已中止'; END IF;

  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'id', p_part_id, 'deleted_at', v_now, 'deleted_by', v_uid, 'deletion_reason', v_reason,
    'deleted_location_settings', v_loc, 'deleted_compatibilities', v_compat));
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_validate_part()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_soft_delete BOOLEAN := COALESCE(current_setting('app.ga_soft_delete_part', true), '') = 'true';
  v_check BOOLEAN := false;
BEGIN
  NEW.name := btrim(NEW.name);
  NEW.part_code := upper(ga_normalize_optional_text(NEW.part_code));
  NEW.barcode := ga_normalize_optional_text(NEW.barcode);
  NEW.brand := ga_normalize_optional_text(NEW.brand);
  NEW.model := ga_normalize_optional_text(NEW.model);
  NEW.specification := ga_normalize_optional_text(NEW.specification);
  NEW.description := ga_normalize_optional_text(NEW.description);
  NEW.base_unit := btrim(NEW.base_unit);
  NEW.purchase_unit := ga_normalize_optional_text(NEW.purchase_unit);
  NEW.image_path := ga_normalize_optional_text(NEW.image_path);
  NEW.notes := ga_normalize_optional_text(NEW.notes);

  IF NEW.name IS NULL OR NEW.name = '' THEN
    RAISE EXCEPTION '請輸入料件名稱';
  END IF;

  IF NEW.base_unit IS NULL OR NEW.base_unit = '' THEN
    RAISE EXCEPTION '請輸入基本庫存單位';
  END IF;

  -- 第二批 D7：品類勾「必填保固」時，品號必須填預設保固月數（新增、換品類、或改保固月數時檢查；軟刪除不檢查）。
  IF NEW.item_category_id IS NOT NULL AND NEW.default_warranty_months IS NULL AND NOT v_is_soft_delete THEN
    IF TG_OP = 'INSERT' THEN
      v_check := true;
    ELSIF NEW.item_category_id IS DISTINCT FROM OLD.item_category_id OR NEW.default_warranty_months IS DISTINCT FROM OLD.default_warranty_months THEN
      v_check := true;
    END IF;
    IF v_check AND EXISTS (SELECT 1 FROM ga_item_categories c WHERE c.id = NEW.item_category_id AND c.requires_warranty) THEN
      RAISE EXCEPTION 'WARRANTY_REQUIRED: 這個品類要求填寫保固月數，請先填「預設保固月數」' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF jsonb_typeof(NEW.specs) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION '料件 specs 必須是 JSON object';
  END IF;

  IF NEW.purchase_unit IS NULL AND NEW.purchase_to_base_rate IS NOT NULL THEN
    RAISE EXCEPTION '未填採購單位時，purchase_to_base_rate 必須為 NULL';
  END IF;

  IF NEW.purchase_unit IS NOT NULL THEN
    IF upper(NEW.purchase_unit) = upper(NEW.base_unit) THEN
      NEW.purchase_to_base_rate := 1;
    ELSIF NEW.purchase_to_base_rate IS NULL OR NEW.purchase_to_base_rate <= 0 THEN
      RAISE EXCEPTION '填寫採購單位時，purchase_to_base_rate 必須大於 0';
    END IF;
  END IF;

  IF NEW.minimum_issue_qty <= 0 THEN
    RAISE EXCEPTION '最小領用量必須大於 0';
  END IF;

  IF NEW.allow_fractional_issue = false AND trunc(NEW.minimum_issue_qty) <> NEW.minimum_issue_qty THEN
    RAISE EXCEPTION '不允許小數領用時，最小領用量必須為整數';
  END IF;

  IF NEW.image_path IS NOT NULL AND (
    NEW.image_path ~* '^[a-z][a-z0-9+.-]*:'
    OR NEW.image_path ~ E'\\\\'
    OR NEW.image_path ~ '(^|/)\.\.(/|$)'
    OR NEW.image_path ~ '^/'
  ) THEN
    RAISE EXCEPTION '料件 image_path 僅可保存安全的相對 Storage Path';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := NOW();
    NEW.created_by := auth.uid();
    NEW.updated_at := NOW();
    NEW.updated_by := auth.uid();
    NEW.deleted_at := NULL;
    NEW.deleted_by := NULL;
    NEW.deletion_reason := NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.created_at := OLD.created_at;
    NEW.created_by := OLD.created_by;
    NEW.updated_at := NOW();
    NEW.updated_by := auth.uid();

    IF v_is_soft_delete THEN
      IF OLD.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION '此料件已被刪除';
      END IF;
      IF NEW.deleted_at IS NULL OR NEW.deleted_by IS NULL OR NEW.deletion_reason IS NULL THEN
        RAISE EXCEPTION 'soft delete 必須設定 deleted_at、deleted_by 與 deletion_reason';
      END IF;
      NEW.is_active := false;
    ELSIF OLD.deleted_at IS NULL THEN
      NEW.deleted_at := NULL;
      NEW.deleted_by := NULL;
      NEW.deletion_reason := NULL;
    ELSE
      NEW.deleted_at := OLD.deleted_at;
      NEW.deleted_by := OLD.deleted_by;
      NEW.deletion_reason := OLD.deletion_reason;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_update_part_guarded(p_part_id uuid, p_patch jsonb, p_expected_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_cur ga_parts%ROWTYPE;
  v_usage jsonb;
  v_allowed text[] := ARRAY['name','part_code','barcode','brand','model','specification','description','notes','base_unit',
    'purchase_unit','purchase_to_base_rate','minimum_issue_qty','allow_fractional_issue','allow_unpacking','is_active','specs','tags','image_path','item_category_id','legacy_part_code','default_warranty_months','label_position_note'];
  v_unit text[] := ARRAY['base_unit','purchase_unit','purchase_to_base_rate'];
  v_key text;
  v_sets text := '';
  v_changed boolean := false;
  v_row jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.part.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有料件管理權限');
  END IF;
  IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '修改內容格式錯誤'); END IF;
  SELECT * INTO v_cur FROM ga_parts WHERE id = p_part_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到料件'); END IF;
  IF p_expected_updated_at IS NOT NULL AND v_cur.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這個料件已被其他人修改，請重新載入後再儲存');
  END IF;
  FOR v_key IN SELECT k FROM jsonb_object_keys(p_patch) AS k LOOP
    IF NOT (v_key = ANY(v_allowed)) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', format('不可修改的欄位：%s', v_key)); END IF;
    v_sets := v_sets || CASE WHEN v_sets = '' THEN '' ELSE ', ' END || format('%I = r.%I', v_key, v_key);
    IF v_key = ANY(v_unit) AND (to_jsonb(v_cur) -> v_key) IS DISTINCT FROM (p_patch -> v_key)
       AND NOT (v_key = 'purchase_to_base_rate' AND (to_jsonb(v_cur) ->> v_key) IS NOT NULL AND (p_patch ->> v_key) IS NOT NULL
                AND (to_jsonb(v_cur) ->> v_key)::numeric = (p_patch ->> v_key)::numeric) THEN
      v_changed := true;
    END IF;
  END LOOP;
  IF v_sets = '' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '沒有要修改的欄位'); END IF;
  IF v_changed THEN
    v_usage := (ga_ws_part_usage(p_part_id))->'data';
    IF (v_usage->>'unit_locked')::boolean THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'UNIT_LOCKED', 'usage', v_usage,
        'error', '這個料件已有庫存或庫存交易紀錄，基本單位、採購單位與換算率不能再修改；若單位真的要改，請新增另一個料件。');
    END IF;
  END IF;
  BEGIN
    EXECUTE format('UPDATE ga_parts p SET %s, updated_by = $2 FROM jsonb_populate_record(NULL::ga_parts, $1) r WHERE p.id = $3', v_sets)
      USING p_patch, v_uid, p_part_id;
  EXCEPTION WHEN SQLSTATE '23514' THEN
    RETURN jsonb_build_object('ok', false, 'status', 422,
      'code', CASE WHEN SQLERRM LIKE 'WARRANTY_REQUIRED%' THEN 'WARRANTY_REQUIRED' ELSE 'PART_INVALID' END,
      'error', replace(SQLERRM, 'WARRANTY_REQUIRED: ', ''));
  END;
  SELECT to_jsonb(p) INTO v_row FROM ga_parts p WHERE p.id = p_part_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_save_template(p_kind text, p_id uuid, p_data jsonb, p_part_ids uuid[] DEFAULT NULL::uuid[], p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_expected_compat_version text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'TEMPLATE_RETIRED', 'error', '設備型號範本已停用：品牌、型號、保固月數與貼標位置說明請改在品號（商品主檔）設定');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_delete_template(p_kind text, p_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'TEMPLATE_RETIRED', 'error', '設備型號範本已停用：品牌、型號、保固月數與貼標位置說明請改在品號（商品主檔）設定');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_link_equipment_to_template(p_template_id uuid, p_items jsonb, p_template_updated_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'TEMPLATE_RETIRED', 'error', '設備型號範本已停用：品牌、型號、保固月數與貼標位置說明請改在品號（商品主檔）設定');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_soft_delete_equipment_template(p_template_id uuid, p_deletion_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'TEMPLATE_RETIRED', 'error', '設備型號範本已停用：品牌、型號、保固月數與貼標位置說明請改在品號（商品主檔）設定');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_template_label_note_set(p_id uuid, p_note text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'TEMPLATE_RETIRED', 'error', '設備型號範本已停用：品牌、型號、保固月數與貼標位置說明請改在品號（商品主檔）設定');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_template_label_image_set(p_id uuid, p_path text, p_file_name text, p_content_type text, p_size_bytes bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'TEMPLATE_RETIRED', 'error', '設備型號範本已停用：品牌、型號、保固月數與貼標位置說明請改在品號（商品主檔）設定');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_template_label_image_clear(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'TEMPLATE_RETIRED', 'error', '設備型號範本已停用：品牌、型號、保固月數與貼標位置說明請改在品號（商品主檔）設定');
END;
$function$;


COMMIT;
