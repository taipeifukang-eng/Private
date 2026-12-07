-- 還原 M6（型號範本與相容性併入品號；DEV 20261207150000_ga_b2_compat_to_part.sql／正式區 117）。
-- 還原 M6（型號範本與相容性併入品號）：把相容性對象類型約束放回舊的四種，並把函式換回備份的前一版（範本 RPC 恢復可用）。
-- 相容性表已有資料時中止（舊約束不認 PART）。函式現行本文不是前一版或本版就中止。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rbpre$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_part_target_compatibilities) THEN RAISE EXCEPTION '相容性表已有資料（PART），不能還原成舊的對象類型約束，已中止'; END IF;
END $rbpre$;

ALTER TABLE public.ga_part_target_compatibilities DROP CONSTRAINT IF EXISTS ga_part_target_compatibilities_target_type_check;
ALTER TABLE public.ga_part_target_compatibilities ADD CONSTRAINT ga_part_target_compatibilities_target_type_check CHECK ((target_type = ANY (ARRAY['EQUIPMENT'::text, 'EQUIPMENT_TEMPLATE'::text, 'FACILITY'::text, 'FACILITY_TEMPLATE'::text])));

DO $rb$
DECLARE v text; d text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_part_target_compatibility()');
  IF v IS NULL OR v NOT IN ('aa2533bdc8c2bed85a17f52411461ade', 'cfda129a7154e244e473680cd953228a') THEN RAISE EXCEPTION 'ga_validate_part_target_compatibility 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'cfda129a7154e244e473680cd953228a' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_validate_part_target_compatibility()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_validate_part_target_compatibility 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_replace_target_compat(text,uuid,uuid[],text)');
  IF v IS NULL OR v NOT IN ('6cdd4854d2e0eff7bca97aa3797dcb29', '54b784acc35db156b66a7fa16a2884db') THEN RAISE EXCEPTION 'ga_ws_replace_target_compat 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '54b784acc35db156b66a7fa16a2884db' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_replace_target_compat(text,uuid,uuid[],text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_replace_target_compat 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_soft_delete_part(uuid,text)');
  IF v IS NULL OR v NOT IN ('3ec180c3861431b60d4e7a61f6af7c46', '8fe17a1c247209210d250c53c49576af') THEN RAISE EXCEPTION 'ga_soft_delete_part 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '8fe17a1c247209210d250c53c49576af' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_soft_delete_part(uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_soft_delete_part 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_delete_part(uuid,text)');
  IF v IS NULL OR v NOT IN ('787238d3c804d3cd719ed5ce2648209d', 'ce54624470490e11153d29a56f3d979e') THEN RAISE EXCEPTION 'ga_ws_delete_part 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ce54624470490e11153d29a56f3d979e' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_delete_part(uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_delete_part 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_validate_part()');
  IF v IS NULL OR v NOT IN ('0f93817339fc1c643debb0355601cbd2', 'f974aba1775cef5b3b10f6bafa544fa4') THEN RAISE EXCEPTION 'ga_validate_part 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'f974aba1775cef5b3b10f6bafa544fa4' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_validate_part()';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_validate_part 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_update_part_guarded(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('f7a97dea226d453e906fb97c2b48b4dc', '1a5e1a314b9aa0a742d919a25d155fbd') THEN RAISE EXCEPTION 'ga_ws_update_part_guarded 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = '1a5e1a314b9aa0a742d919a25d155fbd' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_update_part_guarded(uuid,jsonb,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_update_part_guarded 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)');
  IF v IS NULL OR v NOT IN ('efcad5e1dfed085dfb26d3d1710d0d3c', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_save_template 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ec63793cc05fb5b4622e04ff84074ae5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_save_template 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_delete_template(text,uuid,text)');
  IF v IS NULL OR v NOT IN ('9ac8d1827b08c8283ee0ef7333616b18', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_delete_template 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ec63793cc05fb5b4622e04ff84074ae5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_delete_template(text,uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_delete_template 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('459e96df20eb4536989ec04ed960990f', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_link_equipment_to_template 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ec63793cc05fb5b4622e04ff84074ae5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_link_equipment_to_template(uuid,jsonb,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_link_equipment_to_template 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_soft_delete_equipment_template(uuid,text)');
  IF v IS NULL OR v NOT IN ('118698ce2a4179a20e281e2f0a04f9b7', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_soft_delete_equipment_template 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ec63793cc05fb5b4622e04ff84074ae5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_soft_delete_equipment_template(uuid,text)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_soft_delete_equipment_template 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_note_set(uuid,text,timestamp with time zone)');
  IF v IS NULL OR v NOT IN ('724cf0d4a54937b87db4e5058921a2a7', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_template_label_note_set 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ec63793cc05fb5b4622e04ff84074ae5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_template_label_note_set(uuid,text,timestamp with time zone)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_template_label_note_set 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_image_set(uuid,text,text,text,bigint)');
  IF v IS NULL OR v NOT IN ('276c53c6e839048be567186cc0464846', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_template_label_image_set 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ec63793cc05fb5b4622e04ff84074ae5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_template_label_image_set(uuid,text,text,text,bigint)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_template_label_image_set 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_template_label_image_clear(uuid)');
  IF v IS NULL OR v NOT IN ('5ada40f907dd49966b5ffa4248f4fbdc', 'ec63793cc05fb5b4622e04ff84074ae5') THEN RAISE EXCEPTION 'ga_ws_template_label_image_clear 不是預期版本（目前 md5 = %），不要還原，請先回報', v; END IF;
  IF v = 'ec63793cc05fb5b4622e04ff84074ae5' THEN
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_b2m6:ga_ws_template_label_image_clear(uuid)';
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_ws_template_label_image_clear 的備份（ga_m7m8_function_backups），不要還原，請先回報'; END IF;
    EXECUTE d;
  END IF;
END $rb$;


COMMIT;
