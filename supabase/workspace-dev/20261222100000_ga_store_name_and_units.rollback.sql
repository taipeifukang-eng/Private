-- 還原 DEV 遷移 20261222100000_ga_store_name_and_units（＝補丁 172 還原）。

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 五支函式換回備份的前一版；已是前一版就跳過（可重複執行）。任何一支不是預期版本就整支中止。
DO $rb$
DECLARE r record; v text; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('ga_wo_row', 'public.ga_wo_row(uuid,boolean)', '75a267a653fda650fa46729e0be502fd', 'ffedb1d935376380c886886039b3d159'),
    ('ga_po_data', 'public.ga_po_data(uuid)', 'bd012a25b5ddc4f3d94632c6dc9e4ebc', '4bb06976f5ea05cb4a2b814c11ffc82a'),
    ('ga_ws_wo_summary', 'public.ga_ws_wo_summary(jsonb)', '4c23dd436b7f514d46e65283ae731a68', 'd47e5fd866855a6ff4944666a83efa20'),
    ('ga_ws_wo_list', 'public.ga_ws_wo_list(jsonb,integer,integer)', 'c46acc11b83c0c2f32bda33e8658862c', '03633f22cc624e171d0d695774e9cc7c'),
    ('ga_ws_property_opening_import', 'public.ga_ws_property_opening_import(jsonb,text,text,boolean)', 'f5b8bb8e75acad5c8b0541fc10841621', '94ccf103600c674f230d08d79eb32a49')
  ) AS t(nm, sig, old_md5, new_md5) LOOP
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.sig);
    IF v = r.old_md5 THEN
      DELETE FROM public.ga_m7m8_function_backups WHERE name = 'ga_172:' || r.sig;
      CONTINUE;
    END IF;
    IF v IS NULL OR v <> r.new_md5 THEN RAISE EXCEPTION '% 不是 172 版（md5=%），不還原、已中止', r.nm, v; END IF;
    SELECT definition INTO d FROM public.ga_m7m8_function_backups WHERE name = 'ga_172:' || r.sig;
    IF d IS NULL THEN RAISE EXCEPTION '找不到 ga_172 的函式備份：%', r.nm; END IF;
    EXECUTE d;
    SELECT md5(replace(prosrc, E'\r', '')) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.sig);
    IF v <> r.old_md5 THEN RAISE EXCEPTION '% 還原後 md5 不符（%），已中止', r.nm, v; END IF;
    DELETE FROM public.ga_m7m8_function_backups WHERE name = 'ga_172:' || r.sig;
  END LOOP;
END $rb$;

-- 函式換回後才拿掉欄位（沒有維護畫面，內容就是上面的單位表；已建立的料件單位不受影響）
ALTER TABLE public.ga_item_categories DROP COLUMN IF EXISTS default_unit;

NOTIFY pgrst, 'reload schema';
COMMIT;
