import { expect, test, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { dialog } from '../support/g12-ui';
import { gaNavToIn, noPageOverflow, openGaCenter, pageForUser } from '../support/g01-ui';
import { adminDb, assertGaBaseline, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { cleanupGaup, gaupName, mkBill, seedPayee, setupGaupUsers, type GaupUser } from '../support/g46-fixtures';

// GAUBAUTO 水電帳單「表單精簡、自動帶入、號碼清單、電費度數」e2e（DEV；資料只用 VW 門市、2038 年與一個自訂據點；結束清掉自己建立的資料）。桌機 1440 與手機 390 都跑畫面劇本。
//   劇本 1（表單）：選了門市就隱藏據點名稱、選其他據點才顯示且必填；供應商欄不存在；繳費單位下拉顯示統一編號。
//   劇本 2（自動帶入）：選好據點與類型就依上一筆帶繳費單位並提示；手動選過就不再覆蓋；沒有上一筆就留空；其他據點用名稱比對。
//   劇本 3（號碼清單）：只列同據點同類型的號碼（附繳費單位與月份）；選號碼帶出繳費單位與帳號；號碼帶出覆蓋預設但不覆蓋手動選的；手動填的帳號不被蓋掉；也能直接輸入新號碼。
//   劇本 4（電費度數）：新增缺度數被擋、補上才存得進；編輯舊電費帳單事先提示、不補被擋、補了才存。
//   劇本 5（費用報表）：月報表電費兩行（金額＋度數）、「1 筆未填」、「未填度數」、沒有電費不顯示度數；年度逐月只有「電費」顯示度數；Excel 多度數欄。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
test.setTimeout(360_000);

const P = '/api/workspace/general-affairs';
let users: Record<string, GaupUser> = {};
let teardown: () => Promise<string[]> = async () => [];
const apis: Record<string, any> = {};
let state: any;
let st: Awaited<ReturnType<typeof stores>>;
let payA: any;
let payB: any;
const SITE = gaupName('AUTO-SITE');
let legacyId = '';
const vis = (page: Page, id: string) => page.getByTestId(id).locator('visible=true');
const real = (errs: string[]) => errs.filter((x) => !/Failed to load resource: the server responded with a status of 4[0-9][0-9]/.test(x));
const isDesktop = (testInfo: any) => String(testInfo.project.name).startsWith('desktop');
const IDS = {
  W1: 'QA-GAUP-AUTO-W1', W2: 'QA-GAUP-AUTO-W2', S1: 'QA-GAUP-AUTO-S1', E2: 'QA-GAUP-AUTO-E2',
  R1: 'QA-GAUP-AUTO-R1', R2: 'QA-GAUP-AUTO-R2', R3: 'QA-GAUP-AUTO-R3', R4: 'QA-GAUP-AUTO-R4', WR: 'QA-GAUP-AUTO-WR',
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = [...(await cleanupGaup()), ...(await cleanupM7M8())];
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  st = await stores();
  const made = await setupGaupUsers(['clerk']);
  users = made.users;
  teardown = made.teardown;
  apis.clerk = await apiForUser(users.clerk as any);
  state = await apis.clerk.storageState();
  payA = await seedPayee('AUTOA');
  payB = await seedPayee('AUTOB');
  const c = users.clerk.client;
  const mk = (over: Record<string, unknown>) => mkBill(c, over);
  // 同據點同類型的歷史帳單：VW001 水費 W1（A、2038-01、帳號 ACC-A）、W2（B、2038-02，最近）
  await mk({ store_id: st.VW001.id, expense_type: 'WATER', billing_month: '2038-01-01', service_identifier: IDS.W1, payee_vendor_id: payA.id, account_number: 'ACC-A', electricity_kwh: undefined, amount: 100 });
  await mk({ store_id: st.VW001.id, expense_type: 'WATER', billing_month: '2038-02-01', service_identifier: IDS.W2, payee_vendor_id: payB.id, electricity_kwh: undefined, amount: 100 });
  // VW002 電費 E2（A）；其他據點水費 S1（B，只有據點名稱）
  await mk({ store_id: st.VW002.id, expense_type: 'ELECTRICITY', billing_month: '2038-03-01', service_identifier: IDS.E2, payee_vendor_id: payA.id, electricity_kwh: 100, amount: 300 });
  const site = await apis.clerk.post(`${P}/utility-bills`, { data: { location_name: SITE, expense_type: 'WATER', billing_month: '2038-02', provider_name: payB.name, payee_vendor_id: payB.id, service_identifier: IDS.S1, amount: 100, service_period_start: '2038-02-01', service_period_end: '2038-02-28' } });
  expect(site.status(), await site.text()).toBe(201);
  // 報表資料：VW001 電費 2038-06 兩張（一張 1,234 度、一張舊帳單沒填度數）、VW002 電費 2038-07 一張沒填、VW001 電費 2038-08 一張 500 度、VW002 水費 2038-09
  await mk({ store_id: st.VW001.id, expense_type: 'ELECTRICITY', billing_month: '2038-06-01', service_identifier: IDS.R1, payee_vendor_id: payA.id, electricity_kwh: 1234, amount: 3000 });
  const r2 = await mk({ store_id: st.VW001.id, expense_type: 'ELECTRICITY', billing_month: '2038-06-01', service_identifier: IDS.R2, payee_vendor_id: payA.id, electricity_kwh: 1, amount: 1000 });
  legacyId = r2.id;
  const r3 = await mk({ store_id: st.VW002.id, expense_type: 'ELECTRICITY', billing_month: '2038-07-01', service_identifier: IDS.R3, payee_vendor_id: payA.id, electricity_kwh: 1, amount: 600 });
  await mk({ store_id: st.VW001.id, expense_type: 'ELECTRICITY', billing_month: '2038-08-01', service_identifier: IDS.R4, payee_vendor_id: payA.id, electricity_kwh: 500, amount: 800 });
  await mk({ store_id: st.VW002.id, expense_type: 'WATER', billing_month: '2038-09-01', service_identifier: IDS.WR, payee_vendor_id: payA.id, electricity_kwh: undefined, amount: 90 });
  // 舊帳單（改版前建立、沒有度數）：直接改資料庫模擬
  for (const id of [r2.id, r3.id]) {
    const u = await users.clerk.client.from('ga_utility_bills').update({ electricity_kwh: null }).eq('id', id).select('id');
    if (u.error) throw new Error(`模擬舊帳單失敗：${u.error.message}`);
  }
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

async function openList(page: Page) {
  await openGaCenter(page);
  await gaNavToIn(page, '水電電話網路費', '帳單列表');
}
const waitAutofill = (page: Page) => page.waitForResponse((r) => r.url().includes('utility-bills/autofill') && r.status() === 200);
/** 開新增視窗並選好據點、類型；等自動帶入的查詢回來。 */
async function openNew(page: Page, store: string, type: string) {
  await vis(page, 'new-bill').click();
  const d = dialog(page);
  await expect(d.getByTestId('utility-form')).toBeVisible();
  const w = waitAutofill(page);
  await d.getByTestId('uf-store').selectOption(store);
  await w;
  if (type !== 'WATER') {
    const w2 = waitAutofill(page);
    await d.getByTestId('uf-type').selectOption(type);
    await w2;
  }
  return d;
}

test('劇本 1 表單：據點名稱條件顯示、沒有供應商欄、繳費單位顯示統一編號', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openList(page);
    await vis(page, 'new-bill').click();
    const d = dialog(page);
    await expect(d.getByTestId('utility-form')).toBeVisible();
    await expect(d.getByTestId('uf-provider')).toHaveCount(0);
    await expect(d.getByText('供應商', { exact: true })).toHaveCount(0);
    // 選了門市：隱藏據點名稱；選其他據點：顯示且必填
    await d.getByTestId('uf-store').selectOption(st.VW001.id);
    await expect(d.getByTestId('uf-location')).toHaveCount(0);
    await d.getByTestId('uf-store').selectOption('');
    await expect(d.getByTestId('uf-location')).toBeVisible();
    await expect(d.locator('label', { hasText: '據點名稱' })).toContainText('必填');
    await d.getByTestId('uf-ident').fill('QA-GAUP-AUTO-NOSAVE');
    await d.getByTestId('uf-amount').fill('10');
    await d.getByTestId('uf-save').click();
    await expect(d.getByTestId('uf-error')).toContainText('據點');
    await d.getByTestId('uf-store').selectOption(st.VW001.id);
    await expect(d.getByTestId('uf-location')).toHaveCount(0);
    // 繳費單位下拉：有統編顯示「名稱（統編）」
    const sel = d.getByTestId('uf-payee');
    await expect(sel.locator('option', { hasText: `${payA.name}（${payA.tax_id}）` })).toHaveCount(1);
    await expect(sel.locator('option', { hasText: `${payB.name}（${payB.tax_id}）` })).toHaveCount(1);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    await d.getByTestId('uf-cancel').click();
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('劇本 2 自動帶入：依上一筆帶繳費單位、手動選過不被覆蓋、沒有上一筆留空、其他據點用名稱比對', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openList(page);
    // VW001 水費：上一筆（帳單月份最近）是 W2 → 繳費單位 B，並提示
    let d = await openNew(page, st.VW001.id, 'WATER');
    await expect(d.getByTestId('uf-payee')).toHaveValue(payB.id);
    await expect(d.getByTestId('uf-payee-hint')).toHaveText('依上一筆帳單帶入，可更換');
    // 手動改成 A 之後，換類型、換回來都不再自動覆蓋
    await d.getByTestId('uf-payee').selectOption(payA.id);
    await expect(d.getByTestId('uf-payee-hint')).toHaveCount(0);
    let w = waitAutofill(page);
    await d.getByTestId('uf-type').selectOption('PHONE');
    await w;
    w = waitAutofill(page);
    await d.getByTestId('uf-type').selectOption('WATER');
    await w;
    await expect(d.getByTestId('uf-payee')).toHaveValue(payA.id);
    // 手動選「未指定」也算手動：換據點再換回來仍維持未指定
    await d.getByTestId('uf-payee').selectOption('');
    w = waitAutofill(page);
    await d.getByTestId('uf-store').selectOption(st.VW002.id);
    await w;
    w = waitAutofill(page);
    await d.getByTestId('uf-store').selectOption(st.VW001.id);
    await w;
    await expect(d.getByTestId('uf-payee')).toHaveValue('');
    await d.getByTestId('uf-cancel').click();

    // 同據點、同類型都沒有帳單：不帶入（不用全公司最常用）。VW001 的電話費沒有任何帳單
    d = await openNew(page, st.VW001.id, 'PHONE');
    await expect(d.getByTestId('uf-payee')).toHaveValue('');
    await expect(d.getByTestId('uf-payee-hint')).toHaveCount(0);
    // 換成有帳單的電費（VW001 電費最近一筆是 R4，繳費單位 A）→ 自動帶入；再換回沒有的類型 → 自動帶入的值清掉
    w = waitAutofill(page);
    await d.getByTestId('uf-type').selectOption('ELECTRICITY');
    await w;
    await expect(d.getByTestId('uf-payee')).toHaveValue(payA.id);
    w = waitAutofill(page);
    await d.getByTestId('uf-type').selectOption('PHONE');
    await w;
    await expect(d.getByTestId('uf-payee')).toHaveValue('');
    await d.getByTestId('uf-cancel').click();

    // 其他據點：用名稱比對
    await vis(page, 'new-bill').click();
    d = dialog(page);
    await d.getByTestId('uf-store').selectOption('');
    w = waitAutofill(page);
    await d.getByTestId('uf-location').fill(SITE);
    await w;
    await expect(d.getByTestId('uf-payee')).toHaveValue(payB.id);
    await expect(d.getByTestId('uf-payee-hint')).toHaveText('依上一筆帳單帶入，可更換');
    await d.getByTestId('uf-cancel').click();
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('劇本 3 號碼清單：只列同據點同類型、選號碼帶出欄位、衝突規則、也能直接輸入新號碼', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openList(page);
    let d = await openNew(page, st.VW001.id, 'WATER');
    await d.getByTestId('uf-ident').click();
    const list = d.getByTestId('uf-ident-list');
    await expect(list).toBeVisible();
    const opt = (id: string) => list.locator('[data-testid="uf-ident-opt"]', { hasText: id });
    await expect(opt(IDS.W1)).toHaveCount(1);
    await expect(opt(IDS.W2)).toHaveCount(1);
    await expect(opt(IDS.W1)).toContainText(payA.name);
    await expect(opt(IDS.W1)).toContainText('2038-01');
    // 其他類型、其他據點的號碼不出現；最近使用的在前（W2 的帳單月份比 W1 新）
    for (const other of [IDS.E2, IDS.R1, IDS.S1, IDS.WR]) await expect(opt(other)).toHaveCount(0);
    expect(await list.locator('[data-testid="uf-ident-opt"]').first().getAttribute('data-value')).toBe(IDS.W2);
    // 輸入文字會篩選
    await d.getByTestId('uf-ident').fill('W1');
    await expect(list.locator('[data-testid="uf-ident-opt"]')).toHaveCount(1);
    await d.getByTestId('uf-ident').fill('');
    // 預設已依上一筆（W2，B）帶入；選 W1（A）→ 號碼帶出的繳費單位覆蓋預設，並帶出帳號
    await expect(d.getByTestId('uf-payee')).toHaveValue(payB.id);
    await opt(IDS.W1).click();
    await expect(d.getByTestId('uf-ident')).toHaveValue(IDS.W1);
    // 選完後清單要收起來（不可被 label 的連帶點擊重新打開）
    await expect(list).toBeHidden();
    await expect(d.getByTestId('uf-payee')).toHaveValue(payA.id);
    await expect(d.getByTestId('uf-payee-hint')).toContainText('所選號碼');
    await expect(d.getByTestId('uf-account')).toHaveValue('ACC-A');
    // 換選 W2（B、沒有帳號）：繳費單位跟著換；仍是自動帶入的帳號跟著清掉
    await d.getByTestId('uf-ident').click();
    await opt(IDS.W2).click();
    await expect(d.getByTestId('uf-payee')).toHaveValue(payB.id);
    await expect(d.getByTestId('uf-account')).toHaveValue('');
    // 手動填帳號後再選 W1：不覆蓋手動輸入的帳號
    await d.getByTestId('uf-account').fill('MY-ACC');
    await d.getByTestId('uf-ident').click();
    await opt(IDS.W1).click();
    await expect(d.getByTestId('uf-account')).toHaveValue('MY-ACC');
    await expect(d.getByTestId('uf-payee')).toHaveValue(payA.id);
    // 手動選過繳費單位後，選號碼不覆蓋它
    await d.getByTestId('uf-payee').selectOption(payB.id);
    await d.getByTestId('uf-ident').click();
    await opt(IDS.W1).click();
    await expect(d.getByTestId('uf-payee')).toHaveValue(payB.id);
    // 也能直接輸入新號碼
    await d.getByTestId('uf-ident').fill('QA-GAUP-AUTO-NEW1');
    await expect(d.getByTestId('uf-ident')).toHaveValue('QA-GAUP-AUTO-NEW1');
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);
    await d.getByTestId('uf-cancel').click();

    // 網路費：選號碼也帶出線路名稱、設備序號
    await mkBill(users.clerk.client, { store_id: st.VW001.id, expense_type: 'INTERNET', billing_month: '2038-04-01', service_identifier: 'QA-GAUP-AUTO-N1', payee_vendor_id: payB.id, account_number: 'NET-ACC', service_label: 'POS 主線', equipment_serial: 'SN-001', electricity_kwh: undefined, amount: 400 });
    await page.reload();
    await openList(page);
    d = await openNew(page, st.VW001.id, 'INTERNET');
    await d.getByTestId('uf-ident').click();
    await d.getByTestId('uf-ident-list').locator('[data-testid="uf-ident-opt"]', { hasText: 'QA-GAUP-AUTO-N1' }).click();
    await expect(d.getByTestId('uf-account')).toHaveValue('NET-ACC');
    await expect(d.getByTestId('uf-label')).toHaveValue('POS 主線');
    await expect(d.getByTestId('uf-serial')).toHaveValue('SN-001');
    await d.getByTestId('uf-cancel').click();
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('劇本 4 電費度數：新增缺度數被擋、補上才存得進；編輯舊電費帳單事先提示並要求補填', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openList(page);
    // 新增：電費缺度數被擋
    let d = await openNew(page, st.VW002.id, 'ELECTRICITY');
    await expect(d.locator('label', { hasText: '用電度數' })).toContainText('必填');
    await expect(d.getByTestId('uf-payee')).toHaveValue(payA.id); // 依上一筆帶入
    const ident = `QA-GAUP-AUTO-K${Date.now().toString().slice(-6)}`;
    await d.getByTestId('uf-month').fill('2038-10');
    await d.getByTestId('uf-ident').fill(ident);
    await d.getByTestId('uf-amount').fill('888');
    await d.getByTestId('uf-period-start').fill('2038-09-01');
    await d.getByTestId('uf-period-end').fill('2038-09-30');
    await d.getByTestId('uf-save').click();
    await expect(d.getByTestId('uf-error')).toHaveText('電費帳單請填寫用電度數');
    // 度數 0 合法（沒有用電）：不可被當成沒填而擋掉，真的存一筆並查資料庫
    const identZero = ident + 'Z';
    await d.getByTestId('uf-ident').fill(identZero);
    await d.getByTestId('uf-kwh').fill('0');
    await d.getByTestId('uf-save').click();
    const anyway0 = vis(page, 'uf-save-anyway');
    if (await anyway0.isVisible({ timeout: 1500 }).catch(() => false)) await anyway0.click();
    await expect(vis(page, 'bill-detail')).toBeVisible({ timeout: 15_000 });
    const zero = (await adminDb().from('ga_utility_bills').select('electricity_kwh').eq('service_identifier', identZero).single()).data as any;
    expect(Number(zero.electricity_kwh), '度數 0 可儲存').toBe(0);
    await vis(page, 'bd-close').click();
    // 再開一張新的，測負數被擋
    d = await openNew(page, st.VW002.id, 'ELECTRICITY');
    await d.getByTestId('uf-month').fill('2038-10');
    await d.getByTestId('uf-ident').fill(ident);
    await d.getByTestId('uf-amount').fill('888');
    await d.getByTestId('uf-period-start').fill('2038-09-01');
    await d.getByTestId('uf-period-end').fill('2038-09-30');
    await d.getByTestId('uf-kwh').fill('-5');
    await d.getByTestId('uf-save').click();
    await expect(d.getByTestId('uf-error')).toContainText('正確的用電度數');
    await d.getByTestId('uf-kwh').fill('321');
    await d.getByTestId('uf-save').click();
    const anyway = vis(page, 'uf-save-anyway');
    if (await anyway.isVisible({ timeout: 1500 }).catch(() => false)) await anyway.click();
    await expect(vis(page, 'bill-detail')).toBeVisible({ timeout: 15_000 });
    const saved = (await adminDb().from('ga_utility_bills').select('electricity_kwh,provider_name,payee_vendor_id').eq('service_identifier', ident).single()).data as any;
    expect(Number(saved.electricity_kwh)).toBe(321);
    expect(saved.payee_vendor_id, '依上一筆帶入的繳費單位').toBe(payA.id);
    expect(saved.provider_name, '供應商＝繳費單位名稱').toBe(payA.name);
    await vis(page, 'bd-close').click();

    // 編輯舊電費帳單（原本沒有度數）：事先提示；不補被擋；補了才存
    await vis(page, 'filter-month').fill('');
    await vis(page, 'bill-search').fill(IDS.R2);
    await page.locator('[data-testid="bill-card"]:visible', { hasText: IDS.R2 }).first().getByTestId('open-bill').click();
    await vis(page, 'bd-edit').click();
    d = dialog(page);
    await expect(d.getByTestId('uf-kwh-legacy')).toBeVisible();
    await d.getByTestId('uf-notes').fill('只改備註');
    await d.getByTestId('uf-save').click();
    await expect(d.getByTestId('uf-error')).toContainText('舊帳單原本沒有填');
    await d.getByTestId('uf-kwh').fill('777');
    await d.getByTestId('uf-save').click();
    const anyway2 = vis(page, 'uf-save-anyway');
    if (await anyway2.isVisible({ timeout: 1500 }).catch(() => false)) await anyway2.click();
    await expect(vis(page, 'bill-detail')).toBeVisible({ timeout: 15_000 });
    const after = (await adminDb().from('ga_utility_bills').select('electricity_kwh,provider_name').eq('id', legacyId).single()).data as any;
    expect(Number(after.electricity_kwh)).toBe(777);
    // 改回「沒填」讓下一個劇本的報表資料維持：1,234 度＋1 筆未填
    // 資料庫觸發器要求登入身分，service role 改不動，所以用 clerk 更新；RLS 擋住時不一定有 error，要檢查命中列數並用 adminDb 查回。
    const back = await users.clerk.client.from('ga_utility_bills').update({ electricity_kwh: null }).eq('id', legacyId).select('id');
    if (back.error) throw new Error(`還原舊帳單度數失敗：${back.error.message}`);
    expect(back.data?.length, '還原更新應命中 1 筆').toBe(1);
    const chk = (await adminDb().from('ga_utility_bills').select('electricity_kwh').eq('id', legacyId).single()).data as any;
    expect(chk.electricity_kwh, '舊帳單度數已還原為未填').toBeNull();
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('劇本 5 費用報表：電費兩行（金額＋度數）、未填標示、年度逐月只有電費顯示度數、Excel 有度數欄', async ({ browser }, testInfo) => {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await gaNavToIn(page, '水電電話網路費', '費用報表');
    await vis(page, 'rp-year').fill('2038');
    // 6 月：VW001 兩張電費，1,234 度＋1 筆未填
    await vis(page, 'rp-month').selectOption('06');
    const vw = page.locator('[data-testid="rp-row"]:visible', { hasText: 'VW001' }).first();
    await expect(vw.locator('td[data-label="電費"]')).toContainText('NT$ 4,000');
    await expect(vw.locator('td[data-label="電費"] [data-testid="rp-kwh"]')).toHaveText('(1,234 度，1 筆未填)');
    await expect(vis(page, 'rp-total-kwh')).toHaveText('(1,234 度，1 筆未填)'); // 上方電費合計卡
    // 7 月：VW002 只有一張沒填度數的舊電費 → (未填度數)
    await vis(page, 'rp-month').selectOption('07');
    const zt = page.locator('[data-testid="rp-row"]:visible', { hasText: 'VW002' }).first();
    await expect(zt.locator('td[data-label="電費"] [data-testid="rp-kwh"]')).toHaveText('(未填度數)');
    // 8 月：全填 → (500 度)；VW002 沒有電費 → 不顯示度數行
    await vis(page, 'rp-month').selectOption('08');
    await expect(page.locator('[data-testid="rp-row"]:visible', { hasText: 'VW001' }).first().locator('[data-testid="rp-kwh"]')).toHaveText('(500 度)');
    await expect(page.locator('[data-testid="rp-row"]:visible', { hasText: 'VW002' }).first().locator('[data-testid="rp-kwh"]')).toHaveCount(0);
    // 9 月只有水費：整頁都沒有度數行
    await vis(page, 'rp-month').selectOption('09');
    await expect(page.locator('[data-testid="rp-row"]:visible', { hasText: 'VW002' }).first()).toContainText('NT$ 90');
    await expect(page.locator('[data-testid="rp-kwh"]:visible')).toHaveCount(0);
    await expect(vis(page, 'rp-total-kwh')).toHaveCount(0);
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);

    // 年度逐月：預設「全部」不顯示度數；切到電費每格兩行；電話費又不顯示
    await vis(page, 'rp-mode').selectOption('matrix');
    const row = page.locator('[data-testid="rp-mrow"]:visible', { hasText: 'VW001' }).first();
    await expect(row.getByTestId('rp-m6')).toHaveText('4,000');
    await expect(page.locator('[data-testid="rp-kwh"]:visible')).toHaveCount(0);
    await vis(page, 'rp-kind').selectOption('ELECTRICITY');
    await expect(row.getByTestId('rp-m6')).toHaveText('4,000(1,234 度，1 筆未填)');
    await expect(row.getByTestId('rp-m8')).toHaveText('800(500 度)');
    await expect(page.locator('[data-testid="rp-mrow"]:visible', { hasText: 'VW002' }).first().getByTestId('rp-m7')).toHaveText('600(未填度數)');
    await expect(row.getByTestId('rp-m1')).toHaveText('-'); // 沒帳單的月份不顯示度數
    await expect(row.getByTestId('rp-kwh-sum')).toHaveText('(1,734 度，1 筆未填)');
    await expect(vis(page, 'rp-mt6')).toContainText('(1,234 度，1 筆未填)');
    await expect(vis(page, 'rp-kwh-grand')).toBeVisible();
    await vis(page, 'rp-kind').selectOption('PHONE');
    await expect(page.locator('[data-testid="rp-kwh"]:visible')).toHaveCount(0);
    await vis(page, 'rp-kind').selectOption('ELECTRICITY');
    if (!isDesktop(testInfo)) expect(await noPageOverflow(page)).toBe(true);

    // Excel：月報表多「用電度數」「度數未填筆數」兩欄（只在桌機驗內容；手機同一份程式）
    if (isDesktop(testInfo)) {
      const XLSX = await import('xlsx');
      const fs = await import('node:fs');
      await vis(page, 'rp-mode').selectOption('month');
      await vis(page, 'rp-month').selectOption('06');
      const [dl] = await Promise.all([page.waitForEvent('download'), vis(page, 'rp-export').click()]);
      const wb = XLSX.read(fs.readFileSync(await dl.path()), { type: 'buffer' });
      const a = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['06月'], { header: 1 });
      expect(a[0].slice(-2)).toEqual(['用電度數', '度數未填筆數']);
      expect(a.find((r) => String(r[0]).includes('VW001'))!.slice(-2)).toEqual([1234, 1]);
      await vis(page, 'rp-mode').selectOption('matrix');
      await vis(page, 'rp-kind').selectOption('ALL');
      const [dl2] = await Promise.all([page.waitForEvent('download'), vis(page, 'rp-export').click()]);
      const wb2 = XLSX.read(fs.readFileSync(await dl2.path()), { type: 'buffer' });
      const e = XLSX.utils.sheet_to_json<any[]>(wb2.Sheets['電費'], { header: 1 });
      expect(e[0].slice(14)).toEqual([...Array.from({ length: 12 }, (_, i) => `${i + 1}月度數`), '全年度數', '度數未填筆數']);
      const vwRow = e.find((r) => String(r[0]).includes('VW001'))!;
      expect(vwRow.slice(14)).toEqual([0, 0, 0, 0, 0, 1234, 0, 500, 0, 0, 0, 0, 1734, 1]);
    }
    expect(real(errors), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});
