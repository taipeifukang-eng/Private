import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { ADMIN_LEVEL_ROLE_CODES } from '../../lib/workspace/user-management-rules';

// LINE 登入資料庫層（docs/vue-workspace/parity-plan/line-login-design.md 第 3 節；DEV 遷移 20261229100000_line_login）。
// 只連 DEV、不需要網站。資料只用自己建立的帳號（ll01db-<本次代碼>-*@example.test）、角色與列，結束時刪除並重查為 0。

const nodeRequire = createRequire(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const { assertDevEnvironment } = nodeRequire('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
const { createClient } = nodeRequire('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };

const TAG = randomUUID().slice(0, 8);
const ROLE_DESCRIPTION = 'll01 db test role';
const TABLES = ['line_login_accounts', 'line_login_invites', 'line_login_states', 'line_login_events'];
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

let env: Record<string, string>;
let db: any;
const userIds: string[] = [];
const stateHashes: string[] = [];
const roleIds: string[] = [];
let seq = 0;

const client = (key: string) => createClient(env.NEXT_PUBLIC_SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });

function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
}
const rpc = async (name: string, args: Record<string, unknown>) => must(await db.rpc(name, args), name) as any;

type TestUser = { id: string; code: string; email: string; password: string; name: string };
async function newUser(over: { code?: string | null; role?: string } = {}): Promise<TestUser> {
  seq += 1;
  const email = `ll01db-${TAG}-${seq}@example.test`;
  const password = `${randomUUID()}aA1!`;
  const name = `LL01測試${seq}`;
  const created = must(await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } }), '建立帳號') as any;
  const id = created.user.id as string;
  userIds.push(id);
  const code = over.code === undefined ? `ZLL${TAG.toUpperCase()}${seq}` : over.code;
  must(await db.from('profiles').update({ full_name: name, employee_code: code, role: over.role || 'member' }).eq('id', id), '設定人員資料');
  return { id, code: code || '', email, password, name };
}
const lineId = (tag: string) => `U-ll01-${TAG}-${tag}`;

async function invite(userId: string, expiresInMs = 3 * 86_400_000) {
  const token = randomUUID();
  const res = await rpc('line_login_create_invite', {
    p_actor: userId, p_user_id: userId, p_token_hash: sha(token), p_expires_at: new Date(Date.now() + expiresInMs).toISOString(),
  });
  return { ...res, tokenHash: sha(token) };
}

type Purpose = 'login' | 'invite' | 'self';
async function begin(purpose: Purpose, opts: { tokenHash?: string; userId?: string } = {}) {
  const state = sha(randomUUID());
  const browser = sha(randomUUID());
  stateHashes.push(state);
  const res = await rpc('line_login_begin', {
    p_state_hash: state, p_browser_hash: browser, p_purpose: purpose, p_code_verifier: 'verifier', p_nonce: 'nonce',
    p_invite_token_hash: opts.tokenHash ?? null, p_user_id: opts.userId ?? null, p_redirect_path: '/workspace/index.html',
  });
  return { res, state, browser };
}

/** 走到「LINE 已確認、等輸入員編」。 */
async function ticketFor(tokenHash: string, line: string) {
  const b = await begin('invite', { tokenHash });
  expect(b.res).toEqual({ ok: true });
  const consumed = await rpc('line_login_consume_state', { p_state_hash: b.state, p_browser_hash: b.browser });
  expect(consumed.ok).toBe(true);
  const ticket = sha(randomUUID());
  const set = await rpc('line_login_set_ticket', { p_state_id: consumed.state_id, p_ticket_hash: ticket, p_line_user_id: line, p_display_name: 'LINE 名稱', p_picture_url: null });
  expect(set).toEqual({ ok: true });
  return { ticket, browser: b.browser, stateId: consumed.state_id as string };
}
const bind = (t: { ticket: string; browser: string }, code: string | null) =>
  rpc('line_login_bind_by_ticket', { p_ticket_hash: t.ticket, p_browser_hash: t.browser, p_employee_code: code });

