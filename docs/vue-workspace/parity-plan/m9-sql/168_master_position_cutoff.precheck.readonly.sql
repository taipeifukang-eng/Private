-- 補丁 168 唯讀預檢（只有 SELECT；查正式區請用唯讀工具、一次貼一段）。
-- 內容：函式現行 md5、重複觸發器、最後初始化月份 M 與基準日 D（使用者決定 U2）、擋住 M 的門市、168b 回補候選與逐筆清單、代理店長清單、排程現況。
-- 這份檔不呼叫 168 的新函式，所以套用前後都能跑（M、D 與候選以內嵌 SQL 計算，邏輯與函式相同）。

-- 1) 現行函式 md5（忽略 CR）與新函式／備份表是否存在。舊版應為 auto 0881497951b27535771aee98f50cd7b2（167 版；若是 39c44835… 要先套 167）、sync 92fffda520ee333ec7043d5e5f9d9ef2、apply_due cb74a5923d6e566c5651e7f151bec358、init_month 24696fce644e3fac6b30f421343aab78、movement_delete 90039e3dd616f19973ebd2d9c70a96a1、promotion_save e28ee33069e7ed8a2829ca2cd569adc8。
SELECT p.proname, md5(replace(p.prosrc, E'\r', '')) AS md5 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
 AND p.proname IN ('auto_handle_employee_movement','workspace_employee_master_position_sync','workspace_apply_due_promotions','workspace_roster_init_month','workspace_movement_delete','workspace_promotion_save',
  'workspace_last_initialized_month','workspace_master_position_cutoff','workspace_employee_master_position_candidates','workspace_employee_master_position_sync_all') ORDER BY 1;

-- 2) employee_movement_history 上的觸發器：套用前會有兩個重複的（trg_auto_handle_employee_movement、trigger_auto_handle_movement），168 刪掉 trigger_auto_handle_movement。
SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = 'public.employee_movement_history'::regclass AND NOT tgisinternal ORDER BY tgname;

-- 3) 最後初始化月份 M 與基準日 D（使用者決定 U2：所有營業門市都建了才算）。old_rule_month 是舊規格（最大名單月份），兩者不同代表有門市還沒建。
WITH cur AS (SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') ym),
months AS (SELECT DISTINCT s.year_month AS m FROM public.monthly_staff_status s, cur WHERE s.year_month <= cur.ym),
okm AS (SELECT m FROM months WHERE NOT EXISTS (
  SELECT 1 FROM public.monthly_staff_status p JOIN public.stores st ON st.id = p.store_id
  WHERE p.year_month = to_char((m || '-01')::date - interval '1 month', 'YYYY-MM') AND st.is_active AND st.store_code <> '0000'
    AND EXISTS (SELECT 1 FROM public.store_employees se WHERE se.store_id = p.store_id AND se.is_active)
    AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_status c WHERE c.store_id = p.store_id AND c.year_month = m))),
dd AS (SELECT (SELECT max(m) FROM okm) AS m, (((SELECT max(m) FROM okm) || '-01')::date + interval '1 month - 1 day')::date AS d)
SELECT (SELECT m FROM dd) AS m_u2, (SELECT d FROM dd) AS d_u2, (SELECT max(m) FROM months) AS old_rule_month,
 (SELECT count(*) FROM public.stores WHERE is_active AND store_code <> '0000') AS active_stores;

-- 4) 最近三個月各有多少門市有名單（M 之後若有更新的月份只建了部分門市，不會讓 M 前進）。
SELECT year_month, count(DISTINCT store_id) AS stores, count(*) AS rows FROM public.monthly_staff_status
 WHERE year_month >= to_char(((now() AT TIME ZONE 'Asia/Taipei')::date - interval '3 month'), 'YYYY-MM') GROUP BY 1 ORDER BY 1 DESC;

