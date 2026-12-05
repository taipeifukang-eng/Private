-- 還原 99_ga_item_master_foundation.sql（正式區版；DEV 對應 supabase/workspace-dev/20261204100000_ga_item_master_foundation.rollback.sql）。
-- 會刪除新表與新欄位（含其中資料）、權限碼 11 個（role_permissions 隨 FK 連帶刪除）、三個門檻設定，並把兩個被改過的函式換回原樣。
-- 安全守衛：若已有 store_id 為空的設備（總部／倉庫設備），不能把 store_id 改回必填，會中止；請先處理那些設備。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_equipment WHERE store_id IS NULL) THEN
    RAISE EXCEPTION '還原中止：還有 store_id 為空的設備（總部或倉庫設備），請先處理（刪除或指定門市）再還原';
  END IF;
END $$;

-- 函式換回原樣
DO $$
DECLARE v_def text;
BEGIN
  v_def := pg_get_functiondef('public.ga_validate_equipment()'::regprocedure);
  IF position('IF NEW.store_id IS NOT NULL AND NOT ga_is_store_active(NEW.store_id) THEN' IN v_def) > 0 THEN
    EXECUTE replace(v_def, 'IF NEW.store_id IS NOT NULL AND NOT ga_is_store_active(NEW.store_id) THEN', 'IF NOT ga_is_store_active(NEW.store_id) THEN');
  END IF;
  v_def := pg_get_functiondef('public.ga_ws_update_part_guarded(uuid,jsonb,timestamptz)'::regprocedure);
  IF position('''equipment_template_id'',''item_category_id'',''legacy_part_code''' IN v_def) > 0 THEN
    EXECUTE replace(v_def, '''image_path'',''equipment_template_id'',''item_category_id'',''legacy_part_code'']', '''image_path'',''equipment_template_id'']');
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_ga_asset_transfers_hq_unsupported ON public.ga_asset_transfers;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_orders_hq_unsupported ON public.ga_equipment_scrap_orders;
DROP FUNCTION IF EXISTS public.ga_hq_equipment_unsupported();
DROP TRIGGER IF EXISTS trg_ga_equipment_property_guard ON public.ga_equipment;
DROP FUNCTION IF EXISTS public.ga_equipment_property_guard();
DROP VIEW IF EXISTS public.ga_equipment_custody_v;

