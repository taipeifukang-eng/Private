import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { loginAs } from '../support/auth';
import { openFromMenu } from '../support/m3-fixtures';
import {
  adminDb,
  apiForUser,
  deleteRunData,
  m5Name,
  scheduleDateLists,
  seedCampaign,
  seedOpeningSchedules,
  seedSchedules,
  setupM5Users,
  stores,
  type M5User,
} from '../support/m5-fixtures';

// 開幕活動後續 e2e（桌機 1920×1080）：F1 跨活動提醒（排程頁、支援指派）與 F3 縮減日期前確認。
// 資料只用 VW/ZT 測試門市與 2099 年，名稱帶「[自動測試]M5 <runId>」；結束時 deleteRunData 清除（子表 cascade）。
// 員工 FK1280 為 DEV 既有員工（只讀搜尋）；W19PS02 為只存在於支援指派列的假員編。

const SHOT_DIR = process.env.OPENING_SHOT_DIR || 'C:/Users/user/AppData/Local/Temp/claude/s/002623462883/scratchpad/opening-shots-2';
const VIEWPORT = { width: 1920, height: 1080 };
const consoleErrors: string[] = [];
const layoutIssues: string[] = [];

let users: Record<string, M5User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];

test.beforeAll(async () => {
  test.setTimeout(240_000);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const s = await setupM5Users(['w20_mgr_support']);
  users = s.users;
  teardownUsers = s.teardown;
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
async function shot(page: Page, name: string) {
  await settle(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 1) layoutIssues.push(`${name}: 頁面水平溢出 ${overflow}px`);
  await page.screenshot({ path: path.join(SHOT_DIR, name) });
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

test('開幕後續：跨活動提醒（排程／支援）可存、同活動同人同日仍 409、縮減日期前確認', async ({ browser, isMobile }) => {
  test.skip(!!isMobile, '桌機 1920×1080 劇本');
  test.setTimeout(480_000);
  const db = adminDb();
  const s = await stores();

  // ---------- 種資料 ----------
  const opening = await seedCampaign({ tag: '開幕跨活動', start: '2099-07-01', end: '2099-07-31', type: 'opening', publish: { sup: true, sm: true } });
  const promo = await seedCampaign({ tag: '促銷同督導', start: '2099-07-01', end: '2099-07-31', type: 'promotion', publish: { sup: true, sm: true } });
  await seedOpeningSchedules(opening.id, [['ZT01', ['2099-07-09', '2099-07-10']], ['ZT02', ['2099-07-10', '2099-07-14', '2099-07-16']], ['ZT03', ['2099-07-10']]]);
  // 促銷：ZT02 排 07-09（與開幕 ZT01 的 07-09 同督導）；ZT03 排 07-14 並由 VW001 出人 FK1280 支援 07-14
  await seedSchedules(promo.id, [['ZT02', '2099-07-09'], ['ZT03', '2099-07-14']]);
  const pReq = ((await db.from('campaign_support_requests').insert({ campaign_id: promo.id, requesting_store_id: s.ZT03.id, supporting_store_id: s.VW001.id, requested_count: 1 }).select('id').single()).data as any).id as string;
  expect((await db.from('campaign_support_staff').insert({ support_request_id: pReq, campaign_id: promo.id, requesting_store_id: s.ZT03.id, supporting_store_id: s.VW001.id, employee_code: 'FK1280', employee_name: 'FK1280', position: '店員', sort_order: 0, support_dates: ['2099-07-14'] })).error).toBeNull();
  // 開幕：ZT01 本店人員 FK1280（07-09、07-10 都在店）；支援需求 ZT01／ZT02／ZT03 由 VW001 出人
  expect((await db.from('campaign_store_own_staff').insert({ campaign_id: opening.id, store_id: s.ZT01.id, employee_code: 'FK1280', employee_name: 'FK1280', sort_order: 0 })).error).toBeNull();
  const reqs = ((await db.from('campaign_support_requests').insert([
    { campaign_id: opening.id, requesting_store_id: s.ZT01.id, supporting_store_id: s.VW001.id, requested_count: 2 },
    { campaign_id: opening.id, requesting_store_id: s.ZT02.id, supporting_store_id: s.VW001.id, requested_count: 2 },
    { campaign_id: opening.id, requesting_store_id: s.ZT03.id, supporting_store_id: s.VW001.id, requested_count: 2 },
  ]).select('id,requesting_store_id')).data || []) as any[];
  const reqOf = (code: string) => reqs.find((r) => r.requesting_store_id === s[code].id).id as string;
  // ZT01 已有支援人員 W19PS02（只支援 07-09）：縮減 ZT01 的 07-09 後會整筆移除
  expect((await db.from('campaign_support_staff').insert({ support_request_id: reqOf('ZT01'), campaign_id: opening.id, requesting_store_id: s.ZT01.id, supporting_store_id: s.VW001.id, employee_code: 'W19PS02', employee_name: 'W19縮減移除', position: '店員', sort_order: 0, support_dates: ['2099-07-09'] })).error).toBeNull();

  // ---------- 1. F1(a) 排程頁跨活動提醒（可存） ----------
  const adminCtx = await loginAs(browser, 'admin');
  const admin = await adminCtx.newPage();
  await admin.setViewportSize(VIEWPORT);
  admin.setDefaultTimeout(20_000);
  watch(admin, 'admin');
  await openFromMenu(admin, '活動管理');
  await admin.getByRole('searchbox', { name: '活動名稱' }).fill(opening.name);
  await admin.getByRole('button', { name: '查詢' }).click();
  await admin.getByRole('row').filter({ hasText: opening.name }).getByRole('button', { name: '活動規劃／排程' }).click();
  await expect(admin.getByRole('heading', { name: opening.name, exact: true })).toBeVisible();
  await expect(admin.getByText('正在讀取活動規劃…')).toHaveCount(0);
  const warn = admin.getByTestId('opening-warnings');
  await expect(warn).toBeVisible();
  await expect(warn).toContainText(promo.name); // 活動名稱
  await expect(warn).toContainText(s.ZT02.name); // 其他活動的門市
  await expect(warn).toContainText('07-09'); // 日期
  const warnText = await warn.innerText();
  await admin.evaluate(() => document.querySelector('.opening-panel')?.scrollIntoView({ block: 'start' }));
  await shot(admin, '01-跨活動排程提醒.png');

  // 沒有縮減日期：加一天再存 → 確認視窗沒有影響清單，且可存（提醒不阻擋）；先不存，返回後把多的一天移掉
  const rowOf = (code: string) => admin.locator(`.opening-row[data-store="${s[code].id}"]`);
  await rowOf('ZT03').getByRole('button', { name: '加一天' }).click();
  await admin.getByRole('button', { name: '儲存所有排程變更' }).click();
  const confirm0 = admin.getByRole('dialog', { name: '儲存所有排程變更？' });
  await expect(confirm0).toBeVisible();
  await expect(confirm0.getByTestId('shrink-impact')).toHaveCount(0);
  await expect(confirm0.getByRole('button', { name: '確認', exact: true })).toBeVisible();
  await confirm0.getByRole('button', { name: '返回' }).click();
  await rowOf('ZT03').getByRole('button', { name: '移除第 2 天' }).click();
  await expect(rowOf('ZT03').locator('input[type=date]')).toHaveCount(1);

  // ---------- 2. F1(b) 支援提醒（可存）＋ F1(c) 同活動同人同日 409 ----------
  const mgrCtx = await contextFor(browser, 'w20_mgr_support');
  const mgr = await mgrCtx.newPage();
  watch(mgr, 'VW001店長');
  mgr.setDefaultTimeout(20_000);
  const apiCalls: string[] = [];
  mgr.on('request', (r) => r.url().includes('crossWarnings') && apiCalls.push(r.url()));
  await openDetail(mgr, opening.name);
  await mgr.getByTestId('btn-support').click();
  const sd = mgr.getByRole('dialog').first();
  await expect(sd.getByRole('heading', { name: '支援請求管理' })).toBeVisible();
  const row2 = sd.locator(`tr[data-request="${reqOf('ZT02')}"]`);
  const row3 = sd.locator(`tr[data-request="${reqOf('ZT03')}"]`);
  async function addPerson(code: string) {
    await sd.getByLabel('搜尋員編或姓名').fill(code);
    await sd.getByRole('button', { name: '搜尋人員' }).click();
    await sd.locator('.results button').filter({ hasText: code }).first().click();
  }
  await row2.getByTestId('assign-start').click();
  await addPerson('FK1280');
  const cross = sd.getByTestId('support-cross-warning');
  await expect(cross).toHaveCount(2);
  const crossText = (await cross.allInnerTexts()).join('\n');
  expect(crossText, '其他活動支援').toContain(promo.name);
  expect(crossText).toContain('2099-07-14');
  expect(crossText, '本活動本店人員').toContain('本店人員');
  expect(crossText).toContain('2099-07-10');
  await expect(sd.getByTestId('support-conflict')).toHaveCount(0);
  await shot(mgr, '02-支援跨活動提醒.png');
  // 不是每次按鍵都打 API：開啟編輯器沒有人（0 次）→ 加人時補查 1 次
  expect(apiCalls.length, `crossWarnings 呼叫次數 ${apiCalls.join(' | ')}`).toBeLessThanOrEqual(2);
  await sd.getByTestId('assigned-row').filter({ hasText: 'FK1280' }).getByLabel('07-16').uncheck(); // 只支援 07-10、07-14（部分日）
  await sd.getByTestId('assign-save').click();
  await expect(sd.getByRole('status').filter({ hasText: '已儲存支援指派' })).toBeVisible();
  const stored = ((await db.from('campaign_support_staff').select('employee_code,support_dates').eq('support_request_id', reqOf('ZT02'))).data || []) as any[];
  expect(stored.map((r) => [r.employee_code, (r.support_dates || []).map((d: string) => d.slice(0, 10))])).toEqual([['FK1280', ['2099-07-10', '2099-07-14']]]);

  // 同活動同人同日：ZT03 07-10 與 ZT02 07-10 → 即時衝突提示，伺服器 409 擋下
  await row3.getByTestId('assign-start').click();
  await addPerson('FK1280');
  await expect(sd.getByTestId('support-conflict')).toContainText('2099-07-10');
  await sd.getByTestId('assign-save').click();
  await expect(sd.getByRole('alert').filter({ hasText: /FK1280|不能|衝突/ }).first()).toBeVisible();
  expect(((await db.from('campaign_support_staff').select('id').eq('support_request_id', reqOf('ZT03'))).data || []).length, '衝突不得寫入').toBe(0);
  await mgrCtx.close();

  // ---------- 3. F3 縮減日期前確認 ----------
  // 現況：ZT01 [07-09,07-10]（W19PS02 只支援 07-09）、ZT02 [07-10,07-14,07-16]（FK1280 只支援 07-10、07-14）
  const impactResp = admin.waitForResponse((r) => r.url().includes('crossWarnings') && r.url().includes('supportImpact'));
  await admin.getByRole('button', { name: '重新整理' }).click();
  fs.writeFileSync(path.join(SHOT_DIR, 'support-impact-response.json'), JSON.stringify(await (await impactResp).json(), null, 2));
  await expect(admin.getByText('正在讀取活動規劃…')).toHaveCount(0);
  await rowOf('ZT01').getByRole('button', { name: '移除第 1 天' }).click();
  await rowOf('ZT02').getByRole('button', { name: '移除第 2 天' }).click();
  await admin.getByRole('button', { name: '儲存所有排程變更' }).click();
  const confirm = admin.getByRole('dialog', { name: '儲存所有排程變更？' });
  const impact = confirm.getByTestId('shrink-impact');
  await expect(impact).toBeVisible();
  const impactText = await impact.innerText();
  expect(impactText).toContain('W19PS02');
  expect(impactText).toContain('支援指派會被移除');
  expect(impactText).toContain('FK1280');
  expect(impactText).toContain('會少掉 7/14');
  expect(impactText).toContain(s.ZT01.name);
  expect(impactText).toContain(s.ZT02.name);
  expect(impactText, 'ZT03 沒變，不該出現').not.toContain(s.ZT03.name);
  await expect(confirm.getByTestId('shrink-incomplete')).toHaveCount(0);
  await shot(admin, '03-縮減日期確認視窗.png');
  // 返回（不存）→ DB 不變
  await confirm.getByRole('button', { name: '返回' }).click();
  await expect(confirm).toHaveCount(0);
  expect(await scheduleDateLists(opening.id)).toMatchObject({ ZT01: ['2099-07-09', '2099-07-10'], ZT02: ['2099-07-10', '2099-07-14', '2099-07-16'], ZT03: ['2099-07-10'] });
  expect(((await db.from('campaign_support_staff').select('id').eq('support_request_id', reqOf('ZT01'))).data || []).length).toBe(1);
  // 確認 → 存；DB 結果與視窗一致
  await admin.getByRole('button', { name: '儲存所有排程變更' }).click();
  await expect(confirm.getByTestId('shrink-impact')).toBeVisible();
  await confirm.getByRole('button', { name: '確認，仍要儲存' }).click();
  await expect(confirm).toHaveCount(0);
  await expect.poll(async () => await scheduleDateLists(opening.id)).toEqual({ ZT01: ['2099-07-10'], ZT02: ['2099-07-10', '2099-07-16'], ZT03: ['2099-07-10'] });
  expect(((await db.from('campaign_support_staff').select('id').eq('support_request_id', reqOf('ZT01'))).data || []).length, 'W19PS02 整筆移除').toBe(0);
  const after = ((await db.from('campaign_support_staff').select('employee_code,support_dates').eq('support_request_id', reqOf('ZT02'))).data || []) as any[];
  expect(after.map((r) => [r.employee_code, (r.support_dates || []).map((d: string) => d.slice(0, 10))]), 'FK1280 少掉 07-14').toEqual([['FK1280', ['2099-07-10']]]);
  // 存完沒有未儲存變更，儲存鈕停用（不會再跳確認視窗）
  await expect(admin.getByRole('button', { name: '儲存所有排程變更' })).toBeDisabled();
  await adminCtx.close();

  fs.writeFileSync(path.join(SHOT_DIR, 'warning-text.txt'), `${warnText}\n---\n${crossText}\n---\n${impactText}\n`);
  expect(consoleErrors.filter((e) => !/Failed to load resource/.test(e)), consoleErrors.join('\n')).toEqual([]);
});
