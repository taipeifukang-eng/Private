-- 總務第一期第一批 D 組「閉店門市帳單不擋、門市統編歷史、歇業提醒」（DEV；對應正式區補丁 122_ga_p1d_store_tax_history.sql；套用腳本 scripts/apply-workspace-ga-p1d-store-tax-history-dev.cjs，加 --rollback 還原；還原檔 20261208130000_ga_p1d_store_tax_history.rollback.sql；規格 ga-phase1-spec.md 第 2.4 節，定案 #7，問卷 pr7、pr7a、pr8）。
-- 白話：
--   1. 搬遷紀錄（store_relocation_history）新增 old_tax_id、new_tax_id（8 碼數字且通過統編檢查碼）。搬遷時填「新統編」：同一個交易內結束門市目前的統編區間、新增新統編區間、依統編找買受人公司（找不到就用搬遷視窗填的新公司名稱新增一家）並更新「門市預設買受人」對照（寫對照變更事件）；沒填新統編就完全不動對照。
--      補建沿革（history-add）可只補登歷史統編，不改目前門市主檔與對照；另新增 tax-add（補登舊統編）、tax-delete（只能刪手動補登的）。
--   2. 新表 ga_store_tax_ids（門市統編歷史）：一間門市同一統編一筆（有效區間）、一間門市最多一筆「使用中」（effective_to 為空）。來源 RELOCATION（搬遷填寫）、BUYER_MAP（買受人對照回填／日後對照異動自動同步）、MANUAL（補登）。
--      回填：現行 ga_buyer_company_stores 對照回填成使用中的區間；ga_buyer_company_store_events 的移轉／清除事件回填為已結束的區間（事件不足以還原的留待人工補登）。之後對照有任何變動，由觸發器自動同步（不必改對照的儲存函式）。
--   3. 水電帳單（ga_utility_bills）新增 dissolved_check_status／dissolved_check_summary／dissolved_checked_at／dissolved_ack_by／dissolved_ack_at／dissolved_ack_tax_id。
--   4. ga_ws_ub_save 整支改寫：拿掉「已停用門市不能新選」；已閉店（stores.is_active 為 false）門市在「新增、換門市、換買受人」時，買受人統編必須出現在該門市的統編歷史（TAX_ID_NOT_STORE_HISTORY），
--      並要求呼叫端（API）帶來歇業查核結果（tax_check：status、summary、lookup）；沒帶回 TAX_CHECK_NEEDED（不寫入）；查得歇業（DISSOLVED）且沒有 dissolved_ack 回 TAX_ID_DISSOLVED「此統一編號已經歇業，請評估是否使用」；
--      勾了「我已評估」才存，並記錄誰、何時、哪個統編；查無資料或暫時無法查核只回提醒、不擋。使用中的門市與其他據點完全不變。
--   5. ga_ws_ub_stores 回傳含已閉店門市（附 is_active）；ga_ub_json 帳單詳情附上歇業評估資訊。新增 ga_ws_store_tax_history（看統編歷史）、ga_ws_store_tax_add（補登舊統編）。
--      水電報表／矩陣：已確認原本就會顯示「有帳單」的已閉店門市（停用門市只是不補「沒帳單的列」），不需修改。
-- 守衛：被替換的函式本文 md5 必須是前一版或本版，否則整支中止、不改任何東西；先備份在 ga_m7m8_function_backups（鍵 ga_p1d:<簽章>）。可重複執行。
-- 不依賴第二批 118 之後才存在的狀態；不動請款相關函式（C 組）。
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ================================================================ 0. 前置檢查與 md5 守衛
DO $pre$
BEGIN
  IF to_regclass('public.ga_buyer_companies') IS NULL OR to_regclass('public.ga_buyer_company_stores') IS NULL OR to_regclass('public.ga_buyer_company_store_events') IS NULL
     OR to_regclass('public.ga_buyer_company_events') IS NULL OR to_regclass('public.ga_utility_bills') IS NULL OR to_regclass('public.store_relocation_history') IS NULL
     OR to_regclass('public.workspace_store_requests') IS NULL OR to_regclass('public.stores') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要先套用水電帳單、買受人拆單（ga_ub_buyer_split）與組織門市（vue_stores）';
  END IF;
  IF to_regprocedure('public.ga_vd_tax_checksum_ok(text)') IS NULL OR to_regprocedure('public.ga_ub_effective_buyer(uuid)') IS NULL OR to_regprocedure('public.ga_ub_resolve_buyer(uuid,text,text,text,uuid)') IS NULL
     OR to_regprocedure('public.ga_rq_raise(integer,text,text,jsonb)') IS NULL OR to_regprocedure('public.ga_po_today()') IS NULL OR to_regprocedure('public.ga_ub_can_view(uuid)') IS NULL
     OR to_regprocedure('public.ga_ub_json_ext(uuid)') IS NULL OR to_regprocedure('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)') IS NULL
     OR to_regprocedure('public.workspace_store_mutate(uuid,uuid,text,jsonb,text)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 需要的函式不存在（統編檢查碼、買受人解析、水電帳單、組織門市）';
  END IF;
END $pre$;

DO $guard$
DECLARE v text;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)');
  IF v IS NULL OR v NOT IN ('bc9961eb413574da453617c0b7bb7483', '3707827cfe105ee05244893150dc7687') THEN RAISE EXCEPTION 'ga_ws_ub_save 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_ub_stores()');
  IF v IS NULL OR v NOT IN ('cc6b39ac21e7477d21de51a2e2238114', '88d8174c584194c0e0fb1d8dcf5fb920') THEN RAISE EXCEPTION 'ga_ws_ub_stores 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.ga_ub_json(uuid)');
  IF v IS NULL OR v NOT IN ('ee4a2584d8dfdde77998dd4f662d262f', '6aa20bb78b80d2bb08dfa41593612865') THEN RAISE EXCEPTION 'ga_ub_json 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.workspace_store_mutate(uuid,uuid,text,jsonb,text)');
  IF v IS NULL OR v NOT IN ('8c969f2df7e1c95e6cb74cde41eebc26', 'f6e1af05e468269575758193ccf1cb6c', '0b758088b672daaa66ca0228101d65b0') THEN RAISE EXCEPTION 'workspace_store_mutate 不是預期版本（目前 md5 = %），已中止、未做任何修改', v; END IF;
END $guard$;

-- 備份前一版函式定義（只在現行是前一版時備份；已有備份就保留最初那份）。
CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1d:ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)') AND md5(replace(p.prosrc, E'\r', '')) = 'bc9961eb413574da453617c0b7bb7483'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1d:ga_ws_ub_stores()', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ws_ub_stores()') AND md5(replace(p.prosrc, E'\r', '')) = 'cc6b39ac21e7477d21de51a2e2238114'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1d:ga_ub_json(uuid)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.ga_ub_json(uuid)') AND md5(replace(p.prosrc, E'\r', '')) = 'ee4a2584d8dfdde77998dd4f662d262f'
ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ga_m7m8_function_backups (name, definition)
SELECT 'ga_p1d:workspace_store_mutate(uuid,uuid,text,jsonb,text)', pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.oid = to_regprocedure('public.workspace_store_mutate(uuid,uuid,text,jsonb,text)') AND md5(replace(p.prosrc, E'\r', '')) = '8c969f2df7e1c95e6cb74cde41eebc26'
ON CONFLICT (name) DO NOTHING;

-- ================================================================ 1. 欄位與資料表
-- 搬遷紀錄的新舊統編（空＝沒填；有填要 8 碼數字且通過檢查碼）。
ALTER TABLE public.store_relocation_history ADD COLUMN IF NOT EXISTS old_tax_id text;
ALTER TABLE public.store_relocation_history ADD COLUMN IF NOT EXISTS new_tax_id text;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_relocation_history_tax_check' AND conrelid = 'public.store_relocation_history'::regclass) THEN
    ALTER TABLE public.store_relocation_history ADD CONSTRAINT store_relocation_history_tax_check CHECK (
      (old_tax_id IS NULL OR (old_tax_id ~ '^[0-9]{8}$' AND public.ga_vd_tax_checksum_ok(old_tax_id)))
      AND (new_tax_id IS NULL OR (new_tax_id ~ '^[0-9]{8}$' AND public.ga_vd_tax_checksum_ok(new_tax_id))));
  END IF;