const inviteRows = async (userId: string) =>
  must(await db.from('line_login_invites').select('*').eq('user_id', userId).order('created_at'), '讀取邀請') as any[];
const accountRow = async (userId: string) =>
  (must(await db.from('line_login_accounts').select('*').eq('user_id', userId), '讀取綁定') as any[])[0];
const eventNames = async (userId: string) =>
  (must(await db.from('line_login_events').select('event').eq('target_user_id', userId), '讀取紀錄') as any[]).map((r) => r.event);

test.beforeAll(async () => {
  ({ env } = assertDevEnvironment({ root: ROOT }));
  db = client(env.SUPABASE_SERVICE_ROLE_KEY);
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  if (stateHashes.length) must(await db.from('line_login_states').delete().in('state_hash', stateHashes), '清除狀態');
  if (roleIds.length) {
    must(await db.from('user_roles').delete().in('role_id', roleIds), '清除指派');
    must(await db.from('roles').delete().in('id', roleIds).eq('description', ROLE_DESCRIPTION), '清除角色');
  }
  if (!userIds.length) return;
  must(await db.from('line_login_events').delete().in('target_user_id', userIds), '清除紀錄');
  const left: string[] = [];
  for (const id of userIds) {
    const got = await db.auth.admin.getUserById(id);
    if (!got.data?.user) continue;
    const del = await db.auth.admin.deleteUser(id);
    if (del.error) left.push(id);
  }
  expect(left, '清除帳號').toEqual([]);
  for (const table of TABLES.slice(0, 3)) {
    expect(must(await db.from(table).select('user_id').in('user_id', userIds), `重查 ${table}`), table).toEqual([]);
  }
});

