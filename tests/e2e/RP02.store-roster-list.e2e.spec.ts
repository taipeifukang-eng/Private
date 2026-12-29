import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { openNativePage, workPanel } from '../support/w05-fixtures';
import { addMonth, adminDb, adminUserId, dimOf, rpStores, type ZtStores } from '../support/rp-fixtures';

// 員工管理「名單預覽」→「門市人員列表」（docs/vue-workspace/parity-plan/store-roster-list-spec.md）。只跑桌機。
// 只寫入「測試門市 ZT01／ZT02 ×（基準月 L、L+1）× 測試員編 FKF65###」與臨時帳號（rsl-test- ／ rsl_test_），開始前確認是空的，測後全部清除。

const nodeRequire = createRequire(__filename);
const CODE_LIKE = 'FKF65%';
const EMAIL_PREFIX = 'rsl-test-';
const ROLE_PREFIX = 'rsl_test_';
const code = (n: number) => `FKF65${String(n).padStart(3, '0')}`;
const P = { boss: code(1), newbie: code(2), lead: code(3), res: code(4), out: code(5), hq: code(9) };
const NAMES = { boss: '列表店長', newbie: '列表新人', lead: '列表組長', res: '列表離職', out: '列表調出', hq: '列表總部' };
const SHORT = 'RSL一店';
const MONTH_TABLES = ['monthly_staff_adjustment_log', 'monthly_staff_recheck', 'monthly_staff_status', 'monthly_store_summary'] as const;
const EMP = ['employee.manage', 'employee.employee.view', 'employee.employee.create', 'employee.employee.edit'];

const must = <T extends { error: { message: string } | null; data?: any }>(r: T, what: string) => {
  if (r.error) throw new Error(`${what}：${r.error.message}`);
  return r.data;
};

async function cleanupUsers(): Promise<void> {
  const db = adminDb();
  const roles = (await db.from('roles').select('id').like('code', `${ROLE_PREFIX}%`)).data || [];
  const ids = roles.map((r: any) => r.id);
  if (ids.length) {
    await db.from('user_roles').delete().in('role_id', ids);
    await db.from('role_permissions').delete().in('role_id', ids);
    must(await db.from('roles').delete().in('id', ids), '刪角色');
  }
  const list = must(await db.auth.admin.listUsers({ page: 1, perPage: 1000 }), '列帳號');
  for (const u of list.users) if (u.email?.startsWith(EMAIL_PREFIX) && u.email.endsWith('@example.test')) must(await db.auth.admin.deleteUser(u.id), '刪帳號');
}
async function makeUser(key: string, perms: string[]) {
  const db = adminDb();
  const email = `${EMAIL_PREFIX}${key}@example.test`;
  const password = `${randomBytes(18).toString('base64url')}aA1!`;
  const uid = must(await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `RSL ${key}` } }), `帳號 ${key}`).user.id as string;
  must(await db.from('profiles').update({ role: 'member', job_title: '人資', department: '營業部' }).eq('id', uid), 'profile');
  const role = must(await db.from('roles').insert({ code: `${ROLE_PREFIX}${key}`, name: `RSL 測試 ${key}`, description: '門市人員列表測試臨時角色', is_active: true, is_system: false }).select('id').single(), '角色');
  const found = must(await db.from('permissions').select('id,code').in('code', perms), '權限') as any[];
  expect(found.map((p) => p.code).sort()).toEqual([...perms].sort());
  must(await db.from('role_permissions').insert(found.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), '角色權限');
  must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), 'user_roles');
  return { key, id: uid, email, password };
}

async function master(c: string, name: string, storeId: string, o: Record<string, unknown> = {}) {
  must(await adminDb().from('store_employees').insert({
    employee_code: c, employee_name: name, store_id: storeId, position: '專員', current_position: '專員', employment_type: 'full_time', is_pharmacist: false,
    employment_status: 'active', is_active: true, start_date: '2020-01-01', staff_type: 'store', ...o,
  }), `主檔 ${c}`);
}
async function roster(storeId: string, month: string, c: string, name: string, o: Record<string, unknown> = {}) {
  const dim = dimOf(month);
  must(await adminDb().from('monthly_staff_status').insert({
    year_month: month, store_id: storeId, employee_code: c, employee_name: name, position: '專員', employment_type: 'full_time', is_pharmacist: false,
    monthly_status: 'full_month', work_days: dim, total_days_in_month: dim, work_hours: 0, status: 'confirmed', start_date: '2020-01-01', ...o,
  }), `名單 ${c}`);
}
async function move(c: string, name: string, storeId: string, type: string, date: string, extra: Record<string, unknown> = {}) {
  must(await adminDb().from('employee_movement_history').insert({ employee_code: c, employee_name: name, store_id: storeId, movement_type: type, movement_date: date, created_by: adminUserId(), ...extra }), `異動 ${c}`);
}

