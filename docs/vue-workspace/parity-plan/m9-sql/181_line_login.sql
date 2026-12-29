-- M9 正式區補丁 181「LINE 登入」資料庫（2026-12-28 寫好；正式區尚未套用，套用要使用者逐次同意）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261229100000_line_login.sql（資料表、函式、權限段落逐字相同，只有前置守衛較嚴）。
-- 白話：新增四張表（綁定、邀請、登入狀態、操作紀錄）與 18 支 line_login_* 函式；不改任何既有資料表、資料、函式與權限，不新增權限碼。
-- 四張表啟用 RLS、不建政策，只有伺服器（service_role）能讀寫與呼叫函式。套用後網站行為不變，要等 LINE_LOGIN_ENABLED="true" 才會用到。
-- 前置守衛（不符整批中止、未做任何修改）：
--   1. 函式實際讀寫的既有欄位都存在且型別相容（auth.users、profiles、roles、user_roles）。
--   2. 已存在的 line_login_* 資料表、索引、函式必須與本補丁相同（欄位清單、函式本文 md5）。
-- 可重複執行。預檢（唯讀）：181_line_login.precheck.readonly.sql。驗證（唯讀）：181_line_login.verify.sql。還原：181_line_login.rollback.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(d.s || '.' || d.t || '.' || d.c || '（' || COALESCE(a.actual, '不存在') || '）', '、') INTO v_bad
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
  CROSS JOIN LATERAL (SELECT (SELECT CASE WHEN ty.typtype = 'e' THEN 'enum' ELSE format_type(a.atttypid, NULL) END
        FROM pg_attribute a JOIN pg_type ty ON ty.oid = a.atttypid
       WHERE a.attrelid = to_regclass(d.s || '.' || d.t) AND a.attname = d.c AND a.attnum > 0 AND NOT a.attisdropped) AS actual) a
  WHERE a.actual IS NULL OR NOT (a.actual = ANY (d.types));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：缺少欄位或型別不符：%，已中止、未做任何修改', v_bad; END IF;

  -- 同名物件：已存在就必須是本補丁建立的（欄位、索引、函式本文都相符），否則中止
  SELECT string_agg(e.t, '、') INTO v_bad FROM (VALUES
    ('line_login_accounts', 'bound_at:timestamp with time zone!,bound_via:text!,display_name:text,last_login_at:timestamp with time zone,line_user_id:text!,picture_url:text,user_id:uuid!'),
    ('line_login_invites', 'created_at:timestamp with time zone!,created_by:uuid,expires_at:timestamp with time zone!,failed_attempts:integer!,id:uuid!,revoke_reason:text,revoked_at:timestamp with time zone,token_hash:text!,used_at:timestamp with time zone,user_id:uuid!'),
    ('line_login_states', 'browser_hash:text!,code_verifier:text!,completed_at:timestamp with time zone,consumed_at:timestamp with time zone,created_at:timestamp with time zone!,expires_at:timestamp with time zone!,id:uuid!,invite_id:uuid,line_display_name:text,line_picture_url:text,line_user_id:text,nonce:text!,purpose:text!,redirect_path:text,state_hash:text!,ticket_expires_at:timestamp with time zone,ticket_hash:text,user_id:uuid'),
    ('line_login_events', 'actor_id:uuid,created_at:timestamp with time zone!,detail:jsonb,event:text!,id:uuid!,target_label:text,target_user_id:uuid')
  ) AS e(t, c)
  JOIN pg_class k ON k.relnamespace = 'public'::regnamespace AND k.relname = e.t
  WHERE k.relkind <> 'r' OR (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN '!' ELSE '' END, ',' ORDER BY a.attname COLLATE "C")
        FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attnum > 0 AND NOT a.attisdropped) IS DISTINCT FROM e.c;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：同名資料表已存在但結構不是本補丁的：%，已中止、未做任何修改', v_bad; END IF;

  WITH x(i, t, u) AS (VALUES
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
  )
  SELECT string_agg(k.relname, '、') INTO v_bad FROM pg_class k
  WHERE k.relnamespace = 'public'::regnamespace AND k.relname LIKE 'line\_login\_%'
    AND NOT (k.relkind = 'r' AND k.relname IN ('line_login_accounts', 'line_login_invites', 'line_login_states', 'line_login_events'))
    AND NOT (k.relkind = 'i' AND EXISTS (SELECT 1 FROM x JOIN pg_index ix ON ix.indexrelid = k.oid
              WHERE x.i = k.relname AND ix.indrelid = to_regclass('public.' || x.t) AND ix.indisunique = x.u));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：有不屬於本補丁的 line_login_ 物件或索引：%，已中止、未做任何修改', v_bad; END IF;

  WITH e(sig, h) AS (VALUES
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
  )
  SELECT string_agg(p.oid::regprocedure::text, '、') INTO v_bad FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'line\_login\_%'
    AND NOT EXISTS (SELECT 1 FROM e WHERE to_regprocedure(e.sig) = p.oid AND e.h = md5(replace(p.prosrc, E'\r', '')));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '前置檢查失敗：同名函式已存在但不是本補丁的版本：%，已中止、未做任何修改', v_bad; END IF;
