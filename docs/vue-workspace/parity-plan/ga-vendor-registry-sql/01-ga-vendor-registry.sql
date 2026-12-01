-- 廠商統編官方查核後端（ga-vendor-registry，使用者問卷 2026-11-30）。
--   1. ga_vendors 新增 8 個查核欄位（registry_status、registry_checked_at、registry_source、registry_name、registry_address、registry_hq_tax_id、registry_hq_name、registry_status_desc）。
--   2. 新增守門觸發器 ga_vendors_registry_guard（BEFORE INSERT／UPDATE）：登入者（authenticated、anon）不能直接寫入或修改 registry_* 欄位（防止前端偽造查核結果）；
--      統編變動而查核欄位沒跟著動時，自動清空查核欄位（舊統編的查核結果不能掛在新統編上）；由查核寫入函式更新時保留原本的 updated_at（查核不算人為編輯，不會讓正在編輯的人遇到 STALE）。
--   3. 新增 ga_vendor_registry_apply：寫入官方查核結果。只開放 service_role（由伺服端 API 在查完政府資料後呼叫），登入者與匿名不能執行。
--   4. 既有函式「讀出現行定義做文字替換」（形狀不符就中止、已套用就略過，不覆蓋其他人的修改）：
--      ga_ws_vendor_save：統編檢查碼錯誤改為擋下（TAX_CHECKSUM_INVALID，只在新增或統編變更時；原本只是提醒）。函式本身不讀 payload 裡的 registry_*，前端送來的查核欄位一律被忽略。
--      ga_vd_json：registry_status、registry_checked_at 進入精簡版（所有看得到廠商的人）；registry_source／name／address／hq_tax_id／hq_name／status_desc 與統編同等級，只在完整版（廠商檢視／管理）。
--      ga_ws_vendor_list：每列多 registry_status、registry_checked_at。
--      ga_ws_buyer_company_save：統編檢查碼錯誤擋下（TAX_CHECKSUM_INVALID，新增或統編變更時；既有資料不改統編可照常編輯）。
--   沒有新增權限碼、沒有授權給角色。可重複執行。還原：20261130140000_ga_vendor_registry.rollback.sql。
DO $$
BEGIN
  IF to_regclass('public.ga_vendors') IS NULL OR to_regclass('public.ga_buyer_companies') IS NULL
     OR to_regprocedure('public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.ga_vd_json(public.ga_vendors,boolean)') IS NULL
     OR to_regprocedure('public.ga_ws_vendor_list(jsonb,integer,integer)') IS NULL
     OR to_regprocedure('public.ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.ga_vd_tax_checksum_ok(text)') IS NULL
     OR to_regprocedure('public.ga_vd_norm_tax(text)') IS NULL
     OR to_regprocedure('public.ga_rq_err(integer,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 請先套用第 6 批廠商（G20／G21）、第 4.5 批銀行欄位與 ga-improve-b1 買受人公司';
  END IF;
END;
$$;

-- ================================================================ 1. 欄位
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_status text;
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_checked_at timestamptz;
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_source text;
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_name text;
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_address text;
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_hq_tax_id text;
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_hq_name text;
ALTER TABLE public.ga_vendors ADD COLUMN IF NOT EXISTS registry_status_desc text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_vendors_registry_check' AND conrelid = 'public.ga_vendors'::regclass) THEN
    ALTER TABLE public.ga_vendors ADD CONSTRAINT ga_vendors_registry_check CHECK (
      (registry_status IS NULL OR registry_status IN ('MATCH', 'NAME_MISMATCH', 'NOT_FOUND', 'DISSOLVED', 'UNAVAILABLE', 'CHECKSUM_INVALID'))
      AND (registry_source IS NULL OR registry_source IN ('FIA_BIZ', 'FIA_NONBIZ', 'FIA_SCHOOL', 'GCIS'))
      AND char_length(COALESCE(registry_name, '')) <= 200 AND char_length(COALESCE(registry_address, '')) <= 300
      AND char_length(COALESCE(registry_hq_tax_id, '')) <= 20 AND char_length(COALESCE(registry_hq_name, '')) <= 200
      AND char_length(COALESCE(registry_status_desc, '')) <= 200);
  END IF;
END;
$$;

-- ================================================================ 2. 守門觸發器
-- 觸發器函式以呼叫者身分執行（不是 SECURITY DEFINER）：直接用登入者身分改資料表時 current_user 是 authenticated／anon，被擋下；
-- 經由 SECURITY DEFINER 函式（ga_ws_vendor_save、ga_vendor_registry_apply，擁有者身分）或 service_role 寫入則放行。
CREATE OR REPLACE FUNCTION public.ga_vendors_registry_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_changed boolean;
  v_tax_changed boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_changed := (NEW.registry_status, NEW.registry_checked_at, NEW.registry_source, NEW.registry_name, NEW.registry_address, NEW.registry_hq_tax_id, NEW.registry_hq_name, NEW.registry_status_desc) IS DISTINCT FROM (NULL::text, NULL::timestamptz, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text);
    IF v_changed AND current_user IN ('authenticated', 'anon') THEN
      RAISE EXCEPTION 'REGISTRY_READONLY: 官方查核欄位只能由系統查核後寫入，不能手動填寫' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  v_changed := (NEW.registry_status, NEW.registry_checked_at, NEW.registry_source, NEW.registry_name, NEW.registry_address, NEW.registry_hq_tax_id, NEW.registry_hq_name, NEW.registry_status_desc)
    IS DISTINCT FROM (OLD.registry_status, OLD.registry_checked_at, OLD.registry_source, OLD.registry_name, OLD.registry_address, OLD.registry_hq_tax_id, OLD.registry_hq_name, OLD.registry_status_desc);
  IF v_changed AND current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'REGISTRY_READONLY: 官方查核欄位只能由系統查核後寫入，不能手動修改' USING ERRCODE = '42501';
  END IF;
  -- 不呼叫 ga_vd_norm_tax（登入者沒有執行權限）：直接去空白比對。
  v_tax_changed := regexp_replace(COALESCE(NEW.tax_id, ''), '[[:space:]]', '', 'g') IS DISTINCT FROM regexp_replace(COALESCE(OLD.tax_id, ''), '[[:space:]]', '', 'g');
  IF v_tax_changed AND NOT v_changed THEN
    -- 統編變了而查核欄位沒跟著動：舊統編的查核結果作廢，等重新查核。
    NEW.registry_status := NULL; NEW.registry_checked_at := NULL; NEW.registry_source := NULL; NEW.registry_name := NULL;
    NEW.registry_address := NULL; NEW.registry_hq_tax_id := NULL; NEW.registry_hq_name := NULL; NEW.registry_status_desc := NULL;
  ELSIF v_changed AND current_setting('ga.vendor_registry_apply', true) = 'on' THEN
    -- 只是寫入查核結果（不是人為編輯）：保留原本的版本時間，不讓正在編輯的人遇到 STALE。
    NEW.updated_at := OLD.updated_at;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_vendors_registry_guard() FROM PUBLIC, anon, authenticated;

-- 名稱以 zz 開頭，排在既有 BEFORE UPDATE 觸發器（trg_ga_vendors_updated_at）之後執行，才蓋得過它對 updated_at 的更新。
DROP TRIGGER IF EXISTS trg_ga_vendors_zz_registry_guard ON public.ga_vendors;
CREATE TRIGGER trg_ga_vendors_zz_registry_guard BEFORE INSERT OR UPDATE ON public.ga_vendors FOR EACH ROW EXECUTE FUNCTION public.ga_vendors_registry_guard();

-- ================================================================ 3. 寫入查核結果（只給 service_role）
CREATE OR REPLACE FUNCTION public.ga_vendor_registry_apply(p_vendor_id uuid, p_result jsonb, p_expected_tax_id text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v public.ga_vendors%ROWTYPE;
  r jsonb := COALESCE(p_result, '{}'::jsonb);
  v_status text := nullif(btrim(COALESCE(r ->> 'status', '')), '');
  v_source text := nullif(btrim(COALESCE(r ->> 'source', '')), '');
  v_kept boolean := false;
  v_kept_status text := nullif(btrim(COALESCE(r ->> 'kept_status', '')), '');
BEGIN
  IF jsonb_typeof(r) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '查核結果格式錯誤'); END IF;
  IF v_status IS NULL OR v_status NOT IN ('MATCH', 'NAME_MISMATCH', 'NOT_FOUND', 'DISSOLVED', 'UNAVAILABLE', 'CHECKSUM_INVALID') THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '查核狀態錯誤'); END IF;
  IF v_source IS NOT NULL AND v_source NOT IN ('FIA_BIZ', 'FIA_NONBIZ', 'FIA_SCHOOL', 'GCIS') THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '查核來源錯誤'); END IF;
  SELECT * INTO v FROM public.ga_vendors WHERE id = p_vendor_id FOR UPDATE;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這個廠商'); END IF;
  -- 查詢期間統編被改掉：這份結果是舊統編的，不能寫入。
  IF p_expected_tax_id IS NOT NULL AND public.ga_vd_norm_tax(v.tax_id) IS DISTINCT FROM public.ga_vd_norm_tax(p_expected_tax_id) THEN
    RETURN public.ga_rq_err(409, 'TAX_CHANGED', '這個廠商的統一編號剛被修改，請重新載入後再查核');
  END IF;
  IF v.tax_id IS NULL THEN RETURN public.ga_rq_err(400, 'TAX_ID_REQUIRED', '這個廠商沒有統一編號，不能查核'); END IF;
  -- 政府網站暫時連不上：已經有查核結果就保留上一次，不用「暫時無法查核」蓋掉。
  IF v_status = 'UNAVAILABLE' AND v.registry_status IS NOT NULL AND v.registry_status <> 'UNAVAILABLE' THEN
    v_kept := true;
    -- 保留上一次的官方資料時，名稱可能在這次存檔改過：官方資料沒變，只依已存的官方名稱重算 MATCH／NAME_MISMATCH（只改核對狀態，不動查核時間與其他欄位）。
    IF v_kept_status IN ('MATCH', 'NAME_MISMATCH') AND v.registry_status IN ('MATCH', 'NAME_MISMATCH') AND v.registry_status <> v_kept_status THEN
      PERFORM set_config('ga.vendor_registry_apply', 'on', true);
      UPDATE public.ga_vendors SET registry_status = v_kept_status WHERE id = v.id RETURNING * INTO v;
      PERFORM set_config('ga.vendor_registry_apply', 'off', true);
    END IF;
  ELSE
    PERFORM set_config('ga.vendor_registry_apply', 'on', true);
    UPDATE public.ga_vendors SET
      registry_status = v_status,
      registry_checked_at = now(),
      registry_source = v_source,
      registry_name = left(nullif(btrim(COALESCE(r ->> 'name', '')), ''), 200),
      registry_address = left(nullif(btrim(COALESCE(r ->> 'address', '')), ''), 300),
      registry_hq_tax_id = left(nullif(btrim(COALESCE(r ->> 'hq_tax_id', '')), ''), 20),
      registry_hq_name = left(nullif(btrim(COALESCE(r ->> 'hq_name', '')), ''), 200),
      registry_status_desc = left(nullif(btrim(COALESCE(r ->> 'status_desc', '')), ''), 200)
     WHERE id = v.id RETURNING * INTO v;
    PERFORM set_config('ga.vendor_registry_apply', 'off', true);
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'kept', v_kept, 'data', public.ga_vd_json(v, true));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;
REVOKE ALL ON FUNCTION public.ga_vendor_registry_apply(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ga_vendor_registry_apply(uuid, jsonb, text) TO service_role;

-- ================================================================ 4. 既有函式：讀出現行定義做文字替換
DO $$
DECLARE
  v_def text;
  v_new text;
  v_o text;
  v_n text;
BEGIN
  -- ga_ws_vendor_save：統編檢查碼錯誤擋下
  v_def := replace(pg_get_functiondef('public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)'::regprocedure), E'\r', '');
  IF position($gavr$'TAX_CHECKSUM_INVALID'$gavr$ IN v_def) = 0 THEN
    v_o := $gavr$v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'TAX_CHECKSUM', 'message', '統一編號 ' || v.tax_id || ' 的檢查碼不符，請確認是否輸入正確（仍可儲存）'));$gavr$;
    v_n := $gavr$RETURN public.ga_rq_err(400, 'TAX_CHECKSUM_INVALID', '統一編號 ' || v.tax_id || ' 的檢查碼錯誤，請確認是否輸入正確');$gavr$;
    v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
    v_new := replace(v_def, v_o, v_n);
    IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_vendor_save 現行定義的統編檢查碼提醒段落與預期不同，請人工改為擋下'; END IF;
    EXECUTE v_new;
  END IF;

  -- ga_vd_json：精簡版加 registry_status、registry_checked_at；完整版加其餘六欄
  v_def := replace(pg_get_functiondef('public.ga_vd_json(public.ga_vendors,boolean)'::regprocedure), E'\r', '');
  IF position($gavr$'registry_status'$gavr$ IN v_def) = 0 THEN
    v_o := $gavr$'email', v.email, 'updated_at', v.updated_at);$gavr$;
    v_n := $gavr$'email', v.email, 'updated_at', v.updated_at, 'registry_status', v.registry_status, 'registry_checked_at', v.registry_checked_at);$gavr$;
    v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
    v_new := replace(v_def, v_o, v_n);
    IF v_new = v_def THEN RAISE EXCEPTION 'ga_vd_json 現行定義的精簡版段落與預期不同，請人工加入查核欄位'; END IF;
    v_def := v_new;
    v_o := $gavr$'bank_account_name', v.bank_account_name,$gavr$;
    v_n := $gavr$'bank_account_name', v.bank_account_name, 'registry_source', v.registry_source, 'registry_name', v.registry_name, 'registry_address', v.registry_address, 'registry_hq_tax_id', v.registry_hq_tax_id, 'registry_hq_name', v.registry_hq_name, 'registry_status_desc', v.registry_status_desc,$gavr$;
    v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
    v_new := replace(v_def, v_o, v_n);
    IF v_new = v_def THEN RAISE EXCEPTION 'ga_vd_json 現行定義的帳務機密欄位段落與預期不同，請人工加入查核欄位'; END IF;
    EXECUTE v_new;
  END IF;

  -- ga_ws_vendor_list：每列多 registry_status、registry_checked_at
  v_def := replace(pg_get_functiondef('public.ga_ws_vendor_list(jsonb,integer,integer)'::regprocedure), E'\r', '');
  IF position($gavr$'registry_status'$gavr$ IN v_def) = 0 THEN
    v_o := $gavr$'updated_at', v.updated_at) AS j,$gavr$;
    v_n := $gavr$'updated_at', v.updated_at, 'registry_status', v.registry_status, 'registry_checked_at', v.registry_checked_at) AS j,$gavr$;
    v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
    v_new := replace(v_def, v_o, v_n);
    IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_vendor_list 現行定義的列資料段落與預期不同，請人工加入查核欄位'; END IF;
    EXECUTE v_new;
  END IF;

  -- ga_ws_buyer_company_save：統編檢查碼錯誤擋下（新增一律檢查；修改只在統編有變動時）
  v_def := replace(pg_get_functiondef('public.ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)'::regprocedure), E'\r', '');
  IF position($gavr$'TAX_CHECKSUM_INVALID'$gavr$ IN v_def) = 0 THEN
    v_o := $gavr$IF EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE tax_id = v_tax AND is_active) THEN$gavr$;
    v_n := $gavr$IF NOT public.ga_vd_tax_checksum_ok(v_tax) THEN RETURN public.ga_rq_err(400, 'TAX_CHECKSUM_INVALID', '統一編號 ' || v_tax || ' 的檢查碼錯誤，請確認是否輸入正確'); END IF;
    IF EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE tax_id = v_tax AND is_active) THEN$gavr$;
    v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
    v_new := replace(v_def, v_o, v_n);
    IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_buyer_company_save 現行定義的新增統編段落與預期不同，請人工加入檢查碼擋下'; END IF;
    v_def := v_new;
    v_o := $gavr$v_active := c.is_active;$gavr$;
    v_n := $gavr$IF v_tax IS DISTINCT FROM c.tax_id AND NOT public.ga_vd_tax_checksum_ok(v_tax) THEN RETURN public.ga_rq_err(400, 'TAX_CHECKSUM_INVALID', '統一編號 ' || v_tax || ' 的檢查碼錯誤，請確認是否輸入正確'); END IF;
    v_active := c.is_active;$gavr$;
    v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
    v_new := replace(v_def, v_o, v_n);
    IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_buyer_company_save 現行定義的修改統編段落與預期不同，請人工加入檢查碼擋下'; END IF;
    EXECUTE v_new;
  END IF;
END;
$$;
