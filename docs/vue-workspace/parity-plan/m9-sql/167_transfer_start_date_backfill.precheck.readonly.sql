-- 唯讀預檢（補丁 167／167b，只有 SELECT）。
-- 1) 兩支函式現行 md5（忽略 CR）：舊版應為 auto 39c44835e54fb9a33ac9db58602906b9、confirm 126542bf046e14d68471f43eacaeaa54；已套 167 則為 0881497951b27535771aee98f50cd7b2／0ceedeb24c522fcbb9b8f47196576378。
SELECT (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()')) AS auto_md5,
       '39c44835e54fb9a33ac9db58602906b9' AS auto_old_md5, '0881497951b27535771aee98f50cd7b2' AS auto_167_md5,
       (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)')) AS confirm_md5,
       '126542bf046e14d68471f43eacaeaa54' AS confirm_old_md5, '0ceedeb24c522fcbb9b8f47196576378' AS confirm_167_md5,
       to_regclass('public._m9_backup_167_fn') IS NOT NULL AS fn_backup_exists,
       to_regclass('public._m9_backup_167_employee') IS NOT NULL AS data_backup_exists;
-- 2) employee_movement_history 上的觸發器清單（167 不動觸發器；168 會刪重複者）
SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = 'public.employee_movement_history'::regclass AND NOT tgisinternal ORDER BY tgname;
-- 3) 候選（在職、到職日空白、門市員工）人數與 staff_type 分布；今天（2026-12-18）應為 46
SELECT staff_type, count(*) AS n FROM public.store_employees WHERE is_active AND start_date IS NULL GROUP BY staff_type ORDER BY staff_type;
-- 4) 每位候選的舊列到職日個數、是否矛盾（distinct 必須 <= 1）、是否沒有舊列
WITH c AS (SELECT e.id, e.employee_code FROM public.store_employees e WHERE e.is_active AND e.start_date IS NULL AND e.staff_type = 'store'),
o AS (SELECT c.id, count(o.*) AS n_old, count(o.start_date) AS n_sd, count(DISTINCT o.start_date) AS d_sd,
             count(o.birthday) AS n_bd, count(DISTINCT o.birthday) AS d_bd, count(o.newbie_level) AS n_nl, count(DISTINCT o.newbie_level) AS d_nl,
             count(o.user_id) AS n_uid
      FROM c LEFT JOIN public.store_employees o ON o.employee_code = c.employee_code AND o.id <> c.id AND NOT o.is_active GROUP BY c.id)
SELECT count(*) AS candidates,
       count(*) FILTER (WHERE n_sd > 0) AS with_start_date_source,
       count(*) FILTER (WHERE d_sd > 1) AS start_date_conflict,
       count(*) FILTER (WHERE n_old = 0) AS no_old_row,
       count(*) FILTER (WHERE n_bd > 0) AS with_birthday_source, count(*) FILTER (WHERE d_bd > 1) AS birthday_conflict,
       count(*) FILTER (WHERE n_nl > 0) AS with_newbie_level_source, count(*) FILTER (WHERE d_nl > 1) AS newbie_level_conflict,
       count(*) FILTER (WHERE n_uid > 0) AS with_user_id_source
FROM o;
-- 5) user_id 衝突（候選的舊列 user_id 已被其他在職列使用者；167b 遇到這種不補 user_id）
SELECT c.employee_code, o.user_id
FROM public.store_employees c
JOIN public.store_employees o ON o.employee_code = c.employee_code AND o.id <> c.id AND NOT o.is_active AND o.user_id IS NOT NULL
WHERE c.is_active AND c.start_date IS NULL AND c.staff_type = 'store'
  AND EXISTS (SELECT 1 FROM public.store_employees x WHERE x.user_id = o.user_id AND x.is_active AND x.employee_code <> c.employee_code);
-- 6) 有入職異動者數、其日期是否等於舊列到職日（18 人預期都相同）
SELECT count(*) AS with_onboarding,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.store_employees o WHERE o.employee_code = c.employee_code AND o.id <> c.id AND NOT o.is_active AND o.start_date = h.d)) AS onboarding_equals_old_start
FROM public.store_employees c
JOIN LATERAL (SELECT min(movement_date) AS d FROM public.employee_movement_history x WHERE x.employee_code = c.employee_code AND x.movement_type = 'onboarding' AND x.store_id IS NOT NULL) h ON h.d IS NOT NULL
WHERE c.is_active AND c.start_date IS NULL AND c.staff_type = 'store';
-- 7) 月人員狀態的到職日是否一致：候選在 monthly_staff_status（最近一個月）的 start_date 與將補入值相同的人數
WITH c AS (SELECT e.id, e.employee_code FROM public.store_employees e WHERE e.is_active AND e.start_date IS NULL AND e.staff_type = 'store'),
s AS (SELECT c.id, c.employee_code, (SELECT min(o.start_date) FROM public.store_employees o WHERE o.employee_code = c.employee_code AND o.id <> c.id AND NOT o.is_active AND o.start_date IS NOT NULL) AS sd FROM c),
m AS (SELECT DISTINCT ON (employee_code) employee_code, start_date FROM public.monthly_staff_status WHERE start_date IS NOT NULL ORDER BY employee_code, year_month DESC)
SELECT count(*) AS candidates, count(m.start_date) AS roster_has_start_date, count(*) FILTER (WHERE m.start_date = s.sd) AS roster_equals_backfill
FROM s LEFT JOIN m ON m.employee_code = s.employee_code;
-- 8) 補回清單（員編、姓名、門市、將補入的到職日、生日、新人等級），給使用者逐筆確認
SELECT c.employee_code, c.employee_name, st.store_code, st.store_name,
       (SELECT min(o.start_date) FROM public.store_employees o WHERE o.employee_code = c.employee_code AND o.id <> c.id AND NOT o.is_active AND o.start_date IS NOT NULL) AS will_set_start_date,
       (SELECT o.birthday FROM public.store_employees o WHERE o.employee_code = c.employee_code AND o.id <> c.id AND NOT o.is_active AND o.birthday IS NOT NULL ORDER BY o.last_movement_date DESC NULLS LAST LIMIT 1) AS will_set_birthday,
       (SELECT o.newbie_level FROM public.store_employees o WHERE o.employee_code = c.employee_code AND o.id <> c.id AND NOT o.is_active AND o.newbie_level IS NOT NULL ORDER BY o.last_movement_date DESC NULLS LAST LIMIT 1) AS will_set_newbie_level
FROM public.store_employees c JOIN public.stores st ON st.id = c.store_id
WHERE c.is_active AND c.start_date IS NULL AND c.staff_type = 'store'
ORDER BY st.store_code, c.employee_code;