END $c$;

-- 水電帳單的歇業評估紀錄（只有已閉店門市的帳單會寫）。
ALTER TABLE public.ga_utility_bills ADD COLUMN IF NOT EXISTS dissolved_check_status text;
ALTER TABLE public.ga_utility_bills ADD COLUMN IF NOT EXISTS dissolved_check_summary text;
ALTER TABLE public.ga_utility_bills ADD COLUMN IF NOT EXISTS dissolved_checked_at timestamptz;
ALTER TABLE public.ga_utility_bills ADD COLUMN IF NOT EXISTS dissolved_ack_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.ga_utility_bills ADD COLUMN IF NOT EXISTS dissolved_ack_at timestamptz;
ALTER TABLE public.ga_utility_bills ADD COLUMN IF NOT EXISTS dissolved_ack_tax_id text;
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_utility_bills_dissolved_status_check' AND conrelid = 'public.ga_utility_bills'::regclass) THEN
    ALTER TABLE public.ga_utility_bills ADD CONSTRAINT ga_utility_bills_dissolved_status_check CHECK (dissolved_check_status IS NULL OR dissolved_check_status IN ('ACTIVE', 'DISSOLVED', 'UNKNOWN', 'NOT_FOUND'));
  END IF;
END $c$;

-- 門市統編歷史。一間門市同一統編只留一筆（區間）；一間門市最多一筆使用中（effective_to 為空）。
DO $t$
DECLARE v_fresh boolean := to_regclass('public.ga_store_tax_ids') IS NULL;
BEGIN
  IF v_fresh THEN
    CREATE TABLE public.ga_store_tax_ids (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
      tax_id text NOT NULL CHECK (tax_id ~ '^[0-9]{8}$'),
      buyer_company_id uuid REFERENCES public.ga_buyer_companies(id) ON DELETE SET NULL,
      effective_from date,
      effective_to date,
      source text NOT NULL CHECK (source IN ('RELOCATION', 'BUYER_MAP', 'MANUAL')),
      note text CHECK (note IS NULL OR char_length(note) <= 500),
      created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CONSTRAINT ga_store_tax_ids_range_check CHECK (effective_from IS NULL OR effective_to IS NULL OR effective_to >= effective_from),
      CONSTRAINT ga_store_tax_ids_store_tax_uq UNIQUE (store_id, tax_id)
    );
  END IF;
END $t$;
CREATE UNIQUE INDEX IF NOT EXISTS ga_store_tax_ids_one_current_uidx ON public.ga_store_tax_ids (store_id) WHERE effective_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_ga_store_tax_ids_tax ON public.ga_store_tax_ids (tax_id);
ALTER TABLE public.ga_store_tax_ids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_store_tax_ids FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_store_tax_ids TO authenticated;
GRANT ALL ON public.ga_store_tax_ids TO service_role;
DROP POLICY IF EXISTS ga_store_tax_ids_read ON public.ga_store_tax_ids;
CREATE POLICY ga_store_tax_ids_read ON public.ga_store_tax_ids FOR SELECT TO authenticated
  USING (public.current_user_has_permission('general_affairs.utility_bill.view') OR public.current_user_has_permission('general_affairs.utility_bill.manage')
         OR public.current_user_has_permission('store.manage') OR public.current_user_has_permission('store.store.clone'));

-- ================================================================ 2. 回填（只在表是空的時候做一次；之後由觸發器維持）
DO $bf$
DECLARE
  e record;
  v_from_tax text;
  v_to_tax text;
  v_date date;
BEGIN
  IF EXISTS (SELECT 1 FROM public.ga_store_tax_ids) THEN RETURN; END IF;
  FOR e IN SELECT * FROM public.ga_buyer_company_store_events WHERE event_type IN ('set', 'move', 'clear', 'auto_clear') ORDER BY store_id, created_at, id LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.id = e.store_id);
    v_date := (e.created_at AT TIME ZONE 'Asia/Taipei')::date;
    v_from_tax := (SELECT c.tax_id FROM public.ga_buyer_companies c WHERE c.id = e.from_company_id);
    v_to_tax := (SELECT c.tax_id FROM public.ga_buyer_companies c WHERE c.id = e.to_company_id);
    IF v_from_tax IS NOT NULL THEN
      INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, note)
      VALUES (e.store_id, v_from_tax, e.from_company_id, NULL, v_date, 'BUYER_MAP', '由買受人對照的變更紀錄回填')
      ON CONFLICT (store_id, tax_id) DO UPDATE SET effective_to = GREATEST(EXCLUDED.effective_to, COALESCE(ga_store_tax_ids.effective_from, EXCLUDED.effective_to));
    END IF;
    IF e.event_type IN ('set', 'move') AND v_to_tax IS NOT NULL THEN
      UPDATE public.ga_store_tax_ids t SET effective_to = GREATEST(v_date, COALESCE(t.effective_from, v_date)) WHERE t.store_id = e.store_id AND t.effective_to IS NULL AND t.tax_id <> v_to_tax;
      INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, note)
      VALUES (e.store_id, v_to_tax, e.to_company_id, v_date, NULL, 'BUYER_MAP', '由買受人對照的變更紀錄回填')
      ON CONFLICT (store_id, tax_id) DO UPDATE SET effective_to = NULL;
    END IF;
  END LOOP;
  -- 現行對照一定要有一筆使用中的區間（其他使用中的先結束）。
  FOR e IN SELECT m.store_id, m.buyer_company_id, c.tax_id FROM public.ga_buyer_company_stores m JOIN public.ga_buyer_companies c ON c.id = m.buyer_company_id LOOP
    UPDATE public.ga_store_tax_ids t SET effective_to = GREATEST(public.ga_po_today(), COALESCE(t.effective_from, public.ga_po_today())) WHERE t.store_id = e.store_id AND t.effective_to IS NULL AND t.tax_id <> e.tax_id;
    INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, note)
    VALUES (e.store_id, e.tax_id, e.buyer_company_id, NULL, NULL, 'BUYER_MAP', '由目前的買受人對照回填')
    ON CONFLICT (store_id, tax_id) DO UPDATE SET effective_to = NULL;
  END LOOP;
END $bf$;

-- ================================================================ 3. 內部函式（不開放給登入者）
-- 3.1 對照變動時同步統編歷史（觸發器）：新增或換公司＝結束其他使用中的、開（或重開）這家公司統編的區間；清除對照＝結束該統編的使用中區間。
CREATE OR REPLACE FUNCTION public.ga_store_tax_sync_from_map() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tax text;
  v_today date := public.ga_po_today();
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT c.tax_id INTO v_tax FROM public.ga_buyer_companies c WHERE c.id = OLD.buyer_company_id;
    IF v_tax IS NOT NULL THEN
      UPDATE public.ga_store_tax_ids t SET effective_to = GREATEST(v_today, COALESCE(t.effective_from, v_today)), updated_at = clock_timestamp()
       WHERE t.store_id = OLD.store_id AND t.effective_to IS NULL AND t.tax_id = v_tax;
    END IF;
    RETURN OLD;
  END IF;
  SELECT c.tax_id INTO v_tax FROM public.ga_buyer_companies c WHERE c.id = NEW.buyer_company_id;
  IF v_tax IS NULL THEN RETURN NEW; END IF;
  UPDATE public.ga_store_tax_ids t SET effective_to = GREATEST(v_today, COALESCE(t.effective_from, v_today)), updated_at = clock_timestamp()
   WHERE t.store_id = NEW.store_id AND t.effective_to IS NULL AND t.tax_id <> v_tax;
  INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, created_by, updated_by)
  VALUES (NEW.store_id, v_tax, NEW.buyer_company_id, v_today, NULL, 'BUYER_MAP', NEW.updated_by, NEW.updated_by)
  ON CONFLICT (store_id, tax_id) DO UPDATE SET effective_to = NULL, buyer_company_id = EXCLUDED.buyer_company_id, updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp();
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS trg_ga_store_tax_sync ON public.ga_buyer_company_stores;
CREATE TRIGGER trg_ga_store_tax_sync AFTER INSERT OR UPDATE OF buyer_company_id OR DELETE ON public.ga_buyer_company_stores FOR EACH ROW EXECUTE FUNCTION public.ga_store_tax_sync_from_map();

