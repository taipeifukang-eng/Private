import { createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, request as playwrightRequest, type APIRequestContext } from '@playwright/test';

/**
 * LL02／LL03（LINE 登入）共用工具。
 * 需要：開啟 LINE 登入的本機測試站（E2E_BASE_URL，例如 http://localhost:3012）與 scripts/mock-line-server.cjs（3013）。
 * 資料只用自己建立的帳號（ll02-<本次代碼>-*@example.test、員編 ZLL<代碼>*）、角色與列；cleanup() 刪除後重查為 0。
 */
const nodeRequire = createRequire(path.join(__dirname, 'll-fixtures.ts'));
const ROOT = path.resolve(__dirname, '..', '..');
const { assertDevEnvironment } = nodeRequire('./env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
const { resolveBaseUrl } = nodeRequire('./env-refs.cjs') as { resolveBaseUrl: () => string };
const { createClient } = nodeRequire('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };

export const BASE = resolveBaseUrl();
export const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
export const LL_TABLES = ['line_login_accounts', 'line_login_invites', 'line_login_states', 'line_login_events'];
export const sha = (v: string) => createHash('sha256').update(v).digest('hex');

export function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
}
export function adminDb(): any {
  const { env } = assertDevEnvironment({ root: ROOT });
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function lineEnabled(): Promise<boolean> {
  const res = await fetch(`${BASE}/api/workspace/auth/line/status`).catch(() => null);
  return !!res?.ok && (await res.json()).enabled === true;
}

export type LlUser = { id: string; email: string; password: string; code: string; name: string };

export function llWorld() {
  const tag = randomBytes(3).toString('hex');
  const db = adminDb();
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const userIds: string[] = [];
  const roleIds: string[] = [];
  const codes: string[] = [];
  let seq = 0;

  const code = (suffix: string) => {
    const value = `ZLL${tag}${suffix}`.toUpperCase();
    codes.push(value);
    return value;
  };
  const lineId = (name: string) => `U-ll-${tag}-${name}`;

  async function stores(): Promise<Record<string, { id: string; name: string }>> {
    const rows = must(await db.from('stores').select('id,store_code,store_name').in('store_code', ['ZT01', 'ZT02']), '讀取測試門市') as any[];
    return Object.fromEntries(rows.map((r) => [r.store_code, { id: r.id, name: r.store_name }]));
  }

  async function role(key: string, permissions: string[]) {
    const roleCode = `ll02_${tag}_${key}`;
    const row = must(await db.from('roles').insert({ name: `LL測試${key}${tag}`, code: roleCode, description: 'll02 test role', is_system: false, is_active: true }).select('id,name,code').single(), '建立角色') as any;
    roleIds.push(row.id);
    const perms = must(await db.from('permissions').select('id,code').in('code', permissions), '讀取權限') as any[];
    expect(perms.map((p) => p.code).sort(), '權限碼都存在').toEqual([...permissions].sort());
    must(await db.from('role_permissions').insert(perms.map((p) => ({ role_id: row.id, permission_id: p.id, is_allowed: true }))), '角色權限');
    return row as { id: string; name: string; code: string };
  }

  async function user(over: { profileRole?: string; roleId?: string; store?: string; name?: string } = {}): Promise<LlUser> {
    seq += 1;
    const email = `ll02-${tag}-${seq}@example.test`;
    const password = `${randomBytes(18).toString('base64url')}aA1!`;
    const name = over.name || `LL測試${seq}`;
    const employee = code(`P${seq}`);
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } });
    if (created.error) throw new Error(`建立帳號失敗：${created.error.message}`);
    const id = created.data.user.id as string;
    userIds.push(id);
    must(await db.from('profiles').upsert({ id, email, full_name: name, employee_code: employee, role: over.profileRole || 'member' }), 'profile');
    if (over.roleId) must(await db.from('user_roles').insert({ user_id: id, role_id: over.roleId, is_active: true }), 'user_roles');
    if (over.store) await assignStore(id, over.store);
    return { id, email, password, code: employee, name };
  }

  async function assignStore(userId: string, storeCode: string) {
    const s = await stores();
    must(await db.from('store_managers').insert({ user_id: userId, store_id: s[storeCode].id, role_type: 'store_manager', is_primary: true }), '指派門市');
  }

  /** 全新、沒有任何 cookie 的 API 用戶端。 */
  async function anonymous(headers: Record<string, string> = {}): Promise<APIRequestContext> {
    return playwrightRequest.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE, ...headers } });
  }
  async function passwordLogin(u: { email: string; password: string }): Promise<APIRequestContext> {
    const api = await anonymous();
    const res = await api.post('/api/workspace/login', { data: { email: u.email, password: u.password } });
    expect(res.status(), `密碼登入 ${u.email}`).toBe(200);
    return api;
  }

  async function cleanup(): Promise<void> {
    // 透過畫面建立的帳號（沒有 Email）用員編找回來
    const found = must(await db.from('profiles').select('id').ilike('employee_code', `ZLL${tag}%`), '找帳號') as any[];
    const ids = Array.from(new Set([...userIds, ...found.map((r) => r.id)]));
    // 登入用的 state 沒有使用者欄位；DEV 只有測試會用到，刪掉本次執行期間建立的列
    must(await db.from('line_login_states').delete().gte('created_at', startedAt), '清除狀態');
    if (ids.length) {
      must(await db.from('relationship_members').delete().in('created_by', ids), '清除關係會員');
      must(await db.from('line_login_events').delete().in('target_user_id', ids), '清除紀錄');
      must(await db.from('line_login_events').delete().in('actor_id', ids), '清除紀錄');
      must(await db.from('line_login_accounts').delete().in('user_id', ids), '清除綁定');
      must(await db.from('line_login_invites').delete().in('user_id', ids), '清除邀請');
      must(await db.from('store_managers').delete().in('user_id', ids), '清除門市指派');
      must(await db.from('user_roles').delete().in('user_id', ids), '清除指派');
    }
    must(await db.from('store_employees').delete().ilike('employee_code', `ZLL${tag}%`), '清除員工主檔');
    if (roleIds.length) {
      must(await db.from('user_roles').delete().in('role_id', roleIds), '清除角色指派');
      must(await db.from('role_permissions').delete().in('role_id', roleIds), '清除角色權限');
      must(await db.from('roles').delete().in('id', roleIds), '清除角色');
    }
    const left: string[] = [];
    for (const id of ids) {
      const got = await db.auth.admin.getUserById(id);
      if (got.data?.user && (await db.auth.admin.deleteUser(id)).error) left.push(id);
    }
    expect(left, '清除帳號').toEqual([]);
    // 重查
    expect(must(await db.from('profiles').select('id').ilike('employee_code', `ZLL${tag}%`), '重查 profiles')).toEqual([]);
    expect(must(await db.from('store_employees').select('id').ilike('employee_code', `ZLL${tag}%`), '重查員工主檔')).toEqual([]);
    expect(must(await db.from('roles').select('id').like('code', `ll02_${tag}_%`), '重查角色')).toEqual([]);
    if (ids.length) {
      for (const table of LL_TABLES.slice(0, 2)) expect(must(await db.from(table).select('user_id').in('user_id', ids), `重查 ${table}`), table).toEqual([]);
      expect(must(await db.from('line_login_events').select('id').in('target_user_id', ids), '重查紀錄')).toEqual([]);
      expect(must(await db.from('relationship_members').select('id').in('created_by', ids), '重查關係會員')).toEqual([]);
    }
    expect(must(await db.from('line_login_states').select('id').gte('created_at', startedAt), '重查狀態')).toEqual([]);
  }

  return { tag, db, code, lineId, stores, role, user, assignStore, anonymous, passwordLogin, cleanup, track: (id: string) => userIds.push(id), nonce: () => randomUUID() };
}

