-- 補丁 171 預檢（唯讀，只有一個 SELECT；不呼叫任何自訂函式，只讀系統目錄與資料表）。
-- 看：guard（目前 health 本文 md5 屬於哪一版）、前置欄位／資料表是否存在、E／F 修正會影響到的人數預估（近似：用資料表直接算，與套用後健檢數字可能略有出入，僅供參考）。
SELECT 'guard' AS kind,
  CASE md5(replace(prosrc,E'\r',''))
   WHEN '011937e8dfa259c9025ac776fe42c21b' THEN '166 版（可套用）'
   WHEN 'b799bc0d5be327c600a5fa41bb8be419' THEN '171 版（已套用過）'
   ELSE '不明版本，套用會中止' END AS key,
  1 AS n
FROM pg_proc WHERE oid=to_regprocedure('public.workspace_employee_health(text)')
UNION ALL SELECT 'prereq','store_employees.last_movement_date／last_movement_type 存在', (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='store_employees' AND column_name IN('last_movement_date','last_movement_type'))
UNION ALL SELECT 'prereq','store_transfer_requests 存在', (to_regclass('public.store_transfer_requests') IS NOT NULL)::int
UNION ALL SELECT 'info','已確認且生效日晚於今天的調店申請筆數', (SELECT count(*) FROM store_transfer_requests WHERE status='confirmed' AND effective_date>(now() AT TIME ZONE 'Asia/Taipei')::date)
UNION ALL SELECT 'info','未來生效（晚於今天）的 store_transfer 異動筆數', (SELECT count(*) FROM employee_movement_history WHERE movement_type='store_transfer' AND movement_date>(now() AT TIME ZONE 'Asia/Taipei')::date)
UNION ALL SELECT 'info','近 2 個月內離職異動筆數', (SELECT count(*) FROM employee_movement_history WHERE movement_type='resignation' AND movement_date>=((now() AT TIME ZONE 'Asia/Taipei')::date - interval '2 months'));
