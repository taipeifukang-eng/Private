-- 還原 101_ga_property_register.sql（正式區版；DEV 對應 supabase/workspace-dev/20261204120000_ga_property_register.rollback.sql）。
-- 移除期初建檔匯入函式、草稿修改函式與匯入批次表；預設料件分類「期初建檔設備」只有描述字串與種子相同（代表是本檔建的）且沒被任何料件使用才一併刪除。不還原改判斷函式的批次鍵修正（那是 bug 修正）。
-- 已匯入的設備、料件與財產編號不動（那是資料，不是結構）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.ga_ws_property_opening_import(jsonb, text, text, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_property_register_update(uuid, jsonb, timestamptz);
DROP TABLE IF EXISTS public.ga_property_import_batches;
DELETE FROM public.ga_part_categories c WHERE c.code = 'OPENING-EQUIP' AND c.description = '期初建檔匯入自動建立的料件預設放這個分類，之後可在料件管理改分類' AND NOT EXISTS (SELECT 1 FROM public.ga_parts p WHERE p.category_id = c.id);
COMMIT;
