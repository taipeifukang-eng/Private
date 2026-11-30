import { expect, test, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { noPageOverflow, openGaCenter, pageForUser } from '../support/g01-ui';
import { vis } from '../support/g18-journey';
import { adminDb, assertGaBaseline } from '../support/m7m8-fixtures';
import { cleanupGaup, setupGaupUsers, type GaupUser } from '../support/g46-fixtures';
import { cleanupGaib1, gaib1Name } from '../support/gaib1-fixtures';
import { heading, navTo } from '../support/gaib1-ui';

// 廠商統編官方查核（e2e）：請款設定的買受人公司。用 Playwright route 攔截瀏覽器對 tax-registry 的查詢，回固定結果，不依賴政府網站。
// 新增公司輸入統編即時查詢、名稱空白時帶入官方名稱、已填名稱不覆蓋且可改用官方名稱、檢查碼錯誤擋下。每個畫面檢查沒有橫向溢出與 console 錯誤。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

let users: Record<string, GaupUser> = {};
let teardown: () => Promise<string[]> = async () => [];
let clerkState: any;
const db = () => adminDb();
const noConsole = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const lookup = (ban: string, status: string, extra: Record<string, unknown> = {}) => ({ data: { status, ban, source: null, name: null, address: null, hq_tax_id: null, hq_name: null, status_desc: null, ...extra }, checksum_ok: status !== 'CHECKSUM_INVALID' });
const FIXED: Record<string, any> = {
  '03795904': lookup('03795904', 'FOUND', { source: 'FIA_BIZ', name: '台灣電力股份有限公司', address: '臺北市中正區羅斯福路3段242號', status_desc: '營業中（稅籍有效）' }),
  '04860092': lookup('04860092', 'FOUND', { source: 'FIA_BIZ', name: '台灣電力股份有限公司台北南區營業處', address: '新北市板橋區新民里縣民大道二段1號', hq_tax_id: '03795904', hq_name: '台灣電力股份有限公司' }),
};
async function stubRegistry(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.route('**/api/workspace/general-affairs/tax-registry/*', async (route) => {
    const ban = route.request().url().split('/').pop()!.split('?')[0];
    seen.push(ban);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(FIXED[ban] ?? lookup(ban, 'NOT_FOUND')) });
  });
  return seen;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = [...(await cleanupGaup()), ...(await cleanupGaib1())];
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupGaupUsers(['ga45_clerk']);
  users = made.users;
  teardown = made.teardown;
  const c = await apiForUser(users.ga45_clerk as any);
  clerkState = await c.storageState();
  await c.dispose();
});
test.afterAll(async () => {
  expect(await cleanupGaib1(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

test('請款設定買受人公司：統編即時查核、名稱空白帶入官方名稱、已填名稱不覆蓋、檢查碼錯誤擋下', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const { ctx, page, errors } = await pageForUser(browser, clerkState, testInfo);
  await stubRegistry(page);
  try {
    await openGaCenter(page);
    await navTo(page, '請款單');
    await expect(heading(page, '請款單')).toBeVisible();
    await vis(page, 'pr-settings').click();
    const form = vis(page, 'pay-settings-form');
    await expect(form).toBeVisible();
    // 名稱空白 → 帶入官方名稱
    await form.getByTestId('ps-company-new-tax').fill('03795904');
    await expect(form.getByTestId('ps-company-new-reg-summary')).toContainText('✓ 台灣電力股份有限公司');
    await expect(form.getByTestId('ps-company-new-name')).toHaveValue('台灣電力股份有限公司');
    // 已填名稱不覆蓋，提示並可改用官方名稱
    const mine = gaib1Name('買受人UI');
    await form.getByTestId('ps-company-new-name').fill(mine);
    await form.getByTestId('ps-company-new-tax').fill('04860092');
    await expect(form.getByTestId('ps-company-new-reg-summary')).toContainText('總機構 03795904');
    await expect(form.getByTestId('ps-company-new-name')).toHaveValue(mine);
    await expect(form.getByTestId('ps-company-new-reg-mismatch')).toContainText('官方名稱是');
    await form.getByTestId('ps-company-new-reg-use-name').click();
    await expect(form.getByTestId('ps-company-new-name')).toHaveValue('台灣電力股份有限公司台北南區營業處');
    // 檢查碼錯誤：即時提示，新增被擋（沒有送出任何 API）
    const badName = gaib1Name('檢查碼錯誤');
    await form.getByTestId('ps-company-new-name').fill(badName);
    await form.getByTestId('ps-company-new-tax').fill('12345678');
    await expect(form.getByTestId('ps-company-new-reg-summary')).toContainText('檢查碼');
    await form.getByTestId('ps-company-add').click();
    await expect(form.getByTestId('ps-company-error')).toContainText('檢查碼');
    expect((await db().from('ga_buyer_companies').select('id').eq('name', badName)).data).toEqual([]);
    expect(await noPageOverflow(page)).toBe(true);
    await form.getByTestId('ps-close').click();
    expect(noConsole(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
