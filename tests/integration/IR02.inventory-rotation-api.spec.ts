import { expect, request as playwrightRequest, test, type APIRequestContext, type APIResponse } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import * as XLSX from 'xlsx';
import { REQUIRED_COLUMNS } from '@/lib/workspace/inventory-rotation/import-parse';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { adminDb } from '../support/w05-fixtures';

// 盤點輪盤 API（app/api/workspace/inventory-rotation）：未登入、無權限、管理員沒勾碼、本人與主管範圍、非盤點人員、
// 錯誤碼、版本衝突、搶店確認、非工作天支援日、overview 完整欄位，以及「只有輪盤權限不能用原盤點 API」。
// 第一批：列入輪盤、選儲位、匯入預覽與確認、sha 不符、越權、金額只給本人與主管、只有匯入權限、店長 403、重新開始一輪、里程碑。
// 匯入檔由程式產生假資料；庫存與圖只寫 ZT01～ZT03（不碰 0002～0004 示範資料）。
// 帳號臨時建立（irapi-test-*，掛 DEV 測試角色），門市只用 ZT01～ZT03，資料用 2099 年與「今天」，測後依自己的帳號清除。
const PREFIX = 'irapi-test-';
const TAG = 'ZTT-IR02';
const BASE = '/api/workspace/inventory-rotation';
const MONTH = '2099-03';
type Key = 'mgr' | 'a' | 'b' | 'outsider' | 'boss' | 'imp';
const IMPORT_ONLY_ROLE = `irapi_test_import_${randomBytes(4).toString('hex')}`; // 臨時角色：只有匯入權限，測後刪除
const ROLE: Record<Key, string> = { mgr: 'vue_workspace_invrot_manager', a: 'vue_workspace_invrot_member', b: 'vue_workspace_invrot_member', outsider: 'vue_workspace_invrot_member', boss: 'vue_workspace_store_manager', imp: IMPORT_ONLY_ROLE };
type U = { id: string; email: string; password: string };

const db = () => adminDb();
const users = {} as Record<Key, U>;
const api = {} as Record<Key, APIRequestContext>;
let stores: string[] = [];
let adminApi: APIRequestContext;
let deniedApi: APIRequestContext;

const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
/** 2099-03 的第 n 個平日／週末（沒有已發布年曆，只看週六日）。 */
const day2099 = (n: number, weekend = false) => {
  let d = `${MONTH}-01`;
  for (let i = 0; ; d = addDays(d, 1)) if (isWeekend(d) === weekend && i++ === n) return d;
};

const ids = () => Object.values(users).map((u) => u.id);
async function purge() {
  const list = ids();
  if (!list.length) return;
  for (const [table, col] of [['inventory_rotation_sessions', 'user_id'], ['inventory_rotation_members', 'user_id'], ['inventory_rotation_events', 'actor']] as const) {
    const r = await db().from(table).delete().in(col, list);
    if (r.error) throw new Error(`清除 ${table} 失敗：${r.error.message}`);
  }
  const r = await db().from('inventory_rotation_targets').delete().eq('effective_month', '2099-01-01');
  if (r.error) throw new Error(`清除目標失敗：${r.error.message}`);
  const m = await db().from('inventory_rotation_milestones').delete().eq('month', '2099-01-01');
  if (m.error) throw new Error(`清除里程碑失敗：${m.error.message}`);
  // 只清測試門市 ZT01～ZT03 的輪盤資料（匯入與儲位隨場次 CASCADE）
  if (!stores.length) return;
  for (const t of ['cycles', 'stock', 'stock_syncs', 'store_settings']) {
    const d = await db().from(`inventory_rotation_${t}`).delete().in('store_id', stores);
    if (d.error) throw new Error(`清除 ${t} 失敗：${d.error.message}`);
  }
  await db().from('inventory_rotation_events').delete().eq('entity', 'stock').in('entity_id', ['ZT01', 'ZT02', 'ZT03']);
}

/** 狀態碼要相符；回傳 JSON。 */
async function body(res: APIResponse, status = 200) {
  const json = await res.json();
  expect(res.status(), JSON.stringify(json)).toBe(status);
  return json;
}
const overview = async (who: Key, month = MONTH) => body(await api[who].get(`${BASE}?month=${month}`));
const send = (who: Key, method: 'post' | 'put' | 'patch', path: string, data: unknown) => api[who][method](`${BASE}/${path}`, { data: data as any });
const member = (who: Key, version: number | null, extra: Record<string, unknown> = {}) => ({ userId: users[who].id, isActive: true, startedOn: '2026-01-01', endedOn: null, version, ...extra });

