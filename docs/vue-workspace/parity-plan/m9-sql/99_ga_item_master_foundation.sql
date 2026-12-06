-- M9 正式區補丁 99：總務庶務商品主檔與財產編號 基礎線（DEV 已實跑：supabase/workspace-dev/20261204100000_ga_item_master_foundation.sql；正式區尚未套用，等使用者同意）。規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md（2026-12-04 定案）。
-- 白話：
--   1. 管理分類（固定 6 筆）、品類（40 筆種子）、資產分類碼（9 筆）、品號序號表與取號函式；ga_parts 加 item_category_id、legacy_part_code、part_code_assigned_at。
--   2. 財產編號：序號表（列帳/列管 x 資產分類碼）、批次表（同批共用流水、子編碼）、產號函式、列帳/列管判斷函式（門槛放 ga_workflow_settings）、事件表。
--   3. ga_equipment 新欄位（財產編號、取得金額、耐用年數、使用單位、保管人、庫存位置、安裝於…）；store_id 放寬可空（總部與倉庫設備），用 CHECK 保證一定有「放在哪裡」。
--   4. 權限碼 11 個（規格第 8 節）與 DEV 管理員角色授權。
-- 不動：ga_equipment.asset_code 的產生規則、ga_asset_code_sequences、ga_next_equipment_asset_code、ga_ws_po_receive、ga_ws_po_dispatch。
-- 只對 ga_validate_equipment 加一個條件分支（store_id 為空時略過門市啟用檢查），對 ga_ws_update_part_guarded 白名單加兩個新欄位；兩者都用「讀現行定義再替換字串」，找不到預期字串就中止。
-- 可重複執行。還原：99_ga_item_master_foundation.rollback.sql。驗證（唯讀）：99_ga_item_master_foundation.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 前置守衛：缺任何一個依賴就中止，不改任何東西（正式區要先有組織單位、員工主檔、庫存位置、轉移單、報廢單、採購單與料件）。
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organization_units','store_employees','store_managers','ga_inventory_locations','ga_asset_transfers','ga_equipment_scrap_orders',
                           'ga_purchase_order_items','ga_parts','ga_workflow_settings','permissions','role_permissions','roles'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN RAISE EXCEPTION '前置檢查失敗：正式區缺少資料表 %，請先套用前面的補丁', t; END IF;
  END LOOP;
  IF to_regprocedure('public.ga_wf_num(text,numeric)') IS NULL OR to_regprocedure('public.ga_ws_actor_name(uuid)') IS NULL
     OR to_regprocedure('public.ga_validate_equipment()') IS NULL OR to_regprocedure('public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：正式區缺少必要函式（ga_wf_num、ga_ws_actor_name、ga_validate_equipment、ga_ws_update_part_guarded）';
  END IF;
END $$;

-- ===================================================================== 1. 管理分類／資產分類碼／品類
CREATE TABLE IF NOT EXISTS public.ga_item_mgmt_categories (
  code        text PRIMARY KEY CHECK (code ~ '^[0-9]{2}$'),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  sort_order  integer NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
COMMENT ON TABLE public.ga_item_mgmt_categories IS '管理分類（固定 6 筆，總務可改名稱，不可改碼、不可刪）';

INSERT INTO public.ga_item_mgmt_categories (code, name, sort_order) VALUES
  ('01', '列管設備', 1), ('02', '耐用器具', 2), ('03', '一般用品', 3), ('04', '配件材料', 4), ('05', '活動物資', 5), ('06', '權限與印信', 6)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.ga_asset_classes (
  code        text PRIMARY KEY CHECK (code ~ '^[0-9]{2}$'),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  sort_order  integer NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true
);
COMMENT ON TABLE public.ga_asset_classes IS '資產分類碼（附件一）：財產編號第 5～6 碼';

INSERT INTO public.ga_asset_classes (code, name, sort_order) VALUES
  ('11', '土地', 1), ('21', '房屋及建物', 2), ('31', '機器設備', 3), ('41', '運輸設備', 4), ('51', '生財器具', 5),
  ('61', '辦公設備', 6), ('71', '資訊設備', 7), ('81', '租賃資產', 8), ('91', '軟體及資訊系統', 9)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.ga_item_categories (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mgmt_code                   text NOT NULL REFERENCES public.ga_item_mgmt_categories(code),
  code                        text NOT NULL CHECK (code ~ '^[A-Z]{4}$'),
  name                        text NOT NULL CHECK (btrim(name) <> ''),
  default_asset_class_code    text REFERENCES public.ga_asset_classes(code),
  default_useful_life_years   numeric(4,1) CHECK (default_useful_life_years IS NULL OR default_useful_life_years >= 0),
  is_info_storage             boolean NOT NULL DEFAULT false,
  label_spec                  text NOT NULL DEFAULT 'NONE' CHECK (label_spec IN ('BIG', 'SMALL', 'NONE')),
  is_active                   boolean NOT NULL DEFAULT true,
  sort_order                  integer NOT NULL DEFAULT 0,
  notes                       text,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  created_by                  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  updated_by                  uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
COMMENT ON TABLE public.ga_item_categories IS '品類（總務維護）。code 為品號第 3～6 碼；被品號用過（ga_parts.item_category_id 或序號表有資料）就鎖住 code 與 mgmt_code。label_spec：BIG=40x100mm、SMALL=約 25x15mm 只印 QR+設備卡號、NONE=不貼標';
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_item_categories_code ON public.ga_item_categories (code);
CREATE INDEX IF NOT EXISTS idx_ga_item_categories_mgmt ON public.ga_item_categories (mgmt_code, sort_order, code);

-- 40 筆種子（code, 名稱, 管理分類, 資產分類碼, 資訊儲存）；標籤規格：01 BIG、02 與 06 SMALL、03/04/05 NONE；耐用年數預設：01 為 3，其餘留空。
INSERT INTO public.ga_item_categories (mgmt_code, code, name, default_asset_class_code, default_useful_life_years, is_info_storage, label_spec, sort_order)
SELECT s.mgmt, s.code, s.name, NULLIF(s.cls, ''), CASE WHEN s.mgmt = '01' THEN 3 END, s.info,
       CASE WHEN s.mgmt = '01' THEN 'BIG' WHEN s.mgmt IN ('02', '06') THEN 'SMALL' ELSE 'NONE' END, s.ord
FROM (VALUES
  ('01','COMP','電腦主機','71',false,1), ('01','MONI','螢幕','71',false,2), ('01','PHON','公務手機','71',false,3), ('01','PRNT','印表機','71',false,4),
  ('01','REFR','冰箱','51',false,5), ('01','POSM','收銀機','51',false,6), ('01','HDDX','外接硬碟','71',true,7), ('01','NASS','NAS 儲存設備','71',true,8),
  ('01','USBD','隨身碟','71',true,9), ('01','MOUS','滑鼠','71',false,10), ('01','KEYB','鍵盤','71',false,11), ('01','KMSE','鍵盤滑鼠組','71',false,12),
  ('02','STAP','釘書機','61',false,1), ('02','SCIS','剪刀','61',false,2), ('02','TRAY','藥盤','51',false,3), ('02','SPON','藥匙','51',false,4),
  ('02','BOXS','收納盒','61',false,5), ('02','BINS','垃圾桶','61',false,6),
  ('03','PAPR','紙','',false,1), ('03','PENS','筆','',false,2), ('03','CLIP','迴紋針','',false,3), ('03','TAPE','膠帶','',false,4),
  ('03','CLNR','清潔劑','',false,5), ('03','BAGS','垃圾袋','',false,6),
  ('04','LANC','網路線','',false,1), ('04','HDMI','HDMI 線','',false,2), ('04','TELC','電話線','',false,3), ('04','EXTC','延長線','',false,4), ('04','ADPT','轉接頭','',false,5),
  ('05','FLAG','關東旗','',false,1), ('05','BANR','布條','',false,2), ('05','PROP','活動道具','',false,3), ('05','ARCH','拱門','51',false,4), ('05','DECO','裝飾用品','',false,5),
  ('06','ACCD','門禁卡','',false,1), ('06','MAGK','磁扣','',false,2), ('06','KEYS','鑰匙','',false,3), ('06','SECD','保全卡','',false,4),
  ('06','PSTP','藥師章','',false,5), ('06','RSTP','收發章','',false,6)
) AS s(mgmt, code, name, cls, info, ord)
ON CONFLICT (code) DO NOTHING;

-- 品號序號（每個品類一列，last_value = 已用到的規格流水）。
CREATE TABLE IF NOT EXISTS public.ga_item_part_seq (
  item_category_id uuid PRIMARY KEY REFERENCES public.ga_item_categories(id),
  last_value       integer NOT NULL DEFAULT 0 CHECK (last_value BETWEEN 0 AND 999),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ga_parts ADD COLUMN IF NOT EXISTS item_category_id uuid REFERENCES public.ga_item_categories(id);
ALTER TABLE public.ga_parts ADD COLUMN IF NOT EXISTS legacy_part_code text;
ALTER TABLE public.ga_parts ADD COLUMN IF NOT EXISTS part_code_assigned_at timestamptz;
COMMENT ON COLUMN public.ga_parts.item_category_id IS '品類；指定後 part_code 為新品號（管理分類2碼+品類4碼+流水3碼）';
COMMENT ON COLUMN public.ga_parts.legacy_part_code IS '改號前的舊料件編號（ga_assign_part_code 會保存）';
CREATE INDEX IF NOT EXISTS idx_ga_parts_item_category ON public.ga_parts (item_category_id) WHERE item_category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_parts_legacy_code ON public.ga_parts (upper(legacy_part_code)) WHERE legacy_part_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ga_item_touch() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $fn$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  RETURN NEW;
END $fn$;

-- 品號是否新格式：2 碼管理分類 + 4 碼英文 + 3 碼流水。
CREATE OR REPLACE FUNCTION public.ga_part_code_is_new(p_code text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $fn$ SELECT COALESCE(p_code ~ '^[0-9]{2}[A-Z]{4}[0-9]{3}$', false) $fn$;

CREATE OR REPLACE FUNCTION public.ga_item_category_is_locked(p_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
  SELECT EXISTS (SELECT 1 FROM ga_parts WHERE item_category_id = p_id)
      OR EXISTS (SELECT 1 FROM ga_item_part_seq WHERE item_category_id = p_id AND last_value > 0)
$fn$;

CREATE OR REPLACE FUNCTION public.ga_item_category_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF ga_item_category_is_locked(OLD.id) THEN
      RAISE EXCEPTION 'ITEM_CATEGORY_LOCKED: 品類「%」已被品號使用，不能刪除，只能停用', OLD.code;
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.code IS DISTINCT FROM OLD.code OR NEW.mgmt_code IS DISTINCT FROM OLD.mgmt_code) AND ga_item_category_is_locked(OLD.id) THEN
    RAISE EXCEPTION 'ITEM_CATEGORY_LOCKED: 品類「%」已被品號使用，英文碼與管理分類不能再修改', OLD.code;
  END IF;
  NEW.name := btrim(NEW.name);
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ga_item_category_guard ON public.ga_item_categories;
CREATE TRIGGER trg_ga_item_category_guard BEFORE UPDATE OR DELETE ON public.ga_item_categories FOR EACH ROW EXECUTE FUNCTION public.ga_item_category_guard();
DROP TRIGGER IF EXISTS trg_ga_item_category_touch ON public.ga_item_categories;
CREATE TRIGGER trg_ga_item_category_touch BEFORE UPDATE ON public.ga_item_categories FOR EACH ROW EXECUTE FUNCTION public.ga_item_touch();

CREATE OR REPLACE FUNCTION public.ga_item_mgmt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '管理分類是固定的 6 筆，不能刪除'; END IF;
  IF NEW.code IS DISTINCT FROM OLD.code THEN RAISE EXCEPTION '管理分類的代碼不能修改'; END IF;
  NEW.name := btrim(NEW.name);
  NEW.updated_at := now();
  NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ga_item_mgmt_guard ON public.ga_item_mgmt_categories;
CREATE TRIGGER trg_ga_item_mgmt_guard BEFORE UPDATE OR DELETE ON public.ga_item_mgmt_categories FOR EACH ROW EXECUTE FUNCTION public.ga_item_mgmt_guard();

-- 取下一個品號（只取號，不寫料件）：管理分類碼 + 品類碼 + 流水 3 碼。已存在的同品類新格式品號也納入（避免序號表被重置後撞號）。
CREATE OR REPLACE FUNCTION public.ga_next_part_code(p_item_category_id uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_cat ga_item_categories%ROWTYPE;
  v_prefix text;
  v_max integer;
  v_next integer;
BEGIN
  SELECT * INTO v_cat FROM ga_item_categories WHERE id = p_item_category_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_CATEGORY_NOT_FOUND: 找不到品類'; END IF;
  v_prefix := v_cat.mgmt_code || v_cat.code;
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_part_code:' || p_item_category_id::text, 0));
  SELECT COALESCE(max(substring(part_code from 7 for 3)::integer), 0) INTO v_max
  FROM ga_parts WHERE part_code ~ ('^' || v_prefix || '[0-9]{3}$');
  INSERT INTO ga_item_part_seq (item_category_id, last_value) VALUES (p_item_category_id, v_max + 1)
  ON CONFLICT (item_category_id) DO UPDATE SET last_value = GREATEST(ga_item_part_seq.last_value + 1, v_max + 1), updated_at = now()
  RETURNING last_value INTO v_next;
  IF v_next > 999 THEN RAISE EXCEPTION 'PART_SEQ_EXHAUSTED: 品類「%」的品號流水已達上限 999', v_cat.code; END IF;
  RETURN v_prefix || lpad(v_next::text, 3, '0');
END $fn$;

-- 指定品類並（重新）給號：舊的非新格式 part_code 存到 legacy_part_code；已經是新品號的料件不能再改號。回傳新品號。
CREATE OR REPLACE FUNCTION public.ga_assign_part_code(p_part_id uuid, p_item_category_id uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_part ga_parts%ROWTYPE;
  v_cat ga_item_categories%ROWTYPE;
  v_new text;
BEGIN
  SELECT * INTO v_part FROM ga_parts WHERE id = p_part_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PART_NOT_FOUND: 找不到料件'; END IF;
  SELECT * INTO v_cat FROM ga_item_categories WHERE id = p_item_category_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_CATEGORY_NOT_FOUND: 找不到品類'; END IF;
  IF NOT v_cat.is_active THEN RAISE EXCEPTION 'ITEM_CATEGORY_INACTIVE: 品類「%」已停用', v_cat.code; END IF;
  IF ga_part_code_is_new(v_part.part_code) AND v_part.item_category_id IS NOT NULL THEN
    IF v_part.item_category_id = p_item_category_id THEN RETURN v_part.part_code; END IF;
    RAISE EXCEPTION 'PART_CODE_ALREADY_ASSIGNED: 這個料件已有新品號 %，品號產生後不能改品類', v_part.part_code;
  END IF;
  v_new := ga_next_part_code(p_item_category_id);
  UPDATE ga_parts SET
    legacy_part_code = COALESCE(legacy_part_code, CASE WHEN part_code IS NOT NULL AND NOT ga_part_code_is_new(part_code) THEN part_code END),
    part_code = v_new, item_category_id = p_item_category_id, part_code_assigned_at = now()
  WHERE id = p_part_id;
  RETURN v_new;
END $fn$;

-- ===================================================================== 2. 列帳／列管判斷（門檻放 ga_workflow_settings）
INSERT INTO public.ga_workflow_settings (key, value_num) VALUES
  ('property_ledger_threshold', 80000), ('property_control_threshold', 20000), ('property_ledger_min_life_years', 2)
ON CONFLICT (key) DO NOTHING;

-- 純規則（與 TS judgeProperty 等價）：含稅單價 >= 列帳門檻且耐用 >= 最低年數 → LEDGER；>= 列管門檻（含高價但耐用不足）→ CONTROL；資訊儲存設備至少 CONTROL；其餘 NONE。
CREATE OR REPLACE FUNCTION public.ga_property_judge(p_price_gross numeric, p_useful_life_years numeric, p_is_info_storage boolean,
                                                    p_ledger_threshold numeric, p_control_threshold numeric, p_min_life_years numeric)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT CASE
    WHEN COALESCE(p_price_gross, 0) >= p_ledger_threshold AND COALESCE(p_useful_life_years, 0) >= p_min_life_years THEN 'LEDGER'
    WHEN COALESCE(p_price_gross, 0) >= p_control_threshold OR COALESCE(p_price_gross, 0) >= p_ledger_threshold THEN 'CONTROL'
    WHEN COALESCE(p_is_info_storage, false) THEN 'CONTROL'
    ELSE 'NONE' END
$fn$;

CREATE OR REPLACE FUNCTION public.ga_property_judge(p_price_gross numeric, p_useful_life_years numeric, p_is_info_storage boolean)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT ga_property_judge(p_price_gross, p_useful_life_years, p_is_info_storage,
    ga_wf_num('property_ledger_threshold', 80000), ga_wf_num('property_control_threshold', 20000), ga_wf_num('property_ledger_min_life_years', 2))
$fn$;

-- 建卡規則（與 TS needsEquipmentCard 等價）：01、02、06 每件都建卡；03、04、05 含稅單價 >= 列管門檻或品類為資訊儲存才建卡。
CREATE OR REPLACE FUNCTION public.ga_item_needs_card(p_mgmt_code text, p_price_gross numeric, p_is_info_storage boolean, p_control_threshold numeric)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT CASE WHEN p_mgmt_code IN ('01', '02', '06') THEN true
              WHEN p_mgmt_code IN ('03', '04', '05') THEN COALESCE(p_is_info_storage, false) OR COALESCE(p_price_gross, 0) >= p_control_threshold
              ELSE false END
$fn$;
CREATE OR REPLACE FUNCTION public.ga_item_needs_card(p_mgmt_code text, p_price_gross numeric, p_is_info_storage boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT ga_item_needs_card(p_mgmt_code, p_price_gross, p_is_info_storage, ga_wf_num('property_control_threshold', 20000))
$fn$;

-- 採購品項換算成「每一基本單位的含稅單價」（unit_price_gross 是每採購單位；沒有含稅價時用未稅價 x (1 + po_tax_rate)）。不含運費與 adjustments 分攤。
CREATE OR REPLACE FUNCTION public.ga_po_item_gross_unit_price_base(p_po_item_id uuid) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
  SELECT COALESCE(i.unit_price_gross, i.unit_price * (1 + ga_wf_num('po_tax_rate', 0.05))) * i.quantity / NULLIF(i.quantity_base, 0)
  FROM ga_purchase_order_items i WHERE i.id = p_po_item_id
$fn$;

-- ===================================================================== 3. 財產編號：序號、批次、事件
CREATE TABLE IF NOT EXISTS public.ga_property_serials (
  property_type    text NOT NULL CHECK (property_type IN ('LEDGER', 'CONTROL')),
  asset_class_code text NOT NULL REFERENCES public.ga_asset_classes(code),
  last_value       integer NOT NULL DEFAULT 0 CHECK (last_value BETWEEN 0 AND 99999),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_type, asset_class_code)
);
CREATE TABLE IF NOT EXISTS public.ga_property_batches (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_key_type   text NOT NULL CHECK (batch_key_type IN ('PO_ITEM', 'OPENING', 'SINGLE')),
  batch_key        uuid NOT NULL,
  property_type    text NOT NULL CHECK (property_type IN ('LEDGER', 'CONTROL')),
  asset_class_code text NOT NULL REFERENCES public.ga_asset_classes(code),
  property_serial  integer NOT NULL CHECK (property_serial BETWEEN 1 AND 99999),
  batch_qty        integer NOT NULL CHECK (batch_qty >= 1),
  sub_used         integer NOT NULL DEFAULT 0 CHECK (sub_used BETWEEN 0 AND 999),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_key_type, batch_key, property_type, asset_class_code)
);
COMMENT ON TABLE public.ga_property_batches IS '財產編號批次：同批共用流水；batch_qty>=2 時每件加子編碼 001..；批次鍵 PO_ITEM=ga_purchase_order_items.id、OPENING=期初建檔匯入列/批次 id、SINGLE=單件（改判斷補號等）';
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_property_batches_serial ON public.ga_property_batches (property_type, asset_class_code, property_serial);

CREATE TABLE IF NOT EXISTS public.ga_property_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id       uuid NOT NULL REFERENCES public.ga_equipment(id),
  event_type         text NOT NULL CHECK (event_type IN ('JUDGEMENT_CHANGED', 'PROPERTY_NO_VOIDED', 'PROPERTY_NO_ISSUED', 'INSTALL_CHANGED', 'REGISTRATION_CONFIRMED')),
  from_value         text,
  to_value           text,
  voided_property_no text,
  new_property_no    text,
  reason             text,
  payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id           uuid,
  actor_name         text,
  created_at         timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.ga_property_events IS '財產事件（不可修改、不可刪除）：改判斷（原判斷、新判斷、原因、操作人、時間）、舊號作廢、補號、安裝位置變更、建檔確認';
CREATE INDEX IF NOT EXISTS idx_ga_property_events_equipment ON public.ga_property_events (equipment_id, created_at DESC);
CREATE OR REPLACE FUNCTION public.ga_property_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN RAISE EXCEPTION '財產事件紀錄不可修改或刪除' USING ERRCODE = 'GA046'; END $fn$;
DROP TRIGGER IF EXISTS trg_ga_property_events_immutable ON public.ga_property_events;
CREATE TRIGGER trg_ga_property_events_immutable BEFORE UPDATE OR DELETE ON public.ga_property_events FOR EACH ROW EXECUTE FUNCTION public.ga_property_events_immutable();

-- 組字（與 TS formatPropertyNo 等價）：FKR + 列帳 1／列管 8 + 資產分類碼 2 碼 + 流水 5 碼 [+ 子編碼 3 碼]。
CREATE OR REPLACE FUNCTION public.ga_property_no_format(p_type text, p_class text, p_serial integer, p_sub integer DEFAULT NULL)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $fn$
BEGIN
  IF p_type NOT IN ('LEDGER', 'CONTROL') THEN RAISE EXCEPTION '財產類別只能是 LEDGER 或 CONTROL'; END IF;
  IF p_class !~ '^[0-9]{2}$' THEN RAISE EXCEPTION '資產分類碼必須是 2 位數字'; END IF;
  IF p_serial IS NULL OR p_serial < 1 OR p_serial > 99999 THEN RAISE EXCEPTION '財產流水碼必須是 1 到 99999'; END IF;
  IF p_sub IS NOT NULL AND (p_sub < 1 OR p_sub > 999) THEN RAISE EXCEPTION '子編碼必須是 1 到 999'; END IF;
  RETURN 'FKR' || CASE p_type WHEN 'LEDGER' THEN '1' ELSE '8' END || p_class || lpad(p_serial::text, 5, '0') || COALESCE(lpad(p_sub::text, 3, '0'), '');
END $fn$;

-- 產號：同一批次鍵（+類別+分類碼）共用流水；批次數量 >= 2 時每次取號子編碼 +1；數量 1 的批次不加子編碼。
-- 超出宣告數量（>=2 的批次）仍允許到 999，不卡住驗收；數量 1 的批次重複取號會報 BATCH_QTY_EXCEEDED。
CREATE OR REPLACE FUNCTION public.ga_next_property_no(p_batch_key_type text, p_batch_key uuid, p_property_type text, p_asset_class_code text, p_batch_qty integer)
RETURNS TABLE (property_no text, property_serial integer, property_sub integer, property_batch_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_b ga_property_batches%ROWTYPE;
  v_serial integer;
  v_sub integer;
BEGIN
  IF p_property_type NOT IN ('LEDGER', 'CONTROL') THEN RAISE EXCEPTION '財產類別只能是 LEDGER 或 CONTROL'; END IF;
  IF p_asset_class_code IS NULL OR NOT EXISTS (SELECT 1 FROM ga_asset_classes WHERE code = p_asset_class_code) THEN
    RAISE EXCEPTION 'ASSET_CLASS_REQUIRED: 需要財產編號但沒有有效的資產分類碼，請先選擇資產分類碼';
  END IF;
  IF p_batch_key IS NULL OR p_batch_key_type NOT IN ('PO_ITEM', 'OPENING', 'SINGLE') THEN RAISE EXCEPTION '批次鍵錯誤'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ga_property_batch:' || p_batch_key_type || p_batch_key::text || p_property_type || p_asset_class_code, 0));
  SELECT * INTO v_b FROM ga_property_batches b
   WHERE b.batch_key_type = p_batch_key_type AND b.batch_key = p_batch_key AND b.property_type = p_property_type AND b.asset_class_code = p_asset_class_code FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO ga_property_serials AS s (property_type, asset_class_code, last_value) VALUES (p_property_type, p_asset_class_code, 1)
    ON CONFLICT (property_type, asset_class_code) DO UPDATE SET last_value = s.last_value + 1, updated_at = now()
    RETURNING s.last_value INTO v_serial;
    IF v_serial > 99999 THEN RAISE EXCEPTION '財產流水碼已達上限 99999'; END IF;
    INSERT INTO ga_property_batches (batch_key_type, batch_key, property_type, asset_class_code, property_serial, batch_qty)
    VALUES (p_batch_key_type, p_batch_key, p_property_type, p_asset_class_code, v_serial, GREATEST(COALESCE(p_batch_qty, 1), 1))
    RETURNING * INTO v_b;
  END IF;
  IF v_b.batch_qty >= 2 THEN
    v_sub := v_b.sub_used + 1;
    IF v_sub > 999 THEN RAISE EXCEPTION '同批子編碼已達上限 999'; END IF;
    UPDATE ga_property_batches SET sub_used = v_sub WHERE id = v_b.id;
  ELSE
    IF v_b.sub_used >= 1 THEN RAISE EXCEPTION 'BATCH_QTY_EXCEEDED: 這一批只有 1 件，已經產生過財產編號'; END IF;
    UPDATE ga_property_batches SET sub_used = 1 WHERE id = v_b.id;
    v_sub := NULL;
  END IF;
  RETURN QUERY SELECT ga_property_no_format(p_property_type, p_asset_class_code, v_b.property_serial, v_sub), v_b.property_serial, v_sub, v_b.id;
END $fn$;

-- ===================================================================== 4. ga_equipment 新欄位
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS part_id uuid REFERENCES public.ga_parts(id);
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS property_type text NOT NULL DEFAULT 'NONE';
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS property_no text;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS asset_class_code text REFERENCES public.ga_asset_classes(code);
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS property_serial integer;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS property_sub integer;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS property_batch_id uuid REFERENCES public.ga_property_batches(id);
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS acquisition_amount_gross numeric(14,2);
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS acquisition_amount_net numeric(14,2);
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS useful_life_years numeric(4,1);
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS legacy_property_no text;
-- 既有資料一律視為已確認（加欄位時補 CONFIRMED），之後新建的設備預設 DRAFT，要到「建檔確認清單」勾選確認。
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS registration_status text NOT NULL DEFAULT 'CONFIRMED';
ALTER TABLE public.ga_equipment ALTER COLUMN registration_status SET DEFAULT 'DRAFT';
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS registration_confirmed_at timestamptz;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS registration_confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS use_department_id uuid REFERENCES public.organization_units(id) ON DELETE SET NULL;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS custodian_employee_id uuid REFERENCES public.store_employees(id) ON DELETE SET NULL;
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS inventory_location_id uuid REFERENCES public.ga_inventory_locations(id);
ALTER TABLE public.ga_equipment ADD COLUMN IF NOT EXISTS installed_in_equipment_id uuid REFERENCES public.ga_equipment(id);

COMMENT ON COLUMN public.ga_equipment.property_type IS 'LEDGER 列帳(1)／CONTROL 列管(8)／NONE 不編財產編號';
COMMENT ON COLUMN public.ga_equipment.property_no IS '財產編號 FKR+1/8+分類碼2+流水5[+子編碼3]；產生後不再變更（改判斷需新號時走 ga_ws_property_change_judgement，舊號作廢留事件）';
COMMENT ON COLUMN public.ga_equipment.registration_status IS 'DRAFT 草稿／CONFIRMED 已建檔確認（確認後財產欄位鎖定，只能走異動流程）';
COMMENT ON COLUMN public.ga_equipment.use_department_id IS '使用單位（組織單位 organization_units）；僅總部設備（store_id 為空）使用';
COMMENT ON COLUMN public.ga_equipment.custodian_employee_id IS '保管人（員工主檔 store_employees）；門市設備不逐件存，畫面用 ga_equipment_custody_v 即時顯示現任店長';
COMMENT ON COLUMN public.ga_equipment.inventory_location_id IS '未配發設備所在的庫存位置（例如總部中央倉）；保管人顯示「總務」';
COMMENT ON COLUMN public.ga_equipment.installed_in_equipment_id IS '目前安裝於哪一台設備（加購零件）；換裝只改這欄並寫 ga_property_events';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_property_type_check') THEN
    ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_property_type_check CHECK (property_type IN ('LEDGER', 'CONTROL', 'NONE'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_property_no_format') THEN
    ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_property_no_format CHECK (property_no IS NULL OR property_no ~ '^FKR[18][0-9]{2}[0-9]{5}([0-9]{3})?$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_registration_status_check') THEN
    ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_registration_status_check CHECK (registration_status IN ('DRAFT', 'CONFIRMED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_acquisition_nonnegative') THEN
    ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_acquisition_nonnegative CHECK (
      (acquisition_amount_gross IS NULL OR acquisition_amount_gross >= 0) AND (acquisition_amount_net IS NULL OR acquisition_amount_net >= 0) AND (useful_life_years IS NULL OR useful_life_years >= 0));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_not_installed_in_self') THEN
    ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_not_installed_in_self CHECK (installed_in_equipment_id IS NULL OR installed_in_equipment_id <> id);
  END IF;
END $$;

-- store_id 放寬：總部與倉庫設備沒有門市。總部沒有 stores 列（查證：DEV 無總部門市列），不另造假門市以免污染所有門市選單。
-- 放在哪裡的規則：門市設備＝store_id，且不可再填使用單位、庫存位置、保管人（保管人即時取現任店長）；非門市設備＝使用單位或庫存位置至少一個。
ALTER TABLE public.ga_equipment ALTER COLUMN store_id DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_placement_check') THEN
    ALTER TABLE public.ga_equipment ADD CONSTRAINT ga_equipment_placement_check CHECK (
      (store_id IS NOT NULL AND use_department_id IS NULL AND inventory_location_id IS NULL AND custodian_employee_id IS NULL)
      OR (store_id IS NULL AND (use_department_id IS NOT NULL OR inventory_location_id IS NOT NULL)));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_equipment_property_no_active ON public.ga_equipment (property_no) WHERE deleted_at IS NULL AND property_no IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_part ON public.ga_equipment (part_id) WHERE part_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_inventory_location ON public.ga_equipment (inventory_location_id) WHERE inventory_location_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_use_department ON public.ga_equipment (use_department_id) WHERE use_department_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_installed_in ON public.ga_equipment (installed_in_equipment_id) WHERE installed_in_equipment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_registration ON public.ga_equipment (registration_status, property_type) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ga_equipment_legacy_property_no ON public.ga_equipment (upper(legacy_property_no)) WHERE legacy_property_no IS NOT NULL;

-- ga_validate_equipment：只加一個條件分支（store_id 為空時略過門市啟用檢查）。其餘（含取號）完全不動。
DO $$
DECLARE v_def text;
BEGIN
  v_def := pg_get_functiondef('public.ga_validate_equipment()'::regprocedure);
  IF position('IF NEW.store_id IS NOT NULL AND NOT ga_is_store_active(NEW.store_id) THEN' IN v_def) > 0 THEN RETURN; END IF;
  IF position('IF NOT ga_is_store_active(NEW.store_id) THEN' IN v_def) = 0 THEN
    RAISE EXCEPTION 'ga_validate_equipment 找不到預期的門市啟用檢查字串，中止（避免改壞）';
  END IF;
  EXECUTE replace(v_def, 'IF NOT ga_is_store_active(NEW.store_id) THEN', 'IF NEW.store_id IS NOT NULL AND NOT ga_is_store_active(NEW.store_id) THEN');
END $$;

-- 財產欄位守衛（新觸發器，不碰舊函式）：財產編號產生後不可變更（除非 app.ga_property_renumber=on，只有改判斷補號函式會開）；
-- 已確認（CONFIRMED）的財產欄位鎖定（除非 app.ga_registration_override=on，留給日後異動流程）。
CREATE OR REPLACE FUNCTION public.ga_equipment_property_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.property_no IS NOT NULL AND NEW.property_no IS DISTINCT FROM OLD.property_no
       AND COALESCE(current_setting('app.ga_property_renumber', true), '') <> 'on' THEN
      RAISE EXCEPTION 'PROPERTY_NO_IMMUTABLE: 財產編號產生後不能變更';
    END IF;
    IF OLD.registration_status = 'CONFIRMED' AND COALESCE(current_setting('app.ga_registration_override', true), '') <> 'on'
       AND (NEW.property_type IS DISTINCT FROM OLD.property_type OR NEW.property_no IS DISTINCT FROM OLD.property_no
            OR NEW.asset_class_code IS DISTINCT FROM OLD.asset_class_code OR NEW.acquisition_amount_gross IS DISTINCT FROM OLD.acquisition_amount_gross
            OR NEW.acquisition_amount_net IS DISTINCT FROM OLD.acquisition_amount_net OR NEW.useful_life_years IS DISTINCT FROM OLD.useful_life_years
            OR NEW.legacy_property_no IS DISTINCT FROM OLD.legacy_property_no OR NEW.registration_status IS DISTINCT FROM OLD.registration_status) THEN
      RAISE EXCEPTION 'REGISTRATION_CONFIRMED: 這件設備的建檔已確認，財產欄位不能直接修改，請改走異動流程';
    END IF;
  END IF;
  IF NEW.installed_in_equipment_id IS NOT NULL AND NEW.installed_in_equipment_id = NEW.id THEN
    RAISE EXCEPTION '設備不能安裝在自己身上';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ga_equipment_property_guard ON public.ga_equipment;
CREATE TRIGGER trg_ga_equipment_property_guard BEFORE INSERT OR UPDATE ON public.ga_equipment FOR EACH ROW EXECUTE FUNCTION public.ga_equipment_property_guard();

-- 總部／倉庫設備（沒有門市）目前不支援轉移單與報廢單（兩張表 from_store_id／store_id 都是必填）：給白話錯誤，不要噴資料庫原文。
CREATE OR REPLACE FUNCTION public.ga_hq_equipment_unsupported() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $fn$
BEGIN
  IF TG_TABLE_NAME = 'ga_asset_transfers' AND NEW.from_store_id IS NULL THEN
    RAISE EXCEPTION 'HQ_EQUIPMENT_UNSUPPORTED: 總部或倉庫的設備目前不能開門市轉移單，請改用人員設備交接或盤點異動';
  ELSIF TG_TABLE_NAME = 'ga_equipment_scrap_orders' AND NEW.store_id IS NULL THEN
    RAISE EXCEPTION 'HQ_EQUIPMENT_UNSUPPORTED: 總部或倉庫的設備目前還不能開報廢單';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS trg_ga_asset_transfers_hq_unsupported ON public.ga_asset_transfers;
CREATE TRIGGER trg_ga_asset_transfers_hq_unsupported BEFORE INSERT ON public.ga_asset_transfers FOR EACH ROW EXECUTE FUNCTION public.ga_hq_equipment_unsupported();
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_orders_hq_unsupported ON public.ga_equipment_scrap_orders;
CREATE TRIGGER trg_ga_equipment_scrap_orders_hq_unsupported BEFORE INSERT ON public.ga_equipment_scrap_orders FOR EACH ROW EXECUTE FUNCTION public.ga_hq_equipment_unsupported();

-- 保管人即時顯示：門市設備＝該店現任店長（store_managers.role_type='store_manager'）；總部設備＝保管員工；未配發（庫存位置）＝總務。
CREATE OR REPLACE VIEW public.ga_equipment_custody_v AS
SELECT e.id AS equipment_id,
       CASE WHEN e.store_id IS NOT NULL THEN 'STORE' WHEN e.use_department_id IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END AS holder_kind,
       e.store_id, e.use_department_id, d.name AS use_department_name, e.inventory_location_id, l.name AS location_name,
       CASE WHEN e.store_id IS NOT NULL THEN 'STORE_MANAGER'
            WHEN e.custodian_employee_id IS NOT NULL THEN 'EMPLOYEE'
            WHEN e.use_department_id IS NULL AND e.inventory_location_id IS NOT NULL THEN 'GENERAL_AFFAIRS'
            ELSE 'UNASSIGNED' END AS custodian_kind,
       CASE WHEN e.store_id IS NOT NULL THEN (SELECT string_agg(COALESCE(NULLIF(btrim(p.full_name), ''), p.email), '、' ORDER BY sm.is_primary DESC, p.full_name)
                                               FROM store_managers sm JOIN profiles p ON p.id = sm.user_id WHERE sm.store_id = e.store_id AND sm.role_type = 'store_manager')
            WHEN e.custodian_employee_id IS NOT NULL THEN (SELECT se.employee_name FROM store_employees se WHERE se.id = e.custodian_employee_id)
            WHEN e.use_department_id IS NULL AND e.inventory_location_id IS NOT NULL THEN '總務'
            END AS custodian_name,
       CASE WHEN e.store_id IS NOT NULL THEN (SELECT array_agg(sm.user_id) FROM store_managers sm WHERE sm.store_id = e.store_id AND sm.role_type = 'store_manager')
            WHEN e.custodian_employee_id IS NOT NULL THEN (SELECT ARRAY[se.user_id] FROM store_employees se WHERE se.id = e.custodian_employee_id AND se.user_id IS NOT NULL)
            END AS custodian_user_ids
FROM public.ga_equipment e
LEFT JOIN public.organization_units d ON d.id = e.use_department_id
LEFT JOIN public.ga_inventory_locations l ON l.id = e.inventory_location_id;
COMMENT ON VIEW public.ga_equipment_custody_v IS '設備放置與保管人（即時算）：holder_kind STORE/DEPARTMENT/WAREHOUSE；custodian_kind STORE_MANAGER/EMPLOYEE/GENERAL_AFFAIRS/UNASSIGNED';
REVOKE ALL ON public.ga_equipment_custody_v FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_equipment_custody_v TO service_role;

-- ===================================================================== 5. 給號：把判斷與取號套到一件設備（建卡路徑 A、期初建檔 B 共用）
-- 冪等：已有財產編號就原樣回傳。需要財產編號但沒有資產分類碼 → 例外 ASSET_CLASS_REQUIRED。內部函式，只有 service_role 可執行。
CREATE OR REPLACE FUNCTION public.ga_assign_equipment_property(
  p_equipment_id uuid, p_batch_key_type text, p_batch_key uuid, p_batch_qty integer,
  p_price_gross numeric DEFAULT NULL, p_useful_life_years numeric DEFAULT NULL, p_asset_class_code text DEFAULT NULL, p_forced_type text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  e ga_equipment%ROWTYPE;
  v_cat ga_item_categories%ROWTYPE;
  v_price numeric;
  v_life numeric;
  v_class text;
  v_type text;
  v_n record;
BEGIN
  SELECT * INTO e FROM ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EQUIPMENT_NOT_FOUND: 找不到設備'; END IF;
  IF e.property_no IS NOT NULL THEN
    RETURN jsonb_build_object('already', true, 'property_type', e.property_type, 'property_no', e.property_no);
  END IF;
  IF e.part_id IS NOT NULL THEN
    SELECT c.* INTO v_cat FROM ga_parts p JOIN ga_item_categories c ON c.id = p.item_category_id WHERE p.id = e.part_id;
  END IF;
  v_price := COALESCE(p_price_gross, e.acquisition_amount_gross);
  v_life := COALESCE(p_useful_life_years, e.useful_life_years, v_cat.default_useful_life_years);
  v_class := COALESCE(NULLIF(p_asset_class_code, ''), e.asset_class_code, v_cat.default_asset_class_code);
  v_type := COALESCE(NULLIF(p_forced_type, ''), ga_property_judge(v_price, v_life, COALESCE(v_cat.is_info_storage, false)));
  IF v_type NOT IN ('LEDGER', 'CONTROL', 'NONE') THEN RAISE EXCEPTION '財產類別錯誤'; END IF;
  IF v_type = 'NONE' THEN
    UPDATE ga_equipment SET property_type = 'NONE', asset_class_code = COALESCE(v_class, asset_class_code), useful_life_years = v_life,
           acquisition_amount_gross = COALESCE(acquisition_amount_gross, v_price) WHERE id = e.id;
    RETURN jsonb_build_object('already', false, 'property_type', 'NONE', 'property_no', NULL);
  END IF;
  IF v_class IS NULL THEN RAISE EXCEPTION 'ASSET_CLASS_REQUIRED: 需要財產編號但沒有資產分類碼，請選擇資產分類碼'; END IF;
  SELECT * INTO v_n FROM ga_next_property_no(p_batch_key_type, p_batch_key, v_type, v_class, p_batch_qty);
  UPDATE ga_equipment SET property_type = v_type, property_no = v_n.property_no, asset_class_code = v_class, property_serial = v_n.property_serial,
         property_sub = v_n.property_sub, property_batch_id = v_n.property_batch_id, useful_life_years = v_life,
         acquisition_amount_gross = COALESCE(acquisition_amount_gross, v_price) WHERE id = e.id;
  INSERT INTO ga_property_events (equipment_id, event_type, to_value, new_property_no, reason, payload)
  VALUES (e.id, 'PROPERTY_NO_ISSUED', v_type, v_n.property_no, '系統產生', jsonb_build_object('batch_key_type', p_batch_key_type, 'batch_key', p_batch_key));
  RETURN jsonb_build_object('already', false, 'property_type', v_type, 'property_no', v_n.property_no, 'property_serial', v_n.property_serial,
                            'property_sub', v_n.property_sub, 'property_batch_id', v_n.property_batch_id);
END $fn$;

-- ===================================================================== 6. 使用者端 RPC（ga_ws_*，用呼叫者的 auth.uid() 驗權限；回 jsonb {ok,status,data|error,code}）
CREATE OR REPLACE FUNCTION public.ga_ws_item_mgmt_category_rename(p_code text, p_name text, p_expected_updated_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE v_uid uuid := auth.uid(); v_cur ga_item_mgmt_categories%ROWTYPE; v_name text := NULLIF(btrim(COALESCE(p_name, '')), '');
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.item_master.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有品類主檔管理權限'); END IF;
  IF v_name IS NULL OR char_length(v_name) > 30 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '管理分類名稱請填 1 到 30 字'); END IF;
  SELECT * INTO v_cur FROM ga_item_mgmt_categories WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到管理分類'); END IF;
  IF p_expected_updated_at IS NOT NULL AND v_cur.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這個管理分類已被其他人修改，請重新載入後再儲存');
  END IF;
  UPDATE ga_item_mgmt_categories SET name = v_name WHERE code = p_code RETURNING * INTO v_cur;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', to_jsonb(v_cur));
END $fn$;

-- 品類新增／修改。p_payload 欄位：mgmt_code, code, name, default_asset_class_code, default_useful_life_years, is_info_storage, label_spec, is_active, sort_order, notes（修改時只處理有帶的欄位）。
CREATE OR REPLACE FUNCTION public.ga_ws_item_category_save(p_id uuid, p_payload jsonb, p_expected_updated_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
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
    IF v_new.code !~ '^[A-Z]{4}$' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'CODE_FORMAT', 'error', '品類英文碼必須是 4 個英文字母'); END IF;
    IF v_new.name = '' THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請輸入品類名稱'); END IF;
    IF NOT EXISTS (SELECT 1 FROM ga_item_mgmt_categories WHERE code = v_new.mgmt_code) THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請選擇管理分類'); END IF;
    IF EXISTS (SELECT 1 FROM ga_item_categories WHERE code = v_new.code) THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CODE_DUPLICATE', 'error', '這個品類英文碼已被使用'); END IF;
    INSERT INTO ga_item_categories (mgmt_code, code, name, default_asset_class_code, default_useful_life_years, is_info_storage, label_spec, is_active, sort_order, notes, created_by, updated_by)
    VALUES (v_new.mgmt_code, v_new.code, v_new.name, v_new.default_asset_class_code, v_new.default_useful_life_years, v_new.is_info_storage, v_new.label_spec,
            v_new.is_active, v_new.sort_order, v_new.notes, v_uid, v_uid) RETURNING * INTO v_cur;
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
      is_info_storage = v_new.is_info_storage, is_active = v_new.is_active, sort_order = v_new.sort_order, notes = v_new.notes
    WHERE id = p_id RETURNING * INTO v_cur;
  EXCEPTION WHEN check_violation OR foreign_key_violation THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '欄位內容不正確（標籤規格、資產分類碼或耐用年數）');
  END;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', to_jsonb(v_cur));
END $fn$;

-- 指定品類並給新品號（舊料件重新給號；舊碼存 legacy_part_code）。需要料件管理或品類主檔管理權限。
CREATE OR REPLACE FUNCTION public.ga_ws_assign_part_code(p_part_id uuid, p_item_category_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE v_uid uuid := auth.uid(); v_code text; v_row jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT (has_permission(v_uid, 'general_affairs.part.manage') OR has_permission(v_uid, 'general_affairs.item_master.manage')) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有料件管理權限');
  END IF;
  BEGIN
    v_code := ga_assign_part_code(p_part_id, p_item_category_id);
  EXCEPTION WHEN raise_exception THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', split_part(SQLERRM, ':', 1), 'error', btrim(substr(SQLERRM, position(':' IN SQLERRM) + 1)));
  END;
  SELECT to_jsonb(p) INTO v_row FROM ga_parts p WHERE p.id = p_part_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('part_code', v_code, 'part', v_row));
END $fn$;

-- 改判斷：原因必填、寫事件。預設只改類別、不改號（已產生的號不因改判斷而變）；
-- p_regenerate=true（僅限尚未建檔確認）：舊號作廢（留事件）並依新類別產生新號；原本沒有號、改成列帳/列管時也會補號。已建檔確認的件一律擋下（走異動流程）。
CREATE OR REPLACE FUNCTION public.ga_ws_property_change_judgement(p_equipment_id uuid, p_new_type text, p_reason text, p_regenerate boolean DEFAULT false, p_expected_updated_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  e ga_equipment%ROWTYPE;
  v_old_no text;
  v_n record;
  v_issue boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有財產管理權限'); END IF;
  IF p_new_type NOT IN ('LEDGER', 'CONTROL', 'NONE') THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '判斷結果只能是列帳、列管或不編號'); END IF;
  IF v_reason IS NULL OR char_length(v_reason) > 200 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '請填寫改判斷原因（200 字內）'); END IF;
  SELECT * INTO e FROM ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到設備'); END IF;
  IF p_expected_updated_at IS NOT NULL AND e.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這件設備已被其他人修改，請重新載入後再儲存');
  END IF;
  IF e.registration_status = 'CONFIRMED' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CONFIRMED_LOCKED', 'error', '這件設備的建檔已確認，不能直接改判斷，請改走異動流程');
  END IF;
  IF e.property_type = p_new_type AND NOT (p_regenerate AND e.property_no IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '判斷結果沒有變');
  END IF;
  v_old_no := e.property_no;
  v_issue := p_new_type <> 'NONE' AND (e.property_no IS NULL OR p_regenerate);
  IF v_issue AND e.asset_class_code IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'ASSET_CLASS_REQUIRED', 'error', '需要財產編號但沒有資產分類碼，請先選擇資產分類碼');
  END IF;
  IF p_regenerate AND v_old_no IS NOT NULL THEN
    PERFORM set_config('app.ga_property_renumber', 'on', true);
    INSERT INTO ga_property_events (equipment_id, event_type, from_value, voided_property_no, reason, actor_id, actor_name)
    VALUES (e.id, 'PROPERTY_NO_VOIDED', e.property_type, v_old_no, v_reason, v_uid, ga_ws_actor_name(v_uid));
    UPDATE ga_equipment SET property_no = NULL, property_serial = NULL, property_sub = NULL, property_batch_id = NULL WHERE id = e.id;
  END IF;
  IF v_issue THEN
    SELECT * INTO v_n FROM ga_next_property_no('SINGLE', e.id, p_new_type, e.asset_class_code, 1);
    UPDATE ga_equipment SET property_type = p_new_type, property_no = v_n.property_no, property_serial = v_n.property_serial,
           property_sub = v_n.property_sub, property_batch_id = v_n.property_batch_id WHERE id = e.id;
    INSERT INTO ga_property_events (equipment_id, event_type, to_value, new_property_no, reason, actor_id, actor_name)
    VALUES (e.id, 'PROPERTY_NO_ISSUED', p_new_type, v_n.property_no, v_reason, v_uid, ga_ws_actor_name(v_uid));
  ELSE
    UPDATE ga_equipment SET property_type = p_new_type WHERE id = e.id;
  END IF;
  INSERT INTO ga_property_events (equipment_id, event_type, from_value, to_value, reason, voided_property_no, new_property_no, actor_id, actor_name)
  VALUES (e.id, 'JUDGEMENT_CHANGED', e.property_type, p_new_type, v_reason, CASE WHEN p_regenerate THEN v_old_no END,
          CASE WHEN v_issue THEN v_n.property_no END, v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', (SELECT to_jsonb(x) FROM (SELECT id, property_type, property_no, asset_class_code, updated_at FROM ga_equipment WHERE id = e.id) x));
END $fn$;

-- 建檔確認：DRAFT -> CONFIRMED（可一次多件）。需要財產編號的件（列帳/列管）一定要已有財產編號才可確認。回 {confirmed, skipped:[{id,reason}]}。
CREATE OR REPLACE FUNCTION public.ga_ws_registration_confirm(p_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  r record;
  v_ok integer := 0;
  v_skip jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.property.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有財產管理權限'); END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 OR cardinality(p_ids) > 500 THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '一次請選 1 到 500 件'); END IF;
  FOR r IN SELECT * FROM ga_equipment WHERE id = ANY (p_ids) AND deleted_at IS NULL ORDER BY id FOR UPDATE LOOP
    IF r.registration_status = 'CONFIRMED' THEN
      v_skip := v_skip || jsonb_build_object('id', r.id, 'reason', '已經確認過');
    ELSIF r.property_type <> 'NONE' AND r.property_no IS NULL THEN
      v_skip := v_skip || jsonb_build_object('id', r.id, 'reason', '需要財產編號但還沒有編號');
    ELSE
      UPDATE ga_equipment SET registration_status = 'CONFIRMED', registration_confirmed_at = now(), registration_confirmed_by = v_uid WHERE id = r.id;
      INSERT INTO ga_property_events (equipment_id, event_type, to_value, actor_id, actor_name) VALUES (r.id, 'REGISTRATION_CONFIRMED', 'CONFIRMED', v_uid, ga_ws_actor_name(v_uid));
      v_ok := v_ok + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('confirmed', v_ok, 'skipped', v_skip));
END $fn$;

-- 換裝：加購零件安裝到哪一台（p_installed_in 為 NULL 表示拆下）。財產編號不變，寫事件。
CREATE OR REPLACE FUNCTION public.ga_ws_equipment_install(p_equipment_id uuid, p_installed_in uuid, p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  e ga_equipment%ROWTYPE;
  v_walk uuid;
  v_depth integer := 0;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment.manage') THEN RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備管理權限'); END IF;
  SELECT * INTO e FROM ga_equipment WHERE id = p_equipment_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到設備'); END IF;
  IF p_installed_in IS NOT NULL THEN
    IF p_installed_in = p_equipment_id THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '設備不能安裝在自己身上'); END IF;
    IF NOT EXISTS (SELECT 1 FROM ga_equipment WHERE id = p_installed_in AND deleted_at IS NULL) THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到要安裝的主機設備'); END IF;
    v_walk := p_installed_in;
    WHILE v_walk IS NOT NULL AND v_depth < 20 LOOP
      IF v_walk = p_equipment_id THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '不能形成循環安裝'); END IF;
      SELECT installed_in_equipment_id INTO v_walk FROM ga_equipment WHERE id = v_walk;
      v_depth := v_depth + 1;
    END LOOP;
  END IF;
  IF e.installed_in_equipment_id IS NOT DISTINCT FROM p_installed_in THEN RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '安裝位置沒有變'); END IF;
  UPDATE ga_equipment SET installed_in_equipment_id = p_installed_in WHERE id = e.id;
  INSERT INTO ga_property_events (equipment_id, event_type, from_value, to_value, reason, actor_id, actor_name)
  VALUES (e.id, 'INSTALL_CHANGED', e.installed_in_equipment_id::text, p_installed_in::text, NULLIF(btrim(COALESCE(p_note, '')), ''), v_uid, ga_ws_actor_name(v_uid));
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', e.id, 'installed_in_equipment_id', p_installed_in));
END $fn$;

-- ga_ws_update_part_guarded（料件更新白名單）：加 item_category_id、legacy_part_code 兩個新欄位。
DO $$
DECLARE v_def text;
BEGIN
  v_def := pg_get_functiondef('public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)'::regprocedure);
  IF position('''equipment_template_id'',''item_category_id'',''legacy_part_code''' IN v_def) > 0 THEN RETURN; END IF;
  IF position('''image_path'',''equipment_template_id'']' IN v_def) = 0 THEN
    RAISE EXCEPTION 'ga_ws_update_part_guarded 找不到預期的白名單字串，中止（避免改壞）';
  END IF;
  EXECUTE replace(v_def, '''image_path'',''equipment_template_id'']', '''image_path'',''equipment_template_id'',''item_category_id'',''legacy_part_code'']');
END $$;

-- ===================================================================== 7. 權限與 RLS
ALTER TABLE public.ga_item_mgmt_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_item_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_asset_classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_item_part_seq ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_property_serials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_property_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ga_property_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_item_mgmt_categories, public.ga_item_categories, public.ga_asset_classes, public.ga_item_part_seq,
              public.ga_property_serials, public.ga_property_batches, public.ga_property_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ga_item_mgmt_categories, public.ga_item_categories, public.ga_asset_classes, public.ga_item_part_seq,
             public.ga_property_serials, public.ga_property_batches, public.ga_property_events TO service_role;
GRANT SELECT ON public.ga_item_mgmt_categories, public.ga_item_categories, public.ga_asset_classes, public.ga_property_events TO authenticated;

DROP POLICY IF EXISTS ga_item_mgmt_categories_read ON public.ga_item_mgmt_categories;
CREATE POLICY ga_item_mgmt_categories_read ON public.ga_item_mgmt_categories FOR SELECT TO authenticated USING (
  current_user_has_permission('general_affairs.item_master.view') OR current_user_has_permission('general_affairs.item_master.manage')
  OR current_user_has_permission('general_affairs.part.view') OR current_user_has_permission('general_affairs.part.manage')
  OR current_user_has_permission('general_affairs.property.view') OR current_user_has_permission('general_affairs.property.manage')
  OR current_user_has_permission('general_affairs.equipment.view') OR current_user_has_permission('general_affairs.equipment.manage'));
DROP POLICY IF EXISTS ga_item_categories_read ON public.ga_item_categories;
CREATE POLICY ga_item_categories_read ON public.ga_item_categories FOR SELECT TO authenticated USING (
  current_user_has_permission('general_affairs.item_master.view') OR current_user_has_permission('general_affairs.item_master.manage')
  OR current_user_has_permission('general_affairs.part.view') OR current_user_has_permission('general_affairs.part.manage')
  OR current_user_has_permission('general_affairs.property.view') OR current_user_has_permission('general_affairs.property.manage')
  OR current_user_has_permission('general_affairs.equipment.view') OR current_user_has_permission('general_affairs.equipment.manage'));
DROP POLICY IF EXISTS ga_asset_classes_read ON public.ga_asset_classes;
CREATE POLICY ga_asset_classes_read ON public.ga_asset_classes FOR SELECT TO authenticated USING (
  current_user_has_permission('general_affairs.item_master.view') OR current_user_has_permission('general_affairs.item_master.manage')
  OR current_user_has_permission('general_affairs.property.view') OR current_user_has_permission('general_affairs.property.manage')
  OR current_user_has_permission('general_affairs.equipment.view') OR current_user_has_permission('general_affairs.equipment.manage'));
DROP POLICY IF EXISTS ga_property_events_read ON public.ga_property_events;
CREATE POLICY ga_property_events_read ON public.ga_property_events FOR SELECT TO authenticated USING (
  current_user_has_permission('general_affairs.property.view') OR current_user_has_permission('general_affairs.property.manage')
  OR current_user_has_permission('general_affairs.equipment.view') OR current_user_has_permission('general_affairs.equipment.manage'));

-- 內部函式只給 service_role；ga_ws_* 給 authenticated（函式內自己驗 has_permission）。
REVOKE ALL ON FUNCTION public.ga_next_part_code(uuid), public.ga_assign_part_code(uuid, uuid), public.ga_next_property_no(text, uuid, text, text, integer),
  public.ga_assign_equipment_property(uuid, text, uuid, integer, numeric, numeric, text, text), public.ga_po_item_gross_unit_price_base(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_next_part_code(uuid), public.ga_assign_part_code(uuid, uuid), public.ga_next_property_no(text, uuid, text, text, integer),
  public.ga_assign_equipment_property(uuid, text, uuid, integer, numeric, numeric, text, text), public.ga_po_item_gross_unit_price_base(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.ga_ws_item_mgmt_category_rename(text, text, timestamptz), public.ga_ws_item_category_save(uuid, jsonb, timestamptz), public.ga_ws_assign_part_code(uuid, uuid),
  public.ga_ws_property_change_judgement(uuid, text, text, boolean, timestamptz), public.ga_ws_registration_confirm(uuid[]), public.ga_ws_equipment_install(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_item_mgmt_category_rename(text, text, timestamptz), public.ga_ws_item_category_save(uuid, jsonb, timestamptz), public.ga_ws_assign_part_code(uuid, uuid),
  public.ga_ws_property_change_judgement(uuid, text, text, boolean, timestamptz), public.ga_ws_registration_confirm(uuid[]), public.ga_ws_equipment_install(uuid, uuid, text) TO authenticated, service_role;

-- 權限碼（規格第 8 節，共 11 個；總務中心入口仍由既有 general_affairs.service_center.access 控制）。
INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('general_affairs', 'item_master', 'general_affairs.item_master.view',   'view',    '可查看商品主檔（管理分類、品類、品號）'),
  ('general_affairs', 'item_master', 'general_affairs.item_master.manage', 'manage',  '可管理商品主檔（管理分類名稱、品類、品號給號）'),
  ('general_affairs', 'property',    'general_affairs.property.view',      'view',    '可查看財產目錄（列帳／列管財產，給會計）'),
  ('general_affairs', 'property',    'general_affairs.property.manage',    'manage',  '可做期初建檔、建檔確認、改列帳／列管判斷'),
  ('general_affairs', 'stocktake',   'general_affairs.stocktake.view',     'view',    '可查看盤點計畫與差異報告'),
  ('general_affairs', 'stocktake',   'general_affairs.stocktake.manage',   'manage',  '可建立盤點計畫、複盤與抽盤、處理差異'),
  ('general_affairs', 'stocktake',   'general_affairs.stocktake.count',    'count',   '可做盤點初盤（手機掃 QR 逐件核對）'),
  ('general_affairs', 'stocktake',   'general_affairs.stocktake.approve',  'approve', '可核准盤點差異結果'),
  ('general_affairs', 'handover',    'general_affairs.handover.manage',    'manage',  '可建立與結案交接單（店長交接單、人員設備交接單、總務暫管清單）'),
  ('general_affairs', 'handover',    'general_affairs.handover.sign',      'sign',    '可點收並簽名店長交接單（交出與接收的店長）'),
  ('general_affairs', 'custody',     'general_affairs.custody.view',       'view',    '可在人員異動與離職畫面查看保管中的設備（人資）')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

-- 管理員角色（roles.code = 'admin'）取得全部新碼。
INSERT INTO public.role_permissions (role_id, permission_id, is_allowed)
SELECT r.id, p.id, true FROM public.roles r CROSS JOIN public.permissions p
WHERE r.code = 'admin' AND p.code IN (
  'general_affairs.item_master.view', 'general_affairs.item_master.manage', 'general_affairs.property.view', 'general_affairs.property.manage',
  'general_affairs.stocktake.view', 'general_affairs.stocktake.manage', 'general_affairs.stocktake.count', 'general_affairs.stocktake.approve',
  'general_affairs.handover.manage', 'general_affairs.handover.sign', 'general_affairs.custody.view')
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_allowed = true;

COMMIT;
