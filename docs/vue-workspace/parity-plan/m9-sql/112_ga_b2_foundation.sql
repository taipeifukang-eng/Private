-- 總務整併第二批 M1「地基」（正式區補丁 112，只寫未套用，等使用者逐次同意；DEV 對應 supabase/workspace-dev/20261207100000_ga_b2_foundation.sql；前置：99～111 已套用；計畫 docs/vue-workspace/parity-plan/ga-consolidation-batch2-plan.md 第 2.2 節 M1；使用者定稿決定第 7 節）。
-- 白話：
--   1. 品類（ga_item_categories）加 4 個必填旗標：requires_brand／requires_model／requires_serial_number／requires_warranty（預設都不勾）。品類儲存 RPC ga_ws_item_category_save 接受這 4 個欄位。
--   2. 管理分類新增 07「設施」，品類 SIGN 招牌、AIRC 冷氣空調、CNTR 櫃台貨架、RENO 裝潢工程（標籤 BIG、耐用年數預設 3，資產分類碼 51／31／51／21）；管理分類守衛訊息改「固定 7 筆」。
--   3. ga_item_needs_card（4 參數版）納入 07：01、02、06、07 一律每件一卡；03、04、05 依單價（品項含稅單價對照列管門檻）或資訊儲存判斷。新函式 ga_part_needs_card(品號, 含稅單價) 給資料庫與 TS 共用同一套規則。
--   4. 新卡號：品類英文 4 碼 + 取得日期 YYYYMMDD + 流水 3 碼（例 MONI20261206001）。新表 ga_card_no_seq、新函式 ga_next_card_no(品類 id, 取得日期)：同品類同日鎖、掃現有最大值、超過 999 報錯（CARD_NO_LIMIT）、沒給日期用台北今日。只有 service_role／資料庫內部可呼叫。
--   5. 品號（ga_parts）加預設保固月數 default_warranty_months（0～120）與貼標位置說明 label_position_note（≤200 字）；新表 ga_part_label_images（一品號一張有效範例圖）與 3 個 RPC：ga_ws_part_label_note_set／ga_ws_part_label_image_set／ga_ws_part_label_image_clear（權限 general_affairs.item_master.manage）。
--   6. 設備狀態新增 IN_STOCK「庫存中」；ga_asset_events 事件類型新增 CARD_CREATED、CARD_ISSUED；ga_equipment.category_id（舊設備分類）放寬可空（欄位與表本批仍保留，最後一支 M8 才刪）。
-- 不新增權限碼、不授權給任何角色、不改任何資料列（除了新增 07 與其 4 個品類）。
-- 守衛：被替換的 3 個函式（ga_ws_item_category_save、ga_item_needs_card 4 參數版、ga_item_mgmt_guard）本文 md5 必須是前一版或本版，否則整支中止、不改任何東西；先備份在 ga_m7m8_function_backups（鍵 ga_b2:<簽章>）。可重複執行。
-- 套用前請先唯讀核對正式區 3 個函式現行 md5（見 112-113_precheck.readonly.sql）。正式區 has_permission 語意（不檢查 roles.is_active）不受影響：本補丁新增的 3 個 RPC 與 1 條 RLS 政策只用 has_permission('general_affairs.item_master.manage') 判斷，不依賴 admin 角色放行、也不讀 roles.is_active。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：需要已套用 99（商品主檔基礎線）～111；07 設施的品類代碼不能已被別的管理分類佔用。
DO $pre$
BEGIN
  IF to_regclass('public.ga_item_categories') IS NULL OR to_regclass('public.ga_item_mgmt_categories') IS NULL OR to_regclass('public.ga_parts') IS NULL OR to_regclass('public.ga_equipment') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用 99（商品主檔基礎線）';
  END IF;
  IF to_regprocedure('public.has_permission(uuid,character varying)') IS NULL OR to_regprocedure('public.current_user_has_permission(character varying)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: has_permission／current_user_has_permission 不存在';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'general-affairs-attachments') THEN
    RAISE EXCEPTION 'Missing prerequisite: 儲存桶 general-affairs-attachments 不存在';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ga_item_categories WHERE code IN ('SIGN', 'AIRC', 'CNTR', 'RENO') AND mgmt_code <> '07') THEN
    RAISE EXCEPTION '品類代碼 SIGN／AIRC／CNTR／RENO 已被其他管理分類使用，不能建立 07 設施品類，已中止';
  END IF;