test('anon 與登入者讀不到、寫不進四張表，也呼叫不了函式', async () => {
  const u = await newUser();
  const anon = client(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const authed = client(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  must(await authed.auth.signInWithPassword({ email: u.email, password: u.password }), '登入測試帳號');
  const zero = '00000000-0000-0000-0000-000000000000';
  const calls: [string, Record<string, unknown>][] = [
    ['line_login_begin', { p_state_hash: 'x', p_browser_hash: 'x', p_purpose: 'login', p_code_verifier: 'x', p_nonce: 'x', p_invite_token_hash: null, p_user_id: null, p_redirect_path: null }],
    ['line_login_consume_state', { p_state_hash: 'x', p_browser_hash: 'x' }],
    ['line_login_set_ticket', { p_state_id: zero, p_ticket_hash: 'x', p_line_user_id: 'x', p_display_name: null, p_picture_url: null }],
    ['line_login_ticket_info', { p_ticket_hash: 'x', p_browser_hash: 'x' }],
    ['line_login_bind_by_ticket', { p_ticket_hash: 'x', p_browser_hash: 'x', p_employee_code: 'x' }],
    ['line_login_bind_self', { p_user_id: u.id, p_line_user_id: lineId('anon'), p_display_name: null, p_picture_url: null }],
    ['line_login_lookup', { p_line_user_id: 'x' }],
    ['line_login_touch', { p_user_id: u.id, p_line_user_id: 'x', p_display_name: null, p_picture_url: null }],
    ['line_login_create_invite', { p_actor: u.id, p_user_id: u.id, p_token_hash: 'x', p_expires_at: new Date().toISOString() }],
    ['line_login_unbind', { p_actor: u.id, p_user_id: u.id, p_reason: 'x' }],
    ['line_login_revoke_invites', { p_actor: u.id, p_user_id: u.id, p_reason: 'x' }],
    ['line_login_log', { p_event: 'x', p_actor: null, p_target: u.id, p_detail: null }],
    ['line_login_is_admin', { p_user_id: u.id }],
    ['line_login_is_disabled', { p_user_id: u.id }],
    ['line_login_norm_code', { p_code: 'x' }],
    ['line_login_invite_problem', { p_invite_id: zero }],
    ['line_login_lock_user', { p_user_id: u.id }],
    ['line_login_write_event', { p_event: 'x', p_actor: null, p_target: u.id, p_detail: null }],
  ];
  for (const [who, c] of [['anon', anon], ['authenticated', authed]] as const) {
    for (const table of TABLES) {
      const read = await c.from(table).select('*').limit(1);
      expect(read.error?.code, `${who} 讀 ${table}`).toBe('42501');
      const write = await c.from(table).insert({});
      expect(write.error?.code, `${who} 寫 ${table}`).toBe('42501');
    }
    for (const [name, args] of calls) {
      const res = await c.rpc(name, args);
      expect(res.error?.code, `${who} 呼叫 ${name}`).toBe('42501');
    }
  }
  expect(await eventNames(u.id)).toEqual([]);
  expect(await accountRow(u.id)).toBeUndefined();
});

test('登入狀態：併發 consume 只成功一次；瀏覽器不符、過期、不存在都拒絕；舊狀態順手清掉', async () => {
  const b = await begin('login');
  expect(b.res).toEqual({ ok: true });
  const wrong = await rpc('line_login_consume_state', { p_state_hash: b.state, p_browser_hash: sha('other') });
  expect(wrong).toEqual({ ok: false, code: 'state_invalid' });
  const results = await Promise.all(Array.from({ length: 8 }, () => rpc('line_login_consume_state', { p_state_hash: b.state, p_browser_hash: b.browser })));
  const ok = results.filter((r) => r.ok);
  expect(ok).toHaveLength(1);
  expect(ok[0]).toMatchObject({ purpose: 'login', code_verifier: 'verifier', nonce: 'nonce', redirect_path: '/workspace/index.html', user_id: null, invite_id: null });
  expect(results.filter((r) => !r.ok).every((r) => r.code === 'state_invalid')).toBe(true);

  const late = await begin('login');
  must(await db.from('line_login_states').update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq('state_hash', late.state), '改過期');
  expect(await rpc('line_login_consume_state', { p_state_hash: late.state, p_browser_hash: late.browser })).toEqual({ ok: false, code: 'state_invalid' });

  must(await db.from('line_login_states').update({ created_at: new Date(Date.now() - 2 * 86_400_000).toISOString() }).eq('state_hash', late.state), '改建立時間');
  await begin('login');
  expect(must(await db.from('line_login_states').select('id').eq('state_hash', late.state), '重查')).toEqual([]);

  expect((await begin('self')).res).toEqual({ ok: false, code: 'state_invalid' });
  expect((await begin('invite', { tokenHash: sha('nope') })).res).toEqual({ ok: false, code: 'invite_invalid' });
});

test('重發邀請作廢舊邀請（含併發重發只留一筆有效）', async () => {
  const u = await newUser();
  const first = await invite(u.id);
  const held = await ticketFor(first.tokenHash, lineId('reissue'));
  const second = await invite(u.id);
  expect(second.ok).toBe(true);
  expect((await begin('invite', { tokenHash: first.tokenHash })).res).toEqual({ ok: false, code: 'invite_invalid' });
  expect(await bind(held, u.code)).toEqual({ ok: false, code: 'invite_invalid' });
  expect((await begin('invite', { tokenHash: second.tokenHash })).res).toEqual({ ok: true });

  const many = await Promise.all(Array.from({ length: 5 }, () => invite(u.id)));
  expect(many.every((r) => r.ok)).toBe(true);
  const rows = await inviteRows(u.id);
  expect(rows).toHaveLength(7);
  expect(rows.filter((r) => !r.used_at && !r.revoked_at)).toHaveLength(1);
  expect((await eventNames(u.id)).filter((e) => e === 'invite_created')).toHaveLength(7);
});

test('邀請過期、待完成憑證過期、作廢邀請', async () => {
  const u = await newUser();
  const old = await invite(u.id, -1000);
  expect((await begin('invite', { tokenHash: old.tokenHash })).res).toEqual({ ok: false, code: 'invite_expired' });

  const fresh = await invite(u.id);
  const t = await ticketFor(fresh.tokenHash, lineId('expire'));
  must(await db.from('line_login_invites').update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq('token_hash', fresh.tokenHash), '改過期');
  expect(await rpc('line_login_ticket_info', { p_ticket_hash: t.ticket, p_browser_hash: t.browser })).toEqual({ ok: false, code: 'invite_expired' });
  expect(await bind(t, u.code)).toEqual({ ok: false, code: 'invite_expired' });

  const again = await invite(u.id);
  const t2 = await ticketFor(again.tokenHash, lineId('expire2'));
  must(await db.from('line_login_states').update({ ticket_expires_at: new Date(Date.now() - 1000).toISOString() }).eq('id', t2.stateId), '憑證改過期');
  expect(await bind(t2, u.code)).toEqual({ ok: false, code: 'ticket_invalid' });

  expect(await rpc('line_login_revoke_invites', { p_actor: u.id, p_user_id: u.id, p_reason: 'disabled' })).toEqual({ ok: true, revoked: 1 });
  expect((await begin('invite', { tokenHash: again.tokenHash })).res).toEqual({ ok: false, code: 'invite_invalid' });
  expect(await accountRow(u.id)).toBeUndefined();
});

test('員編大小寫與前後空白（含全形）不影響；綁定成功寫入資料且憑證只能用一次', async () => {
  const u = await newUser({ code: `ZllMix${TAG}` });
  const inv = await invite(u.id);
  const t = await ticketFor(inv.tokenHash, lineId('ok'));
  expect(await rpc('line_login_ticket_info', { p_ticket_hash: t.ticket, p_browser_hash: t.browser }))
    .toEqual({ ok: true, line_display_name: 'LINE 名稱', line_picture_url: null, full_name: u.name, remaining: 5 });
  expect(await rpc('line_login_ticket_info', { p_ticket_hash: t.ticket, p_browser_hash: sha('other') })).toEqual({ ok: false, code: 'ticket_invalid' });
  expect(await bind({ ticket: t.ticket, browser: sha('other') }, u.code)).toEqual({ ok: false, code: 'ticket_invalid' });

  expect(await bind(t, `\u3000 ${u.code.toLowerCase()}\t `)).toEqual({ ok: true, user_id: u.id });
  expect(await accountRow(u.id)).toMatchObject({ line_user_id: lineId('ok'), bound_via: 'invite', display_name: 'LINE 名稱' });
  expect((await inviteRows(u.id))[0].used_at).toBeTruthy();
  expect(await bind(t, u.code)).toEqual({ ok: false, code: 'ticket_invalid' });
  expect((await begin('invite', { tokenHash: inv.tokenHash })).res).toEqual({ ok: false, code: 'invite_invalid' });
  expect((await invite(u.id)).code).toBe('already_bound');

  expect(await rpc('line_login_lookup', { p_line_user_id: lineId('ok') })).toEqual({ ok: true, user_id: u.id });
  expect(await rpc('line_login_lookup', { p_line_user_id: lineId('nobody') })).toEqual({ ok: true, user_id: null });
  expect(await rpc('line_login_touch', { p_user_id: u.id, p_line_user_id: lineId('ok'), p_display_name: '新名稱', p_picture_url: 'https://example.test/a.png' })).toEqual({ ok: true });
  const row = await accountRow(u.id);
  expect(row).toMatchObject({ display_name: '新名稱', picture_url: 'https://example.test/a.png' });
  expect(row.last_login_at).toBeTruthy();
  expect(await rpc('line_login_touch', { p_user_id: u.id, p_line_user_id: lineId('nobody'), p_display_name: null, p_picture_url: null })).toEqual({ ok: false, code: 'not_found' });

  expect(await rpc('line_login_unbind', { p_actor: u.id, p_user_id: u.id, p_reason: '測試' })).toEqual({ ok: true, unbound: true, revoked: 0 });
  expect(await rpc('line_login_unbind', { p_actor: u.id, p_user_id: u.id, p_reason: '測試' })).toEqual({ ok: true, unbound: false, revoked: 0 });
  expect(await accountRow(u.id)).toBeUndefined();
  expect(await eventNames(u.id)).toEqual(expect.arrayContaining(['invite_created', 'bound', 'login', 'unbound']));
  const labels = must(await db.from('line_login_events').select('target_label').eq('target_user_id', u.id).limit(1), '讀標籤') as any[];
  expect(labels[0].target_label).toBe(`${u.code} ${u.name}`);
});

test('員編錯 5 次作廢，錯誤次數確實保留', async () => {
  const u = await newUser();
  const inv = await invite(u.id);
  const t = await ticketFor(inv.tokenHash, lineId('wrong'));
  for (let i = 1; i <= 4; i += 1) {
    expect(await bind(t, i === 1 ? null : `WRONG${i}`)).toEqual({ ok: false, code: 'code_mismatch', remaining: 5 - i });
    expect((await inviteRows(u.id))[0].failed_attempts).toBe(i);
  }
  expect((await rpc('line_login_ticket_info', { p_ticket_hash: t.ticket, p_browser_hash: t.browser })).remaining).toBe(1);
  expect(await bind(t, 'WRONG5')).toEqual({ ok: false, code: 'invite_locked', remaining: 0 });
  expect((await inviteRows(u.id))[0]).toMatchObject({ failed_attempts: 5, revoke_reason: 'too_many_attempts' });
  expect(await bind(t, u.code)).toEqual({ ok: false, code: 'invite_locked' });
  expect((await begin('invite', { tokenHash: inv.tokenHash })).res).toEqual({ ok: false, code: 'invite_locked' });
  expect(await eventNames(u.id)).toContain('invite_locked');
  expect(await accountRow(u.id)).toBeUndefined();
});

test('併發輸錯員編：次數不會少算，最多只到 5 次', async () => {
  const u = await newUser();
  const inv = await invite(u.id);
  const t = await ticketFor(inv.tokenHash, lineId('burst'));
  const results = await Promise.all(Array.from({ length: 8 }, () => bind(t, 'WRONG')));
  expect(results.filter((r) => r.code === 'code_mismatch')).toHaveLength(4);
  expect(results.filter((r) => r.code === 'invite_locked')).toHaveLength(4);
  expect((await inviteRows(u.id))[0].failed_attempts).toBe(5);
});

test('LINE 已被別人綁定：確認身分、輸入員編、本人綁定三處都拒絕', async () => {
  const a = await newUser();
  const b = await newUser();
  const line = lineId('taken');
  const tb = await ticketFor((await invite(b.id)).tokenHash, line); // b 先走到輸入員編，之後 a 先綁走
  expect(await rpc('line_login_bind_self', { p_user_id: a.id, p_line_user_id: line, p_display_name: 'A', p_picture_url: null })).toEqual({ ok: true, user_id: a.id });
  expect((await accountRow(a.id)).bound_via).toBe('self');
  expect(await bind(tb, b.code)).toEqual({ ok: false, code: 'line_taken' });
  expect(await rpc('line_login_bind_self', { p_user_id: b.id, p_line_user_id: line, p_display_name: 'B', p_picture_url: null })).toEqual({ ok: false, code: 'line_taken' });
  expect(await rpc('line_login_bind_self', { p_user_id: a.id, p_line_user_id: lineId('taken2'), p_display_name: 'A', p_picture_url: null })).toEqual({ ok: false, code: 'already_bound' });

  const again = await invite(b.id);
  const state = await begin('invite', { tokenHash: again.tokenHash });
  const consumed = await rpc('line_login_consume_state', { p_state_hash: state.state, p_browser_hash: state.browser });
  expect(await rpc('line_login_set_ticket', { p_state_id: consumed.state_id, p_ticket_hash: sha(randomUUID()), p_line_user_id: line, p_display_name: null, p_picture_url: null }))
    .toEqual({ ok: false, code: 'line_taken' });
  expect(await accountRow(b.id)).toBeUndefined();
});

test('本人綁定會作廢該帳號未用的邀請', async () => {
  const u = await newUser();
  const inv = await invite(u.id);
  await rpc('line_login_bind_self', { p_user_id: u.id, p_line_user_id: lineId('selfrevoke'), p_display_name: null, p_picture_url: null });
  expect((await inviteRows(u.id))[0]).toMatchObject({ revoke_reason: 'bound' });
  expect((await begin('invite', { tokenHash: inv.tokenHash })).res).toEqual({ ok: false, code: 'invite_invalid' });
  const s = await begin('self', { userId: u.id });
  expect(await rpc('line_login_consume_state', { p_state_hash: s.state, p_browser_hash: s.browser })).toMatchObject({ ok: true, purpose: 'self', user_id: u.id });
});

test('併發綁定：兩人搶同一個 LINE、同一憑證重送，都只成功一次', async () => {
  for (let round = 0; round < 3; round += 1) {
    const a = await newUser();
    const b = await newUser();
    const line = lineId(`race${round}`);
    const ta = await ticketFor((await invite(a.id)).tokenHash, line);
    const tb = await ticketFor((await invite(b.id)).tokenHash, line);
    const results = await Promise.all([bind(ta, a.code), bind(tb, b.code)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, code: 'line_taken' });
    expect(must(await db.from('line_login_accounts').select('user_id').eq('line_user_id', line), '查綁定')).toHaveLength(1);
  }
  const c = await newUser();
  const tc = await ticketFor((await invite(c.id)).tokenHash, lineId('double'));
  const twice = await Promise.all([bind(tc, c.code), bind(tc, c.code), bind(tc, c.code)]);
  expect(twice.filter((r) => r.ok)).toHaveLength(1);
  expect(twice.filter((r) => !r.ok).map((r) => r.code)).toEqual(['ticket_invalid', 'ticket_invalid']);

  // 重發邀請與綁定同時發生：不可出錯（死結）
  for (let round = 0; round < 3; round += 1) {
    const d = await newUser();
    const td = await ticketFor((await invite(d.id)).tokenHash, lineId(`mix${round}`));
    const [bound, reissued] = await Promise.all([bind(td, d.code), invite(d.id)]);
    expect(bound.ok !== reissued.ok, '兩者只會有一個成功').toBe(true);
  }
});

test('管理員等級角色清單與程式一致', async () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase/workspace-dev/20261229100000_line_login.sql'), 'utf8');
  const list = sql.match(/r\.code = ANY \(ARRAY\[([^\]]+)\]\)/);
  expect(list).toBeTruthy();
  expect(list![1].split(',').map((s) => s.trim().replace(/'/g, ''))).toEqual([...ADMIN_LEVEL_ROLE_CODES]);
});

test('管理員等級拒絕：發邀請與綁定時都查；指派停用或到期不算', async () => {
  // 舊式管理員身分
  const legacy = await newUser({ role: 'admin' });
  expect((await invite(legacy.id)).code).toBe('admin_target');
  expect(await inviteRows(legacy.id)).toEqual([]);

  // 發邀請後才升為管理員
  const later = await newUser();
  const t = await ticketFor((await invite(later.id)).tokenHash, lineId('promoted'));
  must(await db.from('profiles').update({ role: 'admin' }).eq('id', later.id), '升為管理員');
  expect(await bind(t, later.code)).toEqual({ ok: false, code: 'admin_target' });
  expect(await accountRow(later.id)).toBeUndefined();

  // 管理員等級角色：只用 DEV 上還沒有的代碼，不動別人的角色
  const existing = (must(await db.from('roles').select('code').in('code', [...ADMIN_LEVEL_ROLE_CODES]), '查角色') as any[]).map((r) => r.code);
  const free = ADMIN_LEVEL_ROLE_CODES.find((c) => !existing.includes(c));
  expect(free, 'DEV 需有一個未使用的管理員等級代碼').toBeTruthy();
  const role = must(await db.from('roles').insert({ name: `LL01 ${TAG}`, code: free, description: ROLE_DESCRIPTION, is_system: false, is_active: false }).select('id').single(), '建立角色') as any;
  roleIds.push(role.id);

  const member = await newUser();
  const t2 = await ticketFor((await invite(member.id)).tokenHash, lineId('rbac'));
  const grant = must(await db.from('user_roles').insert({ user_id: member.id, role_id: role.id, is_active: true }).select('id').single(), '指派') as any;
  expect(await bind(t2, member.code)).toEqual({ ok: false, code: 'admin_target' });
  expect((await invite(member.id)).code).toBe('admin_target');

  must(await db.from('user_roles').update({ expires_at: '2020-01-01T00:00:00Z' }).eq('id', grant.id), '改到期');
  expect((await invite(member.id)).ok).toBe(true);
  must(await db.from('user_roles').update({ expires_at: null, is_active: false }).eq('id', grant.id), '改停用');
  expect((await invite(member.id)).ok).toBe(true);
});

test('停用帳號拒絕：發邀請、綁定、本人綁定', async () => {
  const u = await newUser();
  const t = await ticketFor((await invite(u.id)).tokenHash, lineId('banned'));
  must(await db.auth.admin.updateUserById(u.id, { ban_duration: '24h' }), '停用');
  expect(await bind(t, u.code)).toEqual({ ok: false, code: 'disabled' });
  expect((await invite(u.id)).code).toBe('disabled');
  expect(await rpc('line_login_bind_self', { p_user_id: u.id, p_line_user_id: lineId('banned'), p_display_name: null, p_picture_url: null })).toEqual({ ok: false, code: 'disabled' });
  expect(await accountRow(u.id)).toBeUndefined();
});

test('沒有員編、員編重複、查無帳號都不能發邀請', async () => {
  const none = await newUser({ code: null });
  expect((await invite(none.id)).code).toBe('no_employee_code');
  const a = await newUser({ code: `ZLLDUP${TAG}` });
  await newUser({ code: ` zlldup${TAG} ` });
  expect((await invite(a.id)).code).toBe('duplicate_employee_code');
  const ghost = await rpc('line_login_create_invite', { p_actor: a.id, p_user_id: randomUUID(), p_token_hash: sha(randomUUID()), p_expires_at: new Date().toISOString() });
  expect(ghost).toEqual({ ok: false, code: 'not_found' });
});

test('刪除使用者不會被新表擋住；綁定、邀請、狀態跟著刪，紀錄保留', async () => {
  const u = await newUser();
  const inv = await invite(u.id);
  const t = await ticketFor(inv.tokenHash, lineId('delete'));
  expect((await bind(t, u.code)).ok).toBe(true);
  const self = await begin('self', { userId: u.id });
  await rpc('line_login_log', { p_event: 'll01_test', p_actor: u.id, p_target: u.id, p_detail: { note: '測試' } });

  const del = await db.auth.admin.deleteUser(u.id);
  expect(del.error).toBeNull();
  expect(await accountRow(u.id)).toBeUndefined();
  expect(await inviteRows(u.id)).toEqual([]);
  expect(must(await db.from('line_login_states').select('id').in('state_hash', [self.state]), '查狀態')).toEqual([]);
  expect(must(await db.from('line_login_states').select('id').eq('id', t.stateId), '查狀態')).toEqual([]);
  expect(await eventNames(u.id)).toEqual(expect.arrayContaining(['invite_created', 'bound', 'll01_test']));
});
