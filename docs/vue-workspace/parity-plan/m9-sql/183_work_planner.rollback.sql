-- 補丁 183 還原：移除 20 支 work_planner_* 函式、五張 work_planner_* 表與三個權限碼。**只寫檔未套用；執行要使用者逐次同意。** 不動其他物件。
--
-- 建議：出問題時先到角色權限畫面取消勾選三個 work_planner.board.* 權限，所有人就看不到入口、API 也會拒絕；
--       資料全部保留，之後勾回來即可繼續用。一般不需要跑本檔。
--
-- 直接跑本檔的後果（無法復原，除非事先備份）：
--   1. 所有工作圈、成員、專案、工作（含已刪除）與異動紀錄一併刪除。
--   2. 三個權限碼刪除，使用者在各角色勾過的授權一併刪除；重新套用後要重新勾。
--   3. 網站程式若還是新版，工作安排畫面會直接出錯。
--
-- 守衛（不符整批中止、未做任何修改）：
--   A. 版本守衛與補丁相同：現有的 work_planner_* 物件與權限碼必須是本補丁的版本。
--   B. 資料守衛：只要已有任何工作（含已刪除）或成員就中止。
-- 確定要連資料一起刪時：先備份五張表與三個權限碼的授權，再把下面「SET LOCAL lock_timeout」之後那一行
--   -- SET LOCAL work_planner.confirm_rollback = 'delete-all-data';
-- 開頭的兩個減號拿掉，整份檔案一次執行。這個設定只在本次交易有效；拿掉就代表同意上面三項後果。
-- 可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';
-- SET LOCAL work_planner.confirm_rollback = 'delete-all-data';

DO $rb$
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
END $rb$;

DO $data$
DECLARE
  v_tasks bigint := 0;
  v_members bigint := 0;
BEGIN
  -- 先鎖表再計數，避免檢查後到刪表前又有人寫入
  IF to_regclass('public.work_planner_tasks') IS NOT NULL THEN
    LOCK TABLE public.work_planner_tasks IN ACCESS EXCLUSIVE MODE;
    SELECT count(*) INTO v_tasks FROM public.work_planner_tasks;
  END IF;
  IF to_regclass('public.work_planner_members') IS NOT NULL THEN
    LOCK TABLE public.work_planner_members IN ACCESS EXCLUSIVE MODE;
    SELECT count(*) INTO v_members FROM public.work_planner_members;
  END IF;
  IF (v_tasks > 0 OR v_members > 0) AND current_setting('work_planner.confirm_rollback', true) IS DISTINCT FROM 'delete-all-data' THEN
    RAISE EXCEPTION '已有資料（工作 % 筆、成員 % 筆），已中止、未做任何修改。先看檔頭說明', v_tasks, v_members;
  END IF;
END $data$;

DROP FUNCTION IF EXISTS public.work_planner_task_create(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.work_planner_task_update(uuid, uuid, int, jsonb, text);
DROP FUNCTION IF EXISTS public.work_planner_task_status(uuid, uuid, int, text, text);
DROP FUNCTION IF EXISTS public.work_planner_task_return(uuid, uuid, int, text);
DROP FUNCTION IF EXISTS public.work_planner_task_delete(uuid, uuid, int);
DROP FUNCTION IF EXISTS public.work_planner_task_restore(uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_project_save(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.work_planner_project_archive(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.work_planner_circle_save(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.work_planner_member_add(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_member_remove(uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_member_sort(uuid, uuid, uuid[]);
DROP FUNCTION IF EXISTS public.work_planner_fields(jsonb, jsonb, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_log(uuid, uuid, uuid, text, jsonb, text);
DROP FUNCTION IF EXISTS public.work_planner_task_lock(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS public.work_planner_enter(uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_is_member(uuid, uuid);
DROP FUNCTION IF EXISTS public.work_planner_date(text);
DROP FUNCTION IF EXISTS public.work_planner_trim(text);
DROP FUNCTION IF EXISTS public.work_planner_fail(text);
DROP TABLE IF EXISTS public.work_planner_events;
DROP TABLE IF EXISTS public.work_planner_tasks;
DROP TABLE IF EXISTS public.work_planner_projects;
DROP TABLE IF EXISTS public.work_planner_members;
DROP TABLE IF EXISTS public.work_planner_circles;

DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code IN ('work_planner.board.view', 'work_planner.board.edit', 'work_planner.board.manage'));
DELETE FROM public.permissions WHERE code IN ('work_planner.board.view', 'work_planner.board.edit', 'work_planner.board.manage');

NOTIFY pgrst, 'reload schema';
COMMIT;
