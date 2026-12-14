import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { assertGaBaseline } from '../support/m7m8-fixtures';
import type { Persona } from '../support/gaj-fixtures';
import { gaNavTo, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { cleanupDataE, cleanupPersonasE, dayOffset, GAP1E_MARK, mkPersonaE, seedDueEquipment, seedDuePart, seedDueVendor } from '../support/gap1e-fixtures';

// 總務第二批 E 組（補丁 123）畫面：到期提醒看板（桌機與手機 390）、批次標處理狀態、備註、店長只能留備註、清冊匯出、
//   設備清冊的年限到期日欄與篩選、商品主檔的「批次填預設耐用年數」視窗。資料帶 GAP1E- 標記，帳號與角色用 gap1e- 前綴，結束只清自己的。
const SW = 'general_affairs.service_center.access';
const EQ = ['general_affairs.equipment.manage', 'general_affairs.equipment.view'];
const VD = ['general_affairs.vendor.manage', 'general_affairs.vendor.view'];
const DBD = ['general_affairs.due_board.view', 'general_affairs.due_board.manage'];
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

const P: Record<string, Persona> = {};
const E: Record<string, any> = {};
let vendor: any;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  await cleanupPersonasE();
  await cleanupDataE();
  P.ga = await mkPersonaE('ui-ga', [SW, ...EQ, ...VD, ...DBD, 'general_affairs.item_master.manage', 'general_affairs.item_master.view'], { noClient: true });
  P.store = await mkPersonaE('ui-store', [SW, 'general_affairs.request.view_own_store'], { storeCode: 'ZT01', noClient: true });
  vendor = await seedDueVendor('ui-c20', { contract_end_date: dayOffset(20) });
  const tray = await seedDuePart('SCIS', 'ui-tray'); // 剪刀：沒有品類預設年數，也不在建議清單內（TRAY 藥盤建議值已於 2026-12-14 套用為 3 年）;
  const moni = await seedDuePart('MONI', 'ui-moni');
  E.warr = await seedDueEquipment('ZT01', tray.id, 'ui-warr25', { has_warranty: true, warranty_end_date: dayOffset(25) });
  E.warr2 = await seedDueEquipment('ZT01', tray.id, 'ui-warr10', { has_warranty: true, warranty_end_date: dayOffset(10) });
  E.old = await seedDueEquipment('ZT01', tray.id, 'ui-warr-old', { has_warranty: true, warranty_end_date: '2021-06-30' });
  E.retired = await seedDueEquipment('ZT01', tray.id, 'ui-retired', { status: 'RETIRED', has_warranty: true, warranty_end_date: dayOffset(12) });
  const d = dayOffset(60);
  E.life = await seedDueEquipment('ZT01', moni.id, 'ui-life60', { purchased_at: `${Number(d.slice(0, 4)) - 3}${d.slice(4)}` });
  E.nodate = await seedDueEquipment('ZT01', tray.id, 'ui-nodate', { useful_life_years: 3 });
});
test.afterAll(async () => {
  expect(await cleanupPersonasE(Object.values(P)), '清除本組測試身分').toEqual([]);
  expect(await cleanupDataE(), '清除本組測試資料').toEqual([]);
});

const entry = (page: Page, title: string) =>
  page.locator('[data-testid="due-row"]:visible, [data-testid="due-card"]:visible').filter({ hasText: GAP1E_MARK + title });
const isMobile = (page: Page) => (page.viewportSize()?.width || 1440) < 700;

