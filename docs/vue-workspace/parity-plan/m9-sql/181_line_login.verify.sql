-- 181 驗證（唯讀；套用後 ok 全 true）。
WITH tabs AS (
  SELECT e.t, k.oid, k.relrowsecurity, COALESCE(k.relkind = 'r' AND (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN '!' ELSE '' END, ',' ORDER BY a.attname COLLATE "C")
        FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attnum > 0 AND NOT a.attisdropped) = e.c, false) AS same, k.relacl, k.relowner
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
  SELECT e.sig, p.oid, p.proacl, p.proowner, p.prosecdef, p.proconfig, p.proname,
         COALESCE(md5(replace(p.prosrc, E'\r', '')) = e.h, false) AS same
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
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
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
UNION ALL SELECT '索引存在且唯一性相符：' || i, EXISTS (SELECT 1 FROM pg_index ix WHERE ix.indexrelid = to_regclass('public.' || idx.i)
       AND ix.indrelid = to_regclass('public.' || idx.t) AND ix.indisunique = idx.u AND ix.indisvalid) FROM idx
UNION ALL SELECT '函式存在且本文相符：' || sig, same FROM fns
UNION ALL SELECT 'anon／authenticated／PUBLIC 不能執行：' || sig,
       COALESCE(NOT has_function_privilege('anon', oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', oid, 'EXECUTE')
         AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(proacl, acldefault('f', proowner))) a WHERE a.grantee = 0), false) FROM fns
UNION ALL SELECT 'service_role 可以執行：' || sig, COALESCE(has_function_privilege('service_role', oid, 'EXECUTE'), false) FROM fns
UNION ALL SELECT 'search_path 固定：' || sig, COALESCE(proconfig @> ARRAY['search_path=public, pg_temp'], false) FROM fns
UNION ALL SELECT 'SECURITY DEFINER（line_login_norm_code 除外）：' || sig, COALESCE(prosecdef = (proname <> 'line_login_norm_code'), false) FROM fns
UNION ALL SELECT 'line_login_ 函式剛好 18 支', count(*) = 18 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'line\_login\_%';
