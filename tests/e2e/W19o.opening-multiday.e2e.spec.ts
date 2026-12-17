import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { loginAs } from '../support/auth';
import { openFromMenu } from '../support/m3-fixtures';
import {
  adminDb,
  apiForUser,
  campaignRow,
  deleteRunData,
  m5Name,
  scheduleDateLists,
  seedEvent,
  setupM5Users,
  stores,
  type M5User,
} from '../support/m5-fixtures';

// 開幕活動多天排程 e2e（桌機 1920×1080）：活動管理者建立開幕活動 → 加兩間門市（連續 2 天／跳天 3 天）
// → 看到提醒但不阻擋 → 發布 → 店長指派支援人員分天、同人同日衝突被擋 → 店長／督導在活動檢視看到全部日期。
// 資料只用 VW/ZT 測試門市與 2099 年，名稱帶「[自動測試]M5 <runId>」；結束時 deleteRunData 清除。

const SHOT_DIR = process.env.OPENING_SHOT_DIR || 'C:/Users/user/AppData/Local/Temp/claude/s/002623462883/scratchpad/opening-shots';
const VIEWPORT = { width: 1920, height: 1080 };
const consoleErrors: string[] = [];
const layoutIssues: string[] = [];

let users: Record<string, M5User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let campaignId = '';
const campaignName = () => m5Name('開幕多天');

test.beforeAll(async () => {
  test.setTimeout(240_000);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const s = await setupM5Users(['w20_mgr_support', 'opening_mgr_zt01', 'w20_sup_full']);
  users = s.users;
  teardownUsers = s.teardown;
  await seedEvent('2099-07-12', { blocked: true, tag: 'opening-blocked' });
});
test.afterAll(async () => {
  await deleteRunData();
  expect(await teardownUsers(), '清除帳號').toEqual([]);
  fs.writeFileSync(path.join(SHOT_DIR, 'console-and-layout.json'), JSON.stringify({ consoleErrors, layoutIssues }, null, 2));
});

function watch(page: Page, who: string) {
  page.on('pageerror', (e) => consoleErrors.push(`[${who}] pageerror: ${String(e)}`));
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(`[${who}] console.error: ${m.text()}`));
}
async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => (document as any).fonts?.ready);
}
async function shot(page: Page, name: string, fullPage = false) {
  await settle(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 1) layoutIssues.push(`${name}: 頁面水平溢出 ${overflow}px`);
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage });
}
async function contextFor(browser: Browser, key: string): Promise<BrowserContext> {
  const api = await apiForUser(users[key]);
  const state = await api.storageState();
  await api.dispose();
  return browser.newContext({ baseURL: 'http://localhost:3002', storageState: state, viewport: VIEWPORT });
}
async function openDetail(page: Page, name: string) {
  await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
  await page.waitForSelector('.menu-toggle');
  await page.click('.menu-toggle');
  await page.locator('.workspace-menu button.catalog-item[title="活動檢視"]').click();
  await expect(page.getByRole('heading', { name: '活動檢視', exact: true })).toBeVisible();
  await page.getByTestId('year-2099').click();
  await page.getByTestId('activity-card').filter({ hasText: name }).getByTestId('open-activity').click();
  await expect(page.getByTestId('activity-view-detail').getByRole('heading', { name, level: 3 })).toBeVisible({ timeout: 30_000 });
}