END $pre$;

-- ------------------------------------------------------------ 資料表
CREATE TABLE IF NOT EXISTS public.line_login_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  line_user_id text NOT NULL UNIQUE,
  display_name text,
  picture_url text,
  bound_at timestamptz NOT NULL DEFAULT now(),
  bound_via text NOT NULL CHECK (bound_via IN ('invite', 'self')),
  last_login_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.line_login_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_by uuid, -- 不設外鍵：避免擋住刪除使用者
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  failed_attempts int NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS line_login_invites_one_open
  ON public.line_login_invites(user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS line_login_invites_user ON public.line_login_invites(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.line_login_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash text NOT NULL UNIQUE,
  browser_hash text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('login', 'invite', 'self')),
  code_verifier text NOT NULL,
  nonce text NOT NULL,
  invite_id uuid REFERENCES public.line_login_invites(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  redirect_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '10 minutes'),
  consumed_at timestamptz,
  -- 以下是「LINE 已確認、等輸入員編」用
  ticket_hash text UNIQUE,
  line_user_id text,
  line_display_name text,
  line_picture_url text,
  ticket_expires_at timestamptz,
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS line_login_states_created ON public.line_login_states(created_at);
CREATE INDEX IF NOT EXISTS line_login_states_invite ON public.line_login_states(invite_id);
CREATE INDEX IF NOT EXISTS line_login_states_user ON public.line_login_states(user_id);

-- 不設任何外鍵：使用者刪除後紀錄仍保留
CREATE TABLE IF NOT EXISTS public.line_login_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event text NOT NULL,
  actor_id uuid,
  target_user_id uuid,
  target_label text,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS line_login_events_target ON public.line_login_events(target_user_id, created_at DESC);

DO $acl$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['line_login_accounts', 'line_login_invites', 'line_login_states', 'line_login_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', t);
  END LOOP;
END $acl$;

-- ------------------------------------------------------------ 內部輔助
-- 管理員等級：角色代碼清單要與 lib/workspace/user-management-rules.ts 的 ADMIN_LEVEL_ROLE_CODES 相同（有測試比對）。
CREATE OR REPLACE FUNCTION public.line_login_is_admin(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM profiles p WHERE p.id = p_user_id AND p.role = 'admin')
      OR EXISTS (
        SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = p_user_id AND ur.is_active AND (ur.expires_at IS NULL OR ur.expires_at > now())
          AND r.code = ANY (ARRAY['admin', 'system_admin', 'full_admin', 'full_admin_role', 'dev_full_admin', 'owner', 'owner_role', 'admin_role'])
      );
$$;

CREATE OR REPLACE FUNCTION public.line_login_is_disabled(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id AND u.banned_until > now());
$$;

-- 員編比對用：去頭尾空白（含全形空白）後轉大寫
CREATE OR REPLACE FUNCTION public.line_login_norm_code(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT upper(btrim(COALESCE(p_code, ''), E' \t\r\n\u3000'));
$$;

-- 邀請不能用的原因；可以用回 NULL
CREATE OR REPLACE FUNCTION public.line_login_invite_problem(p_invite_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((
    SELECT CASE
             WHEN i.revoke_reason = 'too_many_attempts' THEN 'invite_locked'
             WHEN i.used_at IS NOT NULL OR i.revoked_at IS NOT NULL THEN 'invite_invalid'
             WHEN i.expires_at <= now() THEN 'invite_expired'
             ELSE ''
           END
    FROM line_login_invites i WHERE i.id = p_invite_id
  ), 'invite_invalid');
$$;

-- 同一個使用者的綁定相關動作排隊執行（交易結束自動解除），避免併發與互相鎖死
CREATE OR REPLACE FUNCTION public.line_login_lock_user(p_user_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('line_login:' || COALESCE(p_user_id::text, ''), 0));
$$;

CREATE OR REPLACE FUNCTION public.line_login_write_event(p_event text, p_actor uuid, p_target uuid, p_detail jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO line_login_events(event, actor_id, target_user_id, target_label, detail)
  VALUES (p_event, p_actor, p_target,
    (SELECT NULLIF(btrim(concat_ws(' ', NULLIF(btrim(p.employee_code), ''), NULLIF(btrim(p.full_name), ''))), '') FROM profiles p WHERE p.id = p_target),
    p_detail);
$$;

-- ------------------------------------------------------------ 登入狀態
CREATE OR REPLACE FUNCTION public.line_login_begin(
  p_state_hash text, p_browser_hash text, p_purpose text, p_code_verifier text, p_nonce text,
  p_invite_token_hash text, p_user_id uuid, p_redirect_path text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_invite uuid;
  v_problem text;
BEGIN
  IF COALESCE(p_state_hash, '') = '' OR COALESCE(p_browser_hash, '') = '' OR COALESCE(p_code_verifier, '') = ''
     OR COALESCE(p_nonce, '') = '' OR p_purpose IS NULL OR p_purpose NOT IN ('login', 'invite', 'self')
     OR (p_purpose = 'self' AND p_user_id IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'state_invalid');
  END IF;

  IF p_purpose = 'invite' THEN
    SELECT id INTO v_invite FROM line_login_invites WHERE token_hash = p_invite_token_hash;
    v_problem := line_login_invite_problem(v_invite);
    IF v_problem <> '' THEN
      RETURN jsonb_build_object('ok', false, 'code', v_problem);
    END IF;
  END IF;

  DELETE FROM line_login_states WHERE created_at < now() - interval '1 day';

  INSERT INTO line_login_states(state_hash, browser_hash, purpose, code_verifier, nonce, invite_id, user_id, redirect_path)
  VALUES (p_state_hash, p_browser_hash, p_purpose, p_code_verifier, p_nonce, v_invite,
          CASE WHEN p_purpose = 'self' THEN p_user_id END, p_redirect_path);
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_login_consume_state(p_state_hash text, p_browser_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s line_login_states%ROWTYPE;
BEGIN
  -- 單一條件更新：併發時只有一個拿得到
  UPDATE line_login_states SET consumed_at = now()
   WHERE state_hash = p_state_hash AND browser_hash = p_browser_hash AND consumed_at IS NULL AND expires_at > now()
  RETURNING * INTO s;
  IF s.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'state_invalid');
  END IF;
  RETURN jsonb_build_object('ok', true, 'purpose', s.purpose, 'code_verifier', s.code_verifier, 'nonce', s.nonce,
    'state_id', s.id, 'user_id', s.user_id, 'invite_id', s.invite_id, 'redirect_path', s.redirect_path);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_login_set_ticket(
  p_state_id uuid, p_ticket_hash text, p_line_user_id text, p_display_name text, p_picture_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s line_login_states%ROWTYPE;
  v_target uuid;
  v_owner uuid;
  v_problem text;
BEGIN
  SELECT * INTO s FROM line_login_states WHERE id = p_state_id FOR UPDATE;
  IF s.id IS NULL OR s.consumed_at IS NULL OR s.purpose <> 'invite' OR s.ticket_hash IS NOT NULL OR s.completed_at IS NOT NULL
     OR COALESCE(p_ticket_hash, '') = '' OR COALESCE(p_line_user_id, '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'state_invalid');
  END IF;
  v_problem := line_login_invite_problem(s.invite_id);
  IF v_problem <> '' THEN
    RETURN jsonb_build_object('ok', false, 'code', v_problem);
  END IF;
  SELECT user_id INTO v_target FROM line_login_invites WHERE id = s.invite_id;
  SELECT user_id INTO v_owner FROM line_login_accounts WHERE line_user_id = p_line_user_id;
  IF v_owner IS NOT NULL AND v_owner <> v_target THEN
    RETURN jsonb_build_object('ok', false, 'code', 'line_taken');
  END IF;
  IF EXISTS (SELECT 1 FROM line_login_accounts WHERE user_id = v_target) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'already_bound');
  END IF;

  UPDATE line_login_states
     SET ticket_hash = p_ticket_hash, line_user_id = p_line_user_id, line_display_name = p_display_name,
         line_picture_url = p_picture_url, ticket_expires_at = now() + interval '10 minutes'
   WHERE id = s.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_login_ticket_info(p_ticket_hash text, p_browser_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s line_login_states%ROWTYPE;
  i line_login_invites%ROWTYPE;
  v_problem text;
BEGIN
  SELECT * INTO s FROM line_login_states
   WHERE ticket_hash = p_ticket_hash AND browser_hash = p_browser_hash AND completed_at IS NULL AND ticket_expires_at > now();
  IF s.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ticket_invalid');
  END IF;
  v_problem := line_login_invite_problem(s.invite_id);
  IF v_problem <> '' THEN
    RETURN jsonb_build_object('ok', false, 'code', v_problem);
  END IF;
  SELECT * INTO i FROM line_login_invites WHERE id = s.invite_id;
  RETURN jsonb_build_object('ok', true, 'line_display_name', s.line_display_name, 'line_picture_url', s.line_picture_url,
    'full_name', (SELECT full_name FROM profiles WHERE id = i.user_id), 'remaining', GREATEST(5 - i.failed_attempts, 0));
END;
$$;

-- ------------------------------------------------------------ 綁定
CREATE OR REPLACE FUNCTION public.line_login_bind_by_ticket(p_ticket_hash text, p_browser_hash text, p_employee_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s line_login_states%ROWTYPE;
  i line_login_invites%ROWTYPE;
  v_target uuid;
  v_code text;
  v_problem text;
  v_failed int;
BEGIN
  SELECT * INTO s FROM line_login_states
   WHERE ticket_hash = p_ticket_hash AND browser_hash = p_browser_hash FOR UPDATE;
  IF s.id IS NULL OR s.completed_at IS NOT NULL OR s.ticket_expires_at IS NULL OR s.ticket_expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ticket_invalid');
  END IF;

  SELECT user_id INTO v_target FROM line_login_invites WHERE id = s.invite_id;
  IF v_target IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invite_invalid');
  END IF;
  PERFORM line_login_lock_user(v_target);
  SELECT * INTO i FROM line_login_invites WHERE id = s.invite_id FOR UPDATE;
  v_problem := line_login_invite_problem(s.invite_id);
  IF v_problem <> '' THEN
    RETURN jsonb_build_object('ok', false, 'code', v_problem);
  END IF;
  SELECT line_login_norm_code(employee_code) INTO v_code FROM profiles WHERE id = v_target FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;

  IF EXISTS (SELECT 1 FROM line_login_accounts WHERE user_id = v_target) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'already_bound');
  END IF;
  IF EXISTS (SELECT 1 FROM line_login_accounts WHERE line_user_id = s.line_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'line_taken');
  END IF;
  IF line_login_is_admin(v_target) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'admin_target');
  END IF;
  IF line_login_is_disabled(v_target) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'disabled');
  END IF;
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'no_employee_code');
  END IF;

  IF line_login_norm_code(p_employee_code) <> v_code THEN
    v_failed := i.failed_attempts + 1;
    UPDATE line_login_invites
       SET failed_attempts = v_failed,
           revoked_at = CASE WHEN v_failed >= 5 THEN now() END,
           revoke_reason = CASE WHEN v_failed >= 5 THEN 'too_many_attempts' END
     WHERE id = i.id;
    IF v_failed >= 5 THEN
      PERFORM line_login_write_event('invite_locked', NULL, v_target, jsonb_build_object('invite_id', i.id));
      RETURN jsonb_build_object('ok', false, 'code', 'invite_locked', 'remaining', 0);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'code_mismatch', 'remaining', 5 - v_failed);
  END IF;

  BEGIN
    INSERT INTO line_login_accounts(user_id, line_user_id, display_name, picture_url, bound_via)
    VALUES (v_target, s.line_user_id, s.line_display_name, s.line_picture_url, 'invite');
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'code',
      CASE WHEN EXISTS (SELECT 1 FROM line_login_accounts WHERE user_id = v_target) THEN 'already_bound' ELSE 'line_taken' END);
  END;
  UPDATE line_login_invites SET used_at = now() WHERE id = i.id;
  UPDATE line_login_states SET completed_at = now() WHERE id = s.id;
  PERFORM line_login_write_event('bound', v_target, v_target, jsonb_build_object('via', 'invite', 'invite_id', i.id, 'line_name', s.line_display_name));
  RETURN jsonb_build_object('ok', true, 'user_id', v_target);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_login_bind_self(p_user_id uuid, p_line_user_id text, p_display_name text, p_picture_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM line_login_lock_user(p_user_id);
  IF COALESCE(p_line_user_id, '') = '' OR NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  IF line_login_is_disabled(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'disabled');
  END IF;
  IF EXISTS (SELECT 1 FROM line_login_accounts WHERE user_id = p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'already_bound');
  END IF;
  BEGIN
    INSERT INTO line_login_accounts(user_id, line_user_id, display_name, picture_url, bound_via)
    VALUES (p_user_id, p_line_user_id, p_display_name, p_picture_url, 'self');
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'code',
      CASE WHEN EXISTS (SELECT 1 FROM line_login_accounts WHERE user_id = p_user_id) THEN 'already_bound' ELSE 'line_taken' END);
  END;
  UPDATE line_login_invites SET revoked_at = now(), revoke_reason = 'bound'
   WHERE user_id = p_user_id AND used_at IS NULL AND revoked_at IS NULL;
  PERFORM line_login_write_event('bound', p_user_id, p_user_id, jsonb_build_object('via', 'self', 'line_name', p_display_name));
  RETURN jsonb_build_object('ok', true, 'user_id', p_user_id);
END;
$$;

-- ------------------------------------------------------------ 登入
CREATE OR REPLACE FUNCTION public.line_login_lookup(p_line_user_id text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('ok', true, 'user_id', (SELECT user_id FROM line_login_accounts WHERE line_user_id = p_line_user_id));
$$;

CREATE OR REPLACE FUNCTION public.line_login_touch(p_user_id uuid, p_line_user_id text, p_display_name text, p_picture_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE line_login_accounts
     SET display_name = p_display_name, picture_url = p_picture_url, last_login_at = now()
   WHERE user_id = p_user_id AND line_user_id = p_line_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  PERFORM line_login_write_event('login', p_user_id, p_user_id, NULL);
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ------------------------------------------------------------ 管理
CREATE OR REPLACE FUNCTION public.line_login_create_invite(p_actor uuid, p_user_id uuid, p_token_hash text, p_expires_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_code text;
  v_name text;
  v_id uuid;
BEGIN
  PERFORM line_login_lock_user(p_user_id);
  SELECT line_login_norm_code(employee_code), full_name INTO v_code, v_name FROM profiles WHERE id = p_user_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_found');
  END IF;
  IF EXISTS (SELECT 1 FROM line_login_accounts WHERE user_id = p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'already_bound');
  END IF;
  IF line_login_is_admin(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'admin_target');
  END IF;
  IF line_login_is_disabled(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'disabled');
  END IF;
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'no_employee_code');
  END IF;
  IF EXISTS (SELECT 1 FROM profiles WHERE id <> p_user_id AND line_login_norm_code(employee_code) = v_code) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'duplicate_employee_code');
  END IF;
  IF COALESCE(p_token_hash, '') = '' OR p_expires_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invite_invalid');
  END IF;

  UPDATE line_login_invites SET revoked_at = now(), revoke_reason = 'reissued'
   WHERE user_id = p_user_id AND used_at IS NULL AND revoked_at IS NULL;
  INSERT INTO line_login_invites(user_id, token_hash, created_by, expires_at)
  VALUES (p_user_id, p_token_hash, p_actor, p_expires_at)
  RETURNING id INTO v_id;
  PERFORM line_login_write_event('invite_created', p_actor, p_user_id, jsonb_build_object('invite_id', v_id, 'expires_at', p_expires_at));
  RETURN jsonb_build_object('ok', true, 'invite_id', v_id, 'name', v_name, 'expires_at', p_expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_login_unbind(p_actor uuid, p_user_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_unbound boolean;
  v_revoked int;
BEGIN
  PERFORM line_login_lock_user(p_user_id);
  DELETE FROM line_login_accounts WHERE user_id = p_user_id;
  v_unbound := FOUND;
  UPDATE line_login_invites SET revoked_at = now(), revoke_reason = COALESCE(p_reason, 'unbound')
   WHERE user_id = p_user_id AND used_at IS NULL AND revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  PERFORM line_login_write_event('unbound', p_actor, p_user_id,
    jsonb_build_object('reason', p_reason, 'had_binding', v_unbound, 'revoked_invites', v_revoked));
  RETURN jsonb_build_object('ok', true, 'unbound', v_unbound, 'revoked', v_revoked);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_login_revoke_invites(p_actor uuid, p_user_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_revoked int;
BEGIN
  PERFORM line_login_lock_user(p_user_id);
  UPDATE line_login_invites SET revoked_at = now(), revoke_reason = COALESCE(p_reason, 'revoked')
   WHERE user_id = p_user_id AND used_at IS NULL AND revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  IF v_revoked > 0 THEN
    PERFORM line_login_write_event('invite_revoked', p_actor, p_user_id, jsonb_build_object('reason', p_reason, 'revoked_invites', v_revoked));
  END IF;
  RETURN jsonb_build_object('ok', true, 'revoked', v_revoked);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_login_log(p_event text, p_actor uuid, p_target uuid, p_detail jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM line_login_write_event(p_event, p_actor, p_target, p_detail);
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ------------------------------------------------------------ 函式權限：只給 service_role
DO $acl$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'line\_login\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
