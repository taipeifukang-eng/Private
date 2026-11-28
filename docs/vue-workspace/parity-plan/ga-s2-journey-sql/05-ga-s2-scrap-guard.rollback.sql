-- 05-ga-s2-scrap-guard 的還原（最先撤回）（正式區草稿，與 DEV 檔 20261128140000_ga_s2_scrap_guard.rollback.sql 內容相同，只差註解）：尚未在正式區執行。套用順序與撤回順序見同資料夾 README.md。
-- 還原 20261128140000_ga_s2_scrap_guard.sql：移除五個守門觸發器與函式，回到「可直接改成報廢」的舊行為。報廢單資料不受影響。
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_guard ON public.ga_equipment;
DROP TRIGGER IF EXISTS trg_ga_asset_transfers_scrap_block ON public.ga_asset_transfers;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_block_restore ON public.ga_equipment;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_block_delete ON public.ga_equipment;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_block_store_change ON public.ga_equipment;
DROP FUNCTION IF EXISTS public.ga_equipment_scrap_guard();
DROP FUNCTION IF EXISTS public.ga_scrap_block_store_change();
DROP FUNCTION IF EXISTS public.ga_scrap_block_transfer();
DROP FUNCTION IF EXISTS public.ga_scrap_block_restore();
DROP FUNCTION IF EXISTS public.ga_scrap_block_delete();
