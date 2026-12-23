-- 補丁 172 驗證（唯讀，只有一個 SELECT）。每列 ok 應為 true。

SELECT 'ga_wo_row 為 172 版' AS item, COALESCE((SELECT md5(replace(prosrc, E'\r', '')) = 'ffedb1d935376380c886886039b3d159' FROM pg_proc WHERE oid = to_regprocedure('public.ga_wo_row(uuid,boolean)')), false) AS ok
UNION ALL SELECT 'ga_po_data 為 172 版' AS item, COALESCE((SELECT md5(replace(prosrc, E'\r', '')) = '4bb06976f5ea05cb4a2b814c11ffc82a' FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_data(uuid)')), false) AS ok
UNION ALL SELECT 'ga_ws_wo_summary 為 172 版' AS item, COALESCE((SELECT md5(replace(prosrc, E'\r', '')) = 'd47e5fd866855a6ff4944666a83efa20' FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_wo_summary(jsonb)')), false) AS ok
UNION ALL SELECT 'ga_ws_wo_list 為 172 版' AS item, COALESCE((SELECT md5(replace(prosrc, E'\r', '')) = '03633f22cc624e171d0d695774e9cc7c' FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_wo_list(jsonb,integer,integer)')), false) AS ok
UNION ALL SELECT 'ga_ws_property_opening_import 為 172 版' AS item, COALESCE((SELECT md5(replace(prosrc, E'\r', '')) = '94ccf103600c674f230d08d79eb32a49' FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)')), false) AS ok
UNION ALL SELECT 'default_unit 欄位存在、NOT NULL、預設台', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name = 'default_unit' AND is_nullable = 'NO' AND column_default LIKE '''台''%')
UNION ALL SELECT '單位表內的品類單位全部正確', NOT EXISTS (SELECT 1 FROM public.ga_item_categories c JOIN (VALUES
      ('COMP', '台'), ('HDDX', '個'), ('KEYB', '個'), ('KMSE', '組'), ('MONI', '台'), ('MOUS', '個'),
      ('NASS', '台'), ('PHON', '支'), ('POSM', '台'), ('PRNT', '台'), ('REFR', '台'), ('USBD', '支'),
      ('BINS', '個'), ('BOXS', '個'), ('SCIS', '把'), ('SPON', '支'), ('STAP', '支'), ('TRAY', '個'),
      ('BAGS', '包'), ('CLIP', '盒'), ('CLNR', '瓶'), ('PAPR', '包'), ('PENS', '支'), ('TAPE', '捲'),
      ('ADPT', '個'), ('EXTC', '條'), ('HDMI', '條'), ('LANC', '條'), ('TELC', '條'), ('ARCH', '座'),
      ('BANR', '條'), ('DECO', '個'), ('FLAG', '支'), ('PROP', '個'), ('ACCD', '張'), ('KEYS', '支'),
      ('MAGK', '個'), ('PSTP', '個'), ('RSTP', '個'), ('SECD', '張'), ('AIRC', '台'), ('CNTR', '組'),
      ('RENO', '式'), ('SIGN', '面')
    ) AS u(code, unit) ON u.code = c.code WHERE to_jsonb(c)->>'default_unit' IS DISTINCT FROM u.unit)
UNION ALL SELECT '五支函式的備份都在', (SELECT count(*) = 5 FROM public.ga_m7m8_function_backups WHERE name LIKE 'ga\_172:%');