-- 3.2 統編檢查（格式與檢查碼）；回傳去空白後的統編，沒填回 NULL。
CREATE OR REPLACE FUNCTION public.ga_store_tax_clean(p_tax text, p_label text DEFAULT '統一編號') RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v text := regexp_replace(COALESCE(p_tax, ''), '\s', '', 'g');
BEGIN
  IF v = '' THEN RETURN NULL; END IF;
  IF v !~ '^[0-9]{8}$' THEN PERFORM public.ga_rq_raise(400, 'TAX_ID_FORMAT', p_label || '要是 8 碼數字'); END IF;
  IF NOT public.ga_vd_tax_checksum_ok(v) THEN PERFORM public.ga_rq_raise(400, 'TAX_CHECKSUM_INVALID', p_label || ' ' || v || ' 的檢查碼錯誤，請確認是否輸入正確'); END IF;
  RETURN v;
END;
$function$;

-- 3.3 門市目前使用中的統編（統編歷史的使用中區間；沒有就看買受人對照）。
CREATE OR REPLACE FUNCTION public.ga_store_tax_current(p_store uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT t.tax_id FROM public.ga_store_tax_ids t WHERE t.store_id = p_store AND t.effective_to IS NULL),
                  (SELECT c.tax_id FROM public.ga_buyer_company_stores m JOIN public.ga_buyer_companies c ON c.id = m.buyer_company_id WHERE m.store_id = p_store));
$function$;

-- 3.4 補登一筆統編區間（手動）。effective_to 空＝使用中（該門市已有使用中的不可再補使用中）。
CREATE OR REPLACE FUNCTION public.ga_store_tax_add_core(p_store uuid, p_tax text, p_from date, p_to date, p_note text, p_actor uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tax text := public.ga_store_tax_clean(p_tax);
  v_buyer uuid;
  v_id uuid;
BEGIN
  IF v_tax IS NULL THEN PERFORM public.ga_rq_raise(400, 'TAX_ID_REQUIRED', '請填寫統一編號'); END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_to < p_from THEN PERFORM public.ga_rq_raise(400, 'TAX_RANGE', '「使用到」的日期不能早於「使用起」的日期'); END IF;
  IF char_length(COALESCE(p_note, '')) > 500 THEN PERFORM public.ga_rq_raise(400, 'FIELD_TOO_LONG', '備註不可超過 500 個字'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store) THEN PERFORM public.ga_rq_raise(404, 'STORE_NOT_FOUND', '找不到這間門市'); END IF;
  IF EXISTS (SELECT 1 FROM public.ga_store_tax_ids WHERE store_id = p_store AND tax_id = v_tax) THEN PERFORM public.ga_rq_raise(409, 'TAX_ID_DUPLICATE', '這間門市已經有統一編號 ' || v_tax || ' 的紀錄'); END IF;
  IF p_to IS NULL AND EXISTS (SELECT 1 FROM public.ga_store_tax_ids WHERE store_id = p_store AND effective_to IS NULL) THEN
    PERFORM public.ga_rq_raise(409, 'TAX_CURRENT_EXISTS', '這間門市目前已有使用中的統一編號；補登舊統編請填「使用到」的日期');
  END IF;
  SELECT c.id INTO v_buyer FROM public.ga_buyer_companies c WHERE c.tax_id = v_tax AND c.is_active ORDER BY c.is_default DESC, c.created_at LIMIT 1;
  INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, note, created_by, updated_by)
  VALUES (p_store, v_tax, v_buyer, p_from, p_to, 'MANUAL', nullif(btrim(COALESCE(p_note, '')), ''), p_actor, p_actor) RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- 3.5 搬遷填了新統編：結束其他使用中的區間（到搬遷日）、開這個統編的區間（來源 RELOCATION）。
CREATE OR REPLACE FUNCTION public.ga_store_tax_apply_relocation(p_store uuid, p_tax text, p_buyer uuid, p_date date, p_actor uuid, p_note text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.ga_store_tax_ids t SET effective_to = GREATEST(p_date, COALESCE(t.effective_from, p_date)), updated_by = p_actor, updated_at = clock_timestamp()
   WHERE t.store_id = p_store AND t.effective_to IS NULL AND t.tax_id <> p_tax;
  INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, note, created_by, updated_by)
  VALUES (p_store, p_tax, p_buyer, p_date, NULL, 'RELOCATION', nullif(btrim(COALESCE(p_note, '')), ''), p_actor, p_actor)
  ON CONFLICT (store_id, tax_id) DO UPDATE SET effective_to = NULL, buyer_company_id = COALESCE(EXCLUDED.buyer_company_id, ga_store_tax_ids.buyer_company_id), updated_by = p_actor, updated_at = clock_timestamp();
END;
$function$;

-- 3.6 補建沿革時只補登歷史統編，不動目前使用中的區間與對照：舊統編＝補成「搬遷日結束」的區間；新統編若還沒有紀錄也補一筆（已有使用中的就記成搬遷日結束）。
CREATE OR REPLACE FUNCTION public.ga_store_tax_apply_history(p_store uuid, p_old text, p_new text, p_date date, p_actor uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_buyer uuid;
  v_has_current boolean;
BEGIN
  IF p_old IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_store_tax_ids WHERE store_id = p_store AND tax_id = p_old) THEN
    SELECT c.id INTO v_buyer FROM public.ga_buyer_companies c WHERE c.tax_id = p_old AND c.is_active ORDER BY c.is_default DESC, c.created_at LIMIT 1;
    INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, note, created_by, updated_by)
    VALUES (p_store, p_old, v_buyer, NULL, p_date, 'RELOCATION', '補建沿革時補登', p_actor, p_actor);
  END IF;
  IF p_new IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ga_store_tax_ids WHERE store_id = p_store AND tax_id = p_new) THEN
    SELECT c.id INTO v_buyer FROM public.ga_buyer_companies c WHERE c.tax_id = p_new AND c.is_active ORDER BY c.is_default DESC, c.created_at LIMIT 1;
    v_has_current := EXISTS (SELECT 1 FROM public.ga_store_tax_ids WHERE store_id = p_store AND effective_to IS NULL);
    INSERT INTO public.ga_store_tax_ids (store_id, tax_id, buyer_company_id, effective_from, effective_to, source, note, created_by, updated_by)
    VALUES (p_store, p_new, v_buyer, p_date, p_date, 'RELOCATION', '補建沿革時補登（只補歷史，結束日以沿革日期為準）', p_actor, p_actor);
  END IF;
END;
$function$;

