-- DEV 遷移（＝正式區補丁 172，程式碼相同）：總務店名改用簡稱＋期初建檔單位依品類。
-- 店名：ga_wo_row、ga_ws_wo_summary、ga_po_data（target_store_name）改用 COALESCE(NULLIF(short_name, ''), store_name)；store_name 是公司抬頭，short_name 才是店名。
-- 單位：ga_item_categories 新增 default_unit，期初建檔新建料件依品類帶單位（原本寫死「台」）；既有料件與品號不改。
-- 以目前最新函式本文為底只改必要片段（124／125／37／120＋128）；舊定義備份到 ga_m7m8_function_backups（鍵 ga_172:）。可重複執行。還原：同名 .rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ga_m7m8_function_backups (
  name text PRIMARY KEY,
  definition text NOT NULL,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_m7m8_function_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_m7m8_function_backups FROM PUBLIC, anon, authenticated;

-- 前置與 md5 守衛：五支函式本文（忽略 CR）只能是「前一版」或「本版」，不符整支中止、不做任何修改
DO $pre$
DECLARE r record; v text;
BEGIN
  IF to_regclass('public.ga_item_categories') IS NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少 ga_item_categories'; END IF;
  FOR r IN SELECT * FROM (VALUES
    ('ga_wo_row', 'public.ga_wo_row(uuid,boolean)', '75a267a653fda650fa46729e0be502fd', 'ffedb1d935376380c886886039b3d159'),
    ('ga_po_data', 'public.ga_po_data(uuid)', 'bd012a25b5ddc4f3d94632c6dc9e4ebc', '4bb06976f5ea05cb4a2b814c11ffc82a'),
    ('ga_ws_wo_summary', 'public.ga_ws_wo_summary(jsonb)', '4c23dd436b7f514d46e65283ae731a68', 'd47e5fd866855a6ff4944666a83efa20'),
    ('ga_ws_wo_list', 'public.ga_ws_wo_list(jsonb,integer,integer)', 'c46acc11b83c0c2f32bda33e8658862c', '03633f22cc624e171d0d695774e9cc7c'),
    ('ga_ws_property_opening_import', 'public.ga_ws_property_opening_import(jsonb,text,text,boolean)', 'f5b8bb8e75acad5c8b0541fc10841621', '94ccf103600c674f230d08d79eb32a49')
  ) AS t(nm, sig, old_md5, new_md5) LOOP
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.sig);
    IF v IS NULL OR v NOT IN (r.old_md5, r.new_md5) THEN RAISE EXCEPTION '% 不是預期版本（md5=%），已中止、未改任何東西', r.nm, v; END IF;
  END LOOP;
END $pre$;

-- ---------------------------------------------------------------- 1. 品類預設單位
-- 只在欄位第一次建立時填值（重跑不會蓋掉之後人工調整過的單位）；表外品類維持「台」。
DO $col$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name = 'default_unit') THEN
    RAISE NOTICE 'ga_item_categories.default_unit 已存在，不重填';
    RETURN;
  END IF;
  ALTER TABLE public.ga_item_categories ADD COLUMN default_unit text NOT NULL DEFAULT '台';
  UPDATE public.ga_item_categories c SET default_unit = u.unit
    FROM (VALUES
      ('HDDX', '個'), ('KEYB', '個'), ('KMSE', '組'), ('MOUS', '個'), ('PHON', '支'), ('USBD', '支'),
      ('BINS', '個'), ('BOXS', '個'), ('SCIS', '把'), ('SPON', '支'), ('STAP', '支'), ('TRAY', '個'),
      ('BAGS', '包'), ('CLIP', '盒'), ('CLNR', '瓶'), ('PAPR', '包'), ('PENS', '支'), ('TAPE', '捲'),
      ('ADPT', '個'), ('EXTC', '條'), ('HDMI', '條'), ('LANC', '條'), ('TELC', '條'), ('ARCH', '座'),
      ('BANR', '條'), ('DECO', '個'), ('FLAG', '支'), ('PROP', '個'), ('ACCD', '張'), ('KEYS', '支'),
      ('MAGK', '個'), ('PSTP', '個'), ('RSTP', '個'), ('SECD', '張'), ('CNTR', '組'), ('RENO', '式'),
      ('SIGN', '面')
    ) AS u(code, unit)
   WHERE c.code = u.code;
