-- 補丁 183 唯讀預檢（單一 SELECT；只回物件代碼與計數，不含任何個資。查正式區請用唯讀工具）。
-- 欄位：item、value、ok（true 通過；false 要先處理或人工確認；NULL 只供參考）。
-- 前提：public.permissions、public.role_permissions 存在（不存在時本查詢會直接報錯，同樣代表不可套用）。
-- 「權限碼」已存在但停用時 ok=false：補丁不會自動啟用（停用可能是刻意的），要人工確認。
-- 「網站程式依賴欄位」不在補丁守衛內：ok=false 時補丁仍可套用，但部署後工作安排畫面會出錯，要先確認。
WITH deps AS (
  SELECT d.kind, d.t, d.c, d.types, (SELECT CASE WHEN ty.typtype = 'e' THEN 'enum' ELSE format_type(a.atttypid, NULL) END
        FROM pg_attribute a JOIN pg_type ty ON ty.oid = a.atttypid
       WHERE a.attrelid = to_regclass('public.' || d.t) AND a.attname = d.c AND a.attnum > 0 AND NOT a.attisdropped) AS actual
  FROM (
    SELECT '依賴欄位' AS kind, v.* FROM (VALUES
    ('profiles', 'id', ARRAY['uuid']),
    ('roles', 'id', ARRAY['uuid']),
    ('roles', 'code', ARRAY['text', 'character varying']),
    ('permissions', 'id', ARRAY['uuid']),
    ('permissions', 'code', ARRAY['text', 'character varying']),
    ('permissions', 'module', ARRAY['text', 'character varying']),
    ('permissions', 'feature', ARRAY['text', 'character varying']),
    ('permissions', 'action', ARRAY['text', 'character varying']),
    ('permissions', 'description', ARRAY['text', 'character varying']),
    ('permissions', 'is_active', ARRAY['boolean']),
    ('role_permissions', 'role_id', ARRAY['uuid']),
    ('role_permissions', 'permission_id', ARRAY['uuid']),
    ('role_permissions', 'is_allowed', ARRAY['boolean'])
    ) AS v(t, c, types)
    UNION ALL
    SELECT '網站程式依賴欄位（要確認）', w.* FROM (VALUES
    ('profiles', 'full_name', ARRAY['text', 'character varying']),
    ('profiles', 'job_title', ARRAY['text', 'character varying', 'enum']),
    ('profiles', 'employee_code', ARRAY['text', 'character varying']),
    ('store_employees', 'employee_code', ARRAY['text', 'character varying']),
    ('store_employees', 'is_active', ARRAY['boolean']),
    ('store_employees', 'employment_status', ARRAY['text', 'character varying', 'enum']),
    ('organization_calendar_holiday_imports', 'id', ARRAY['uuid']),
    ('organization_calendar_holiday_imports', 'status', ARRAY['text', 'character varying', 'enum']),
    ('organization_calendar_holidays', 'import_id', ARRAY['uuid']),
    ('organization_calendar_holidays', 'holiday_date', ARRAY['date']),
    ('organization_calendar_holidays', 'name', ARRAY['text', 'character varying']),
    ('organization_calendar_holidays', 'day_type', ARRAY['text', 'character varying', 'enum'])
    ) AS w(t, c, types)
  ) AS d
),
tabs AS (
  SELECT e.t, k.oid, k.relkind = 'r' AND (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN '!' ELSE '' END, ',' ORDER BY a.attname COLLATE "C")
        FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attnum > 0 AND NOT a.attisdropped) IS NOT DISTINCT FROM e.c AS same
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
fns AS (
  SELECT e.sig, to_regprocedure(e.sig) AS oid, e.h = (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = to_regprocedure(e.sig)) AS same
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
),
codes AS (
  SELECT e.code, e.action, x.j
  FROM (VALUES
    ('work_planner.board.view', 'view'),
    ('work_planner.board.edit', 'edit'),
    ('work_planner.board.manage', 'manage')
  ) AS e(code, action)
  LEFT JOIN (SELECT to_jsonb(p) AS j FROM public.permissions p) x ON x.j->>'code' = e.code
),
trg AS (
  SELECT k.relname, t.tgname, t.tgenabled, t.tgfoid::regprocedure::text AS fn
  FROM pg_trigger t JOIN pg_class k ON k.oid = t.tgrelid
  WHERE k.oid IN (to_regclass('public.permissions'), to_regclass('public.role_permissions')) AND NOT t.tgisinternal
)
SELECT kind || ' public.' || t || '.' || c AS item, COALESCE(actual, '不存在') AS value, COALESCE(actual = ANY (types), false) AS ok FROM deps
UNION ALL
SELECT 'permissions.code 唯一索引（ON CONFLICT 用）', (EXISTS (SELECT 1 FROM pg_index ix JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = ix.indkey[0]
    WHERE ix.indrelid = to_regclass('public.permissions') AND ix.indisunique AND ix.indisvalid AND ix.indimmediate
      AND ix.indnkeyatts = 1 AND ix.indpred IS NULL AND ix.indexprs IS NULL AND a.attname = 'code'))::text, EXISTS (SELECT 1 FROM pg_index ix JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = ix.indkey[0]
    WHERE ix.indrelid = to_regclass('public.permissions') AND ix.indisunique AND ix.indisvalid AND ix.indimmediate
      AND ix.indnkeyatts = 1 AND ix.indpred IS NULL AND ix.indexprs IS NULL AND a.attname = 'code')