END $pre$;

-- md5 守衛：被替換函式的現行本文（忽略 CR）必須是「前一版」或「本版」，否則整支中止、不改任何東西（可重複執行）。
DO $guard$
DECLARE v text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_item_category_save(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('08003a7415ffb2ffc3a53b02eaca2da1', '29da7e0577f5a1e38e30dba636b66ab8') THEN RAISE EXCEPTION 'ga_ws_item_category_save 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_item_needs_card(text,numeric,boolean,numeric)');
  IF v IS NULL OR v NOT IN ('367aaf329df1905d34ac99f62e42684b', '74923865c8ca05828dde025cfbcb0a9c') THEN RAISE EXCEPTION 'ga_item_needs_card 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_item_mgmt_guard()');
  IF v IS NULL OR v NOT IN ('52b9eae9d5b498e96bb8395e1f05eb4f', '0bc50345d32add4ae9d49fdf4233271a') THEN RAISE EXCEPTION 'ga_item_mgmt_guard 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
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
SELECT 'ga_b2:ga_ws_item_category_save(uuid,jsonb,timestamp with time zone)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_item_category_save(uuid,jsonb,timestamp with time zone)') AND md5(replace(p.prosrc, E'\r', '')) IN ('08003a7415ffb2ffc3a53b02eaca2da1')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_item_needs_card(text,numeric,boolean,numeric)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_item_needs_card(text,numeric,boolean,numeric)') AND md5(replace(p.prosrc, E'\r', '')) IN ('367aaf329df1905d34ac99f62e42684b')
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_b2:ga_item_mgmt_guard()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_item_mgmt_guard()') AND md5(replace(p.prosrc, E'\r', '')) IN ('52b9eae9d5b498e96bb8395e1f05eb4f')
ON CONFLICT (name) DO NOTHING;

-- ===================================================================== 1. 品類必填旗標（品牌、型號、序號、保固）
ALTER TABLE public.ga_item_categories ADD COLUMN IF NOT EXISTS requires_brand boolean NOT NULL DEFAULT false;
ALTER TABLE public.ga_item_categories ADD COLUMN IF NOT EXISTS requires_model boolean NOT NULL DEFAULT false;
ALTER TABLE public.ga_item_categories ADD COLUMN IF NOT EXISTS requires_serial_number boolean NOT NULL DEFAULT false;
ALTER TABLE public.ga_item_categories ADD COLUMN IF NOT EXISTS requires_warranty boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.ga_item_categories.requires_brand IS '此品類的設備卡必須有品牌（品號或卡填其一）';
COMMENT ON COLUMN public.ga_item_categories.requires_model IS '此品類的設備卡必須有型號（品號或卡填其一）';
COMMENT ON COLUMN public.ga_item_categories.requires_serial_number IS '此品類的設備卡必須有序號（庫存中 IN_STOCK 的卡可先不填，離開倉庫前要補）';
COMMENT ON COLUMN public.ga_item_categories.requires_warranty IS '此品類的品號必須填預設保固月數（品號層檢查）';

-- ===================================================================== 2. 管理分類 07 設施與 4 個品類
INSERT INTO public.ga_item_mgmt_categories (code, name, sort_order) VALUES ('07', '設施', 7) ON CONFLICT (code) DO NOTHING;
INSERT INTO public.ga_item_categories (mgmt_code, code, name, default_asset_class_code, default_useful_life_years, is_info_storage, label_spec, sort_order)
VALUES ('07', 'SIGN', '招牌', '51', 3, false, 'BIG', 1),
       ('07', 'AIRC', '冷氣空調', '31', 3, false, 'BIG', 2),
       ('07', 'CNTR', '櫃台貨架', '51', 3, false, 'BIG', 3),
       ('07', 'RENO', '裝潢工程', '21', 3, false, 'BIG', 4)
ON CONFLICT (code) DO NOTHING;

-- ===================================================================== 3. 卡號流水表（品類＋取得日期）
CREATE TABLE IF NOT EXISTS public.ga_card_no_seq (
  item_category_id uuid NOT NULL REFERENCES public.ga_item_categories(id),
  acquired_on      date NOT NULL,
  last_value       integer NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_category_id, acquired_on)
);
COMMENT ON TABLE public.ga_card_no_seq IS '設備卡號流水：品類英文 4 碼 + 取得日期 YYYYMMDD + 流水 3 碼（同品類同日最多 999）。只由 ga_next_card_no 寫入';
ALTER TABLE public.ga_card_no_seq ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_card_no_seq FROM PUBLIC, anon, authenticated;

