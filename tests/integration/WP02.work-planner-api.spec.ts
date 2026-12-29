import { randomBytes } from 'node:crypto';
import { expect, request as playwrightRequest, test, type APIRequestContext } from '@playwright/test';
import { TEST_ORIGIN } from '../support/auth';
import { adminDb } from '../support/w05-fixtures';

// 工作安排 API（app/api/workspace/work-planner）。臨時帳號掛 DEV 測試角色 vue_workspace_planner_*（補丁建立）；
// 工作圈名稱帶 ZTT-WP02；「管理員」與「一般帳號」也用臨時帳號（profiles.role=admin／沒有任何角色），測前測後只清除這些圈與 wp02-test- 帳號。
const EMAIL_PREFIX = 'wp02-test-';
const CIRCLE = 'ZTT-WP02-圈';
const BASE = '/api/workspace/work-planner';
type U = { id: string; api: APIRequestContext };

async function cleanup() {
  const db = adminDb();
  const circles = await db.from('work_planner_circles').select('id').like('name', 'ZTT-WP02%');
  if (circles.error) throw new Error(`讀取工作圈失敗（DEV 是否已套用工作安排資料庫？）：${circles.error.message}`);
  const ids = circles.data.map((c) => c.id);
  if (ids.length) {
    for (const [table, col] of [['work_planner_events', 'circle_id'], ['work_planner_tasks', 'circle_id'], ['work_planner_projects', 'circle_id'], ['work_planner_members', 'circle_id'], ['work_planner_circles', 'id']] as const) {
      const r = await db.from(table).delete().in(col, ids);
      if (r.error) throw new Error(`清除 ${table} 失敗：${r.error.message}`);
    }
  }
  for (let page = 1; page <= 10; page++) {
    const r = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) break;
    for (const u of r.data.users || []) {
      if (u.email?.startsWith(EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        await db.from('user_roles').delete().eq('user_id', u.id);
        await db.auth.admin.deleteUser(u.id);
      }
    }
    if ((r.data.users || []).length < 200) break;
  }
}
async function makeUser(key: string, roleCode: string | null, profileRole = 'member'): Promise<U> {
  const db = adminDb();
  const email = `${EMAIL_PREFIX}${key}@example.test`;
  const password = `${randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `WP02 ${key}` } });
  if (created.error) throw new Error(`建立帳號失敗：${created.error.message}`);
  const id = created.data.user.id;
  await db.from('profiles').update({ role: profileRole, full_name: `WP02 ${key}` }).eq('id', id);
  if (roleCode) {
    const role = await db.from('roles').select('id').eq('code', roleCode).single();
    if (role.error) throw new Error(`DEV 缺少角色 ${roleCode}：${role.error.message}`);
    const ur = await db.from('user_roles').insert({ user_id: id, role_id: role.data.id, is_active: true });
    if (ur.error) throw new Error(`指派角色失敗：${ur.error.message}`);
  }
  const api = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
  const res = await api.post('/api/workspace/login', { data: { email, password } });
  if (!res.ok()) throw new Error(`登入失敗（HTTP ${res.status()}）`);
  return { id, api };
}
async function ok(res: Promise<{ status(): number; json(): Promise<any> }>) {
  const r = await res;
  const body = await r.json();
  expect(r.status(), JSON.stringify(body)).toBe(200);
  return body;
}
async function refused(res: Promise<{ status(): number; json(): Promise<any> }>, status: number, code: string) {
  const r = await res;
  const body = await r.json();
  expect([r.status(), body.code], JSON.stringify(body)).toEqual([status, code]);
  expect(body.error).toBeTruthy();
}

test.describe('WP02 工作安排 API', () => {
  test.describe.configure({ mode: 'serial' });
  let manage: U, boss: U, staff: U, viewer: U;
  let admin: U, denied: U;
  let circleId = '', projectId = '', taskId = '', secretId = '';

  const board = async (u: U) => ok(u.api.get(`${BASE}?circle=${circleId}`));
  const find = async (u: U, id: string) => (await board(u)).tasks.find((t: any) => t.id === id);

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    await cleanup();
    manage = await makeUser('manage', 'vue_workspace_planner_manage');
    boss = await makeUser('boss', 'vue_workspace_planner_edit');
    staff = await makeUser('staff', 'vue_workspace_planner_edit');
    viewer = await makeUser('view', 'vue_workspace_planner_view');
    admin = await makeUser('admin', null, 'admin');
    denied = await makeUser('denied', null);
  });
  test.afterAll(async () => {
    await Promise.all([manage, boss, staff, viewer, admin, denied].map((u) => u?.api.dispose()));
    await cleanup();
  });

  test('未登入 401；管理員沒勾碼、一般角色 403；session 與選單', async () => {
    const anon = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN });
    try {
      expect((await anon.get(BASE)).status()).toBe(401);
    } finally {
      await anon.dispose();
    }
    for (const api of [admin.api, denied.api]) {
      await refused(api.get(BASE), 403, 'forbidden');
      await refused(api.get(`${BASE}/admin`), 403, 'forbidden');
      await refused(api.post(`${BASE}/tasks`, { data: { circleId, tasks: [] } }), 403, 'forbidden');
    }
    const hasNav = (s: any) => s.navigation.some((g: any) => g.items.some((i: any) => i.href === '/work-planner' && i.kind === 'work-planner'));
    const a = await ok(admin.api.get('/api/workspace/session'));
    expect(a.isAdmin).toBe(true);
    expect([a.capabilities.workPlanner, a.capabilities.workPlannerEdit, a.capabilities.workPlannerManage, hasNav(a)]).toEqual([false, false, false, false]);
    const m = await ok(manage.api.get('/api/workspace/session'));
    expect([m.capabilities.workPlanner, m.capabilities.workPlannerEdit, m.capabilities.workPlannerManage, hasNav(m)]).toEqual([true, false, true, true]);
    const v = await ok(viewer.api.get('/api/workspace/session'));
    expect([v.capabilities.workPlanner, v.capabilities.workPlannerEdit, v.capabilities.workPlannerManage, hasNav(v)]).toEqual([true, false, false, true]);
  });

  test('管理：建圈、改名、搜尋人員、加成員、排序；沒加入圈的人看不到', async () => {
    expect((await ok(viewer.api.get(BASE))).circle).toBeNull();
    circleId = (await ok(manage.api.post(`${BASE}/admin/circles`, { data: { name: CIRCLE } }))).id;
    await refused(manage.api.post(`${BASE}/admin/circles`, { data: { name: CIRCLE } }), 400, 'duplicate_name');
    await ok(manage.api.patch(`${BASE}/admin/circles/${circleId}`, { data: { name: `${CIRCLE}2` } }));
    const people = (await ok(manage.api.get(`${BASE}/admin/people?q=WP02`))).people;
    expect(people.map((p: any) => p.id)).toContain(boss.id);
    expect((await ok(manage.api.get(`${BASE}/admin/people?q=W`))).people).toEqual([]);
    await refused(boss.api.post(`${BASE}/admin/circles/${circleId}/members`, { data: { userId: boss.id } }), 403, 'forbidden');
    for (const u of [boss, staff, viewer]) await ok(manage.api.post(`${BASE}/admin/circles/${circleId}/members`, { data: { userId: u.id } }));
    await refused(manage.api.post(`${BASE}/admin/circles/${circleId}/members`, { data: { userId: boss.id } }), 400, 'already_member');
    await ok(manage.api.put(`${BASE}/admin/circles/${circleId}/members`, { data: { userIds: [staff.id, boss.id, viewer.id] } }));
    const mine = await board(boss);
    expect(mine.members.map((x: any) => [x.id, x.isActive])).toEqual([[staff.id, true], [boss.id, true], [viewer.id, true]]);
    expect(mine.caps).toEqual({ edit: true, manage: false });
    // 管理者不是成員：管理畫面看得到圈，工作看不到
    const overview = await ok(manage.api.get(`${BASE}/admin`));
    expect(overview.circles.find((c: any) => c.id === circleId).members).toHaveLength(3);
    await refused(manage.api.get(`${BASE}?circle=${circleId}`), 404, 'not_found');
  });

  test('專案、交辦、私人工作隔離', async () => {
    projectId = (await ok(boss.api.post(`${BASE}/projects`, { data: { circleId, name: '展店' } }))).id;
    await refused(staff.api.post(`${BASE}/projects`, { data: { circleId, name: '展店' } }), 400, 'duplicate_name');
    await ok(staff.api.patch(`${BASE}/projects/${projectId}`, { data: { name: '新店籌備' } }));
    await refused(viewer.api.post(`${BASE}/projects`, { data: { circleId, name: 'x' } }), 403, 'forbidden');
    const ids = (await ok(boss.api.post(`${BASE}/tasks`, {
      data: { circleId, tasks: [{ title: '勘查店面', ownerId: staff.id, projectId, dueDate: '2027-01-08' }, { title: '私人事項', isPrivate: true }] },
    }))).ids;
    [taskId, secretId] = ids;
    const t = await find(staff, taskId);
    expect([t.ownerId, t.requesterId, t.dueDate, t.agreedDue, t.status, t.version]).toEqual([staff.id, boss.id, '2027-01-08', '2027-01-08', 'todo', 1]);
    expect(await find(boss, secretId)).toBeTruthy();
    for (const u of [staff, viewer]) {
      expect(await find(u, secretId)).toBeUndefined();
      await refused(u.api.get(`${BASE}/tasks/${secretId}/events`), 404, 'not_found');
    }
    await refused(staff.api.patch(`${BASE}/tasks/${secretId}`, { data: { version: 1, patch: { title: 'x' } } }), 404, 'not_found');
    await refused(viewer.api.post(`${BASE}/tasks/${taskId}/status`, { data: { version: 1, status: 'done' } }), 403, 'forbidden');
  });

  test('私人改公開後，旁人看不到私人期間的紀錄；不合理年份 400', async () => {
    const [id] = (await ok(boss.api.post(`${BASE}/tasks`, { data: { circleId, tasks: [{ title: '私人原名稱', ownerId: staff.id, isPrivate: true }] } }))).ids;
    await ok(staff.api.post(`${BASE}/tasks/${id}/status`, { data: { version: 1, status: 'blocked', reason: '私人期間的原因' } }));
    await ok(boss.api.patch(`${BASE}/tasks/${id}`, { data: { version: 2, patch: { title: '公開名稱', isPrivate: false } } }));
    const seen = JSON.stringify(await ok(viewer.api.get(`${BASE}/tasks/${id}/events`)));
    expect(seen).not.toContain('私人原名稱');
    expect(seen).not.toContain('私人期間的原因');
    expect(JSON.stringify(await ok(staff.api.get(`${BASE}/tasks/${id}/events`)))).toContain('私人期間的原因');
    await refused(boss.api.patch(`${BASE}/tasks/${id}`, { data: { version: 3, patch: { dueDate: '0115-01-05' } } }), 400, 'invalid_dates');
    await ok(boss.api.delete(`${BASE}/tasks/${id}`, { data: { version: 3 } }));
  });

  test('改期要原因、只有負責人改狀態、版本衝突、退回', async () => {
    await refused(staff.api.patch(`${BASE}/tasks/${taskId}`, { data: { version: 1, patch: { dueDate: '2027-01-12' } } }), 400, 'reason_required');
    await ok(staff.api.patch(`${BASE}/tasks/${taskId}`, { data: { version: 1, patch: { dueDate: '2027-01-12' }, reason: '房東延後' } }));
    await refused(staff.api.patch(`${BASE}/tasks/${taskId}`, { data: { version: 1, patch: { title: 'x' } } }), 409, 'conflict');
    let t = await find(boss, taskId);
    expect([t.dueDate, t.agreedDue, t.lastMoveReason]).toEqual(['2027-01-12', '2027-01-08', '房東延後']);
    await refused(boss.api.post(`${BASE}/tasks/${taskId}/status`, { data: { version: 2, status: 'done' } }), 403, 'forbidden');
    await refused(staff.api.post(`${BASE}/tasks/${taskId}/status`, { data: { version: 2, status: 'blocked' } }), 400, 'reason_required');
    await ok(staff.api.post(`${BASE}/tasks/${taskId}/status`, { data: { version: 2, status: 'done' } }));
    expect((await find(boss, taskId)).doneDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await refused(boss.api.post(`${BASE}/tasks/${taskId}/return`, { data: { version: 3 } }), 400, 'reason_required');
    await ok(boss.api.post(`${BASE}/tasks/${taskId}/return`, { data: { version: 3, reason: '缺照片' } }));
    t = await find(staff, taskId);
    expect([t.status, t.returnReason, t.doneDate]).toEqual(['doing', '缺照片', null]);
    const events = (await ok(viewer.api.get(`${BASE}/tasks/${taskId}/events`))).events;
    expect(events.map((e: any) => e.action)).toEqual(['create', 'due', 'status', 'return']);
    expect(events[1].actorName).toBe('WP02 staff');
  });

  test('刪除、已刪除清單、救回、封存', async () => {
    await refused(staff.api.delete(`${BASE}/tasks/${taskId}`, { data: { version: 4 } }), 403, 'forbidden');
    await ok(boss.api.delete(`${BASE}/tasks/${taskId}`, { data: { version: 4 } }));
    expect(await find(staff, taskId)).toBeUndefined();
    expect((await ok(staff.api.get(`${BASE}/trash?circle=${circleId}`))).tasks).toEqual([]);
    const trash = (await ok(boss.api.get(`${BASE}/trash?circle=${circleId}`))).tasks;
    expect(trash.map((x: any) => x.id)[0]).toBe(taskId);
    expect(trash).toHaveLength(2);
    expect(trash[0].deletedAt).toBeTruthy();
    await refused(staff.api.post(`${BASE}/tasks/${taskId}/restore`), 404, 'not_found');
    await ok(boss.api.post(`${BASE}/tasks/${taskId}/restore`));
    expect(await find(staff, taskId)).toBeTruthy();
    await ok(boss.api.patch(`${BASE}/projects/${projectId}`, { data: { archived: true } }));
    expect((await board(boss)).projects).toEqual([{ id: projectId, name: '新店籌備', archived: true }]);
    await refused(boss.api.post(`${BASE}/tasks`, { data: { circleId, tasks: [{ title: 'x', projectId }] } }), 400, 'invalid_project');
  });

  test('移出成員要指定接手人；移出後看不到', async () => {
    const url = `${BASE}/admin/circles/${circleId}/members/${staff.id}`;
    await refused(manage.api.delete(url), 400, 'successor_required');
    await ok(manage.api.delete(url, { data: { successorId: boss.id } }));
    await refused(staff.api.get(`${BASE}?circle=${circleId}`), 404, 'not_found');
    await refused(staff.api.get(`${BASE}/tasks/${taskId}/events`), 404, 'not_found');
    expect((await find(boss, taskId)).ownerId).toBe(boss.id);
  });
});
