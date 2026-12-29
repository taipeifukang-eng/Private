-- 補丁 181 還原：移除 18 支 line_login_* 函式與四張 line_login_* 表。**只寫檔未套用；執行要使用者逐次同意。** 不動其他資料表與函式。
--
-- 建議：出問題時先把網站的 LINE_LOGIN_ENABLED 關掉（不是 "true" 即可，重新部署後生效），不要直接跑本檔。
--       關掉開關網站就不會再查這四張表，資料全部保留，之後打開即可繼續用。
--
-- 直接跑本檔的後果（無法復原，除非事先備份四張表）：
--   1. 所有人的 LINE 綁定消失，重新套用後每個人都要重新發邀請、重新綁定。
--   2. 未使用的綁定連結全部失效，登入與綁定的操作紀錄（稽核）一併刪除。
--   3. 沒有 Email、只用 LINE 登入的帳號（@line-only.fk.invalid）會完全無法登入。
--   4. 本檔不會解除已停用的帳號（auth.users 的停用狀態保留）；關閉開關前要先逐一恢復，或之後到 Supabase 後台解除。
-- 執行前：先關閉 LINE_LOGIN_ENABLED 並部署完成，再備份四張表（開關還開著時刪表，LINE 相關功能會直接出錯）。
--
-- 守衛：現有的 line_login_* 物件必須是本補丁的版本，否則整批中止。可重複執行。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rb$
DECLARE v_bad text;
BEGIN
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
END $rb$;

DROP FUNCTION IF EXISTS public.line_login_begin(text, text, text, text, text, text, uuid, text);
DROP FUNCTION IF EXISTS public.line_login_consume_state(text, text);
DROP FUNCTION IF EXISTS public.line_login_set_ticket(uuid, text, text, text, text);
DROP FUNCTION IF EXISTS public.line_login_ticket_info(text, text);
DROP FUNCTION IF EXISTS public.line_login_bind_by_ticket(text, text, text);
DROP FUNCTION IF EXISTS public.line_login_bind_self(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.line_login_lookup(text);
DROP FUNCTION IF EXISTS public.line_login_touch(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.line_login_create_invite(uuid, uuid, text, timestamptz);
DROP FUNCTION IF EXISTS public.line_login_unbind(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.line_login_revoke_invites(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.line_login_log(text, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.line_login_write_event(text, uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.line_login_lock_user(uuid);
DROP FUNCTION IF EXISTS public.line_login_invite_problem(uuid);
DROP FUNCTION IF EXISTS public.line_login_norm_code(text);
DROP FUNCTION IF EXISTS public.line_login_is_disabled(uuid);
DROP FUNCTION IF EXISTS public.line_login_is_admin(uuid);

DROP TABLE IF EXISTS public.line_login_states;
DROP TABLE IF EXISTS public.line_login_invites;
DROP TABLE IF EXISTS public.line_login_accounts;
DROP TABLE IF EXISTS public.line_login_events;

NOTIFY pgrst, 'reload schema';
COMMIT;