-- ===================================================================== 4. 品號：預設保固月數、貼標位置說明與範例圖
ALTER TABLE public.ga_parts ADD COLUMN IF NOT EXISTS default_warranty_months integer;
ALTER TABLE public.ga_parts ADD COLUMN IF NOT EXISTS label_position_note text;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_parts_default_warranty_months_range' AND conrelid = 'public.ga_parts'::regclass) THEN
    ALTER TABLE public.ga_parts ADD CONSTRAINT ga_parts_default_warranty_months_range CHECK (default_warranty_months IS NULL OR (default_warranty_months >= 0 AND default_warranty_months <= 120));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_parts_label_position_note_len' AND conrelid = 'public.ga_parts'::regclass) THEN
    ALTER TABLE public.ga_parts ADD CONSTRAINT ga_parts_label_position_note_len CHECK (label_position_note IS NULL OR char_length(label_position_note) <= 200);
  END IF;
END $c$;
COMMENT ON COLUMN public.ga_parts.default_warranty_months IS '預設保固月數（建卡時帶入；品類勾必填保固時必填，品號層檢查）';
COMMENT ON COLUMN public.ga_parts.label_position_note IS '貼標位置說明（最多 200 字），店長貼標待辦會顯示';

CREATE TABLE IF NOT EXISTS public.ga_part_label_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  part_id uuid NOT NULL REFERENCES public.ga_parts(id),
  storage_bucket text NOT NULL DEFAULT 'general-affairs-attachments' CHECK (storage_bucket = 'general-affairs-attachments'),
  storage_path text NOT NULL CHECK (storage_path !~ '(^|/)\.\.(/|$)' AND storage_path !~ '^/' AND storage_path !~ '\\'),
  file_name text NOT NULL,
  content_type text NOT NULL CHECK (content_type LIKE 'image/%'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520),
  uploaded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
-- 一個品號只有一張有效範例圖
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_part_label_image_active ON public.ga_part_label_images (part_id) WHERE deleted_at IS NULL;
ALTER TABLE public.ga_part_label_images ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ga_part_label_images_read ON public.ga_part_label_images;
CREATE POLICY ga_part_label_images_read ON public.ga_part_label_images FOR SELECT USING (
  public.current_user_has_permission('general_affairs.item_master.view') OR public.current_user_has_permission('general_affairs.item_master.manage')
);
REVOKE ALL ON public.ga_part_label_images FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_part_label_images TO authenticated;

-- ===================================================================== 5. 設備狀態新增「庫存中」IN_STOCK、事件類型新增 CARD_CREATED／CARD_ISSUED、設備分類欄位放寬可空
ALTER TABLE public.ga_equipment DROP CONSTRAINT IF EXISTS ga_equipment_status_check;
ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_status_check CHECK (status = ANY (ARRAY['ACTIVE'::text, 'TEMPORARILY_STOPPED'::text, 'SPARE'::text, 'RETIRED'::text, 'SCRAPPED'::text, 'IN_STOCK'::text]));
ALTER TABLE public.ga_asset_events DROP CONSTRAINT IF EXISTS ga_asset_events_event_type_check;
ALTER TABLE public.ga_asset_events ADD CONSTRAINT ga_asset_events_event_type_check CHECK (event_type = ANY (ARRAY['TRANSFER_REQUESTED'::text, 'TRANSFER_HANDED_OVER'::text, 'STORE_TRANSFER'::text, 'PLACE_TRANSFER'::text, 'TRANSFER_CANCELLED'::text, 'STORE_CORRECTION'::text, 'QR_RESTORED'::text, 'CARD_CREATED'::text, 'CARD_ISSUED'::text]));
ALTER TABLE public.ga_equipment ALTER COLUMN category_id DROP NOT NULL;
COMMENT ON COLUMN public.ga_equipment.category_id IS '舊設備分類（已淘汰、非必填；品類由 part_id -> ga_parts.item_category_id 決定，第二批最後一支遷移刪除）';

