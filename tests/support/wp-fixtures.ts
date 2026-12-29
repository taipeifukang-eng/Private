import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, request as playwrightRequest, type APIRequestContext } from '@playwright/test';

/**
 * WP01／WP02／e2e（主管工作安排）共用工具。只連 DEV。
 * 資料只用自己建立的帳號（wp-test-<本次代碼>-*@example.test）、角色（wp_test_<代碼>_*）與工作圈（名稱 WP測試<代碼>*）；
 * cleanup() 刪除後重查為 0。透過畫面自建工作圈時，名稱要用 circleName() 產生。
 */
const nodeRequire = createRequire(path.join(__dirname, 'wp-fixtures.ts'));
const ROOT = path.resolve(__dirname, '..', '..');
const { assertDevEnvironment } = nodeRequire('./env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
const { resolveBaseUrl } = nodeRequire('./env-refs.cjs') as { resolveBaseUrl: () => string };
const { createClient } = nodeRequire('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };

export const WP_TABLES = ['work_planner_circles', 'work_planner_members', 'work_planner_projects', 'work_planner_tasks', 'work_planner_events'];
/** migration 建立的 DEV 測試角色（各只勾一個權限碼） */
export const WP_ROLE_CODES = {
  view: 'vue_workspace_planner_view',
  edit: 'vue_workspace_planner_edit',
  manage: 'vue_workspace_planner_manage',
} as const;

export function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
}
export const wpEnv = (): Record<string, string> => assertDevEnvironment({ root: ROOT }).env;
export function wpClient(key: string): any {
  return createClient(wpEnv().NEXT_PUBLIC_SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export type WpUser = { id: string; email: string; password: string; code: string; name: string };
export type WpUserOptions = { perm?: keyof typeof WP_ROLE_CODES | (keyof typeof WP_ROLE_CODES)[]; roleId?: string; name?: string; title?: string; profileRole?: string };

export function wpWorld() {
  const tag = randomBytes(3).toString('hex');
  const db = wpClient(wpEnv().SUPABASE_SERVICE_ROLE_KEY);
  const userIds: string[] = [];
  const roleIds: string[] = [];
  let userSeq = 0;
  let circleSeq = 0;

  const rpc = async (name: string, args: Record<string, unknown>) => must(await db.rpc(name, args), name) as any;
  const circleName = () => `WP測試${tag}-${(circleSeq += 1)}`;

  /** 自訂權限組合的臨時角色；只要單一工作安排權限時用 user({ perm }) 即可。 */
  async function role(key: string, permissions: string[]) {
    const code = `wp_test_${tag}_${key}`;
    const row = must(await db.from('roles').insert({ name: `WP測試${key}${tag}`, code, description: 'wp test role', is_system: false, is_active: true }).select('id,code').single(), '建立角色') as any;
    roleIds.push(row.id);
    const perms = must(await db.from('permissions').select('id,code').in('code', permissions), '讀取權限') as any[];
    expect(perms.map((p) => p.code).sort(), '權限碼都存在').toEqual([...permissions].sort());
    must(await db.from('role_permissions').insert(perms.map((p) => ({ role_id: row.id, permission_id: p.id, is_allowed: true }))), '角色權限');
    return row as { id: string; code: string };
  }

  async function user(options: WpUserOptions = {}): Promise<WpUser> {
    userSeq += 1;
    const email = `wp-test-${tag}-${userSeq}@example.test`;
    const password = `${randomBytes(18).toString('base64url')}aA1!`;
    const name = options.name || `WP測試人員${userSeq}`;
    const code = `ZWP${tag}${userSeq}`.toUpperCase();
    const created = must(await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } }), '建立帳號') as any;
    const id = created.user.id as string;
    userIds.push(id);
    must(await db.from('profiles').upsert({ id, email, full_name: name, employee_code: code, job_title: options.title ?? '測試', role: options.profileRole || 'member' }), 'profile');
    const perms = ([] as (keyof typeof WP_ROLE_CODES)[]).concat(options.perm ?? []);
    const assign = options.roleId ? [options.roleId] : [];
    if (perms.length) {
      const codes = perms.map((p) => WP_ROLE_CODES[p]);
      const rows = must(await db.from('roles').select('id').in('code', codes), '讀取 DEV 測試角色') as any[];
      expect(rows.length, 'DEV 測試角色要先由 migration 建立').toBe(codes.length);
      assign.push(...rows.map((r) => r.id));
    }
    if (assign.length) must(await db.from('user_roles').insert(assign.map((role_id) => ({ user_id: id, role_id, is_active: true }))), 'user_roles');
    return { id, email, password, code, name };
  }

  /** 建立工作圈並依序加入成員（走正式的資料庫函式）。 */
  async function circle(members: WpUser[] = []): Promise<{ id: string; name: string }> {
    const name = circleName();
    const actor = members[0]?.id ?? null;
    const saved = await rpc('work_planner_circle_save', { p_actor: actor, p_id: null, p_name: name });
    expect(saved.ok, `建立工作圈 ${JSON.stringify(saved)}`).toBe(true);
    for (const m of members) {
      expect(await rpc('work_planner_member_add', { p_actor: actor, p_circle: saved.id, p_user: m.id }), '加入成員').toEqual({ ok: true });
    }
    return { id: saved.id as string, name };
  }

  /** 全新、沒有任何 cookie 的 API 用戶端。 */
  async function anonymous(): Promise<APIRequestContext> {
    const base = resolveBaseUrl();
    return playwrightRequest.newContext({ baseURL: base, extraHTTPHeaders: { Origin: base } });
  }
  async function passwordLogin(u: { email: string; password: string }): Promise<APIRequestContext> {
    const api = await anonymous();
    const res = await api.post('/api/workspace/login', { data: { email: u.email, password: u.password } });
    expect(res.status(), `密碼登入 ${u.email}`).toBe(200);
    return api;
  }

  async function cleanup(): Promise<void> {
    // 工作圈刪除時成員、專案、工作、紀錄一起刪
    must(await db.from('work_planner_circles').delete().like('name', `WP測試${tag}%`), '清除工作圈');
    if (userIds.length) {
      // 測試帳號若被加進其他圈（例如內建「高階主管」），只刪與自己有關的列
      must(await db.from('work_planner_tasks').delete().in('requester_id', userIds), '清除工作');
      must(await db.from('work_planner_tasks').delete().in('owner_id', userIds), '清除工作');
      must(await db.from('work_planner_events').delete().in('actor_id', userIds), '清除紀錄');
      must(await db.from('work_planner_events').delete().in('changes->>user_id', userIds), '清除紀錄');
      must(await db.from('work_planner_projects').delete().in('created_by', userIds), '清除專案');
      must(await db.from('work_planner_members').delete().in('user_id', userIds), '清除成員');
      must(await db.from('user_roles').delete().in('user_id', userIds), '清除指派');
    }
    if (roleIds.length) {
      must(await db.from('user_roles').delete().in('role_id', roleIds), '清除角色指派');
      must(await db.from('role_permissions').delete().in('role_id', roleIds), '清除角色權限');
      must(await db.from('roles').delete().in('id', roleIds), '清除角色');
    }
    const left: string[] = [];
    for (const id of userIds) {
      const got = await db.auth.admin.getUserById(id);
      if (got.data?.user && (await db.auth.admin.deleteUser(id)).error) left.push(id);
    }
    expect(left, '清除帳號').toEqual([]);
    // 重查
    expect(must(await db.from('work_planner_circles').select('id').like('name', `WP測試${tag}%`), '重查工作圈')).toEqual([]);
    expect(must(await db.from('roles').select('id').like('code', `wp_test_${tag}_%`), '重查角色')).toEqual([]);
    expect(must(await db.from('profiles').select('id').like('email', `wp-test-${tag}-%`), '重查 profiles')).toEqual([]);
    if (userIds.length) {
      expect(must(await db.from('work_planner_members').select('user_id').in('user_id', userIds), '重查成員')).toEqual([]);
      expect(must(await db.from('work_planner_tasks').select('id').in('requester_id', userIds), '重查工作')).toEqual([]);
    }
  }

  return { tag, db, rpc, role, user, circle, circleName, anonymous, passwordLogin, cleanup, track: (id: string) => userIds.push(id) };
}
export type WpWorld = ReturnType<typeof wpWorld>;
