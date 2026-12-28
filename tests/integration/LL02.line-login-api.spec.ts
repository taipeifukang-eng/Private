import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  BASE,
  MOBILE_UA,
  approve,
  follow,
  lineAction,
  lineEnabled,
  lineFlow,
  llWorld,
  must,
  resultCode,
  session,
  sessionFacts,
  sha,
  startLine,
  tokenOf,
  type LlUser,
} from '../support/ll-fixtures';

// LINE 登入 API 層（docs/vue-workspace/parity-plan/line-login-design.md 第 5 節）。需要開啟 LINE 登入的測試站與模擬 LINE。

let world: ReturnType<typeof llWorld>;
let admin: LlUser;
let adminApi: APIRequestContext;
let roleId = '';
const open: APIRequestContext[] = [];
const keep = <T extends APIRequestContext>(api: T) => (open.push(api), api);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  test.skip(!(await lineEnabled()), '測試站沒有開啟 LINE 登入（用 E2E_BASE_URL 指到開啟的測試站）');
  world = llWorld();
  roleId = (await world.role('clerk', ['monthly.status.view_own', 'relationship_member.view', 'task.view_own'])).id;
  admin = await world.user({ profileRole: 'admin', name: 'LL管理員' });
  adminApi = await world.passwordLogin(admin);
});
test.afterAll(async () => {
  test.setTimeout(180_000);
  await Promise.all(open.map((a) => a.dispose()));
  await adminApi?.dispose();
  await world?.cleanup();
});

const fresh = async (headers: Record<string, string> = {}) => keep(await world.anonymous(headers));
const password = async (u: LlUser) => keep(await world.passwordLogin(u));
async function inviteFor(u: LlUser) {
  const r = await lineAction(adminApi, { action: 'invite', id: u.id });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ...r.body, token: tokenOf(r.body.url) } as { url: string; token: string; name: string; expiresAt: string };
}
/** 邀請 → LINE → 員編，全部完成。 */
async function bind(u: LlUser, line: string) {
  const { token } = await inviteFor(u);
  const api = await fresh();
  expect(await lineFlow(api, { purpose: 'invite', token }, line)).toBe('/workspace/index.html#/line-bind');
  const res = await api.post('/api/workspace/auth/line/bind', { data: { employeeCode: u.code } });
  expect(await res.json()).toMatchObject({ success: true, loggedIn: true });
  return { api, token };
}
const invitePage = async (token: string) => (await (await (await fresh()).post('/api/workspace/auth/line/invite', { data: { token } })).json()) as any;

test('現有密碼使用者綁 LINE：兩種方式登入都是同一個帳號，功能、權限、門市相同', async () => {
  test.setTimeout(120_000);
  const u = await world.user({ roleId, store: 'ZT01' });
  const byPassword = await session(await password(u));
  expect(byPassword.status).toBe(200);

  const { url, token, name, expiresAt } = await inviteFor(u);
  expect(url).toBe(`${BASE}/workspace/index.html#/line-invite/${token}`);
  expect(name).toBe(u.name);
  expect(Math.round((Date.parse(expiresAt) - Date.now()) / 86_400_000)).toBe(3);
  const stored = must(await world.db.from('line_login_invites').select('token_hash').eq('user_id', u.id).single(), '邀請') as any;
  expect(stored.token_hash, '資料庫只存雜湊').toBe(sha(token));

  const page = await invitePage(token);
  expect(page.valid).toBe(true);
  expect(page.name).not.toBe(u.name);
  expect(page.name).toContain('○');

  const binder = await fresh();
  expect(await lineFlow(binder, { purpose: 'invite', token }, world.lineId('same'))).toBe('/workspace/index.html#/line-bind');
  const info = await (await binder.get('/api/workspace/auth/line/bind')).json();
  expect(info).toMatchObject({ remaining: 5, name: page.name });
  const wrong = await binder.post('/api/workspace/auth/line/bind', { data: { employeeCode: 'NOPE' } });
  expect(wrong.status()).toBe(400);
  expect(await wrong.json()).toMatchObject({ code: 'code_mismatch', remaining: 4, error: '員工編號不符，還可以試 4 次。' });
  const right = await binder.post('/api/workspace/auth/line/bind', { data: { employeeCode: ` ${u.code.toLowerCase()} ` } });
  expect(await right.json()).toMatchObject({ success: true, loggedIn: true });
  const byBind = await session(binder);
  expect(byBind.body.user.id).toBe(u.id);

  const line = await fresh();
  expect(await lineFlow(line, { purpose: 'login' }, world.lineId('same'))).toBe('/');
  const byLine = await session(line);
  expect(byLine.body.user.id).toBe(u.id);
  expect(sessionFacts(byLine.body)).toEqual(sessionFacts(byPassword.body));
  expect(sessionFacts(byLine.body).stores).toEqual(['ZT01']);
  // 密碼登入照常可用
  expect((await session(await password(u))).body.user.id).toBe(u.id);
  // 邀請用過就不能再用
  expect(await invitePage(token)).toMatchObject({ valid: false, code: 'invite_invalid' });
  const again = await (await fresh()).post('/api/workspace/auth/line/start', { data: { purpose: 'invite', token } });
  expect(again.status()).toBe(400);
  expect((await lineAction(adminApi, { action: 'invite', id: u.id })).body.code).toBe('already_bound');
});