CREATE OR REPLACE FUNCTION public.ga_ws_item_category_save(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_cur ga_item_categories%ROWTYPE;
  v_new ga_item_categories%ROWTYPE;
  v_has boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.item_master.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有品類主檔管理權限'); END IF;
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '資料格式錯誤'); END IF;
  IF p_id IS NULL THEN
    v_new.mgmt_code := p_payload ->> 'mgmt_code';
    v_new.code := upper(btrim(COALESCE(p_payload ->> 'code', '')));
    v_new.name := btrim(COALESCE(p_payload ->> 'name', ''));
    v_new.label_spec := COALESCE(p_payload ->> 'label_spec', 'NONE');
    v_new.default_asset_class_code := NULLIF(p_payload ->> 'default_asset_class_code', '');
    v_new.default_useful_life_years := NULLIF(p_payload ->> 'default_useful_life_years', '')::numeric;
    v_new.is_info_storage := COALESCE((p_payload ->> 'is_info_storage')::boolean, false);
    v_new.is_active := COALESCE((p_payload ->> 'is_active')::boolean, true);
    v_new.sort_order := COALESCE((p_payload ->> 'sort_order')::integer, 0);
    v_new.notes := NULLIF(btrim(COALESCE(p_payload ->> 'notes', '')), '');
    v_new.requires_brand := COALESCE((p_payload ->> 'requires_brand')::boolean, false);
    v_new.requires_model := COALESCE((p_payload ->> 'requires_model')::boolean, false);
    v_new.requires_serial_number := COALESCE((p_payload ->> 'requires_serial_number')::boolean, false);
    v_new.requires_warranty := COALESCE((p_payload ->> 'requires_warranty')::boolean, false);
    IF v_new.code !~ '^[A-Z]{4}$' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'CODE_FORMAT', 'error', '品類英文碼必須是 4 個英文字母'); END IF;
    IF v_new.name = '' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入品類名稱'); END IF;
    IF NOT EXISTS (SELECT 1 FROM ga_item_mgmt_categories WHERE code = v_new.mgmt_code) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇管理分類'); END IF;
    IF EXISTS (SELECT 1 FROM ga_item_categories WHERE code = v_new.code) THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CODE_DUPLICATE', 'error', '這個品類英文碼已被使用'); END IF;
    INSERT INTO ga_item_categories (mgmt_code, code, name, default_asset_class_code, default_useful_life_years, is_info_storage, label_spec, is_active, sort_order, notes,
                                    requires_brand, requires_model, requires_serial_number, requires_warranty, created_by, updated_by)
    VALUES (v_new.mgmt_code, v_new.code, v_new.name, v_new.default_asset_class_code, v_new.default_useful_life_years, v_new.is_info_storage, v_new.label_spec,
            v_new.is_active, v_new.sort_order, v_new.notes, v_new.requires_brand, v_new.requires_model, v_new.requires_serial_number, v_new.requires_warranty, v_uid, v_uid) RETURNING * INTO v_cur;
    RETURN jsonb_build_object('ok', true, 'status', 201, 'data', to_jsonb(v_cur));
  END IF;
  SELECT * INTO v_cur FROM ga_item_categories WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到品類'); END IF;
  IF p_expected_updated_at IS NOT NULL AND v_cur.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這個品類已被其他人修改，請重新載入後再儲存');
  END IF;
  v_new := v_cur;
  IF p_payload ? 'mgmt_code' THEN v_new.mgmt_code := p_payload ->> 'mgmt_code'; END IF;
  IF p_payload ? 'code' THEN v_new.code := upper(btrim(COALESCE(p_payload ->> 'code', ''))); END IF;
  IF p_payload ? 'name' THEN v_new.name := btrim(COALESCE(p_payload ->> 'name', '')); END IF;
  IF p_payload ? 'label_spec' THEN v_new.label_spec := p_payload ->> 'label_spec'; END IF;
  IF p_payload ? 'default_asset_class_code' THEN v_new.default_asset_class_code := NULLIF(p_payload ->> 'default_asset_class_code', ''); END IF;
  IF p_payload ? 'default_useful_life_years' THEN v_new.default_useful_life_years := NULLIF(p_payload ->> 'default_useful_life_years', '')::numeric; END IF;
  IF p_payload ? 'is_info_storage' THEN v_new.is_info_storage := (p_payload ->> 'is_info_storage')::boolean; END IF;
  IF p_payload ? 'is_active' THEN v_new.is_active := (p_payload ->> 'is_active')::boolean; END IF;
  IF p_payload ? 'sort_order' THEN v_new.sort_order := (p_payload ->> 'sort_order')::integer; END IF;
  IF p_payload ? 'notes' THEN v_new.notes := NULLIF(btrim(COALESCE(p_payload ->> 'notes', '')), ''); END IF;
  IF p_payload ? 'requires_brand' THEN v_new.requires_brand := COALESCE((p_payload ->> 'requires_brand')::boolean, false); END IF;
  IF p_payload ? 'requires_model' THEN v_new.requires_model := COALESCE((p_payload ->> 'requires_model')::boolean, false); END IF;
  IF p_payload ? 'requires_serial_number' THEN v_new.requires_serial_number := COALESCE((p_payload ->> 'requires_serial_number')::boolean, false); END IF;
  IF p_payload ? 'requires_warranty' THEN v_new.requires_warranty := COALESCE((p_payload ->> 'requires_warranty')::boolean, false); END IF;
  IF v_new.code !~ '^[A-Z]{4}$' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'CODE_FORMAT', 'error', '品類英文碼必須是 4 個英文字母'); END IF;
  IF v_new.name = '' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入品類名稱'); END IF;
  IF (v_new.code IS DISTINCT FROM v_cur.code OR v_new.mgmt_code IS DISTINCT FROM v_cur.mgmt_code) AND ga_item_category_is_locked(p_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CODE_LOCKED', 'error', '這個品類已被品號使用，英文碼與管理分類不能再修改，只能改名稱或停用');
  END IF;
  IF v_new.code IS DISTINCT FROM v_cur.code AND EXISTS (SELECT 1 FROM ga_item_categories WHERE code = v_new.code AND id <> p_id) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CODE_DUPLICATE', 'error', '這個品類英文碼已被使用');
  END IF;
  BEGIN
    UPDATE ga_item_categories SET mgmt_code = v_new.mgmt_code, code = v_new.code, name = v_new.name, label_spec = v_new.label_spec,
      default_asset_class_code = v_new.default_asset_class_code, default_useful_life_years = v_new.default_useful_life_years,
      is_info_storage = v_new.is_info_storage, is_active = v_new.is_active, sort_order = v_new.sort_order, notes = v_new.notes,
      requires_brand = v_new.requires_brand, requires_model = v_new.requires_model, requires_serial_number = v_new.requires_serial_number, requires_warranty = v_new.requires_warranty
    WHERE id = p_id RETURNING * INTO v_cur;
  EXCEPTION WHEN check_violation OR foreign_key_violation THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '欄位內容不正確（標籤規格、資產分類碼或耐用年數）');
  END;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', to_jsonb(v_cur));