async function counts(storeIds: string[], months: string[]): Promise<string[]> {
  const db = adminDb();
  const left: string[] = [];
  for (const t of MONTH_TABLES) {
    const r = await db.from(t).select('id', { count: 'exact', head: true }).in('store_id', storeIds).in('year_month', months);
    if (r.error) left.push(`${t}: ${r.error.message}`);
    else if (r.count) left.push(`${t}:${r.count}`);
  }
  for (const t of ['store_employees', 'employee_movement_history', 'monthly_staff_status', 'store_transfer_requests']) {
    const r = await db.from(t).select('id', { count: 'exact', head: true }).like('employee_code', CODE_LIKE);
    if (r.count) left.push(`${t}(FKF65):${r.count}`);
  }
  return left;
}
async function purge(storeIds: string[], months: string[]) {
  const db = adminDb();
  const hist = (await db.from('employee_movement_history').select('id').like('employee_code', CODE_LIKE)).data || [];
  if (hist.length) await db.from('workspace_promotion_activation').delete().in('history_id', hist.map((r: any) => r.id));
  for (const t of MONTH_TABLES) must(await db.from(t).delete().in('store_id', storeIds).in('year_month', months), `清 ${t}`);
  for (const t of ['monthly_staff_adjustment_log', 'monthly_staff_recheck', 'monthly_staff_status', 'store_transfer_requests', 'employee_movement_history', 'store_employees'])
    must(await db.from(t).delete().like('employee_code', CODE_LIKE), `清 ${t}`);
}