UNION ALL
SELECT '同名資料表 public.' || t, CASE WHEN oid IS NULL THEN '不存在' WHEN same THEN '已存在（結構與本補丁相同）' ELSE '已存在但結構不同' END, oid IS NULL OR COALESCE(same, false) FROM tabs
UNION ALL
SELECT '同名函式 ' || sig, CASE WHEN oid IS NULL THEN '不存在' WHEN same THEN '已存在（本文與本補丁相同）' ELSE '已存在但本文不同' END, oid IS NULL OR COALESCE(same, false) FROM fns
UNION ALL
SELECT '其他 work_planner_ 函式（不屬於本補丁，應為 0）', count(*)::text, count(*) = 0 FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'work\_planner\_%' AND NOT EXISTS (SELECT 1 FROM fns WHERE fns.oid = p.oid)
UNION ALL
SELECT '其他 work_planner_ 資料表／索引／檢視（不屬於本補丁，應為 0）', count(*)::text, count(*) = 0 FROM pg_class k
  WHERE k.relnamespace = 'public'::regnamespace AND k.relname LIKE 'work\_planner\_%'
    AND NOT (k.relkind = 'r' AND k.relname IN (SELECT t FROM tabs))
    AND NOT (k.relkind = 'i' AND EXISTS (SELECT 1 FROM idx JOIN pg_index ix ON ix.indexrelid = k.oid
              WHERE idx.i = k.relname AND ix.indrelid = to_regclass('public.' || idx.t) AND ix.indisunique = idx.u AND ix.indisvalid
              AND COALESCE(pg_get_expr(ix.indpred, ix.indrelid), '') = idx.p
              AND (SELECT string_agg(a.attname, ',' ORDER BY n.ord) FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS n(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = n.attnum) = idx.c))
UNION ALL
SELECT '內建函式 gen_random_uuid()', (to_regprocedure('gen_random_uuid()') IS NOT NULL)::text, to_regprocedure('gen_random_uuid()') IS NOT NULL
UNION ALL
SELECT '權限碼 ' || code,
       CASE WHEN j IS NULL THEN '不存在'
            ELSE '已存在（module=' || COALESCE(j->>'module', '') || '、feature=' || COALESCE(j->>'feature', '') || '、action=' || COALESCE(j->>'action', '')
                 || '、is_active=' || COALESCE(j->>'is_active', '') || '）' END,
       j IS NULL OR COALESCE(j->>'module' = 'work_planner' AND j->>'feature' = 'board' AND j->>'action' = codes.action AND j->>'is_active' = 'true', false)
  FROM codes
UNION ALL
SELECT '已拿到這三個權限碼的角色授權筆數（首次套用前應為 0）', count(*)::text, count(*) = 0
  FROM (SELECT to_jsonb(rp) AS j FROM public.role_permissions rp) r
  WHERE r.j->>'permission_id' IN (SELECT codes.j->>'id' FROM codes WHERE codes.j IS NOT NULL)
UNION ALL
SELECT 'permissions／role_permissions 上的觸發器數（有的話要人工確認會不會自動授權）', count(*)::text, CASE WHEN count(*) = 0 THEN true END FROM trg
UNION ALL
SELECT '觸發器 ' || relname || '.' || tgname, '函式 ' || fn || '；狀態 ' || tgenabled::text, NULL::boolean FROM trg;
