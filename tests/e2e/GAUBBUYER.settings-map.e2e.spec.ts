import crypto from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { dialog } from '../support/g12-ui';
import { gaNavToIn, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { cleanupGaup, mkBill, seedPayee, setupGaupUsers, type GaupUser } from '../support/g46-fixtures';
import { cleanupGabs, clearStoreMap, seedBuyer, setFranchise } from '../support/gaubbuyer-fixtures';

// GAUBBUYER 請款設定「適用門市」e2e：沒有請款管理權限的人只能唯讀；兩人同時改時後存的人看到「剛被其他人修改」並重新載入；
// 買受人公司被停用後門市對應自動清掉；手機寬度版面（單欄、無水平捲動）。資料只用 VW／ZT 測試門市，結束還原。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

const db = () => adminDb();
const vis = (page: Page, id: string) => page.getByTestId(id).locator('visible=true');
const real = (errs: string[]) => errs.filter((x) => !/Failed to load resource: the server responded with a status of 4[0-9][0-9]/.test(x));
const isDesktop = (testInfo: any) => String(testInfo.project.name).startsWith('desktop');
let users: Record<string, GaupUser> = {};
let teardown: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let stateClerk: any;
let statePay: any;
let statePayOnly: any;
let restoreFranchise: () => Promise<void> = async () => {};
let A: Awaited<ReturnType<typeof seedBuyer>>;
let B: Awaited<ReturnType<typeof seedBuyer>>;
const apis: any[] = [];
const bsm = (page: Page) => page.getByTestId('bsm-dialog').locator('visible=true');
const bsmRow = (page: Page, code: string) => bsm(page).locator(`[data-testid="bsm-row"][data-store="${code}"]`);
const companyRow = (page: Page, name: string) => page.getByTestId('pay-settings-form').locator('visible=true').getByTestId('ps-company').filter({ hasText: name });
const STORE_CODES = ['VW001', 'VW002', 'ZT05'];

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = [...(await cleanupGaup()), ...(await cleanupM7M8()), ...(await cleanupGabs())];
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  st = await stores();
  const made = await setupGaupUsers(['clerk', 'payview', 'ga45_clerk']);
  users = made.users;
  teardown = made.teardown;
  const c = await apiForUser(users.clerk as any);
  stateClerk = await c.storageState();
  const p = await apiForUser(users.payview as any);
  statePay = await p.storageState();
  const g = await apiForUser(users.ga45_clerk as any);
  statePayOnly = await g.storageState();
  apis.push(c, p, g);
  A = await seedBuyer('A');
  B = await seedBuyer('B');
  restoreFranchise = await setFranchise([st.ZT05.id]);
  await clearStoreMap(STORE_CODES.map((x) => st[x].id));
});
test.afterAll(async () => {
  for (const c of apis) await c.dispose();
  await clearStoreMap(STORE_CODES.map((x) => st[x].id));
  await restoreFranchise();
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupGabs(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號與臨時角色').toEqual([]);
});

async function openSettings(page: Page) {
  await openGaCenter(page);
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: '請款單', exact: true }).locator('visible=true').first().click();
  await vis(page, 'pr-settings').click();
  await expect(page.getByTestId('pay-settings-form').locator('visible=true')).toBeVisible();
}