END $function$;

CREATE OR REPLACE FUNCTION public.ga_item_needs_card(p_mgmt_code text, p_price_gross numeric, p_is_info_storage boolean, p_control_threshold numeric)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN p_mgmt_code IN ('01', '02', '06', '07') THEN true
              WHEN p_mgmt_code IN ('03', '04', '05') THEN COALESCE(p_is_info_storage, false) OR COALESCE(p_price_gross, 0) >= p_control_threshold
              ELSE false END
$function$;

CREATE OR REPLACE FUNCTION public.ga_item_mgmt_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '管理分類是固定的 7 筆，不能刪除'; END IF;
  IF NEW.code IS DISTINCT FROM OLD.code THEN RAISE EXCEPTION '管理分類的代碼不能修改'; END IF;
  NEW.name := btrim(NEW.name);
  NEW.updated_at := now();
  NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.ga_next_card_no(p_item_category_id uuid, p_acquired_on date DEFAULT NULL::date)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_code text;
  v_date date := COALESCE(p_acquired_on, (now() AT TIME ZONE 'Asia/Taipei')::date);
  v_prefix text;
  v_existing_max integer := 0;
  v_next integer;
BEGIN
  SELECT code INTO v_code FROM ga_item_categories WHERE id = p_item_category_id;
  IF v_code IS NULL THEN RAISE EXCEPTION 'CARD_NO_CATEGORY: 找不到品類，無法產生設備卡號'; END IF;
  IF v_date < DATE '1900-01-01' OR v_date > DATE '2099-12-31' THEN RAISE EXCEPTION 'CARD_NO_DATE: 取得日期必須在 1900 到 2099 年之間，無法產生設備卡號'; END IF;
  v_prefix := v_code || to_char(v_date, 'YYYYMMDD');
  -- 同一品類同一天取號互斥（交易鎖，提交後釋放）。
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_card:' || v_prefix, 0));
  -- 掃現有最大流水（含已刪除的卡，避免重用舊卡號）。
  SELECT COALESCE(MAX(right(asset_code, 3)::integer), 0) INTO v_existing_max FROM ga_equipment WHERE asset_code ~ ('^' || v_prefix || '[0-9]{3}$');
  INSERT INTO ga_card_no_seq (item_category_id, acquired_on, last_value) VALUES (p_item_category_id, v_date, v_existing_max + 1)
  ON CONFLICT (item_category_id, acquired_on) DO UPDATE SET last_value = GREATEST(ga_card_no_seq.last_value + 1, v_existing_max + 1), updated_at = now()
  RETURNING last_value INTO v_next;
  IF v_next > 999 THEN
    RAISE EXCEPTION 'CARD_NO_LIMIT: 品類「%」在 % 這一天的設備卡號已用完（同一品類同一個取得日期最多 999 張）', v_code, to_char(v_date, 'YYYY-MM-DD');
  END IF;
  RETURN v_prefix || lpad(v_next::text, 3, '0');