export type LineStart = { purpose: 'login' | 'invite'; token?: string; redirect?: string };

/** 按下「同意／取消」：把授權網址交給模擬 LINE，回傳它要瀏覽器前往的 callback 網址。 */
export async function approve(api: APIRequestContext, authorizeUrl: string, lineUserId: string, action: 'allow' | 'cancel' = 'allow'): Promise<string> {
  const url = new URL(authorizeUrl);
  const res = await api.post(url.origin + url.pathname, {
    form: { ...Object.fromEntries(url.searchParams), line_user_id: lineUserId, display_name: `LINE ${lineUserId.slice(-8)}`, picture_url: '', action },
    maxRedirects: 0,
  });
  expect(res.status(), '模擬 LINE 轉回').toBe(302);
  return res.headers().location;
}
export async function startLine(api: APIRequestContext, start: LineStart): Promise<string> {
  const res = await api.post('/api/workspace/auth/line/start', { data: start });
  const body = await res.json();
  expect(res.status(), JSON.stringify(body)).toBe(200);
  return body.url as string;
}
/** 開啟 callback，回傳它轉去的站內位置（去掉網域）。 */
export async function follow(api: APIRequestContext, callbackUrl: string): Promise<string> {
  const res = await api.get(callbackUrl, { maxRedirects: 0 });
  expect(res.status(), 'callback 轉址').toBe(303);
  const location = res.headers().location;
  expect(location.startsWith(`${BASE}/`), `轉址要留在本站：${location}`).toBe(true);
  return location.slice(BASE.length);
}
export async function lineFlow(api: APIRequestContext, start: LineStart, lineUserId: string, action: 'allow' | 'cancel' = 'allow') {
  return follow(api, await approve(api, await startLine(api, start), lineUserId, action));
}
export const resultCode = (location: string) => /#\/line-result\?code=([a-z_]+)/.exec(location)?.[1] ?? null;

export async function session(api: APIRequestContext): Promise<{ status: number; body: any }> {
  const res = await api.get('/api/workspace/session');
  return { status: res.status(), body: await res.json().catch(() => ({})) };
}
/** 兩次登入要比對的部分（身分、權限、功能、門市、選單）。 */
export const sessionFacts = (body: any) => ({
  permissions: [...(body.permissions || [])].sort(),
  capabilities: body.capabilities,
  stores: (body.stores || []).map((s: any) => s.store_code).sort(),
  navigation: body.navigation,
  isAdmin: body.isAdmin,
});

export async function lineAction(api: APIRequestContext, data: Record<string, unknown>) {
  const res = await api.post('/api/workspace/users/line', { data });
  return { status: res.status(), body: await res.json().catch(() => ({})) };
}
export const tokenOf = (inviteUrl: string) => inviteUrl.split('#/line-invite/')[1];
