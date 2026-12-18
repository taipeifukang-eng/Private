import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, loginAs } from '../support/auth';
import { applyProjectViewport, collectErrors, openNativePage, workPanel } from '../support/w05-fixtures';
import {
  addDays, cutoffInfo, historyOf, insertMovement, masterOf, promotionSave, purgeReceipts, purgeW22, registerW22,
  seedInitializedMonth, seedMaster, syncAll, w22Code, w22Stores, taipeiToday,
} from '../support/w22-fixtures';

// W22 e2e：升職主檔更新時點（補丁 168）。角色接力（以資料庫與 API 走完整條線，DEV 無 LINE 登入）：
//   店長／總務在升遷頁登錄「M 月底之後」的升職 → 員工主檔仍是舊職位（員工管理看到的還是舊的）
//   → 登錄代理店長 → 主檔職位不變
//   → 總部把下一個月的名單初始化（這裡用佔位名單讓切點前進，再走初始化 API 的主檔同步）→ 職位才更新
// 資料：員編 FK3xxx；門市 ZT01；佔位名單 FKF39xxx 測後清除。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

const A = w22Code('FK', 901);
const B = w22Code('FK', 902);
const U = w22Code('FK', 903); // 畫面劇本用
let storeId = '';
let seed: Awaited<ReturnType<typeof seedInitializedMonth>> | null = null;
const startedAt = taipeiToday();

test.beforeAll(async () => {
  const stores = await w22Stores();
  storeId = stores.ZT01;
  await registerW22([A, B]);
  await purgeW22([A, B], [storeId]);
  await seedMaster(A, 'W22 e2e 專員', storeId, { position: '專員', startDate: '2090-01-01' });
  await seedMaster(B, 'W22 e2e 組長', storeId, { position: '組長', startDate: '2090-01-01' });
});
test.afterAll(async () => {
  await seed?.cleanup().catch(() => undefined);
  await purgeW22([A, B, U], storeId ? [storeId] : []).catch(() => undefined);
  await purgeReceipts(startedAt, storeId ? [storeId] : []).catch(() => undefined);
});

test('升職日在切點之後：主檔不變；初始化同步後才更新；代理店長不改職位', async () => {
  const info = await cutoffInfo();
  expect(info.cutoff, 'DEV 需要有名單月份').not.toBeNull();
  const after = addDays(info.cutoff!, 5);

  // 1) 店長登錄升職（走與新版升遷頁相同的資料庫函式）
  const saved = await promotionSave(storeId, [{ employee_code: A, employee_name: 'W22 e2e 專員', position: '組長', effective_date: after }]);
  expect(saved.error, saved.error?.message).toBeNull();
  const hist = await historyOf(A);
  expect(hist.some((h) => h.movement_type === 'promotion' && h.movement_date === after)).toBe(true);
  expect((await masterOf(A))[0].position, '切點之後的升職，初始化前主檔不變').toBe('專員');

  // 2) 代理店長只標示暫代，不改正式職位
  await insertMovement({ code: B, name: 'W22 e2e 組長', store: storeId, type: 'acting_manager', date: addDays(info.cutoff!, -1), old: '組長', new: '代理店長' });
  expect((await masterOf(B))[0].position).toBe('組長');

  // 3) 切點前進（所有門市都有下一個月名單）後，總部走初始化 API 的主檔同步
  const month = after.slice(0, 7);
  seed = await seedInitializedMonth({ month });
  expect((await cutoffInfo()).cutoff, '切點前進').toBe(`${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate()).padStart(2, '0')}`);
  expect(await syncAll(), '初始化 API 與每日升職生效都會呼叫的同步').toBeGreaterThanOrEqual(1);
  const a = (await masterOf(A))[0];
  expect(a.position, '切點前進後依升職更新').toBe('組長');
  expect(a.last_promotion_date).toBe(after);
  expect((await masterOf(B))[0].position, '代理店長始終不取代正式職位').toBe('組長');
});

