-- 補丁 172 預檢（唯讀，只有一個 SELECT；不呼叫任何自訂函式）。
-- guard 五列都應為「前一版（可套用）」或「172 版」；default_unit 欄位套用前應為 0。
SELECT 'guard' AS kind, 'ga_wo_row' AS item,
  COALESCE((SELECT CASE md5(replace(prosrc, E'\r', '')) WHEN '75a267a653fda650fa46729e0be502fd' THEN '前一版（可套用）' WHEN 'ffedb1d935376380c886886039b3d159' THEN '172 版（已套用過）' ELSE '不明版本，套用會中止' END
    FROM pg_proc WHERE oid = to_regprocedure('public.ga_wo_row(uuid,boolean)')), '函式不存在') AS value
UNION ALL SELECT 'guard' AS kind, 'ga_po_data' AS item,
  COALESCE((SELECT CASE md5(replace(prosrc, E'\r', '')) WHEN 'bd012a25b5ddc4f3d94632c6dc9e4ebc' THEN '前一版（可套用）' WHEN '4bb06976f5ea05cb4a2b814c11ffc82a' THEN '172 版（已套用過）' ELSE '不明版本，套用會中止' END
    FROM pg_proc WHERE oid = to_regprocedure('public.ga_po_data(uuid)')), '函式不存在') AS value
UNION ALL SELECT 'guard' AS kind, 'ga_ws_wo_summary' AS item,
  COALESCE((SELECT CASE md5(replace(prosrc, E'\r', '')) WHEN '4c23dd436b7f514d46e65283ae731a68' THEN '前一版（可套用）' WHEN 'd47e5fd866855a6ff4944666a83efa20' THEN '172 版（已套用過）' ELSE '不明版本，套用會中止' END
    FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_wo_summary(jsonb)')), '函式不存在') AS value
UNION ALL SELECT 'guard' AS kind, 'ga_ws_wo_list' AS item,
  COALESCE((SELECT CASE md5(replace(prosrc, E'\r', '')) WHEN 'c46acc11b83c0c2f32bda33e8658862c' THEN '前一版（可套用）' WHEN '03633f22cc624e171d0d695774e9cc7c' THEN '172 版（已套用過）' ELSE '不明版本，套用會中止' END
    FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_wo_list(jsonb,integer,integer)')), '函式不存在') AS value
UNION ALL SELECT 'guard' AS kind, 'ga_ws_property_opening_import' AS item,
  COALESCE((SELECT CASE md5(replace(prosrc, E'\r', '')) WHEN 'f5b8bb8e75acad5c8b0541fc10841621' THEN '前一版（可套用）' WHEN '94ccf103600c674f230d08d79eb32a49' THEN '172 版（已套用過）' ELSE '不明版本，套用會中止' END
    FROM pg_proc WHERE oid = to_regprocedure('public.ga_ws_property_opening_import(jsonb,text,text,boolean)')), '函式不存在') AS value
UNION ALL SELECT 'prereq', 'ga_item_categories.default_unit 欄位數', (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_item_categories' AND column_name = 'default_unit')
UNION ALL SELECT 'info', '品類總數', (SELECT count(*)::text FROM public.ga_item_categories)
UNION ALL SELECT 'info', '不在單位表的品類（會維持「台」）', (SELECT COALESCE(string_agg(code, ',' ORDER BY code), '無') FROM public.ga_item_categories WHERE code NOT IN ('COMP', 'HDDX', 'KEYB', 'KMSE', 'MONI', 'MOUS', 'NASS', 'PHON', 'POSM', 'PRNT', 'REFR', 'USBD', 'BINS', 'BOXS', 'SCIS', 'SPON', 'STAP', 'TRAY', 'BAGS', 'CLIP', 'CLNR', 'PAPR', 'PENS', 'TAPE', 'ADPT', 'EXTC', 'HDMI', 'LANC', 'TELC', 'ARCH', 'BANR', 'DECO', 'FLAG', 'PROP', 'ACCD', 'KEYS', 'MAGK', 'PSTP', 'RSTP', 'SECD', 'AIRC', 'CNTR', 'RENO', 'SIGN'))
UNION ALL SELECT 'info', '有簡稱且與公司抬頭不同的門市數（顯示會改變）', (SELECT count(*)::text FROM public.stores WHERE NULLIF(short_name, '') IS NOT NULL AND short_name IS DISTINCT FROM store_name);