test('開幕多天：建立 → 兩間門市多天排程與提醒 → 發布 → 支援分天與衝突 → 店長督導檢視', async ({ browser, isMobile }) => {
  test.skip(!!isMobile, '桌機 1920×1080 劇本');
  test.setTimeout(480_000);
  const db = adminDb();
  const s = await stores();

  // ---------- 1. 活動管理者建立開幕活動 ----------
  const adminCtx = await loginAs(browser, 'admin');
  const admin = await adminCtx.newPage();
  await admin.setViewportSize(VIEWPORT);
  admin.setDefaultTimeout(20_000);
  watch(admin, 'admin');
  await openFromMenu(admin, '活動管理');
  await expect(admin.getByRole('heading', { name: '活動管理', exact: true })).toBeVisible();
  // 類型篩選有「開幕」
  await expect(admin.getByLabel('活動類型').first().locator('option', { hasText: '開幕' })).toHaveCount(1);
  await admin.getByRole('button', { name: '新增活動' }).click();
  const dlg = admin.getByRole('dialog', { name: '新增活動' });
  await dlg.getByLabel(/活動名稱/).fill(campaignName());
  await dlg.getByLabel(/開始日期/).fill('2099-07-01');
  await dlg.getByLabel(/結束日期/).fill('2099-07-31');
  await dlg.getByLabel('活動類型').selectOption('opening');
  await dlg.getByRole('button', { name: '儲存活動' }).click();
  await expect(dlg).toHaveCount(0);
  const row = admin.getByRole('row').filter({ hasText: campaignName() });
  await admin.getByRole('searchbox', { name: '活動名稱' }).fill(campaignName());
  await admin.getByRole('button', { name: '查詢' }).click();
  await expect(row).toContainText('開幕');
  campaignId = ((await db.from('campaigns').select('id,campaign_type').eq('name', campaignName()).single()).data as any).id;
  expect((await campaignRow(campaignId)).campaign_type).toBe('opening');

  // ---------- 2. 排程：兩間門市 ----------
  await row.getByRole('button', { name: '活動規劃／排程' }).click();
  await expect(admin.getByRole('heading', { name: campaignName(), exact: true })).toBeVisible();
  await expect(admin.getByText('正在讀取活動規劃…')).toHaveCount(0);
  await expect(admin.getByRole('button', { name: '自動排程' })).toHaveCount(0); // S5：開幕沒有自動排程
  await expect(admin.getByText('開幕活動不做自動排程')).toBeVisible();

  // ZT01：預設起日＋隔天，連續 2 天（07-09、07-10）
  await admin.getByLabel('安排門市', { exact: true }).selectOption({ label: `ZT01 ${s.ZT01.name}` });
  await admin.getByLabel('起始日期').fill('2099-07-09');
  await expect(admin.getByLabel('天數', { exact: true })).toHaveValue('2');
  await admin.getByRole('button', { name: '安排／移動門市' }).click();
  await expect(admin.getByLabel(`${s.ZT01.name} 第 2 天`)).toHaveValue('2099-07-10');

  // ZT02：3 天，改成跳天（07-10、07-12、07-14）；07-10 與同督導的 ZT01 同天、07-12 是禁止日
  await admin.getByLabel('安排門市', { exact: true }).selectOption({ label: `ZT02 ${s.ZT02.name}` });
  await admin.getByLabel('起始日期').fill('2099-07-10');
  await admin.getByLabel('天數', { exact: true }).selectOption('3');
  await admin.getByRole('button', { name: '安排／移動門市' }).click();
  const day2 = admin.getByLabel(`${s.ZT02.name} 第 2 天`);
  await expect(day2).toHaveValue('2099-07-11');
  await day2.fill('2099-07-14');
  await day2.dispatchEvent('change');
  await expect(admin.getByLabel(`${s.ZT02.name} 第 2 天`)).toHaveValue('2099-07-12');
  await expect(admin.getByLabel(`${s.ZT02.name} 第 3 天`)).toHaveValue('2099-07-14');

  // 提醒（不阻擋）
  const warn = admin.getByTestId('opening-warnings');
  await expect(warn).toBeVisible();
  const warnText = await warn.innerText();
  expect(warnText, '同督導同天提醒').toMatch(/督導|同一天/);
  expect(warnText, '禁止日提醒').toMatch(/禁止|07-12/);
  await admin.getByRole('region', { name: '已安排門市日期' }).scrollIntoViewIfNeeded();
  await admin.evaluate(() => document.querySelector('.opening-panel')?.scrollIntoView({ block: 'start' }));
  await shot(admin, '02-門市日期設定與提醒.png');

  // 月曆：每一天都有門市卡片＋「開幕 第 n／N 天」
  await expect(admin.locator('.scheduled').filter({ hasText: '第 1／2 天' })).toHaveCount(1);
  await expect(admin.locator('.scheduled').filter({ hasText: '第 2／2 天' })).toHaveCount(1);
  await expect(admin.locator('.scheduled').filter({ hasText: '第 1／3 天' })).toHaveCount(1);
  await expect(admin.locator('.scheduled').filter({ hasText: '第 3／3 天' })).toHaveCount(1);
  expect(await admin.locator('.scheduled').count()).toBe(5);

  // 儲存（提醒不阻擋）
  await admin.getByRole('button', { name: '儲存所有排程變更' }).click();
  const confirm = admin.getByRole('dialog', { name: '儲存所有排程變更？' });
  await expect(confirm).toContainText('共 5 個活動日');
  await confirm.getByRole('button', { name: '確認' }).click();
  await expect(confirm).toHaveCount(0);
  await expect.poll(async () => await scheduleDateLists(campaignId)).toEqual({ ZT01: ['2099-07-09', '2099-07-10'], ZT02: ['2099-07-10', '2099-07-12', '2099-07-14'] });
  const sched = ((await db.from('campaign_schedules').select('activity_date,store_id').eq('campaign_id', campaignId)).data || []) as any[];
  expect(sched.find((r) => r.store_id === s.ZT01.id).activity_date).toBe('2099-07-09'); // S2：activity_date = 最早日
  expect(sched.find((r) => r.store_id === s.ZT02.id).activity_date).toBe('2099-07-10');
  await admin.getByRole('button', { name: '重新整理' }).click();
  await expect(admin.getByText('正在讀取活動規劃…')).toHaveCount(0);
  // 頁首（行事曆首屏）
  await admin.evaluate(() => window.scrollTo(0, 0));
  await shot(admin, '01-開幕行事曆首屏.png');
  await admin.evaluate(() => document.querySelector('.month')?.scrollIntoView({ block: 'start' }));
  await shot(admin, '01b-開幕行事曆月曆.png');

  // 門市規劃頁顯示全部日期
  await admin.getByRole('button', { name: '門市細節／人力' }).click();
  await expect(admin.locator('tr', { hasText: `ZT01 ${s.ZT01.name}` })).toContainText('2099-07-09、2099-07-10');
  await expect(admin.locator('tr', { hasText: `ZT02 ${s.ZT02.name}` })).toContainText('2099-07-10、2099-07-12、2099-07-14');

  // ---------- 3. 發布 ----------
  await admin.getByRole('button', { name: '活動排程' }).click();
  await admin.getByRole('button', { name: '發布給督導' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: '確認更新' }).click();
  await expect(admin.getByRole('dialog')).toHaveCount(0);
  await admin.getByRole('button', { name: '發布給店長' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: '確認更新' }).click();
  await expect(admin.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await campaignRow(campaignId)).published_to_store_managers).toBe(true);
  expect((await campaignRow(campaignId)).published_to_supervisors).toBe(true);

  // 支援需求：ZT01、ZT02 都請 VW001 出人（舊版由門市規劃頁建立，這裡直接寫入以聚焦分天指派）
  const reqs = ((await db.from('campaign_support_requests').insert([
    { campaign_id: campaignId, requesting_store_id: s.ZT01.id, supporting_store_id: s.VW001.id, requested_count: 2 },
    { campaign_id: campaignId, requesting_store_id: s.ZT02.id, supporting_store_id: s.VW001.id, requested_count: 2 },
  ]).select('id,requesting_store_id')).data || []) as any[];
  const reqZT01 = reqs.find((r) => r.requesting_store_id === s.ZT01.id).id as string;
  const reqZT02 = reqs.find((r) => r.requesting_store_id === s.ZT02.id).id as string;

  // ---------- 4. VW001 店長：支援人員分天、同人同日衝突 ----------
  const mgrCtx = await contextFor(browser, 'w20_mgr_support');
  const mgr = await mgrCtx.newPage();
  watch(mgr, 'VW001店長');
  mgr.setDefaultTimeout(20_000);
  await openDetail(mgr, campaignName());
  await mgr.getByTestId('btn-support').click();
  const sd = mgr.getByRole('dialog').first();
  await expect(sd.getByRole('heading', { name: '支援請求管理' })).toBeVisible();
  const reqRow1 = sd.locator(`tr[data-request="${reqZT01}"]`);
  const reqRow2 = sd.locator(`tr[data-request="${reqZT02}"]`);
  await expect(reqRow1).toContainText('2099-07-09、2099-07-10');

  async function addPerson(code: string) {
    await sd.getByLabel('搜尋員編或姓名').fill(code);
    await sd.getByRole('button', { name: '搜尋人員' }).click();
    await sd.locator('.results button').filter({ hasText: code }).first().click();
  }
  // ZT01：FK1280 只支援 07-10 這一天
  await reqRow1.getByTestId('assign-start').click();
  await addPerson('FK1280');
  const personRow = sd.getByTestId('assigned-row').filter({ hasText: 'FK1280' });
  await expect(personRow.locator('input[type=checkbox]')).toHaveCount(2); // 預設全選
  await expect(personRow.locator('input[type=checkbox]:checked')).toHaveCount(2);
  await personRow.getByLabel('07-09').uncheck();
  await expect(personRow.locator('input[type=checkbox]:checked')).toHaveCount(1);
  await sd.getByTestId('assign-save').click();
  await expect(sd.getByRole('status').filter({ hasText: '已儲存支援指派' })).toBeVisible();
  await expect(reqRow1).toContainText('支援日：07-10');
  const stored1 = ((await db.from('campaign_support_staff').select('employee_code,support_dates').eq('support_request_id', reqZT01)).data || []) as any[];
  expect(stored1.map((r) => [r.employee_code, (r.support_dates || []).map((d: string) => d.slice(0, 10))])).toEqual([['FK1280', ['2099-07-10']]]);

  // ZT02：同一人預設全選（含 07-10）→ 即時提醒衝突；儲存被伺服器擋下
  await reqRow2.getByTestId('assign-start').click();
  await addPerson('FK1280');
  const conflict = sd.getByTestId('support-conflict');
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText('2099-07-10');
  await shot(mgr, '03-支援分天指派與衝突提示.png');
  await sd.getByTestId('assign-save').click();
  await expect(sd.getByRole('alert').filter({ hasText: /FK1280|不能|衝突/ }).first()).toBeVisible();
  expect(((await db.from('campaign_support_staff').select('id').eq('support_request_id', reqZT02)).data || []).length, '衝突不得寫入').toBe(0);
  // 取消 07-10 後即可儲存：支援日 07-12、07-14
  const personRow2 = sd.getByTestId('assigned-row').filter({ hasText: 'FK1280' });
  await personRow2.getByLabel('07-10').uncheck();
  await expect(sd.getByTestId('support-conflict')).toHaveCount(0);
  await sd.getByTestId('assign-save').click();
  await expect(sd.getByRole('status').filter({ hasText: '已儲存支援指派' })).toBeVisible();
  await expect(reqRow2).toContainText('支援日：07-12、07-14');
  await shot(mgr, '03b-支援分天指派完成.png');
  await mgrCtx.close();

  // ---------- 5. 店長（ZT01）與督導在活動檢視看到多天 ----------
  const zt01Ctx = await contextFor(browser, 'opening_mgr_zt01');
  const zt01 = await zt01Ctx.newPage();
  watch(zt01, 'ZT01店長');
  zt01.setDefaultTimeout(20_000);
  await openDetail(zt01, campaignName());
  const detail = zt01.getByTestId('activity-view-detail');
  await expect(detail).toContainText('07-09');
  await expect(detail).toContainText('07-10');
  await expect(detail).toContainText(/第 1／2 天/);
  await expect(detail).toContainText(/第 2／2 天/);
  await shot(zt01, '04-店長活動檢視多天.png');
  await zt01Ctx.close();

  const supCtx = await contextFor(browser, 'w20_sup_full');
  const sup = await supCtx.newPage();
  watch(sup, '督導');
  sup.setDefaultTimeout(20_000);
  await openDetail(sup, campaignName());
  const sdetail = sup.getByTestId('activity-view-detail');
  await expect(sdetail).toContainText('07-09');
  await expect(sdetail).toContainText('07-10');
  await expect(sdetail).toContainText(/開幕/);
  await shot(sup, '05-督導活動檢視多天.png');
  await supCtx.close();
  await adminCtx.close();

  expect(consoleErrors.filter((e) => !/Failed to load resource/.test(e)), consoleErrors.join('\n')).toEqual([]);
});
