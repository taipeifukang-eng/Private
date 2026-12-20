import { randomBytes } from 'node:crypto';
import { expect, request as playwrightRequest, test, type APIRequestContext } from '@playwright/test';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { SP_FILE, SP_YEAR, adminDb, hqRow, spPurge, spStores, supRow, type SpStore } from '../support/sp-fixtures';

// 各督導損益表 API（app/api/workspace/supervisor-pnl）：權限（資料庫語意，管理員沒勾碼也 403）、view 只能讀、manage 全流程
// （匯入總部／督導 → 點選 → 補改 → 範本 → 鎖定（伺服器重算快照）→ 鎖定後拒寫 → 解鎖 → 別名）。
// 臨時帳號用 DEV 測試角色 vue_workspace_sppnl_manage／vue_workspace_sppnl_view（補丁 169 的 DEV 遷移建立）；年度只用 2099，測前測後清除。
const EMAIL_PREFIX = 'sp03-test-';
const BASE = '/api/workspace/supervisor-pnl';
const ALIAS = 'ZTT-SP03-別名';
type U = { email: string; password: string; id: string };

async function cleanupUsers() {
  const db = adminDb();
  for (let page = 1; page <= 5; page++) {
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
async function makeUser(key: string, roleCode: string): Promise<U> {
  const db = adminDb();
  const email = `${EMAIL_PREFIX}${key}@example.test`;
  const password = `${randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `SP03 ${key}` } });
  if (created.error) throw new Error(`建立帳號失敗：${created.error.message}`);
  const id = created.data.user.id;
  await db.from('profiles').update({ role: 'member' }).eq('id', id);
  const role = await db.from('roles').select('id').eq('code', roleCode).single();
  if (role.error) throw new Error(`DEV 缺少角色 ${roleCode}（請先套用 apply-workspace-supervisor-pnl-dev）：${role.error.message}`);
  const ur = await db.from('user_roles').insert({ user_id: id, role_id: role.data.id, is_active: true });
  if (ur.error) throw new Error(`指派角色失敗：${ur.error.message}`);
  return { email, password, id };
}
async function loginCtx(u: U): Promise<APIRequestContext> {
  const ctx = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
  const res = await ctx.post('/api/workspace/login', { data: { email: u.email, password: u.password } });
  if (!res.ok()) throw new Error(`登入失敗（HTTP ${res.status()}）`);
  return ctx;
}
const file = { file_name: SP_FILE, export_date: '2099-12-01' };

test.describe('SP03 各督導損益表（API）', () => {
  test.describe.configure({ mode: 'serial' });
  let A: SpStore, B: SpStore;
  let manage: U, view: U;
  let mgr: APIRequestContext, vw: APIRequestContext, adminApi: APIRequestContext, deniedApi: APIRequestContext;

  test.beforeAll(async () => {
    ({ a: A, b: B } = await spStores());
    await cleanupUsers();
    await spPurge();
    manage = await makeUser('manage', 'vue_workspace_sppnl_manage');
    view = await makeUser('view', 'vue_workspace_sppnl_view');
    mgr = await loginCtx(manage);
    vw = await loginCtx(view);
    adminApi = await apiAs('admin');
    deniedApi = await apiAs('denied');
  });
  test.afterAll(async () => {
    await Promise.all([mgr?.dispose(), vw?.dispose(), adminApi?.dispose(), deniedApi?.dispose()]);
    await spPurge().catch(() => undefined);
    await adminDb().from('supervisor_pnl_store_aliases').delete().eq('alias', ALIAS);
    await cleanupUsers().catch(() => undefined);
  });

  test('未登入 401', async () => {
    const anon = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN });
    try {
      expect((await anon.get(`${BASE}?year=${SP_YEAR}`)).status()).toBe(401);
    } finally {
      await anon.dispose();
    }
  });

  test('管理員沒有勾碼、一般角色都 403（讀與寫）', async () => {
    for (const api of [adminApi, deniedApi]) {
      expect((await api.get(`${BASE}?year=${SP_YEAR}`)).status()).toBe(403);
      expect((await api.post(`${BASE}/hq`, { data: { year: SP_YEAR, file, rows: [hqRow(A.id, 1, 5000)] } })).status()).toBe(403);
      expect((await api.put(`${BASE}/save`, { data: { year: SP_YEAR, version: 1, ops: [] } })).status()).toBe(403);
      expect((await api.post(`${BASE}/unlock`, { data: { year: SP_YEAR, reason: 'x' } })).status()).toBe(403);
    }
    const s = await (await adminApi.get('/api/workspace/session')).json();
    expect([s.capabilities.supervisorPnl, s.capabilities.supervisorPnlManage]).toEqual([false, false]);
    expect(s.navigation.flatMap((g: any) => g.items.map((i: any) => i.href))).not.toContain('/admin/supervisor-pnl');
  });

  test('view 角色：session 有檢視無管理、導覽看得到；能讀、不能寫', async () => {
    const s = await (await vw.get('/api/workspace/session')).json();
    expect([s.capabilities.supervisorPnl, s.capabilities.supervisorPnlManage]).toEqual([true, false]);
    const item = s.navigation.flatMap((g: any) => g.items).find((i: any) => i.href === '/admin/supervisor-pnl');
    expect(item).toMatchObject({ label: '各督導損益表', kind: 'supervisor-pnl' });
    const res = await vw.get(`${BASE}?year=${SP_YEAR}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ year: SP_YEAR, locked: false, version: 1, caps: { manage: false } });
    expect(body.template.tax_rate).toBe(5);
    for (const [method, p, data] of [
      ['post', 'hq', { year: SP_YEAR, file, rows: [hqRow(A.id, 1, 5000)] }],
      ['post', 'sup', { year: SP_YEAR, label: '測', file, rows: [supRow(A.id, 1)] }],
      ['put', 'save', { year: SP_YEAR, version: 1, ops: [{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'hq' }] }],
      ['put', 'template', { year: SP_YEAR, version: 1, values: { utilities: 1 } }],
      ['post', 'lock', { year: SP_YEAR, version: 1 }],
      ['post', 'unlock', { year: SP_YEAR, reason: 'x' }],
      ['post', 'alias', { alias: ALIAS, storeId: A.id }],
    ] as const) {
      const r = await (vw as any)[method](`${BASE}/${p}`, { data });
      expect(r.status(), `${method} ${p}`).toBe(403);
    }
    const { count } = await adminDb().from('supervisor_pnl_years').select('year', { count: 'exact', head: true }).eq('year', SP_YEAR);
    expect(count).toBe(0);
  });

  test('manage 角色全流程：匯入、點選、樂觀鎖、補改、範本、鎖定、拒寫、解鎖、別名', async () => {
    const s = await (await mgr.get('/api/workspace/session')).json();
    expect([s.capabilities.supervisorPnl, s.capabilities.supervisorPnlManage]).toEqual([true, true]);

    // 驗證錯誤：繁中 400
    const badYear = await mgr.get(`${BASE}?year=abc`);
    expect(badYear.status()).toBe(400);
    expect((await badYear.json()).error).toContain('年度');
    const badBody = await mgr.post(`${BASE}/hq`, { data: { year: SP_YEAR, file, rows: [] } });
    expect(badBody.status()).toBe(400);
    expect((await badBody.json()).error).toBe('沒有可匯入的資料列');
    expect((await mgr.get(`${BASE}/nope`)).status()).toBe(404);
    // 跨站（Origin 不符）的寫入被擋
    const evil = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, storageState: await mgr.storageState(), extraHTTPHeaders: { Origin: 'https://evil.example.com' } });
    try {
      expect((await evil.post(`${BASE}/hq`, { data: { year: SP_YEAR, file, rows: [hqRow(A.id, 1, 5000)] } })).status()).toBe(403);
    } finally {
      await evil.dispose();
    }

    // 匯入總部
    let r = await mgr.post(`${BASE}/hq`, { data: { year: SP_YEAR, file, rows: [hqRow(A.id, 1, 5000), hqRow(A.id, 2, 5100), hqRow(B.id, 1, 6000)] } });
    expect(r.status(), await r.text()).toBe(200);
    let j = await r.json();
    expect(j).toMatchObject({ success: true, rows: 3, stores: 2 });
    expect(j.uploadId).toBeTruthy();
    const hqUploadId = j.uploadId as string;
    // 匯入督導
    r = await mgr.post(`${BASE}/sup`, { data: { year: SP_YEAR, label: 'ZT測試督導', file, rows: [supRow(A.id, 1), supRow(A.id, 2)] } });
    expect(r.status(), await r.text()).toBe(200);
    j = await r.json();
    expect(j).toMatchObject({ success: true, rows: 2, stores: 1, flagged: 0 });

    // 讀取：資料、版本、督導分組欄位、上傳紀錄不含 parsed
    r = await mgr.get(`${BASE}?year=${SP_YEAR}`);
    let g = await r.json();
    expect(g.version).toBe(3);
    expect(g.caps.manage).toBe(true);
    expect(g.rows).toHaveLength(3);
    expect(g.rows.find((x: any) => x.store_id === A.id && x.month === 1)).toMatchObject({ hq: { daily_gp: 5000 }, sup: { daily_gp: 10000 }, pick_revenue: null });
    const act = (await adminDb().from('stores').select('id,is_active').in('id', [A.id, B.id])).data as any[];
    const shown = g.stores.map((x: any) => x.id).sort();
    expect(shown).toEqual(act.filter((x) => x.is_active).map((x) => x.id).sort());
    for (const st of g.stores) expect(st).toHaveProperty('supervisorName');
    expect(g.storeOptions.length).toBeGreaterThanOrEqual(g.stores.length);
    expect(g.uploads).toHaveLength(2);
    expect(g.uploads.every((u: any) => !('parsed' in u))).toBe(true);
    expect(g.hqSource).toMatchObject({ file_name: SP_FILE });
    const supUpload = g.uploads.find((u: any) => u.kind === 'sup_excel');
    expect(supUpload.supervisorLabel).toBe('ZT測試督導');

    // 單次上傳含 parsed
    r = await mgr.get(`${BASE}/uploads/${hqUploadId}`);
    expect(r.status()).toBe(200);
    expect((await r.json()).parsed).toHaveLength(3);
    expect((await mgr.get(`${BASE}/uploads/00000000-0000-4000-8000-000000000000`)).status()).toBe(404);
    expect((await vw.get(`${BASE}/uploads/${hqUploadId}`)).status()).toBe(200); // view 也看得到

    // 儲存：版本不符 409；正確版本成功並 +1；點選鍵名接受 margin（營收毛利率，對應 pick_revenue 欄位）；revenue／pick_revenue 已不接受
    r = await mgr.put(`${BASE}/save`, { data: { year: SP_YEAR, version: 1, ops: [{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'hq' }] } });
    expect(r.status()).toBe(409);
    expect((await r.json()).error).toContain('其他人更新');
    r = await mgr.put(`${BASE}/save`, {
      data: {
        year: SP_YEAR, version: g.version,
        ops: [
          { type: 'pick', store_id: A.id, month: 1, key: 'margin', value: 'sup' },
          { type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'hq' },
          { type: 'manual', store_id: A.id, month: 1, key: 'bonus', value: 1234 },
          { type: 'fixed_override', store_id: A.id, month: 1, key: 'utilities', value: 30000 },
        ],
      },
    });
    expect(r.status(), await r.text()).toBe(200);
    j = await r.json();
    expect(j).toMatchObject({ success: true, version: 4, ops: 4 });
    r = await mgr.put(`${BASE}/save`, { data: { year: SP_YEAR, version: 4, ops: [{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'zz' }] } });
    expect(r.status()).toBe(400);
    // 營業額不可點：revenue／pick_revenue 回 400
    for (const key of ['revenue', 'pick_revenue']) {
      r = await mgr.put(`${BASE}/save`, { data: { year: SP_YEAR, version: 4, ops: [{ type: 'pick', store_id: A.id, month: 2, key, value: 'hq' }] } });
      expect(r.status(), key).toBe(400);
    }

    // 範本：百分比進、百分比出（資料庫存小數）
    r = await mgr.put(`${BASE}/template`, { data: { year: SP_YEAR, version: 4, values: { tax_rate: 6.5, utilities: 21000, repair: null } } });
    expect(r.status(), await r.text()).toBe(200);
    j = await r.json();
    expect(j.version).toBe(5);
    expect(j.template).toMatchObject({ tax_rate: 6.5, utilities: 21000, amortization: 98000, repair: null });
    const stored = await adminDb().from('supervisor_pnl_template').select('values').eq('year', SP_YEAR).single();
    expect((stored.data as any).values.tax_rate).toBe(0.065);
    expect((await mgr.put(`${BASE}/template`, { data: { year: SP_YEAR, version: 5, values: { tax_rate: 150 } } })).status()).toBe(400);

    // 鎖定：版本不符 409；成功後伺服器端產生快照
    expect((await mgr.post(`${BASE}/lock`, { data: { year: SP_YEAR, version: 1 } })).status()).toBe(409);
    r = await mgr.post(`${BASE}/lock`, { data: { year: SP_YEAR, version: 5 } });
    expect(r.status(), await r.text()).toBe(200);
    j = await r.json();
    expect(j).toMatchObject({ success: true, version: 6 });
    expect(j.lockId).toBeTruthy();
    expect(j.undecided).toBeGreaterThan(0);
    const lockId = j.lockId as string;
    g = await (await mgr.get(`${BASE}?year=${SP_YEAR}`)).json();
    expect(g).toMatchObject({ locked: true, version: 6 });
    expect(g.lockedBy).toBe(manage.id);
    expect(g.locks).toHaveLength(1);
    expect(g.locks[0]).not.toHaveProperty('snapshot');
    r = await mgr.get(`${BASE}/locks/${lockId}`);
    expect(r.status()).toBe(200);
    const lock = await r.json();
    expect(lock).toMatchObject({ action: 'lock', year: SP_YEAR });
    expect(lock.snapshot).toMatchObject({ version: 1, year: SP_YEAR, template: { tax_rate: 6.5, utilities: 21000 } });
    const snapA = lock.snapshot.stores.find((x: any) => x.store_id === A.id);
    expect(snapA.months['1']).toMatchObject({ pick_margin: 'sup', pick_gp: 'hq' });
    expect(snapA.months['1']).not.toHaveProperty('pick_revenue');
    expect(typeof snapA.months['1'].final.revenue).toBe('number');
    expect((await vw.get(`${BASE}/locks/${lockId}`)).status()).toBe(200);

    // 鎖定後全部寫入 409
    for (const [method, p, data] of [
      ['post', 'hq', { year: SP_YEAR, file, rows: [hqRow(A.id, 3, 5000)] }],
      ['post', 'sup', { year: SP_YEAR, label: 'ZT測試督導', file, rows: [supRow(A.id, 3)] }],
      ['put', 'save', { year: SP_YEAR, version: 6, ops: [{ type: 'pick', store_id: A.id, month: 2, key: 'gp', value: 'hq' }] }],
      ['put', 'template', { year: SP_YEAR, version: 6, values: { utilities: 1 } }],
      ['post', 'lock', { year: SP_YEAR, version: 6 }],
    ] as const) {
      const x = await (mgr as any)[method](`${BASE}/${p}`, { data });
      expect(x.status(), `${method} ${p} 鎖定後`).toBe(409);
      expect((await x.json()).error).toContain('已鎖定');
    }

    // 解鎖：原因必填
    r = await mgr.post(`${BASE}/unlock`, { data: { year: SP_YEAR, reason: '  ' } });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toBe('解鎖必須填寫原因');
    r = await mgr.post(`${BASE}/unlock`, { data: { year: SP_YEAR, reason: 'SP03 測試解鎖' } });
    expect(r.status(), await r.text()).toBe(200);
    expect((await r.json()).version).toBe(7);
    g = await (await mgr.get(`${BASE}?year=${SP_YEAR}`)).json();
    expect(g).toMatchObject({ locked: false, version: 7 });
    expect(g.locks.map((l: any) => l.action).sort()).toEqual(['lock', 'unlock']);
    expect(g.locks.find((l: any) => l.action === 'unlock').reason).toBe('SP03 測試解鎖');
    // 沒鎖定時再解鎖 → 400
    expect((await mgr.post(`${BASE}/unlock`, { data: { year: SP_YEAR, reason: 'x' } })).status()).toBe(400);

    // 別名：新增、列出、刪除（storeId null）
    r = await mgr.post(`${BASE}/alias`, { data: { alias: ALIAS, storeId: A.id } });
    expect(r.status(), await r.text()).toBe(200);
    expect(await r.json()).toMatchObject({ success: true, alias: ALIAS, storeId: A.id });
    g = await (await mgr.get(`${BASE}?year=${SP_YEAR}`)).json();
    expect(g.aliases).toContainEqual({ alias: ALIAS, storeId: A.id });
    r = await mgr.post(`${BASE}/alias`, { data: { alias: ALIAS, storeId: null } });
    expect(r.status()).toBe(200);
    g = await (await mgr.get(`${BASE}?year=${SP_YEAR}`)).json();
    expect(g.aliases.find((a: any) => a.alias === ALIAS)).toBeUndefined();
    expect((await mgr.post(`${BASE}/alias`, { data: { alias: '', storeId: A.id } })).status()).toBe(400);
  });

  test('沒有資料的年度：版本 1、未鎖定、範本預設值', async () => {
    await spPurge();
    const g = await (await mgr.get(`${BASE}?year=${SP_YEAR}`)).json();
    expect(g).toMatchObject({ locked: false, version: 1, rows: [], stores: [], uploads: [], locks: [] });
    expect(g.template).toMatchObject({ amortization: 98000, utilities: 20000, telecom: 3500, misc: 4000, tax_rate: 5, unit_pharmacist: 110000, repair: null });
  });
});
