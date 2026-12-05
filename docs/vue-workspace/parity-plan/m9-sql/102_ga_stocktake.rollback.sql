-- 還原 102_ga_stocktake.sql：移除盤點函式與資料表（盤點資料會一併刪除；已核准套用到設備與庫存的結果不會被還原）。
-- 若已有進行中的盤點，先確認要不要保留再執行。
BEGIN;
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_transition(uuid, text, text, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_review(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_unit_done(uuid, boolean, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_add_surplus(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_mark(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_stocktake_create(jsonb);
DROP FUNCTION IF EXISTS public.ga_stocktake_summary(uuid);
DROP FUNCTION IF EXISTS public.ga_stocktake_progress(uuid[]);
DROP FUNCTION IF EXISTS public.ga_stocktake_can_count(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_stocktake_err(text, text);
DROP FUNCTION IF EXISTS public.ga_stocktake_default_disposition(text, boolean, text[]);
DROP FUNCTION IF EXISTS public.ga_stocktake_item_tags(public.ga_stocktake_items);
DROP TABLE IF EXISTS public.ga_stocktake_events;
DROP TABLE IF EXISTS public.ga_stocktake_items;
DROP TABLE IF EXISTS public.ga_stocktake_units;
DROP TABLE IF EXISTS public.ga_stocktake_plans;
COMMIT;
