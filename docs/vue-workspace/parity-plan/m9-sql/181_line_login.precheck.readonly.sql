-- 補丁 181 唯讀預檢（單一 SELECT；只回代碼與人數，不含任何個資。查正式區請用唯讀工具）。
-- 欄位：item、value、ok（true 通過；false 要先處理或人工確認；NULL 只供參考）。
-- 前提：public.profiles、public.roles、public.user_roles、auth.users 這四張表存在（不存在時本查詢會直接報錯，同樣代表不可套用）。
WITH deps AS (
  SELECT d.s, d.t, d.c, d.types, (SELECT CASE WHEN ty.typtype = 'e' THEN 'enum' ELSE format_type(a.atttypid, NULL) END
        FROM pg_attribute a JOIN pg_type ty ON ty.oid = a.atttypid
       WHERE a.attrelid = to_regclass(d.s || '.' || d.t) AND a.attname = d.c AND a.attnum > 0 AND NOT a.attisdropped) AS actual
  FROM (VALUES
    ('auth', 'users', 'id', ARRAY['uuid']),
    ('auth', 'users', 'banned_until', ARRAY['timestamp with time zone']),
    ('public', 'profiles', 'id', ARRAY['uuid']),
    ('public', 'profiles', 'role', ARRAY['text', 'character varying', 'enum']),
    ('public', 'profiles', 'employee_code', ARRAY['text', 'character varying']),
    ('public', 'profiles', 'full_name', ARRAY['text', 'character varying']),
    ('public', 'roles', 'id', ARRAY['uuid']),
    ('public', 'roles', 'code', ARRAY['text', 'character varying']),
    ('public', 'user_roles', 'user_id', ARRAY['uuid']),
    ('public', 'user_roles', 'role_id', ARRAY['uuid']),
    ('public', 'user_roles', 'is_active', ARRAY['boolean']),
    ('public', 'user_roles', 'expires_at', ARRAY['timestamp with time zone'])
  ) AS d(s, t, c, types)
),
tabs AS (
  SELECT e.t, k.oid, k.relkind = 'r' AND (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN '!' ELSE '' END, ',' ORDER BY a.attname COLLATE "C")
        FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attnum > 0 AND NOT a.attisdropped) IS NOT DISTINCT FROM e.c AS same
  FROM (VALUES
    ('line_login_accounts', 'bound_at:timestamp with time zone!,bound_via:text!,display_name:text,last_login_at:timestamp with time zone,line_user_id:text!,picture_url:text,user_id:uuid!'),
    ('line_login_invites', 'created_at:timestamp with time zone!,created_by:uuid,expires_at:timestamp with time zone!,failed_attempts:integer!,id:uuid!,revoke_reason:text,revoked_at:timestamp with time zone,token_hash:text!,used_at:timestamp with time zone,user_id:uuid!'),
    ('line_login_states', 'browser_hash:text!,code_verifier:text!,completed_at:timestamp with time zone,consumed_at:timestamp with time zone,created_at:timestamp with time zone!,expires_at:timestamp with time zone!,id:uuid!,invite_id:uuid,line_display_name:text,line_picture_url:text,line_user_id:text,nonce:text!,purpose:text!,redirect_path:text,state_hash:text!,ticket_expires_at:timestamp with time zone,ticket_hash:text,user_id:uuid'),
    ('line_login_events', 'actor_id:uuid,created_at:timestamp with time zone!,detail:jsonb,event:text!,id:uuid!,target_label:text,target_user_id:uuid')
  ) AS e(t, c)
  LEFT JOIN pg_class k ON k.relnamespace = 'public'::regnamespace AND k.relname = e.t
),
idx AS (
  SELECT x.i, x.t, x.u FROM (VALUES
    ('line_login_accounts_pkey', 'line_login_accounts', true),
    ('line_login_accounts_line_user_id_key', 'line_login_accounts', true),
    ('line_login_invites_pkey', 'line_login_invites', true),
    ('line_login_invites_token_hash_key', 'line_login_invites', true),
    ('line_login_invites_one_open', 'line_login_invites', true),
    ('line_login_invites_user', 'line_login_invites', false),
    ('line_login_states_pkey', 'line_login_states', true),
    ('line_login_states_state_hash_key', 'line_login_states', true),
    ('line_login_states_ticket_hash_key', 'line_login_states', true),
    ('line_login_states_created', 'line_login_states', false),
    ('line_login_states_invite', 'line_login_states', false),
    ('line_login_states_user', 'line_login_states', false),
    ('line_login_events_pkey', 'line_login_events', true),
    ('line_login_events_target', 'line_login_events', false)
  ) AS x(i, t, u)
),
fns AS (
  SELECT e.sig, to_regprocedure(e.sig) AS oid, e.h = (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = to_regprocedure(e.sig)) AS same
  FROM (VALUES
    ('public.line_login_is_admin(uuid)', '2800055f2a7e8356b2205579ad65a39d'),
    ('public.line_login_is_disabled(uuid)', '396990e5ef53708db195854f52399b0d'),
    ('public.line_login_norm_code(text)', 'bb14f9a25e1b65482d3c30d0326b8d30'),
    ('public.line_login_invite_problem(uuid)', 'f650e7a030447b7194b415ad11798c47'),
    ('public.line_login_lock_user(uuid)', '36ec03c9d706075db4e36f1b096eb45e'),
    ('public.line_login_write_event(text,uuid,uuid,jsonb)', '7a3ad6035b4b4f585888ce19a6514ebf'),
    ('public.line_login_begin(text,text,text,text,text,text,uuid,text)', '5d8a499775b8c178c74aad0eaa7ec19c'),
    ('public.line_login_consume_state(text,text)', '436601e59032b375edf53c5cfd925475'),
    ('public.line_login_set_ticket(uuid,text,text,text,text)', 'de3ace248d30e091cf859b064d7f1ff0'),
    ('public.line_login_ticket_info(text,text)', '4d7a06fe19cf004fdf5648ad590427bd'),
    ('public.line_login_bind_by_ticket(text,text,text)', 'b645b6c7286084dab07a95594f94e44d'),
    ('public.line_login_bind_self(uuid,text,text,text)', 'a158ec3d7ce2d99715e2ceb86bff6fae'),
    ('public.line_login_lookup(text)', 'd435950ea090c63e9f1cc1bab17eb724'),
    ('public.line_login_touch(uuid,text,text,text)', '6cd2f0448ef37a082ad4a78f15f033d5'),
    ('public.line_login_create_invite(uuid,uuid,text,timestamptz)', 'bdacb75042c859147bd2febd11240684'),
    ('public.line_login_unbind(uuid,uuid,text)', 'e13f7d162b8cc17f4b70bd7f58de3d37'),
    ('public.line_login_revoke_invites(uuid,uuid,text)', 'ae4836cb2a097946bc1008b2947005b8'),
    ('public.line_login_log(text,uuid,uuid,jsonb)', '2e79d3b553e06c63068e51ff6933f008')
  ) AS e(sig, h)
),
admin_codes AS (SELECT unnest(ARRAY['admin', 'system_admin', 'full_admin', 'full_admin_role', 'dev_full_admin', 'owner', 'owner_role', 'admin_role']) AS code),
role_rows AS (SELECT to_jsonb(r) AS j FROM public.roles r),
active_roles AS (
  SELECT x.j->>'user_id' AS user_id, x.j->>'role_id' AS role_id
  FROM (SELECT to_jsonb(ur) AS j FROM public.user_roles ur) x
  WHERE (x.j->>'is_active')::boolean AND (x.j->>'expires_at' IS NULL OR (x.j->>'expires_at')::timestamptz > now())
),
prof AS (
  SELECT p.j->>'id' AS id, p.j->>'role' AS role,
         upper(btrim(COALESCE(p.j->>'employee_code', ''), E' \t\r\n\u3000')) AS code
  FROM (SELECT to_jsonb(x) AS j FROM public.profiles x) p
),
accounts AS (
  SELECT u.id::text AS id, u.banned_until > now() AS banned, p.id IS NOT NULL AS has_profile, p.role, COALESCE(p.code, '') AS code,
         EXISTS (SELECT 1 FROM active_roles a WHERE a.user_id = u.id::text) AS has_role,
         p.role = 'admin' OR EXISTS (SELECT 1 FROM active_roles a JOIN role_rows r ON r.j->>'id' = a.role_id
                                     WHERE a.user_id = u.id::text AND r.j->>'code' IN (SELECT code FROM admin_codes)) AS is_admin
  FROM auth.users u LEFT JOIN prof p ON p.id = u.id::text
),
dup AS (SELECT code FROM prof WHERE code <> '' GROUP BY code HAVING count(*) > 1)
SELECT '依賴欄位 ' || s || '.' || t || '.' || c AS item, COALESCE(actual, '不存在') AS value, COALESCE(actual = ANY (types), false) AS ok FROM deps
UNION ALL
SELECT '同名資料表 public.' || t, CASE WHEN oid IS NULL THEN '不存在' WHEN same THEN '已存在（結構與本補丁相同）' ELSE '已存在但結構不同' END, oid IS NULL OR COALESCE(same, false) FROM tabs
UNION ALL
SELECT '同名函式 ' || sig, CASE WHEN oid IS NULL THEN '不存在' WHEN same THEN '已存在（本文與本補丁相同）' ELSE '已存在但本文不同' END, oid IS NULL OR COALESCE(same, false) FROM fns
UNION ALL
SELECT '其他 line_login_ 函式（不屬於本補丁，應為 0）', count(*)::text, count(*) = 0 FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'line\_login\_%' AND NOT EXISTS (SELECT 1 FROM fns WHERE fns.oid = p.oid)
UNION ALL
SELECT '其他 line_login_ 資料表／索引／檢視（不屬於本補丁，應為 0）', count(*)::text, count(*) = 0 FROM pg_class k
  WHERE k.relnamespace = 'public'::regnamespace AND k.relname LIKE 'line\_login\_%'
    AND NOT (k.relkind = 'r' AND k.relname IN (SELECT t FROM tabs))
    AND NOT (k.relkind = 'i' AND EXISTS (SELECT 1 FROM idx JOIN pg_index ix ON ix.indexrelid = k.oid
              WHERE idx.i = k.relname AND ix.indrelid = to_regclass('public.' || idx.t) AND ix.indisunique = idx.u))
