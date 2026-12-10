import crypto from 'node:crypto';
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { apiForUser } from '../support/cv01-fixtures';
import { dialog } from '../support/g12-ui';
import { gaNavToIn, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { addBillAttachment, cleanupGaup, mkBill, seedPayee, setupGaupUsers, type GaupUser } from '../support/g46-fixtures';
import { cleanupGabs, clearStoreMap, seedBuyer, setFranchise } from '../support/gaubbuyer-fixtures';

// GAUBBUYER 水電請款依買受人拆單 e2e（DEV；多角色接力的總務一人劇本；資料只用 VW／ZT 測試門市與 2036 年帳單，結束清掉自己建立的資料）。
//   步驟 1 請款設定：為三家買受人公司勾選「適用門市」（含搬移別家門市的確認、加盟店尚未設定的提醒數減少、歷史帳單一併改成這家的選項）。
//   步驟 2 帳單表單：選門市自動帶入買受人並說明來源、手動改過不被覆蓋、選有歷史的號碼帶入該號碼上一筆的買受人、加盟店未設定提醒。
//   步驟 3 建立請款單：10 張帳單（8＋1＋1）預覽「將產生 3 張請款單」→ 一次建立 → 結果視窗列 3 張 → 開啟各張（同批拆單連結）→ 各自送出、標已付款。
//   步驟 4 費用報表：買受人篩選與排除加盟店（畫面與 Excel 最後一列的篩選說明、檔名）。
// 桌機 1440 與手機 390 各跑一次；檢查無水平捲動、無 console error。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

const db = () => adminDb();
const vis = (page: Page, id: string) => page.getByTestId(id).locator('visible=true');
const real = (errs: string[]) => errs.filter((x) => !/Failed to load resource: the server responded with a status of 4[0-9][0-9]/.test(x));
const isDesktop = (testInfo: any) => String(testInfo.project.name).startsWith('desktop');
const key = () => crypto.randomUUID();
let users: Record<string, GaupUser> = {};
let teardown: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let state: any;
let restoreFranchise: () => Promise<void> = async () => {};
let A: Awaited<ReturnType<typeof seedBuyer>>;
let B: Awaited<ReturnType<typeof seedBuyer>>;
let C: Awaited<ReturnType<typeof seedBuyer>>;
let payee: any;
let apiCtx: any;
let reBill: any;
const MONTH = '2036-08';
const bills: any[] = [];
const STORE_CODES = ['VW001', 'VW002', 'ZT01', 'ZT02', 'ZT05'];
const bsm = (page: Page) => page.getByTestId('bsm-dialog').locator('visible=true');
const bsmRow = (page: Page, code: string) => bsm(page).locator(`[data-testid="bsm-row"][data-store="${code}"]`);
const num = (s: string) => Number((s.match(/加盟店 (\d+) 間/) || [])[1] || 0);

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = [...(await cleanupGaup()), ...(await cleanupM7M8()), ...(await cleanupGabs())];
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  st = await stores();
  const made = await setupGaupUsers(['clerk']);
  users = made.users;
  teardown = made.teardown;
  apiCtx = await apiForUser(users.clerk as any);
  state = await apiCtx.storageState();
  A = await seedBuyer('A');
  B = await seedBuyer('B');
  C = await seedBuyer('C');
  restoreFranchise = await setFranchise([st.ZT01.id, st.ZT02.id, st.ZT05.id]);
  await clearStoreMap(STORE_CODES.map((c) => st[c].id));
  payee = await seedPayee('SPLITE2E');
  const c = users.clerk.client;
  const mk = (over: Record<string, unknown>) => mkBill(c, { payee_vendor_id: payee.id, billing_month: `${MONTH}-01`, service_period_start: `${MONTH}-01`, service_period_end: `${MONTH}-28`, ...over });
  for (let i = 0; i < 8; i += 1) bills.push(await mk({ buyer_company_id: A.id, store_id: i % 2 ? st.VW002.id : st.VW001.id, amount: 1000 + i, expense_type: 'WATER' }));
  bills.push(await mk({ buyer_company_id: B.id, store_id: st.ZT01.id, amount: 5000, expense_type: 'WATER' }));
  bills.push(await mk({ buyer_company_id: C.id, store_id: st.ZT02.id, amount: 7000, expense_type: 'WATER' }));
  for (const b of bills) await addBillAttachment(c, b.id, users.clerk.id);
  // 步驟 1 要驗證「一併改成這家買受人」：VW002 有一張買受人是 B 的歷史帳單（沒進請款單），把 VW002 設給 A 之後應被改成 A
  reBill = await mkBill(c, { payee_vendor_id: payee.id, store_id: st.VW002.id, expense_type: 'WATER', billing_month: '2036-03-01', service_period_start: '2036-03-01', service_period_end: '2036-03-31', service_identifier: 'QA-GAUP-E2E-RE', buyer_company_id: B.id, amount: 321 });
});
test.afterAll(async () => {
  if (apiCtx) await apiCtx.dispose();
  await clearStoreMap(STORE_CODES.map((c) => st[c].id));
  await restoreFranchise();
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupGabs(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號與臨時角色').toEqual([]);
});

async function openSettings(page: Page) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: '請款單', exact: true }).locator('visible=true').first().click();
  await vis(page, 'pr-settings').click();
  await expect(page.getByTestId('pay-settings-form').locator('visible=true')).toBeVisible();
}
const companyRow = (page: Page, name: string) => page.getByTestId('pay-settings-form').locator('visible=true').getByTestId('ps-company').filter({ hasText: name });

