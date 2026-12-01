-- 還原 20261130140000_ga_vendor_registry.sql：四支既有函式逐字還原成套用前的樣子，移除寫入函式、守門觸發器與 8 個查核欄位。
-- 查核欄位的資料會一併刪除（都是可由「重新查核」再產生的衍生資料，不是人工輸入）。可重複執行。
DO $$
DECLARE
  v_def text;
  v_new text;
  v_o text;
  v_n text;
BEGIN
  -- ga_ws_vendor_save：統編檢查碼改回只提醒
  IF to_regprocedure('public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)') IS NOT NULL THEN
    v_def := replace(pg_get_functiondef('public.ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)'::regprocedure), E'\r', '');
    IF position($gavr$'TAX_CHECKSUM_INVALID'$gavr$ IN v_def) > 0 THEN
      v_n := $gavr$v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'TAX_CHECKSUM', 'message', '統一編號 ' || v.tax_id || ' 的檢查碼不符，請確認是否輸入正確（仍可儲存）'));$gavr$;
      v_o := $gavr$RETURN public.ga_rq_err(400, 'TAX_CHECKSUM_INVALID', '統一編號 ' || v.tax_id || ' 的檢查碼錯誤，請確認是否輸入正確');$gavr$;
      v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
      v_new := replace(v_def, v_o, v_n);
      IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_vendor_save 現行定義與套用後的樣子不同，請人工還原統編檢查碼提醒'; END IF;
      EXECUTE v_new;
    END IF;
  END IF;

  -- ga_vd_json：移除查核欄位
  IF to_regprocedure('public.ga_vd_json(public.ga_vendors,boolean)') IS NOT NULL THEN
    v_def := replace(pg_get_functiondef('public.ga_vd_json(public.ga_vendors,boolean)'::regprocedure), E'\r', '');
    IF position($gavr$'registry_status'$gavr$ IN v_def) > 0 THEN
      v_n := $gavr$'email', v.email, 'updated_at', v.updated_at);$gavr$;
      v_o := $gavr$'email', v.email, 'updated_at', v.updated_at, 'registry_status', v.registry_status, 'registry_checked_at', v.registry_checked_at);$gavr$;
      v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
      v_new := replace(v_def, v_o, v_n);
      IF v_new = v_def THEN RAISE EXCEPTION 'ga_vd_json 現行定義與套用後的樣子不同（精簡版），請人工移除查核欄位'; END IF;
      v_def := v_new;
      v_n := $gavr$'bank_account_name', v.bank_account_name,$gavr$;
      v_o := $gavr$'bank_account_name', v.bank_account_name, 'registry_source', v.registry_source, 'registry_name', v.registry_name, 'registry_address', v.registry_address, 'registry_hq_tax_id', v.registry_hq_tax_id, 'registry_hq_name', v.registry_hq_name, 'registry_status_desc', v.registry_status_desc,$gavr$;
      v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
      v_new := replace(v_def, v_o, v_n);
      IF v_new = v_def THEN RAISE EXCEPTION 'ga_vd_json 現行定義與套用後的樣子不同（完整版），請人工移除查核欄位'; END IF;
      EXECUTE v_new;
    END IF;
  END IF;

  -- ga_ws_vendor_list：移除查核欄位
  IF to_regprocedure('public.ga_ws_vendor_list(jsonb,integer,integer)') IS NOT NULL THEN
    v_def := replace(pg_get_functiondef('public.ga_ws_vendor_list(jsonb,integer,integer)'::regprocedure), E'\r', '');
    IF position($gavr$'registry_status'$gavr$ IN v_def) > 0 THEN
      v_n := $gavr$'updated_at', v.updated_at) AS j,$gavr$;
      v_o := $gavr$'updated_at', v.updated_at, 'registry_status', v.registry_status, 'registry_checked_at', v.registry_checked_at) AS j,$gavr$;
      v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
      v_new := replace(v_def, v_o, v_n);
      IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_vendor_list 現行定義與套用後的樣子不同，請人工移除查核欄位'; END IF;
      EXECUTE v_new;
    END IF;
  END IF;

  -- ga_ws_buyer_company_save：移除檢查碼擋下
  IF to_regprocedure('public.ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)') IS NOT NULL THEN
    v_def := replace(pg_get_functiondef('public.ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)'::regprocedure), E'\r', '');
    IF position($gavr$'TAX_CHECKSUM_INVALID'$gavr$ IN v_def) > 0 THEN
      v_n := $gavr$IF EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE tax_id = v_tax AND is_active) THEN$gavr$;
      v_o := $gavr$IF NOT public.ga_vd_tax_checksum_ok(v_tax) THEN RETURN public.ga_rq_err(400, 'TAX_CHECKSUM_INVALID', '統一編號 ' || v_tax || ' 的檢查碼錯誤，請確認是否輸入正確'); END IF;
    IF EXISTS (SELECT 1 FROM public.ga_buyer_companies WHERE tax_id = v_tax AND is_active) THEN$gavr$;
      v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
      v_new := replace(v_def, v_o, v_n);
      IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_buyer_company_save 現行定義與套用後的樣子不同（新增段落），請人工移除檢查碼擋下'; END IF;
      v_def := v_new;
      v_n := $gavr$v_active := c.is_active;$gavr$;
      v_o := $gavr$IF v_tax IS DISTINCT FROM c.tax_id AND NOT public.ga_vd_tax_checksum_ok(v_tax) THEN RETURN public.ga_rq_err(400, 'TAX_CHECKSUM_INVALID', '統一編號 ' || v_tax || ' 的檢查碼錯誤，請確認是否輸入正確'); END IF;
    v_active := c.is_active;$gavr$;
      v_o := replace(v_o, E'\r', ''); v_n := replace(v_n, E'\r', '');
      v_new := replace(v_def, v_o, v_n);
      IF v_new = v_def THEN RAISE EXCEPTION 'ga_ws_buyer_company_save 現行定義與套用後的樣子不同（修改段落），請人工移除檢查碼擋下'; END IF;
      EXECUTE v_new;
    END IF;
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.ga_vendor_registry_apply(uuid, jsonb, text);
DROP TRIGGER IF EXISTS trg_ga_vendors_zz_registry_guard ON public.ga_vendors;
DROP FUNCTION IF EXISTS public.ga_vendors_registry_guard();
ALTER TABLE public.ga_vendors DROP CONSTRAINT IF EXISTS ga_vendors_registry_check;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_status;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_checked_at;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_source;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_name;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_address;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_hq_tax_id;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_hq_name;
ALTER TABLE public.ga_vendors DROP COLUMN IF EXISTS registry_status_desc;