UNION ALL
SELECT '內建函式 gen_random_uuid()', (to_regprocedure('gen_random_uuid()') IS NOT NULL)::text, to_regprocedure('gen_random_uuid()') IS NOT NULL
UNION ALL
SELECT '內建函式 hashtextextended(text,bigint)', (to_regprocedure('pg_catalog.hashtextextended(text,bigint)') IS NOT NULL)::text, to_regprocedure('pg_catalog.hashtextextended(text,bigint)') IS NOT NULL
UNION ALL
SELECT '擴充 pgcrypto（本補丁不需要，僅供參考）', COALESCE((SELECT extversion FROM pg_extension WHERE extname = 'pgcrypto'), '未安裝'), NULL::boolean
UNION ALL
SELECT '角色代碼 ' || COALESCE(r.j->>'code', '(空白)'),
       '啟用人數 ' || (SELECT count(DISTINCT a.user_id) FROM active_roles a WHERE a.role_id = r.j->>'id')::text
         || '；' || CASE WHEN r.j->>'code' IN (SELECT code FROM admin_codes) THEN '函式視為管理員等級' ELSE '一般角色' END
         || '；名稱 ' || COALESCE(r.j->>'name', ''),
       CASE WHEN r.j->>'code' IN (SELECT code FROM admin_codes) THEN true
            WHEN COALESCE(r.j->>'code', '') || ' ' || COALESCE(r.j->>'name', '') ~* '(admin|owner|管理員|系統管理|老闆)' THEN false END
  FROM role_rows r
