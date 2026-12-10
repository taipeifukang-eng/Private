-- M9 正式區補丁 109：料件分類非必填（總務整併 A3；DEV 對應 supabase/workspace-dev/20261206130000_ga_part_category_optional.sql；只寫未套用，等使用者同意）。
-- 套用前請先唯讀核對正式區 ga_validate_part 現行 md5 必須是原版 fdc6e61c…（或已是 109 版 0f938173…）。不符時整支中止、不改任何東西。
-- 正式區語意：本補丁不呼叫 has_permission，不受 roles.is_active 與 admin 放行差異影響。正式區料件 0 筆。
-- 總務整併 A3：新增料件一律選品類，舊「料件分類」（ga_parts.category_id）改成非必填（欄位先保留，第二批才刪）。
-- 1. ga_parts.category_id 放寬可空。
-- 2. ga_validate_part：category_id 有值才檢查分類有效（用字串替換，簽章不變）。
-- md5 守衛：函式本文（忽略 CR）必須是原版或已是 109 版，否則中止、不改任何東西。可重複執行。還原：20261206130000_ga_part_category_optional.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $do$
DECLARE
  v text; v_def text;
  v_old text := $o$IF NOT ga_is_active_part_category(NEW.category_id) THEN$o$;
  v_new text := $o$IF NEW.category_id IS NOT NULL AND NOT ga_is_active_part_category(NEW.category_id) THEN$o$;
BEGIN
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_validate_part()');
  IF v IS NULL OR v NOT IN ('fdc6e61ce7c85b4652cba5eeb70334a1','0f93817339fc1c643debb0355601cbd2') THEN RAISE EXCEPTION 'ga_validate_part 不是原版也不是 109 版（目前 md5 = %），已中止、未做任何修改', v; END IF;
  v_def := pg_get_functiondef('public.ga_validate_part()'::regprocedure);
  IF position(v_new IN v_def) = 0 THEN
    IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'ga_validate_part 找不到預期字串，中止'; END IF;
    EXECUTE replace(v_def, v_old, v_new);
  END IF;
END $do$;

ALTER TABLE public.ga_parts ALTER COLUMN category_id DROP NOT NULL;
COMMENT ON COLUMN public.ga_parts.category_id IS '舊料件分類（已淘汰、非必填；品類 item_category_id 才是唯一分類，第二批刪除）';
COMMIT;
