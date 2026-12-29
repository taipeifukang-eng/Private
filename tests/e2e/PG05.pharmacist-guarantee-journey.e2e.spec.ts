import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { expect, request as playwrightRequest, test, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import XLSX from 'xlsx';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { noPageOverflow, openFromMenu, pageForUser } from '../support/g01-ui';
import { adminDb, adminUserId, pgCode, pgPurge, pgRows, pgStores, type PgStore } from '../support/pg-fixtures';

// PG05 藥師服務保證金（多角色劇本，走畫面）：
//   edit 新簽一年／兩年／破例 → confirm 確認 → 匯出開檔核對 → admin 解鎖再確認
//   → 調動、離職、留停、免退、補發扣回 → 結案、退款三階段、公司改約 → 再確認兩個月；假 Excel 匯入；權限。
// 資料：員編 ZTTPG 假資料、DEV 測試門市 ZT01（暫填台北市）／ZT02（暫填高雄市），測完還原；本模組資料整組清空。
// 月份固定用 2026-09～11（要是已結束的服務月份）。
const EMAIL_PREFIX = 'pg05-test-';
const BASE = '/api/workspace/pharmacist-guarantee';
const PAGE_TITLE = '藥師管理';
const PEOPLE = [1, 2, 3, 4, 5];
const name = (n: number) => `測試藥師${n}`;
const ROLES = ['view', 'edit', 'confirm', 'admin'] as const;
type Role = (typeof ROLES)[number];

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
async function login(key: Role): Promise<APIRequestContext> {
  const db = adminDb();
  const email = `${EMAIL_PREFIX}${key}@example.test`;
  const password = `${randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `PG05 ${key}` } });
  if (created.error) throw new Error(`建立帳號失敗：${created.error.message}`);
  const id = created.data.user.id;
  await db.from('profiles').update({ role: 'member' }).eq('id', id);
  const role = await db.from('roles').select('id').eq('code', `vue_workspace_pg_${key}`).single();
  if (role.error) throw new Error(`DEV 缺少角色 vue_workspace_pg_${key}：${role.error.message}`);
  const ur = await db.from('user_roles').insert({ user_id: id, role_id: role.data.id, is_active: true });
  if (ur.error) throw new Error(`指派角色失敗：${ur.error.message}`);
  const ctx = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
  const res = await ctx.post('/api/workspace/login', { data: { email, password } });
  if (!res.ok()) throw new Error(`登入失敗（HTTP ${res.status()}）`);
  return ctx;
}
async function cleanupPeople() {
  const db = adminDb();
  for (const t of ['employee_movement_history', 'store_employees']) {
    const r = await db.from(t).delete().like('employee_code', 'ZTTPG%');
    if (r.error) throw new Error(`清除 ${t} 失敗：${r.error.message}`);
  }
}
async function addPharmacist(n: number, store: PgStore) {
  const r = await adminDb().from('store_employees').insert({
    employee_code: pgCode(n), employee_name: name(n), store_id: store.id, employment_type: 'full_time', is_pharmacist: true, is_active: true, position: '藥師',
  });
  if (r.error) throw new Error(`建立測試藥師失敗：${r.error.message}`);
}
async function addMovement(n: number, store: PgStore, type: string, date: string, extra: Record<string, unknown> = {}) {
  const r = await adminDb().from('employee_movement_history').insert({
    employee_code: pgCode(n), employee_name: name(n), store_id: store.id, movement_type: type, movement_date: date, created_by: adminUserId(), ...extra,
  });
  if (r.error) throw new Error(`寫入人員異動失敗：${r.error.message}`);
}

/** 與舊表版面相同的假資料：兩人正常、一人續約後歸零（離職日未知）、一人離職缺解約紀錄。 */
function importFile(): Buffer {
  const months = Array.from({ length: 19 }, (_, i) => {
    const n = 2025 * 12 + 4 + i;
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
  });
  const serial = (d: string) => Date.parse(d) / 86400_000 + 25569;
  const header = [
    ['員工資訊', '', '', '', '', '', ...months.map((m, i) => (i === 0 || m.endsWith('-01') ? `${m.slice(0, 4)}年` : ''))],
    ['部門', '員工工號', '姓名', '到職日', '起始簽約紀錄', '離職日', ...months.map((m) => `${Number(m.slice(5))}月`)],
  ];
  const row = (n: number, period: string, amounts: (number | string)[], leave?: string) =>
    ['901甲北', pgCode(n), `假名${n}`, serial('2024-01-01'), period, leave ? serial(leave) : '', ...months.map((_, i) => amounts[i] ?? '')];
  const sheet = (rows: unknown[][]) => XLSX.utils.aoa_to_sheet([...header, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet([]), '1年');
  XLSX.utils.book_append_sheet(wb, sheet([
    row(101, '202505-202704', months.map(() => 7000)),
    row(102, '202505-202704', months.map(() => 4000)),
    row(103, '202505-202704', months.map((m) => (m === '2026-11' ? 0 : 7000))),
  ]), '2年');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['追款確認清單'], ['員工工號', '姓名', '部門', '到職日', '離職日', '應退還簽約金額', '返還確認']]), '解約紀錄');
  XLSX.utils.book_append_sheet(wb, sheet([row(104, '202608-202707', months.map((m) => (m === '2026-08' ? 5000 : '')), '2026-09-30')]), '離職轉約異動清單');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

// ---- 畫面操作 ----
type Session = { page: Page; errors: string[]; close: () => Promise<void> };
async function openAs(browser: any, api: APIRequestContext, testInfo: TestInfo): Promise<Session> {
  const { ctx, page, errors } = await pageForUser(browser, await api.storageState(), testInfo);
  // 桌機專案用 1920×1080；手機專案維持 390 寬
  if (testInfo.project.name.startsWith('desktop')) await page.setViewportSize({ width: 1920, height: 1080 });
  page.setDefaultTimeout(30_000);
  return { page, errors, close: () => ctx.close() };
}
const panel = (page: Page) => page.locator('.pg-panel');
async function openGuarantee(page: Page) {
  await openFromMenu(page, PAGE_TITLE);
  const tab = page.locator('[data-guarantee-tab]');
  await tab.click();
  await expect(panel(page).locator('[data-subtab="month"]')).toBeVisible();
}
async function noOverflow(page: Page, what: string) {
  expect(await noPageOverflow(page), `${what} 不應讓整頁橫向捲動`).toBe(true);
}
async function sub(page: Page, key: string) {
  await panel(page).locator(`[data-subtab="${key}"]`).click();
  await expect(panel(page).locator(`[data-subtab="${key}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect(panel(page).getByText('載入中…')).toHaveCount(0);
  await noOverflow(page, `子分頁 ${key}`);
}
/** 重新整理整頁再進分頁（拿其他角色或後台剛寫入的資料） */
async function reopen(page: Page) {
  await page.goto('about:blank');
  await openGuarantee(page);
}
const dialog = (page: Page, title: string | RegExp) => page.getByRole('dialog', { name: title });
async function fillApproval(scope: Locator, legend: string, reason: string) {
  const box = scope.locator('[data-approval]').filter({ has: scope.page().locator('legend', { hasText: legend }) });
  await box.locator('[data-approver]').fill('測試經理');
  await box.locator('[data-approved-on]').fill('2026-10-01');
  await box.locator('[data-reason]').fill(reason);
}

async function sign(page: Page, n: number, term: 1 | 2, signDate: string, exception = false) {
  await panel(page).locator('[data-new-contract]').click();
  const dlg = dialog(page, '新增合約');
  await dlg.locator('[data-employee-q]').fill(pgCode(n));
  await dlg.getByRole('button', { name: '搜尋' }).click();
  await dlg.locator('[data-employee]').filter({ hasText: pgCode(n) }).click();
  await dlg.locator('[data-term]').selectOption({ label: `${term} 年` });
  await dlg.locator('[data-sign-date]').fill(signDate);
  if (exception) {
    await dlg.locator('[data-exception]').check();
    await fillApproval(dlg, '破例起算同意', '破例測試');
  }
  await expect(dlg.locator('[data-quote]')).toContainText('起算月：2026-09');
  await noOverflow(page, '新增合約對話框');
  await dlg.locator('[data-submit]').click();
  await expect(dlg).toHaveCount(0);
  await expect(panel(page).locator('tbody tr').filter({ hasText: pgCode(n) })).toHaveCount(1);
}

async function goMonth(page: Page, month: string) {
  await sub(page, 'month');
  await panel(page).locator('[data-month]').fill(month);
  await expect(panel(page).locator('[data-heading]')).toContainText(`${Number(month.slice(5))} 月份`);
  await expect(panel(page).getByText('載入中…')).toHaveCount(0);
}
async function expectTotals(page: Page, people: number, total: string) {
  await expect(panel(page).locator('[data-people]')).toHaveText(String(people));
  await expect(panel(page).locator('[data-total]')).toHaveText(total);
}
const monthRow = (page: Page, n: number) => panel(page).locator('[data-pg-month] tbody tr').filter({ hasText: name(n) }).first();
async function confirmMonth(page: Page, month: string, people: number, total: string) {
  await goMonth(page, month);
  await expectTotals(page, people, total);
  await panel(page).locator('[data-confirm]').click();
  const dlg = dialog(page, '確認本月名單');
  await expect(dlg.locator('[data-confirm-text]')).toContainText(`共 ${people} 人，總額 ${total} 元`);
  await dlg.locator('[data-submit]').click();
  await expect(dlg).toHaveCount(0);
  await goMonth(page, month);
  await expect(panel(page).locator('[data-state]')).toHaveText('已確認鎖定');
}
/** 按匯出、開檔，回傳儲存格（含型別）。 */
async function exportMonth(page: Page, month: string) {
  await goMonth(page, month);
  const [download] = await Promise.all([page.waitForEvent('download'), panel(page).locator('[data-export]').click()]);
  expect(download.suggestedFilename()).toBe(`藥師服務年限保證金_${month}.xlsx`);
  const wb = XLSX.read(fs.readFileSync(await download.path()), { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return { ws, rows: XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, raw: true, defval: '' }) };
}
const HEADER = ['門市代號', '月份', '員編', '姓名', '藥師服務年限保證金', '備註'];

async function addAdjustment(page: Page, n: number, kind: string, pay: string, target: string, amount: number, reason: string) {
  await goMonth(page, pay);
  await panel(page).locator('[data-add-adjust]').click();
  const dlg = dialog(page, '新增補發扣回');
  const value = await dlg.locator('[data-contract] option').filter({ hasText: pgCode(n) }).first().getAttribute('value');
  await dlg.locator('[data-contract]').selectOption(value!);
  await dlg.locator('[data-kind]').selectOption({ label: kind });
  await dlg.locator('[data-pay-month]').fill(pay);
  await dlg.locator('[data-target-month]').fill(target);
  await dlg.locator('[data-amount]').fill(String(amount));
  await dlg.locator('[data-reason]').fill(reason);
  await dlg.locator('[data-submit]').click();
  await expect(dlg).toHaveCount(0);
  await expect(panel(page).locator('[data-pg-month]')).toContainText(reason);
}

test.describe('PG05 藥師服務保證金（多角色劇本）', () => {
  test.describe.configure({ mode: 'serial', timeout: 420_000 });
  let A: PgStore, B: PgStore;
  const api = {} as Record<Role, APIRequestContext>;
  let adminApi: APIRequestContext, deniedApi: APIRequestContext;
  let addresses: { id: string; address: string | null }[] = [];

  test.beforeAll(async () => {
    ({ a: A, b: B } = await pgStores());
    await cleanupUsers();
    await pgPurge();
    await cleanupPeople();
    addresses = (await adminDb().from('stores').select('id,address').in('id', [A.id, B.id])).data || [];
    await adminDb().from('stores').update({ address: '臺北市測試路 1 號' }).eq('id', A.id);
    await adminDb().from('stores').update({ address: '高雄市測試路 2 號' }).eq('id', B.id);
    for (const n of PEOPLE) await addPharmacist(n, A);
    for (const role of ROLES) api[role] = await login(role);
    adminApi = await apiAs('admin');
    deniedApi = await apiAs('denied');
  });
  test.afterAll(async () => {
    await Promise.all([...Object.values(api), adminApi, deniedApi].map((c) => c?.dispose()));
    await pgPurge().catch(() => undefined);
    await cleanupPeople().catch(() => undefined);
    for (const s of addresses) await adminDb().from('stores').update({ address: s.address }).eq('id', s.id);
    await cleanupUsers().catch(() => undefined);
  });

  test('接力：簽約、確認匯出解鎖、調動離職留停免退補扣、結案退款改約', async ({ browser }, testInfo) => {
    const edit = await openAs(browser, api.edit, testInfo);
    const confirmer = await openAs(browser, api.confirm, testInfo);
    const admin = await openAs(browser, api.admin, testInfo);
    const E = edit.page;
    const C = confirmer.page;
    try {
      await test.step('1a edit 新簽：兩年、一年、破例', async () => {
        await openGuarantee(E);
        await expect(panel(E).locator('[data-subtab="import"]')).toHaveCount(0);
        await noOverflow(E, '每月名單');
        await sub(E, 'contracts');
        await sign(E, 1, 2, '2026-09-01');
        await sign(E, 2, 1, '2026-09-01');
        await sign(E, 3, 2, '2026-09-15', true);
        await sign(E, 4, 2, '2026-09-01');
        await sign(E, 5, 1, '2026-09-01');
        await sub(E, 'month');
        await expect(panel(E).locator('[data-confirm]')).toHaveCount(0);
      });

      await test.step('1b confirm 確認 9 月、匯出開檔', async () => {
        await openGuarantee(C);
        await sub(C, 'contracts');
        await expect(panel(C).locator('[data-new-contract]')).toHaveCount(0);
        await confirmMonth(C, '2026-09', 5, '31,000');
        const x = await exportMonth(C, '2026-09');
        expect(x.rows).toEqual([HEADER, ...[[1, 7000], [2, 5000], [3, 7000], [4, 7000], [5, 5000]].map(([n, amount]) => ['ZT01', '2026-09', pgCode(n), name(n), amount, ''])]);
        // 門市代號、月份、員編是文字，金額是數字
        expect(['A2', 'B2', 'C2', 'E2'].map((a) => x.ws[a].t)).toEqual(['s', 's', 's', 'n']);
        await expect(panel(C).locator('[data-unlock]')).toHaveCount(0);
      });

      await test.step('1c admin 解除鎖定後再確認', async () => {
        await openGuarantee(admin.page);
        await goMonth(admin.page, '2026-09');
        await panel(admin.page).locator('[data-unlock]').click();
        const dlg = dialog(admin.page, '解除鎖定');
        await expect(dlg.locator('[data-submit]')).toBeDisabled();
        await dlg.locator('[data-reason]').fill('PG05 解鎖測試');
        await dlg.locator('[data-submit]').click();
        await expect(dlg).toHaveCount(0);
        await goMonth(admin.page, '2026-09');
        await expect(panel(admin.page).locator('[data-state]')).toHaveText('草稿（尚未確認）');
        await expect(panel(admin.page).locator('[data-export]')).toBeDisabled();
        await reopen(C);
        await confirmMonth(C, '2026-09', 5, '31,000');
        expect(await pgRows('runs')).toHaveLength(1);
      });

      await test.step('2-4 登錄調動、離職、留停：停發、待處理擋住確認', async () => {
        await addMovement(1, B, 'store_transfer', '2026-10-01', { old_value: A.name, new_value: B.name });
        const moved = await adminDb().from('store_employees').update({ store_id: B.id }).eq('employee_code', pgCode(1));
        expect(moved.error).toBeNull();
        await addMovement(2, A, 'resignation', '2026-10-15');
        await addMovement(3, A, 'leave_without_pay', '2026-10-05');
        await addMovement(3, A, 'return_to_work', '2026-11-01');

        await reopen(C);
        await goMonth(C, '2026-10');
        await expect(panel(C).locator('[data-blockers]')).toContainText(name(1));
        await expect(panel(C).locator('[data-confirm]')).toBeDisabled();
        // 調動當月照舊約發（不暫停），但待處理沒做完仍不能確認
        await expect(monthRow(C, 1)).toContainText('調動當月照舊約發');
        await expect(monthRow(C, 1)).toContainText('7,000');
        await expect(monthRow(C, 1)).not.toContainText('跨區暫停');
        // 次月起暫停
        await goMonth(C, '2026-11');
        await expect(monthRow(C, 1)).toContainText('跨區暫停');
        await goMonth(C, '2026-10');
        await expect(monthRow(C, 2)).toHaveCount(0);
        await expect(monthRow(C, 3)).toContainText('留停不發');
        await expect(panel(C).locator('[data-badge]')).toHaveText('2');
        await sub(C, 'pending');
        await expect(panel(C).locator('[data-action="converted"]')).toHaveCount(0);
      });

      await test.step('2 離職結案與退款三階段', async () => {
        await reopen(E);
        await sub(E, 'pending');
        await panel(E).locator('tbody tr').filter({ hasText: name(2) }).locator('[data-action="resigned"]').click();
        const end = dialog(E, /終止合約/);
        await expect(end.locator('[data-end-date]')).toHaveValue('2026-10-15');
        await end.locator('[data-preview]').click();
        await expect(end.locator('[data-refund]')).toContainText('應退款 5,000 元');
        await noOverflow(E, '終止對話框');
        await end.locator('[data-submit]').click();
        await expect(end).toHaveCount(0);

        await sub(E, 'refunds');
        const row = panel(E).locator('tbody tr').filter({ hasText: name(2) });
        await expect(row).toContainText('待確認');
        await row.locator('[data-step="confirmed"]').click();
        await dialog(E, /確認退款/).locator('[data-submit]').click();
        await expect(row.locator('[data-step="collected"]')).toBeVisible();
        await row.locator('[data-step="collected"]').click();
        await dialog(E, /已收回/).locator('[data-submit]').click();
        await expect(row.locator('td').nth(5)).toContainText('已收回');
        expect((await pgRows('refunds'))[0]).toMatchObject({ amount: 5000, status: 'collected' });
      });

      await test.step('3 公司同意改約（南區新金額）', async () => {
        await sub(E, 'pending');
        await panel(E).locator('tbody tr').filter({ hasText: name(1) }).locator('[data-action="converted"]').click();
        const end = dialog(E, /終止合約/);
        await end.locator('[data-end-date]').fill('2026-10-01');
        await end.locator('[data-new-term]').selectOption({ label: '2 年' });
        await fillApproval(end, '改約同意', '公司同意調區改約');
        await end.locator('[data-preview]').click();
        await expect(end.locator('[data-refund]')).toContainText('不用退款');
        await expect(end.locator('[data-preview-result]')).toContainText('4,000');
        await end.locator('[data-submit]').click();
        await expect(end).toHaveCount(0);
        await expect(panel(E).locator('tbody tr').filter({ hasText: name(1) })).toHaveCount(0);
      });

      await test.step('6 違約終止免退', async () => {
        await sub(E, 'contracts');
        await panel(E).locator('tbody tr').filter({ hasText: name(5) }).locator('[data-view]').click();
        const detail = dialog(E, '合約明細');
        await detail.locator('[data-end]').click();
        const end = dialog(E, /終止合約/);
        await end.locator('[data-end-type]').selectOption('breach');
        await end.locator('[data-end-date]').fill('2026-10-20');
        await end.locator('[data-waive]').check();
        await fillApproval(end, '免退同意', '經理同意免退');
        await end.locator('[data-preview]').click();
        await expect(end.locator('[data-refund]')).toContainText('經理同意免退');
        await end.locator('[data-submit]').click();
        await expect(end).toHaveCount(0);
        await expect(detail.locator('[data-status]')).toContainText('已結束');
        await detail.locator('[data-close]').click();
        await sub(E, 'refunds');
        await expect(panel(E).locator('tbody tr').filter({ hasText: name(5) })).toContainText('免退');
      });

      await test.step('5 補發後確認 10 月、匯出', async () => {
        await addAdjustment(E, 4, '補發', '2026-10', '2026-09', 1000, '九月短發');
        await reopen(C);
        await confirmMonth(C, '2026-10', 2, '12,000');
        await expect(monthRow(C, 4)).toContainText('8,000');
        const x = await exportMonth(C, '2026-10');
        expect(x.rows).toEqual([
          HEADER,
          ['ZT01', '2026-10', pgCode(4), name(4), 8000, '補發 2026-09 1,000（九月短發）'],
          ['ZT02', '2026-10', pgCode(1), name(1), 4000, ''],
        ]);
      });

      await test.step('4 留停順延；5 扣回後確認 11 月', async () => {
        await reopen(E);
        await sub(E, 'contracts');
        await panel(E).locator('tbody tr').filter({ hasText: name(3) }).locator('[data-view]').click();
        const detail = dialog(E, '合約明細');
        await expect(detail).toContainText('留停順延：2026-10');
        await expect(detail).toContainText('2026-09～2028-09');
        await noOverflow(E, '合約明細');
        await detail.locator('[data-close]').click();
        await addAdjustment(E, 4, '扣回', '2026-11', '2026-09', 500, '多發扣回');
        await reopen(C);
        await confirmMonth(C, '2026-11', 3, '17,500');
        const x = await exportMonth(C, '2026-11');
        expect(x.rows.slice(1).map((r) => [r[0], r[2], r[4]])).toEqual([['ZT01', pgCode(3), 7000], ['ZT01', pgCode(4), 6500], ['ZT02', pgCode(1), 4000]]);
        // 12 月還沒結束，不能確認
        await goMonth(C, '2026-12');
        await expect(panel(C).locator('[data-confirm]')).toBeDisabled();
        for (const key of ['contracts', 'pending', 'refunds', 'rates']) await sub(C, key);
      });

      expect(edit.errors, 'edit 頁面 console 錯誤').toEqual([]);
      expect(confirmer.errors, 'confirm 頁面 console 錯誤').toEqual([]);
      expect(admin.errors, 'admin 頁面 console 錯誤').toEqual([]);
    } finally {
      await Promise.all([edit.close(), confirmer.close(), admin.close()]);
    }
  });

  test('7 admin 匯入假 Excel：預覽、決定、寫入', async ({ browser }, testInfo) => {
    await pgPurge();
    for (const n of [101, 102]) await addPharmacist(n, A);
    await addMovement(102, B, 'store_transfer', '2027-01-05', { old_value: A.name, new_value: B.name });
    const s = await openAs(browser, api.admin, testInfo);
    const page = s.page;
    try {
      await openGuarantee(page);
      await sub(page, 'import');
      await panel(page).locator('[data-file]').setInputFiles({ name: 'fake.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: importFile() });
      await panel(page).locator('[data-preview]').click();
      await expect(panel(page).locator('[data-decision]')).toHaveCount(2);
      const changed = panel(page).locator('[data-import-stores]');
      await expect(changed.locator('tbody tr')).toHaveCount(2);
      for (const text of [pgCode(101), pgCode(102), '901甲北', A.code, `2027-01-05 調到 ${B.name}`]) await expect(changed).toContainText(text);
      await noOverflow(page, '匯入預覽');
      const resigned = panel(page).locator('[data-decision]').filter({ hasText: pgCode(104) });
      // 退款狀態沒有預設值：兩筆都要自己選
      await expect(panel(page).locator('[data-decision] select').first()).toHaveValue('');
      await expect(panel(page).locator('[data-commit]')).toBeDisabled();
      await expect(panel(page).locator('[data-missing-refund]')).toContainText(pgCode(104));
      await resigned.locator('select').selectOption('collected');
      await expect(panel(page).locator('[data-missing-refund]')).toContainText(pgCode(103));
      await panel(page).locator('[data-decision]').filter({ hasText: pgCode(103) }).locator('select').selectOption('pending');
      await expect(panel(page).locator('[data-missing-refund]')).toHaveCount(0);
      await expect(panel(page).locator('[data-commit]')).toBeDisabled();
      await panel(page).locator('[data-preview]').click();
      await expect(panel(page).locator('[data-commit]')).toBeEnabled();
      await panel(page).locator('[data-commit]').click();
      await dialog(page, '確認匯入舊資料').locator('[data-submit]').click();
      await expect(panel(page).getByRole('status').filter({ hasText: '舊資料匯入完成' })).toBeVisible();
      await expect(panel(page).locator('[data-subtab="import"]')).toHaveCount(0);
      await goMonth(page, '2026-12');
      await expectTotals(page, 2, '11,000');
      if (testInfo.project.name.startsWith('mobile')) {
        // 手機首屏（390x844）要看得到名單列
        await page.setViewportSize({ width: 390, height: 844 });
        await reopen(page);
        const first = panel(page).locator('[data-pg-month] tbody tr').first();
        await expect(first).toBeVisible();
        const box = (await first.boundingBox())!;
        expect(box.y + box.height, '第一列名單要在首屏內').toBeLessThanOrEqual(844);
        await noOverflow(page, '手機每月名單');
      }
      await sub(page, 'pending');
      await expect(panel(page)).toContainText('缺離職日');
      await sub(page, 'refunds');
      await expect(panel(page).locator('tbody tr').filter({ hasText: '假名104' })).toContainText('已收回');
      expect(await pgRows('contracts')).toHaveLength(4);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('8 沒權限的人與沒勾碼的管理員：看不到分頁、打不進 API', async ({ browser }, testInfo) => {
    for (const [who, request] of [['denied', deniedApi], ['admin', adminApi]] as const) {
      for (const path of ['', '/employees?q=ZT', '/months/2026-11/export']) expect((await request.get(BASE + path)).status(), `${who} GET ${path}`).toBe(403);
      for (const path of ['/contracts', '/months/2026-11/confirm', '/months/2026-11/unlock', '/rates']) {
        expect((await request.post(BASE + path, { data: { version: 1 } })).status(), `${who} POST ${path}`).toBe(403);
      }
      const s = await openAs(browser, request, testInfo);
      try {
        await s.page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
        await s.page.locator('.menu-toggle').click();
        await expect(s.page.locator('.workspace-menu button.catalog-item').first()).toBeVisible();
        const entry = s.page.locator(`.workspace-menu button.catalog-item[title="${PAGE_TITLE}"]`);
        if (await entry.count()) {
          await entry.click();
          await expect(s.page.locator('.pharmacists-page')).toBeVisible();
          await s.page.waitForLoadState('networkidle');
          await noOverflow(s.page, `${who} 藥師管理`);
        }
        await expect(s.page.locator('[data-guarantee-tab]')).toHaveCount(0);
        await expect(s.page.locator('.pg-panel')).toHaveCount(0);
        expect(s.errors, `${who} console 錯誤`).toEqual([]);
      } finally {
        await s.close();
      }
    }
  });

  test('9 只有保證金權限：只看到這個分頁，不呼叫原藥師 API', async ({ browser }, testInfo) => {
    const s = await openAs(browser, api.view, testInfo);
    const others: string[] = [];
    s.page.on('request', (r) => r.url().includes('/api/workspace/pharmacists') && others.push(r.url()));
    try {
      await openGuarantee(s.page);
      await expect(s.page.locator('.pharmacists-page button[aria-pressed]:not([data-subtab])')).toHaveCount(1);
      for (const key of ['month', 'contracts', 'pending', 'refunds', 'rates']) await sub(s.page, key);
      await expect(panel(s.page).locator('[data-subtab="import"]')).toHaveCount(0);
      await sub(s.page, 'contracts');
      await expect(panel(s.page).locator('[data-new-contract]')).toHaveCount(0);
      await sub(s.page, 'month');
      for (const sel of ['[data-confirm]', '[data-add-adjust]', '[data-unlock]']) await expect(panel(s.page).locator(sel)).toHaveCount(0);
      await s.page.waitForLoadState('networkidle');
      expect(others).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally {
      await s.close();
    }
  });
});