// 畫面劇本：總部（管理員）在「門市管理 → 批次升遷」登錄切點之後的升職 → 「員工管理」仍顯示舊職位
// → 切點前進（所有營業門市都建了下個月名單）並同步後 → 重新整理「員工管理」顯示新職位。
// 全門市初始化本身會替 DEV 所有門市建真實名單，不在這裡用畫面執行；初始化結果的「主檔職位同步」文字由 W22 靜態測試與整合測試（summary.master_position_sync）把關。
test('畫面：升遷頁登錄切點之後的升職，員工管理仍是舊職位；切點前進後才變新職位', async ({ browser }, testInfo) => {
  await seed?.cleanup(); // 上一個測試讓切點前進的佔位名單先清掉，切點回到原狀
  seed = null;
  const info = await cutoffInfo();
  expect(info.cutoff, 'DEV 需要有名單月份').not.toBeNull();
  const after = addDays(info.cutoff!, 5);
  await seedMaster(U, 'W22 畫面專員', storeId, { position: '專員', startDate: '2090-01-01' });
  const admin: APIRequestContext = await apiAs('admin');
  const ctx = await loginAs(browser, 'admin');
  try {
    const page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    const errors = collectErrors(page);
    // 1) 升遷頁登錄
    await openNativePage(page, '門市管理');
    const panel = page.getByRole('tabpanel', { name: '門市管理', exact: true });
    await panel.getByLabel('搜尋門市').fill('ZT01');
    await panel.locator('tbody tr', { hasText: 'ZT01' }).first().getByRole('button', { name: '批次升遷' }).click();
    await expect(page.getByRole('heading', { name: '批次升遷', exact: true })).toBeVisible({ timeout: 30_000 });
    const promo = page.getByRole('tabpanel', { name: /批次升遷/ });
    await expect(promo).toContainText('要等該月名單初始化才會更新員工主檔');
    const r0 = promo.getByRole('region', { name: '升遷第 1 列' });
    await r0.getByLabel('員編').fill(U);
    await r0.getByLabel('姓名').fill('W22 畫面專員');
    await r0.getByLabel('職位', { exact: true }).selectOption('組長');
    await r0.getByLabel('生效日').fill(after);
    // 代理店長提示：選了就顯示「不會改職位」
    await r0.getByLabel('職位', { exact: true }).selectOption('代理店長');
    await expect(promo.getByTestId('acting-notice')).toBeVisible();
    await r0.getByLabel('職位', { exact: true }).selectOption('組長');
    await expect(promo.getByTestId('acting-notice')).toHaveCount(0);
    await promo.getByRole('button', { name: '儲存升遷紀錄' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /確認/ }).last().click();
    await expect(promo.getByText(/已儲存|已新增|已建立/).first()).toBeVisible({ timeout: 60_000 });
    expect((await historyOf(U)).some((h) => h.movement_type === 'promotion' && h.movement_date === after)).toBe(true);

    // 2) 員工管理：職位仍是專員
    await openNativePage(page, '員工管理');
    const emp = page.getByRole('tabpanel', { name: '員工管理', exact: true });
    await emp.getByLabel('搜尋員工').fill(U);
    const row = emp.locator('tbody tr', { hasText: U }).first();
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toContainText('專員');
    expect((await masterOf(U))[0].position, '切點之後的升職，初始化前主檔不變').toBe('專員');

    // 3) 切點前進並同步（初始化 API 與每日排程都會呼叫的同步），再看員工管理
    const month = after.slice(0, 7);
    seed = await seedInitializedMonth({ month });
    await syncAll();
    await emp.getByRole('button', { name: '重新整理' }).first().click();
    await emp.getByLabel('搜尋員工').fill(U);
    await expect(emp.locator('tbody tr', { hasText: U }).first()).toContainText('組長', { timeout: 60_000 });
    expect(errors.filter((e) => !/status of 403/.test(e)), errors.join('\n')).toEqual([]);
  } finally {
    await admin.dispose();
    await ctx.close();
  }
});