END
$function$;

CREATE OR REPLACE FUNCTION public.ga_part_needs_card(p_part_id uuid, p_price_gross numeric DEFAULT NULL::numeric)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT ga_item_needs_card(c.mgmt_code, p_price_gross, c.is_info_storage)
                     FROM ga_parts p JOIN ga_item_categories c ON c.id = p.item_category_id WHERE p.id = p_part_id), false)
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_part_label_note_set(p_id uuid, p_note text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_cur timestamptz;
  v_note text := NULLIF(regexp_replace(COALESCE(p_note, ''), '^[[:space:]　]+|[[:space:]　]+$', '', 'g'), '');
  v_row record;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.item_master.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有商品主檔管理權限');
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '貼標位置說明最多 200 字');
  END IF;
  SELECT updated_at INTO v_cur FROM ga_parts WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
  IF v_cur IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到品號'); END IF;
  IF p_expected_updated_at IS NOT NULL AND v_cur IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這筆資料已被其他人修改，請重新載入後再儲存');
  END IF;
  UPDATE ga_parts SET label_position_note = v_note, updated_by = v_uid WHERE id = p_id;
  SELECT id, label_position_note, updated_at INTO v_row FROM ga_parts WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', v_row.id, 'label_position_note', v_row.label_position_note, 'updated_at', v_row.updated_at));
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'status', 409, 'error', SQLERRM);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_part_label_image_set(p_id uuid, p_path text, p_file_name text, p_content_type text, p_size_bytes bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_exists boolean;
  v_new uuid;
  v_prefix text := 'parts/' || p_id::text || '/label-position/';
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.item_master.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有商品主檔管理權限');
  END IF;
  IF p_path IS NULL OR left(p_path, length(v_prefix)) <> v_prefix THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '範例圖路徑不正確');
  END IF;
  IF COALESCE(p_content_type, '') NOT LIKE 'image/%' THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '貼標位置範例圖只收圖片');
  END IF;
  SELECT true INTO v_exists FROM ga_parts WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
  IF v_exists IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到品號'); END IF;
  UPDATE ga_part_label_images SET deleted_at = now(), deleted_by = v_uid WHERE part_id = p_id AND deleted_at IS NULL;
  INSERT INTO ga_part_label_images (part_id, storage_path, file_name, content_type, size_bytes, uploaded_by)
  VALUES (p_id, p_path, COALESCE(NULLIF(btrim(p_file_name), ''), 'photo'), p_content_type, p_size_bytes, v_uid)
  RETURNING id INTO v_new;
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_new, 'part_id', p_id));
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'status', 400, 'error', SQLERRM);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_part_label_image_clear(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_n integer;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.item_master.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有商品主檔管理權限');
  END IF;
  UPDATE ga_part_label_images SET deleted_at = now(), deleted_by = v_uid WHERE part_id = p_id AND deleted_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('part_id', p_id, 'removed', v_n));
END;
$function$;


REVOKE ALL ON FUNCTION public.ga_next_card_no(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_next_card_no(uuid, date) TO service_role;
REVOKE ALL ON FUNCTION public.ga_part_needs_card(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_part_needs_card(uuid, numeric) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ga_ws_part_label_note_set(uuid, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_part_label_note_set(uuid, text, timestamptz) TO authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_part_label_image_set(uuid, text, text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_part_label_image_set(uuid, text, text, text, bigint) TO authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_part_label_image_clear(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_part_label_image_clear(uuid) TO authenticated;

COMMIT;