test('未綁定、取消、state 換瀏覽器或重複使用、callback 併發', async () => {
  test.setTimeout(120_000);
  const api = await fresh();
  expect(resultCode(await lineFlow(api, { purpose: 'login' }, world.lineId('nobody')))).toBe('not_bound');
  expect((await session(api)).status).toBe(401);
  expect(resultCode(await lineFlow(api, { purpose: 'login' }, world.lineId('nobody'), 'cancel'))).toBe('cancelled');

  // 換瀏覽器：另一個用戶端拿到 callback 網址
  const owner = await fresh();
  const stolen = await approve(owner, await startLine(owner, { purpose: 'login' }), world.lineId('same'));
  const other = await fresh();
  await startLine(other, { purpose: 'login' });
  expect(resultCode(await follow(other, stolen))).toBe('state_invalid');
  expect(resultCode(await follow(await fresh(), stolen))).toBe('state_invalid');
  expect((await session(other)).status).toBe(401);
  // 原本的瀏覽器仍可完成，之後重送同一網址就失效
  expect(await follow(owner, stolen)).toBe('/');
  expect(resultCode(await follow(owner, stolen))).toBe('state_invalid');

  // 併發：同一個 callback 同時打五次，只有一次成功
  const burst = await fresh();
  const callback = await approve(burst, await startLine(burst, { purpose: 'login' }), world.lineId('same'));
  const results = await Promise.all(Array.from({ length: 5 }, () => follow(burst, callback)));
  expect(results.filter((r) => r === '/')).toHaveLength(1);
  expect(results.filter((r) => resultCode(r) === 'state_invalid')).toHaveLength(4);
});