UNION ALL
SELECT '清單內的管理員代碼 ' || c.code, CASE WHEN EXISTS (SELECT 1 FROM role_rows r WHERE r.j->>'code' = c.code) THEN 'roles 有' ELSE 'roles 沒有' END, NULL::boolean FROM admin_codes c
UNION ALL SELECT '有登入帳號的人數', count(*)::text, NULL::boolean FROM accounts
UNION ALL SELECT '　其中沒有 profiles 資料', count(*) FILTER (WHERE NOT has_profile)::text, NULL::boolean FROM accounts
UNION ALL SELECT '　其中有員編', count(*) FILTER (WHERE code <> '')::text, NULL::boolean FROM accounts
UNION ALL SELECT '　其中沒有員編（無法發綁定邀請）', count(*) FILTER (WHERE code = '')::text, NULL::boolean FROM accounts
UNION ALL SELECT '　其中沒有任何有效角色', count(*) FILTER (WHERE NOT has_role)::text, NULL::boolean FROM accounts
UNION ALL SELECT '　其中員編與別人重複（無法發綁定邀請）', count(*) FILTER (WHERE code IN (SELECT code FROM dup))::text, NULL::boolean FROM accounts
UNION ALL SELECT '　其中停用中', count(*) FILTER (WHERE banned)::text, NULL::boolean FROM accounts
UNION ALL SELECT '　其中管理員等級（不能用邀請綁定）', count(*) FILTER (WHERE is_admin)::text, NULL::boolean FROM accounts
UNION ALL SELECT 'profiles.role = admin 的人數', count(*) FILTER (WHERE role = 'admin')::text, NULL::boolean FROM prof;
