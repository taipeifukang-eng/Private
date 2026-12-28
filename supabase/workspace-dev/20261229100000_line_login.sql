-- LINE 登入資料庫（DEV）。介面見 docs/vue-workspace/parity-plan/line-login-design.md 第 3 節。
-- 白話：新增四張表（綁定、邀請、登入狀態、操作紀錄）與 line_login_* 函式；不改任何既有資料表、函式與權限。
-- 四張表啟用 RLS、不建政策，只有伺服器（service_role）能讀寫與呼叫函式。可重複執行。
-- 業務上的拒絕一律回傳 {ok:false, code}，不用 RAISE（否則員編輸錯次數會被還原）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('auth.users') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.roles') IS NULL OR to_regclass('public.user_roles') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少帳號或角色資料表';
  END IF;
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
