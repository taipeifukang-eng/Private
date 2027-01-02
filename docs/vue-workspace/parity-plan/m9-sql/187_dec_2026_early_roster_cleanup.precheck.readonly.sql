-- 唯讀預檢（補丁 187，只有 SELECT）：ok 應全為 true 才可套用主檔；detail 供核對。
WITH expected(store_code, employee_code) AS (VALUES
  ('0004','FKPT070'),('0015B','FKF01507'),('0032','FKPT072'),
  ('0048','FK0954'),('0048','FK0957'),('0048','FK0855'),('0048','FK0389'),
  ('0019','FK1309'),('0019','FK1295'),('0019','FK0602'),('0019','FK0780'),('0019','FK1103'),('0019','FK1233'),('0019','FK0389'),
  ('0064','FK0882'),('0064','FK1137'),('0064','FK1085')),
cur AS (SELECT m.id, s.store_code::text AS store_code, m.store_id, m.employee_code::text AS employee_code, m.status,
               m.monthly_transport_expense, m.is_manually_added
        FROM public.monthly_staff_status m JOIN public.stores s ON s.id = m.store_id WHERE m.year_month = '2026-12'),
sums AS (SELECT s.store_code::text AS store_code, x.store_status, x.submitted_at, x.confirmed_at
         FROM public.monthly_store_summary x JOIN public.stores s ON s.id = x.store_id WHERE x.year_month = '2026-12')
SELECT item, ok, detail FROM (
SELECT 1 n, '2026-12 名單恰為指定的 17 列' item,
  (SELECT count(*) FROM cur) = 17
  AND NOT EXISTS (SELECT store_code, employee_code FROM expected EXCEPT SELECT store_code, employee_code FROM cur)
  AND NOT EXISTS (SELECT store_code, employee_code FROM cur EXCEPT SELECT store_code, employee_code FROM expected) ok,
  format('現有 %s 列；缺：%s；多：%s', (SELECT count(*) FROM cur),
    coalesce((SELECT string_agg(store_code||':'||employee_code, ',') FROM (SELECT store_code, employee_code FROM expected EXCEPT SELECT store_code, employee_code FROM cur) a), '無'),
    coalesce((SELECT string_agg(store_code||':'||employee_code, ',') FROM (SELECT store_code, employee_code FROM cur EXCEPT SELECT store_code, employee_code FROM expected) b), '無')) detail
UNION ALL SELECT 2, '沒有已確認的名單或月摘要',
  NOT EXISTS (SELECT 1 FROM cur WHERE status = 'confirmed') AND NOT EXISTS (SELECT 1 FROM sums WHERE store_status = 'confirmed' OR confirmed_at IS NOT NULL), NULL
UNION ALL SELECT 3, '已送審的月摘要只有 0019、0064',
  (SELECT string_agg(store_code, ',' ORDER BY store_code) FROM sums WHERE store_status = 'submitted') IS NOT DISTINCT FROM '0019,0064',
  format('摘要共 %s 列；已送審：%s', (SELECT count(*) FROM sums), coalesce((SELECT string_agg(store_code, ',' ORDER BY store_code) FROM sums WHERE store_status = 'submitted'), '無'))
UNION ALL SELECT 4, 'monthly_init_runs 沒有 2026-12 非預覽紀錄',
  NOT EXISTS (SELECT 1 FROM public.monthly_init_runs WHERE year_month = '2026-12' AND NOT dry_run),
  (SELECT string_agg(mode||'@'||started_at::text, ', ' ORDER BY started_at) FROM public.monthly_init_runs WHERE year_month = '2026-12' AND NOT dry_run)
UNION ALL SELECT 5, '沒有績效明細參照（外鍵是 CASCADE）',
  NOT EXISTS (SELECT 1 FROM public.monthly_performance_details WHERE staff_status_id IN (SELECT id FROM cur)), NULL
UNION ALL SELECT 6, '指向名單列的外鍵只有已知的兩張表',
  NOT EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND confrelid = 'public.monthly_staff_status'::regclass
              AND conrelid NOT IN ('public.monthly_performance_details'::regclass, 'public.employee_purchase_sales'::regclass)),
  (SELECT string_agg(conrelid::regclass::text, ', ') FROM pg_constraint WHERE contype = 'f' AND confrelid = 'public.monthly_staff_status'::regclass)
UNION ALL SELECT 7, '名單表沒有 DELETE 觸發器',
  NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND NOT tgisinternal AND (tgtype & 8) = 8),
  (SELECT string_agg(tgname, ', ' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND NOT tgisinternal)
UNION ALL SELECT 8, '參考：會一併處理的參照筆數（員購／覆核／調整記錄／交通費暫存）', true,
  format('員購 %s、覆核 %s、調整記錄 %s、暫存 %s；有交通費的名單列 %s、手動新增 %s',
    (SELECT count(*) FROM public.employee_purchase_sales WHERE matched_staff_status_id IN (SELECT id FROM cur)),
    (SELECT count(*) FROM public.monthly_staff_recheck WHERE monthly_staff_status_id IN (SELECT id FROM cur)),
    (SELECT count(*) FROM public.monthly_staff_adjustment_log WHERE monthly_staff_status_id IN (SELECT id FROM cur)),
    (SELECT count(*) FROM public.monthly_transport_pending p WHERE p.merged_status_id IN (SELECT id FROM cur)),
    (SELECT count(*) FROM cur WHERE coalesce(monthly_transport_expense,0) <> 0),
    (SELECT count(*) FROM cur WHERE coalesce(is_manually_added,false)))
UNION ALL SELECT 9, '尚未套用過（沒有 187 備份表）', to_regclass('public._m9_backup_187_mss') IS NULL, NULL
UNION ALL SELECT 10, '參考：這些列上有值的獎金、費用、備註欄位（刪除後重建不會帶回，只留在備份表）', true,
  coalesce((SELECT string_agg(c.store_code||':'||c.employee_code||' '||e.k||'='||left(e.v, 40), '；' ORDER BY c.store_code, c.employee_code, e.k)
    FROM cur c JOIN public.monthly_staff_status m ON m.id = c.id CROSS JOIN LATERAL jsonb_each_text(to_jsonb(m)) AS e(k, v)
    WHERE e.k ~ '(bonus|allowance|expense|notes)' AND e.k !~ '^has_' AND e.v IS NOT NULL AND e.v !~ '^(0(\.0+)?|false|\[\]|\{\})?$'), '無')
) t ORDER BY n;