test.describe('IR02 盤點輪盤（API）', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    const rows = await db().from('stores').select('id,store_code').in('store_code', ['ZT01', 'ZT02', 'ZT03']).order('store_code');
    expect(rows.data).toHaveLength(3);
    stores = rows.data.map((r: any) => r.id);
    const created = await db().from('roles').insert({ code: IMPORT_ONLY_ROLE, name: IMPORT_ONLY_ROLE }).select('id').single();
    if (created.error) throw new Error(`建臨時角色失敗：${created.error.message}`);
    const perm = await db().from('permissions').select('id').eq('code', 'inventory.rotation.import').single();
    const grant = await db().from('role_permissions').insert({ role_id: created.data.id, permission_id: perm.data!.id, is_allowed: true });
    if (grant.error) throw new Error(`臨時角色授權失敗：${grant.error.message}`);
    const run = randomBytes(4).toString('hex');
    for (const k of Object.keys(ROLE) as Key[]) {
      const email = `${PREFIX}${run}-${k}@example.test`;
      const password = `${randomBytes(18).toString('base64url')}aA1!`;
      const c = await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `IRAPI ${k} ${run}` } });
      if (c.error) throw new Error(`建帳號失敗：${c.error.message}`);
      users[k] = { id: c.data.user.id, email, password };
      await db().from('profiles').upsert({ id: users[k].id, email, full_name: `IRAPI ${k} ${run}`, role: 'member' });
      const role = await db().from('roles').select('id').eq('code', ROLE[k]).single();
      if (role.error) throw new Error(`DEV 缺少角色 ${ROLE[k]}（請先套用 apply-workspace-inventory-rotation-dev）：${role.error.message}`);
      const ur = await db().from('user_roles').insert({ user_id: users[k].id, role_id: role.data.id, is_active: true });
      if (ur.error) throw new Error(`指派角色失敗：${ur.error.message}`);
      api[k] = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
      const login = await api[k].post('/api/workspace/login', { data: { email, password } });
      if (!login.ok()) throw new Error(`登入失敗（HTTP ${login.status()}）`);
    }
    adminApi = await apiAs('admin');
    deniedApi = await apiAs('denied');
    await purge();
  });
  test.afterAll(async () => {
    await Promise.all([...Object.values(api), adminApi, deniedApi].map((c) => c?.dispose()));
    await purge();
    for (const id of ids()) {
      await db().from('user_roles').delete().eq('user_id', id);
      const d = await db().auth.admin.deleteUser(id);
      if (d.error) console.warn(`刪除測試帳號失敗：${d.error.message}`);
    }
    const role = await db().from('roles').select('id').eq('code', IMPORT_ONLY_ROLE).maybeSingle();
    if (role.data) {
      await db().from('role_permissions').delete().eq('role_id', role.data.id);
      await db().from('roles').delete().eq('id', role.data.id);
    }
  });

  test('未登入 401；沒有權限與沒勾碼的管理員一律 403', async () => {
    const anon = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
    try {
      expect((await anon.get(`${BASE}?month=${MONTH}`)).status()).toBe(401);
      expect((await anon.post(`${BASE}/sessions`, { data: {} })).status()).toBe(401);
    } finally {
      await anon.dispose();
    }
    for (const c of [deniedApi, adminApi]) {
      for (const res of [
        await c.get(`${BASE}?month=${MONTH}`),
        await c.get(`${BASE}/candidates`),
        await c.put(`${BASE}/members`, { data: member('a', null), headers: { Origin: TEST_ORIGIN } }),
        await c.post(`${BASE}/sessions`, { data: { storeId: stores[0], planDate: day2099(0) }, headers: { Origin: TEST_ORIGIN } }),
      ]) expect(res.status()).toBe(403);
    }
    const session = await body(await adminApi.get('/api/workspace/session'));
    expect(session.capabilities).toMatchObject({ inventoryRotation: false, inventoryRotationKpi: false, inventoryRotationManage: false });
  });

  test('只有輪盤權限：看得到盤點管理入口，但不能用原盤點 API', async () => {
    const session = await body(await api.a.get('/api/workspace/session'));
    expect(session.capabilities).toMatchObject({ inventory: true, inventoryRotation: true, inventoryRotationKpi: true, inventoryRotationManage: false, importInventory: false, deleteInventory: false });
    expect(JSON.stringify(session.navigation)).toContain('"/inventory"');
    const boss = await body(await api.mgr.get('/api/workspace/session'));
    expect(boss.capabilities).toMatchObject({ inventory: true, inventoryRotation: true, inventoryRotationKpi: true, inventoryRotationManage: true });
    for (const c of [api.a, api.mgr]) {
      expect((await c.get('/api/workspace/inventory')).status()).toBe(403);
      expect((await c.post('/api/workspace/inventory', { data: {} })).status()).toBe(403);
      expect((await c.delete('/api/workspace/inventory?batch_id=00000000-0000-0000-0000-000000000000')).status()).toBe(403);
    }
  });

  test('非盤點人員：看得到空資料，寫入回 403 白話訊息；主管專屬操作一般人 403；來源不符 403', async () => {
    const o = await overview('outsider');
    expect(o).toMatchObject({ members: [], sessions: [], supportDays: [], dayNotes: [], assignments: [], kpi: [] });
    const r = await body(await send('outsider', 'post', 'sessions', { storeId: stores[0], planDate: day2099(0) }), 403);
    expect(r.error).toContain('您還沒被設為盤點人員');
    await body(await send('outsider', 'post', 'support-days', { day: day2099(0), fraction: 1, reasonType: 'leave' }), 403);
    await body(await send('a', 'put', 'members', member('a', null)), 403);
    await body(await send('a', 'put', 'assignments', { userId: users.a.id, storeIds: [], effectiveFrom: day2099(0) }), 403);
    await body(await send('a', 'put', 'targets', {}), 403);
    await body(await api.a.get(`${BASE}/candidates`), 403);
    const wrong = await api.mgr.put(`${BASE}/members`, { data: member('a', null), headers: { Origin: 'https://evil.example' } });
    expect(wrong.status()).toBe(403);
  });

  test('主管：候選人、盤點人員、目標；錯誤碼與版本衝突', async () => {
    const found = await body(await api.mgr.get(`${BASE}/candidates?q=${encodeURIComponent('IRAPI a ')}`));
    expect(found.items.map((i: any) => i.userId)).toContain(users.a.id);
    expect(found.items.length).toBeLessThanOrEqual(20);
    expect(Object.keys(found.items[0]).sort()).toEqual(['employeeCode', 'name', 'userId']);
    expect((await body(await api.mgr.get(`${BASE}/candidates?q=${encodeURIComponent('%_查無此人')}`))).items).toEqual([]);

    for (const k of ['mgr', 'a', 'b'] as Key[]) expect(await body(await send('mgr', 'put', 'members', member(k, null)))).toMatchObject({ success: true, version: 1 });
    expect((await body(await send('mgr', 'put', 'members', member('a', null)), 409)).error).toBeTruthy();
    await body(await send('mgr', 'put', 'members', member('a', 9)), 409);
    await body(await send('mgr', 'put', 'members', member('a', 1, { endedOn: '2025-01-01' })), 400);
    await body(await send('mgr', 'put', 'members', member('a', 1, { userId: '00000000-0000-4000-8000-000000000000' })), 404);

    const target = (version: number | null, extra: Record<string, unknown> = {}) => ({ month: '2099-01', outingDaysPerWeek: 4, storesPerDay: 2, minItems: 200, dailyMinItems: 600, dailyGoalItems: 700, closeWorkdays: 5, version, ...extra });
    expect(await body(await send('mgr', 'put', 'targets', target(null)))).toMatchObject({ month: '2099-01', version: 1 });
    await body(await send('mgr', 'put', 'targets', target(null)), 409);
    await body(await send('mgr', 'put', 'targets', target(1, { outingDaysPerWeek: 8 })), 400);
    await body(await send('mgr', 'put', 'targets', target(1, { closeWorkdays: 0 })), 400);

    await body(await api.mgr.get(`${BASE}?month=2099-13`), 400);
    await body(await api.mgr.get(BASE), 400);
    await body(await api.mgr.get(`${BASE}/nothing`), 404);
    await body(await send('mgr', 'patch', 'sessions/abc', { version: 1, action: 'cancel' }), 404);
    await body(await send('mgr', 'patch', 'sessions/00000000-0000-4000-8000-000000000000', { version: 1, action: 'cancel' }), 404);
    await body(await send('mgr', 'patch', 'support-days/00000000-0000-4000-8000-000000000000', { version: 1, action: 'approve' }), 404);
    await body(await api.mgr.post(`${BASE}/sessions`, { data: 'x', headers: { 'Content-Type': 'application/json' } }), 400);
  });

  test('搶走別人的門市要先回 409 與清單，confirm 才執行', async () => {
    const assign = (who: Key, list: number[], confirm?: boolean) => send('mgr', 'put', 'assignments', { userId: users[who].id, storeIds: list.map((i) => stores[i]), effectiveFrom: `${MONTH}-01`, confirm });
    expect(await body(await assign('a', [0, 1]))).toMatchObject({ success: true, needsConfirm: false, added: 2 });
    const ask = await body(await assign('b', [1, 2]), 409);
    expect(ask.needsConfirm).toBe(true);
    expect(ask.error).toBeTruthy();
    expect(ask.conflicts).toEqual([expect.objectContaining({ storeId: stores[1], userId: users.a.id, from: `${MONTH}-01`, to: null })]);
    expect(ask.conflicts[0].storeName).toBeTruthy();
    expect(ask.conflicts[0].userName).toContain('IRAPI a');
    expect((await overview('mgr')).stores.find((s: any) => s.id === stores[1]).ownerId).toBe(users.a.id);
    expect(await body(await assign('b', [1, 2], true))).toMatchObject({ needsConfirm: false });
    const after = await overview('mgr');
    expect(after.stores.find((s: any) => s.id === stores[1]).ownerId).toBe(users.b.id);
    expect(after.stores.find((s: any) => s.id === stores[0]).ownerId).toBe(users.a.id);
  });

  test('排程、登錄結果、支援日（工作天）、核可、未達原因', async () => {
    const s = await body(await send('a', 'post', 'sessions', { storeId: stores[0], planDate: day2099(0), note: TAG }));
    expect(s).toMatchObject({ success: true, status: 'planned', sameDayAdded: false, version: 1 });
    await body(await send('b', 'post', 'sessions', { storeId: stores[0], planDate: day2099(0), note: TAG }), 409);
    await body(await send('a', 'post', 'sessions', { storeId: stores[1], planDate: day2099(0), userId: users.b.id }), 403);
    await body(await send('a', 'post', 'sessions', { storeId: stores[1], planDate: addDays(taipeiToday(), -1) }), 400);
    await body(await send('b', 'patch', `sessions/${s.id}`, { version: 1, action: 'cancel' }), 403);
    await body(await send('a', 'patch', `sessions/${s.id}`, { version: 2, action: 'cancel' }), 409);
    expect(await body(await send('a', 'patch', `sessions/${s.id}`, { version: 1, action: 'move', planDate: day2099(1) }))).toMatchObject({ status: 'planned', version: 2, movedTo: null });

    const t = await body(await send('a', 'post', 'sessions', { storeId: stores[1], planDate: taipeiToday(), note: TAG }));
    expect(t.sameDayAdded).toBe(true);
    const result = { action: 'result', orderNo: `${TAG}-1`, totalItems: 260, validItems: 230, startedAt: `${taipeiToday()}T09:00`, endedAt: `${taipeiToday()}T11:00` };
    await body(await send('a', 'patch', `sessions/${t.id}`, { ...result, version: 1, validItems: 999 }), 400);
    // 第一批起：人工登錄只給主管（盤點人員改用匯入）
    expect((await body(await send('a', 'patch', `sessions/${t.id}`, { ...result, version: 1 }), 403)).error).toContain('匯入');
    expect(await body(await send('mgr', 'patch', `sessions/${t.id}`, { ...result, version: 1 }))).toMatchObject({ status: 'counted', version: 2 });
    const row = await db().from('inventory_rotation_sessions').select('note,started_at').eq('id', t.id).single();
    expect(row.data.note).toBe(TAG); // 沒送 note 時保留原備註
    expect(Date.parse(row.data.started_at)).toBe(Date.parse(`${taipeiToday()}T09:00:00+08:00`));
    expect(await body(await send('mgr', 'patch', `sessions/${t.id}`, { action: 'closing', isClosing: true, version: 2 }))).toMatchObject({ version: 3 });

    const off = await body(await send('a', 'post', 'support-days', { day: day2099(0, true), fraction: 1, reasonType: 'leave' }), 400);
    expect(off.error).toContain('工作天');
    await body(await send('a', 'post', 'support-days', { day: day2099(2), fraction: 0.3, reasonType: 'leave' }), 400);
    const sup = await body(await send('a', 'post', 'support-days', { day: day2099(2), fraction: 1, reasonType: 'leave', note: TAG }));
    await body(await send('a', 'post', 'support-days', { day: day2099(2), fraction: 0.5, reasonType: 'work', note: TAG }), 409);
    await body(await send('a', 'patch', `support-days/${sup.id}`, { action: 'approve', version: 1 }), 403);
    await body(await send('mgr', 'patch', `support-days/${sup.id}`, { action: 'approve', version: 9 }), 409);
    expect(await body(await send('mgr', 'patch', `support-days/${sup.id}`, { action: 'approve', version: 1 }))).toMatchObject({ status: 'approved', version: 2 });
    const mine = await body(await send('mgr', 'post', 'support-days', { day: day2099(3), fraction: 1, reasonType: 'work', note: TAG }));
    await body(await send('mgr', 'patch', `support-days/${mine.id}`, { action: 'approve', version: 1 }), 403);

    const note = { day: day2099(1), reason: `${TAG} 只排一間` };
    expect(await body(await send('a', 'put', 'day-notes', { ...note, version: null }))).toMatchObject({ version: 1 });
    await body(await send('a', 'put', 'day-notes', { ...note, version: null }), 409);
    await body(await send('b', 'put', 'day-notes', { ...note, version: 1, userId: users.a.id }), 403);
    await body(await send('b', 'post', 'sessions', { storeId: stores[2], planDate: day2099(1), note: TAG }));
  });

  test('overview 完整欄位；本人只拿得到自己的，主管看全部', async () => {
    const mine = await overview('a');
    const KEYS = ['assignments', 'calendarReady', 'caps', 'companyCoverage', 'dayNotes', 'kpi', 'meId', 'members', 'milestones', 'month', 'sessions', 'stores', 'supportDays', 'syncedAt', 'target', 'targets', 'today', 'weeks', 'workdays'];
    expect(Object.keys(mine).sort()).toEqual(KEYS);
    expect(mine).toMatchObject({ caps: { plan: true, kpiOwn: true, manage: false, import: true }, meId: users.a.id, today: taipeiToday(), month: MONTH, calendarReady: false });
    expect(mine.workdays).toContain(day2099(0));
    expect(mine.workdays).not.toContain(day2099(0, true));
    expect(mine.members.map((m: any) => m.userId)).toEqual([users.a.id]);
    expect(Object.keys(mine.members[0]).sort()).toEqual(['employeeCode', 'endedOn', 'isActive', 'name', 'startedOn', 'userId', 'version']);
    for (const list of [mine.sessions, mine.supportDays, mine.dayNotes, mine.assignments]) {
      expect(list.length).toBeGreaterThan(0);
      expect(list.every((x: any) => x.userId === users.a.id)).toBe(true);
    }
    expect(Object.keys(mine.stores[0]).sort()).toEqual(['code', 'countedThisMonth', 'id', 'inScope', 'isFranchise', 'lastCountedOn', 'name', 'ownerId', 'ownerName', 'progress', 'scopeNote', 'scopeVersion']);
    expect(mine.stores.some((s: any) => s.code === '0000')).toBe(false);
    expect(mine.stores.every((s: any) => s.ownerId === null || s.ownerId === users.a.id)).toBe(true);
    expect(mine.stores.find((s: any) => s.id === stores[1]).lastCountedOn >= taipeiToday()).toBe(true);
    expect(Object.keys(mine.sessions[0]).sort()).toEqual(['cycleId', 'endedAt', 'id', 'importVersion', 'isClosing', 'movedTo', 'note', 'orderNo', 'planDate', 'plannedItems', 'reason', 'sameDayAdded', 'slotCount', 'slots', 'source', 'startedAt', 'status', 'storeId', 'totalItems', 'userId', 'validItems', 'version']);
    expect(Object.keys(mine.supportDays[0]).sort()).toEqual(['day', 'decideNote', 'fraction', 'id', 'note', 'reasonType', 'status', 'userId', 'version']);
    expect(mine.target).toMatchObject({ month: '2099-01', outingDaysPerWeek: 4, storesPerDay: 2, minItems: 200, dailyMinItems: 600, dailyGoalItems: 700, closeWorkdays: 5, version: 1 });
    expect(mine.targets.map((t: any) => t.month)).toContain('2027-01');
    expect(mine.kpi).toHaveLength(1);
    expect(mine.kpi[0]).toMatchObject({ userId: users.a.id, month: MONTH, coverage: { storeCount: 0, pct: null, status: 'none' } });
    expect(mine.kpi[0].weeks.map((w: any) => w.start)).toEqual(mine.weeks.map((w: any) => w.start));
    const week = mine.kpi[0].weeks.find((w: any) => w.start <= day2099(2) && w.end >= day2099(2));
    expect(week).toMatchObject({ applicable: true, deductedDays: 1, workdays: 5 });
    expect(week.items.map((i: any) => i.key)).toEqual(['outing_days', 'sessions', 'two_store_rate', 'daily_items', 'close_time']);

    const all = await overview('mgr');
    const own = [users.mgr.id, users.a.id, users.b.id];
    expect(all.members.map((m: any) => m.userId)).toEqual(expect.arrayContaining(own));
    expect(all.kpi.map((k: any) => k.userId)).toEqual(expect.arrayContaining(own));
    expect(all.sessions.map((x: any) => x.userId)).toEqual(expect.arrayContaining([users.a.id, users.b.id]));

    // 待核可支援日：主管看全部月份（含其他月份），一般人沒有這個欄位
    const pending = all.pendingSupport.find((d: any) => d.userId === users.mgr.id);
    expect(pending).toMatchObject({ status: 'pending', day: day2099(3) });
    expect((await overview('mgr', '2099-05')).pendingSupport.map((d: any) => d.id)).toContain(pending.id);
    expect(mine.pendingSupport).toBeUndefined();
    // 指派回完整區間：看之後的月份仍拿得到先前結束的紀錄
    await body(await send('mgr', 'put', 'assignments', { userId: users.a.id, storeIds: [], effectiveFrom: '2099-06-01' }));
    expect((await overview('mgr', '2099-07')).assignments).toEqual(expect.arrayContaining([expect.objectContaining({ storeId: stores[0], userId: users.a.id, to: '2099-05-31' })]));
    // 改期到人員有效期間之外要被擋
    await body(await send('mgr', 'put', 'members', member('b', 1, { endedOn: day2099(8) })));
    const move = await body(await send('b', 'post', 'sessions', { storeId: stores[0], planDate: day2099(7), note: TAG }));
    await body(await send('b', 'patch', `sessions/${move.id}`, { version: 1, action: 'move', planDate: day2099(9) }), 400);
  });

  // ---------------------------------------------------------------- 第一批：匯入、進度、重新開始一輪
  type Line = { code: string; key?: string; diffQty?: number; diffCost?: number; amount?: number };
  /** 產生 DPOS 匯出格式的假資料檔。 */
  const workbook = (lines: Line[], storeCode = 'ZT01') => {
    const rows = lines.map((l) => [storeCode, '測試店', null, '未結案!', l.code, `${TAG} 品`, '個', l.key ?? '1001', null, l.diffQty ?? 0, (l.diffCost ?? 0) * 2, l.diffCost ?? 0, 10, 1, l.amount ?? 10]);
    const total = lines.reduce((s, l) => s + (l.diffCost ?? 0), 0);
    const sheet = XLSX.utils.aoa_to_sheet([['GridBand2'], [...REQUIRED_COLUMNS], ...rows, [null, null, null, null, null, null, null, null, null, null, total * 2, total]]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Sheet');
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  };
  const LINES: Line[] = [{ code: '50000001', diffQty: -1, diffCost: -20, amount: 100 }, { code: '50000002', diffQty: 2, diffCost: 50 }, { code: '99000001', diffQty: 1, diffCost: 999 }];
  const upload = (who: Key, id: string, buffer: Buffer, fields: Record<string, string> | null = null, name = 'ZTT-IR02.xlsx') =>
    api[who].post(`${BASE}/sessions/${id}/import${fields ? '' : '/preview'}`, { multipart: { file: { name, mimeType: 'application/octet-stream', buffer }, ...(fields ?? {}) } });
  const times = () => ({ startedAt: `${taipeiToday()}T09:00`, endedAt: `${taipeiToday()}T11:00` });
  const fieldsOf = (p: any) => ({ sha256: p.sha256, version: String(p.version), ...times() });
  const must = <T>(r: { data: T; error: any }) => {
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  let sessionId = '';
  const file = workbook(LINES);

  test('列入輪盤、同步庫存、進度與選儲位；沒列入的門市只有主管看得到', async () => {
    await purge();
    const rows = [['50000001', '1001'], ['50000002', '1001'], ['50000003', 'M05'], ['50000004', '']].map(([code, key]) => ({ code, name: `${TAG} 品`, unit: '個', locationRaw: key, locationKey: key, qty: 1 }));
    must(await db().rpc('workspace_inv_rotation_stock_ingest', { p_run: '22222222-2222-4222-8222-222222222222', p_store_code: 'ZT01', p_rows: rows }));
    for (const k of ['a', 'b'] as Key[]) {
      const current = (await overview('mgr')).members.find((m: any) => m.userId === users[k].id);
      await body(await send('mgr', 'put', 'members', member(k, current?.version ?? null)));
    }
    await body(await api.a.get(`${BASE}/stores/${stores[0]}/progress`), 404);
    expect(await body(await api.mgr.get(`${BASE}/stores/${stores[0]}/progress`))).toMatchObject({ store: { code: 'ZT01', inScope: false }, total: 4, done: 0, cycle: null });

    const scope = { inScope: true, note: TAG, version: null };
    await body(await send('a', 'put', `stores/${stores[0]}/scope`, scope), 403);
    expect(await body(await send('mgr', 'put', `stores/${stores[0]}/scope`, scope))).toMatchObject({ success: true, inScope: true, version: 1 });
    await body(await send('mgr', 'put', `stores/${stores[0]}/scope`, scope), 409);

    const p = await body(await api.a.get(`${BASE}/stores/${stores[0]}/progress`));
    expect(p).toMatchObject({ total: 4, done: 0 });
    expect(p.locations.map((l: any) => [l.key, l.total, l.done])).toEqual([['1001', 2, 0], ['', 1, 0], ['M05', 1, 0]]);
    expect(Date.parse(p.syncedAt)).toBeGreaterThan(0);
    expect((await body(await api.a.get(`${BASE}/stores/${stores[0]}/items?key=`))).items.map((i: any) => i.code)).toEqual(['50000004']);
    expect((await body(await api.a.get(`${BASE}/stores/${stores[0]}/items?key=1001`))).items).toHaveLength(2);
    await body(await api.a.get(`${BASE}/stores/${stores[0]}/items`), 400);
    expect(await body(await api.a.get(`${BASE}/stores/${stores[0]}/map`))).toEqual({ pages: [], links: [] });
    await body(await api.a.get(`${BASE}/stores/abc/progress`), 404);

    const created = await body(await send('a', 'post', 'sessions', { storeId: stores[0], planDate: taipeiToday(), note: TAG }));
    sessionId = created.id;
    await body(await send('b', 'put', `sessions/${sessionId}/slots`, { keys: ['1001'], version: 1 }), 403);
    await body(await send('a', 'put', `sessions/${sessionId}/slots`, { keys: ['1001'], version: 9 }), 409);
    await body(await send('a', 'put', `sessions/${sessionId}/slots`, { keys: 'x', version: 1 }), 400);
    expect(await body(await send('a', 'put', `sessions/${sessionId}/slots`, { keys: ['1001', ''], version: 1 }))).toMatchObject({ success: true, version: 2, count: 2 });
    const o = await overview('a', taipeiToday().slice(0, 7));
    expect(o.sessions.find((x: any) => x.id === sessionId)).toMatchObject({ slotCount: 2, plannedItems: 3, importVersion: null });
    expect(o.stores.find((x: any) => x.id === stores[0])).toMatchObject({ inScope: true, progress: { total: 4, done: 0 } });
  });

  test('店長一律 403；別人的場次不能匯入或查看', async () => {
    const session = await body(await api.boss.get('/api/workspace/session'));
    expect(session.capabilities).toMatchObject({ inventoryRotation: false, inventoryRotationImport: false });
    for (const res of [
      await api.boss.get(`${BASE}?month=${MONTH}`), await api.boss.get(`${BASE}/stores/${stores[0]}/progress`), await api.boss.get(`${BASE}/stores/${stores[0]}/items?key=`),
      await api.boss.get(`${BASE}/stores/${stores[0]}/map`), await api.boss.get(`${BASE}/sessions/${sessionId}/import`),
      await upload('boss', sessionId, file), await send('boss', 'post', `stores/${stores[0]}/restart`, {}),
    ]) expect(res.status()).toBe(403);
    for (const who of ['b', 'imp'] as Key[]) {
      await body(await upload(who, sessionId, file), 403);
      await body(await api[who].get(`${BASE}/sessions/${sessionId}/import`), 403);
    }
    const wrong = await api.a.post(`${BASE}/sessions/${sessionId}/import/preview`, { headers: { Origin: 'https://evil.example' }, multipart: { file: { name: 'a.xlsx', mimeType: 'application/octet-stream', buffer: file } } });
    expect(wrong.status()).toBe(403);
  });

  test('預覽不寫入；檔案錯誤、sha 不符、版本不符擋下；確認後進度變化', async () => {
    expect((await body(await upload('a', sessionId, file, null, 'x.csv'), 400)).error).toContain('.xlsx');
    expect((await body(await upload('a', sessionId, workbook(LINES, 'ZT02')), 400)).error).toContain('門市');
    expect((await body(await upload('a', sessionId, Buffer.from('a,b\n1,2')), 400)).error).toContain('缺少欄位');
    await body(await upload('a', sessionId, Buffer.alloc(5 * 1024 * 1024 + 1)), 400);

    const preview = await body(await upload('a', sessionId, file));
    expect(preview).toMatchObject({ version: 2, nextImportVersion: 1, storeCode: 'ZT01', orderNo: null, settled: false, rowCount: 3, itemCount: 2, excludedCount: 1, newCount: 2, diffCount: 2, netAmount: 30, grossAmount: 70, stockAmount: 110 });
    expect(preview.locations).toEqual([{ key: '1001', count: 2, diffCount: 2 }]);
    expect(preview.warnings).toHaveLength(2);
    expect(must(await db().from('inventory_rotation_imports').select('id').eq('session_id', sessionId))).toEqual([]);

    await body(await upload('a', sessionId, workbook(LINES.slice(0, 2)), fieldsOf(preview)), 409);
    await body(await upload('a', sessionId, file, { ...fieldsOf(preview), version: '1' }), 409);
    await body(await upload('a', sessionId, file, { ...fieldsOf(preview), startedAt: '' }), 400);
    const done = await body(await upload('a', sessionId, file, fieldsOf(preview)));
    expect(done).toMatchObject({ success: true, status: 'counted', version: 3, importVersion: 1, cycleNo: 1, rowCount: 3, itemCount: 2, validItems: 2, netAmount: 30, grossAmount: 70, stockAmount: 110 });
    const row = must(await db().from('inventory_rotation_sessions').select('started_at').eq('id', sessionId).single()) as any;
    expect(Date.parse(row.started_at)).toBe(Date.parse(`${taipeiToday()}T09:00:00+08:00`));
    expect(await body(await api.a.get(`${BASE}/stores/${stores[0]}/progress`))).toMatchObject({ total: 4, done: 2, cycle: { cycleNo: 1 } });
  });

  test('匯入摘要與金額只給本人與主管；重匯保留版本；同一檔不能給別場', async () => {
    for (const who of ['a', 'mgr'] as Key[]) {
      const s = await body(await api[who].get(`${BASE}/sessions/${sessionId}/import`));
      expect(s.current).toMatchObject({ version: 1, isCurrent: true, netAmount: 30, grossAmount: 70, stockAmount: 110 });
      expect(s.diffs.map((d: any) => [d.code, d.diffCost])).toEqual([['50000002', 50], ['50000001', -20]]);
    }
    await body(await api.b.get(`${BASE}/sessions/${sessionId}/import`), 403);
    for (const who of ['b', 'imp'] as Key[]) expect(JSON.stringify(await overview(who, taipeiToday().slice(0, 7)))).not.toMatch(/netAmount|grossAmount|stockAmount|diffCost/);

    const again = workbook([...LINES, { code: '50000003', key: 'M05' }]);
    const preview = await body(await upload('a', sessionId, again));
    expect(preview).toMatchObject({ version: 3, nextImportVersion: 2 });
    expect(await body(await upload('a', sessionId, again, fieldsOf(preview)))).toMatchObject({ importVersion: 2, validItems: 3 });
    const s = await body(await api.a.get(`${BASE}/sessions/${sessionId}/import`));
    expect(s.versions.map((v: any) => [v.version, v.isCurrent])).toEqual([[2, true], [1, false]]);

    const other = await body(await send('b', 'post', 'sessions', { storeId: stores[1], planDate: taipeiToday(), note: TAG }));
    expect((await body(await upload('b', other.id, again), 400)).error).toContain('門市');
    const moved = await db().from('inventory_rotation_sessions').update({ store_id: stores[0], plan_date: addDays(taipeiToday(), -1) }).eq('id', other.id);
    expect(moved.error).toBeNull();
    expect((await body(await upload('b', other.id, again), 409)).error).toContain('別的場次');
  });

  test('只有匯入權限：進得了頁面、看得到進度、匯入自己的場次，不能排程或設定', async () => {
    const session = await body(await api.imp.get('/api/workspace/session'));
    expect(session.capabilities).toMatchObject({ inventory: true, inventoryRotation: false, inventoryRotationKpi: false, inventoryRotationManage: false, inventoryRotationImport: true });
    expect(JSON.stringify(session.navigation)).toContain('"/inventory"');
    const o = await overview('imp');
    expect(o.caps).toEqual({ plan: false, kpiOwn: false, manage: false, import: true });
    expect(o.kpi).toBeUndefined();
    await body(await api.imp.get(`${BASE}/stores/${stores[0]}/progress`));
    await body(await send('imp', 'post', 'sessions', { storeId: stores[0], planDate: day2099(5) }), 403);
    await body(await send('imp', 'put', 'milestones', {}), 403);

    const day = addDays(taipeiToday(), -2);
    // 場次的人必須是盤點人員（資料表外鍵）
    await body(await send('mgr', 'put', 'members', member('imp', null)));
    const own = must(await db().from('inventory_rotation_sessions').insert({ store_id: stores[0], plan_date: day, user_id: users.imp.id, note: TAG }).select('id').single()) as any;
    await body(await send('imp', 'put', `sessions/${own.id}/slots`, { keys: [], version: 1 }), 403);
    const mine = workbook([{ code: '50000001' }, { code: '50000004', key: '' }]);
    const preview = await body(await upload('imp', own.id, mine));
    expect(preview.newCount).toBe(2); // 這場日期比前面匯入的早
    expect(await body(await upload('imp', own.id, mine, fieldsOf(preview)))).toMatchObject({ importVersion: 1, validItems: 2 });
  });

  test('重新開始一輪與里程碑：只有主管；舊紀錄保留、進度歸零', async () => {
    const before = await body(await api.mgr.get(`${BASE}/stores/${stores[0]}/progress`));
    expect(before.done).toBe(4);
    await body(await send('a', 'post', `stores/${stores[0]}/restart`, { cycleId: before.cycle.id }), 403);
    await body(await send('mgr', 'post', `stores/${stores[0]}/restart`, { cycleId: null }), 409);
    expect(await body(await send('mgr', 'post', `stores/${stores[0]}/restart`, { cycleId: before.cycle.id, note: TAG }))).toMatchObject({ success: true, cycleNo: 2, closed: { total: 4, done: 4 } });
    expect(await body(await api.mgr.get(`${BASE}/stores/${stores[0]}/progress`))).toMatchObject({ total: 4, done: 0, cycle: { cycleNo: 2 } });
    expect((await body(await api.a.get(`${BASE}/sessions/${sessionId}/import`))).versions).toHaveLength(2);

    const m = { month: '2099-01', minPct: 10, goalPct: 20, version: null };
    await body(await send('a', 'put', 'milestones', m), 403);
    expect(await body(await send('mgr', 'put', 'milestones', m))).toMatchObject({ success: true, month: '2099-01', version: 1 });
    await body(await send('mgr', 'put', 'milestones', m), 409);
    await body(await send('mgr', 'put', 'milestones', { ...m, minPct: 30, version: 1 }), 400);
    const o = await overview('mgr', '2099-01');
    expect(o.milestones).toEqual(expect.arrayContaining([{ month: '2099-01', minPct: 10, goalPct: 20, version: 1 }]));
    // 完成率是目前的數字：只有查本月才拿里程碑判斷
    expect(o.companyCoverage).toMatchObject({ minPct: null, goalPct: null, status: 'none' });
    expect(o.syncedAt.oldest).toBeTruthy();
    const month = taipeiToday().slice(0, 7);
    const had = (await overview('mgr', month)).milestones.find((x: any) => x.month === month);
    if (!had) await body(await send('mgr', 'put', 'milestones', { month, minPct: 10, goalPct: 20, version: null }));
    try {
      const now = await overview('mgr', month);
      expect(now.companyCoverage).toMatchObject({ minPct: had?.minPct ?? 10, goalPct: had?.goalPct ?? 20 });
    } finally {
      if (!had) must(await db().from('inventory_rotation_milestones').delete().eq('month', `${month}-01`));
    }
  });

  test('作廢匯入：只有主管；場次回到排定中，原檔可再匯入', async () => {
    const url = `sessions/${sessionId}/import/void`;
    const { session } = await body(await api.mgr.get(`${BASE}/sessions/${sessionId}/import`));
    await body(await send('a', 'post', url, { version: session.version, reason: TAG }), 403);
    await body(await send('mgr', 'post', url, { version: session.version, reason: ' ' }), 400);
    await body(await send('mgr', 'post', url, { version: session.version + 1, reason: TAG }), 409);
    expect(await body(await send('mgr', 'post', url, { version: session.version, reason: TAG }))).toMatchObject({ success: true, status: 'planned' });
    const after = await body(await api.a.get(`${BASE}/sessions/${sessionId}/import`));
    expect(after).toMatchObject({ current: null, session: { status: 'planned' } });
    expect(after.versions.every((v: any) => !v.isCurrent)).toBe(true);
    const preview = await body(await upload('a', sessionId, workbook(LINES)));
    expect(preview.nextImportVersion).toBe(3);
  });
});
