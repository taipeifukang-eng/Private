-- 唯讀預檢：建立 monthly_staff_status(store_id,year_month,employee_code) 唯一索引之前，先列出會擋住的重複列（正式區套資料層補丁前必跑）。
-- 1) 完全相同的重複（會讓唯一索引建立失敗）
SELECT store_id, year_month, employee_code, count(*) AS n
FROM public.monthly_staff_status WHERE employee_code IS NOT NULL
GROUP BY 1,2,3 HAVING count(*) > 1;
-- 2) 大小寫或前後空白不同才重複（索引擋不住，但初始化函式視為同一人）
SELECT store_id, year_month, upper(btrim(employee_code)) AS code_norm, count(*) AS n, array_agg(employee_code) AS raw_codes
FROM public.monthly_staff_status WHERE employee_code IS NOT NULL
GROUP BY 1,2,3 HAVING count(*) > 1 AND count(DISTINCT employee_code) > 1;