-- 5) 擋住 M 前進的門市：最新名單月份的上一個月有名單、最新月份沒有、而且主檔還有在職員工的營業門市（空表示沒有）。主檔已沒有在職員工的門市不納入要求（初始化不會替 0 人門市建列）。
WITH cur AS (SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') ym), lm AS (SELECT max(year_month) AS m FROM public.monthly_staff_status, cur WHERE year_month <= cur.ym)
SELECT st.store_code, st.store_name FROM public.stores st, lm WHERE st.is_active AND st.store_code <> '0000'
 AND EXISTS (SELECT 1 FROM public.monthly_staff_status p WHERE p.store_id = st.id AND p.year_month = to_char((lm.m || '-01')::date - interval '1 month', 'YYYY-MM'))
 AND EXISTS (SELECT 1 FROM public.store_employees se WHERE se.store_id = st.id AND se.is_active)
 AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_status c WHERE c.store_id = st.id AND c.year_month = lm.m) ORDER BY 1;

-- 6) 168b 回補候選人數（員編數）與分類。168b 的 v_expected 要填這裡的 total。promotion_date_differs＝主檔 last_promotion_date 與最新有效升職日不同（含空白，多數只是補日期）；revert_future_promotion＝D 之後升職被舊觸發器提前寫入主檔、要退回；acting_to_position＝主檔寫成「代理店長」。
WITH cur AS (SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') ym),
months AS (SELECT DISTINCT s.year_month AS m FROM public.monthly_staff_status s, cur WHERE s.year_month <= cur.ym),
okm AS (SELECT m FROM months WHERE NOT EXISTS (
  SELECT 1 FROM public.monthly_staff_status p JOIN public.stores st ON st.id = p.store_id
  WHERE p.year_month = to_char((m || '-01')::date - interval '1 month', 'YYYY-MM') AND st.is_active AND st.store_code <> '0000'
    AND EXISTS (SELECT 1 FROM public.store_employees se WHERE se.store_id = p.store_id AND se.is_active)
    AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_status c WHERE c.store_id = p.store_id AND c.year_month = m))),