DROP FUNCTION IF EXISTS public.ga_ws_item_mgmt_category_rename(text, text, timestamptz);
DROP FUNCTION IF EXISTS public.ga_ws_item_category_save(uuid, jsonb, timestamptz);
DROP FUNCTION IF EXISTS public.ga_ws_assign_part_code(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_ws_property_change_judgement(uuid, text, text, boolean, timestamptz);
DROP FUNCTION IF EXISTS public.ga_ws_registration_confirm(uuid[]);
DROP FUNCTION IF EXISTS public.ga_ws_equipment_install(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.ga_assign_equipment_property(uuid, text, uuid, integer, numeric, numeric, text, text);

-- 權限碼（role_permissions 連帶刪除）與門檻設定
DELETE FROM public.permissions WHERE code IN (
  'general_affairs.item_master.view', 'general_affairs.item_master.manage', 'general_affairs.property.view', 'general_affairs.property.manage',
  'general_affairs.stocktake.view', 'general_affairs.stocktake.manage', 'general_affairs.stocktake.count', 'general_affairs.stocktake.approve',
  'general_affairs.handover.manage', 'general_affairs.handover.sign', 'general_affairs.custody.view');
DELETE FROM public.ga_workflow_settings WHERE key IN ('property_ledger_threshold', 'property_control_threshold', 'property_ledger_min_life_years');

-- ga_equipment：約束、索引、欄位
ALTER TABLE public.ga_equipment DROP CONSTRAINT IF EXISTS ga_equipment_placement_check;
ALTER TABLE public.ga_equipment ALTER COLUMN store_id SET NOT NULL;
DROP INDEX IF EXISTS public.uq_ga_equipment_property_no_active;
DROP INDEX IF EXISTS public.idx_ga_equipment_part;
DROP INDEX IF EXISTS public.idx_ga_equipment_inventory_location;
DROP INDEX IF EXISTS public.idx_ga_equipment_use_department;
DROP INDEX IF EXISTS public.idx_ga_equipment_installed_in;
DROP INDEX IF EXISTS public.idx_ga_equipment_registration;
DROP INDEX IF EXISTS public.idx_ga_equipment_legacy_property_no;
ALTER TABLE public.ga_equipment
  DROP CONSTRAINT IF EXISTS ga_equipment_property_type_check, DROP CONSTRAINT IF EXISTS ga_equipment_property_no_format,
  DROP CONSTRAINT IF EXISTS ga_equipment_registration_status_check, DROP CONSTRAINT IF EXISTS ga_equipment_acquisition_nonnegative,
  DROP CONSTRAINT IF EXISTS ga_equipment_not_installed_in_self;
ALTER TABLE public.ga_equipment
  DROP COLUMN IF EXISTS installed_in_equipment_id, DROP COLUMN IF EXISTS inventory_location_id, DROP COLUMN IF EXISTS custodian_employee_id,
  DROP COLUMN IF EXISTS use_department_id, DROP COLUMN IF EXISTS registration_confirmed_by, DROP COLUMN IF EXISTS registration_confirmed_at,
  DROP COLUMN IF EXISTS registration_status, DROP COLUMN IF EXISTS legacy_property_no, DROP COLUMN IF EXISTS useful_life_years,
  DROP COLUMN IF EXISTS acquisition_amount_net, DROP COLUMN IF EXISTS acquisition_amount_gross, DROP COLUMN IF EXISTS property_batch_id,
  DROP COLUMN IF EXISTS property_sub, DROP COLUMN IF EXISTS property_serial, DROP COLUMN IF EXISTS asset_class_code,
  DROP COLUMN IF EXISTS property_no, DROP COLUMN IF EXISTS property_type, DROP COLUMN IF EXISTS part_id;

DROP TABLE IF EXISTS public.ga_property_events;
DROP TABLE IF EXISTS public.ga_property_batches;
DROP TABLE IF EXISTS public.ga_property_serials;
DROP FUNCTION IF EXISTS public.ga_property_events_immutable();
DROP FUNCTION IF EXISTS public.ga_next_property_no(text, uuid, text, text, integer);
DROP FUNCTION IF EXISTS public.ga_property_no_format(text, text, integer, integer);
DROP FUNCTION IF EXISTS public.ga_po_item_gross_unit_price_base(uuid);
DROP FUNCTION IF EXISTS public.ga_item_needs_card(text, numeric, boolean);
DROP FUNCTION IF EXISTS public.ga_item_needs_card(text, numeric, boolean, numeric);
DROP FUNCTION IF EXISTS public.ga_property_judge(numeric, numeric, boolean);
DROP FUNCTION IF EXISTS public.ga_property_judge(numeric, numeric, boolean, numeric, numeric, numeric);

-- 品號
DROP FUNCTION IF EXISTS public.ga_assign_part_code(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_next_part_code(uuid);
DROP INDEX IF EXISTS public.idx_ga_parts_item_category;
DROP INDEX IF EXISTS public.idx_ga_parts_legacy_code;
ALTER TABLE public.ga_parts DROP COLUMN IF EXISTS part_code_assigned_at, DROP COLUMN IF EXISTS legacy_part_code, DROP COLUMN IF EXISTS item_category_id;
DROP TABLE IF EXISTS public.ga_item_part_seq;
DROP TRIGGER IF EXISTS trg_ga_item_category_guard ON public.ga_item_categories;
DROP TRIGGER IF EXISTS trg_ga_item_mgmt_guard ON public.ga_item_mgmt_categories;
DROP TABLE IF EXISTS public.ga_item_categories;
DROP TABLE IF EXISTS public.ga_item_mgmt_categories;
DROP TABLE IF EXISTS public.ga_asset_classes;
DROP FUNCTION IF EXISTS public.ga_item_category_guard();
DROP FUNCTION IF EXISTS public.ga_item_mgmt_guard();
DROP FUNCTION IF EXISTS public.ga_item_category_is_locked(uuid);
DROP FUNCTION IF EXISTS public.ga_part_code_is_new(text);
DROP FUNCTION IF EXISTS public.ga_item_touch();
COMMIT;
