-- 第二批 E 組 DEV 專用：清除 GAP1E 測試資料（只放 DEV，不寫正式區補丁）。
-- 為什麼另做一支：到期提醒的備註與處理紀錄有「只增不改」觸發器，測試資料必須暫停觸發器才刪得掉；而且只能刪「參照到 GAP1E- 開頭的測試廠商或設備」的列，不碰別組的資料。
CREATE OR REPLACE FUNCTION public.ga_dev_cleanup_gap1e(p_marker text DEFAULT 'GAP1E-%')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_refs uuid[];
  v_n_state integer := 0;
  v_n_note integer := 0;
  v_n_ev integer := 0;
  v_n_cat integer := 0;
BEGIN
  IF p_marker IS NULL OR left(p_marker, 6) <> 'GAP1E-' THEN RAISE EXCEPTION '只能清除帶 GAP1E- 標記的測試資料'; END IF;
  SELECT COALESCE(array_agg(id), '{}') INTO v_refs FROM (
    SELECT id FROM public.ga_vendors WHERE name LIKE p_marker
    UNION ALL SELECT id FROM public.ga_equipment WHERE name LIKE p_marker) x;
  ALTER TABLE public.ga_due_reminder_notes DISABLE TRIGGER trg_ga_due_notes_append_only;
  ALTER TABLE public.ga_due_reminder_events DISABLE TRIGGER trg_ga_due_events_append_only;
  DELETE FROM public.ga_due_reminder_notes WHERE ref_id = ANY (v_refs);
  GET DIAGNOSTICS v_n_note = ROW_COUNT;
  DELETE FROM public.ga_due_reminder_events WHERE ref_id = ANY (v_refs);
  GET DIAGNOSTICS v_n_ev = ROW_COUNT;
  ALTER TABLE public.ga_due_reminder_notes ENABLE TRIGGER trg_ga_due_notes_append_only;
  ALTER TABLE public.ga_due_reminder_events ENABLE TRIGGER trg_ga_due_events_append_only;
  DELETE FROM public.ga_due_reminder_states WHERE ref_id = ANY (v_refs);
  GET DIAGNOSTICS v_n_state = ROW_COUNT;
  -- 測試用的品類（名稱 GAP1E- 開頭）連同套用紀錄
  DELETE FROM public.ga_due_life_default_log WHERE category_id IN (SELECT id FROM public.ga_item_categories WHERE name LIKE p_marker);
  RETURN jsonb_build_object('states', v_n_state, 'notes', v_n_note, 'events', v_n_ev);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_dev_cleanup_gap1e(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_dev_cleanup_gap1e(text) TO service_role;