END $col$;
COMMENT ON COLUMN public.ga_item_categories.default_unit IS '期初建檔新建料件時使用的基本單位';

-- ---------------------------------------------------------------- 2. 函式只改必要片段
-- 讀 pg_get_functiondef 做字串替換：每個舊片段必須恰好出現一次，替換後本文 md5 必須等於本版。
CREATE OR REPLACE FUNCTION pg_temp.ga_172_patch(p_name text, p_sig text, p_new_md5 text, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $patch$
DECLARE
  v_oid oid := to_regprocedure(p_sig);
  v_def text;
  v_md5 text;
  i integer;
BEGIN
  SELECT md5(replace(prosrc, E'\r', '')) INTO v_md5 FROM pg_proc WHERE oid = v_oid;
  IF v_md5 = p_new_md5 THEN
    RAISE NOTICE '% 已是本版，不動', p_name;
    RETURN;
  END IF;
  v_def := pg_get_functiondef(v_oid);
  INSERT INTO public.ga_m7m8_function_backups (name, definition) VALUES ('ga_172:' || p_sig, v_def) ON CONFLICT (name) DO UPDATE SET definition = EXCLUDED.definition, backed_up_at = now();
  FOR i IN 1 .. array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) <> length(p_old[i]) THEN
      RAISE EXCEPTION '函式 % 的預期字串「%」不是恰好一處，已中止、未做任何修改', p_name, left(p_old[i], 60);
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
  SELECT md5(replace(prosrc, E'\r', '')) INTO v_md5 FROM pg_proc WHERE oid = v_oid;
  IF v_md5 <> p_new_md5 THEN RAISE EXCEPTION '函式 % 替換後的 md5 不符（%），已中止', p_name, v_md5; END IF;
END;
$patch$;

SELECT pg_temp.ga_172_patch('ga_wo_row', 'public.ga_wo_row(uuid,boolean)', 'ffedb1d935376380c886886039b3d159',
  ARRAY[$q$'store_name', s.store_name,$q$],
  ARRAY[$q$'store_name', COALESCE(NULLIF(s.short_name, ''), s.store_name),$q$]);

SELECT pg_temp.ga_172_patch('ga_po_data', 'public.ga_po_data(uuid)', '4bb06976f5ea05cb4a2b814c11ffc82a',
  ARRAY[$q$'target_store_name', s.store_name,$q$],
  ARRAY[$q$'target_store_name', COALESCE(NULLIF(s.short_name, ''), s.store_name),$q$]);

SELECT pg_temp.ga_172_patch('ga_ws_wo_summary', 'public.ga_ws_wo_summary(jsonb)', 'd47e5fd866855a6ff4944666a83efa20',
  ARRAY[$q$s.store_code, s.store_name, count(*) AS total$q$,
        $q$GROUP BY s.id, s.store_code, s.store_name) g;$q$],
  ARRAY[$q$s.store_code, COALESCE(NULLIF(s.short_name, ''), s.store_name) AS store_name, count(*) AS total$q$,
        $q$GROUP BY s.id, s.store_code, s.store_name, s.short_name) g;$q$]);

-- 列表關鍵字搜尋：畫面顯示簡稱，搜簡稱要找得到；公司抬頭照舊可搜
SELECT pg_temp.ga_172_patch('ga_ws_wo_list', 'public.ga_ws_wo_list(jsonb,integer,integer)', '03633f22cc624e171d0d695774e9cc7c',
  ARRAY[$q$OR s.store_name ILIKE v_like ESCAPE '\'$q$],
  ARRAY[$q$OR s.store_name ILIKE v_like ESCAPE '\' OR s.short_name ILIKE v_like ESCAPE '\'$q$]);

SELECT pg_temp.ga_172_patch('ga_ws_property_opening_import', 'public.ga_ws_property_opening_import(jsonb,text,text,boolean)', '94ccf103600c674f230d08d79eb32a49',
  ARRAY[$q$o.spec, '台', k.pcode$q$],
  ARRAY[$q$o.spec, (SELECT c2.default_unit FROM ga_item_categories c2 WHERE c2.id = k.cat_id), k.pcode$q$]);

NOTIFY pgrst, 'reload schema';
COMMIT;
