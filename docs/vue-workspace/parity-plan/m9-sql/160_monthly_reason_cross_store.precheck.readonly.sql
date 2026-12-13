-- 補丁 160 套用前預檢（唯讀，只有 SELECT）。第 1 段 ok 欄應全為 true 才可套用（套用檔本身也有同樣的守衛，不符會中止）。
-- 第 1 段：前置與函式版本
SELECT '補丁 141：monthly_status CHECK 含 cross_store_support' AS item,
       EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.monthly_staff_status'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%cross_store_support%') AS ok
UNION ALL SELECT '補丁 141：欄位 partial_month_event_date 存在', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status' AND column_name='partial_month_event_date')
UNION ALL SELECT 'workspace_add_monthly_employee 本文為 141 版（ae9c3d5bbe558018b83b995828789d2a）或 160 版（410e7d860d136a14cb2d5636ca17dbee）', COALESCE((SELECT md5(replace(prosrc,E'\r','')) IN ('ae9c3d5bbe558018b83b995828789d2a','410e7d860d136a14cb2d5636ca17dbee') FROM pg_proc WHERE oid=to_regprocedure('public.workspace_add_monthly_employee(uuid,text,uuid,jsonb)')),false)
UNION ALL SELECT '補丁 160 尚無資料備份（0 筆；2 筆代表已套用）', (SELECT count(*) FROM public.monthly_status_fix_backups WHERE patch='160') IN (0,2)
UNION ALL SELECT 'FK0855 2026-01 兩列（0048、0019，狀態 cross_store_support，原因空白或既有調入店／調出店）剛好 2 列',
  (SELECT count(*) FROM public.monthly_staff_status m JOIN public.stores s ON s.id=m.store_id WHERE upper(btrim(m.employee_code))='FK0855' AND m.year_month='2026-01' AND s.store_code IN ('0048','0019') AND m.monthly_status='cross_store_support'
     AND (nullif(btrim(coalesce(m.partial_month_reason,'')),'') IS NULL OR (s.store_code='0048' AND m.partial_month_reason='調入店') OR (s.store_code='0019' AND m.partial_month_reason='調出店') OR m.partial_month_reason='跨店支援')) = 2;

-- 第 2 段：現況（資訊用）
SELECT s.store_code, m.id, m.monthly_status, m.partial_month_reason, m.partial_month_notes, m.partial_month_event_date, m.calculated_block, m.work_days, m.status
FROM public.monthly_staff_status m JOIN public.stores s ON s.id=m.store_id
WHERE upper(btrim(m.employee_code))='FK0855' AND m.year_month='2026-01' ORDER BY s.store_code;

-- 第 3 段：目前正式區原因欄為「跨店支援」的列數（套用前應為 0）
SELECT count(*) AS n_reason_cross_store FROM public.monthly_staff_status WHERE partial_month_reason='跨店支援';
