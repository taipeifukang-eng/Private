import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { assertGaBaseline, cleanupM7M8, m7Name, seedCategory, seedLocation, seedPart } from '../support/m7m8-fixtures';
import { setupGa45Users, type Ga45User } from '../support/m7m8-ga45-fixtures';
import { call, cleanupGaib1, cleanupM7Users, key, mkPo, okData, prAct, receive, seedGaib1Vendor } from '../support/gaib1-fixtures';
import { gaNavTo, noPageOverflow, openGaCenter, openGaSide, pageFor, shell } from '../support/g01-ui';

// 第一期 B 組（補丁 120）畫面：料件列表與表單的 DPOS 貨號（搜尋、缺 DPOS 篩選、重複提示仍可存）、採購單列表請款燈號（未請款 → 已請款）、
//   採購單詳情的品號與 DPOS 小字。完整多角色劇本由主迴圈併入 GAP1 批次劇本。
// 角色：admin（所有權限）看畫面；資料用 ga45 臨時帳號建（請款單走資料庫函式）。測試資料帶 [自動測試]M7M8 與 QA-GAIB1- 標記，結束全清。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

let clerk: Ga45User;
let teardown: () => Promise<string[]> = async () => [];
let vendor: any;
let partA: any;
let partB: any;
let partPo: any; // 有品號的採購單（已下訂、未驗入）
let po: any; // 自由品名的採購單（已驗入，用來走請款燈號）
let receipt: any;
const dposA = `DPE-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupGaib1();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const s = await setupGa45Users(['clerk']);
  clerk = s.users.clerk;
  teardown = s.teardown;
  vendor = await seedGaib1Vendor('P1BE');
  const cat = await seedCategory('part', 'P1BE');
  const loc = await seedLocation(null, 'P1BE-W');
  partA = await seedPart(cat.id, 'P1BE-A', { dpos_code: dposA, purchase_unit: '箱', purchase_to_base_rate: 12 });
  partB = await seedPart(cat.id, 'P1BE-B'); // 沒有 DPOS 貨號
  partPo = await mkPo(clerk, vendor, { notes: 'p1be-part', items: [{ part_id: partA.id, quantity: 4, unit_price: 100 }], header: { receiving_location_id: loc.id } });
  po = await mkPo(clerk, vendor, { notes: 'p1be-free' });
  receipt = await receive(clerk, po);
});
test.afterAll(async () => {
  expect(await cleanupGaib1(), '清除測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
  expect(await cleanupM7Users(), '清除測試帳號（殘留）').toEqual([]);
  void m7Name;
});

test('料件列表：DPOS 貨號欄、用貨號搜尋、只看缺 DPOS；編輯時填同一個貨號會提示重複但仍可儲存', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const { ctx, page, errors } = await pageFor(browser, 'admin', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '料件列表', '料件管理');
    await expect(shell(page).getByText(/共 \d+ 筆/).first()).toBeVisible(); // 先等第一次載入完成再輸入（輸入太快會被第一次載入的結果蓋掉）
    const box = page.getByPlaceholder(/DPOS 貨號/).locator('visible=true').first();
    await expect(box).toBeVisible();
    // 用 DPOS 貨號搜尋：找得到 A、找不到 B；列上有貨號欄
    await box.fill(dposA.toLowerCase());
    if ((page.viewportSize()?.width || 1440) < 700) {
      // 手機：列表是卡片，貨號顯示在卡片裡
      await expect(shell(page).locator('.part-card', { hasText: partA.name }).first()).toContainText(`DPOS 貨號 ${dposA}`);
      await noPageOverflow(page);
      return;
    }
    const rowA = shell(page).locator('tr', { hasText: partA.name }).first();
    await expect(rowA).toBeVisible();
    await expect(rowA.getByTestId('part-dpos-cell')).toHaveText(dposA);
    await expect(shell(page).locator('tr', { hasText: partB.name })).toHaveCount(0);
    // 只看缺 DPOS：用名稱搜尋 B，勾選後 B 還在、A 不在
    await box.fill('P1BE');
    await expect(shell(page).locator('tr', { hasText: partA.name }).first()).toBeVisible();
    await shell(page).getByTestId('part-filter-missing-dpos').check();
    await expect(shell(page).locator('tr', { hasText: partB.name }).first()).toBeVisible();
    await expect(shell(page).locator('tr', { hasText: partA.name })).toHaveCount(0);
    await shell(page).getByTestId('part-filter-missing-dpos').uncheck();
    // 編輯 B，填入 A 的貨號：出現重複提示，仍可儲存
    await box.fill(partB.name);
    const rowB = shell(page).locator('tr', { hasText: partB.name }).first();
    await rowB.getByRole('button', { name: '編輯', exact: true }).click();
    const dlg = page.getByRole('dialog').locator('visible=true').first();
    await dlg.getByTestId('part-dpos').fill(dposA);
    await expect(dlg.getByTestId('part-dpos-dup')).toContainText('仍可儲存');
    await expect(dlg.getByTestId('part-dpos-dup')).toContainText(partA.part_code);
    await dlg.getByRole('button', { name: /儲存/ }).first().click();
    await expect(shell(page).locator('tr', { hasText: partB.name }).first().getByTestId('part-dpos-cell')).toHaveText(dposA);
    await noPageOverflow(page);
  } finally {
    await ctx.close();
  }
  expect(errors.filter((e) => !/favicon|ResizeObserver/i.test(e)), 'console 錯誤').toEqual([]);
});

test('採購單列表：請款燈號（未請款 → 已請款 → 回復）；用 DPOS 貨號搜尋；詳情品項帶品號與 DPOS', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const { ctx, page, errors } = await pageFor(browser, 'admin', testInfo);
  try {
    await openGaCenter(page);
    await openGaSide(page);
    await shell(page).locator('aside').getByRole('button', { name: '採購單', exact: true }).locator('visible=true').first().click();
    await expect(page.getByTestId('po-total').locator('visible=true').first()).toBeVisible(); // 先等第一次載入完成再輸入
    const search = page.getByTestId('po-search').locator('visible=true').first();
    const cardOf = (no: string) => shell(page).getByTestId('po-card').filter({ hasText: no }).first();
    // 用 DPOS 貨號搜尋：找得到有品號的那張（還沒驗入：尚無可請款），找不到自由品名的那張
    await search.fill(dposA.toLowerCase());
    await expect(cardOf(partPo.po_no)).toBeVisible();
    await expect(cardOf(partPo.po_no).getByTestId('pay-light')).toHaveText(/尚無可請款/);
    await expect(shell(page).getByTestId('po-card').filter({ hasText: po.po_no })).toHaveCount(0);
    // 詳情：品項帶品號與 DPOS 小字
    await cardOf(partPo.po_no).getByTestId('open-detail').click();
    const dlg = page.getByRole('dialog').locator('visible=true').first();
    await expect(dlg.getByTestId('pd-item-codes').first()).toContainText(partA.part_code);
    await expect(dlg.getByTestId('pd-item-codes').first()).toContainText(`DPOS ${dposA}`);
    await page.keyboard.press('Escape');
    // 已驗入、還沒請款：未請款（灰）；開請款單（草稿也佔額度）→ 已請款（綠）；作廢 → 回到未請款
    await search.fill(po.po_no);
    await expect(cardOf(po.po_no).getByTestId('pay-light')).toHaveText(/未請款/);
    await expect(cardOf(po.po_no).getByTestId('pay-light')).toHaveAttribute('data-color', 'gray');
    const reload = async () => { await shell(page).getByTestId('po-filter-prepaid').check(); await shell(page).getByTestId('po-filter-prepaid').uncheck(); };
    const pr = okData(await call(clerk, 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: [{ receipt_id: receipt.id }] }, p_key: key() }));
    await reload();
    await expect(cardOf(po.po_no).getByTestId('pay-light')).toHaveText(/已請款/);
    await expect(cardOf(po.po_no).getByTestId('pay-light')).toHaveAttribute('data-color', 'green');
    await expect(shell(page).getByTestId('pay-light-returned')).toHaveCount(0);
    await cardOf(po.po_no).getByTestId('open-detail').click();
    await expect(page.getByRole('dialog').locator('visible=true').first().getByTestId('pay-light')).toHaveText(/已請款/);
    await page.keyboard.press('Escape');
    okData(await prAct(clerk, pr, 'void'));
    await reload();
    await expect(cardOf(po.po_no).getByTestId('pay-light')).toHaveText(/未請款/);
    await noPageOverflow(page);
  } finally {
    await ctx.close();
  }
  expect(errors.filter((e) => !/favicon|ResizeObserver/i.test(e)), 'console 錯誤').toEqual([]);
});
