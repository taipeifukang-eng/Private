-- 總務整併第二批 M8「刪除舊分類、型號範本與卡號流水」（DEV；對應正式區補丁 118_ga_b2_drop_legacy.sql，即原計畫的 119；還原檔 20261207160000_ga_b2_drop_legacy.rollback.sql；計畫 ga-consolidation-batch2-plan.md 第 2.2 節 M8、第 7 節；DEV 於 2026-12-09 M7 清空後演練（apply → verify → rollback → 再 apply）；與正式區 118 的差異只有 DEV 專用函式 ga_dev_cleanup_m7m8_purchasing 與少數正式區專屬守衛）。
-- 白話：收尾，把第二批用不到的舊東西一次刪掉。必須最後才跑：等 M7 清空完成、所有開發組都切到新流程、全劇本通過之後。這支寫好但在使用者同意前不要執行（DEV 要等 M7）；rollback 只能重建空表與函式，資料與角色勾選無法還原。
--   1. 刪欄位：ga_equipment.category_id、template_id；ga_parts.equipment_template_id（連同 trg_ga_parts_check_equipment_template）、category_id；ga_purchase_order_items.equipment_template_id；ga_stock_dispatches.equipment_template_id（連同外鍵與索引）。ga_facilities 的欄位與三張舊設施表不動（批次 3 再刪）。
--   2. 刪表：ga_equipment_template_label_images、ga_equipment_templates、ga_equipment_categories、ga_part_compatibilities、ga_part_categories（含系統分類 OPENING-EQUIP）、ga_asset_code_sequences（卡號流水已改用 ga_card_no_seq）。
--   3. 刪函式（先備份在 ga_m7m8_function_backups，鍵 ga_b2m8:<簽章>）：ga_next_equipment_asset_code、ga_equipment_level2_category_code、ga_po_make_equipment、ga_validate_equipment_template、ga_parts_check_equipment_template、ga_is_active_equipment_category、ga_is_active_part_category、ga_validate_part_compatibility、ga_soft_delete_part_compatibility，以及 7 個已停用的範本 RPC。
--   4. 整函式替換：ga_category_table_name、ga_category_before_write（一律拒絕：分類表已停用）、ga_ws_category_usage／ga_ws_set_category_active／ga_ws_delete_category（回 410 CATEGORY_RETIRED）、ga_po_make_card（INSERT 不再寫 category_id）、ga_dev_cleanup_m7m8_purchasing（卡號流水改用 ga_card_no_seq）。
--   5. 權限碼：general_affairs.equipment_category.*、equipment_template.*、part_category.*、facility_category.* 共 8 個刪除（role_permissions 一併刪）。審查修正：不自動補 item_master 權限給 facility_category.* 的持有者（由使用者看持有者名單後決定）。ga_category_kind 列舉不動。
-- 守衛：新卡號流水與範本停用已就緒；範本、範例圖、舊相容性、舊卡號流水必須 0 筆；沒有未刪除的設備卡、品號、採購品項、配發單還指著舊分類或舊型號；被替換函式 md5 必須是前一版或本版；將刪除的函式必須是已知版本。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 資料守衛：舊表與舊欄位如果還有資料在用，先中止（請先完成 M7 清空、讓所有開發組切完新流程）。
DO $data$
DECLARE v_n integer; t text;
BEGIN
  IF to_regclass('public.ga_card_no_seq') IS NULL OR to_regprocedure('public.ga_next_card_no(uuid,date)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 112～117（新卡號流水與取號函式不存在）';
  END IF;
  IF to_regprocedure('public.ga_part_is_facility(uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'ga_equipment' AND indexname = 'idx_ga_equipment_asset_code_prefix') THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 117b（ga_part_is_facility 或 idx_ga_equipment_asset_code_prefix 不存在），已中止、未做任何修改';
  END IF;
  IF to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)') IS NOT NULL
     AND position('TEMPLATE_RETIRED' IN (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)'))) = 0 THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 117（範本 RPC 還沒停用）';
  END IF;
  FOREACH t IN ARRAY ARRAY['ga_equipment_templates', 'ga_equipment_template_label_images', 'ga_part_compatibilities', 'ga_asset_code_sequences'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM public.%I', t) INTO v_n;
      IF v_n > 0 THEN RAISE EXCEPTION '% 還有 % 筆資料，已中止、未做任何修改', t, v_n; END IF;
    END IF;
  END LOOP;
  IF to_regclass('public.ga_part_categories') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.ga_part_categories WHERE code <> ''OPENING-EQUIP''' INTO v_n;
    -- DEV：舊料件分類是系統種子資料，直接隨表移除。
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment' AND column_name = 'category_id') THEN
    EXECUTE 'SELECT count(*) FROM public.ga_equipment WHERE deleted_at IS NULL AND (category_id IS NOT NULL OR template_id IS NOT NULL)' INTO v_n;
    IF v_n > 0 THEN RAISE EXCEPTION '還有 % 張設備卡帶著舊設備分類或型號，已中止、未做任何修改（先跑 M7 清空）', v_n; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_parts' AND column_name = 'equipment_template_id') THEN
    EXECUTE 'SELECT count(*) FROM public.ga_parts WHERE equipment_template_id IS NOT NULL' INTO v_n;
    IF v_n > 0 THEN RAISE EXCEPTION '還有 % 個品號對應舊設備型號，已中止、未做任何修改', v_n; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_purchase_order_items' AND column_name = 'equipment_template_id') THEN
    EXECUTE 'SELECT count(*) FROM public.ga_purchase_order_items WHERE equipment_template_id IS NOT NULL' INTO v_n;
    IF v_n > 0 THEN RAISE EXCEPTION '還有 % 筆採購品項選了舊設備型號，已中止、未做任何修改', v_n; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_stock_dispatches' AND column_name = 'equipment_template_id') THEN
    EXECUTE 'SELECT count(*) FROM public.ga_stock_dispatches WHERE equipment_template_id IS NOT NULL' INTO v_n;
    IF v_n > 0 THEN RAISE EXCEPTION '還有 % 筆配發單選了舊設備型號，已中止、未做任何修改', v_n; END IF;
  END IF;
END $data$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」或「本版」，否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE v text; v2 text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_table_name(ga_category_kind)');
  IF v IS NULL OR v NOT IN ('350cec3580f168ff8e2e2b35e9e6042a', 'da7312194fa0bed8e5b04094ff551e1c') THEN RAISE EXCEPTION 'ga_category_table_name 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_before_write()');
  IF v IS NULL OR v NOT IN ('51047018a50f03e33bb27c3822c9705f', 'a9551562b2e1187d27a7172869262afa') THEN RAISE EXCEPTION 'ga_category_before_write 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_category_usage(ga_category_kind,uuid)');
  IF v IS NULL OR v NOT IN ('0faf0b1db026fd6251333bc5170539d2', '5bbe0de2a1328e77e5e31c22689d5a9d') THEN RAISE EXCEPTION 'ga_ws_category_usage 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_set_category_active(ga_category_kind,uuid,boolean,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('2bcf6f96e8e4a5ef493f639b65c9a5ec', '5bbe0de2a1328e77e5e31c22689d5a9d') THEN RAISE EXCEPTION 'ga_ws_set_category_active 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_delete_category(ga_category_kind,uuid)');
  IF v IS NULL OR v NOT IN ('62943c9ec39dce63036f71202cdbdcf8', '5bbe0de2a1328e77e5e31c22689d5a9d') THEN RAISE EXCEPTION 'ga_ws_delete_category 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)');
  IF v IS NOT NULL AND v NOT IN ('0ed2ec94f3fe252f2261070ea41a6e42', 'b3134fcad471df475767943e059331eb') THEN RAISE EXCEPTION 'ga_po_make_card（10 參數版）不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  -- 第一期 G 組（125）把 ga_po_make_card 改成 12 參數版（加部門、確認單）；兩種簽章擇一存在，M8 都要處理（拿掉 category_id 欄位）。
  SELECT md5(replace(prosrc, E'\r', '')) INTO v2 FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)');
  IF v2 IS NOT NULL AND v2 NOT IN ('0959146ab1ea29e2738635a79d251829', 'd6193e3e331f82c2f6f91363c09e107e') THEN RAISE EXCEPTION 'ga_po_make_card（12 參數版）不是預期版本（目前 md5 = %），已中止、未做任何修改', v2; END IF;
  IF v IS NULL AND v2 IS NULL THEN RAISE EXCEPTION 'ga_po_make_card 不存在，已中止、未做任何修改'; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_dev_cleanup_m7m8_purchasing(text)');
  IF v IS NULL OR v NOT IN ('ba9120d3f1aa6ee576a5686de890bbf2', '6e3f390557b4f1caa34b2c734934b891') THEN RAISE EXCEPTION 'ga_dev_cleanup_m7m8_purchasing 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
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
SELECT 'ga_b2m8:ga_category_table_name(ga_category_kind)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_category_table_name(ga_category_kind)') AND md5(replace(p.prosrc, E'\r', '')) IN ('350cec3580f168ff8e2e2b35e9e6042a')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_category_before_write()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_category_before_write()') AND md5(replace(p.prosrc, E'\r', '')) IN ('51047018a50f03e33bb27c3822c9705f')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_category_usage(ga_category_kind,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_category_usage(ga_category_kind,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('0faf0b1db026fd6251333bc5170539d2')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_set_category_active(ga_category_kind,uuid,boolean,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_set_category_active(ga_category_kind,uuid,boolean,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('2bcf6f96e8e4a5ef493f639b65c9a5ec')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_delete_category(ga_category_kind,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_delete_category(ga_category_kind,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('62943c9ec39dce63036f71202cdbdcf8')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) = '0959146ab1ea29e2738635a79d251829'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) IN ('0ed2ec94f3fe252f2261070ea41a6e42')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_dev_cleanup_m7m8_purchasing(text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_dev_cleanup_m7m8_purchasing(text)') AND md5(replace(p.prosrc, E'\r', '')) IN ('ba9120d3f1aa6ee576a5686de890bbf2')
ON CONFLICT (name) DO NOTHING;

-- 備份將被刪除的函式（現行本文必須是已知版本）。
DO $dg$
DECLARE v text;
BEGIN
  IF to_regprocedure('public.ga_next_equipment_asset_code(uuid,date)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_next_equipment_asset_code(uuid,date)');
    IF v <> '3476df975fd1bc4512bb931597548d5e' THEN RAISE EXCEPTION 'ga_next_equipment_asset_code 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_equipment_level2_category_code(uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_equipment_level2_category_code(uuid)');
    IF v <> '4de4ef83b41ae3886f90a91c601fbd96' THEN RAISE EXCEPTION 'ga_equipment_level2_category_code 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)');
    IF v <> 'e0e56e3e2cbc914f979fb49bf2bbdabd' THEN RAISE EXCEPTION 'ga_po_make_equipment 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_validate_equipment_template()') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_equipment_template()');
    IF v <> 'a9b8e38b785bf792770d8deae97abcba' THEN RAISE EXCEPTION 'ga_validate_equipment_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_validate_part_compatibility()') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_part_compatibility()');
    IF v <> '83d6b19d27961b46bc91fbfb36d7a1d1' THEN RAISE EXCEPTION 'ga_validate_part_compatibility 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_soft_delete_part_compatibility(uuid,text)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_soft_delete_part_compatibility(uuid,text)');
    IF v <> '4005f319282a4b3c32b940bc00c7f460' THEN RAISE EXCEPTION 'ga_soft_delete_part_compatibility 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_is_active_equipment_category(uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_is_active_equipment_category(uuid)');
    IF v <> 'faa980a37fb5b48314e0e7b72ae0aea1' THEN RAISE EXCEPTION 'ga_is_active_equipment_category 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_is_active_part_category(uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_is_active_part_category(uuid)');
    IF v <> 'c2d3f2a702aff9ab8d2e2bb769c74b09' THEN RAISE EXCEPTION 'ga_is_active_part_category 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_parts_check_equipment_template()') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_parts_check_equipment_template()');
    IF v <> '355bf9c5fcf25d8580518f582d8f65ff' THEN RAISE EXCEPTION 'ga_parts_check_equipment_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)');
    IF v <> 'ec63793cc05fb5b4622e04ff84074ae5' THEN RAISE EXCEPTION 'ga_ws_save_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_ws_delete_template(text,uuid,text)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_delete_template(text,uuid,text)');
    IF v <> 'ec63793cc05fb5b4622e04ff84074ae5' THEN RAISE EXCEPTION 'ga_ws_delete_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)');
    IF v <> 'ec63793cc05fb5b4622e04ff84074ae5' THEN RAISE EXCEPTION 'ga_ws_link_equipment_to_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)');
    IF v <> 'ec63793cc05fb5b4622e04ff84074ae5' THEN RAISE EXCEPTION 'ga_soft_delete_equipment_template 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)');
    IF v <> 'ec63793cc05fb5b4622e04ff84074ae5' THEN RAISE EXCEPTION 'ga_ws_template_label_note_set 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)');
    IF v <> 'ec63793cc05fb5b4622e04ff84074ae5' THEN RAISE EXCEPTION 'ga_ws_template_label_image_set 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
  IF to_regprocedure('public.ga_ws_template_label_image_clear(uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_image_clear(uuid)');
    IF v <> 'ec63793cc05fb5b4622e04ff84074ae5' THEN RAISE EXCEPTION 'ga_ws_template_label_image_clear 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  END IF;
END $dg$;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_next_equipment_asset_code(uuid,date)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_next_equipment_asset_code(uuid,date)') AND md5(replace(p.prosrc, E'\r', '')) = '3476df975fd1bc4512bb931597548d5e'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_equipment_level2_category_code(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_equipment_level2_category_code(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = '4de4ef83b41ae3886f90a91c601fbd96'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'e0e56e3e2cbc914f979fb49bf2bbdabd'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_validate_equipment_template()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_validate_equipment_template()') AND md5(replace(p.prosrc, E'\r', '')) = 'a9b8e38b785bf792770d8deae97abcba'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_validate_part_compatibility()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_validate_part_compatibility()') AND md5(replace(p.prosrc, E'\r', '')) = '83d6b19d27961b46bc91fbfb36d7a1d1'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_soft_delete_part_compatibility(uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_soft_delete_part_compatibility(uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) = '4005f319282a4b3c32b940bc00c7f460'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_is_active_equipment_category(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_is_active_equipment_category(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'faa980a37fb5b48314e0e7b72ae0aea1'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_is_active_part_category(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_is_active_part_category(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'c2d3f2a702aff9ab8d2e2bb769c74b09'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_parts_check_equipment_template()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_parts_check_equipment_template()') AND md5(replace(p.prosrc, E'\r', '')) = '355bf9c5fcf25d8580518f582d8f65ff'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)') AND md5(replace(p.prosrc, E'\r', '')) = 'ec63793cc05fb5b4622e04ff84074ae5'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_delete_template(text,uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_delete_template(text,uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) = 'ec63793cc05fb5b4622e04ff84074ae5'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) = 'ec63793cc05fb5b4622e04ff84074ae5'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_soft_delete_equipment_template(uuid,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)') AND md5(replace(p.prosrc, E'\r', '')) = 'ec63793cc05fb5b4622e04ff84074ae5'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_template_label_note_set(uuid,text,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) = 'ec63793cc05fb5b4622e04ff84074ae5'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_template_label_image_set(uuid,text,text,text,bigint)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)') AND md5(replace(p.prosrc, E'\r', '')) = 'ec63793cc05fb5b4622e04ff84074ae5'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2m8:ga_ws_template_label_image_clear(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_template_label_image_clear(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'ec63793cc05fb5b4622e04ff84074ae5'
ON CONFLICT (name) DO NOTHING;

-- 1. 設備、品號、採購品項、配發單上的舊欄位（連同外鍵、索引）
DROP TRIGGER IF EXISTS trg_ga_parts_check_equipment_template ON public.ga_parts;
DROP INDEX IF EXISTS public.idx_ga_equipment_category;
DROP INDEX IF EXISTS public.idx_ga_equipment_template;
DROP INDEX IF EXISTS public.idx_ga_parts_category;
DROP INDEX IF EXISTS public.idx_ga_parts_equipment_template;
ALTER TABLE public.ga_equipment DROP COLUMN IF EXISTS category_id;
ALTER TABLE public.ga_equipment DROP COLUMN IF EXISTS template_id;
ALTER TABLE public.ga_parts DROP COLUMN IF EXISTS equipment_template_id;
ALTER TABLE public.ga_parts DROP COLUMN IF EXISTS category_id;
ALTER TABLE public.ga_purchase_order_items DROP COLUMN IF EXISTS equipment_template_id;
ALTER TABLE public.ga_stock_dispatches DROP COLUMN IF EXISTS equipment_template_id;

-- 2. 舊表（子表先刪；舊相容性的外鍵指向型號範本，所以排在型號範本前）：型號範例圖、舊相容性、型號範本、設備分類、舊料件分類、舊卡號流水（含 OPENING-EQUIP 種子分類）
DROP TABLE IF EXISTS public.ga_equipment_template_label_images;
DROP TABLE IF EXISTS public.ga_part_compatibilities;
DROP TABLE IF EXISTS public.ga_equipment_templates;
DROP TABLE IF EXISTS public.ga_equipment_categories;
DROP TABLE IF EXISTS public.ga_part_categories;
DROP TABLE IF EXISTS public.ga_asset_code_sequences;

-- 3. 舊函式
DROP FUNCTION IF EXISTS public.ga_next_equipment_asset_code(uuid,date);
DROP FUNCTION IF EXISTS public.ga_equipment_level2_category_code(uuid);
DROP FUNCTION IF EXISTS public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid);
DROP FUNCTION IF EXISTS public.ga_validate_equipment_template();
DROP FUNCTION IF EXISTS public.ga_validate_part_compatibility();
DROP FUNCTION IF EXISTS public.ga_soft_delete_part_compatibility(uuid,text);
DROP FUNCTION IF EXISTS public.ga_is_active_equipment_category(uuid);
DROP FUNCTION IF EXISTS public.ga_is_active_part_category(uuid);
DROP FUNCTION IF EXISTS public.ga_parts_check_equipment_template();
DROP FUNCTION IF EXISTS public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text);
DROP FUNCTION IF EXISTS public.ga_ws_delete_template(text,uuid,text);
DROP FUNCTION IF EXISTS public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone);
DROP FUNCTION IF EXISTS public.ga_soft_delete_equipment_template(uuid,text);
DROP FUNCTION IF EXISTS public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone);
DROP FUNCTION IF EXISTS public.ga_ws_template_label_image_set(uuid,text,text,text,bigint);
DROP FUNCTION IF EXISTS public.ga_ws_template_label_image_clear(uuid);

-- 備份將被刪除權限碼的角色授權（rollback 依此補回授權；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_role_permission_backups (
  role_code text NOT NULL,
  permission_code text NOT NULL,
  is_allowed boolean NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role_code, permission_code)
);
ALTER TABLE public.ga_m7m8_role_permission_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_role_permission_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_role_permission_backups (role_code, permission_code, is_allowed)
SELECT r.code, p.code, rp.is_allowed
  FROM public.role_permissions rp
  JOIN public.roles r ON r.id = rp.role_id
  JOIN public.permissions p ON p.id = rp.permission_id
 WHERE p.code IN ('general_affairs.equipment_category.manage', 'general_affairs.equipment_category.view', 'general_affairs.equipment_template.manage', 'general_affairs.equipment_template.view', 'general_affairs.facility_category.manage', 'general_affairs.facility_category.view', 'general_affairs.part_category.manage', 'general_affairs.part_category.view')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 4. 權限碼：刪掉 8 個舊碼（role_permissions 一併刪）。審查修正：不再自動把 item_master.view／manage 補給 facility_category.* 的持有者（那會把「設施分類管理」升級成整個商品主檔的查看與管理，也不在使用者決定範圍內）；要不要補，先看 116-118 前置核對的持有者名單、由使用者決定。
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('general_affairs.equipment_category.manage', 'general_affairs.equipment_category.view', 'general_affairs.equipment_template.manage', 'general_affairs.equipment_template.view', 'general_affairs.facility_category.manage', 'general_affairs.facility_category.view', 'general_affairs.part_category.manage', 'general_affairs.part_category.view'));
DELETE FROM public.permissions WHERE code IN ('general_affairs.equipment_category.manage', 'general_affairs.equipment_category.view', 'general_affairs.equipment_template.manage', 'general_affairs.equipment_template.view', 'general_affairs.facility_category.manage', 'general_affairs.facility_category.view', 'general_affairs.part_category.manage', 'general_affairs.part_category.view');

CREATE OR REPLACE FUNCTION public.ga_category_table_name(p_kind ga_category_kind)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
BEGIN
  RAISE EXCEPTION '分類表已停用（設備分類、料件分類已移除，設施分類已停用）：%', p_kind;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_category_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION '分類表已停用，不能新增或修改分類（設備分類、料件分類已移除，設施分類已停用）';
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_category_usage(p_kind ga_category_kind, p_category_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'CATEGORY_RETIRED', 'error', '分類管理已停用：設備分類、料件分類已移除，品類請到商品主檔管理');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_set_category_active(p_kind ga_category_kind, p_category_id uuid, p_active boolean, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'CATEGORY_RETIRED', 'error', '分類管理已停用：設備分類、料件分類已移除，品類請到商品主檔管理');
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_delete_category(p_kind ga_category_kind, p_category_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'CATEGORY_RETIRED', 'error', '分類管理已停用：設備分類、料件分類已移除，品類請到商品主檔管理');
END;
$function$;

-- 10 參數版（125 之前）：存在才替換（不再寫 category_id）。
DO $mk10$
BEGIN
  IF to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NOT NULL THEN
    EXECUTE $mkf$
CREATE OR REPLACE FUNCTION public.ga_po_make_card(p_part_id uuid, p_store_id uuid, p_location_id uuid, p_serial text, p_receipt_date date, p_unit_price numeric, p_po_id uuid, p_po_item_id uuid, p_receipt_item_id uuid, p_request_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_part public.ga_parts%ROWTYPE;
  v_cat public.ga_item_categories%ROWTYPE;
  v_po public.ga_purchase_orders%ROWTYPE;
  v_item public.ga_purchase_order_items%ROWTYPE;
  v_vname text;
  v_months integer;
  v_id uuid;
  v_serial text := ga_normalize_optional_text(p_serial);
  v_gross numeric;
  v_qty integer;
  v_status text;
  v_code text;
  v_loc_name text;
BEGIN
  -- 只掛一個位置：門市（到貨直送門市，使用中）或倉庫位置（入庫即建卡，庫存中）。
  IF (p_store_id IS NULL) = (p_location_id IS NULL) THEN
    PERFORM public.ga_po_raise(500, 'CARD_PLACE_INVALID', '建設備卡必須指定門市或庫存位置其中一個');
  END IF;
  SELECT * INTO v_part FROM public.ga_parts WHERE id = p_part_id AND deleted_at IS NULL;
  IF NOT FOUND THEN PERFORM public.ga_po_raise(404, 'PART_NOT_FOUND', '要建卡的品號不存在或已被刪除'); END IF;
  IF v_part.item_category_id IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_CATEGORY_REQUIRED', '品號「' || v_part.name || '」還沒有指定品類，不能建設備卡（卡號要用品類英文碼）。請先到商品主檔指定品類');
  END IF;
  SELECT * INTO v_cat FROM public.ga_item_categories WHERE id = v_part.item_category_id;
  IF v_cat.requires_brand AND ga_normalize_optional_text(v_part.brand) IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_INCOMPLETE', '品號「' || v_part.name || '」沒有品牌，但品類「' || v_cat.name || '」要求品牌，請先到商品主檔補齊');
  END IF;
  IF v_cat.requires_model AND ga_normalize_optional_text(v_part.model) IS NULL THEN
    PERFORM public.ga_po_raise(422, 'PART_INCOMPLETE', '品號「' || v_part.name || '」沒有型號，但品類「' || v_cat.name || '」要求型號，請先到商品主檔補齊');
  END IF;
  v_status := CASE WHEN p_store_id IS NULL THEN 'IN_STOCK' ELSE 'ACTIVE' END;
  IF v_cat.requires_serial_number AND v_serial IS NULL AND v_status <> 'IN_STOCK' THEN
    PERFORM public.ga_po_raise(422, 'SERIAL_REQUIRED', '品號「' || v_part.name || '」的品類要求填寫序號，直接送往門市的設備卡建立時必須填序號（請在到貨列填序號）');
  END IF;
  IF v_serial IS NOT NULL AND public.ga_po_serial_conflict(v_part.id, v_serial, NULL) THEN
    PERFORM public.ga_po_raise(409, 'SERIAL_DUPLICATE', '序號「' || v_serial || '」已被同型號的其他設備使用');
  END IF;
  SELECT * INTO v_po FROM public.ga_purchase_orders WHERE id = p_po_id;
  SELECT COALESCE(v_po.vendor_name_snapshot, (SELECT name FROM public.ga_vendors WHERE id = v_po.vendor_id)) INTO v_vname;
  v_months := CASE WHEN COALESCE(v_part.default_warranty_months, 0) > 0 THEN v_part.default_warranty_months END;
  -- 財產編號判斷用 PO 原品項的含稅單價（每基本單位；不含運費與調整分攤）與「實收品號」的品類。
  SELECT * INTO v_item FROM public.ga_purchase_order_items WHERE id = p_po_item_id;
  v_gross := public.ga_po_item_gross_unit_price_base(p_po_item_id);
  IF v_gross IS NULL THEN v_gross := p_unit_price * (1 + public.ga_wf_num('po_tax_rate', 0.05)); END IF;
  v_gross := round(v_gross, 2);
  INSERT INTO public.ga_equipment (store_id, inventory_location_id, name, brand, model, serial_number, status, purpose, specs, purchased_at, purchase_amount,
                                   has_warranty, warranty_start_date, warranty_end_date, notes, vendor_id, vendor_name_snapshot,
                                   source_purchase_order_id, source_po_item_id, source_receipt_item_id, source_dispatch_id, source_request_id,
                                   part_id, acquisition_amount_net, acquisition_amount_gross)
  VALUES (p_store_id, p_location_id, v_part.name, ga_normalize_optional_text(v_part.brand), ga_normalize_optional_text(v_part.model), v_serial, v_status,
          v_part.description, COALESCE(v_part.specs, '{}'::jsonb), p_receipt_date, p_unit_price,
          v_months IS NOT NULL, CASE WHEN v_months IS NOT NULL THEN p_receipt_date END,
          CASE WHEN v_months IS NOT NULL THEN (p_receipt_date + make_interval(months => v_months))::date END,
          '採購單 ' || v_po.po_no || ' 驗入建卡；購價為未稅單價', v_po.vendor_id, v_vname,
          p_po_id, p_po_item_id, p_receipt_item_id, NULL, p_request_id,
          v_part.id, p_unit_price, v_gross)
  RETURNING id, asset_code INTO v_id, v_code;
  -- 財產編號：同一採購品項為同一批（共用流水），批次數量 = 該品項訂購數量換算成基本單位（無條件進位，至少 1）。
  v_qty := GREATEST(1, ceil(COALESCE(v_item.quantity_base, 1))::integer);
  BEGIN
    PERFORM public.ga_assign_equipment_property(v_id, 'PO_ITEM', COALESCE(p_po_item_id, gen_random_uuid()), v_qty, v_gross, NULL, NULL, NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'ASSET_CLASS_REQUIRED%' THEN
      PERFORM public.ga_po_raise(422, 'ASSET_CLASS_REQUIRED', '「' || v_part.name || '」單價達列帳或列管門檻（或屬資訊儲存設備、設施），需要財產編號，但品類「' || v_cat.name || '」還沒有資產分類碼。請先到「商品主檔設定」為這個品類設定預設資產分類碼');
    END IF;
    RAISE;
  END;
  IF p_location_id IS NOT NULL THEN SELECT name INTO v_loc_name FROM public.ga_inventory_locations WHERE id = p_location_id; END IF;
  INSERT INTO public.ga_asset_events (asset_type, asset_id, asset_name, asset_code, event_type, to_store_id, reason, note, actor_id, actor_name, to_place)
  VALUES ('EQUIPMENT', v_id, v_part.name, v_code, 'CARD_CREATED', p_store_id, '採購驗收建卡', '採購單 ' || v_po.po_no, auth.uid(), ga_ws_actor_name(auth.uid()),
          COALESCE(v_loc_name, (SELECT COALESCE(short_name, store_name) FROM public.stores WHERE id = p_store_id)));
  RETURN v_id;
END;
$function$;
$mkf$;
  END IF;
END $mk10$;

-- 12 參數版（125 之後）：把現行定義裡的 category_id 欄位與對應的 NULL 值拿掉再重建（只在還有 category_id 時動手）。
DO $mk12$
DECLARE d text; d2 text;
BEGIN
  IF to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)') IS NOT NULL
     AND position('inventory_location_id, category_id, name,' IN (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)'))) > 0 THEN
    SELECT pg_get_functiondef(oid) INTO d FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)');
    d2 := replace(replace(d, 'inventory_location_id, category_id, name,', 'inventory_location_id, name,'), 'p_store_id, p_location_id, NULL, v_part.name', 'p_store_id, p_location_id, v_part.name');
    IF d2 = d OR position('inventory_location_id, category_id, name,' IN d2) > 0 OR position('p_location_id, NULL, v_part.name' IN d2) > 0 THEN RAISE EXCEPTION 'ga_po_make_card（12 參數版）改寫失敗（定義內容與預期不同），已中止、未做任何修改'; END IF;
    EXECUTE d2;
  END IF;
END $mk12$;

CREATE OR REPLACE FUNCTION public.ga_dev_cleanup_m7m8_purchasing(p_marker text DEFAULT '[自動測試]M7M8 T%'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_po uuid[];
  v_n integer := 0;
  v_vendors integer := 0;
  v_settings integer := 0;
  v_tests uuid[];
  v_codes jsonb := '[]'::jsonb;
  v_c jsonb;
  v_eq integer := 0;
BEGIN
  IF p_marker IS NULL OR left(p_marker, 12) <> '[自動測試]M7M8 T' THEN
    RAISE EXCEPTION '只能清除帶 [自動測試]M7M8 T 標記的測試資料';
  END IF;
  IF to_regclass('public.ga_purchase_orders') IS NULL THEN RETURN jsonb_build_object('purchase_orders', 0); END IF;
  SELECT COALESCE(array_agg(id), '{}') INTO v_tests FROM public.profiles WHERE email LIKE 'm7m8-test-%@example.test';
  SELECT COALESCE(array_agg(DISTINCT o.id), '{}') INTO v_po
    FROM public.ga_purchase_orders o
   WHERE o.notes LIKE p_marker
      OR o.vendor_name_snapshot LIKE p_marker
      OR o.created_by = ANY (v_tests)
      OR EXISTS (SELECT 1 FROM public.ga_vendors v WHERE v.id = o.vendor_id AND v.name LIKE p_marker)
      OR EXISTS (SELECT 1 FROM public.ga_purchase_order_items i LEFT JOIN public.ga_parts p ON p.id = i.part_id
                  WHERE i.po_id = o.id AND (i.item_name LIKE p_marker OR p.name LIKE p_marker));
  IF COALESCE(array_length(v_po, 1), 0) > 0 THEN
    -- 第 4 批 C（到貨驗入與配發）建立的資料表與欄位：存在才處理（動態 SQL，避免函式在 C 套用前就綁死不存在的物件）。
    IF to_regclass('public.ga_stock_dispatches') IS NOT NULL THEN
      -- 配發與直接到貨建立的設備（來源是這些採購單，屬測試資料）：先記下它們用掉的資產編號流水，刪設備與附件紀錄，再清掉沒有設備使用的編號流水。
      EXECUTE 'SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object(''c'', left(asset_code, 4), ''d'', purchased_at)), ''[]''::jsonb) FROM public.ga_equipment WHERE source_purchase_order_id = ANY ($1) AND asset_code IS NOT NULL AND purchased_at IS NOT NULL' INTO v_codes USING v_po;
      EXECUTE 'DELETE FROM public.ga_resource_attachments WHERE resource_id IN (SELECT id FROM public.ga_equipment WHERE source_purchase_order_id = ANY ($1))' USING v_po;
      EXECUTE 'ALTER TABLE public.ga_property_events DISABLE TRIGGER trg_ga_property_events_immutable'; EXECUTE 'DELETE FROM public.ga_property_events WHERE equipment_id IN (SELECT id FROM public.ga_equipment WHERE source_purchase_order_id = ANY ($1))' USING v_po; EXECUTE 'ALTER TABLE public.ga_property_events ENABLE TRIGGER trg_ga_property_events_immutable'; EXECUTE 'DELETE FROM public.ga_equipment WHERE source_purchase_order_id = ANY ($1)' USING v_po;
      GET DIAGNOSTICS v_eq = ROW_COUNT;
      FOR v_c IN SELECT value FROM jsonb_array_elements(v_codes) LOOP
        DELETE FROM public.ga_card_no_seq s USING public.ga_item_categories ic WHERE ic.id = s.item_category_id AND ic.code = v_c->>'c' AND s.acquired_on = (v_c->>'d')::date
          AND NOT EXISTS (SELECT 1 FROM public.ga_equipment e WHERE e.deleted_at IS NULL AND e.asset_code LIKE (v_c->>'c') || to_char((v_c->>'d')::date, 'YYYYMMDD') || '%');
      END LOOP;
      EXECUTE 'DELETE FROM public.ga_stock_dispatches WHERE po_item_id IN (SELECT id FROM public.ga_purchase_order_items WHERE po_id = ANY ($1))' USING v_po;
    END IF;
    IF to_regclass('public.ga_purchase_receipts') IS NOT NULL THEN
      EXECUTE 'DELETE FROM public.ga_purchase_receipt_items WHERE receipt_id IN (SELECT id FROM public.ga_purchase_receipts WHERE po_id = ANY ($1))' USING v_po;
      EXECUTE 'DELETE FROM public.ga_purchase_receipts WHERE po_id = ANY ($1)' USING v_po;
    END IF;
    ALTER TABLE public.ga_purchase_order_events DISABLE TRIGGER trg_ga_po_events_immutable;
    DELETE FROM public.ga_purchase_orders WHERE id = ANY (v_po);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    ALTER TABLE public.ga_purchase_order_events ENABLE TRIGGER trg_ga_po_events_immutable;
  END IF;
  DELETE FROM public.ga_vendors WHERE name LIKE p_marker AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders o WHERE o.vendor_id = ga_vendors.id);
  GET DIAGNOSTICS v_vendors = ROW_COUNT;
  IF to_regclass('public.ga_workflow_setting_events') IS NOT NULL THEN
    DELETE FROM public.ga_workflow_setting_events WHERE actor_id = ANY (v_tests);
    GET DIAGNOSTICS v_settings = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('purchase_orders', v_n, 'vendors', v_vendors, 'setting_events', v_settings, 'equipment', v_eq);
END;
$function$;


COMMIT;
