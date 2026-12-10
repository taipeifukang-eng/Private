-- 還原 M8（刪除舊分類、型號範本與卡號流水；DEV 20261207160000_ga_b2_drop_legacy.sql／正式區 118）。
-- 還原 M8（舊欄位、舊表、舊函式與 8 個權限碼）：只重建空的表與欄位、外鍵、索引、觸發器、政策，函式從備份換回（ga_m7m8_function_backups，鍵 ga_b2m8:）。
-- 只還原結構與授權（各角色對 8 個權限碼的勾選依備份表 ga_m7m8_role_permission_backups 補回）；舊表資料（舊分類、型號、相容性、舊卡號流水）不還原。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rbpre$
BEGIN
  IF to_regclass('public.ga_card_no_seq') IS NULL THEN RAISE EXCEPTION '新卡號流水表不存在，不應還原 M8（請先確認狀態），已中止'; END IF;
END $rbpre$;

-- 還原結構（只重建空表與欄位；舊表資料不還原，見檔頭）。
DO $rbt$
BEGIN
  IF to_regclass('public.ga_equipment_categories') IS NULL THEN
    CREATE TABLE public.ga_equipment_categories (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      parent_id uuid,
      name text NOT NULL,
      code text NOT NULL,
      description text,
      icon_key text,
      sort_order integer NOT NULL DEFAULT 10,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      created_by uuid,
      updated_at timestamp with time zone NOT NULL DEFAULT now(),
      updated_by uuid,
      deleted_at timestamp with time zone,
      deleted_by uuid,
      requires_brand boolean NOT NULL DEFAULT false,
      requires_model boolean NOT NULL DEFAULT false,
      requires_serial_number boolean NOT NULL DEFAULT false,
      requires_warranty boolean NOT NULL DEFAULT false,
      default_fields jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE public.ga_part_categories (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      parent_id uuid,
      name text NOT NULL,
      code text NOT NULL,
      description text,
      icon_key text,
      sort_order integer NOT NULL DEFAULT 10,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      created_by uuid,
      updated_at timestamp with time zone NOT NULL DEFAULT now(),
      updated_by uuid,
      deleted_at timestamp with time zone,
      deleted_by uuid,
      spec_schema jsonb NOT NULL DEFAULT '[]'::jsonb,
      default_base_unit text,
      is_recyclable_default boolean NOT NULL DEFAULT false,
      manage_compatibility boolean NOT NULL DEFAULT false
    );
    CREATE TABLE public.ga_equipment_templates (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      category_id uuid NOT NULL,
      name text NOT NULL,
      brand text,
      model text,
      description text,
      specs jsonb NOT NULL DEFAULT '{}'::jsonb,
      default_fields jsonb NOT NULL DEFAULT '{}'::jsonb,
      default_warranty_months integer,
      image_path text,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      created_by uuid,
      updated_at timestamp with time zone NOT NULL DEFAULT now(),
      updated_by uuid,
      deleted_at timestamp with time zone,
      deleted_by uuid,
      deletion_reason text,
      label_position_note text
    );
    CREATE TABLE public.ga_equipment_template_label_images (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      template_id uuid NOT NULL,
      storage_bucket text NOT NULL DEFAULT 'general-affairs-attachments'::text,
      storage_path text NOT NULL,
      file_name text NOT NULL,
      content_type text NOT NULL,
      size_bytes bigint NOT NULL,
      uploaded_by uuid,
      uploaded_at timestamp with time zone NOT NULL DEFAULT now(),
      deleted_at timestamp with time zone,
      deleted_by uuid
    );
    CREATE TABLE public.ga_part_compatibilities (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      part_id uuid NOT NULL,
      compatibility_type text NOT NULL,
      equipment_template_id uuid,
      vendor_name text,
      series_name text,
      brand text,
      model text,
      notes text,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      created_by uuid,
      updated_at timestamp with time zone NOT NULL DEFAULT now(),
      updated_by uuid,
      deleted_at timestamp with time zone,
      deleted_by uuid,
      deletion_reason text
    );
    CREATE TABLE public.ga_asset_code_sequences (
      resource_type text NOT NULL,
      level2_category_code text NOT NULL,
      purchase_date date NOT NULL,
      last_value integer NOT NULL DEFAULT 0,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      updated_at timestamp with time zone NOT NULL DEFAULT now()
    );
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_pkey PRIMARY KEY (id);
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_code_check CHECK (((btrim(code) <> ''::text) AND (code = upper(btrim(code)))));
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_default_fields_object CHECK ((jsonb_typeof(default_fields) = 'object'::text));
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_name_check CHECK ((btrim(name) <> ''::text));
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_pkey PRIMARY KEY (id);
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_code_check CHECK (((btrim(code) <> ''::text) AND (code = upper(btrim(code)))));
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_name_check CHECK ((btrim(name) <> ''::text));
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_spec_schema_array CHECK ((jsonb_typeof(spec_schema) = 'array'::text));
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_pkey PRIMARY KEY (id);
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_default_fields_object CHECK ((jsonb_typeof(default_fields) = 'object'::text));
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_image_path_relative CHECK (((image_path IS NULL) OR ((image_path = btrim(image_path)) AND (image_path !~* '^[a-z][a-z0-9+.-]*:'::text) AND (image_path !~ '\\'::text) AND (image_path !~ '(^|/)\.\.(/|$)'::text) AND (image_path !~ '^/'::text))));
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_label_note_len CHECK (((label_position_note IS NULL) OR (char_length(label_position_note) <= 200)));
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_name_check CHECK ((btrim(name) <> ''::text));
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_specs_object CHECK ((jsonb_typeof(specs) = 'object'::text));
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_warranty_months_nonnegative CHECK (((default_warranty_months IS NULL) OR (default_warranty_months >= 0)));
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_pkey PRIMARY KEY (id);
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_content_type_check CHECK ((content_type ~~ 'image/%'::text));
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_size_bytes_check CHECK (((size_bytes > 0) AND (size_bytes <= 20971520)));
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_storage_bucket_check CHECK ((storage_bucket = 'general-affairs-attachments'::text));
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_storage_path_check CHECK (((storage_path !~ '(^|/)\.\.(/|$)'::text) AND (storage_path !~ '^/'::text) AND (storage_path !~ '\\'::text)));
    ALTER TABLE public.ga_part_compatibilities ADD CONSTRAINT ga_part_compatibilities_pkey PRIMARY KEY (id);
    ALTER TABLE public.ga_part_compatibilities ADD CONSTRAINT ga_part_compatibilities_type_check CHECK ((compatibility_type = ANY (ARRAY['EQUIPMENT_TEMPLATE'::text, 'VENDOR_SERIES'::text, 'BRAND_MODEL'::text])));
    ALTER TABLE public.ga_asset_code_sequences ADD CONSTRAINT ga_asset_code_sequences_pkey PRIMARY KEY (resource_type, level2_category_code, purchase_date);
    ALTER TABLE public.ga_asset_code_sequences ADD CONSTRAINT ga_asset_code_sequences_last_value_check CHECK (((last_value >= 0) AND (last_value <= 999)));
    ALTER TABLE public.ga_asset_code_sequences ADD CONSTRAINT ga_asset_code_sequences_level2_code_check CHECK ((level2_category_code ~ '^[A-Z]{2}[0-9]{2}$'::text));
    ALTER TABLE public.ga_asset_code_sequences ADD CONSTRAINT ga_asset_code_sequences_resource_type_check CHECK ((resource_type = 'EQUIPMENT'::text));
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES ga_equipment_categories(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_categories ADD CONSTRAINT ga_equipment_categories_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES ga_part_categories(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_part_categories ADD CONSTRAINT ga_part_categories_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_category_id_fkey FOREIGN KEY (category_id) REFERENCES ga_equipment_categories(id);
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_template_id_fkey FOREIGN KEY (template_id) REFERENCES ga_equipment_templates(id);
    ALTER TABLE public.ga_equipment_template_label_images ADD CONSTRAINT ga_equipment_template_label_images_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_part_compatibilities ADD CONSTRAINT ga_part_compatibilities_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_part_compatibilities ADD CONSTRAINT ga_part_compatibilities_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES profiles(id) ON DELETE SET NULL;
    ALTER TABLE public.ga_part_compatibilities ADD CONSTRAINT ga_part_compatibilities_equipment_template_id_fkey FOREIGN KEY (equipment_template_id) REFERENCES ga_equipment_templates(id);
    ALTER TABLE public.ga_part_compatibilities ADD CONSTRAINT ga_part_compatibilities_part_id_fkey FOREIGN KEY (part_id) REFERENCES ga_parts(id);
    ALTER TABLE public.ga_part_compatibilities ADD CONSTRAINT ga_part_compatibilities_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_equipment_categories_code_active ON public.ga_equipment_categories USING btree (code) WHERE (deleted_at IS NULL);
    CREATE INDEX IF NOT EXISTS idx_ga_equipment_categories_active_sort ON public.ga_equipment_categories USING btree (is_active, sort_order, name);
    CREATE INDEX IF NOT EXISTS idx_ga_equipment_categories_parent ON public.ga_equipment_categories USING btree (parent_id);
    CREATE INDEX IF NOT EXISTS idx_ga_equipment_categories_deleted ON public.ga_equipment_categories USING btree (deleted_at);
    CREATE INDEX IF NOT EXISTS idx_ga_part_categories_deleted ON public.ga_part_categories USING btree (deleted_at);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_part_categories_code_active ON public.ga_part_categories USING btree (code) WHERE (deleted_at IS NULL);
    CREATE INDEX IF NOT EXISTS idx_ga_part_categories_parent ON public.ga_part_categories USING btree (parent_id);
    CREATE INDEX IF NOT EXISTS idx_ga_part_categories_active_sort ON public.ga_part_categories USING btree (is_active, sort_order, name);
    CREATE INDEX IF NOT EXISTS idx_ga_equipment_templates_search ON public.ga_equipment_templates USING btree (upper(name), upper(COALESCE(brand, ''::text)), upper(COALESCE(model, ''::text)));
    CREATE INDEX IF NOT EXISTS idx_ga_equipment_templates_category ON public.ga_equipment_templates USING btree (category_id);
    CREATE INDEX IF NOT EXISTS idx_ga_equipment_templates_active ON public.ga_equipment_templates USING btree (is_active, deleted_at, name);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_equipment_templates_identity_active ON public.ga_equipment_templates USING btree (category_id, upper(btrim(name)), upper(btrim(COALESCE(brand, ''::text))), upper(btrim(COALESCE(model, ''::text)))) WHERE (deleted_at IS NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_template_label_image_active ON public.ga_equipment_template_label_images USING btree (template_id) WHERE (deleted_at IS NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_part_compat_template_active ON public.ga_part_compatibilities USING btree (part_id, equipment_template_id) WHERE ((deleted_at IS NULL) AND (compatibility_type = 'EQUIPMENT_TEMPLATE'::text));
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_part_compat_vendor_series_active ON public.ga_part_compatibilities USING btree (part_id, upper(btrim(vendor_name)), upper(btrim(COALESCE(series_name, ''::text)))) WHERE ((deleted_at IS NULL) AND (compatibility_type = 'VENDOR_SERIES'::text));
    CREATE INDEX IF NOT EXISTS idx_ga_part_compatibilities_part ON public.ga_part_compatibilities USING btree (part_id) WHERE (deleted_at IS NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_part_compat_brand_model_active ON public.ga_part_compatibilities USING btree (part_id, upper(btrim(brand)), upper(btrim(COALESCE(model, ''::text)))) WHERE ((deleted_at IS NULL) AND (compatibility_type = 'BRAND_MODEL'::text));

    ALTER TABLE public.ga_equipment_categories ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ga_part_categories ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ga_equipment_templates ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ga_equipment_template_label_images ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ga_part_compatibilities ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ga_asset_code_sequences ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.ga_asset_code_sequences FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON public.ga_equipment_template_label_images FROM PUBLIC, anon;
  END IF;
END $rbt$;

-- 舊欄位與外鍵、索引
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS category_id uuid;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS template_id uuid;
ALTER TABLE public.ga_parts ADD COLUMN IF NOT EXISTS category_id uuid;
ALTER TABLE public.ga_parts ADD COLUMN IF NOT EXISTS equipment_template_id uuid;
ALTER TABLE public.ga_purchase_order_items ADD COLUMN IF NOT EXISTS equipment_template_id uuid;
ALTER TABLE public.ga_stock_dispatches ADD COLUMN IF NOT EXISTS equipment_template_id uuid;
DO $rbfk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_category_id_fkey') THEN ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.ga_equipment_categories(id); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_template_id_fkey') THEN ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.ga_equipment_templates(id); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_parts_category_id_fkey') THEN ALTER TABLE public.ga_parts ADD CONSTRAINT ga_parts_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.ga_part_categories(id); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_parts_equipment_template_id_fkey') THEN ALTER TABLE public.ga_parts ADD CONSTRAINT ga_parts_equipment_template_id_fkey FOREIGN KEY (equipment_template_id) REFERENCES public.ga_equipment_templates(id) ON DELETE SET NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_purchase_order_items_equipment_template_id_fkey') THEN ALTER TABLE public.ga_purchase_order_items ADD CONSTRAINT ga_purchase_order_items_equipment_template_id_fkey FOREIGN KEY (equipment_template_id) REFERENCES public.ga_equipment_templates(id); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_stock_dispatches_equipment_template_id_fkey') THEN ALTER TABLE public.ga_stock_dispatches ADD CONSTRAINT ga_stock_dispatches_equipment_template_id_fkey FOREIGN KEY (equipment_template_id) REFERENCES public.ga_equipment_templates(id); END IF;
END $rbfk$;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_category ON public.ga_equipment USING btree (category_id);
CREATE INDEX IF NOT EXISTS idx_ga_equipment_template ON public.ga_equipment USING btree (template_id);
CREATE INDEX IF NOT EXISTS idx_ga_parts_category ON public.ga_parts USING btree (category_id) WHERE (deleted_at IS NULL);
CREATE INDEX IF NOT EXISTS idx_ga_parts_equipment_template ON public.ga_parts USING btree (equipment_template_id) WHERE (equipment_template_id IS NOT NULL);

DO $rb$
DECLARE v text; d text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_table_name(ga_category_kind)');
  IF v IS NULL OR v NOT IN ('350cec3580f168ff8e2e2b35e9e6042a', 'da7312194fa0bed8e5b04094ff551e1c') THEN RAISE EXCEPTION 'ga_category_table_name 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'da7312194fa0bed8e5b04094ff551e1c' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_category_table_name(ga_category_kind)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_category_table_name 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_category_before_write()');
  IF v IS NULL OR v NOT IN ('51047018a50f03e33bb27c3822c9705f', 'a9551562b2e1187d27a7172869262afa') THEN RAISE EXCEPTION 'ga_category_before_write 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'a9551562b2e1187d27a7172869262afa' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_category_before_write()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_category_before_write 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_category_usage(ga_category_kind,uuid)');
  IF v IS NULL OR v NOT IN ('0faf0b1db026fd6251333bc5170539d2', '5bbe0de2a1328e77e5e31c22689d5a9d') THEN RAISE EXCEPTION 'ga_ws_category_usage 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '5bbe0de2a1328e77e5e31c22689d5a9d' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_category_usage(ga_category_kind,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_category_usage 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_set_category_active(ga_category_kind,uuid,boolean,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('2bcf6f96e8e4a5ef493f639b65c9a5ec', '5bbe0de2a1328e77e5e31c22689d5a9d') THEN RAISE EXCEPTION 'ga_ws_set_category_active 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '5bbe0de2a1328e77e5e31c22689d5a9d' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_set_category_active(ga_category_kind,uuid,boolean,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_set_category_active 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_delete_category(ga_category_kind,uuid)');
  IF v IS NULL OR v NOT IN ('62943c9ec39dce63036f71202cdbdcf8', '5bbe0de2a1328e77e5e31c22689d5a9d') THEN RAISE EXCEPTION 'ga_ws_delete_category 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '5bbe0de2a1328e77e5e31c22689d5a9d' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_delete_category(ga_category_kind,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_delete_category 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)');
  IF v IS NOT NULL AND v NOT IN ('0ed2ec94f3fe252f2261070ea41a6e42', 'b3134fcad471df475767943e059331eb') THEN RAISE EXCEPTION 'ga_po_make_card（10 參數版）不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'b3134fcad471df475767943e059331eb' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_make_card（10 參數版）的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)');
  IF v IS NOT NULL AND v NOT IN ('0959146ab1ea29e2738635a79d251829', 'd6193e3e331f82c2f6f91363c09e107e') THEN RAISE EXCEPTION 'ga_po_make_card（12 參數版）不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'd6193e3e331f82c2f6f91363c09e107e' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_make_card（12 參數版）的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_dev_cleanup_m7m8_purchasing(text)');
  IF v IS NULL OR v NOT IN ('ba9120d3f1aa6ee576a5686de890bbf2', '6e3f390557b4f1caa34b2c734934b891') THEN RAISE EXCEPTION 'ga_dev_cleanup_m7m8_purchasing 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '6e3f390557b4f1caa34b2c734934b891' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_dev_cleanup_m7m8_purchasing(text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_dev_cleanup_m7m8_purchasing 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;

