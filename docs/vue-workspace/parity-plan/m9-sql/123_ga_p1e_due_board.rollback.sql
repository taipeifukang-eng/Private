-- 正式區補丁 123 還原（內容與 DEV 還原檔 20261209100000_ga_p1e_due_board.rollback.sql 相同；只寫未套用）。
-- 還原 20261209100000_ga_p1e_due_board.sql（DEV；正式區對應 123_ga_p1e_due_board.rollback.sql）。
-- 順序：先把「套用過的品類預設耐用年數」還原成套用前的值（只還原目前仍等於當初套用值的品類，不蓋掉之後人工改過的），再刪函式、資料表、索引與權限。
-- 注意：到期提醒的處理狀態、備註與處理紀錄會一併刪除（資料表整個移除），還原後無法找回。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $undo$
BEGIN
  IF to_regclass('public.ga_due_life_default_log') IS NOT NULL THEN
    UPDATE public.ga_item_categories c SET default_useful_life_years = l.old_value, updated_at = now()
      FROM (SELECT DISTINCT ON (category_id) category_id, old_value, new_value FROM public.ga_due_life_default_log ORDER BY category_id, applied_at ASC) l
     WHERE c.id = l.category_id AND c.default_useful_life_years IS NOT DISTINCT FROM (SELECT x.new_value FROM public.ga_due_life_default_log x WHERE x.category_id = l.category_id ORDER BY x.applied_at DESC LIMIT 1);
  END IF;
END $undo$;

DROP FUNCTION IF EXISTS public.ga_ws_due_life_defaults_set(jsonb, boolean);
DROP FUNCTION IF EXISTS public.ga_ws_due_warranty_unset(jsonb, integer, integer);
DROP FUNCTION IF EXISTS public.ga_ws_due_unset(jsonb, integer, integer);
DROP FUNCTION IF EXISTS public.ga_ws_due_equipment_ids(text, uuid);
DROP FUNCTION IF EXISTS public.ga_ws_due_life_for(uuid[]);
DROP FUNCTION IF EXISTS public.ga_ws_due_roster(jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_due_notes(text, uuid, date);
DROP FUNCTION IF EXISTS public.ga_ws_due_note_add(text, uuid, date, text);
DROP FUNCTION IF EXISTS public.ga_ws_due_set_status(jsonb, text, text, text);
DROP FUNCTION IF EXISTS public.ga_ws_due_summary();
DROP FUNCTION IF EXISTS public.ga_ws_due_board(jsonb, integer, integer);
DROP FUNCTION IF EXISTS public.ga_due_warranty_unset();
DROP FUNCTION IF EXISTS public.ga_due_life_unset();
DROP FUNCTION IF EXISTS public.ga_due_items(integer);
DROP FUNCTION IF EXISTS public.ga_due_scope();
DROP FUNCTION IF EXISTS public.ga_due_life_date(date, numeric);
DROP FUNCTION IF EXISTS public.ga_due_eff_life(numeric, numeric);
DROP FUNCTION IF EXISTS public.ga_vd_contract_due_within(text, boolean, date, integer);

DROP TABLE IF EXISTS public.ga_due_reminder_events;
DROP TABLE IF EXISTS public.ga_due_reminder_notes;
DROP TABLE IF EXISTS public.ga_due_reminder_states;
DROP TABLE IF EXISTS public.ga_due_life_default_log;
DROP FUNCTION IF EXISTS public.ga_due_append_only();

DROP INDEX IF EXISTS public.idx_ga_equipment_due_warranty;
DROP INDEX IF EXISTS public.idx_ga_equipment_due_purchased;

DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('general_affairs.due_board.view', 'general_affairs.due_board.manage'));
DELETE FROM public.permissions WHERE code IN ('general_affairs.due_board.view', 'general_affairs.due_board.manage');

COMMIT;
