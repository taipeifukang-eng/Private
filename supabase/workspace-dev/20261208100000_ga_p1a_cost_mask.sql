-- 總務第一期 A 組：設備與財產「購入／取得金額」遮罩（DEV；正式區對應 docs/vue-workspace/parity-plan/m9-sql/119_ga_p1a_cost_mask.sql）。
-- 規格：docs/vue-workspace/parity-plan/ga-phase1-spec.md 第 2.1 節。白話：
--   1. 新增權限碼 general_affairs.asset_cost.view（看設備與財產購入／取得金額）。沒有這個權限的人，設備、財產的金額欄位由伺服器直接不送出。
--   2. 資料庫端把 ga_equipment 的三個金額欄（purchase_amount、acquisition_amount_gross、acquisition_amount_net）鎖成只有 service_role／資料庫函式讀得到：
--      對 anon、authenticated 撤銷整表 SELECT，再逐欄授權「除金額以外的所有欄位」。金額改由 ga_ws_equipment_cost(uuid[]) 取值（內部檢查權限與可見範圍）。
--      寫入權限（INSERT／UPDATE）不變；所有資料庫函式都是 SECURITY DEFINER（以擁有者身分執行），不受欄位授權影響。
--   3. 兩個會把金額放進回傳 JSON 的函式（ga_ws_req_issuable_cards 的 price_gross、ga_po_dispatch_data 的 purchase_amount）：沒有權限就不放這個鍵。
--   4. 把新權限補給「目前持有 equipment.manage 或 property.manage 的角色」與 admin 角色；只有 view 的角色（督導、人資主管唯讀、店長、會計的財產查看）不補。
-- 跨組規則：之後任何遷移替 ga_equipment 新增欄位，必須在同一個遷移最後呼叫 SELECT public.ga_equipment_sync_select_grants()，否則 authenticated 讀不到新欄位。
-- 前置：整併第二批 112～117b 已套用（ga_ws_req_issuable_cards、ga_po_dispatch_data 為 113／114 版）。118（刪舊表）套用前後都可套用。
-- 函式修改用「字串替換＋找不到預期字串就中止」（不用整函式 md5，避免與其他組同時替換同一函式時互相覆蓋）。可重複執行。還原：20261208100000_ga_p1a_cost_mask.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.permissions') IS NULL OR to_regclass('public.role_permissions') IS NULL OR to_regclass('public.roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 permissions／role_permissions／roles';
  END IF;
  IF to_regclass('public.ga_equipment') IS NULL OR to_regclass('public.ga_m7m8_function_backups') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_equipment 或 ga_m7m8_function_backups';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'purchase_amount') OR
     NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'acquisition_amount_gross') OR
     NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'acquisition_amount_net') THEN
    RAISE EXCEPTION '前置檢查失敗：ga_equipment 缺少金額欄位（需要 purchase_amount、acquisition_amount_gross、acquisition_amount_net）';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'ga_ws_req_issuable_cards') THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_ws_req_issuable_cards（請先套用整併第二批 114）';
  END IF;
  IF to_regprocedure('public.ga_po_dispatch_data(uuid)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_po_dispatch_data';
  END IF;
  IF to_regprocedure('public.ga_equipment_facility_rls(uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少 ga_equipment_facility_rls';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------------------------------------- 1. 權限碼與授權
INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('general_affairs', 'asset_cost', 'general_affairs.asset_cost.view', 'view', '可查看設備與財產的購入／取得金額（設備清冊與詳情、財產目錄與匯出、建檔確認）；沒有這個權限的人，這些畫面、匯出與列印都不會出現金額欄位')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

-- 補給：admin 角色，與目前持有 equipment.manage 或 property.manage（is_allowed）的角色。不補只有 view 的角色。
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT DISTINCT r.id, cost.id, true
  FROM public.roles r
  CROSS JOIN (SELECT id FROM public.permissions WHERE code = 'general_affairs.asset_cost.view') cost
 WHERE r.code = 'admin'
    OR EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id
                WHERE rp.role_id = r.id AND rp.is_allowed AND p.code IN ('general_affairs.equipment.manage', 'general_affairs.property.manage'))
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_allowed = true;

-- ---------------------------------------------------------------------------------------------------- 2. 權限判斷函式（以資料庫語意 has_permission）
CREATE OR REPLACE FUNCTION public.ga_can_see_asset_cost()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(public.has_permission(auth.uid(), 'general_affairs.asset_cost.view'), false)
$function$;
REVOKE ALL ON FUNCTION public.ga_can_see_asset_cost() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_can_see_asset_cost() TO authenticated, service_role;

-- 金額取值：只回傳呼叫者「有金額權限，而且有設備／財產查看管理或設施權限」的列；只靠店長身分（store_managers）取得的可見範圍不給金額（店長只給白名單欄位）。
CREATE OR REPLACE FUNCTION public.ga_ws_equipment_cost(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_all boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'code', 'AUTH_REQUIRED', 'error', '請先登入'); END IF;
  IF NOT public.ga_can_see_asset_cost() THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'PERMISSION_DENIED', 'error', '沒有查看設備與財產金額的權限');
  END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN jsonb_build_object('ok', true, 'status', 200, 'data', '[]'::jsonb); END IF;
  IF cardinality(p_ids) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'TOO_MANY', 'error', '一次最多查 500 張設備卡的金額'); END IF;
  v_all := public.has_permission(v_uid, 'general_affairs.equipment.view') OR public.has_permission(v_uid, 'general_affairs.equipment.manage')
        OR public.has_permission(v_uid, 'general_affairs.property.view') OR public.has_permission(v_uid, 'general_affairs.property.manage');
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.id, 'purchase_amount', e.purchase_amount,
                              'acquisition_amount_gross', e.acquisition_amount_gross, 'acquisition_amount_net', e.acquisition_amount_net) ORDER BY e.id), '[]'::jsonb)
      FROM public.ga_equipment e
     WHERE e.id = ANY (p_ids) AND e.deleted_at IS NULL
       AND (v_all OR public.ga_equipment_facility_rls(e.part_id, false))));
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_ws_equipment_cost(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_equipment_cost(uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------- 3. 欄位層級鎖定
-- 同步欄位授權：撤銷 anon／authenticated 的整表 SELECT（欄位授權會一併撤銷），再授權除金額外的所有欄位。可重複呼叫；之後新增欄位時呼叫一次即可。
CREATE OR REPLACE FUNCTION public.ga_equipment_sync_select_grants()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cols text;
  v_n integer;
BEGIN
  SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum), count(*)::integer INTO v_cols, v_n
    FROM pg_attribute a
   WHERE a.attrelid = 'public.ga_equipment'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname NOT IN ('purchase_amount', 'acquisition_amount_gross', 'acquisition_amount_net');
  REVOKE SELECT ON TABLE public.ga_equipment FROM anon, authenticated;
  EXECUTE format('GRANT SELECT (%s) ON TABLE public.ga_equipment TO anon, authenticated', v_cols);
  RETURN v_n;
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_equipment_sync_select_grants() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_equipment_sync_select_grants() TO service_role;
SELECT public.ga_equipment_sync_select_grants();

-- ---------------------------------------------------------------------------------------------------- 4. 兩個會把金額放進回傳的函式
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1a:ga_ws_req_issuable_cards', pg_get_functiondef(p.oid) FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ga_ws_req_issuable_cards' AND position('ga_can_see_asset_cost' IN p.prosrc) = 0
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1a:ga_po_dispatch_data(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p
 WHERE p.oid = to_regprocedure('public.ga_po_dispatch_data(uuid)') AND position('ga_can_see_asset_cost' IN p.prosrc) = 0
ON CONFLICT (name) DO NOTHING;

DO $do$
DECLARE
  v_oid oid;
  v_def text;
  c_old1 text := $o$'in_date', o.in_date, 'price_gross', o.acquisition_amount_gross, 'location_id'$o$;
  c_new1 text := $o$'in_date', o.in_date, 'location_id'$o$;
  c_old2 text := $o$'blocked_reason', o.blocked_reason) ORDER BY o.rn)$o$;
  c_new2 text := $o$'blocked_reason', o.blocked_reason) || CASE WHEN public.ga_can_see_asset_cost() THEN jsonb_build_object('price_gross', o.acquisition_amount_gross) ELSE '{}'::jsonb END ORDER BY o.rn)$o$;
  d_old text := $o$'source_receipt_item_id', e.source_receipt_item_id, 'purchase_amount', e.purchase_amount) ORDER BY e.asset_code NULLS LAST$o$;
  d_new text := $o$'source_receipt_item_id', e.source_receipt_item_id) || CASE WHEN public.ga_can_see_asset_cost() THEN jsonb_build_object('purchase_amount', e.purchase_amount) ELSE '{}'::jsonb END ORDER BY e.asset_code NULLS LAST$o$;
BEGIN
  -- ga_ws_req_issuable_cards：price_gross 只在有金額權限時才放進每張卡
  SELECT p.oid INTO v_oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ga_ws_req_issuable_cards';
  v_def := pg_get_functiondef(v_oid);
  IF position(c_new2 IN v_def) = 0 THEN
    IF position(c_old1 IN v_def) = 0 OR position(c_old2 IN v_def) = 0 THEN RAISE EXCEPTION 'ga_ws_req_issuable_cards 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改'; END IF;
    EXECUTE replace(replace(v_def, c_old1, c_new1), c_old2, c_new2);
  END IF;
  -- ga_po_dispatch_data：purchase_amount 只在有金額權限時才放進每張卡
  v_def := pg_get_functiondef('public.ga_po_dispatch_data(uuid)'::regprocedure);
  IF position(d_new IN v_def) = 0 THEN
    IF position(d_old IN v_def) = 0 THEN RAISE EXCEPTION 'ga_po_dispatch_data 找不到預期字串（可能已被其他遷移改過），已中止、未做任何修改'; END IF;
    EXECUTE replace(v_def, d_old, d_new);
  END IF;
END $do$;

COMMIT;