test('手機與電腦的授權網址、主機不同時換網址、惡意 redirect、沒有 Origin 不接受', async () => {
  test.setTimeout(120_000);
  const desktop = await startLine(await fresh(), { purpose: 'login' });
  expect(desktop).toContain('prompt=login%20consent');
  expect(desktop).toContain('code_challenge_method=S256');
  expect(desktop).not.toContain('mock-secret');
  const phone = await startLine(await fresh({ 'User-Agent': MOBILE_UA }), { purpose: 'login' });
  expect(phone).not.toContain('prompt=');

  const otherHost = BASE.replace('localhost', '127.0.0.1');
  const moved = await (await fresh({ Origin: otherHost })).post(`${otherHost}/api/workspace/auth/line/start`, { data: { purpose: 'login' } });
  expect(await moved.json()).toEqual({ switchOrigin: BASE });

  for (const redirect of ['https://evil.example.test/', '//evil.example.test', '/\\evil.example.test', 'javascript:alert(1)']) {
    const api = await fresh();
    expect(await lineFlow(api, { purpose: 'login', redirect }, world.lineId('same')), redirect).toBe('/');
  }
  expect(await lineFlow(await fresh(), { purpose: 'login', redirect: '/workspace/index.html#/open/x' }, world.lineId('same'))).toBe('/workspace/index.html#/open/x');

  const noOrigin = await fetch(`${BASE}/api/workspace/auth/line/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ purpose: 'login' }) });
  expect(noOrigin.status).toBe(403);
  const self = await (await fresh()).post('/api/workspace/auth/line/start', { data: { purpose: 'self' } });
  expect(self.status(), '本人綁定不能由公開 API 開始').toBe(400);
});

test('邀請：過期、重發讓舊連結失效、LINE 已綁別人、管理員不能用連結', async () => {
  test.setTimeout(120_000);
  const u = await world.user({ roleId });
  const old = await inviteFor(u);
  must(await world.db.from('line_login_invites').update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq('token_hash', sha(old.token)), '改過期');
  expect(await invitePage(old.token)).toMatchObject({ valid: false, code: 'invite_expired' });
  const blocked = await (await fresh()).post('/api/workspace/auth/line/start', { data: { purpose: 'invite', token: old.token } });
  expect((await blocked.json()).code).toBe('invite_expired');

  const first = await inviteFor(u);
  // 舊連結走到一半時管理員重發
  const half = await fresh();
  const pending = await approve(half, await startLine(half, { purpose: 'invite', token: first.token }), world.lineId('half'));
  const second = await inviteFor(u);
  expect(await invitePage(first.token)).toMatchObject({ valid: false, code: 'invite_invalid' });
  expect(resultCode(await follow(half, pending))).toBe('invite_invalid');

  // LINE 已經綁在第一個測試的帳號上
  expect(resultCode(await lineFlow(await fresh(), { purpose: 'invite', token: second.token }, world.lineId('same')))).toBe('line_taken');

  const boss = await world.user({ profileRole: 'admin', name: 'LL另一位管理員' });
  const refused = await lineAction(adminApi, { action: 'invite', id: boss.id });
  expect(refused.status).toBe(400);
  expect(refused.body.code).toBe('admin_target');

  const noRole = await world.user();
  expect((await lineAction(adminApi, { action: 'invite', id: noRole.id })).body.error).toContain('還沒有任何角色');
});

test('管理員本人綁定：密碼錯誤擋下，正確後綁定並可用 LINE 登入', async () => {
  test.setTimeout(120_000);
  const api = await password(admin);
  const wrong = await lineAction(api, { action: 'self-start', password: 'wrong-password' });
  expect(wrong).toMatchObject({ status: 400, body: { error: '密碼不正確' } });
  const ok = await lineAction(api, { action: 'self-start', password: admin.password });
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  const callback = await approve(api, ok.body.url, world.lineId('boss'));
  expect(resultCode(await follow(api, callback))).toBe('self_bound');
  expect((await session(api)).body.user.id, '原本的登入不受影響').toBe(admin.id);
  const line = await fresh();
  expect(await lineFlow(line, { purpose: 'login' }, world.lineId('boss'))).toBe('/');
  expect((await session(line)).body).toMatchObject({ isAdmin: true, user: { id: admin.id } });

  // 本人綁定途中登出（或換人）就不成立
  const other = await world.user({ profileRole: 'admin', name: 'LL換人測試' });
  const otherApi = await password(other);
  const started = await lineAction(otherApi, { action: 'self-start', password: other.password });
  const pending = await approve(otherApi, started.body.url, world.lineId('boss2'));
  expect((await otherApi.post('/api/workspace/logout', { data: {} })).ok()).toBe(true);
  expect(resultCode(await follow(otherApi, pending))).toBe('state_invalid');
});

test('非管理員呼叫各操作一律 403，未登入 401；停用與離職不能發邀請', async () => {
  test.setTimeout(150_000);
  const editorRole = await world.role('editor', ['user.user.view', 'user.user.create', 'user.user.edit', 'role.user_role.assign']);
  const editor = await world.user({ roleId: editorRole.id });
  const target = await world.user({ roleId });
  const api = await password(editor);
  for (const action of ['invite', 'unbind', 'signout', 'disable', 'enable'] as const) {
    expect((await lineAction(api, { action, id: target.id })).status, action).toBe(403);
    expect((await lineAction(await fresh(), { action, id: target.id })).status, `${action} 未登入`).toBe(401);
  }
  expect((await lineAction(api, { action: 'self-start', password: editor.password })).status).toBe(403);
  expect((await api.get(`/api/workspace/users/line?events=${target.id}`)).status()).toBe(403);
  expect((await lineAction(adminApi, { action: 'disable', id: admin.id })).status, '不能停用自己').toBe(400);

  expect((await lineAction(adminApi, { action: 'disable', id: target.id })).status).toBe(200);
  expect((await lineAction(adminApi, { action: 'invite', id: target.id })).body.code).toBe('disabled');
  expect((await lineAction(adminApi, { action: 'enable', id: target.id })).status).toBe(200);

  const stores = await world.stores();
  const gone = await world.user({ roleId });
  must(await world.db.from('store_employees').insert({ store_id: stores.ZT01.id, employee_code: gone.code, employee_name: gone.name, employment_status: 'resigned', employment_type: 'full_time', is_active: false }), '離職員工主檔');
  const refused = await lineAction(adminApi, { action: 'invite', id: gone.id });
  expect(refused.status).toBe(400);
  expect(refused.body.error).toContain('已離職');
  const list = await (await adminApi.get('/api/workspace/users')).json();
  expect(list.users.find((x: any) => x.id === gone.id)).toMatchObject({ is_resigned: true, line: { status: 'none' } });

  const events = await (await adminApi.get(`/api/workspace/users/line?events=${target.id}`)).json();
  expect(events.events.map((e: any) => e.event)).toEqual(expect.arrayContaining(['disabled', 'enabled']));
});

test('直接建立使用者：沒有 Email 顯示空白；重複員編、管理員角色、內部代號、無權限都拒絕', async () => {
  test.setTimeout(120_000);
  const code = world.code('NEW1');
  const created = await adminApi.post('/api/workspace/users', { data: { action: 'create', full_name: 'LL新人', employee_code: code, role_ids: [roleId] } });
  const body = await created.json();
  expect(created.status(), JSON.stringify(body)).toBe(200);
  world.track(body.id);
  const list = await (await adminApi.get('/api/workspace/users')).json();
  const row = list.users.find((x: any) => x.id === body.id);
  expect(row).toMatchObject({ email: '', is_line_only: true, line: { status: 'none' } });
  expect(JSON.stringify(list)).not.toContain('line-only.fk.invalid');
  const detail = await (await adminApi.get(`/api/workspace/users?id=${body.id}`)).text();
  expect(detail).not.toContain('line-only.fk.invalid');

  const post = (data: Record<string, unknown>, api = adminApi) => api.post('/api/workspace/users', { data: { action: 'create', full_name: 'LL新人', ...data } });
  expect((await post({ employee_code: code.toLowerCase() })).status()).toBe(409);
  expect((await post({ employee_code: world.code('NEW2'), email: 'x@line-only.fk.invalid' })).status()).toBe(400);
  const adminRole = must(await world.db.from('roles').select('id').in('code', ['admin', 'system_admin', 'owner_role', 'admin_role', 'dev_full_admin', 'full_admin']).eq('is_active', true).limit(1), '管理員角色') as any[];
  if (adminRole.length) expect((await post({ employee_code: world.code('NEW3'), role_ids: [adminRole[0].id] })).status()).toBe(400);
  const plain = await world.user({ roleId });
  expect((await post({ employee_code: world.code('NEW4') }, await password(plain))).status()).toBe(403);

  // 忘記密碼：內部代號與一般信箱回同一句話
  const forgot = async (email: string) => {
    const res = await (await fresh()).post('/api/workspace/auth/forgot-password', { data: { email } });
    return { status: res.status(), body: await res.json() };
  };
  const internal = (await world.db.auth.admin.getUserById(body.id)).data.user.email as string;
  expect(await forgot(internal)).toEqual(await forgot(`ll02-${world.tag}-nobody@example.test`));
});

test('只用 LINE 的帳號：不能自己設密碼；解除綁定清掉密碼；沒綁定仍可登出所有裝置', async () => {
  test.setTimeout(150_000);
  const code = world.code('ONLY1');
  const created = await adminApi.post('/api/workspace/users', { data: { action: 'create', full_name: 'LL只用LINE', employee_code: code, role_ids: [roleId] } });
  const { id } = await created.json();
  expect(created.status()).toBe(200);
  world.track(id);
  const u = { id, code, email: '', password: '', name: 'LL只用LINE' };
  const { api } = await bind(u, world.lineId('only'));
  const email = (await world.db.auth.admin.getUserById(id)).data.user.email as string;

  const refused = await api.post('/api/workspace/auth/reset-password', { data: { password: 'Abcdef12345', confirmPassword: 'Abcdef12345' } });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error).toContain('只使用 LINE 登入');

  // 「登出所有裝置」不動綁定
  expect((await lineAction(adminApi, { action: 'signout', id })).status).toBe(200);
  expect((await session(api)).status).toBe(401);
  const again = await fresh();
  expect(await lineFlow(again, { purpose: 'login' }, world.lineId('only'))).toBe('/');

  // 瀏覽器可以直接打 Supabase 設密碼（不經本站路由），解除綁定時要清掉
  const planted = `Planted-${world.tag}-aA1!`;
  expect((await world.db.auth.admin.updateUserById(id, { password: planted })).error).toBeNull();
  await password({ id, code, email, password: planted, name: u.name });
  const unbound = await lineAction(adminApi, { action: 'unbind', id });
  expect(unbound.status).toBe(200);
  expect(unbound.body.warning).toBeUndefined();
  expect((await session(again)).status).toBe(401);
  const after = await (await fresh()).post('/api/workspace/login', { data: { email, password: planted } });
  expect(after.status(), '舊密碼不能再登入').not.toBe(200);
  // 沒有綁定的帳號也能再登出一次
  expect((await lineAction(adminApi, { action: 'signout', id })).status).toBe(200);
  const events = await (await adminApi.get(`/api/workspace/users/line?events=${id}`)).json();
  expect(events.events.map((e: any) => e.event)).toContain('signed_out');
});
