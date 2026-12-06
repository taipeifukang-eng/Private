-- M9 正式區補丁 109 還原（只寫未套用）。
-- 還原 20261206130000_ga_part_category_optional.sql：換回原版 ga_validate_part 並把 category_id 改回必填。
-- 已有 category_id 為空的料件時中止（不刪、不補任何資料）。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $do$
DECLARE
  v text; v_def text;
  v_old text := $o$IF NEW.category_id IS NOT NULL AND NOT ga_is_active_part_category(NEW.category_id) THEN$o$;
  v_new text := $o$IF NOT ga_is_active_part_category(NEW.category_id) THEN$o$;
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_parts WHERE category_id IS NULL) THEN
    RAISE EXCEPTION '已有沒有料件分類的料件（%筆），不能還原成必填，已中止', (SELECT count(*) FROM public.ga_parts WHERE category_id IS NULL);
  END IF;
  SELECT md5(replace(prosrc,E'\r','')) INTO v FROM pg_proc WHERE oid=to_regprocedure('public.ga_validate_part()');
  IF v IS NULL OR v NOT IN ('fdc6e61ce7c85b4652cba5eeb70334a1','0f93817339fc1c643debb0355601cbd2') THEN RAISE EXCEPTION 'ga_validate_part 不是原版也不是 109 版（目前 md5 = %），已中止', v; END IF;
  v_def := pg_get_functiondef('public.ga_validate_part()'::regprocedure);
  IF position(v_old IN v_def) > 0 THEN EXECUTE replace(v_def, v_old, v_new); END IF;
END $do$;
ALTER TABLE public.ga_parts ALTER COLUMN category_id SET NOT NULL;
COMMENT ON COLUMN public.ga_parts.category_id IS NULL;
COMMIT;