async function openBoard(page: Page) {
  await openGaCenter(page);
  await gaNavTo(page, '到期提醒'); // 「作業管理」是不可收合的群組標題，項目直接在底下
  await expect(page.getByRole('heading', { name: '到期提醒', exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-testid="due-help"]:visible')).toContainText('已退役、已報廢的設備不列入');
  await search(page, 'ui-'); // 廠商名稱是 GAP1E-V-ui-…，設備是 GAP1E-ui-…，都含「ui-」
}
async function search(page: Page, text: string) {
  const box = shell(page).getByTestId('due-search');
  await box.fill(text);
  await expect(shell(page).getByTestId('due-total')).toBeVisible();
}

test('總務：看板三種來源、已退役不列、頁籤與計數、備註、批次標處理中與已完成（不需處理要原因）、匯出清冊', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, P.ga.state, testInfo);
  try {
    await openBoard(page);
    // 三種來源與頁籤都在；已退役的不在
    for (const s of ['VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE']) await expect(shell(page).getByTestId(`due-src-${s}`)).toBeVisible();
    await expect(entry(page, 'ui-warr25')).toBeVisible();
    await expect(entry(page, 'ui-life60')).toBeVisible();
    await expect(entry(page, 'V-ui-c20')).toBeVisible();
    await expect(entry(page, 'ui-retired')).toHaveCount(0);
    await expect(entry(page, 'ui-warr-old')).toContainText('逾期'); // 不設下限
    // 頁籤：已逾期只剩舊的那筆；30 天內有 10／25 天的
    await shell(page).getByTestId('due-tab-overdue').click();
    await expect(entry(page, 'ui-warr-old')).toBeVisible();
    await expect(entry(page, 'ui-warr25')).toHaveCount(0);
    await shell(page).getByTestId('due-tab-d30').click();
    await expect(entry(page, 'ui-warr25')).toBeVisible();
    await expect(entry(page, 'ui-warr10')).toBeVisible();
    await shell(page).getByTestId('due-tab-d60').click();
    await expect(entry(page, 'ui-life60')).toBeVisible();
    await shell(page).getByTestId('due-tab-all').click();
    // 來源切換到年限：出現「未設年限」連結並標明缺哪欄
    await shell(page).getByTestId('due-src-EQUIPMENT_LIFE').click();
    await expect(entry(page, 'ui-life60')).toBeVisible();
    await expect(entry(page, 'ui-warr25')).toHaveCount(0);
    await shell(page).getByTestId('due-unset-link').click();
    const unsetRow = shell(page).getByTestId('due-unset-row').filter({ hasText: GAP1E_MARK + 'ui-nodate' });
    await expect(unsetRow).toBeVisible();
    await expect(unsetRow).toContainText('沒有取得日');
    await shell(page).getByTestId('due-unset-link').click(); // 收合
    await shell(page).getByTestId('due-src-EQUIPMENT_WARRANTY').click();
    if (isMobile(page)) await noPageOverflow(page);

    // 備註：留一筆，備註數出現
    await entry(page, 'ui-warr25').getByRole('button', { name: /^備註/ }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByTestId('due-note-input').fill('已聯絡原廠，預計下週處理');
    await dlg.getByTestId('due-note-save').click();
    await expect(dlg.getByTestId('due-note-list')).toContainText('已聯絡原廠');
    await dlg.getByTestId('due-note-close').click();
    await expect(entry(page, 'ui-warr25').getByRole('button', { name: /^備註（1）/ })).toBeVisible();

    // 批次：勾兩筆 → 標處理中 → 狀態變處理中
    await entry(page, 'ui-warr25').getByRole('checkbox').check();
    await entry(page, 'ui-warr10').getByRole('checkbox').check();
    await expect(shell(page).getByTestId('due-batch')).toContainText('已選 2 筆');
    await shell(page).getByTestId('due-batch-progress').click();
    await page.getByTestId('due-status-ok').click();
    await expect(page.getByTestId('due-status-result')).toContainText('已更新 2 筆');
    await page.getByTestId('due-status-close').click();
    await expect(entry(page, 'ui-warr25')).toContainText('處理中');
    // 標已完成 → 從看板消失
    await entry(page, 'ui-warr25').getByRole('checkbox').check();
    await shell(page).getByTestId('due-batch-done').click();
    await page.getByTestId('due-status-ok').click();
    await expect(page.getByTestId('due-status-result')).toContainText('已更新 1 筆');
    await page.getByTestId('due-status-close').click();
    await expect(entry(page, 'ui-warr25')).toHaveCount(0);
    // 不需處理：不填原因被擋，填了才成功
    await entry(page, 'ui-warr10').getByRole('checkbox').check();
    await shell(page).getByTestId('due-batch-notneeded').click();
    await page.getByTestId('due-status-ok').click();
    await expect(page.getByTestId('due-status-error')).toContainText('必須填寫原因');
    await page.getByTestId('due-status-reason').fill('設備已汰換');
    await page.getByTestId('due-status-ok').click();
    await expect(page.getByTestId('due-status-result')).toContainText('已更新 1 筆');
    await page.getByTestId('due-status-close').click();
    await expect(entry(page, 'ui-warr10')).toHaveCount(0);
    // 看「已完成」可以找回來
    await shell(page).getByTestId('due-status-filter').selectOption('DONE');
    await expect(entry(page, 'ui-warr25')).toContainText('已完成');
    await shell(page).getByTestId('due-status-filter').selectOption('open');

    // 驗收截圖（桌機 1920×1080、手機 390）：存到 tests/reports/gap1e-screens（不進版控）
    const shotDir = path.join(__dirname, '..', 'reports', 'gap1e-screens');
    fs.mkdirSync(shotDir, { recursive: true });
    if (!isMobile(page)) await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: path.join(shotDir, isMobile(page) ? 'due-board-390.png' : 'due-board-1920x1080.png') });

    // 匯出清冊
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid="due-export"]:visible').click()]);
    expect(dl.suggestedFilename()).toMatch(/^到期清冊-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(errors, '主控台不該有錯誤').toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('店長：只看自己門市的保固與年限、看不到合約與批次工具與匯出，只能留備註', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const { ctx, page, errors } = await pageForUser(browser, P.store.state, testInfo);
  try {
    await openBoard(page);
    await expect(shell(page).getByTestId('due-src-VENDOR_CONTRACT')).toHaveCount(0); // 沒有合約來源
    await expect(entry(page, 'V-ui-c20')).toHaveCount(0);
    await expect(entry(page, 'ui-life60')).toBeVisible();
    await shell(page).getByTestId('due-status-filter').selectOption('all');
    await expect(entry(page, 'ui-warr10')).toBeVisible();
    await expect(shell(page).getByTestId('due-select')).toHaveCount(0);
    await expect(shell(page).getByTestId('due-select-all')).toHaveCount(0);
    await expect(shell(page).getByTestId('due-batch')).toHaveCount(0);
    await expect(page.locator('[data-testid="due-export"]:visible')).toHaveCount(0);
    await entry(page, 'ui-warr10').getByRole('button', { name: /^備註/ }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByTestId('due-note-input').fill('店長：已請廠商來看過');
    await dlg.getByTestId('due-note-save').click();
    await expect(dlg.getByTestId('due-note-list')).toContainText('店長：已請廠商來看過');
    await expect(dlg.getByTestId('due-note-events')).toContainText('不需處理'); // 處理紀錄可看
    await dlg.getByTestId('due-note-close').click();
    if (isMobile(page)) await noPageOverflow(page);
    expect(errors, '主控台不該有錯誤').toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('設備清冊：年限到期日欄與「年限到期」篩選；商品主檔：批次填預設耐用年數視窗與建議年數', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const { ctx, page, errors } = await pageForUser(browser, P.ga.state, testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    await expect(shell(page).getByText(/共 \d+ 筆/).first()).toBeVisible();
    await shell(page).getByPlaceholder(/名稱、設備卡號/).fill(GAP1E_MARK + 'ui-');
    if (!isMobile(page)) {
      await expect(shell(page).locator('th', { hasText: '年限到期日' })).toBeVisible();
      const row = shell(page).locator('tr', { hasText: GAP1E_MARK + 'ui-life60' }).first();
      await expect(row.getByTestId('eq-life-due')).toContainText(/\d{4}-\d{2}-\d{2}/);
      await expect(shell(page).locator('tr', { hasText: GAP1E_MARK + 'ui-nodate' }).first().getByTestId('eq-life-due')).toContainText('缺取得日');
    }
    await shell(page).getByTestId('eq-life-filter').selectOption('within90');
    await expect(shell(page).locator('tr:visible, .asset-card:visible').filter({ hasText: GAP1E_MARK + 'ui-life60' }).first()).toBeVisible();
    await expect(shell(page).locator('tr:visible, .asset-card:visible').filter({ hasText: GAP1E_MARK + 'ui-nodate' })).toHaveCount(0);
    await expect(shell(page).locator('tr:visible, .asset-card:visible').filter({ hasText: GAP1E_MARK + 'ui-warr25' })).toHaveCount(0); // 保固到期不是年限到期

    await gaNavTo(page, '商品主檔設定'); // 「商品與財產」是不可收合的群組標題
    await page.locator('[data-testid="im-life-defaults"]:visible').click(); // 按鈕在頁首，不在總務外殼內
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByTestId('due-life-TRAY')).toBeVisible();
    await dlg.getByTestId('due-life-suggest').click();
    // 建議年數已於 2026-12-14 套用：藥盤 3 年、拱門 5 年都是「已填」，沒勾覆蓋就不能改
    await expect(dlg.getByTestId('due-life-TRAY')).toContainText('3');
    await expect(dlg.getByTestId('due-life-TRAY').locator('input')).toBeDisabled();
    await expect(dlg.getByTestId('due-life-ARCH')).toContainText('5');
    await expect(dlg.getByTestId('due-life-ARCH').locator('input')).toBeDisabled();
    await expect(dlg.getByTestId('due-life-AIRC').locator('input')).toBeDisabled(); // 空調已有預設年數，沒勾覆蓋就不能改
    await dlg.getByTestId('due-life-overwrite').check();
    await expect(dlg.getByTestId('due-life-AIRC').locator('input')).toBeEnabled();
    await dlg.getByRole('button', { name: '取消' }).click(); // 只看視窗，不儲存
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(errors, '主控台不該有錯誤').toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('沒有看板權限的人看不到「到期提醒」選單；保固管理頁有看板差異說明', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const plain = await mkPersonaE('ui-plain', [SW, 'general_affairs.part.view'], { noClient: true });
  const { ctx, page } = await pageForUser(browser, plain.state, testInfo);
  try {
    await openGaCenter(page);
    await openGaSide(page);
    await expect(shell(page).locator('aside').getByRole('button', { name: '到期提醒', exact: true })).toHaveCount(0);
  } finally {
    await ctx.close();
  }
  const { ctx: c2, page: p2 } = await pageForUser(browser, P.ga.state, testInfo);
  try {
    await openGaCenter(p2);
    await gaNavTo(p2, '保固管理', '設備管理');
    await expect(p2.locator('p:visible', { hasText: '到期提醒看板不含已退役、已報廢設備' }).first()).toBeVisible();
  } finally {
    await c2.close();
  }
});