-- 舊函式（從備份）
DO $rbd$
DECLARE d text;
BEGIN
  IF to_regprocedure('public.ga_next_equipment_asset_code(uuid,date)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_next_equipment_asset_code(uuid,date)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_next_equipment_asset_code 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_equipment_level2_category_code(uuid)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_equipment_level2_category_code(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_equipment_level2_category_code 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_po_make_equipment(uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid,uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_po_make_equipment 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_validate_equipment_template()') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_validate_equipment_template()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_validate_equipment_template 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_validate_part_compatibility()') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_validate_part_compatibility()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_validate_part_compatibility 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_soft_delete_part_compatibility(uuid,text)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_soft_delete_part_compatibility(uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_soft_delete_part_compatibility 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_is_active_equipment_category(uuid)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_is_active_equipment_category(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_is_active_equipment_category 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_is_active_part_category(uuid)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_is_active_part_category(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_is_active_part_category 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_parts_check_equipment_template()') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_parts_check_equipment_template()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_parts_check_equipment_template 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_save_template 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_ws_delete_template(text,uuid,text)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_delete_template(text,uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_delete_template 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_link_equipment_to_template 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_soft_delete_equipment_template(uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_soft_delete_equipment_template 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_template_label_note_set(uuid,text,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_template_label_note_set 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_template_label_image_set(uuid,text,text,text,bigint)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_template_label_image_set 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
  IF to_regprocedure('public.ga_ws_template_label_image_clear(uuid)') IS NULL THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m8:ga_ws_template_label_image_clear(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_template_label_image_clear 的備份，已中止'; END IF;
    EXECUTE d;
  END IF;
END $rbd$;

-- 舊表的觸發器與政策、品號觸發器
DO $rbp$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ga_equipment_categories'::regclass AND tgname = 'trg_ga_equipment_categories_before_write') THEN CREATE TRIGGER trg_ga_equipment_categories_before_write BEFORE INSERT OR UPDATE ON public.ga_equipment_categories FOR EACH ROW EXECUTE FUNCTION ga_category_before_write(); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ga_part_categories'::regclass AND tgname = 'trg_ga_part_categories_before_write') THEN CREATE TRIGGER trg_ga_part_categories_before_write BEFORE INSERT OR UPDATE ON public.ga_part_categories FOR EACH ROW EXECUTE FUNCTION ga_category_before_write(); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ga_equipment_templates'::regclass AND tgname = 'trg_ga_equipment_templates_before_write') THEN CREATE TRIGGER trg_ga_equipment_templates_before_write BEFORE INSERT OR UPDATE ON public.ga_equipment_templates FOR EACH ROW EXECUTE FUNCTION ga_validate_equipment_template(); END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ga_part_compatibilities'::regclass AND tgname = 'trg_ga_part_compatibilities_before_write') THEN CREATE TRIGGER trg_ga_part_compatibilities_before_write BEFORE INSERT OR UPDATE ON public.ga_part_compatibilities FOR EACH ROW EXECUTE FUNCTION ga_validate_part_compatibility(); END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ga_parts'::regclass AND tgname = 'trg_ga_parts_check_equipment_template') THEN
    CREATE TRIGGER trg_ga_parts_check_equipment_template BEFORE INSERT OR UPDATE OF equipment_template_id ON public.ga_parts FOR EACH ROW EXECUTE FUNCTION ga_parts_check_equipment_template();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_categories' AND policyname = 'ga_equipment_categories_general_read') THEN CREATE POLICY ga_equipment_categories_general_read ON public.ga_equipment_categories FOR SELECT TO authenticated USING (((deleted_at IS NULL) AND (is_active = true) AND ga_category_has_active_path('equipment'::ga_category_kind, id) AND (has_permission(auth.uid(), 'general_affairs.service_center.access'::character varying) OR has_permission(auth.uid(), 'general_affairs.equipment_category.view'::character varying)))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_categories' AND policyname = 'ga_equipment_categories_insert') THEN CREATE POLICY ga_equipment_categories_insert ON public.ga_equipment_categories FOR INSERT TO authenticated WITH CHECK (has_permission(auth.uid(), 'general_affairs.equipment_category.manage'::character varying)); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_categories' AND policyname = 'ga_equipment_categories_manage_read') THEN CREATE POLICY ga_equipment_categories_manage_read ON public.ga_equipment_categories FOR SELECT TO authenticated USING (((deleted_at IS NULL) AND has_permission(auth.uid(), 'general_affairs.equipment_category.manage'::character varying))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_categories' AND policyname = 'ga_equipment_categories_update') THEN CREATE POLICY ga_equipment_categories_update ON public.ga_equipment_categories FOR UPDATE TO authenticated USING (((deleted_at IS NULL) AND has_permission(auth.uid(), 'general_affairs.equipment_category.manage'::character varying))) WITH CHECK (has_permission(auth.uid(), 'general_affairs.equipment_category.manage'::character varying)); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_part_categories' AND policyname = 'ga_part_categories_general_read') THEN CREATE POLICY ga_part_categories_general_read ON public.ga_part_categories FOR SELECT TO authenticated USING (((deleted_at IS NULL) AND (is_active = true) AND ga_category_has_active_path('part'::ga_category_kind, id) AND (has_permission(auth.uid(), 'general_affairs.service_center.access'::character varying) OR has_permission(auth.uid(), 'general_affairs.part_category.view'::character varying)))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_part_categories' AND policyname = 'ga_part_categories_insert') THEN CREATE POLICY ga_part_categories_insert ON public.ga_part_categories FOR INSERT TO authenticated WITH CHECK (has_permission(auth.uid(), 'general_affairs.part_category.manage'::character varying)); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_part_categories' AND policyname = 'ga_part_categories_manage_read') THEN CREATE POLICY ga_part_categories_manage_read ON public.ga_part_categories FOR SELECT TO authenticated USING (((deleted_at IS NULL) AND has_permission(auth.uid(), 'general_affairs.part_category.manage'::character varying))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_part_categories' AND policyname = 'ga_part_categories_update') THEN CREATE POLICY ga_part_categories_update ON public.ga_part_categories FOR UPDATE TO authenticated USING (((deleted_at IS NULL) AND has_permission(auth.uid(), 'general_affairs.part_category.manage'::character varying))) WITH CHECK (has_permission(auth.uid(), 'general_affairs.part_category.manage'::character varying)); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_templates' AND policyname = 'ga_equipment_templates_general_read') THEN CREATE POLICY ga_equipment_templates_general_read ON public.ga_equipment_templates FOR SELECT TO authenticated USING (((deleted_at IS NULL) AND (is_active = true) AND ga_is_active_equipment_category(category_id) AND (current_user_has_permission('general_affairs.equipment_template.view'::character varying) OR current_user_has_permission('general_affairs.equipment_template.manage'::character varying)))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_templates' AND policyname = 'ga_equipment_templates_insert') THEN CREATE POLICY ga_equipment_templates_insert ON public.ga_equipment_templates FOR INSERT TO authenticated WITH CHECK (current_user_has_permission('general_affairs.equipment_template.manage'::character varying)); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_templates' AND policyname = 'ga_equipment_templates_manage_read') THEN CREATE POLICY ga_equipment_templates_manage_read ON public.ga_equipment_templates FOR SELECT TO authenticated USING (((deleted_at IS NULL) AND current_user_has_permission('general_affairs.equipment_template.manage'::character varying))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_templates' AND policyname = 'ga_equipment_templates_update') THEN CREATE POLICY ga_equipment_templates_update ON public.ga_equipment_templates FOR UPDATE TO authenticated USING (((deleted_at IS NULL) AND current_user_has_permission('general_affairs.equipment_template.manage'::character varying))) WITH CHECK (current_user_has_permission('general_affairs.equipment_template.manage'::character varying)); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_equipment_template_label_images' AND policyname = 'ga_template_label_images_read') THEN CREATE POLICY ga_template_label_images_read ON public.ga_equipment_template_label_images FOR SELECT TO public USING ((current_user_has_permission('general_affairs.equipment_template.view'::character varying) OR current_user_has_permission('general_affairs.equipment_template.manage'::character varying))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_part_compatibilities' AND policyname = 'ga_part_compatibilities_insert') THEN CREATE POLICY ga_part_compatibilities_insert ON public.ga_part_compatibilities FOR INSERT TO authenticated WITH CHECK (current_user_has_permission('general_affairs.part.manage'::character varying)); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_part_compatibilities' AND policyname = 'ga_part_compatibilities_read_via_part') THEN CREATE POLICY ga_part_compatibilities_read_via_part ON public.ga_part_compatibilities FOR SELECT TO authenticated USING (((deleted_at IS NULL) AND ga_part_is_visible(part_id))); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ga_part_compatibilities' AND policyname = 'ga_part_compatibilities_update') THEN CREATE POLICY ga_part_compatibilities_update ON public.ga_part_compatibilities FOR UPDATE TO authenticated USING (((deleted_at IS NULL) AND current_user_has_permission('general_affairs.part.manage'::character varying))) WITH CHECK (current_user_has_permission('general_affairs.part.manage'::character varying)); END IF;