-- 3.7 帳單詳情的歇業評估欄位。
CREATE OR REPLACE FUNCTION public.ga_ub_dissolved_json(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('dissolved_check_status', b.dissolved_check_status, 'dissolved_check_summary', b.dissolved_check_summary, 'dissolved_checked_at', b.dissolved_checked_at,
    'dissolved_ack_by', b.dissolved_ack_by, 'dissolved_ack_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = b.dissolved_ack_by),
    'dissolved_ack_at', b.dissolved_ack_at, 'dissolved_ack_tax_id', b.dissolved_ack_tax_id)
  FROM public.ga_utility_bills b WHERE b.id = p_id;
$function$;

-- ================================================================ 4. 水電帳單函式
CREATE OR REPLACE FUNCTION public.ga_ws_ub_save(p_id uuid, p_payload jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_confirm_paid_change boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_new boolean := p_id IS NULL;
  c public.ga_utility_bills%ROWTYPE;
  b public.ga_utility_bills%ROWTYPE;
  v_type text;
  v_month date;
  v_amount numeric;
  v_kwh numeric;
  v_store uuid;
  v_store_changed boolean := false;
  v_loc text;
  v_provider text;
  v_label text;
  v_ident text;
  v_account text;
  v_serial text;
  v_ref text;
  v_notes text;
  v_due date;
  v_paid date;
  v_ps date;
  v_pe date;
  v_changed jsonb := '[]'::jsonb;
  v_dup public.ga_utility_bills%ROWTYPE;
  v_anomaly jsonb;
  v_warn jsonb := '[]'::jsonb;
  s public.stores%ROWTYPE;
  -- P1D-BEGIN
  v_buyer_pre uuid;
  v_buyer_eff uuid;
  v_tax text;
  v_tax_check boolean := false;
  v_chk_status text;
  v_chk_summary text;
  -- P1D-END
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_manage(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有新增或編輯水電網費的權限（需要水電話網費管理權限）'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  IF NOT v_new THEN
    SELECT * INTO c FROM public.ga_utility_bills WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'NOT_FOUND', '找不到這筆帳單'); END IF;
    IF c.deleted_at IS NOT NULL THEN RETURN public.ga_rq_err(409, 'DELETED', '這筆帳單已被刪除，不能編輯'); END IF;
    IF p_expected_updated_at IS NULL THEN RETURN public.ga_rq_err(400, 'EXPECTED_REQUIRED', '缺少版本資訊（expected_updated_at），請重新載入後再操作'); END IF;
    IF c.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN public.ga_rq_err(409, 'STALE', '這筆帳單剛被其他人修改，請重新載入後再操作'); END IF;
  END IF;

  v_type := CASE WHEN jsonb_exists(p, 'expense_type') THEN upper(public.ga_ub_txt(p, 'expense_type', 20, '費用類型')) ELSE c.expense_type END;
  IF v_type IS NULL OR v_type NOT IN ('WATER', 'ELECTRICITY', 'PHONE', 'INTERNET') THEN RETURN public.ga_rq_err(400, 'TYPE_REQUIRED', '請選擇費用類型'); END IF;
  v_month := CASE WHEN jsonb_exists(p, 'billing_month') THEN public.ga_ub_month(public.ga_ub_txt(p, 'billing_month', 10, '帳單月份')) ELSE c.billing_month END;
  IF v_month IS NULL THEN RETURN public.ga_rq_err(400, 'MONTH_REQUIRED', '請選擇帳單月份'); END IF;
  v_amount := CASE WHEN jsonb_exists(p, 'amount') THEN public.ga_ub_num(p, 'amount', '金額', true) ELSE c.amount END;
  IF v_amount IS NULL THEN RETURN public.ga_rq_err(400, 'AMOUNT_REQUIRED', '請輸入金額'); END IF;
  v_kwh := CASE WHEN jsonb_exists(p, 'electricity_kwh') THEN public.ga_ub_num(p, 'electricity_kwh', '用電度數', false) ELSE c.electricity_kwh END;
  IF v_type <> 'ELECTRICITY' THEN v_kwh := NULL; END IF;
  -- 電費帳單度數一律必填（ga-ub-autofill-kwh，使用者 2026-11-30 決定：沒有鎖定豁免）；編輯原本沒填度數的舊電費帳單時，訊息改成請補填。
  IF v_type = 'ELECTRICITY' AND v_kwh IS NULL THEN
    RETURN public.ga_rq_err(400, 'KWH_REQUIRED', CASE WHEN NOT v_new AND c.expense_type = 'ELECTRICITY' THEN '電費帳單請填寫用電度數；這筆舊帳單原本沒有填，請這次一併補上' ELSE '電費帳單請填寫用電度數' END);
  END IF;

  -- 據點：選了門市就同步 location_name；門市沒變時保留原本的名稱。已閉店（停用）門市可以選（P1D：不再擋，改檢查統編歷史與歇業，見下方 P1D 區塊）。
  v_store := CASE WHEN jsonb_exists(p, 'store_id') THEN CASE WHEN nullif(btrim(p ->> 'store_id'), '') IS NULL THEN NULL
      WHEN (p ->> 'store_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (p ->> 'store_id')::uuid
      ELSE public.ga_ub_bad_uuid() END ELSE c.store_id END;
  v_store_changed := v_new OR v_store IS DISTINCT FROM c.store_id;
  IF v_store IS NOT NULL THEN
    SELECT * INTO s FROM public.stores WHERE id = v_store;
    IF NOT FOUND THEN RETURN public.ga_rq_err(400, 'STORE_NOT_FOUND', '找不到選擇的門市，請重新整理後再試'); END IF;
    v_loc := CASE WHEN v_store_changed THEN public.ga_ub_store_label(v_store) ELSE c.location_name END;
  ELSE
    v_loc := CASE WHEN jsonb_exists(p, 'location_name') THEN public.ga_ub_txt(p, 'location_name', 120, '據點') ELSE c.location_name END;
  END IF;
  IF v_loc IS NULL THEN RETURN public.ga_rq_err(400, 'LOCATION_REQUIRED', '請選擇或輸入據點'); END IF;

  v_provider := CASE WHEN jsonb_exists(p, 'provider_name') THEN public.ga_ub_txt(p, 'provider_name', 120, '供應商') ELSE c.provider_name END;
  v_label := CASE WHEN jsonb_exists(p, 'service_label') THEN public.ga_ub_txt(p, 'service_label', 120, '線路名稱') ELSE c.service_label END;
  v_ident := CASE WHEN jsonb_exists(p, 'service_identifier') THEN public.ga_ub_txt(p, 'service_identifier', 200, '服務識別號碼') ELSE c.service_identifier END;
  v_account := CASE WHEN jsonb_exists(p, 'account_number') THEN public.ga_ub_txt(p, 'account_number', 200, '客戶帳號') ELSE c.account_number END;
  v_serial := CASE WHEN jsonb_exists(p, 'equipment_serial') THEN public.ga_ub_txt(p, 'equipment_serial', 200, '設備序號') ELSE c.equipment_serial END;
  IF v_type <> 'INTERNET' THEN v_serial := NULL; END IF;
  IF v_type = 'INTERNET' AND v_ident IS NULL AND v_serial IS NULL THEN RETURN public.ga_rq_err(400, 'IDENT_REQUIRED', '網路費請至少填寫電路編號或設備序號'); END IF;
  IF v_type <> 'INTERNET' AND v_ident IS NULL THEN RETURN public.ga_rq_err(400, 'IDENT_REQUIRED', '請填寫服務識別號碼（水號、電號或電話號碼）'); END IF;
  v_ref := CASE WHEN jsonb_exists(p, 'reference_no') THEN public.ga_ub_txt(p, 'reference_no', 200, '銷帳編號') ELSE c.reference_no END;
  v_notes := CASE WHEN jsonb_exists(p, 'notes') THEN public.ga_ub_txt(p, 'notes', 1000, '備註') ELSE c.notes END;
  v_due := CASE WHEN jsonb_exists(p, 'due_date') THEN public.ga_ub_date(public.ga_ub_txt(p, 'due_date', 10, '繳費期限'), '繳費期限') ELSE c.due_date END;

  -- 計費期間（ga-bill-period）：起迄要一起填或一起留空；迄日不得早於起日；水費、電費必填（舊帳單沒有期間的，編輯時要求補填）；超過 70 天只提醒（warnings），不擋。
  v_ps := CASE WHEN jsonb_exists(p, 'service_period_start') THEN public.ga_ub_date(public.ga_ub_txt(p, 'service_period_start', 10, '計費起日'), '計費起日') ELSE c.service_period_start END;
  v_pe := CASE WHEN jsonb_exists(p, 'service_period_end') THEN public.ga_ub_date(public.ga_ub_txt(p, 'service_period_end', 10, '計費迄日'), '計費迄日') ELSE c.service_period_end END;
  IF (v_ps IS NULL) <> (v_pe IS NULL) THEN RETURN public.ga_rq_err(400, 'PERIOD_INCOMPLETE', '計費起日與迄日要一起填（或一起留空）'); END IF;
  IF v_ps IS NULL AND v_type IN ('WATER', 'ELECTRICITY') THEN
    RETURN public.ga_rq_err(400, 'PERIOD_REQUIRED', CASE WHEN v_new THEN '水費、電費請填寫計費期間（起日與迄日）' ELSE '水費、電費請填寫計費期間（起日與迄日）；這筆舊帳單原本沒有填，請這次一併補上' END);
  END IF;
  IF v_ps IS NOT NULL AND v_pe < v_ps THEN RETURN public.ga_rq_err(400, 'PERIOD_ORDER', '計費迄日不能早於起日'); END IF;
  IF v_ps IS NOT NULL AND (v_pe - v_ps + 1) > 70 THEN
    v_warn := v_warn || jsonb_build_object('warn', true, 'code', 'PERIOD_LONG', 'days', (v_pe - v_ps + 1), 'message', '計費期間共 ' || (v_pe - v_ps + 1) || ' 天，超過 70 天，請確認起迄日是否正確');
  END IF;

  -- 繳費日期：新增時可直接填；編輯時可修正日期，但不可用編輯清空（要改回待繳請用「改回待繳」）。日期或帳單月份有變動才檢查範圍（審查 A6）。
  v_paid := CASE WHEN jsonb_exists(p, 'paid_at') THEN public.ga_ub_date(public.ga_ub_txt(p, 'paid_at', 10, '繳費日期'), '繳費日期') ELSE c.paid_at END;
  IF NOT v_new AND c.paid_at IS NOT NULL AND v_paid IS NULL THEN RETURN public.ga_rq_err(400, 'USE_UNPAY', '要把已繳帳單改回待繳，請用「改回待繳」（會要求確認）'); END IF;
  IF v_paid IS NOT NULL AND (v_new OR v_paid IS DISTINCT FROM c.paid_at OR v_month IS DISTINCT FROM c.billing_month) THEN PERFORM public.ga_ub_check_paid_date(v_paid, v_month); END IF;

  -- 已繳帳單改關鍵欄位：要確認，並回原值。
  IF NOT v_new AND c.paid_at IS NOT NULL THEN
    IF v_amount IS DISTINCT FROM c.amount THEN v_changed := v_changed || to_jsonb('amount'::text); END IF;
    IF v_store IS DISTINCT FROM c.store_id OR v_loc IS DISTINCT FROM c.location_name THEN v_changed := v_changed || to_jsonb('location'::text); END IF;
    IF v_type IS DISTINCT FROM c.expense_type THEN v_changed := v_changed || to_jsonb('expense_type'::text); END IF;
    IF v_month IS DISTINCT FROM c.billing_month THEN v_changed := v_changed || to_jsonb('billing_month'::text); END IF;
    IF v_provider IS DISTINCT FROM c.provider_name THEN v_changed := v_changed || to_jsonb('provider_name'::text); END IF;
    IF v_ident IS DISTINCT FROM c.service_identifier OR v_serial IS DISTINCT FROM c.equipment_serial OR v_account IS DISTINCT FROM c.account_number THEN v_changed := v_changed || to_jsonb('identifier'::text); END IF;
    IF jsonb_array_length(v_changed) > 0 AND NOT COALESCE(p_confirm_paid_change, false) THEN
      RETURN public.ga_rq_err(409, 'PAID_CHANGE_CONFIRM_REQUIRED', '這筆帳單已繳費（' || c.paid_at || '），要修改金額或識別欄位，請確認後再送出', jsonb_build_object('original', public.ga_ub_original(c), 'changed_fields', v_changed));
    END IF;
  END IF;

  -- 重複：同據點、類型、月份、供應商、識別號碼已有一筆（未刪除、排除自己）。先以 advisory lock 序列化同一組鍵，避免兩人同時新增都通過檢查（審查 A1）。
  PERFORM pg_advisory_xact_lock(hashtext('ga_ub_dup:' || COALESCE(v_store::text, '') || '|' || lower(btrim(v_loc)) || '|' || v_type || '|' || v_month::text || '|' || lower(btrim(COALESCE(v_provider, ''))) || '|' || COALESCE(public.ga_ub_ident(v_ident, v_serial, v_account), '')));
  SELECT * INTO v_dup FROM public.ga_utility_bills d
   WHERE d.deleted_at IS NULL AND (v_new OR d.id <> c.id)
     AND COALESCE(d.store_id::text, '') = COALESCE(v_store::text, '') AND lower(btrim(d.location_name)) = lower(btrim(v_loc))
     AND d.expense_type = v_type AND d.billing_month = v_month AND lower(btrim(COALESCE(d.provider_name, ''))) = lower(btrim(COALESCE(v_provider, '')))
     AND public.ga_ub_ident(d.service_identifier, d.equipment_serial, d.account_number) = public.ga_ub_ident(v_ident, v_serial, v_account)
   LIMIT 1;
  IF FOUND THEN
    RETURN public.ga_rq_err(409, 'DUPLICATE_BILL', '這個據點、費用類型、月份、供應商與識別號碼已經有一筆帳單（金額 ' || public.ga_ub_money_text(v_dup.amount) || ' 元'
      || CASE WHEN v_dup.due_date IS NOT NULL THEN '、繳費期限 ' || v_dup.due_date ELSE '' END || CASE WHEN v_dup.paid_at IS NOT NULL THEN '、已繳費' ELSE '、尚未繳費' END
      || '），請直接編輯那一筆；補收或調整請改原帳單', jsonb_build_object('existing', jsonb_build_object('id', v_dup.id, 'amount', v_dup.amount, 'billing_month', v_dup.billing_month, 'due_date', v_dup.due_date,
        'paid_at', v_dup.paid_at, 'location_name', v_dup.location_name, 'expense_type', v_dup.expense_type)));
  END IF;

  -- P1D-BEGIN（閉店門市帳單：統編須在門市統編歷史內、歇業提醒；使用中門市與其他據點不受影響。新增、換門市、換買受人時才檢查，原本就存在的閉店門市帳單改別的欄位不重查）
  IF v_store IS NOT NULL AND s.is_active IS NOT TRUE THEN
    v_buyer_pre := CASE
      WHEN jsonb_exists(p, 'buyer_company_id') AND nullif(btrim(COALESCE(p ->> 'buyer_company_id', '')), '') IS NOT NULL THEN public.ga_pay_uuid(p ->> 'buyer_company_id', '買受人公司', true)
      WHEN v_new THEN (public.ga_ub_resolve_buyer(v_store, v_loc, v_type, v_ident, NULL) ->> 'company_id')::uuid
      ELSE c.buyer_company_id END;
    v_buyer_eff := public.ga_ub_effective_buyer(v_buyer_pre);
    IF v_new OR v_store_changed OR v_buyer_eff IS DISTINCT FROM public.ga_ub_effective_buyer(c.buyer_company_id) THEN
      v_tax_check := true;
      SELECT bc.tax_id INTO v_tax FROM public.ga_buyer_companies bc WHERE bc.id = v_buyer_eff;
      IF v_tax IS NULL OR NOT EXISTS (SELECT 1 FROM public.ga_store_tax_ids h WHERE h.store_id = v_store AND h.tax_id = v_tax) THEN
        RETURN public.ga_rq_err(409, 'TAX_ID_NOT_STORE_HISTORY', '這個統一編號不是這間門市用過的，請改選，或先到門市沿革補登', jsonb_build_object('tax_id', v_tax));
      END IF;
      IF jsonb_typeof(p -> 'tax_check') IS DISTINCT FROM 'object' THEN
        RETURN public.ga_rq_err(409, 'TAX_CHECK_NEEDED', '需要先查核這個統一編號是否歇業', jsonb_build_object('tax_id', v_tax));
      END IF;
      v_chk_status := upper(COALESCE(p -> 'tax_check' ->> 'status', ''));
      IF v_chk_status NOT IN ('ACTIVE', 'DISSOLVED', 'UNKNOWN', 'NOT_FOUND') THEN v_chk_status := 'UNKNOWN'; END IF;
      v_chk_summary := left(nullif(btrim(COALESCE(p -> 'tax_check' ->> 'summary', '')), ''), 200);
      IF v_chk_status = 'DISSOLVED' AND lower(COALESCE(p ->> 'dissolved_ack', '')) NOT IN ('true', 't', '1') THEN
        RETURN public.ga_rq_err(409, 'TAX_ID_DISSOLVED', '此統一編號已經歇業，請評估是否使用', jsonb_build_object('tax_id', v_tax, 'summary', v_chk_summary, 'lookup', p -> 'tax_check' -> 'lookup'));
      END IF;
      IF v_chk_status = 'UNKNOWN' THEN
        v_warn := v_warn || jsonb_build_object('warn', true, 'code', 'TAX_CHECK_UNAVAILABLE', 'message', '暫時無法查核這個統一編號是否歇業（不影響儲存，請自行確認）');
      ELSIF v_chk_status = 'NOT_FOUND' THEN
        v_warn := v_warn || jsonb_build_object('warn', true, 'code', 'TAX_CHECK_NOT_FOUND', 'message', '查無這個統一編號的登記資料（舊組織也可能查無，不影響儲存，請自行確認）');
      END IF;
    END IF;
  END IF;
  -- P1D-END

  IF v_new THEN
    INSERT INTO public.ga_utility_bills (store_id, location_name, expense_type, billing_month, provider_name, service_label, service_identifier, account_number, equipment_serial, amount, electricity_kwh, due_date, paid_at, reference_no, notes, service_period_start, service_period_end)
    VALUES (v_store, v_loc, v_type, v_month, v_provider, v_label, v_ident, v_account, v_serial, v_amount, v_kwh, v_due, v_paid, v_ref, v_notes, v_ps, v_pe) RETURNING * INTO b;
  ELSE
    UPDATE public.ga_utility_bills SET store_id = v_store, location_name = v_loc, expense_type = v_type, billing_month = v_month, provider_name = v_provider, service_label = v_label,
      service_identifier = v_ident, account_number = v_account, equipment_serial = v_serial, amount = v_amount, electricity_kwh = v_kwh, due_date = v_due, paid_at = v_paid, reference_no = v_ref, notes = v_notes,
      service_period_start = v_ps, service_period_end = v_pe
     WHERE id = c.id RETURNING * INTO b;
  END IF;

  -- GAUP-BEGIN
  IF jsonb_exists(p, 'payee_vendor_id') THEN
    DECLARE
      v_payee uuid := public.ga_pay_uuid(p ->> 'payee_vendor_id', '繳費單位', false);
    BEGIN
      IF v_payee IS DISTINCT FROM b.payee_vendor_id THEN
        IF v_payee IS NOT NULL THEN PERFORM public.ga_ub_check_payee(v_payee); END IF;
        UPDATE public.ga_utility_bills SET payee_vendor_id = v_payee WHERE id = b.id RETURNING * INTO b;
      END IF;
    END;
  END IF;
  -- GAUP-END
  -- GABS-BEGIN
  DECLARE
    v_buyer uuid;
    v_buyer_given boolean := jsonb_exists(p, 'buyer_company_id') AND nullif(btrim(COALESCE(p ->> 'buyer_company_id', '')), '') IS NOT NULL;
  BEGIN
    IF v_buyer_given THEN
      v_buyer := public.ga_pay_uuid(p ->> 'buyer_company_id', '買受人公司', true);
      IF v_buyer IS DISTINCT FROM b.buyer_company_id THEN
        PERFORM public.ga_ub_check_buyer(v_buyer, b.buyer_company_id);
        UPDATE public.ga_utility_bills SET buyer_company_id = v_buyer WHERE id = b.id RETURNING * INTO b;
      END IF;
    ELSIF v_new THEN
      v_buyer := (public.ga_ub_resolve_buyer(b.store_id, b.location_name, b.expense_type, b.service_identifier, b.id) ->> 'company_id')::uuid;
      IF v_buyer IS NOT NULL THEN
        UPDATE public.ga_utility_bills SET buyer_company_id = v_buyer WHERE id = b.id RETURNING * INTO b;
      END IF;
    END IF;
  END;
  -- GABS-END
  -- P1D-BEGIN
  IF v_tax_check THEN
    UPDATE public.ga_utility_bills SET dissolved_check_status = v_chk_status, dissolved_check_summary = v_chk_summary, dissolved_checked_at = now(),
      dissolved_ack_by = CASE WHEN v_chk_status = 'DISSOLVED' THEN v_uid END, dissolved_ack_at = CASE WHEN v_chk_status = 'DISSOLVED' THEN now() END,
      dissolved_ack_tax_id = CASE WHEN v_chk_status = 'DISSOLVED' THEN v_tax END
     WHERE id = b.id RETURNING * INTO b;
  ELSIF v_store_changed AND b.dissolved_check_status IS NOT NULL THEN
    UPDATE public.ga_utility_bills SET dissolved_check_status = NULL, dissolved_check_summary = NULL, dissolved_checked_at = NULL, dissolved_ack_by = NULL, dissolved_ack_at = NULL, dissolved_ack_tax_id = NULL
     WHERE id = b.id RETURNING * INTO b;
  END IF;
  -- P1D-END
  v_anomaly := public.ga_ub_anomaly(b.store_id, b.location_name, b.expense_type, public.ga_ub_ident(b.service_identifier, b.equipment_serial, b.account_number), b.billing_month, b.amount, b.id);
  IF (v_anomaly ->> 'warn')::boolean THEN v_warn := jsonb_build_array(v_anomaly) || v_warn; END IF;
  RETURN jsonb_build_object('ok', true, 'status', CASE WHEN v_new THEN 201 ELSE 200 END, 'data', public.ga_ub_json(b.id), 'anomaly', v_anomaly, 'warnings', v_warn);
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ws_ub_stores()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT public.ga_ub_can_view(v_uid) THEN RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看水電網費的權限'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'today', public.ga_po_today(), 'data', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'store_code', s.store_code, 'store_name', s.store_name, 'short_name', s.short_name, 'is_active', s.is_active) ORDER BY s.is_active DESC, s.store_code)
    FROM public.stores s), '[]'::jsonb));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ga_ub_json(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id', b.id, 'store_id', b.store_id, 'location_name', b.location_name, 'expense_type', b.expense_type, 'billing_month', b.billing_month,
    'provider_name', b.provider_name, 'service_label', b.service_label, 'service_identifier', b.service_identifier, 'account_number', b.account_number,
    'equipment_serial', b.equipment_serial, 'amount', b.amount, 'electricity_kwh', b.electricity_kwh, 'due_date', b.due_date, 'paid_at', b.paid_at,
    'reference_no', b.reference_no, 'notes', b.notes, 'created_at', b.created_at, 'updated_at', b.updated_at,
    'created_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = b.created_by),
    'updated_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = b.updated_by),
    'deleted_at', b.deleted_at, 'deletion_reason', b.deletion_reason,
    'deleted_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = b.deleted_by),
    'status', CASE WHEN b.deleted_at IS NOT NULL THEN 'deleted' WHEN b.paid_at IS NOT NULL THEN 'paid' WHEN public.ga_ub_is_overdue(b.paid_at, b.due_date, b.deleted_at) THEN 'overdue' ELSE 'unpaid' END,
    'overdue', public.ga_ub_is_overdue(b.paid_at, b.due_date, b.deleted_at),
    'store', (SELECT jsonb_build_object('id', s.id, 'store_code', s.store_code, 'store_name', s.store_name, 'short_name', s.short_name, 'is_active', s.is_active) FROM public.stores s WHERE s.id = b.store_id))
  -- GAUP-BEGIN
  || public.ga_ub_json_ext(b.id)
  -- GAUP-END
  -- P1D-BEGIN
  || public.ga_ub_dissolved_json(b.id)
  -- P1D-END
  FROM public.ga_utility_bills b WHERE b.id = p_id;