test('步驟 1 請款設定：勾選各家買受人的適用門市（含搬移確認、加盟店尚未設定提醒減少、歷史帳單選項）', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await openSettings(page);
    // A：VW001、VW002（沿用預設勾選「一併改成這家」：這些門市的歷史帳單本來就是 A，結果 0 張或只改不同的）
    await companyRow(page, A.name).getByTestId('ps-company-stores').click();
    await expect(bsm(page)).toBeVisible();
    await expect(vis(page, 'bsm-reapply')).toBeChecked();
    const before = num(await vis(page, 'bsm-unmapped-warn').innerText());
    expect(before).toBeGreaterThanOrEqual(3); // ZT01、ZT02、ZT05 三間加盟店都還沒設定
    await vis(page, 'bsm-search').fill('VW00');
    await expect(bsm(page).getByTestId('bsm-row')).toHaveCount(2);
    for (const code of ['VW001', 'VW002']) await bsmRow(page, code).getByTestId('bsm-check').check();
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-notice')).toContainText('2 間');
    await expect(vis(page, 'bsm-reapply-result')).toContainText('已把 1 張尚未請款的歷史帳單改成這家買受人', { timeout: 20_000 });
    expect((await db().from('ga_utility_bills').select('buyer_company_id').eq('id', reBill.id).single()).data?.buyer_company_id).toBe(A.id);
    await vis(page, 'bsm-reapply-ok').click();
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    await vis(page, 'bsm-close').click();
    await expect(companyRow(page, A.name).getByTestId('ps-company-stores')).toContainText('2 間');
    expect((await db().from('ga_buyer_company_stores').select('store_id').eq('buyer_company_id', A.id)).data).toHaveLength(2);
    // C：ZT01、ZT02（加盟店）；這次取消勾選「歷史帳單」，儲存後不應有歷史帳單結果
    await companyRow(page, C.name).getByTestId('ps-company-stores').click();
    await vis(page, 'bsm-reapply').uncheck();
    await vis(page, 'bsm-only-unmapped').check();
    await expect(bsm(page).getByTestId('bsm-row')).toHaveCount(before);
    await vis(page, 'bsm-only-unmapped').uncheck();
    await vis(page, 'bsm-search').fill('ZT0');
    for (const code of ['ZT01', 'ZT02']) {
      await expect(bsmRow(page, code).getByTestId('bsm-franchise')).toBeVisible();
      await bsmRow(page, code).getByTestId('bsm-check').check();
    }
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-notice')).toContainText('2 間');
    await expect(bsm(page).getByTestId('bsm-reapply-result')).toHaveCount(0);
    // 「加盟店尚未設定」提醒的數字少了 2
    expect(num(await vis(page, 'bsm-unmapped-warn').innerText())).toBe(before - 2);
    await vis(page, 'bsm-close').click();
    // B：勾 ZT01（目前對應 C）→ 要確認；先按「先不要」沒有改；再確認搬走
    await companyRow(page, B.name).getByTestId('ps-company-stores').click();
    await vis(page, 'bsm-reapply').uncheck();
    await vis(page, 'bsm-search').fill('ZT01');
    await expect(bsmRow(page, 'ZT01').getByTestId('bsm-mapped')).toContainText(C.name);
    await bsmRow(page, 'ZT01').getByTestId('bsm-check').check();
    await vis(page, 'bsm-save').click();
    await expect(vis(page, 'bsm-move-confirm')).toBeVisible();
    await expect(vis(page, 'bsm-move-text')).toContainText(C.name);
    await vis(page, 'bsm-move-cancel').click();
    expect((await db().from('ga_buyer_company_stores').select('buyer_company_id').eq('store_id', st.ZT01.id).single()).data?.buyer_company_id).toBe(C.id);
    await vis(page, 'bsm-save').click();
    await vis(page, 'bsm-move-ok').click();
    await expect(vis(page, 'bsm-notice')).toContainText('1 間');
    await vis(page, 'bsm-close').click();
    expect((await db().from('ga_buyer_company_stores').select('buyer_company_id').eq('store_id', st.ZT01.id).single()).data?.buyer_company_id).toBe(B.id);
    expect((await db().from('ga_buyer_company_stores').select('buyer_company_id').eq('store_id', st.ZT02.id).single()).data?.buyer_company_id).toBe(C.id);
    await expect(companyRow(page, C.name).getByTestId('ps-company-stores')).toContainText('1 間');
    // 變更紀錄：ZT01 先 set 再 move
    expect(((await db().from('ga_buyer_company_store_events').select('event_type').eq('store_id', st.ZT01.id).order('created_at')).data || []).map((e: any) => e.event_type)).toEqual(['set', 'move']);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    await page.getByTestId('ps-close').locator('visible=true').click();
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('步驟 2 帳單表單：選門市自動帶入買受人並說明來源；手動改過不被覆蓋；選有歷史的號碼帶入上一筆的買受人；加盟店未設定提醒', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await gaNavToIn(page, '水電電話網路費', '帳單列表');
    const waitAf = () => page.waitForResponse((r) => r.url().includes('utility-bills/autofill') && r.status() === 200);
    await vis(page, 'new-bill').click();
    const d = dialog(page);
    await expect(d.getByTestId('utility-form')).toBeVisible();
    await expect(d.getByTestId('uf-buyer')).toBeVisible();
    // 選門市：帶入該門市的預設買受人
    let w = waitAf();
    await d.getByTestId('uf-store').selectOption(st.VW001.id);
    await w;
    await expect(d.getByTestId('uf-buyer')).toHaveValue(A.id);
    await expect(d.getByTestId('uf-buyer-hint')).toContainText(`買受人：${A.name}`);
    await expect(d.getByTestId('uf-buyer-hint')).toContainText('依門市預設買受人');
    // 新增時買受人下拉沒有「沿用公司預設」的空白選項（手動選的不會被伺服端依別的規則改掉）
    await expect(d.getByTestId('uf-buyer').locator('option[value=""]')).toHaveCount(0);
    w = waitAf();
    await d.getByTestId('uf-store').selectOption(st.ZT01.id);
    await w;
    await expect(d.getByTestId('uf-buyer')).toHaveValue(B.id);
    await expect(d.getByTestId('uf-buyer-franchise-warn')).toHaveCount(0);
    // 手動改成 A 之後，換門市（ZT02 的預設是 C）不再自動覆蓋
    await d.getByTestId('uf-buyer').selectOption(A.id);
    w = waitAf();
    await d.getByTestId('uf-store').selectOption(st.ZT02.id);
    await w;
    await expect(d.getByTestId('uf-buyer')).toHaveValue(A.id);
    await expect(d.getByTestId('uf-buyer-hint')).not.toContainText('依門市預設買受人');
    // 加盟店尚未設定買受人（ZT05）：手動選好的買受人就不再說「將使用公司預設」（提醒要和下拉實際選的一致）
    w = waitAf();
    await d.getByTestId('uf-store').selectOption(st.ZT05.id);
    await w;
    await expect(d.getByTestId('uf-buyer-franchise-warn')).toHaveCount(0);
    await d.getByTestId('uf-cancel').click();
    // 沒有手動選過：加盟店尚未設定買受人時提醒
    await vis(page, 'new-bill').click();
    const dF = dialog(page);
    w = waitAf();
    await dF.getByTestId('uf-store').selectOption(st.ZT05.id);
    await w;
    await expect(dF.getByTestId('uf-buyer-franchise-warn')).toContainText('尚未設定門市買受人');
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    await dF.getByTestId('uf-cancel').click();

    // 有歷史號碼：VW002 水費 QA-GAUP-E2E-HIST（上一筆買受人 C，建立在步驟 1 之後，不受歷史帳單改買受人影響）；門市預設 A，選號碼後帶入 C
    await mkBill(users.clerk.client, { payee_vendor_id: payee.id, store_id: st.VW002.id, expense_type: 'WATER', billing_month: '2036-02-01', service_period_start: '2036-02-01', service_period_end: '2036-02-28', service_identifier: 'QA-GAUP-E2E-HIST', buyer_company_id: C.id, amount: 123 });
    await vis(page, 'new-bill').click();
    const d2 = dialog(page);
    w = waitAf();
    await d2.getByTestId('uf-store').selectOption(st.VW002.id);
    await w;
    await expect(d2.getByTestId('uf-buyer')).toHaveValue(A.id);
    await d2.getByTestId('uf-ident').click();
    await d2.locator('[data-testid="uf-ident-opt"][data-value="QA-GAUP-E2E-HIST"]').click();
    await expect(d2.getByTestId('uf-buyer')).toHaveValue(C.id);
    await expect(d2.getByTestId('uf-buyer-hint')).toContainText('依同號碼上一筆帳單帶入');
    // 號碼上一筆（C）與門市設定（A）不同：提醒並可一鍵改成門市設定的；再選一次號碼又回到號碼的買受人
    await expect(d2.getByTestId('uf-buyer-ident-mismatch')).toContainText(`這間門市已設定買受人「${A.name}」`);
    await expect(d2.getByTestId('uf-buyer-ident-mismatch')).toContainText(`上一筆帳單是「${C.name}」`);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    await d2.getByTestId('uf-buyer-use-store').click();
    await expect(d2.getByTestId('uf-buyer')).toHaveValue(A.id);
    await expect(d2.getByTestId('uf-buyer-ident-mismatch')).toHaveCount(0);
    await d2.getByTestId('uf-ident').click();
    await d2.locator('[data-testid="uf-ident-opt"][data-value="QA-GAUP-E2E-HIST"]').click();
    await expect(d2.getByTestId('uf-buyer')).toHaveValue(C.id);
    // 存起來：帳單的買受人是 C
    await d2.getByTestId('uf-month').fill('2036-09');
    await d2.getByTestId('uf-amount').fill('123'); // 與歷史帳單同金額，避免金額異常提醒打斷儲存
    await d2.getByTestId('uf-period-start').fill('2036-08-01');
    await d2.getByTestId('uf-period-end').fill('2036-08-31');
    await d2.getByTestId('uf-save').click();
    await expect(page.getByTestId('bill-detail').locator('visible=true')).toBeVisible({ timeout: 15_000 });
    await expect(vis(page, 'bd-buyer')).toContainText(C.name);
    const saved = (await db().from('ga_utility_bills').select('buyer_company_id,billing_month').eq('service_identifier', 'QA-GAUP-E2E-HIST').eq('billing_month', '2036-09-01').single()).data as any;
    expect(saved.buyer_company_id).toBe(C.id);
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('步驟 3 建立請款單：預覽「將產生 3 張請款單」→ 一次建立 → 結果視窗 → 開啟各張、各自送出與標已付款', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await openGaSide(page);
    await shell(page).locator('aside').getByRole('button', { name: '請款單', exact: true }).locator('visible=true').first().click();
    await vis(page, 'new-pr-utility').click();
    await vis(page, 'pu-month').fill(MONTH);
    await vis(page, 'pu-vendor').selectOption(payee.id);
    await expect(page.locator('[data-testid="pu-bill"]:visible')).toHaveCount(10, { timeout: 15_000 });
    await expect(vis(page, 'pu-count')).toHaveText('10');
    // 水電請款單頁不再有買受人下拉
    await expect(page.getByTestId('pu-buyer')).toHaveCount(0);
    // 帳單表格多「買受人」欄
    await expect(page.locator('[data-testid="pu-bill-buyer"]:visible').first()).toBeVisible();
    // 分組預覽
    const prev = vis(page, 'pu-split-preview');
    await expect(prev).toHaveAttribute('data-count', '3');
    await expect(vis(page, 'pu-split-text')).toContainText('將產生 3 張請款單');
    await expect(vis(page, 'pu-split-text')).toContainText(`${A.name} 8 張`);
    await expect(vis(page, 'pu-split-text')).toContainText(`${B.name} 1 張 $5,000`);
    await expect(vis(page, 'pu-split-text')).toContainText(`${C.name} 1 張 $7,000`);
    await expect(page.locator('[data-testid="pu-split-group"]:visible')).toHaveCount(3);
    await expect(vis(page, 'pu-split-note')).toContainText('套用到每一張');
    await expect(vis(page, 'pu-save')).toContainText('建立 3 張草稿');
    // 取消勾選 B、C 的帳單 → 只剩一組（單張）
    const rows = page.locator('[data-testid="pu-bill"]:visible');
    for (const name of [B.name, C.name]) await rows.filter({ hasText: name }).getByTestId('pu-bill-check').uncheck();
    await expect(vis(page, 'pu-split-single')).toContainText(A.name);
    await expect(vis(page, 'pu-save')).toHaveText('建立草稿');
    for (const name of [B.name, C.name]) await rows.filter({ hasText: name }).getByTestId('pu-bill-check').check();
    await expect(vis(page, 'pu-save')).toContainText('建立 3 張草稿');
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    await vis(page, 'pu-save').click();
    // 結果視窗：列 3 張，各自買受人、張數與金額
    await expect(page.getByTestId('pu-batch-list').locator('visible=true')).toBeVisible({ timeout: 20_000 });
    const items = page.locator('[data-testid="pu-batch-item"]:visible');
    await expect(items).toHaveCount(3);
    // 建立完成後頁面唯讀：繳費單位與月份不能再換（否則候選清單重載，結果區卻還掛著上一批）
    await expect(vis(page, 'pu-vendor')).toBeDisabled();
    await expect(vis(page, 'pu-month')).toBeDisabled();
    await expect(items.filter({ hasText: A.name })).toContainText('8 張');
    await expect(items.filter({ hasText: B.name })).toContainText('5,000');
    const created = ((await db().from('ga_payment_requests').select('id,pr_no,buyer_company_id,status,amount_total').eq('vendor_id', payee.id).order('pr_no')).data || []) as any[];
    expect(created).toHaveLength(3);
    expect(created.map((x) => x.buyer_company_id).sort()).toEqual([A.id, B.id, C.id].sort());
    expect(created.every((x) => x.status === 'DRAFT')).toBe(true);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    // 開啟 B 那張：買受人文字、同批拆單的其他兩張；自己補好附件（fixture 已補）後送出
    const rb = created.find((x) => x.buyer_company_id === B.id)!;
    await items.filter({ hasText: B.name }).getByTestId('pu-batch-open').click();
    await expect(vis(page, 'pu-buyer-text')).toContainText(B.name);
    await expect(vis(page, 'pu-source')).toBeVisible();
    await expect(page.locator('[data-testid="pu-sibling"]:visible')).toHaveCount(2);
    await expect(vis(page, 'pu-status')).toHaveText('草稿');
    await vis(page, 'pu-submit').click();
    await vis(page, 'act-confirm').click();
    await expect(vis(page, 'pu-status')).toHaveText('待送簽', { timeout: 15_000 });
    const subB = (await db().from('ga_payment_requests').select('status,buyer_title_snapshot,buyer_tax_id_snapshot').eq('id', rb.id).single()).data as any;
    expect(subB).toMatchObject({ status: 'PENDING_SIGN', buyer_title_snapshot: B.name, buyer_tax_id_snapshot: B.tax_id });
    // A、C 各自送出（會計角色流程由資料庫函式走完）：A 標已付款；A 的帳單自動標已繳、B 的不受影響
    const act = async (id: string, action: string, payload: Record<string, unknown> = {}) => {
      const cur = (await callFn(users.clerk.client, 'ga_ws_pay_request_get', { p_id: id })).data;
      return callFn(users.clerk.client, 'ga_ws_pay_request_action', { p_id: id, p_action: action, p_payload: payload, p_key: key(), p_expected_updated_at: cur.updated_at });
    };
    const ra = created.find((x) => x.buyer_company_id === A.id)!;
    const rc = created.find((x) => x.buyer_company_id === C.id)!;
    for (const id of [ra.id, rc.id]) expect((await act(id, 'submit')).ok).toBe(true);
    expect((await act(ra.id, 'send_finance')).ok).toBe(true);
    expect((await act(ra.id, 'mark_paid', { pay_method: 'TRANSFER', paid_date: new Date().toISOString().slice(0, 10), paid_ref: 'E2E' })).ok).toBe(true);
    const now = ((await db().from('ga_payment_requests').select('id,status').eq('vendor_id', payee.id)).data || []) as any[];
    expect(new Map(now.map((x) => [x.id, x.status]))).toEqual(new Map([[ra.id, 'PAID'], [rb.id, 'PENDING_SIGN'], [rc.id, 'PENDING_SIGN']]));
    const paid = ((await db().from('ga_utility_bills').select('id,paid_at').in('id', bills.map((b) => b.id))).data || []) as any[];
    expect(paid.filter((x) => x.paid_at).length).toBe(10); // 三張都送出且勾自動標記：10 張都已繳
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('步驟 4 費用報表：買受人篩選、排除加盟店；Excel 最後一列有篩選說明、檔名帶篩選', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await gaNavToIn(page, '水電電話網路費', '費用報表');
    await vis(page, 'rp-year').fill('2036');
    await vis(page, 'rp-month').selectOption('08');
    const sumA = bills.slice(0, 8).reduce((s, b) => s + Number(b.amount), 0);
    await expect(vis(page, 'rp-total')).toContainText('NT$ ' + (sumA + 12000).toLocaleString('zh-TW'));
    await expect(page.locator('[data-testid="rp-row"]:visible', { hasText: 'ZT01' })).toHaveCount(1);
    // 買受人 A：只剩 A 的 8 張（VW001、VW002），其他門市不補 0 元列
    await vis(page, 'rp-buyer').selectOption(A.id);
    await expect(vis(page, 'rp-filter-note')).toContainText(`買受人＝${A.name}`);
    await expect(vis(page, 'rp-total')).toContainText('NT$ ' + sumA.toLocaleString('zh-TW'));
    await expect(page.locator('[data-testid="rp-row"]:visible')).toHaveCount(2);
    // 買受人 B ＋排除加盟店（ZT01 是加盟店）：沒有任何列
    await vis(page, 'rp-buyer').selectOption(B.id);
    await expect(vis(page, 'rp-total')).toContainText('NT$ 5,000');
    await vis(page, 'rp-exclude-franchise').check();
    await expect(vis(page, 'rp-filter-note')).toContainText('已排除加盟店');
    await expect(vis(page, 'rp-total')).toContainText('NT$ 0');
    await vis(page, 'rp-buyer').selectOption('');
    await expect(vis(page, 'rp-total')).toContainText('NT$ ' + sumA.toLocaleString('zh-TW'));
    await expect(page.locator('[data-testid="rp-row"]:visible', { hasText: 'ZT01' })).toHaveCount(0);
    await expect(page.locator('[data-testid="rp-row"]:visible', { hasText: 'ZT05' })).toHaveCount(0);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    // 年度逐月也套用同樣的篩選
    await vis(page, 'rp-mode').selectOption('matrix');
    await expect(vis(page, 'rp-mt8')).toContainText(sumA.toLocaleString('zh-TW'));
    await vis(page, 'rp-mode').selectOption('month');
    if (isDesktop(testInfo)) {
      // Excel：最後一列是篩選說明；檔名帶「排除加盟」
      const [dl] = await Promise.all([page.waitForEvent('download'), vis(page, 'rp-export').click()]);
      expect(dl.suggestedFilename()).toContain('排除加盟');
      const wb = XLSX.read(fs.readFileSync(await dl.path()), { type: 'buffer' });
      const first = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['08月'], { header: 1 });
      expect(String(first[first.length - 1][0])).toBe('篩選：已排除加盟店');
      const detail = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['帳單明細'], { header: 1 });
      expect(String(detail[detail.length - 1][0])).toBe('篩選：已排除加盟店');
      expect(detail.some((r) => String(r[0]).includes('ZT01'))).toBe(false);
    }
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});
