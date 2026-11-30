import { expect, test, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { noPageOverflow, openGaCenter, openGaSide, pageForUser, shell, visibleHeading } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { vis } from '../support/g18-journey';
import { adminDb, assertGaBaseline, cleanupM7M8 } from '../support/m7m8-fixtures';
import { freshInvalidTaxId, freshValidTaxId, ga6Name, seedGa6Vendor, setupGa6Users, type Ga6User } from '../support/m7m8-ga6-fixtures';

// 廠商統編官方查核（e2e，桌機與手機各一次）：用 Playwright route 攔截瀏覽器對 tax-registry 的查詢，回固定結果，不依賴政府網站。
//   1. 新增廠商：輸入未滿 8 碼不查（只查一次，不重複）、檢查碼錯誤即時提示且擋下、官方有登記→只填空白欄位、已填的名稱不覆蓋且提示「改用官方名稱」、
//      查無與已解散紅字仍可儲存（存檔後列表標示）、暫時無法查核仍可儲存。
//   2. 列表與詳情標示：已核對（含日期）、名稱不符、官方查無、已解散、未查核；詳情有官方名稱與總機構；「重新查核」只更新查核欄位。
//   （買受人公司的畫面在 GAVDREG.buyer.e2e.spec.ts）
// 伺服端寫入查核結果用測試站的固定假資料（GA_TAX_REGISTRY_MODE=mock）。每個畫面檢查沒有橫向溢出與 console 錯誤。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

let users: Record<string, Ga6User> = {};
let teardown: () => Promise<string[]> = async () => [];
let state: any;
let apiGa: any;
const db = () => adminDb();
const noConsole = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const vrow = async (name: string) => (await db().from('ga_vendors').select('*').eq('name', name).maybeSingle()).data as any;
const lookup = (ban: string, status: string, extra: Record<string, unknown> = {}) => ({ data: { status, ban, source: null, name: null, address: null, hq_tax_id: null, hq_name: null, status_desc: null, ...extra }, checksum_ok: status !== 'CHECKSUM_INVALID' });
const FIXED: Record<string, any> = {
  '03795904': lookup('03795904', 'FOUND', { source: 'FIA_BIZ', name: '台灣電力股份有限公司', address: '臺北市中正區羅斯福路3段242號', status_desc: '營業中（稅籍有效）' }),
  '04860092': lookup('04860092', 'FOUND', { source: 'FIA_BIZ', name: '台灣電力股份有限公司台北南區營業處', address: '新北市板橋區新民里縣民大道二段1號', hq_tax_id: '03795904', hq_name: '台灣電力股份有限公司' }),
  '28453101': lookup('28453101', 'DISSOLVED', { source: 'GCIS', name: '日興隆纖維有限公司', status_desc: '解散' }),
  '04595257': lookup('04595257', 'UNAVAILABLE'),
};
/** 攔截瀏覽器對查核 API 的查詢（回固定結果，記錄每次查詢的統編）。沒登記的統編回官方查無。 */
async function stubRegistry(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.route('**/api/workspace/general-affairs/tax-registry/*', async (route) => {
    const ban = route.request().url().split('/').pop()!.split('?')[0];
    seen.push(ban);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(FIXED[ban] ?? lookup(ban, 'NOT_FOUND')) });
  });
  return seen;
}
async function nav(page: Page, label: string) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
  await expect(visibleHeading(page, label)).toBeVisible();
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupGa6Users(['ga_all']);
  users = made.users;
  teardown = made.teardown;
  apiGa = await apiForUser(users.ga_all as any);
  state = await apiGa.storageState();
});
test.afterAll(async () => {
  await apiGa?.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

test('1 新增廠商：滿 8 碼才查且只查一次；檢查碼錯誤即時提示並擋下；官方有登記只填空白欄位；已填名稱不覆蓋、提示並可改用官方名稱', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  const seen = await stubRegistry(page);
  try {
    await openGaCenter(page);
    await nav(page, '廠商資料');
    await vis(page, 'new-vendor').click();
    const d = dialog(page);
    await expect(d.getByTestId('vendor-form')).toBeVisible();
    // 未滿 8 碼不查
    await d.getByTestId('vf-tax').pressSequentially('0379590', { delay: 30 });
    await page.waitForTimeout(700);
    expect(seen).toEqual([]);
    await expect(d.getByTestId('vf-reg-summary')).toHaveCount(0);
    // 檢查碼錯誤：不連網，即時紅字；送出被擋在第一步
    await d.getByTestId('vf-tax').fill('12345678');
    await expect(d.getByTestId('vf-reg-summary')).toContainText('檢查碼');
    await expect(d.getByTestId('vf-reg-summary')).toHaveAttribute('data-status', 'CHECKSUM_INVALID');
    await d.getByTestId('vf-name').fill('檢查碼測試');
    await d.getByTestId('vf-next').click();
    await expect(d.getByTestId('vf-error')).toContainText('檢查碼');
    await expect(d.getByTestId('vf-tax')).toBeVisible(); // 仍停在第一步
    await page.waitForTimeout(700);
    expect(seen).toEqual([]);
    // 滿 8 碼且檢查碼正確：逐字輸入也只查一次（防抖），名稱欄空白時帶入官方名稱與地址
    await d.getByTestId('vf-name').fill('');
    await d.getByTestId('vf-tax').fill('');
    await d.getByTestId('vf-tax').pressSequentially('03795904', { delay: 30 });
    await expect(d.getByTestId('vf-reg-summary')).toContainText('✓ 台灣電力股份有限公司');
    await expect(d.getByTestId('vf-name')).toHaveValue('台灣電力股份有限公司');
    await expect(d.getByTestId('vf-reg-filled')).toContainText('名稱');
    await expect(d.getByTestId('vf-address')).toHaveValue('臺北市中正區羅斯福路3段242號');
    await expect(d.getByTestId('vf-city')).toHaveValue('臺北市');
    await expect(d.getByTestId('vf-district')).toHaveValue('中正區');
    await expect(d.getByTestId('vf-reg-filled')).toContainText('縣市、行政區');
    expect(seen).toEqual(['03795904']);
    // 分支機構：顯示總機構；名稱是總機構名稱，所以算相符（沒有不符提示）
    await d.getByTestId('vf-tax').fill('04860092');
    await expect(d.getByTestId('vf-reg-summary')).toContainText('總機構 03795904 台灣電力股份有限公司');
    await expect(d.getByTestId('vf-reg-mismatch')).toHaveCount(0);
    // 已填的名稱不覆蓋：改一個不同的名稱後換統編，帶入不動它；顯示官方名稱與「改用官方名稱」
    await d.getByTestId('vf-name').fill('我自己填的名稱');
    await d.getByTestId('vf-tax').fill('28453101');
    await expect(d.getByTestId('vf-reg-summary')).toContainText('解散');
    await expect(d.getByTestId('vf-name')).toHaveValue('我自己填的名稱');
    await expect(d.getByTestId('vf-reg-mismatch')).toContainText('官方名稱是「日興隆纖維有限公司」');
    await d.getByTestId('vf-reg-use-name').click();
    await expect(d.getByTestId('vf-name')).toHaveValue('日興隆纖維有限公司');
    await expect(d.getByTestId('vf-reg-mismatch')).toHaveCount(0);
    expect(await noPageOverflow(page)).toBe(true);
    await d.getByTestId('vf-cancel').click();
    expect(noConsole(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('2 查無、已解散、暫時無法查核：紅字提醒但仍可儲存；存檔後伺服器寫入核對狀態，列表與詳情標示；重新查核只改查核欄位', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const nameNf = ga6Name('查無廠商');
  const nameDis = ga6Name('解散廠商');
  const nameUn = ga6Name('連不上廠商');
  const taxNf = await freshValidTaxId();
  const taxUn = await freshValidTaxId();
  FIXED[taxUn] = lookup(taxUn, 'UNAVAILABLE');
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  await stubRegistry(page);
  try {
    await openGaCenter(page);
    await nav(page, '廠商資料');
    const create = async (name: string, tax: string) => {
      await vis(page, 'new-vendor').click();
      const d = dialog(page);
      await d.getByTestId('vf-name').fill(name);
      await d.getByTestId('vf-tax').fill(tax);
      return d;
    };
    // 官方查無（紅字）→ 仍可儲存 → 提醒與列表標示
    let d = await create(nameNf, taxNf);
    await expect(d.getByTestId('vf-reg-summary')).toContainText('官方查無');
    for (let i = 0; i < 3; i += 1) await d.getByTestId('vf-next').click();
    await d.getByTestId('vf-save').click();
    await expect(vis(page, 'vendor-saved')).toContainText(nameNf);
    await expect(vis(page, 'vendor-warning').first()).toContainText('官方查無');
    expect(await vrow(nameNf)).toMatchObject({ registry_status: 'NOT_FOUND' });
    // 已解散
    d = await create(nameDis, '28453101');
    await expect(d.getByTestId('vf-reg-summary')).toContainText('解散');
    await expect(d.getByTestId('vf-reg-summary')).toHaveAttribute('data-status', 'DISSOLVED');
    for (let i = 0; i < 3; i += 1) await d.getByTestId('vf-next').click();
    await d.getByTestId('vf-save').click();
    await expect(vis(page, 'vendor-saved')).toContainText(nameDis);
    expect(await vrow(nameDis)).toMatchObject({ registry_status: 'DISSOLVED', registry_status_desc: '解散' });
    // 暫時無法查核（瀏覽器端查詢結果）：只提示，仍可儲存
    d = await create(nameUn, taxUn);
    await expect(d.getByTestId('vf-reg-summary')).toContainText('暫時無法查核');
    for (let i = 0; i < 3; i += 1) await d.getByTestId('vf-next').click();
    await d.getByTestId('vf-save').click();
    await expect(vis(page, 'vendor-saved')).toContainText(nameUn);
    // 列表標示
    await vis(page, 'vendor-search').fill(nameNf);
    const card = (n: string) => page.locator('[data-testid="vendor-card"]:visible', { hasText: n });
    await expect(card(nameNf)).toHaveCount(1);
    await expect(card(nameNf).getByTestId('vendor-registry-badge')).toHaveText('官方查無');
    await vis(page, 'vendor-search').fill(nameDis);
    await expect(card(nameDis).getByTestId('vendor-registry-badge')).toHaveText('已解散');
    expect(await noPageOverflow(page)).toBe(true);
    expect(noConsole(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('3 列表與詳情標示：已核對（含日期）、名稱不符、未查核；詳情有官方名稱、總機構；重新查核只更新查核欄位', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const matched = await seedGa6Vendor('REG-MATCHED', { tax_id: await freshValidTaxId() });
  const mism = await seedGa6Vendor('REG-MISM', { tax_id: await freshValidTaxId() });
  const none = await seedGa6Vendor('REG-NONE', { tax_id: await freshValidTaxId() });
  // 廠商名稱帶測試標記（結束時才清得掉）；用別名寫官方名稱，名稱比對時別名也算（相符規則：名稱、發票抬頭或任一別名）
  const recheck = await seedGa6Vendor('REG-RECHECK', { tax_id: '03795904', alias: '台灣電力股份有限公司' });
  await db().rpc('ga_vendor_registry_apply', { p_vendor_id: matched.id, p_result: { status: 'MATCH', source: 'FIA_BIZ', name: matched.name, address: '某地址', hq_tax_id: '03795904', hq_name: '測試總機構' }, p_expected_tax_id: null });
  await db().rpc('ga_vendor_registry_apply', { p_vendor_id: mism.id, p_result: { status: 'NAME_MISMATCH', source: 'FIA_BIZ', name: '官方不同名稱有限公司' }, p_expected_tax_id: null });
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  await stubRegistry(page);
  try {
    await openGaCenter(page);
    await nav(page, '廠商資料');
    const card = (n: string) => page.locator('[data-testid="vendor-card"]:visible', { hasText: n });
    const search = async (n: string) => { await vis(page, 'vendor-search').fill(n); await expect(card(n)).toHaveCount(1); };
    await search(matched.name);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await expect(card(matched.name).getByTestId('vendor-registry-badge')).toHaveText(`已核對官方登記 ${today}`);
    await search(mism.name);
    await expect(card(mism.name).getByTestId('vendor-registry-badge')).toHaveText('名稱與官方不符');
    await search(none.name);
    await expect(card(none.name).getByTestId('vendor-registry-badge')).toHaveText('未查核');
    // 詳情：官方名稱、總機構
    await search(matched.name);
    await card(matched.name).getByTestId('open-detail').click();
    let d = dialog(page);
    await expect(d.getByTestId('vd-registry-badge')).toContainText('已核對官方登記');
    await expect(d.getByTestId('vd-registry-name')).toContainText(matched.name);
    await expect(d.getByTestId('vd-registry-hq')).toContainText('03795904 測試總機構');
    await d.getByTestId('vd-close').click();
    await search(mism.name);
    await card(mism.name).getByTestId('open-detail').click();
    d = dialog(page);
    await expect(d.getByTestId('vd-registry-name')).toContainText('官方不同名稱有限公司');
    await expect(d.getByTestId('vd-registry-name')).toContainText('與廠商名稱不符');
    await d.getByTestId('vd-close').click();
    // 重新查核：未查核 → 已核對；廠商名稱等資料不動
    await search(recheck.name);
    await card(recheck.name).getByTestId('open-detail').click();
    d = dialog(page);
    await expect(d.getByTestId('vd-registry-badge')).toHaveText('未查核');
    const before = (await db().from('ga_vendors').select('*').eq('id', recheck.id).single()).data as any;
    await d.getByTestId('vd-registry-recheck').click();
    await expect(d.getByTestId('vd-notice')).toContainText('重新查核');
    await expect(d.getByTestId('vd-registry-badge')).toContainText('已核對官方登記');
    await expect(d.getByTestId('vd-registry-name')).toContainText('台灣電力股份有限公司');
    const after = (await db().from('ga_vendors').select('*').eq('id', recheck.id).single()).data as any;
    expect(after).toMatchObject({ name: before.name, alias: before.alias, tax_id: '03795904', registry_status: 'MATCH' });
    expect(after.updated_at).toBe(before.updated_at);
    expect(await noPageOverflow(page)).toBe(true);
    await d.getByTestId('vd-close').click();
    expect(noConsole(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('4 編輯既有廠商：開啟時只顯示提示、不自動帶入空白欄位；統編本來就檢查碼錯誤、沒改統編仍可儲存；改了統編才帶入，換成檢查碼錯誤時舊的「已帶入」說明會清掉', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const badTax = await freshInvalidTaxId();
  const goodTax = await freshValidTaxId();
  FIXED[goodTax] = lookup(goodTax, 'FOUND', { source: 'FIA_BIZ', name: '台灣電力股份有限公司', address: '臺北市中正區羅斯福路3段242號', status_desc: '營業中（稅籍有效）' });
  const bad = await seedGa6Vendor('REG-EDIT-BAD', { tax_id: badTax });
  const good = await seedGa6Vendor('REG-EDIT-GOOD', { tax_id: goodTax });
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  await stubRegistry(page);
  try {
    await openGaCenter(page);
    await nav(page, '廠商資料');
    const edit = async (name: string) => {
      await vis(page, 'vendor-search').fill(name);
      const card = page.locator('[data-testid="vendor-card"]:visible', { hasText: name });
      await expect(card).toHaveCount(1);
      await card.getByTestId('open-detail').click();
      await dialog(page).getByTestId('vd-edit').click();
      const d = dialog(page);
      await expect(d.getByTestId('vendor-form')).toBeVisible();
      return d;
    };
    // 本來就檢查碼錯誤、統編沒改：提示講清楚「不改統編仍可儲存」，真的可以存
    let d = await edit(bad.name);
    await expect(d.getByTestId('vf-reg-summary')).toHaveAttribute('data-status', 'CHECKSUM_INVALID');
    await expect(d.getByTestId('vf-reg-summary')).toContainText('不改統編仍可儲存');
    await d.getByTestId('vf-next').click();
    for (let i = 0; i < 2; i += 1) await d.getByTestId('vf-next').click();
    await d.getByTestId('vf-save').click();
    await expect(vis(page, 'vendor-saved')).toContainText(bad.name);
    expect(await vrow(bad.name)).toMatchObject({ tax_id: badTax, registry_status: 'CHECKSUM_INVALID' });
    // 官方有登記、統編沒改：地址原本是空的，開啟表單不會被自動填入
    d = await edit(good.name);
    await expect(d.getByTestId('vf-reg-summary')).toContainText('✓ 台灣電力股份有限公司');
    await expect(d.getByTestId('vf-address')).toHaveValue('');
    await expect(d.getByTestId('vf-reg-filled')).toHaveCount(0);
    // 使用者改了統編才帶入空白欄位，並出現「已帶入」說明；再換成檢查碼錯誤的號碼，說明跟著清掉
    await d.getByTestId('vf-tax').fill('04860092');
    await expect(d.getByTestId('vf-address')).toHaveValue('新北市板橋區新民里縣民大道二段1號');
    await expect(d.getByTestId('vf-city')).toHaveValue('新北市');
    await expect(d.getByTestId('vf-district')).toHaveValue('板橋區');
    await expect(d.getByTestId('vf-reg-filled')).toContainText('地址');
    await d.getByTestId('vf-tax').fill('12345679');
    await expect(d.getByTestId('vf-reg-summary')).toHaveAttribute('data-status', 'CHECKSUM_INVALID');
    await expect(d.getByTestId('vf-reg-summary')).not.toContainText('不改統編仍可儲存'); // 改過統編，要擋
    await expect(d.getByTestId('vf-reg-filled')).toHaveCount(0);
    expect(await noPageOverflow(page)).toBe(true);
    await d.getByTestId('vf-cancel').click();
    expect(noConsole(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('5 舊回應不會蓋掉新回應；發票抬頭「改用官方名稱」；沒有查詢權限（403）不顯示「暫時無法查核」', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  // 先輸入的統編回應很慢（1.5 秒），後輸入的很快：畫面最後一定是後輸入的結果
  let forbid = false;
  await page.route('**/api/workspace/general-affairs/tax-registry/*', async (route) => {
    const ban = route.request().url().split('/').pop()!.split('?')[0];
    if (forbid) return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: '沒有查詢統一編號的權限' }) });
    if (ban === '03795904') await new Promise((r) => setTimeout(r, 1500));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(FIXED[ban] ?? lookup(ban, 'NOT_FOUND')) });
  });
  try {
    await openGaCenter(page);
    await nav(page, '廠商資料');
    await vis(page, 'new-vendor').click();
    const d = dialog(page);
    await d.getByTestId('vf-name').fill('甲公司');
    await d.getByTestId('vf-tax').fill('03795904'); // 回應慢
    await page.waitForTimeout(700); // 過了防抖，請求已送出但還沒回
    await d.getByTestId('vf-tax').fill('04860092'); // 回應快
    await expect(d.getByTestId('vf-reg-summary')).toContainText('總機構 03795904');
    await page.waitForTimeout(1800); // 等慢的那個回來
    await expect(d.getByTestId('vf-reg-summary')).toContainText('台北南區營業處');
    // 發票抬頭改用官方名稱：到「合作與帳務」填一個不同的抬頭，回第一步換統編，按「發票抬頭改用官方名稱」
    await d.getByTestId('vf-step-3').click();
    await d.getByTestId('vf-billing-title').fill('我的發票抬頭');
    await d.getByTestId('vf-step-0').click();
    await d.getByTestId('vf-tax').fill('28453101');
    await expect(d.getByTestId('vf-reg-mismatch')).toContainText('官方名稱是「日興隆纖維有限公司」');
    await d.getByTestId('vf-reg-use-billing-title').click();
    await d.getByTestId('vf-step-3').click();
    await expect(d.getByTestId('vf-billing-title')).toHaveValue('日興隆纖維有限公司');
    await d.getByTestId('vf-step-0').click();
    // 沒有查詢權限（403）：不是「政府網站連不上」，不顯示那句話，也不影響儲存
    forbid = true;
    await d.getByTestId('vf-tax').fill('03795904');
    await page.waitForTimeout(1200);
    await expect(d.getByTestId('vf-reg-failed')).toHaveCount(0);
    await expect(d.getByTestId('vf-reg-summary')).toHaveCount(0);
    expect(await noPageOverflow(page)).toBe(true);
    await d.getByTestId('vf-cancel').click();
    expect(noConsole(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