test.describe('RP02 門市人員列表', () => {
  test.skip(({ isMobile }) => isMobile, '桌機劇本');
  let st: ZtStores;
  let hr: APIRequestContext, noperm: APIRequestContext, admin: APIRequestContext, manager: APIRequestContext;
  let L = '', M1 = '';
  let hqId = '';
  let guarded = false;
  let shortBefore: string | null = null;
  const ids = () => [st.ZT01.id, st.ZT02.id];

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    st = await rpStores();
    await cleanupUsers();
    admin = await apiAs('admin');
    const meta = await (await admin.get('/api/workspace/roster-preview')).json();
    L = meta.base;
    expect(L, 'DEV 沒有基準月').toMatch(/^\d{4}-\d{2}$/);
    M1 = addMonth(L, 1);
    expect(await counts(ids(), [L, M1]), '測試門市與 FKF65 開始前應是空的（不覆蓋、不刪除）').toEqual([]);
    const db = adminDb();
    hqId = must(await db.from('stores').select('id').eq('store_code', '0000').single(), '0000').id;
    shortBefore = must(await db.from('stores').select('short_name').eq('id', st.ZT01.id).single(), 'ZT01').short_name;
    if (shortBefore === SHORT) shortBefore = null; // 上次中途被中止留下的測試簡稱，不當原值
    guarded = true; // 原簡稱讀到了才允許收尾寫回
    must(await db.from('stores').update({ short_name: SHORT }).eq('id', st.ZT01.id), '簡稱');
    const z1 = st.ZT01.id, z2 = st.ZT02.id;

    // 異動先寫（觸發器可能依異動調整資料），主檔與名單後寫
    await move(P.newbie, NAMES.newbie, z1, 'onboarding', `${L}-10`);
    await move(P.lead, NAMES.lead, z1, 'promotion', `${L}-05`, { old_value: '專員', new_value: '組長' });
    await move(P.res, NAMES.res, z1, 'resignation', `${L}-20`);
    await move(P.out, NAMES.out, z2, 'store_transfer', `${L}-15`, { old_value: st.ZT01.name, new_value: st.ZT02.name });
    await move(P.lead, NAMES.lead, z1, 'resignation', `${M1}-18`);
    must(await db.from('store_employees').delete().like('employee_code', CODE_LIKE), '清觸發器建立的主檔');
    must(await db.from('monthly_staff_status').delete().like('employee_code', CODE_LIKE), '清觸發器建立的名單');

    // 同員編兩列：停用列在 ZT02（到職日不同），在職列在 ZT01 → 入職日期取在職列
    await master(P.boss, NAMES.boss, z2, { start_date: '2010-01-01', is_active: false, employment_status: 'resigned' });
    await master(P.boss, NAMES.boss, z1, { start_date: '2019-03-02', position: '店長', current_position: '店長', is_pharmacist: true });
    await master(P.newbie, NAMES.newbie, z1, { start_date: `${L}-10`, position: '新人', current_position: '新人', employment_type: 'part_time' });
    await master(P.lead, NAMES.lead, z1, { start_date: '2021-06-01', position: '組長', current_position: '組長' });
    await master(P.res, NAMES.res, z1, { start_date: '2022-07-01' });
    await master(P.out, NAMES.out, z2, { start_date: '2023-08-01' });
    await master(P.hq, NAMES.hq, hqId, { start_date: '2018-04-01', staff_type: 'hq' });

    await roster(z1, L, P.boss, NAMES.boss, { position: '店長', is_pharmacist: true });
    await roster(z1, L, P.newbie, NAMES.newbie, { position: '新人', newbie_level: '一階新人', employment_type: 'part_time', monthly_status: 'new_hire' });
    await roster(z1, L, P.lead, NAMES.lead, { position: '組長' });
    await roster(z1, L, P.res, NAMES.res, { monthly_status: 'resigned' });
    await roster(z1, L, P.out, NAMES.out, { monthly_status: 'transferred_out' });
    await roster(z2, L, P.out, NAMES.out, { monthly_status: 'transferred_in' });
    for (const [id, n] of [[z1, 5], [z2, 1]] as const) must(await db.from('monthly_store_summary').upsert({ year_month: L, store_id: id, total_employees: n, confirmed_count: n, store_status: 'confirmed' }, { onConflict: 'year_month,store_id' }), '月摘要');

    hr = await apiForUser((await makeUser('hr', [...EMP, 'employees.roster_preview'])) as any);
    noperm = await apiForUser((await makeUser('noperm', EMP)) as any);
    manager = await apiForUser((await makeUser('sm', ['monthly.status.view', 'monthly.status.view_own', 'monthly.status.edit'])) as any);
  });

  test.afterAll(async () => {
    const errs: string[] = [];
    if (guarded) {
      await purge(ids(), [L, M1]).catch((e) => errs.push(String(e)));
      const r = await adminDb().from('stores').update({ short_name: shortBefore }).eq('id', st.ZT01.id);
      if (r.error) errs.push(r.error.message);
      errs.push(...(await counts(ids(), [L, M1])));
    }
    await cleanupUsers().catch((e) => errs.push(String(e)));
    for (const a of [hr, noperm, admin, manager]) await a?.dispose();
    expect(errs, '清除測試資料').toEqual([]);
  });

  test('人資：已初始化月份、欄位、排序、淡灰、搜尋、單一門市、總部、匯出、預覽月份', async ({ browser }, testInfo) => {
    test.setTimeout(420_000);
    const { ctx, page, errors } = await pageForUser(browser, await hr.storageState(), testInfo);
    const forbidden: string[] = [];
    page.on('response', (r) => { if (r.status() === 403 && !r.url().includes('employee-health')) forbidden.push(r.url()); });
    try {
      await openNativePage(page, '員工管理');
      const tab = workPanel(page).getByTestId('view-tab-preview');
      await expect(tab).toBeVisible({ timeout: 30_000 });
      await tab.click();
      await workPanel(page).getByTestId('rp-view-list').click();
      const list = workPanel(page).getByTestId('store-roster-list');
      const section = (c: string) => list.locator(`[data-testid=srl-section][data-store="${c}"]`);
      const zt01 = section('ZT01');
      const row = (c: string) => zt01.locator('[data-testid=srl-row]', { hasText: c });
      const cells = async (c: string) => (await row(c).locator('td').allInnerTexts()).map((t) => t.trim());

      // 預設最近的已初始化月份；選項含 L+1、L+2 預覽，已初始化最多 12 個
      const month = list.getByTestId('srl-month');
      await expect(month).toHaveValue(L, { timeout: 60_000 });
      const options = await month.locator('option').allInnerTexts();
      expect(options.filter((o) => o.includes('預覽'))).toHaveLength(2);
      expect(options.filter((o) => !o.includes('預覽')).length).toBeLessThanOrEqual(12);
      await expect(zt01.getByTestId('srl-title')).toHaveText(`ZT01 ${SHORT}（3 人）`, { timeout: 60_000 });
      expect((await zt01.locator('th').allInnerTexts()).map((t) => t.trim())).toEqual(['員編', '姓名', '當月職位', '入職日期', '正兼職', '藥師', '新人階段', '造成的異動']);

      // 排序：店長、組長、專員（員編順）、新人
      expect((await zt01.locator('[data-testid=srl-row] td:first-child').allInnerTexts()).map((t) => t.trim())).toEqual([P.boss, P.lead, P.res, P.out, P.newbie]);
      expect(await cells(P.boss)).toEqual([P.boss, NAMES.boss, '店長', '2019-03-02', '正職', '藥師', '', '']);
      expect(await cells(P.newbie)).toEqual([P.newbie, NAMES.newbie, '新人', `${L}-10`, '兼職', '', '一階新人', `入職 ${L}-10`]);
      expect((await cells(P.lead))[7]).toBe(`升職 ${L}-05（專員 → 組長）`);
      expect((await cells(P.res))[7]).toBe(`離職 ${L}-20`);
      expect((await cells(P.out))[7]).toBe(`調店 ${L}-15（調出至 ${st.ZT02.name}）`);
      // 離職、調出淡灰；其他不是
      for (const c of [P.res, P.out]) await expect(row(c)).toHaveClass(/left/);
      for (const c of [P.boss, P.lead, P.newbie]) await expect(row(c)).not.toHaveClass(/left/);
      await expect(section('ZT02').locator('[data-testid=srl-row]', { hasText: P.out })).toContainText(`調入，原 ${st.ZT01.name}`);

      // 門市依代號排序、總部最後且註明推算
      const codes = await list.getByTestId('srl-section').evaluateAll((els) => els.map((e) => e.getAttribute('data-store')!));
      expect(codes.at(-1)).toBe('0000');
      expect(codes.slice(0, -1)).toEqual([...codes.slice(0, -1)].sort((a, b) => a.localeCompare(b)));
      await expect(section('0000').getByTestId('srl-hq-note')).toContainText('推算');
      await expect(section('0000').locator('[data-testid=srl-row]', { hasText: P.hq })).toContainText('2018-04-01');

      // 搜尋：只留下有符合人員的段落
      await list.getByTestId('srl-search').fill(NAMES.lead);
      await expect(list.getByTestId('srl-section')).toHaveCount(1);
      await expect(zt01.getByTestId('srl-row')).toHaveCount(1);
      await list.getByTestId('srl-search').fill(P.out.toLowerCase());
      await expect(list.getByTestId('srl-section')).toHaveCount(2);
      await list.getByTestId('srl-search').fill('查無此人');
      await expect(list.getByTestId('srl-empty')).toBeVisible();
      await list.getByTestId('srl-search').fill('');

      // 匯出：一張工作表，每店標題列
      const [dl] = await Promise.all([page.waitForEvent('download'), list.getByTestId('srl-export').click()]);
      expect(dl.suggestedFilename()).toBe(`門市人員列表_${L}.xlsx`);
      const XLSX = nodeRequire('xlsx') as typeof import('xlsx');
      const wb = XLSX.readFile((await dl.path())!);
      expect(wb.SheetNames).toEqual(['門市人員列表']);
      const aoa = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['門市人員列表'], { header: 1 });
      const at = aoa.findIndex((r) => r[0] === `ZT01 ${SHORT}（3 人）`);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(aoa[at + 1][7]).toBe('造成的異動');
      expect(aoa[at + 2].slice(0, 4)).toEqual([P.boss, NAMES.boss, '店長', '2019-03-02']);

      // 單一門市
      await list.getByTestId('srl-store').selectOption(st.ZT01.id);
      await expect(zt01.getByTestId('srl-title')).toHaveText(`ZT01 ${SHORT}（3 人）`, { timeout: 60_000 });
      await expect(list.getByTestId('srl-section')).toHaveCount(1);
      await list.getByTestId('srl-store').selectOption(hqId);
      await expect(section('0000').getByTestId('srl-title')).toBeVisible({ timeout: 60_000 });
      await expect(list.getByTestId('srl-section')).toHaveCount(1);

      // 未初始化月份（L+1）：用分批預覽推算；上月離職、調出的人不在，本月離職淡灰
      await list.getByTestId('srl-store').selectOption(st.ZT01.id);
      await month.selectOption(M1);
      await list.getByTestId('srl-run').click();
      await expect(zt01.getByTestId('srl-title')).toHaveText(`ZT01 ${SHORT}（2 人）`, { timeout: 170_000 });
      await expect(row(P.res)).toHaveCount(0);
      await expect(row(P.out)).toHaveCount(0);
      await expect(row(P.lead)).toContainText(`離職 ${M1}-18`);
      await expect(row(P.lead)).toHaveClass(/left/);
      expect((await cells(P.boss))[3]).toBe('2019-03-02');
      await expect(list.getByTestId('srl-error')).toHaveCount(0);

      // 失敗情境（攔截分批預覽，不打資料庫）
      const fail = async (handler: Parameters<typeof page.route>[1]) => {
        await page.unroute('**/api/workspace/roster-preview');
        await page.route('**/api/workspace/roster-preview', handler);
      };
      // L+1：單店初始化錯誤要列為失敗，不可顯示成 0 人
      await list.getByTestId('srl-store').selectOption('');
      await fail(async (route) => {
        const body = route.request().postDataJSON();
        if (body?.action !== 'run_batch') return route.continue();
        await route.fulfill({
          json: {
            success: true, month: body.month, prev_month: L, generated_at: new Date().toISOString(), rows: [], pre_existing: [], xs_prev: {}, stores: [], diffs: {},
            init: { stores: body.stores.map((id: string) => ({ store_id: id, class: id === st.ZT01.id ? 'error' : 'create', error: id === st.ZT01.id ? '模擬初始化錯誤' : null })) },
          },
        });
      });
      await list.getByTestId('srl-run').click();
      await expect(list.getByTestId('srl-failed')).toContainText('ZT01', { timeout: 120_000 });
      await expect(list.getByTestId('srl-failed')).toContainText('模擬初始化錯誤');
      await expect(zt01).toHaveCount(0);
      // L+2：第一階段失敗，只顯示中文失敗訊息與重試，沒有段落、沒有例外
      await month.selectOption(addMonth(L, 2));
      await fail(async (route) => {
        if (route.request().postDataJSON()?.action !== 'run_batch') return route.continue();
        await route.fulfill({ status: 400, json: { success: false, error: '模擬第一階段失敗' } });
      });
      await list.getByTestId('srl-run').click();
      await expect(list.getByTestId('srl-failed')).toContainText('第一階段', { timeout: 120_000 });
      await expect(list.getByTestId('srl-failed').getByRole('button', { name: '重試失敗的門市' })).toBeVisible();
      await expect(list.getByTestId('srl-section')).toHaveCount(0);
      await expect(list.getByTestId('srl-error')).toHaveCount(0);
      await page.unroute('**/api/workspace/roster-preview');

      // 總表檢視仍在
      await workPanel(page).getByTestId('rp-view-summary').click();
      await expect(workPanel(page).getByTestId('rp-run')).toBeVisible();
      await expect(list).toBeHidden();

      expect(forbidden, '非預期 403').toEqual([]);
      expect(errors.filter((e) => !/status of 40[03]|403 \(Forbidden\)/.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('沒有名單預覽權限：看不到分頁，API 一律 403', async ({ browser }, testInfo) => {
    const { ctx, page } = await pageForUser(browser, await noperm.storageState(), testInfo);
    try {
      await openNativePage(page, '員工管理');
      await expect(workPanel(page).getByRole('tab', { name: /門市人員|全部|在職/ }).first()).toBeVisible({ timeout: 30_000 });
      await expect(workPanel(page).getByTestId('view-tab-preview')).toHaveCount(0);
      await expect(workPanel(page).getByTestId('rp-view-list')).toHaveCount(0);
      for (const data of [{ action: 'store_list_months' }, { action: 'store_list', month: L }]) {
        const res = await noperm.post('/api/workspace/roster-preview', { data, headers: { origin: TEST_ORIGIN } });
        expect(res.status()).toBe(403);
        expect((await manager.post('/api/workspace/roster-preview', { data, headers: { origin: TEST_ORIGIN } })).status(), '店長').toBe(403);
      }
    } finally {
      await ctx.close();
    }
  });
});
