import { expect, request as pwRequest, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { BYPASS_HEADERS, TEST_ORIGIN, apiAs } from '../support/auth';
import { readMonth, saveRow } from '../support/w01a-fixtures';
import {
  adminDb, bc, cleanupBulkUsers, guardEmptyMonths, insertHistory, logCount, purgeBulk, purgeWholeMonths, rowOf, rowsOfStore, runsOf, seedMaster, seedRows,
  setupBulkUsers, ztStores, type BuUser,
} from '../support/w06-bulk-init-fixtures';

// 全門市一鍵初始化多角色劇本（monthly-bulk-init-spec.md 第 6 節）。桌機 1440 與手機 390 各跑一次，使用不同的真實過去月份：
// 全門市 API 沒有 p_now，只能用真實時間已開放的月份，所以挑 DEV 沒有任何名單資料的 2026-01～2026-04（開始前檢查，不空就中止；測後整月清除）。
// 角色接力：總部（預覽→執行→看紀錄）→ 店長（初始化被擋、依異動重算、編輯、送審）→ 總部補漏（已送審的店只列差異）→ 無權限者 → 總部確認。
// 資料：測試員編 FKF7xxxx、測試門市 ZT01～ZT05（ZT04 暫時指定搬遷來源 ZT05，測後還原）；臨時帳號與角色帶 mbi- ／ mbi_test_ 前綴，測後清除。

const SHOTS = process.env.JOURNEY_SHOT_DIR || '';
const e = {
  j1: bc(50), j2: bc(51), j3: bc(52), k1: bc(53), k2: bc(54), n1: bc(55), n2: bc(56), r1: bc(57), late: bc(58), late2: bc(59),
};
const codes = Object.values(e);
const dimOf = (month: string) => new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
const STORE_ROW = {
  ZT01: 'ZT01 ZT 測試門市 01',
  ZT02: 'ZT02 ZT 測試門市 02',
  ZT03: 'ZT03 ZT 測試門市 03',
  ZT04: 'ZT04 ZT 測試門市 04',
  ZT05: 'ZT05 ZT 測試門市 05',
};

test.describe.configure({ mode: 'serial' });
test.describe('W06 全門市初始化劇本', () => {
  let st: Awaited<ReturnType<typeof ztStores>>;
  let users: Record<string, BuUser> = {};
  let teardownUsers: () => Promise<string[]> = async () => [];
  let hq: APIRequestContext;
  let sm: APIRequestContext;
  let viewer: APIRequestContext;
  let hqOff: APIRequestContext;
  let admin: APIRequestContext;
  let prev = '';
  let cur = '';
  let origSource: string | null = null;
  let mobile = false;
  let guarded = false;
  const ids = () => Object.values(st).map((s) => s.id);

  async function shot(page: Page, name: string) {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${mobile ? 'mobile' : 'desktop'}-${name}.png`, fullPage: false });
  }
  async function openMonthly(page: Page) {
    await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
    await page.waitForSelector('.menu-toggle');
    await page.click('.menu-toggle');
    await page.locator('.workspace-menu button.catalog-item[title="每月人員狀態"]').click();
    await expect(page.getByRole('heading', { name: '每月人員狀態', exact: true })).toBeVisible();
    await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
  }
  async function query(page: Page, month: string) {
    await page.getByLabel('門市', { exact: true }).selectOption({ label: STORE_ROW.ZT01 });
    await page.getByLabel('月份', { exact: true }).fill(month);
    await page.getByRole('button', { name: '查詢人員' }).click();
    await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
  }
  const call = async (api: APIRequestContext, action: string, extra: Record<string, unknown> = {}) => {
    const res = await api.post('/api/workspace/monthly', { data: { action, month: cur, ...extra } });
    return { status: res.status(), body: await res.json().catch(() => ({})) as any };
  };
  const hist = (code: string, store: keyof typeof st, type: string, date: string, extra: { old?: string | null; new?: string | null } = {}) =>
    insertHistory({ code, name: `MBI ${code.slice(-4)}`, store: st[store].id, type, date, old: extra.old ?? null, new: extra.new ?? null });

  test.beforeAll(async ({}, testInfo) => {
    test.setTimeout(240_000);
    mobile = testInfo.project.name === 'mobile-390';
    [prev, cur] = mobile ? ['2026-03', '2026-04'] : ['2026-01', '2026-02'];
    st = await ztStores();
    origSource = st.ZT04.source_store_id;
    await cleanupBulkUsers();
    await guardEmptyMonths([prev, cur], ids());
    guarded = true;
    const made = await setupBulkUsers(['hq', 'sm', 'viewer', 'hq_off'], st.ZT01.id);
    users = made.users;
    teardownUsers = made.teardown;
    [hq, sm, viewer, hqOff, admin] = [await apiForUser(users.hq as any), await apiForUser(users.sm as any), await apiForUser(users.viewer as any), await apiForUser(users.hq_off as any), await apiAs('admin')];
    await purgeBulk(codes, ids());
    const d = dimOf(cur);
    const day = (n: number) => `${cur}-${String(n).padStart(2, '0')}`;
    expect(d).toBeGreaterThanOrEqual(28);
    // ZT01 上月名單（未確認）：店長 j1、同事 j2、要在本月 10 號調去 ZT02 的 j3
    await seedMaster(e.j3, 'MBI 調店者', st.ZT01.id);
    await seedRows(st.ZT01.id, prev, [{ code: e.j1, position: '店長', employee_name: 'MBI 店長甲' }, { code: e.j2, employee_name: 'MBI 同事乙' }, { code: e.j3, employee_name: 'MBI 調店者' }]);
    await hist(e.j3, 'ZT02', 'store_transfer', day(10), { old: st.ZT01.name, new: st.ZT02.name });
    // ZT02：上月兩人，本月已被提早建立只有 k1（店長手改過職位）
    await seedRows(st.ZT02.id, prev, [{ code: e.k1, employee_name: 'MBI 提早甲' }, { code: e.k2, employee_name: 'MBI 漏掉乙' }]);
    await seedRows(st.ZT02.id, cur, [{ code: e.k1, employee_name: 'MBI 提早甲', position: '主任' }]);
    // ZT03 新開門市：n1 本月 6 號入職、n2 只在主檔
    await seedMaster(e.n1, 'MBI 新店入職', st.ZT03.id);
    await seedMaster(e.n2, 'MBI 新店主檔', st.ZT03.id);
    await hist(e.n1, 'ZT03', 'onboarding', day(6), { new: 'active' });
    // ZT04 搬遷自 ZT05
    await seedRows(st.ZT05.id, prev, [{ code: e.r1, employee_name: 'MBI 搬遷者' }]);
    await adminDb().from('stores').update({ source_store_id: st.ZT05.id }).eq('id', st.ZT04.id);
  });
  test.afterAll(async () => {
    await adminDb().from('stores').update({ source_store_id: origSource }).eq('id', st?.ZT04.id).then(() => undefined, () => undefined);
    if (guarded) {
      await purgeWholeMonths([prev, cur]).catch((err) => console.error('整月清除失敗', err));
    }
    await purgeBulk(codes, st ? ids() : []).catch(() => undefined);
    const left = await teardownUsers();
    for (const a of [hq, sm, viewer, hqOff, admin]) await a?.dispose();
    expect(left, '清除臨時帳號與角色').toEqual([]);
  });

  test('1. 總部預覽、執行並查看紀錄（含新開門市、搬遷門市、跨月調店、補漏）', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      if (SHOTS && !mobile) await page.setViewportSize({ width: 1920, height: 1080 });
      await openMonthly(page);
      await expect(page.getByTestId('monthly-init-all'), '彈窗預設不開').toHaveCount(0);
      await shot(page, '00-頁首按鈕');
      await page.getByTestId('open-init-all').click();
      const block = page.getByTestId('monthly-init-all');
      await expect(block).toBeVisible();
      await shot(page, '00b-彈窗開啟');
      await expect(block.getByRole('button', { name: '預覽初始化', exact: true })).toBeVisible();
      await expect(block.getByRole('button', { name: '全門市依異動重算', exact: true })).toBeVisible();
      await block.getByLabel('初始化年月').fill(cur);
      // 預覽
      await block.getByTestId('init-all-preview').click();
      const result = page.getByTestId('init-all-result');
      await expect(result).toContainText('預覽，沒有寫入任何資料', { timeout: 90_000 });
      const row = (code: keyof typeof STORE_ROW) => result.locator('tr[data-class]', { hasText: STORE_ROW[code] });
      await expect(row('ZT01')).toHaveAttribute('data-class', 'create');
      await expect(row('ZT01')).toContainText('新建名單');
      await expect(row('ZT01')).toContainText('依未確認的上月資料');
      await expect(row('ZT02')).toHaveAttribute('data-class', 'fill');
      await expect(row('ZT02')).toContainText('補漏掉的人');
      await expect(row('ZT03')).toHaveAttribute('data-class', 'manual');
      await expect(row('ZT03')).toContainText('需人工處理');
      await expect(row('ZT04')).toContainText('原店上月名單（搬遷）');
      await shot(page, '01-預覽結果');
      expect(await rowsOfStore(st.ZT01.id, cur), '預覽不能寫入名單').toHaveLength(0);
      expect(await runsOf(cur), '預覽不留紀錄').toHaveLength(0);
      // 執行
      await block.getByTestId('init-all-run').click();
      const dialog = page.getByRole('dialog', { name: '執行全門市初始化' });
      await expect(dialog).toContainText(`即將處理 ${cur}`);
      await dialog.getByRole('button', { name: '確認執行' }).click();
      await expect(result).toContainText('已執行', { timeout: 120_000 });
      await expect(row('ZT01')).toContainText('新建名單');
      await shot(page, '02-執行結果');
      // 歷史紀錄
      const hist1 = page.getByTestId('init-runs').locator('tbody tr', { hasText: cur }).first();
      await expect(hist1).toContainText('全門市初始化', { timeout: 30_000 });
      await expect(hist1).toContainText('新建');
      await hist1.getByRole('button', { name: '查看逐店結果' }).click();
      const detail = page.getByRole('dialog', { name: `全門市初始化：${cur}` });
      await expect(detail).toContainText('ZT01');
      await expect(detail).toContainText('ZT03');
      await shot(page, '03-歷史紀錄逐店結果');
      // ESC 一次關一層：先關逐店結果，再關全門市初始化彈窗
      await page.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      await expect(block).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('monthly-init-all'), 'ESC 關閉彈窗').toHaveCount(0);
      await page.getByTestId('open-init-all').click();
      await expect(page.getByTestId('init-runs')).toContainText('全門市初始化');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '頁面層級水平溢出').toBeLessThanOrEqual(1);
    } finally {
      await ctx.close();
    }
    expect(errors.filter((m) => !/favicon|Failed to load resource/.test(m))).toEqual([]);

    const d = dimOf(cur);
    // 資料層結果
    const z1 = await rowsOfStore(st.ZT01.id, cur);
    expect(z1.map((r) => r.employee_code).sort()).toEqual([e.j1, e.j2, e.j3].sort());
    expect(z1.find((r) => r.employee_code === e.j1)).toMatchObject({ position: '店長', status: 'draft', monthly_status: 'full_month' });
    // 跨月調店：原店 ZT01 調出（10 號前的天數）、新店 ZT02 調入（10 號起）
    expect(z1.find((r) => r.employee_code === e.j3)).toMatchObject({ monthly_status: 'transferred_out', work_days: 9, partial_month_reason: '調出店' });
    const z2 = await rowsOfStore(st.ZT02.id, cur);
    expect(z2.map((r) => r.employee_code).sort()).toEqual([e.j3, e.k1, e.k2].sort());
    expect(z2.find((r) => r.employee_code === e.j3)).toMatchObject({ monthly_status: 'transferred_in', work_days: d - 9, partial_month_reason: '調入店' });
    // 補漏：提早建立的 k1（店長手改的職位）原封不動，漏掉的 k2 補上
    expect(z2.find((r) => r.employee_code === e.k1)).toMatchObject({ position: '主任', status: 'draft' });
    expect(z2.find((r) => r.employee_code === e.k2)).toMatchObject({ status: 'draft', monthly_status: 'full_month' });
    // 新開門市：只有異動建的列，主檔的人列需人工
    const z3 = await rowsOfStore(st.ZT03.id, cur);
    expect(z3.map((r) => r.employee_code)).toEqual([e.n1]);
    expect(z3[0]).toMatchObject({ monthly_status: 'new_hire', work_days: d - 5 });
    const run = (await runsOf(cur, 'init'))[0];
    expect(run).toMatchObject({ actor: users.hq.id, trigger: 'manual', dry_run: false });
    const s3 = (run.result.stores as any[]).find((s) => s.store_id === st.ZT03.id);
    expect(s3).toMatchObject({ class: 'manual' });
    expect((s3.manual as any[]).map((x) => x.code)).toEqual([e.n2]);
    // 搬遷門市：ZT04 用 ZT05 的上月名單
    const z4 = await rowsOfStore(st.ZT04.id, cur);
    expect(z4.map((r) => r.employee_code)).toEqual([e.r1]);
    expect((run.result.stores as any[]).find((s) => s.store_id === st.ZT04.id)).toMatchObject({ class: 'create', source: 'source_store', source_store_id: st.ZT05.id });
  });

  test('2. 店長初始化被擋，但仍可依異動重算、編輯、送審', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    // 店長自己按初始化：單店初始化只留給管理員
    const init = await call(sm, 'initialize', { store: st.ZT01.id });
    expect(init.status).toBe(403);
    expect(init.body.error || init.body.message || JSON.stringify(init.body)).toContain('每月名單改由總部統一初始化');
    // 本月登記漏掉的離職（按完初始化才發現）
    await hist(e.j2, 'ZT01', 'resignation', `${cur}-20`);
    const { ctx, page } = await pageForUser(browser, await sm.storageState(), testInfo);
    try {
      await openMonthly(page);
      await expect(page.getByTestId('open-init-all'), '店長看不到全門市初始化按鈕').toHaveCount(0);
      await query(page, cur);
      await expect(page.getByTestId('monthly-init-note')).toHaveText('每月名單由總部於次月 1 號統一建立。');
      await expect(page.getByRole('button', { name: /初始化本月人員/ })).toHaveCount(0);
      await expect(page.locator(`tr[data-staff="${e.j1}"]`)).toBeVisible();
      await shot(page, '04-店長畫面');
      // 依異動重算（畫面）
      await page.getByTestId('monthly-recompute').click();
      const dlg = page.getByRole('dialog', { name: '依異動重算' });
      await dlg.getByRole('button', { name: '確認執行' }).click();
      await expect(dlg).toHaveCount(0, { timeout: 60_000 });
      await expect.poll(async () => (await rowOf(st.ZT01.id, cur, e.j2))?.monthly_status, { timeout: 30_000 }).toBe('resigned');
      expect(await rowOf(st.ZT01.id, cur, e.j2)).toMatchObject({ work_days: 20, partial_month_reason: '離職' });
      expect(await logCount(st.ZT01.id, cur, { field: 'monthly_status' })).toBeGreaterThanOrEqual(1);
      await shot(page, '05-店長依異動重算後');
    } finally {
      await ctx.close();
    }
    // 編輯：店長改自己人的備註與職位
    const month = await readMonth(sm, st.ZT01.id, cur);
    expect(month.status).toBe(200);
    expect(month.body.canInitAll).toBe(false);
    expect(month.body.canEdit && month.body.canSubmit).toBe(true);
    const rec = (month.body.records as any[]).find((r) => r.employee_code === e.j1);
    await saveRow(sm, st.ZT01.id, cur, rec, { notes: '店長補充說明' });
    expect(await rowOf(st.ZT01.id, cur, e.j1)).toMatchObject({ notes: '店長補充說明' });
    // 送審
    const sub = await call(sm, 'submit', { store: st.ZT01.id, skipChecks: true });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect((await rowsOfStore(st.ZT01.id, cur)).every((r) => r.status === 'submitted')).toBe(true);
    // 送審後：依異動重算被擋（只限草稿）
    const re = await call(sm, 'recompute', { store: st.ZT01.id });
    expect(re.status).toBe(409);
  });

  test('3. 總部補漏：已送審的店只列差異不動，其他店補漏掉的人', async () => {
    // 送審後才發現又漏了人：ZT01（已送審）和 ZT02（草稿）各一位本月新進
    await hist(e.late, 'ZT01', 'onboarding', `${cur}-05`, { new: 'active' });
    await hist(e.late2, 'ZT02', 'onboarding', `${cur}-08`, { new: 'active' });
    const before = await rowsOfStore(st.ZT01.id, cur);
    const z2Before = Object.fromEntries((await rowsOfStore(st.ZT02.id, cur)).map((r) => [r.employee_code, r]));
    const prevew = await call(hq, 'init_all_preview');
    expect(prevew.status, JSON.stringify(prevew.body)).toBe(200);
    expect(prevew.body.result.dry_run).toBe(true);
    const run = await call(hq, 'init_all_run');
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    const stores = run.body.result.stores as any[];
    const s1 = stores.find((s) => s.store_id === st.ZT01.id);
    expect(s1).toMatchObject({ class: 'skip_locked', skip_reason: '本月名單已送審或已確認', created: 0, filled: 0 });
    expect((s1.missing as any[]).map((x) => x.code)).toContain(e.late); // 差異報表：沒補上的人
    expect(await rowsOfStore(st.ZT01.id, cur)).toEqual(before); // 已送審的店一個欄位都沒動
    const s2 = stores.find((s) => s.store_id === st.ZT02.id);
    expect(s2).toMatchObject({ class: 'fill', copied: 0, filled: 1 });
    const z2 = await rowsOfStore(st.ZT02.id, cur);
    expect(z2.find((r) => r.employee_code === e.late2)).toMatchObject({ monthly_status: 'new_hire', status: 'draft' });
    for (const code of [e.k1, e.k2, e.j3]) expect(z2.find((r) => r.employee_code === code)).toEqual(z2Before[code]); // 既有列不動
    // 紀錄：預覽不留、兩次正式執行各一筆
    const runs = await call(hq, 'init_runs');
    expect(runs.status).toBe(200);
    const mine = (runs.body.runs as any[]).filter((r) => r.year_month === cur && r.mode === 'init');
    expect(mine).toHaveLength(2);
    expect(mine.every((r) => r.dry_run === false && r.actor_name)).toBe(true);
    const detail = await call(hq, 'init_runs', { id: run.body.result.run_id });
    expect(detail.body.runs[0].result.stores.length).toBeGreaterThan(0);
    // 全門市依異動重算：ZT01 已送審 → 只記需重新確認；ZT02 草稿重算；預覽不寫入
    const rcPrev = await call(hq, 'recompute_all_preview');
    expect(rcPrev.status, JSON.stringify(rcPrev.body)).toBe(200);
    expect(rcPrev.body.result).toMatchObject({ mode: 'recompute', dry_run: true });
    const rcRun = await call(hq, 'recompute_all_run');
    expect(rcRun.status, JSON.stringify(rcRun.body)).toBe(200);
    const byCode = (c: string) => (rcRun.body.result.stores as any[]).find((s) => s.store_code === c);
    expect(byCode('ZT01')).toMatchObject({ class: 'recomputed_locked', locked: true });
    expect(byCode('ZT02')).toMatchObject({ class: 'recomputed', locked: false });
    expect(await rowsOfStore(st.ZT01.id, cur)).toEqual(before);
  });

  test('4. 無權限者看不到區塊、API 全部 403；角色停用不影響權限（正式區語意）', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    for (const [who, api] of [['店長', sm], ['只能看自己的人', viewer]] as const) {
      for (const action of ['init_all_preview', 'init_all_run', 'recompute_all_preview', 'recompute_all_run', 'init_runs']) {
        const r = await call(api, action);
        expect(r.status, `${who} ${action}`).toBe(403);
      }
    }
    expect(await rowsOfStore(st.ZT02.id, cur)).toHaveLength(4); // 被擋的請求沒有動到資料
    expect((await runsOf(cur)).length).toBe(3); // 步驟 1 與 3 的三次正式執行（2 次初始化、1 次重算）
    // 沒登入也不行
    const anon = await pwRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN, ...BYPASS_HEADERS } });
    try {
      const r = await anon.post('/api/workspace/monthly', { data: { action: 'init_all_run', month: cur } });
      expect([401, 403]).toContain(r.status());
    } finally {
      await anon.dispose();
    }
    // 畫面：只能看自己的人
    const { ctx, page } = await pageForUser(browser, await viewer.storageState(), testInfo);
    try {
      await openMonthly(page);
      await expect(page.getByTestId('open-init-all')).toHaveCount(0);
      await shot(page, '06-無權限者畫面');
    } finally {
      await ctx.close();
    }
    // GET 回報權限旗標
    expect((await readMonth(sm, st.ZT01.id, cur)).body.canInitAll).toBe(false);
    // 總部帳號沒有被指派 ZT01，帶 store 查看會被「門市範圍」擋下（DEV 門市 RLS），所以不帶門市看旗標。
    const hqView = await hq.get('/api/workspace/monthly', { params: { month: cur } });
    expect(hqView.status()).toBe(200);
    expect((await hqView.json()).canInitAll).toBe(true);
    // 角色本身 is_active=false：正式區 has_permission 不檢查，所以仍有權限
    const off = await call(hqOff, 'init_all_preview');
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect((await call(hqOff, 'init_runs')).status).toBe(200);
    // 時間檢查在 API 也生效：現在這個月份（次月 1 號還沒到）被擋，且沒留下任何資料
    const nowMonth = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
    const early = await call(hq, 'init_all_run', { month: nowMonth });
    expect(early.status).toBe(409);
    expect(JSON.stringify(early.body)).toContain('次月 1 號');
    expect(await runsOf(nowMonth)).toHaveLength(0);
    // 月份格式
    expect((await call(hq, 'init_all_preview', { month: 'abc' })).status).toBe(400);
  });

  test('5. 店長送審後總部確認；確認後再初始化仍跳過，店長仍不能初始化', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    // 確認走單店動作：總部帳號沒被指派該門市（DEV 門市 RLS 只放行指派門市），用管理員帳號代表總部審核者。
    const conf = await call(admin, 'confirm', { store: st.ZT01.id });
    expect(conf.status, JSON.stringify(conf.body)).toBe(200);
    expect((await rowsOfStore(st.ZT01.id, cur)).every((r) => r.status === 'confirmed')).toBe(true);
    expect((await readMonth(admin, st.ZT01.id, cur)).body.storeStatus).toBe('confirmed');
    const again = await call(hq, 'init_all_run');
    expect(again.status).toBe(200);
    expect((again.body.result.stores as any[]).find((s) => s.store_id === st.ZT01.id)).toMatchObject({ class: 'skip_locked', created: 0, filled: 0 });
    expect(await rowOf(st.ZT01.id, cur, e.late)).toBeUndefined();
    // 店長：確認後不能編輯、不能送審、不能初始化
    const month = await readMonth(sm, st.ZT01.id, cur);
    const rec = (month.body.records as any[]).find((r) => r.employee_code === e.j1);
    const edit = await sm.post('/api/workspace/monthly', { data: { action: 'save', store: st.ZT01.id, month: cur, id: rec.id, version: rec.updated_at, updates: { notes: '確認後想改' } } });
    expect([400, 409]).toContain(edit.status());
    expect((await call(sm, 'initialize', { store: st.ZT01.id })).status).toBe(403);
    // 總部畫面看得到全部歷史紀錄，店長畫面顯示已確認
    const { ctx, page } = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      await openMonthly(page);
      await page.getByTestId('open-init-all').click();
      const rows = page.getByTestId('init-runs').locator('tbody tr', { hasText: cur });
      await expect(rows).toHaveCount(4, { timeout: 30_000 }); // 3 次初始化＋1 次依異動重算
      await expect(page.getByTestId('init-runs')).toContainText('全門市依異動重算');
      await shot(page, '07-歷史紀錄');
    } finally {
      await ctx.close();
    }
    // 還原：確認過的月份由整月清除處理（afterAll）；這裡只確認 ZT01 的人數未被改
    expect(await rowsOfStore(st.ZT01.id, cur)).toHaveLength(3);
  });
});
