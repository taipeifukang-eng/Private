-- 183 驗證（唯讀；套用後立刻跑，ok 全 true）。
-- 之後使用者改工作圈名稱、勾權限、加成員不會讓結果變 false（工作圈只檢查至少一個，不檢查授權角色數與成員）。
-- 補丁重跑不會修回被改掉的預設值、外鍵、CHECK 或多出的 policy，所以套用或重跑後一律要跑本檔。
WITH tabs AS (
  SELECT e.t, k.oid, k.relrowsecurity, COALESCE(k.relkind = 'r' AND (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN '!' ELSE '' END, ',' ORDER BY a.attname COLLATE "C")
        FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attnum > 0 AND NOT a.attisdropped) = e.c, false) AS same, k.relacl
  FROM (VALUES
    ('work_planner_circles', 'created_at:timestamp with time zone!,created_by:uuid,id:uuid!,is_active:boolean!,name:text!'),
    ('work_planner_members', 'added_at:timestamp with time zone!,added_by:uuid,circle_id:uuid!,is_active:boolean!,removed_at:timestamp with time zone,sort_order:integer!,user_id:uuid!'),
    ('work_planner_projects', 'archived_at:timestamp with time zone,circle_id:uuid!,created_at:timestamp with time zone!,created_by:uuid,id:uuid!,name:text!'),
    ('work_planner_tasks', 'agreed_due:date,block_reason:text,checks:jsonb!,circle_id:uuid!,created_at:timestamp with time zone!,deleted_at:timestamp with time zone,deleted_by:uuid,description:text!,done_at:timestamp with time zone,due_date:date,id:uuid!,is_private:boolean!,last_move_reason:text,owner_id:uuid!,project_id:uuid,requester_id:uuid!,return_reason:text,start_date:date,status:text!,title:text!,updated_at:timestamp with time zone!,version:integer!'),
    ('work_planner_events', 'action:text!,actor_id:uuid,changes:jsonb!,circle_id:uuid!,created_at:timestamp with time zone!,id:uuid!,reason:text,task_id:uuid')
  ) AS e(t, c)
  LEFT JOIN pg_class k ON k.relnamespace = 'public'::regnamespace AND k.relname = e.t
),
idx AS (
  SELECT x.* FROM (VALUES
    ('work_planner_circles_pkey', 'work_planner_circles', true, 'id', ''),
    ('work_planner_circles_name_key', 'work_planner_circles', true, 'name', ''),
    ('work_planner_members_pkey', 'work_planner_members', true, 'circle_id,user_id', ''),
    ('work_planner_projects_pkey', 'work_planner_projects', true, 'id', ''),
    ('work_planner_projects_open_name', 'work_planner_projects', true, 'circle_id,name', '(archived_at IS NULL)'),
    ('work_planner_tasks_pkey', 'work_planner_tasks', true, 'id', ''),
    ('work_planner_tasks_circle', 'work_planner_tasks', false, 'circle_id', '(deleted_at IS NULL)'),
    ('work_planner_tasks_owner', 'work_planner_tasks', false, 'owner_id', ''),
    ('work_planner_tasks_requester', 'work_planner_tasks', false, 'requester_id', ''),
    ('work_planner_events_pkey', 'work_planner_events', true, 'id', ''),
    ('work_planner_events_task', 'work_planner_events', false, 'task_id,created_at', '')
  ) AS x(i, t, u, c, p)
),
chk AS (
  SELECT x.* FROM (VALUES
    ('work_planner_circles', 'work_planner_circles_name_check', 'length\(btrim\(name\)\) >= 1.*length\(btrim\(name\)\) <= 30'),
    ('work_planner_projects', 'work_planner_projects_name_check', 'length\(btrim\(name\)\) >= 1.*length\(btrim\(name\)\) <= 60'),
    ('work_planner_tasks', 'work_planner_tasks_title_check', 'length\(btrim\(title\)\) >= 1.*length\(btrim\(title\)\) <= 60'),
    ('work_planner_tasks', 'work_planner_tasks_description_check', 'length\(description\) <= 2000'),
    ('work_planner_tasks', 'work_planner_tasks_status_check', '''todo''.*''doing''.*''done''.*''blocked'''),
    ('work_planner_tasks', 'work_planner_tasks_checks_check', 'jsonb_typeof\(checks\) = ''array''.*jsonb_array_length\(checks\) <= 30'),
    ('work_planner_tasks', 'work_planner_tasks_dates', 'start_date IS NULL.*due_date IS NOT NULL.*start_date <= due_date'),
    ('work_planner_tasks', 'work_planner_tasks_blocked', 'status <> ''blocked''.*block_reason'),
    ('work_planner_tasks', 'work_planner_tasks_date_range', 'start_date >= ''2000-01-01''.*start_date <= ''2100-12-31''.*due_date >= ''2000-01-01''.*due_date <= ''2100-12-31''.*agreed_due >= ''2000-01-01''.*agreed_due <= ''2100-12-31'''),
    ('work_planner_events', 'work_planner_events_action_check', '''create''.*''update''.*''status''.*''due''.*''return''.*''reassign''.*''delete''.*''restore''.*''handover''.*''member_add''.*''member_remove''.*''circle_create''.*''circle_rename''')
  ) AS x(t, n, re)
),
fns AS (
  SELECT e.sig, p.oid, p.proacl, p.proowner, p.prosecdef, p.proconfig,
         COALESCE(md5(replace(p.prosrc, E'\r', '')) = e.h, false) AS same
  FROM (VALUES
    ('public.work_planner_fail(text)', '0355d3677274215af0e26ed46dcdb76d'),
    ('public.work_planner_trim(text)', '93d6d1b5e4c295ec6033a34173991101'),
    ('public.work_planner_date(text)', 'dd0e1e28f90494b54e0676ef9c8145ea'),
    ('public.work_planner_is_member(uuid,uuid)', '2f7e56e48ec782e668e52afb3ab69df6'),
    ('public.work_planner_enter(uuid,uuid)', '6ec22da159736580a10159cc63cf8cb9'),
    ('public.work_planner_task_lock(uuid,uuid,boolean)', 'd2fedf53620ea7df0eee18fb94de99b5'),
    ('public.work_planner_log(uuid,uuid,uuid,text,jsonb,text)', '6b649fc2f4e9db7fa81b567faddbb244'),
    ('public.work_planner_fields(jsonb,jsonb,uuid,uuid,uuid)', 'bc44fceb2ef8ef640eb8afce9114bf19'),
    ('public.work_planner_task_create(uuid,uuid,jsonb)', '58880ed737532cbc0210d7b23764e9f0'),
    ('public.work_planner_task_update(uuid,uuid,integer,jsonb,text)', '87225bd194482b0dab3ffe1cc1eeba56'),
    ('public.work_planner_task_status(uuid,uuid,integer,text,text)', '64200b3271fb6d34b18d370e1a8212b7'),
    ('public.work_planner_task_return(uuid,uuid,integer,text)', '30c7602d6ee08a42ffbb06be53704973'),
    ('public.work_planner_task_delete(uuid,uuid,integer)', '76775ca1b45a2dafdad3b862e638c1c5'),
    ('public.work_planner_task_restore(uuid,uuid)', '3ee67eb400e5923abe589cadafe86892'),
    ('public.work_planner_project_save(uuid,uuid,uuid,text)', '5f2366eb3d665fc9725e3cdde150a674'),
    ('public.work_planner_project_archive(uuid,uuid,boolean)', '983adb5363f4b0931241dfb9ee524746'),
    ('public.work_planner_circle_save(uuid,uuid,text)', '64374e9d4669980e1254a5ba6e132f56'),
    ('public.work_planner_member_add(uuid,uuid,uuid)', '3ae3621b7f77bcfa578624eb876d05f9'),
    ('public.work_planner_member_remove(uuid,uuid,uuid,uuid)', 'e27bccd5f3013b0d90e368e55862160a'),
    ('public.work_planner_member_sort(uuid,uuid,uuid[])', '3304a5af95ecf6a2a952eecf0c900cbd')
  ) AS e(sig, h)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
),
-- 欄位預設值與外鍵（欄位>參照表.欄位:刪除動作；c＝連帶刪除、a＝不動作）
shape AS (
  SELECT e.t, k.oid,
    (SELECT string_agg(a.attname || '=' || pg_get_expr(d.adbin, d.adrelid), ';' ORDER BY a.attname COLLATE "C")
       FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = k.oid) IS NOT DISTINCT FROM e.def AS def_same,
    (SELECT string_agg(a.attname || '>' || r.relname || '.' || ra.attname || ':' || f.confdeltype::text, ';' ORDER BY a.attname COLLATE "C")
       FROM pg_constraint f
       JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = f.conkey[1]
       JOIN pg_class r ON r.oid = f.confrelid AND r.relnamespace = 'public'::regnamespace
       JOIN pg_attribute ra ON ra.attrelid = f.confrelid AND ra.attnum = f.confkey[1]
      WHERE f.conrelid = k.oid AND f.contype = 'f' AND f.convalidated) IS NOT DISTINCT FROM e.fk
      AND (SELECT count(*) FROM pg_constraint f WHERE f.conrelid = k.oid AND f.contype = 'f')
          = COALESCE(array_length(string_to_array(e.fk, ';'), 1), 0) AS fk_same
  FROM (VALUES
    ('work_planner_circles', 'created_at=now();id=gen_random_uuid();is_active=true', NULL::text),
    ('work_planner_members', 'added_at=now();is_active=true;sort_order=0', 'circle_id>work_planner_circles.id:c'),
    ('work_planner_projects', 'created_at=now();id=gen_random_uuid()', 'circle_id>work_planner_circles.id:c'),
    ('work_planner_tasks', 'checks=''[]''::jsonb;created_at=now();description=''''::text;id=gen_random_uuid();is_private=false;status=''todo''::text;updated_at=now();version=1',
       'circle_id>work_planner_circles.id:c;project_id>work_planner_projects.id:a'),
    ('work_planner_events', 'changes=''{}''::jsonb;created_at=now();id=gen_random_uuid()', 'circle_id>work_planner_circles.id:c')
  ) AS e(t, def, fk)
  LEFT JOIN pg_class k ON k.relnamespace = 'public'::regnamespace AND k.relname = e.t
),
codes AS (
  SELECT x.* FROM (VALUES
    ('work_planner.board.view', 'view', '工作安排：檢視自己所屬工作圈的工作月表、甘特圖與工作量'),
    ('work_planner.board.edit', 'edit', '工作安排：新增、編輯、交辦工作與專案（含檢視）'),
    ('work_planner.board.manage', 'manage', '工作安排：管理工作圈與成員（含檢視、不含編輯）')
  ) AS x(code, action, description)
)
SELECT '資料表存在且欄位相符：' || t AS item, same AS ok FROM tabs
UNION ALL SELECT 'RLS 已開啟：' || t, COALESCE(relrowsecurity, false) FROM tabs
UNION ALL SELECT '沒有任何 policy：' || t, oid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = tabs.oid) FROM tabs
UNION ALL SELECT 'anon／authenticated／PUBLIC 沒有任何權限：' || t,
       COALESCE(NOT has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND NOT has_table_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND NOT has_any_column_privilege('anon', oid, 'SELECT,INSERT,UPDATE,REFERENCES')
         AND NOT has_any_column_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,REFERENCES')
         AND NOT EXISTS (SELECT 1 FROM aclexplode(relacl) a WHERE a.grantee = 0), false) FROM tabs
UNION ALL SELECT 'service_role 可讀寫：' || t,
       COALESCE(has_table_privilege('service_role', oid, 'SELECT') AND has_table_privilege('service_role', oid, 'INSERT')
         AND has_table_privilege('service_role', oid, 'UPDATE') AND has_table_privilege('service_role', oid, 'DELETE'), false) FROM tabs
UNION ALL SELECT '索引存在且定義相符：' || i, EXISTS (SELECT 1 FROM pg_index ix WHERE ix.indexrelid = to_regclass('public.' || idx.i)
       AND ix.indrelid = to_regclass('public.' || idx.t) AND ix.indisunique = idx.u AND ix.indisvalid
              AND COALESCE(pg_get_expr(ix.indpred, ix.indrelid), '') = idx.p
              AND (SELECT string_agg(a.attname, ',' ORDER BY n.ord) FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS n(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = n.attnum) = idx.c) FROM idx
UNION ALL SELECT 'CHECK 約束存在且內容相符：' || n, EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.' || chk.t)
       AND c.conname = chk.n AND c.contype = 'c' AND c.convalidated AND pg_get_constraintdef(c.oid) ~ chk.re) FROM chk
UNION ALL SELECT '欄位預設值相符：' || t, oid IS NOT NULL AND def_same FROM shape
UNION ALL SELECT '外鍵相符：' || t, oid IS NOT NULL AND fk_same FROM shape
UNION ALL SELECT '函式存在且本文相符：' || sig, same FROM fns
UNION ALL SELECT 'anon／authenticated／PUBLIC 不能執行：' || sig,
       COALESCE(NOT has_function_privilege('anon', oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', oid, 'EXECUTE')
         AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(proacl, acldefault('f', proowner))) a WHERE a.grantee = 0), false) FROM fns
UNION ALL SELECT 'service_role 可以執行：' || sig, COALESCE(has_function_privilege('service_role', oid, 'EXECUTE'), false) FROM fns
UNION ALL SELECT 'search_path 固定：' || sig, COALESCE(proconfig @> ARRAY['search_path=public, pg_temp'], false) FROM fns
UNION ALL SELECT 'SECURITY DEFINER：' || sig, COALESCE(prosecdef, false) FROM fns
UNION ALL SELECT 'work_planner_ 函式剛好 20 支', count(*) = 20 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'work\_planner\_%'
UNION ALL SELECT '權限碼正確且啟用：' || code, EXISTS (SELECT 1 FROM public.permissions p WHERE p.code = codes.code AND p.module = 'work_planner'
       AND p.feature = 'board' AND p.action = codes.action AND p.description = codes.description AND p.is_active) FROM codes
UNION ALL SELECT '至少有一個工作圈', EXISTS (SELECT 1 FROM public.work_planner_circles)
UNION ALL SELECT '沒有 vue_workspace_planner_ 測試角色', NOT EXISTS (SELECT 1 FROM public.roles WHERE code LIKE 'vue\_workspace\_planner\_%');