$function$;

-- 4.4 看統編歷史（水電檢視／管理，或組織管理的門市沿革維護）：回該門市的統編歷史與「統編對應到的啟用中公司」（閉店門市登錄帳單時的買受人選項）。
CREATE OR REPLACE FUNCTION public.ga_ws_store_tax_history(p_store_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  s public.stores%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT (public.ga_ub_can_view(v_uid) OR public.has_permission(v_uid, 'store.manage') OR public.has_permission(v_uid, 'store.store.clone')) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有查看門市統一編號歷史的權限');
  END IF;
  IF p_store_id IS NULL THEN RETURN public.ga_rq_err(400, 'STORE_FORMAT', '請選擇門市'); END IF;
  SELECT * INTO s FROM public.stores WHERE id = p_store_id;
  IF NOT FOUND THEN RETURN public.ga_rq_err(404, 'STORE_NOT_FOUND', '找不到這間門市'); END IF;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object(
    'store', jsonb_build_object('id', s.id, 'store_code', s.store_code, 'store_name', s.store_name, 'short_name', s.short_name, 'is_active', s.is_active),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'tax_id', t.tax_id, 'buyer_company_id', t.buyer_company_id, 'company_name', c.name, 'effective_from', t.effective_from,
        'effective_to', t.effective_to, 'is_current', t.effective_to IS NULL, 'source', t.source, 'note', t.note, 'version', md5(to_jsonb(t)::text))
        ORDER BY (t.effective_to IS NULL) DESC, t.effective_to DESC NULLS LAST, t.effective_from DESC NULLS LAST, t.tax_id)
        FROM public.ga_store_tax_ids t LEFT JOIN public.ga_buyer_companies c ON c.id = t.buyer_company_id WHERE t.store_id = p_store_id), '[]'::jsonb),
    'companies', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'tax_id', c.tax_id, 'is_default', c.is_default) ORDER BY c.is_default DESC, c.sort_order, c.name)
        FROM public.ga_buyer_companies c WHERE c.is_active AND c.tax_id IN (SELECT t.tax_id FROM public.ga_store_tax_ids t WHERE t.store_id = p_store_id)), '[]'::jsonb)));
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- 4.5 補登舊統編（組織管理的門市沿革維護權限：store.manage 或 store.store.clone）。payload：tax_id、effective_from、effective_to（空＝使用中）、note。
CREATE OR REPLACE FUNCTION public.ga_ws_store_tax_add(p_store_id uuid, p_payload jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  p jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_from date;
  v_to date;
BEGIN
  IF v_uid IS NULL THEN RETURN public.ga_rq_err(401, 'AUTH_REQUIRED', '請先登入'); END IF;
  IF NOT (public.has_permission(v_uid, 'store.manage') OR public.has_permission(v_uid, 'store.store.clone')) THEN
    RETURN public.ga_rq_err(403, 'PERMISSION_DENIED', '沒有補登門市統一編號的權限（需要組織管理的門市沿革維護權限）');
  END IF;
  IF jsonb_typeof(p) <> 'object' THEN RETURN public.ga_rq_err(400, 'BAD_PAYLOAD', '送出的資料格式錯誤'); END IF;
  v_from := public.ga_ub_date(nullif(btrim(COALESCE(p ->> 'effective_from', '')), ''), '使用起日');
  v_to := public.ga_ub_date(nullif(btrim(COALESCE(p ->> 'effective_to', '')), ''), '使用迄日');
  PERFORM public.ga_store_tax_add_core(p_store_id, p ->> 'tax_id', v_from, v_to, p ->> 'note', v_uid);
  RETURN public.ga_ws_store_tax_history(p_store_id);
EXCEPTION WHEN OTHERS THEN
  RETURN public.ga_rq_catch(SQLERRM, SQLSTATE);
END;
$function$;

-- ================================================================ 5. 組織門市：搬遷、補建沿革、補登統編
CREATE OR REPLACE FUNCTION public.workspace_store_mutate(p_actor uuid, p_request uuid, p_operation text, p_data jsonb, p_expected text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE old stores%rowtype; saved stores%rowtype; hist store_relocation_history%rowtype; cache workspace_store_requests%rowtype; sid uuid; output jsonb;
 v_new_tax text; v_old_tax text; v_cur_tax text; v_company uuid; v_map uuid; v_name text; v_taxrow ga_store_tax_ids%rowtype; v_date date; v_tax_changed boolean := false;
BEGIN
 LOCK TABLE stores IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE store_relocation_history IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO cache FROM workspace_store_requests WHERE request_id=p_request;
 IF FOUND THEN
  IF cache.actor_id<>p_actor OR cache.operation<>p_operation OR cache.payload IS DISTINCT FROM p_data THEN RAISE EXCEPTION 'WORKSPACE_REQUEST_REUSED'; END IF;
  RETURN cache.result;
 END IF;
 IF p_operation='create' THEN
  INSERT INTO stores(store_code,store_name,is_franchise,short_name,hr_store_code,manager_name,address,phone,gps_latitude,gps_longitude)
  VALUES(p_data->>'store_code',p_data->>'store_name',(p_data->>'is_franchise')::boolean,p_data->>'short_name',p_data->>'hr_store_code',p_data->>'manager_name',p_data->>'address',p_data->>'phone',(p_data->>'gps_latitude')::numeric,(p_data->>'gps_longitude')::numeric) RETURNING * INTO saved;sid:=saved.id;
 ELSE
  sid:=(p_data->>'id')::uuid;SELECT * INTO old FROM stores WHERE id=sid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
  IF p_operation='history-delete' THEN
   SELECT * INTO hist FROM store_relocation_history WHERE id=(p_data->>'history_id')::uuid AND store_id=sid FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
   IF md5(to_jsonb(hist)::text) IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'WORKSPACE_CONFLICT'; END IF;
   DELETE FROM store_relocation_history WHERE id=hist.id;
  ELSIF p_operation='tax-delete' THEN
   -- P1D：只能刪手動補登的統編紀錄（搬遷與買受人對照產生的由搬遷或對照調整）。
   SELECT * INTO v_taxrow FROM ga_store_tax_ids WHERE id=(p_data->>'tax_row_id')::uuid AND store_id=sid FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'WORKSPACE_NOT_FOUND'; END IF;
   IF md5(to_jsonb(v_taxrow)::text) IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'WORKSPACE_CONFLICT'; END IF;
   -- 手動補登的可刪；補建沿革時補上的歷史區間（RELOCATION、已有結束日）填錯時也可刪。使用中的區間與買受人對照產生的紀錄不能刪。
   IF NOT (v_taxrow.source='MANUAL' OR (v_taxrow.source='RELOCATION' AND v_taxrow.effective_to IS NOT NULL)) THEN PERFORM public.ga_rq_raise(409,'TAX_ROW_NOT_MANUAL','只能刪除手動補登或補建沿革補上的歷史統一編號紀錄；使用中的統一編號與買受人對照產生的紀錄，請用搬遷或買受人對照調整'); END IF;
   DELETE FROM ga_store_tax_ids WHERE id=v_taxrow.id;
  ELSE
   IF md5(to_jsonb(old)::text) IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'WORKSPACE_CONFLICT'; END IF;
   IF p_operation='edit' THEN
    UPDATE stores SET store_name=p_data->>'store_name',is_franchise=(p_data->>'is_franchise')::boolean,short_name=p_data->>'short_name',hr_store_code=p_data->>'hr_store_code',manager_name=p_data->>'manager_name',address=p_data->>'address',phone=p_data->>'phone',gps_latitude=(p_data->>'gps_latitude')::numeric,gps_longitude=(p_data->>'gps_longitude')::numeric,is_active=(p_data->>'is_active')::boolean,updated_at=clock_timestamp() WHERE id=sid;
   ELSIF p_operation='relocate' THEN
    IF NOT old.is_active THEN RAISE EXCEPTION 'WORKSPACE_INACTIVE'; END IF;
    -- P1D：新統編（選填）。沒填就完全不動統編與對照；填了且和目前不同才算統編有變更。
    v_new_tax:=public.ga_store_tax_clean(p_data->>'new_tax_id','新統一編號');
    v_cur_tax:=public.ga_store_tax_current(sid);
    v_tax_changed:=v_new_tax IS NOT NULL AND v_new_tax IS DISTINCT FROM v_cur_tax;
    IF ROW(old.store_code,old.store_name,old.short_name,old.hr_store_code,old.manager_name) IS NOT DISTINCT FROM ROW(p_data->>'new_store_code',p_data->>'new_store_name',p_data->>'new_short_name',p_data->>'new_hr_store_code',p_data->>'new_manager_name') AND NOT v_tax_changed THEN RAISE EXCEPTION 'WORKSPACE_NO_CHANGE'; END IF;
    v_date:=(p_data->>'relocation_date')::date;
    IF v_tax_changed THEN
     SELECT c.id INTO v_company FROM ga_buyer_companies c WHERE c.tax_id=v_new_tax AND c.is_active ORDER BY c.is_default DESC,c.created_at LIMIT 1;
     IF v_company IS NULL THEN
      v_name:=nullif(btrim(COALESCE(p_data->>'new_company_name','')),'');
      IF v_name IS NULL THEN PERFORM public.ga_rq_raise(400,'COMPANY_NAME_REQUIRED','這個統一編號還沒有對應的買受人公司，請同時填寫新公司名稱'); END IF;
      IF char_length(v_name)>100 THEN PERFORM public.ga_rq_raise(400,'FIELD_TOO_LONG','公司名稱不可超過 100 個字'); END IF;
      INSERT INTO ga_buyer_companies(name,tax_id,is_default,sort_order,created_by,updated_by) VALUES(v_name,v_new_tax,false,0,p_actor,p_actor) RETURNING id INTO v_company;
      INSERT INTO ga_buyer_company_events(company_id,event_type,actor_id,idempotency_key,payload) VALUES(v_company,'create',p_actor,'store-relocate:'||p_request::text,jsonb_build_object('name',v_name,'tax_id',v_new_tax,'is_default',false,'reason','relocation','store_id',sid));
     END IF;
     PERFORM public.ga_store_tax_apply_relocation(sid,v_new_tax,v_company,v_date,p_actor,p_data->>'note');
     SELECT m.buyer_company_id INTO v_map FROM ga_buyer_company_stores m WHERE m.store_id=sid;
     IF v_map IS DISTINCT FROM v_company THEN
      INSERT INTO ga_buyer_company_store_events(store_id,from_company_id,to_company_id,event_type,actor_id,payload) VALUES(sid,v_map,v_company,CASE WHEN v_map IS NULL THEN 'set' ELSE 'move' END,p_actor,jsonb_build_object('reason','relocation','tax_id',v_new_tax,'relocation_date',v_date));
      INSERT INTO ga_buyer_company_stores(store_id,buyer_company_id,created_by,updated_by) VALUES(sid,v_company,p_actor,p_actor)
      ON CONFLICT (store_id) DO UPDATE SET buyer_company_id=EXCLUDED.buyer_company_id,updated_by=p_actor,updated_at=clock_timestamp();
     END IF;
    END IF;
    v_old_tax:=CASE WHEN v_tax_changed AND v_cur_tax IS NOT NULL AND public.ga_vd_tax_checksum_ok(v_cur_tax) THEN v_cur_tax END;
    UPDATE stores SET store_code=p_data->>'new_store_code',store_name=p_data->>'new_store_name',short_name=p_data->>'new_short_name',hr_store_code=p_data->>'new_hr_store_code',manager_name=p_data->>'new_manager_name',updated_at=clock_timestamp() WHERE id=sid;
    INSERT INTO store_relocation_history(store_id,relocation_date,old_store_code,new_store_code,old_store_name,new_store_name,old_short_name,new_short_name,old_hr_store_code,new_hr_store_code,old_manager_name,new_manager_name,note,created_by,old_tax_id,new_tax_id)
    VALUES(sid,v_date,old.store_code,p_data->>'new_store_code',old.store_name,p_data->>'new_store_name',old.short_name,p_data->>'new_short_name',old.hr_store_code,p_data->>'new_hr_store_code',old.manager_name,p_data->>'new_manager_name',p_data->>'note',p_actor,v_old_tax,CASE WHEN v_tax_changed THEN v_new_tax END);
   ELSIF p_operation='history-add' THEN
    v_old_tax:=public.ga_store_tax_clean(p_data->>'old_tax_id','舊統一編號');
    v_new_tax:=public.ga_store_tax_clean(p_data->>'new_tax_id','新統一編號');
    v_date:=(p_data->>'relocation_date')::date;
    INSERT INTO store_relocation_history(store_id,relocation_date,old_store_code,new_store_code,old_store_name,new_store_name,old_short_name,new_short_name,old_hr_store_code,new_hr_store_code,old_manager_name,new_manager_name,note,created_by,old_tax_id,new_tax_id)
    VALUES(sid,v_date,p_data->>'old_store_code',p_data->>'new_store_code',p_data->>'old_store_name',p_data->>'new_store_name',p_data->>'old_short_name',p_data->>'new_short_name',p_data->>'old_hr_store_code',p_data->>'new_hr_store_code',p_data->>'old_manager_name',p_data->>'new_manager_name',p_data->>'note',p_actor,v_old_tax,v_new_tax);
    -- P1D：補建沿革只補登歷史統編，不改目前門市主檔與買受人對照。
    PERFORM public.ga_store_tax_apply_history(sid,v_old_tax,v_new_tax,v_date,p_actor);
   ELSIF p_operation='tax-add' THEN
    -- P1D：補登舊統編（手動區間）；不改門市主檔與對照。
    PERFORM public.ga_store_tax_add_core(sid,p_data->>'tax_id',nullif(p_data->>'effective_from','')::date,nullif(p_data->>'effective_to','')::date,p_data->>'note',p_actor);
   ELSE RAISE EXCEPTION 'WORKSPACE_INVALID_OPERATION'; END IF;
  END IF;
 END IF;
 output:=jsonb_build_object('id',sid,'success',true);
 INSERT INTO workspace_store_requests(request_id,actor_id,operation,payload,result) VALUES(p_request,p_actor,p_operation,p_data,output);
 RETURN output;
END $function$;

-- 5.2 組織管理頁用：門市統編歷史清單（只給 service_role；版本＝整列 md5，刪除補登紀錄時比對）。
CREATE OR REPLACE FUNCTION public.workspace_store_tax_ids(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(to_jsonb(t) || jsonb_build_object('version', md5(to_jsonb(t)::text), 'company_name', c.name, 'is_current', t.effective_to IS NULL)
    ORDER BY (t.effective_to IS NULL) DESC, t.effective_to DESC NULLS LAST, t.effective_from DESC NULLS LAST, t.tax_id), '[]'::jsonb)
  FROM public.ga_store_tax_ids t LEFT JOIN public.ga_buyer_companies c ON c.id = t.buyer_company_id WHERE t.store_id = p_id;
$function$;
-- 5.3 組織管理頁用：統編對應的啟用中買受人公司名稱（搬遷視窗判斷要不要填新公司名稱）。
CREATE OR REPLACE FUNCTION public.workspace_store_buyer_by_tax(p_tax text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE((SELECT jsonb_build_object('id', c.id, 'name', c.name, 'tax_id', c.tax_id) FROM public.ga_buyer_companies c WHERE c.tax_id = p_tax AND c.is_active ORDER BY c.is_default DESC, c.created_at LIMIT 1), 'null'::jsonb);
$function$;

-- ================================================================ 6. 權限
DO $g$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('ga_ws_store_tax_history', 'ga_ws_store_tax_add') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
            AND p.proname IN ('ga_store_tax_sync_from_map', 'ga_store_tax_clean', 'ga_store_tax_current', 'ga_store_tax_add_core', 'ga_store_tax_apply_relocation', 'ga_store_tax_apply_history', 'ga_ub_dissolved_json', 'workspace_store_tax_ids', 'workspace_store_buyer_by_tax') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
  -- 觸發器函式與被 ga_ws_* 內部呼叫的函式要讓 authenticated 的 SECURITY DEFINER 呼叫鏈可用：這些函式本身是 SECURITY DEFINER，由擁有者身分執行，不需要 authenticated 有 EXECUTE。
END $g$;

COMMIT;