END $rbp$;

-- 8 個權限碼與角色勾選（依備份表補回）
INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('general_affairs', 'equipment_category', 'general_affairs.equipment_category.manage', 'manage', '可管理總務設備分類'),
  ('general_affairs', 'equipment_category', 'general_affairs.equipment_category.view', 'view', '可查看總務設備分類'),
  ('general_affairs', 'equipment_template', 'general_affairs.equipment_template.manage', 'manage', '可管理總務設備範本'),
  ('general_affairs', 'equipment_template', 'general_affairs.equipment_template.view', 'view', '可查看總務設備範本'),
  ('general_affairs', 'facility_category', 'general_affairs.facility_category.manage', 'manage', '可管理總務設施分類'),
  ('general_affairs', 'facility_category', 'general_affairs.facility_category.view', 'view', '可查看總務設施分類'),
  ('general_affairs', 'part_category', 'general_affairs.part_category.manage', 'manage', '可管理總務料件分類'),
  ('general_affairs', 'part_category', 'general_affairs.part_category.view', 'view', '可查看總務料件分類')
ON CONFLICT (code) DO NOTHING;

-- 角色授權：依 ga_m7m8_role_permission_backups 補回（沒有備份就略過；已存在的授權不覆蓋）。
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT r.id, p.id, b.is_allowed
  FROM public.ga_m7m8_role_permission_backups b
  JOIN public.roles r ON r.code = b.role_code
  JOIN public.permissions p ON p.code = b.permission_code
 WHERE NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.permission_id = p.id);
COMMIT;
