-- M9 正式區補丁 183「主管工作安排」資料庫（2026-12-29 寫好；正式區尚未套用，套用要使用者逐次同意）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261229110000_work_planner.sql（資料表、索引、函式、權限段落逐字相同，只有前置守衛較嚴）。
-- 白話：新增五張 work_planner_* 表、20 支 work_planner_* 函式、三個權限碼與一個內建工作圈「高階主管」（沒有成員）；不改任何既有物件。
-- 與 DEV 的差別：不建 DEV 測試角色、不授權給任何角色、不加任何成員。套用後沒有人看得到入口，要使用者自己勾權限並在管理畫面加成員。
-- 五張表啟用 RLS、不建政策，只有伺服器（service_role）能讀寫與呼叫函式。
-- 前置守衛（不符整批中止、未做任何修改）：
--   1. 本補丁實際讀寫的既有欄位都存在且型別相容（profiles、roles、permissions、role_permissions）。
--   2. permissions.code 有可供 ON CONFLICT (code) 使用的唯一索引；三個權限碼若已存在，module／feature／action 必須相同。
--   3. 已存在的 work_planner_* 資料表、索引、函式必須與本補丁相同（欄位清單、索引定義、函式本文 md5）。
-- 可重複執行（工作圈只在完全沒有資料時新增）。預檢（唯讀）：183_work_planner.precheck.readonly.sql。驗證（唯讀）：183_work_planner.verify.sql。還原：183_work_planner.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(d.t || '.' || d.c || '（' || COALESCE(x.actual, '不存在') || '）', '、') INTO v_bad
  FROM (VALUES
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
  ) AS d(t, c, types)
  CROSS JOIN LATERAL (SELECT (SELECT CASE WHEN ty.typtype = 'e' THEN 'enum' ELSE format_type(a.atttypid, NULL) END
        FROM pg_attribute a JOIN pg_type ty ON ty.oid = a.atttypid
       WHERE a.attrelid = to_regclass('public.' || d.t) AND a.attname = d.c AND a.attnum > 0 AND NOT a.attisdropped) AS actual) x
  WHERE x.actual IS NULL OR NOT (x.actual = ANY (d.types));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少欄位或型別不符：%，已中止、未做任何修改', v_bad; END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_index ix JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = ix.indkey[0]
    WHERE ix.indrelid = to_regclass('public.permissions') AND ix.indisunique AND ix.indisvalid AND ix.indimmediate
      AND ix.indnkeyatts = 1 AND ix.indpred IS NULL AND ix.indexprs IS NULL AND a.attname = 'code') THEN
    RAISE EXCEPTION '前置檢查失敗：permissions.code 沒有可供 ON CONFLICT (code) 使用的唯一索引，已中止、未做任何修改';
  END IF;

  -- 三個權限碼若已存在，必須是本功能的
  SELECT string_agg(p.code, '、') INTO v_bad FROM public.permissions p
  JOIN (VALUES
    ('work_planner.board.view', 'view'),
    ('work_planner.board.edit', 'edit'),
    ('work_planner.board.manage', 'manage')
  ) AS e(code, action) ON e.code = p.code
  WHERE p.module IS DISTINCT FROM 'work_planner' OR p.feature IS DISTINCT FROM 'board' OR p.action IS DISTINCT FROM e.action;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：權限碼已存在但 module／feature／action 不同：%，已中止、未做任何修改', v_bad; END IF;

  -- 同名物件：已存在就必須是本補丁建立的（欄位、索引、函式本文都相符），否則中止
  SELECT string_agg(e.t, '、') INTO v_bad FROM (VALUES
    ('work_planner_circles', 'created_at:timestamp with time zone!,created_by:uuid,id:uuid!,is_active:boolean!,name:text!'),
    ('work_planner_members', 'added_at:timestamp with time zone!,added_by:uuid,circle_id:uuid!,is_active:boolean!,removed_at:timestamp with time zone,sort_order:integer!,user_id:uuid!'),
    ('work_planner_projects', 'archived_at:timestamp with time zone,circle_id:uuid!,created_at:timestamp with time zone!,created_by:uuid,id:uuid!,name:text!'),
    ('work_planner_tasks', 'agreed_due:date,block_reason:text,checks:jsonb!,circle_id:uuid!,created_at:timestamp with time zone!,deleted_at:timestamp with time zone,deleted_by:uuid,description:text!,done_at:timestamp with time zone,due_date:date,id:uuid!,is_private:boolean!,last_move_reason:text,owner_id:uuid!,project_id:uuid,requester_id:uuid!,return_reason:text,start_date:date,status:text!,title:text!,updated_at:timestamp with time zone!,version:integer!'),
    ('work_planner_events', 'action:text!,actor_id:uuid,changes:jsonb!,circle_id:uuid!,created_at:timestamp with time zone!,id:uuid!,reason:text,task_id:uuid')
  ) AS e(t, c)
  JOIN pg_class k ON k.relnamespace = 'public'::regnamespace AND k.relname = e.t
  WHERE k.relkind <> 'r' OR (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN '!' ELSE '' END, ',' ORDER BY a.attname COLLATE "C")
        FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attnum > 0 AND NOT a.attisdropped) IS DISTINCT FROM e.c;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：同名資料表已存在但結構不是本補丁的：%，已中止、未做任何修改', v_bad; END IF;

  WITH x(i, t, u, c, p) AS (VALUES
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
  )
  SELECT string_agg(k.relname, '、') INTO v_bad FROM pg_class k
  WHERE k.relnamespace = 'public'::regnamespace AND k.relname LIKE 'work\_planner\_%'
    AND NOT (k.relkind = 'r' AND k.relname IN ('work_planner_circles', 'work_planner_members', 'work_planner_projects', 'work_planner_tasks', 'work_planner_events'))
    AND NOT (k.relkind = 'i' AND EXISTS (SELECT 1 FROM x JOIN pg_index ix ON ix.indexrelid = k.oid
              WHERE x.i = k.relname AND ix.indrelid = to_regclass('public.' || x.t) AND ix.indisunique = x.u AND ix.indisvalid
              AND COALESCE(pg_get_expr(ix.indpred, ix.indrelid), '') = x.p
              AND (SELECT string_agg(a.attname, ',' ORDER BY n.ord) FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS n(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = n.attnum) = x.c));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：有不屬於本補丁的 work_planner_ 物件或索引：%，已中止、未做任何修改', v_bad; END IF;

  WITH e(sig, h) AS (VALUES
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
  )
  SELECT string_agg(p.oid::regprocedure::text, '、') INTO v_bad FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'work\_planner\_%'
    AND NOT EXISTS (SELECT 1 FROM e WHERE to_regprocedure(e.sig) = p.oid AND e.h = md5(replace(p.prosrc, E'\r', '')));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：有不屬於本補丁版本的 work_planner_ 函式：%，已中止、未做任何修改', v_bad; END IF;
END $pre$;

-- ------------------------------------------------------------ 資料表（使用者欄位一律不設外鍵，避免擋住刪除帳號）
CREATE TABLE IF NOT EXISTS public.work_planner_circles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (length(btrim(name)) BETWEEN 1 AND 30),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.work_planner_members (
  circle_id uuid NOT NULL REFERENCES public.work_planner_circles(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  sort_order int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  added_by uuid,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (circle_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.work_planner_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id uuid NOT NULL REFERENCES public.work_planner_circles(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS work_planner_projects_open_name
  ON public.work_planner_projects(circle_id, name) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS public.work_planner_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id uuid NOT NULL REFERENCES public.work_planner_circles(id) ON DELETE CASCADE,
  project_id uuid REFERENCES public.work_planner_projects(id),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 60),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  owner_id uuid NOT NULL,
  requester_id uuid NOT NULL,
  start_date date,
  due_date date,
  agreed_due date,
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'done', 'blocked')),
  block_reason text,
  return_reason text,
  last_move_reason text,
  done_at timestamptz,
  is_private boolean NOT NULL DEFAULT false,
  checks jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array' AND jsonb_array_length(checks) <= 30),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid,
  CONSTRAINT work_planner_tasks_dates CHECK (start_date IS NULL OR (due_date IS NOT NULL AND start_date <= due_date)),
  CONSTRAINT work_planner_tasks_blocked CHECK (status <> 'blocked' OR length(btrim(COALESCE(block_reason, ''))) > 0)
);
CREATE INDEX IF NOT EXISTS work_planner_tasks_circle ON public.work_planner_tasks(circle_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS work_planner_tasks_owner ON public.work_planner_tasks(owner_id);
CREATE INDEX IF NOT EXISTS work_planner_tasks_requester ON public.work_planner_tasks(requester_id);

CREATE TABLE IF NOT EXISTS public.work_planner_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid,
  circle_id uuid NOT NULL REFERENCES public.work_planner_circles(id) ON DELETE CASCADE,
  actor_id uuid,
  action text NOT NULL CHECK (action IN ('create', 'update', 'status', 'due', 'return', 'reassign', 'delete', 'restore', 'handover',
    'member_add', 'member_remove', 'circle_create', 'circle_rename')),
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_planner_events_task ON public.work_planner_events(task_id, created_at);

-- 日期限 2000～2100 年（打成民國年會讓甘特圖時間軸拉到上千年、畫面卡死）。用 ALTER 補，已建好的表重跑也會加上。
ALTER TABLE public.work_planner_tasks DROP CONSTRAINT IF EXISTS work_planner_tasks_date_range;
ALTER TABLE public.work_planner_tasks ADD CONSTRAINT work_planner_tasks_date_range CHECK (
  (start_date IS NULL OR start_date BETWEEN '2000-01-01' AND '2100-12-31')
  AND (due_date IS NULL OR due_date BETWEEN '2000-01-01' AND '2100-12-31')
  AND (agreed_due IS NULL OR agreed_due BETWEEN '2000-01-01' AND '2100-12-31'));

DO $acl$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['work_planner_circles', 'work_planner_members', 'work_planner_projects', 'work_planner_tasks', 'work_planner_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', t);
  END LOOP;
END $acl$;

-- 只有完全沒有工作圈時才新增內建圈：使用者改名後重跑不會多出一個
INSERT INTO public.work_planner_circles (name)
SELECT '高階主管' WHERE NOT EXISTS (SELECT 1 FROM public.work_planner_circles);

-- ------------------------------------------------------------ 內部輔助
CREATE OR REPLACE FUNCTION public.work_planner_fail(p_code text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('ok', false, 'code', p_code);
$$;

CREATE OR REPLACE FUNCTION public.work_planner_trim(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT btrim(COALESCE(p_text, ''), E' \t\r\n\u3000');
$$;

-- 格式不符、日期不存在或年份不在 2000～2100 回 NULL
CREATE OR REPLACE FUNCTION public.work_planner_date(p_text text)
RETURNS date LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_text IS NULL OR p_text !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN NULL; END IF;
  IF substr(p_text, 1, 4)::int NOT BETWEEN 2000 AND 2100 THEN RETURN NULL; END IF;
  RETURN make_date(substr(p_text, 1, 4)::int, substr(p_text, 6, 2)::int, substr(p_text, 9, 2)::int);
EXCEPTION WHEN datetime_field_overflow THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_is_member(p_circle uuid, p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM work_planner_members m WHERE m.circle_id = p_circle AND m.user_id = p_user AND m.is_active);
$$;

-- 鎖住工作圈並確認 actor 是有效成員。工作異動用共享鎖（彼此不擋），成員異動用排他鎖，避免「正在移出的人又被指派工作」。
CREATE OR REPLACE FUNCTION public.work_planner_enter(p_actor uuid, p_circle uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM work_planner_circles WHERE id = p_circle AND is_active FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN work_planner_is_member(p_circle, p_actor);
END;
$$;

-- 取得 actor 看得到的工作並鎖住該列；看不到（不存在、非成員、別人的私人工作、刪除狀態不符）一律回空列。
CREATE OR REPLACE FUNCTION public.work_planner_task_lock(p_actor uuid, p_id uuid, p_deleted boolean)
RETURNS public.work_planner_tasks LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t work_planner_tasks%ROWTYPE;
  v_circle uuid;
BEGIN
  SELECT circle_id INTO v_circle FROM work_planner_tasks WHERE id = p_id;
  IF v_circle IS NULL OR NOT work_planner_enter(p_actor, v_circle) THEN RETURN NULL; END IF;
  SELECT * INTO t FROM work_planner_tasks
   WHERE id = p_id AND (deleted_at IS NOT NULL) = p_deleted
     AND (NOT is_private OR p_actor IN (owner_id, requester_id))
   FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN t;
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_log(p_task uuid, p_circle uuid, p_actor uuid, p_action text, p_changes jsonb, p_reason text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO work_planner_events (task_id, circle_id, actor_id, action, changes, reason)
  VALUES (p_task, p_circle, p_actor, p_action, COALESCE(p_changes, '{}'::jsonb), p_reason);
$$;

-- 把 p_patch 疊到 p_base 上並驗證。失敗回 {code}，成功回整理好的欄位。
-- p_old_owner／p_old_project：原本的值（新增時 NULL）；只有換人、換專案時才檢查成員與專案。
CREATE OR REPLACE FUNCTION public.work_planner_fields(p_base jsonb, p_patch jsonb, p_circle uuid, p_old_owner uuid, p_old_project uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  m jsonb;
  c jsonb;
  v_title text;
  v_desc text;
  v_owner uuid;
  v_project uuid;
  v_start date;
  v_due date;
  v_checks jsonb := '[]'::jsonb;
BEGIN
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN RETURN jsonb_build_object('code', 'invalid_input'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_patch) k
             WHERE k NOT IN ('title', 'project_id', 'owner_id', 'start_date', 'due_date', 'description', 'checks', 'is_private')) THEN
    RETURN jsonb_build_object('code', 'invalid_input');
  END IF;
  m := p_base || p_patch;

  v_title := work_planner_trim(m ->> 'title');
  IF jsonb_typeof(m -> 'title') IS DISTINCT FROM 'string' OR length(v_title) NOT BETWEEN 1 AND 60 THEN
    RETURN jsonb_build_object('code', 'invalid_title');
  END IF;
  v_desc := COALESCE(m ->> 'description', '');
  IF COALESCE(jsonb_typeof(m -> 'description'), 'null') NOT IN ('string', 'null') OR length(v_desc) > 2000
     OR jsonb_typeof(m -> 'is_private') IS DISTINCT FROM 'boolean' THEN
    RETURN jsonb_build_object('code', 'invalid_input');
  END IF;

  IF jsonb_typeof(m -> 'owner_id') IS DISTINCT FROM 'string' OR (m ->> 'owner_id') !~ c_uuid THEN
    RETURN jsonb_build_object('code', 'invalid_owner');
  END IF;
  v_owner := (m ->> 'owner_id')::uuid;
  IF v_owner IS DISTINCT FROM p_old_owner AND NOT work_planner_is_member(p_circle, v_owner) THEN
    RETURN jsonb_build_object('code', 'invalid_owner');
  END IF;

  IF m ->> 'project_id' IS NOT NULL THEN
    IF (m ->> 'project_id') !~ c_uuid THEN RETURN jsonb_build_object('code', 'invalid_project'); END IF;
    v_project := (m ->> 'project_id')::uuid;
    IF v_project IS DISTINCT FROM p_old_project AND NOT EXISTS (
         SELECT 1 FROM work_planner_projects p WHERE p.id = v_project AND p.circle_id = p_circle AND p.archived_at IS NULL) THEN
      RETURN jsonb_build_object('code', 'invalid_project');
    END IF;
  END IF;

  v_start := work_planner_date(m ->> 'start_date');
  v_due := work_planner_date(m ->> 'due_date');
  IF (m ->> 'start_date' IS NOT NULL AND v_start IS NULL) OR (m ->> 'due_date' IS NOT NULL AND v_due IS NULL)
     OR (v_start IS NOT NULL AND (v_due IS NULL OR v_start > v_due)) THEN
    RETURN jsonb_build_object('code', 'invalid_dates');
  END IF;

  IF jsonb_typeof(m -> 'checks') IS DISTINCT FROM 'array' THEN RETURN jsonb_build_object('code', 'invalid_checks'); END IF;
  IF jsonb_array_length(m -> 'checks') > 30 THEN RETURN jsonb_build_object('code', 'invalid_checks'); END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(m -> 'checks') LOOP
    IF jsonb_typeof(c) <> 'object' THEN RETURN jsonb_build_object('code', 'invalid_checks'); END IF;
    IF jsonb_typeof(c -> 't') IS DISTINCT FROM 'string' OR jsonb_typeof(c -> 'done') IS DISTINCT FROM 'boolean'
       OR length(work_planner_trim(c ->> 't')) NOT BETWEEN 1 AND 100 THEN
      RETURN jsonb_build_object('code', 'invalid_checks');
    END IF;
    v_checks := v_checks || jsonb_build_array(jsonb_build_object('t', work_planner_trim(c ->> 't'), 'done', c -> 'done'));
  END LOOP;

  RETURN jsonb_build_object('title', v_title, 'description', v_desc, 'owner_id', v_owner, 'project_id', v_project,
    'start_date', v_start, 'due_date', v_due, 'checks', v_checks, 'is_private', m -> 'is_private');
END;
$$;

-- ------------------------------------------------------------ 工作
CREATE OR REPLACE FUNCTION public.work_planner_task_create(p_actor uuid, p_circle uuid, p_tasks jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_item jsonb;
  f jsonb;
  v_all jsonb := '[]'::jsonb;
  v_ids uuid[] := '{}';
  v_id uuid;
BEGIN
  IF NOT work_planner_enter(p_actor, p_circle) THEN RETURN work_planner_fail('not_found'); END IF;
  IF p_tasks IS NULL OR jsonb_typeof(p_tasks) <> 'array' THEN RETURN work_planner_fail('invalid_input'); END IF;
  IF jsonb_array_length(p_tasks) NOT BETWEEN 1 AND 20 THEN RETURN work_planner_fail('invalid_input'); END IF;

  -- 全部驗證通過才寫入
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_tasks) WITH ORDINALITY ORDER BY ordinality LOOP
    f := work_planner_fields(
      jsonb_build_object('owner_id', p_actor, 'description', '', 'checks', '[]'::jsonb, 'is_private', false),
      v_item, p_circle, NULL, NULL);
    IF f ? 'code' THEN RETURN work_planner_fail(f ->> 'code'); END IF;
    v_all := v_all || jsonb_build_array(f);
  END LOOP;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_all) WITH ORDINALITY ORDER BY ordinality LOOP
    INSERT INTO work_planner_tasks (circle_id, project_id, title, description, owner_id, requester_id, start_date, due_date, agreed_due, is_private, checks)
    VALUES (p_circle, (v_item ->> 'project_id')::uuid, v_item ->> 'title', v_item ->> 'description', (v_item ->> 'owner_id')::uuid, p_actor,
            (v_item ->> 'start_date')::date, (v_item ->> 'due_date')::date, (v_item ->> 'due_date')::date, (v_item ->> 'is_private')::boolean, v_item -> 'checks')
    RETURNING id INTO v_id;
    v_ids := v_ids || v_id;
    PERFORM work_planner_log(v_id, p_circle, p_actor, 'create', '{}'::jsonb, NULL);
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'ids', to_jsonb(v_ids));
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_task_update(p_actor uuid, p_id uuid, p_version int, p_patch jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t work_planner_tasks%ROWTYPE;
  f jsonb;
  v_old jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_key text;
  v_reason text := NULLIF(work_planner_trim(p_reason), '');
  v_due date;
  v_due_changed boolean;
  v_agreed date;
  v_move text;
BEGIN
  t := work_planner_task_lock(p_actor, p_id, false);
  IF t.id IS NULL THEN RETURN work_planner_fail('not_found'); END IF;
  IF p_actor NOT IN (t.owner_id, t.requester_id) THEN RETURN work_planner_fail('forbidden'); END IF;
  IF p_version IS DISTINCT FROM t.version THEN RETURN work_planner_fail('conflict'); END IF;

  v_old := jsonb_build_object('title', t.title, 'description', t.description, 'owner_id', t.owner_id, 'project_id', t.project_id,
    'start_date', t.start_date, 'due_date', t.due_date, 'checks', t.checks, 'is_private', t.is_private);
  f := work_planner_fields(v_old, p_patch, t.circle_id, t.owner_id, t.project_id);
  IF f ? 'code' THEN RETURN work_planner_fail(f ->> 'code'); END IF;

  FOR v_key IN SELECT jsonb_object_keys(f) LOOP
    IF f -> v_key IS DISTINCT FROM v_old -> v_key THEN
      v_changes := v_changes || jsonb_build_object(v_key,
        CASE WHEN v_key IN ('description', 'checks') THEN 'true'::jsonb
             ELSE jsonb_build_object('from', v_old -> v_key, 'to', f -> v_key) END);
    END IF;
  END LOOP;
  IF v_changes = '{}'::jsonb THEN RETURN jsonb_build_object('ok', true, 'version', t.version); END IF;

  -- 改負責人、設私人只有交辦人可以
  IF (v_changes ? 'owner_id' OR v_changes ? 'is_private') AND p_actor <> t.requester_id THEN
    RETURN work_planner_fail('forbidden');
  END IF;

  v_due := (f ->> 'due_date')::date;
  v_due_changed := v_changes ? 'due_date';
  v_agreed := t.agreed_due;
  v_move := t.last_move_reason;
  IF v_due_changed THEN
    -- 有約定日就算填過：清空後再填一樣要原因
    IF p_actor <> t.requester_id AND COALESCE(t.due_date, t.agreed_due) IS NOT NULL AND v_reason IS NULL THEN
      RETURN work_planner_fail('reason_required');
    END IF;
    -- 約定截止日：交辦人改期，或第一次填上截止日
    IF p_actor = t.requester_id OR t.agreed_due IS NULL THEN v_agreed := v_due; END IF;
    v_move := CASE WHEN v_due IS NOT DISTINCT FROM v_agreed THEN NULL ELSE COALESCE(v_reason, t.last_move_reason) END;
  END IF;

  UPDATE work_planner_tasks SET
    title = f ->> 'title', description = f ->> 'description', owner_id = (f ->> 'owner_id')::uuid,
    project_id = (f ->> 'project_id')::uuid, start_date = (f ->> 'start_date')::date, due_date = v_due,
    agreed_due = v_agreed, last_move_reason = v_move, checks = f -> 'checks', is_private = (f ->> 'is_private')::boolean,
    version = version + 1, updated_at = now()
  WHERE id = t.id;
  PERFORM work_planner_log(t.id, t.circle_id, p_actor,
    CASE WHEN v_changes ? 'owner_id' THEN 'reassign' WHEN v_due_changed THEN 'due' ELSE 'update' END, v_changes, v_reason);
  RETURN jsonb_build_object('ok', true, 'version', t.version + 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_task_status(p_actor uuid, p_id uuid, p_version int, p_status text, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t work_planner_tasks%ROWTYPE;
  v_reason text := NULLIF(work_planner_trim(p_reason), '');
  v_requester uuid;
  v_changes jsonb;
BEGIN
  t := work_planner_task_lock(p_actor, p_id, false);
  IF t.id IS NULL THEN RETURN work_planner_fail('not_found'); END IF;
  IF p_actor <> t.owner_id THEN RETURN work_planner_fail('forbidden'); END IF;
  IF p_version IS DISTINCT FROM t.version THEN RETURN work_planner_fail('conflict'); END IF;
  IF p_status IS NULL OR p_status NOT IN ('todo', 'doing', 'done', 'blocked') THEN RETURN work_planner_fail('invalid_status'); END IF;
  IF p_status = 'blocked' AND v_reason IS NULL THEN RETURN work_planner_fail('reason_required'); END IF;
  IF p_status = t.status AND (p_status <> 'blocked' OR v_reason = t.block_reason) THEN
    RETURN jsonb_build_object('ok', true, 'version', t.version);
  END IF;

  v_changes := jsonb_build_object('status', jsonb_build_object('from', t.status, 'to', p_status));
  -- 已完成工作改回未完成、而交辦人已移出：改由負責人自己當交辦人，避免沒人能刪除或改負責人
  v_requester := t.requester_id;
  IF t.status = 'done' AND p_status <> 'done' AND NOT work_planner_is_member(t.circle_id, t.requester_id) THEN
    v_requester := p_actor;
    v_changes := v_changes || jsonb_build_object('requester_id', jsonb_build_object('from', t.requester_id, 'to', p_actor));
  END IF;

  UPDATE work_planner_tasks SET
    status = p_status, requester_id = v_requester,
    block_reason = CASE WHEN p_status = 'blocked' THEN v_reason END,
    return_reason = CASE WHEN p_status = 'done' THEN NULL ELSE return_reason END,
    done_at = CASE WHEN p_status = 'done' THEN now() END,
    version = version + 1, updated_at = now()
  WHERE id = t.id;
  PERFORM work_planner_log(t.id, t.circle_id, p_actor, 'status', v_changes, v_reason);
  RETURN jsonb_build_object('ok', true, 'version', t.version + 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_task_return(p_actor uuid, p_id uuid, p_version int, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t work_planner_tasks%ROWTYPE;
  v_reason text := NULLIF(work_planner_trim(p_reason), '');
BEGIN
  t := work_planner_task_lock(p_actor, p_id, false);
  IF t.id IS NULL THEN RETURN work_planner_fail('not_found'); END IF;
  IF p_actor <> t.requester_id OR t.owner_id = t.requester_id THEN RETURN work_planner_fail('forbidden'); END IF;
  IF p_version IS DISTINCT FROM t.version THEN RETURN work_planner_fail('conflict'); END IF;
  IF t.status <> 'done' THEN RETURN work_planner_fail('invalid_status'); END IF;
  -- 負責人已移出就不能退回（否則會出現沒人能完成的工作），要先改負責人
  IF NOT work_planner_is_member(t.circle_id, t.owner_id) THEN RETURN work_planner_fail('invalid_owner'); END IF;
  IF v_reason IS NULL THEN RETURN work_planner_fail('reason_required'); END IF;

  UPDATE work_planner_tasks SET status = 'doing', return_reason = v_reason, done_at = NULL, version = version + 1, updated_at = now()
  WHERE id = t.id;
  PERFORM work_planner_log(t.id, t.circle_id, p_actor, 'return', jsonb_build_object('status', jsonb_build_object('from', 'done', 'to', 'doing')), v_reason);
  RETURN jsonb_build_object('ok', true, 'version', t.version + 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_task_delete(p_actor uuid, p_id uuid, p_version int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t work_planner_tasks%ROWTYPE;
BEGIN
  t := work_planner_task_lock(p_actor, p_id, false);
  IF t.id IS NULL THEN RETURN work_planner_fail('not_found'); END IF;
  IF p_actor <> t.requester_id THEN RETURN work_planner_fail('forbidden'); END IF;
  IF p_version IS DISTINCT FROM t.version THEN RETURN work_planner_fail('conflict'); END IF;
  UPDATE work_planner_tasks SET deleted_at = now(), deleted_by = p_actor, version = version + 1, updated_at = now() WHERE id = t.id;
  PERFORM work_planner_log(t.id, t.circle_id, p_actor, 'delete', '{}'::jsonb, NULL);
  RETURN jsonb_build_object('ok', true, 'version', t.version + 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_task_restore(p_actor uuid, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t work_planner_tasks%ROWTYPE;
  v_owner uuid;
  v_changes jsonb := '{}'::jsonb;
BEGIN
  t := work_planner_task_lock(p_actor, p_id, true);
  IF t.id IS NULL OR p_actor <> t.requester_id THEN RETURN work_planner_fail('not_found'); END IF;
  IF t.deleted_at < now() - interval '30 days' THEN RETURN work_planner_fail('expired'); END IF;
  -- 刪除期間負責人被移出：未完成的工作改由交辦人負責
  v_owner := t.owner_id;
  IF t.status <> 'done' AND NOT work_planner_is_member(t.circle_id, t.owner_id) THEN
    v_owner := p_actor;
    v_changes := jsonb_build_object('owner_id', jsonb_build_object('from', t.owner_id, 'to', p_actor));
  END IF;
  UPDATE work_planner_tasks SET owner_id = v_owner, deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_at = now() WHERE id = t.id;
  PERFORM work_planner_log(t.id, t.circle_id, p_actor, 'restore', v_changes, NULL);
  RETURN jsonb_build_object('ok', true, 'version', t.version + 1);
END;
$$;

-- ------------------------------------------------------------ 專案
-- 改名時 p_circle 可給 NULL（由專案本身判斷）。
CREATE OR REPLACE FUNCTION public.work_planner_project_save(p_actor uuid, p_circle uuid, p_id uuid, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_name text := work_planner_trim(p_name);
  v_circle uuid := p_circle;
  v_id uuid := p_id;
BEGIN
  IF p_id IS NOT NULL THEN
    SELECT circle_id INTO v_circle FROM work_planner_projects WHERE id = p_id AND (p_circle IS NULL OR circle_id = p_circle);
  END IF;
  IF v_circle IS NULL OR NOT work_planner_enter(p_actor, v_circle) THEN RETURN work_planner_fail('not_found'); END IF;
  IF length(v_name) NOT BETWEEN 1 AND 60 THEN RETURN work_planner_fail('invalid_name'); END IF;
  BEGIN
    IF p_id IS NULL THEN
      INSERT INTO work_planner_projects (circle_id, name, created_by) VALUES (v_circle, v_name, p_actor) RETURNING id INTO v_id;
    ELSE
      UPDATE work_planner_projects SET name = v_name WHERE id = p_id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RETURN work_planner_fail('duplicate_name');
  END;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_project_archive(p_actor uuid, p_id uuid, p_archived boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_circle uuid;
BEGIN
  SELECT circle_id INTO v_circle FROM work_planner_projects WHERE id = p_id;
  IF v_circle IS NULL THEN RETURN work_planner_fail('not_found'); END IF;
  -- 排他鎖：避免封存的同時又有工作被放進這個專案
  PERFORM 1 FROM work_planner_circles WHERE id = v_circle AND is_active FOR UPDATE;
  IF NOT FOUND OR NOT work_planner_is_member(v_circle, p_actor) THEN RETURN work_planner_fail('not_found'); END IF;
  IF p_archived IS NULL THEN RETURN work_planner_fail('invalid_input'); END IF;
  BEGIN
    UPDATE work_planner_projects SET archived_at = CASE WHEN p_archived THEN COALESCE(archived_at, now()) END WHERE id = p_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN work_planner_fail('duplicate_name');
  END;
  RETURN jsonb_build_object('ok', true, 'id', p_id);
END;
$$;

-- ------------------------------------------------------------ 工作圈與成員（管理權限由 API 檢查，不要求 actor 是成員）
CREATE OR REPLACE FUNCTION public.work_planner_circle_save(p_actor uuid, p_id uuid, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_name text := work_planner_trim(p_name);
  v_old text;
  v_id uuid := p_id;
BEGIN
  IF p_id IS NOT NULL THEN
    SELECT name INTO v_old FROM work_planner_circles WHERE id = p_id AND is_active FOR UPDATE;
    IF NOT FOUND THEN RETURN work_planner_fail('not_found'); END IF;
  END IF;
  IF length(v_name) NOT BETWEEN 1 AND 30 THEN RETURN work_planner_fail('invalid_name'); END IF;
  IF v_name = v_old THEN RETURN jsonb_build_object('ok', true, 'id', p_id); END IF;
  BEGIN
    IF p_id IS NULL THEN
      INSERT INTO work_planner_circles (name, created_by) VALUES (v_name, p_actor) RETURNING id INTO v_id;
    ELSE
      UPDATE work_planner_circles SET name = v_name WHERE id = p_id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RETURN work_planner_fail('duplicate_name');
  END;
  PERFORM work_planner_log(NULL, v_id, p_actor, CASE WHEN p_id IS NULL THEN 'circle_create' ELSE 'circle_rename' END,
    jsonb_build_object('name', jsonb_build_object('from', v_old, 'to', v_name)), NULL);
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_member_add(p_actor uuid, p_circle uuid, p_user uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_sort int;
BEGIN
  PERFORM 1 FROM work_planner_circles WHERE id = p_circle AND is_active FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_user) THEN RETURN work_planner_fail('not_found'); END IF;
  IF work_planner_is_member(p_circle, p_user) THEN RETURN work_planner_fail('already_member'); END IF;
  SELECT COALESCE(max(sort_order), 0) + 1 INTO v_sort FROM work_planner_members WHERE circle_id = p_circle AND is_active;
  INSERT INTO work_planner_members (circle_id, user_id, sort_order, added_by) VALUES (p_circle, p_user, v_sort, p_actor)
  ON CONFLICT (circle_id, user_id) DO UPDATE SET is_active = true, sort_order = EXCLUDED.sort_order, added_by = EXCLUDED.added_by, added_at = now(), removed_at = NULL;
  PERFORM work_planner_log(NULL, p_circle, p_actor, 'member_add', jsonb_build_object('user_id', p_user), NULL);
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_planner_member_remove(p_actor uuid, p_circle uuid, p_user uuid, p_successor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t work_planner_tasks%ROWTYPE;
  v_owner uuid;
  v_requester uuid;
  v_changes jsonb;
BEGIN
  PERFORM 1 FROM work_planner_circles WHERE id = p_circle AND is_active FOR UPDATE;
  IF NOT FOUND OR NOT work_planner_is_member(p_circle, p_user) THEN RETURN work_planner_fail('not_found'); END IF;
  IF p_successor IS NOT NULL AND (p_successor = p_user OR NOT work_planner_is_member(p_circle, p_successor)) THEN
    RETURN work_planner_fail('invalid_successor');
  END IF;
  -- 只看非私人工作，回應才不會透露私人工作存在
  IF p_successor IS NULL AND EXISTS (
       SELECT 1 FROM work_planner_tasks WHERE circle_id = p_circle AND deleted_at IS NULL AND status <> 'done'
         AND NOT is_private AND p_user IN (owner_id, requester_id)) THEN
    RETURN work_planner_fail('successor_required');
  END IF;

  FOR t IN SELECT * FROM work_planner_tasks WHERE circle_id = p_circle AND deleted_at IS NULL AND status <> 'done'
             AND p_user IN (owner_id, requester_id) FOR UPDATE LOOP
    v_owner := t.owner_id;
    v_requester := t.requester_id;
    IF NOT t.is_private THEN
      IF v_owner = p_user THEN v_owner := p_successor; END IF;
      IF v_requester = p_user THEN v_requester := p_successor; END IF;
    ELSIF v_owner <> v_requester THEN
      IF v_owner = p_user THEN v_owner := v_requester; ELSE v_requester := v_owner; END IF;
    END IF;
    CONTINUE WHEN v_owner = t.owner_id AND v_requester = t.requester_id;
    v_changes := '{}'::jsonb;
    IF v_owner <> t.owner_id THEN
      v_changes := v_changes || jsonb_build_object('owner_id', jsonb_build_object('from', t.owner_id, 'to', v_owner));
    END IF;
    IF v_requester <> t.requester_id THEN
      v_changes := v_changes || jsonb_build_object('requester_id', jsonb_build_object('from', t.requester_id, 'to', v_requester));
    END IF;
    UPDATE work_planner_tasks SET owner_id = v_owner, requester_id = v_requester, version = version + 1, updated_at = now() WHERE id = t.id;
    PERFORM work_planner_log(t.id, p_circle, p_actor, 'handover', v_changes, NULL);
  END LOOP;

  UPDATE work_planner_members SET is_active = false, removed_at = now() WHERE circle_id = p_circle AND user_id = p_user;
  PERFORM work_planner_log(NULL, p_circle, p_actor, 'member_remove', jsonb_build_object('user_id', p_user, 'successor_id', p_successor), NULL);
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- p_user_ids 必須剛好是目前全部有效成員
CREATE OR REPLACE FUNCTION public.work_planner_member_sort(p_actor uuid, p_circle uuid, p_user_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM work_planner_circles WHERE id = p_circle AND is_active FOR UPDATE;
  IF NOT FOUND THEN RETURN work_planner_fail('not_found'); END IF;
  IF (SELECT array_agg(u ORDER BY u) FROM unnest(p_user_ids) u)
     IS DISTINCT FROM (SELECT array_agg(user_id ORDER BY user_id) FROM work_planner_members WHERE circle_id = p_circle AND is_active) THEN
    RETURN work_planner_fail('invalid_input');
  END IF;
  UPDATE work_planner_members m SET sort_order = x.n
    FROM unnest(p_user_ids) WITH ORDINALITY AS x(u, n)
   WHERE m.circle_id = p_circle AND m.user_id = x.u;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ------------------------------------------------------------ 函式權限：只給 service_role
DO $acl$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'work\_planner\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $acl$;

-- ------------------------------------------------------------ 權限碼（不建角色、不授權給任何角色）
INSERT INTO public.permissions (module, feature, code, action, description) VALUES
  ('work_planner', 'board', 'work_planner.board.view', 'view', '工作安排：檢視自己所屬工作圈的工作月表、甘特圖與工作量'),
  ('work_planner', 'board', 'work_planner.board.edit', 'edit', '工作安排：新增、編輯、交辦工作與專案（含檢視）'),
  ('work_planner', 'board', 'work_planner.board.manage', 'manage', '工作安排：管理工作圈與成員（含檢視、不含編輯）')
ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, feature = EXCLUDED.feature, action = EXCLUDED.action, description = EXCLUDED.description;

NOTIFY pgrst, 'reload schema';
COMMIT;
