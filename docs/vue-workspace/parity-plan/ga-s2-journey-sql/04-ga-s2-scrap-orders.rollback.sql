-- 04-ga-s2-scrap-orders 的還原（正式區草稿，與 DEV 檔 20261128130000_ga_s2_scrap_orders.rollback.sql 內容相同，只差註解）：尚未在正式區執行。套用順序與撤回順序見同資料夾 README.md。
-- 還原 20261128130000_ga_s2_scrap_orders.sql。報廢單表內有資料時中止（先確認紀錄已不需要，或先匯出）。守門檔要先撤回（20261128140000 的 rollback）。
DO $$
BEGIN
  IF to_regclass('public.ga_equipment_scrap_orders') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.ga_equipment_scrap_orders) THEN
      RAISE EXCEPTION 'ga_equipment_scrap_orders 已有資料，rollback 中止（先確認報廢單紀錄不再需要）';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_ga_equipment_scrap_guard') THEN
    RAISE EXCEPTION '守門觸發器仍存在，請先執行 20261128140000_ga_s2_scrap_guard.rollback.sql';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.ga_ws_scrap_action(uuid, text, timestamptz, text, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_scrap_remove_photo(uuid);
DROP FUNCTION IF EXISTS public.ga_ws_scrap_add_photos(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_scrap_save(uuid, jsonb, timestamptz);
DROP FUNCTION IF EXISTS public.ga_ws_scrap_candidates(text, uuid, integer);
DROP FUNCTION IF EXISTS public.ga_scrap_equipment_problem(uuid, uuid);
DROP FUNCTION IF EXISTS public.ga_scrap_event(uuid, text, text, text, uuid, text, jsonb);
DROP TABLE IF EXISTS public.ga_equipment_scrap_events;
DROP TABLE IF EXISTS public.ga_equipment_scrap_photos;
DROP TABLE IF EXISTS public.ga_equipment_scrap_orders;
DROP FUNCTION IF EXISTS public.ga_scrap_events_immutable();
DROP FUNCTION IF EXISTS public.ga_scrap_touch();
DROP SEQUENCE IF EXISTS public.ga_equipment_scrap_no_seq;
DELETE FROM public.permissions WHERE code = 'general_affairs.equipment_scrap.approve'
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id WHERE p.code = 'general_affairs.equipment_scrap.approve');
NOTIFY pgrst, 'reload schema';
