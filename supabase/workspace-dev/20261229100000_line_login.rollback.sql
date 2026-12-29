-- 還原 LINE 登入資料庫：只移除本次新增的函式與四張表，不動其他資料。可重複執行。
-- 注意：四張表的資料（綁定、邀請、紀錄）會一併刪除。要先關閉 LINE_LOGIN_ENABLED 再執行；
-- 已有真實綁定時，執行前先備份，重新套用後所有人都要重新綁定。
BEGIN;
SET LOCAL lock_timeout = '10s';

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