test('只有請款檢視：適用門市清單唯讀（不能勾選、沒有儲存與試算）；加盟店標示與尚未設定提醒仍看得到', async ({ browser }, testInfo) => {
  expect((await callFn(users.clerk.client, 'ga_ws_buyer_store_set', { p_company: A.id, p_store_ids: [st.VW001.id], p_confirm_move: false, p_expected_version: null })).ok).toBe(true);
  const { ctx, page, errors } = await pageForUser(browser, statePay, testInfo);
  try {
    await openSettings(page);
    await expect(companyRow(page, A.name).getByTestId('ps-company-stores')).toContainText('1 間');
    await companyRow(page, A.name).getByTestId('ps-company-stores').click();
    await expect(bsm(page)).toBeVisible();
    await expect(vis(page, 'bsm-readonly')).toContainText('查看權限');
    await expect(vis(page, 'bsm-save')).toHaveCount(0);
    await expect(vis(page, 'bsm-reapply-dry')).toHaveCount(0);
    await expect(vis(page, 'bsm-reapply')).toHaveCount(0);
    await vis(page, 'bsm-search').fill('ZT05');
    await expect(bsmRow(page, 'ZT05').getByTestId('bsm-franchise')).toBeVisible();
    await expect(bsmRow(page, 'ZT05').getByTestId('bsm-check')).toBeDisabled();
    await expect(vis(page, 'bsm-unmapped-warn')).toBeVisible();
    await vis(page, 'bsm-search').fill('VW001');
    await expect(bsmRow(page, 'VW001').getByTestId('bsm-check')).toBeChecked();
    await expect(bsmRow(page, 'VW001').getByTestId('bsm-check')).toBeDisabled();
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('兩人同時改：後存的人看到「剛被其他人修改」並重新載入最新對應，再存才成功', async ({ browser }, testInfo) => {
  await clearStoreMap(STORE_CODES.map((x) => st[x].id));
  const { ctx, page, errors } = await pageForUser(browser, stateClerk, testInfo);
  try {
    await openSettings(page);
    await companyRow(page, A.name).getByTestId('ps-company-stores').click();
    await expect(bsm(page)).toBeVisible();
    await vis(page, 'bsm-reapply').uncheck();
    await vis(page, 'bsm-search').fill('VW001');
    await bsmRow(page, 'VW001').getByTestId('bsm-check').check();
    // 另一個人先把 VW002 設給 B（版本往前）
    expect((await callFn(users.clerk.client, 'ga_ws_buyer_store_set', { p_company: B.id, p_store_ids: [st.VW002.id], p_confirm_move: false, p_expected_version: null })).ok).toBe(true);
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-error')).toContainText('其他人修改');
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', A.id)).data).toHaveLength(0);
    // 已重新載入：VW002 顯示對應 B；勾選 VW001 後再存成功
    await vis(page, 'bsm-search').fill('VW002');
    await expect(bsmRow(page, 'VW002').getByTestId('bsm-mapped')).toContainText(B.name);
    await vis(page, 'bsm-search').fill('VW001');
    await bsmRow(page, 'VW001').getByTestId('bsm-check').check();
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-notice')).toContainText('1 間');
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', A.id)).data).toHaveLength(1);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('停用買受人公司：它的門市對應自動清掉（清單顯示尚未設定、變更紀錄留 auto_clear）', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, stateClerk, testInfo);
  try {
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', B.id)).data).toHaveLength(1);
    await openSettings(page);
    await expect(companyRow(page, B.name).getByTestId('ps-company-stores')).toContainText('1 間');
    await page.getByTestId(`ps-company-deactivate-${B.tax_id}`).locator('visible=true').click();
    await expect(page.getByTestId('ps-notice').locator('visible=true')).toContainText('已停用');
    // 停用的公司沒有「適用門市」按鈕；原本對應的門市（VW002）在 A 的清單裡顯示尚未設定
    await expect(companyRow(page, B.name).getByTestId('ps-company-stores')).toHaveCount(0);
    await companyRow(page, A.name).getByTestId('ps-company-stores').click();
    await vis(page, 'bsm-search').fill('VW002');
    await expect(bsmRow(page, 'VW002').getByTestId('bsm-mapped')).toContainText('尚未設定');
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', B.id)).data).toHaveLength(0);
    const ev = ((await db().from('ga_buyer_company_store_events').select('event_type').eq('store_id', st.VW002.id).order('created_at')).data || []).map((e: any) => e.event_type);
    expect(ev[ev.length - 1]).toBe('auto_clear');
    if (!isDesktop(testInfo)) {
      expect(await noPageOverflow(page)).toBe(true);
      // 手機：清單單欄、按鈕夠大
      const w = await bsm(page).locator('[data-testid="bsm-list"]').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      expect(w).toBe(1);
      const h = await vis(page, 'bsm-save').evaluate((el) => (el as HTMLElement).getBoundingClientRect().height);
      expect(h).toBeGreaterThanOrEqual(43);
    }
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
  void crypto;
});

test('只有請款管理、沒有水電帳單管理：不顯示「一併改歷史帳單」與試算，只儲存門市設定（不會出現 403 的怪錯誤）', async ({ browser }, testInfo) => {
  await clearStoreMap(STORE_CODES.map((x) => st[x].id));
  const { ctx, page, errors } = await pageForUser(browser, statePayOnly, testInfo);
  try {
    await openSettings(page);
    await companyRow(page, A.name).getByTestId('ps-company-stores').click();
    await expect(bsm(page)).toBeVisible();
    await expect(vis(page, 'bsm-save')).toBeVisible();
    await expect(vis(page, 'bsm-reapply')).toHaveCount(0);
    await expect(vis(page, 'bsm-reapply-dry')).toHaveCount(0);
    await expect(vis(page, 'bsm-reapply-noperm')).toContainText('沒有修改水電帳單的權限');
    await vis(page, 'bsm-search').fill('VW001');
    await bsmRow(page, 'VW001').getByTestId('bsm-check').check();
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-notice')).toContainText('1 間');
    await expect(bsm(page).getByTestId('bsm-reapply-result')).toHaveCount(0);
    await expect(bsm(page).getByTestId('bsm-error')).toHaveCount(0);
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', A.id)).data).toHaveLength(1);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('歷史帳單改買受人：預設只處理這次新加入的門市；試算不用先儲存；張數很多（超過 50 張）要再確認，確認前不儲存任何東西', async ({ browser }, testInfo) => {
  await clearStoreMap(STORE_CODES.map((x) => st[x].id));
  const payee = await seedPayee('BIGRE');
  const OLD = await seedBuyer('OLD'); // 帳單原本的買受人（前面的案例已把 B 停用）
  const month = '2040-05';
  const bigIds: string[] = [];
  for (let i = 0; i < 52; i += 1) {
    const b = await mkBill(users.clerk.client, { payee_vendor_id: payee.id, store_id: st.VW001.id, expense_type: 'WATER', billing_month: `${month}-01`, service_period_start: `${month}-01`, service_period_end: `${month}-28`, service_identifier: `QA-GAUP-BIG-${i}`, buyer_company_id: OLD.id, amount: 100 + i });
    bigIds.push(b.id);
  }
  const { ctx, page, errors } = await pageForUser(browser, stateClerk, testInfo);
  try {
    await openSettings(page);
    await companyRow(page, A.name).getByTestId('ps-company-stores').click();
    await expect(bsm(page)).toBeVisible();
    await expect(vis(page, 'bsm-reapply')).toBeChecked();
    await expect(vis(page, 'bsm-reapply-scope')).toHaveValue('added');
    await vis(page, 'bsm-search').fill('VW001');
    await bsmRow(page, 'VW001').getByTestId('bsm-check').check();
    // 還沒儲存就能試算：勾選的門市照算
    await vis(page, 'bsm-reapply-dry').click();
    await expect(vis(page, 'bsm-reapply-dry-result')).toContainText('會有 52 張');
    // 指定遠在未來的起始月份：沒有符合的帳單
    await vis(page, 'bsm-reapply-from').fill('2041-01');
    await vis(page, 'bsm-reapply-dry').click();
    await expect(vis(page, 'bsm-reapply-dry-result')).toContainText('會有 0 張');
    await vis(page, 'bsm-reapply-from').fill('');
    // 儲存：超過 50 張先跳確認，這時還沒儲存任何東西、帳單也沒動
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-big-confirm')).toBeVisible();
    await expect(vis(page, 'bsm-big-text')).toContainText('52 張');
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', A.id)).data).toHaveLength(0);
    expect((await db().from('ga_utility_bills').select('buyer_company_id').eq('id', bigIds[0]).single()).data?.buyer_company_id).toBe(OLD.id);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    // 只儲存門市設定、不改帳單
    await vis(page, 'bsm-big-skip').click();
    await expect(vis(page, 'bsm-notice')).toContainText('1 間');
    await expect(bsm(page).getByTestId('bsm-reapply-result')).toHaveCount(0);
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', A.id)).data).toHaveLength(1);
    expect((await db().from('ga_utility_bills').select('buyer_company_id').eq('id', bigIds[0]).single()).data?.buyer_company_id).toBe(OLD.id);
    // 之後想處理：範圍改成「這家公司全部適用門市」，再確認一次才改
    await vis(page, 'bsm-reapply-scope').selectOption('all');
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-big-confirm')).toBeVisible();
    await vis(page, 'bsm-big-ok').click();
    await expect(vis(page, 'bsm-reapply-result')).toContainText('已把 52 張尚未請款的歷史帳單改成這家買受人', { timeout: 30_000 });
    expect((await db().from('ga_utility_bills').select('buyer_company_id').eq('id', bigIds[51]).single()).data?.buyer_company_id).toBe(A.id);
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('帳單已在草稿請款單內：編輯時買受人下拉鎖住並說明請款單號（要先把帳單移出請款單才能改）', async ({ browser }, testInfo) => {
  const payee = await seedPayee('DRAFTLOCK');
  const month = '2041-06';
  const bill = await mkBill(users.clerk.client, { payee_vendor_id: payee.id, store_id: st.VW002.id, expense_type: 'WATER', billing_month: `${month}-01`, service_period_start: `${month}-01`, service_period_end: `${month}-28`, service_identifier: 'QA-GAUP-DRAFTLOCK', buyer_company_id: A.id, amount: 321 });
  const made = await callFn(users.clerk.client, 'ga_ws_pay_ub_create_batch', { p_payload: { vendor_id: payee.id, bill_month: month, bill_ids: [bill.id] }, p_key: crypto.randomUUID() });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  const prNo = made.data.requests[0].pr_no as string;
  const { ctx, page, errors } = await pageForUser(browser, stateClerk, testInfo);
  try {
    await openGaCenter(page);
    await gaNavToIn(page, '水電電話網路費', '帳單列表');
    await vis(page, 'filter-month').fill(month);
    await expect(page.locator('[data-testid="bill-card"]:visible')).toHaveCount(1);
    await page.locator('[data-testid="bill-card"]:visible').first().getByTestId('open-bill').click();
    await vis(page, 'bd-edit').click();
    const d = dialog(page);
    await expect(d.getByTestId('uf-buyer')).toBeDisabled();
    await expect(d.getByTestId('uf-buyer-draft-note')).toContainText(`請款單 ${prNo} 的草稿內`);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});