dd AS (SELECT (SELECT max(m) FROM okm) AS m, (((SELECT max(m) FROM okm) || '-01')::date + interval '1 month - 1 day')::date AS d),
codes AS (SELECT DISTINCT employee_code AS c FROM public.employee_movement_history WHERE movement_type = 'promotion' AND new_value IS NOT NULL AND new_value <> '代理店長'),
x AS (SELECT codes.c, e.pos, e.lvl, e.eff_date,
  (SELECT h.old_value FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_old,
  (SELECT h.new_value FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_new,
  (SELECT h.movement_date FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_date
  FROM codes LEFT JOIN LATERAL public.workspace_effective_promotion(codes.c, (SELECT d FROM dd)) e ON true),
cand AS (SELECT x.c AS employee_code, x.pos AS exp_position, x.eff_date AS exp_promotion_date, x.f_old, x.f_new, x.f_date, e.id AS master_id, e.employee_name, e.store_id, e.is_active,
   e.position AS m_position, e.current_position AS m_current_position, e.last_promotion_date AS m_last_promotion_date,
  CASE WHEN x.pos IS NOT NULL AND btrim(coalesce(e.current_position, e.position, '')) = '代理店長' THEN 'acting_to_position'
       WHEN x.pos IS NOT NULL AND e.last_promotion_date IS DISTINCT FROM x.eff_date THEN 'promotion_date_differs'
       WHEN x.pos IS NULL AND x.f_new IS NOT NULL AND coalesce(btrim(x.f_old), '') NOT IN ('', '代理店長') AND e.current_position IS NOT DISTINCT FROM x.f_new THEN 'revert_future_promotion' END AS kind
  FROM x JOIN public.store_employees e ON e.employee_code = x.c AND e.is_active AND coalesce(e.employment_type, 'full_time') <> 'part_time')
SELECT kind, count(DISTINCT employee_code) AS people, count(*) AS master_rows, (SELECT count(DISTINCT employee_code) FROM cand WHERE kind IS NOT NULL) AS total FROM cand WHERE kind IS NOT NULL GROUP BY kind ORDER BY kind;

-- 7) 回補清單（逐筆）：員編、姓名、主檔現值，以及回補後的值與會改什麼（position＝職位會變；date_only＝只補升職日／階段）。
WITH cur AS (SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') ym),
months AS (SELECT DISTINCT s.year_month AS m FROM public.monthly_staff_status s, cur WHERE s.year_month <= cur.ym),
okm AS (SELECT m FROM months WHERE NOT EXISTS (
  SELECT 1 FROM public.monthly_staff_status p JOIN public.stores st ON st.id = p.store_id
  WHERE p.year_month = to_char((m || '-01')::date - interval '1 month', 'YYYY-MM') AND st.is_active AND st.store_code <> '0000'
    AND EXISTS (SELECT 1 FROM public.store_employees se WHERE se.store_id = p.store_id AND se.is_active)
    AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_status c WHERE c.store_id = p.store_id AND c.year_month = m))),
dd AS (SELECT (SELECT max(m) FROM okm) AS m, (((SELECT max(m) FROM okm) || '-01')::date + interval '1 month - 1 day')::date AS d),
codes AS (SELECT DISTINCT employee_code AS c FROM public.employee_movement_history WHERE movement_type = 'promotion' AND new_value IS NOT NULL AND new_value <> '代理店長'),
x AS (SELECT codes.c, e.pos, e.lvl, e.eff_date,
  (SELECT h.old_value FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_old,
  (SELECT h.new_value FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_new,
  (SELECT h.movement_date FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_date
  FROM codes LEFT JOIN LATERAL public.workspace_effective_promotion(codes.c, (SELECT d FROM dd)) e ON true),
cand AS (SELECT x.c AS employee_code, x.pos AS exp_position, x.eff_date AS exp_promotion_date, x.f_old, x.f_new, x.f_date, e.id AS master_id, e.employee_name, e.store_id, e.is_active,
   e.position AS m_position, e.current_position AS m_current_position, e.last_promotion_date AS m_last_promotion_date,
  CASE WHEN x.pos IS NOT NULL AND btrim(coalesce(e.current_position, e.position, '')) = '代理店長' THEN 'acting_to_position'
       WHEN x.pos IS NOT NULL AND e.last_promotion_date IS DISTINCT FROM x.eff_date THEN 'promotion_date_differs'
       WHEN x.pos IS NULL AND x.f_new IS NOT NULL AND coalesce(btrim(x.f_old), '') NOT IN ('', '代理店長') AND e.current_position IS NOT DISTINCT FROM x.f_new THEN 'revert_future_promotion' END AS kind
  FROM x JOIN public.store_employees e ON e.employee_code = x.c AND e.is_active AND coalesce(e.employment_type, 'full_time') <> 'part_time')
SELECT employee_code, employee_name, kind, m_current_position, m_last_promotion_date,
  CASE kind WHEN 'revert_future_promotion' THEN f_old ELSE exp_position END AS will_be_position,
  CASE kind WHEN 'revert_future_promotion' THEN NULL ELSE exp_promotion_date END AS will_be_promotion_date,
  CASE WHEN kind = 'revert_future_promotion' THEN 'position（退回，D 之後 ' || f_date || ' 升職尚未生效）' WHEN m_current_position IS DISTINCT FROM exp_position OR m_position IS DISTINCT FROM exp_position THEN 'position' ELSE 'date_only' END AS change_kind,
  is_active
FROM cand WHERE kind IS NOT NULL ORDER BY (kind <> 'revert_future_promotion'), kind, employee_code;

-- 8) 主檔職位是「代理店長」但沒有任何升職異動（168 推算不出職位、不會動；使用者決定 U3 交給健檢 166 依名單處理）。
SELECT e.employee_code, e.employee_name, e.is_active, coalesce(e.employment_type, 'full_time') AS employment_type FROM public.store_employees e
 WHERE btrim(coalesce(e.current_position, e.position, '')) = '代理店長'
  AND NOT EXISTS (SELECT 1 FROM public.employee_movement_history h WHERE h.employee_code = e.employee_code AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長')
 ORDER BY 1;

-- 9) 每日排程現況（應有 workspace-promotion-activation，每天台北 00:05 即 16:05 UTC；168 不新增排程）。沒有 pg_cron 讀取權限時這段會報錯，可略過。
SELECT jobname, schedule, active, command FROM cron.job WHERE command ILIKE '%workspace_apply_due_promotions%' OR jobname ILIKE '%promotion%';

-- 10) D 之後生效、主檔職位已被提前寫成新職位的人數（依新職位分組），回補後會退回 D 以前的職位。
WITH cur AS (SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') ym),
months AS (SELECT DISTINCT s.year_month AS m FROM public.monthly_staff_status s, cur WHERE s.year_month <= cur.ym),
okm AS (SELECT m FROM months WHERE NOT EXISTS (
  SELECT 1 FROM public.monthly_staff_status p JOIN public.stores st ON st.id = p.store_id
  WHERE p.year_month = to_char((m || '-01')::date - interval '1 month', 'YYYY-MM') AND st.is_active AND st.store_code <> '0000'
    AND EXISTS (SELECT 1 FROM public.store_employees se WHERE se.store_id = p.store_id AND se.is_active)
    AND NOT EXISTS (SELECT 1 FROM public.monthly_staff_status c WHERE c.store_id = p.store_id AND c.year_month = m))),
dd AS (SELECT (SELECT max(m) FROM okm) AS m, (((SELECT max(m) FROM okm) || '-01')::date + interval '1 month - 1 day')::date AS d),
codes AS (SELECT DISTINCT employee_code AS c FROM public.employee_movement_history WHERE movement_type = 'promotion' AND new_value IS NOT NULL AND new_value <> '代理店長'),
x AS (SELECT codes.c, e.pos, e.lvl, e.eff_date,
  (SELECT h.old_value FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_old,
  (SELECT h.new_value FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_new,
  (SELECT h.movement_date FROM public.employee_movement_history h WHERE h.employee_code = codes.c AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長' AND h.movement_date > (SELECT d FROM dd) ORDER BY h.movement_date, h.created_at, h.id LIMIT 1) AS f_date
  FROM codes LEFT JOIN LATERAL public.workspace_effective_promotion(codes.c, (SELECT d FROM dd)) e ON true),
cand AS (SELECT x.c AS employee_code, x.pos AS exp_position, x.eff_date AS exp_promotion_date, x.f_old, x.f_new, x.f_date, e.id AS master_id, e.employee_name, e.store_id, e.is_active,
   e.position AS m_position, e.current_position AS m_current_position, e.last_promotion_date AS m_last_promotion_date,
  CASE WHEN x.pos IS NOT NULL AND btrim(coalesce(e.current_position, e.position, '')) = '代理店長' THEN 'acting_to_position'
       WHEN x.pos IS NOT NULL AND e.last_promotion_date IS DISTINCT FROM x.eff_date THEN 'promotion_date_differs'
       WHEN x.pos IS NULL AND x.f_new IS NOT NULL AND coalesce(btrim(x.f_old), '') NOT IN ('', '代理店長') AND e.current_position IS NOT DISTINCT FROM x.f_new THEN 'revert_future_promotion' END AS kind
  FROM x JOIN public.store_employees e ON e.employee_code = x.c AND e.is_active AND coalesce(e.employment_type, 'full_time') <> 'part_time')
SELECT f_new AS promoted_to, count(DISTINCT employee_code) AS people FROM cand WHERE kind = 'revert_future_promotion' GROUP BY 1 ORDER BY 2 DESC;

-- 11) 兼職列（employment_type=part_time）有升職異動者：168 不處理兼職列（兼職職稱以名單為準）。
SELECT count(DISTINCT e.employee_code) AS part_time_people_with_promotion FROM public.store_employees e WHERE e.employment_type = 'part_time'
 AND EXISTS (SELECT 1 FROM public.employee_movement_history h WHERE h.employee_code = e.employee_code AND h.movement_type = 'promotion' AND h.new_value IS NOT NULL AND h.new_value <> '代理店長');
