import { expect, type Browser, type BrowserContext, type Page, test } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { storageStateFor, TEST_ORIGIN } from '../support/auth';
import { adminDb, assertGaBaseline, cleanupM7M8, seedLocation, seedPartWithCategory, seedStockCard, stores } from '../support/m7m8-fixtures';
import { seedRequest, setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { noPageOverflow, openGaCenter, openGaSide, shell } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';

// 第二批 G4 角色劇本：總務（桌機 1440）在需求單工作台對卡品號做「選卡出庫」。
//  1. 開出庫視窗：卡品號只有「選卡出庫」分頁、沒有「數量出庫」；顯示剩餘需求量與倉庫的卡（最舊在前）。
//  2. 倉庫只有 2 張、需求 3 張：顯示「只能先出 2 張，其餘請走採購單」，並可連到採購評估。
//  3. 按「自動選最舊 2 張」→ 確定出庫 → 結果顯示出庫單號 CIS-…，有「列印出庫單」按鈕。
//  4. 關掉後需求單詳情出現「設備出庫單」區塊（可再次列印）；DB：卡轉到門市、狀態使用中、卡號不變。
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
type Who = { ctx: BrowserContext; page: Page; errors: string[] };
let users: Record<string, PoUser> = {};
let teardown: () => Promise<string[]> = async () => [];
let part: any;
let loc: any;
let cards: any[] = [];
let req: any;

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(['rq_store_part', 'nobody']);
  users = made.users;
  teardown = made.teardown;
  const c = await apiForUser(users.rq_store_part as any);
  await c.dispose();
  const st = await stores();
  part = await seedPartWithCategory('MONI', 'CIE-螢幕');
  loc = await seedLocation(null, 'CIE-倉');
  cards = [
    await seedStockCard(loc.id, part.id, 'cie-1', { purchased_at: '2026-01-05' }),
    await seedStockCard(loc.id, part.id, 'cie-2', { purchased_at: '2026-01-06' }),
  ];
  req = await seedRequest(st.VW001.id, users.rq_store_part.id, 'CIE需求', { part_id: part.id, desired_quantity: 3, desired_unit: '個', main_status: 'ACCEPTED', intake_route: 'STOCK_ISSUE' });
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

async function openGa(browser: Browser): Promise<Who> {
  const ctx = await browser.newContext({ baseURL: TEST_ORIGIN, storageState: await storageStateFor('ga_works'), serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return { ctx, page, errors };
}
const detail = (page: Page) => dialog(page).getByTestId('request-detail');

test('卡品號選卡出庫：只有選卡分頁、不足提示、自動選最舊、出庫單號與列印、卡轉到門市', async ({ browser }) => {
  test.setTimeout(240_000);
  const ga = await openGa(browser);
  try {
    await openGaCenter(ga.page);
    await openGaSide(ga.page);
    await shell(ga.page).locator('aside').getByRole('button', { name: '總務需求工作台', exact: true }).locator('visible=true').first().click();
    await ga.page.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first().fill(req.request_no);
    const row = ga.page.locator('[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible', { hasText: req.request_no });
    await expect(row).toHaveCount(1);
    await row.getByTestId('open-detail').click();
    await expect(detail(ga.page)).toBeVisible();
    await detail(ga.page).getByTestId('act-stock-issue').click();
    const d = dialog(ga.page);
    await expect(d.getByTestId('stock-issue-form')).toBeVisible();
    await expect(d.getByTestId('si-card-only')).toBeVisible();
    await expect(d.getByTestId('si-tab-card')).toBeVisible();
    await expect(d.getByTestId('si-tab-qty')).toHaveCount(0);
    await expect(d.getByTestId('si-remaining')).toHaveText('3');
    await expect(d.getByTestId('si-card-row')).toHaveCount(2);
    await expect(d.getByTestId('si-shortage')).toContainText('只能先出 2 張');
    expect(await noPageOverflow(ga.page)).toBe(true);
    // 一張都沒選：不能送出
    await expect(d.getByTestId('si-card-submit')).toBeDisabled();
    await d.getByTestId('si-auto-n').fill('2');
    await d.getByTestId('si-auto-pick').click();
    await expect(d.getByTestId('si-selected')).toContainText('已選 2 張');
    await d.getByTestId('si-card-submit').click();
    await expect(d.getByTestId('issue-result')).toBeVisible();
    const no = (await d.getByTestId('issue-result-no').textContent())!.trim();
    expect(no).toMatch(/^CIS-\d{8}-\d{3,}$/);
    await expect(d.getByTestId(`issue-print-${no}`)).toBeVisible();
    // 卡轉到門市、狀態使用中、卡號不變、倉庫位置清空
    for (const c of cards) {
      const now = (await adminDb().from('ga_equipment').select('status,store_id,inventory_location_id,asset_code').eq('id', c.id).single()).data as any;
      expect(now).toMatchObject({ status: 'ACTIVE', inventory_location_id: null, asset_code: c.asset_code });
      expect(now.store_id).toBe(req.store_id);
    }
    await d.getByTestId('issue-result-done').click();
    await expect(detail(ga.page).getByTestId('card-issues')).toBeVisible();
    await expect(detail(ga.page).getByTestId('card-issue')).toContainText(no);
    expect(real(ga.errors)).toEqual([]);
  } finally {
    await ga.ctx.close();
  }
});

test('倉庫沒有卡時：提示先走採購單，不能送出', async ({ browser }) => {
  test.setTimeout(180_000);
  const st = await stores();
  const empty = await seedPartWithCategory('MONI', 'CIE-空');
  const q = await seedRequest(st.VW001.id, users.rq_store_part.id, 'CIE空', { part_id: empty.id, desired_quantity: 1, desired_unit: '個', main_status: 'ACCEPTED', intake_route: 'STOCK_ISSUE' });
  const ga = await openGa(browser);
  try {
    await openGaCenter(ga.page);
    await openGaSide(ga.page);
    await shell(ga.page).locator('aside').getByRole('button', { name: '總務需求工作台', exact: true }).locator('visible=true').first().click();
    await ga.page.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first().fill(q.request_no);
    await ga.page.locator('[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible', { hasText: q.request_no }).getByTestId('open-detail').click();
    await detail(ga.page).getByTestId('act-stock-issue').click();
    const d = dialog(ga.page);
    await expect(d.getByTestId('si-no-cards')).toContainText('沒有');
    await expect(d.getByTestId('si-card-submit')).toBeDisabled();
  } finally {
    await ga.ctx.close();
  }
});
