import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { expect, type Page, test } from '@playwright/test';
import { OPENING_COLUMNS } from '../../lib/workspace/general-affairs/property-import-columns';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedLocation, stores } from '../support/m7m8-fixtures';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { fakeCameraArgs, writeQrY4m } from '../support/fake-camera';

// 劇本四（盤點上線：範本匯入 → 盤點 → 人資主管核准，桌機與手機 project 各跑一次）：
//  1. 總務在「期初建檔」頁下載 Excel 範本（讀回檢查分頁），在「填寫」分頁第 4 列起填 4 列（數量 3 的門市設備、列帳、不編號小物、放在庫存位置的備品）；
//     先上傳一份故意有錯的檔：預檢顯示錯誤、不能匯入、資料庫沒有任何一筆；再上傳正確的檔 → 預檢通過 → 確認匯入。
//  2. 總務在「建檔確認」勾選全部、確認。
//  3. 總務建立盤點計畫（範圍：VW001 門市；用 API 建，建立畫面的掃描範圍選擇已在 GAJ2 以外的單元測試涵蓋）。
//  4. 店長（一律用手機 390×844 的畫面）初盤：一件用「相機掃 QR」（Chromium 假相機＋jsQR）、一件標不在（盤虧）、
//     一件標毀損＋地點不符（資料不符）、一筆清冊外物品（盤盈）；其餘用 API 補標在，回報完成。
//  5. 總務在畫面按「結束初盤，進入複盤」再「送審」。
//  6. 人資主管（只有 stocktake.approve／custody.view／handover.view／employee.promotion.batch；不含 stocktake.view，驗證 approve 單獨可進頁、看報告）在畫面核准。
//  7. 人資主管在畫面匯出差異報告 → 讀回 xlsx：核准人是人資主管、盤虧列帶報廢單草稿、盤盈列帶補建卡待辦。
//  8. 人資主管看不到不該看的：不能建盤點計畫、不能期初建檔／建檔確認、側欄沒有這些項目；但看得到保管設備提醒、人員設備交接單、暫管清單（只讀：沒有建立／結案／轉移按鈕，直接呼叫建立或轉移 API 得 403）。
// 測試資料名稱帶 [自動測試]M7M8 標記（含上傳檔名）；臨時角色 m7m8_test_gaj_* 不與角色矩陣撞名。
// 相機：假相機參數放在檔案層級 launchOptions（與 GAQR 同做法），QR 內容在店長掃描前才寫入影像檔。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const camFile = writeQrY4m('placeholder', 'j4');
test.use({ launchOptions: { args: fakeCameraArgs(camFile) } });

const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const db = () => adminDb();
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// 人資主管示範角色的最少權限（與 scripts/seed-ga-demo-hr-role-dev.cjs 的 PERMS 相同）
const HR_PERMS = ['general_affairs.stocktake.approve', 'general_affairs.custody.view', 'general_affairs.handover.view', 'employee.promotion.batch'];

let ga: Persona;
let sm: Persona;
let hr: Persona;
let sid: Record<string, string> = {};
const S = {
  names: {} as Record<string, string>, eq: [] as any[], batchId: '', planName: '', plan: null as any, unit: null as any,
  surplusName: '', scanned: null as any, absent: null as any, mismatch: null as any, scrapNo: '', whName: '', whCode: '',
};

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersona('j4_ga', [
    'general_affairs.service_center.access', 'general_affairs.property.manage', 'general_affairs.property.view', 'general_affairs.stocktake.manage', 'general_affairs.stocktake.view',
    'general_affairs.equipment.view', 'general_affairs.equipment.manage',
  ], { fullName: 'GAJ4 總務' });
  sm = await mkPersona('j4_sm', ['general_affairs.service_center.access', 'general_affairs.stocktake.count'], { storeCode: 'VW001', fullName: 'GAJ4 店長' });
  hr = await mkPersona('j4_hr', HR_PERMS, { fullName: 'GAJ4 人資主管' });
  // 庫存位置先建好，範本的「代碼對照」與下拉才有它
  const wh = await seedLocation(null, 'GJ4-W');
  S.whName = wh.name;
  S.whCode = wh.code;
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga, sm, hr].filter(Boolean)), '清除測試帳號').toEqual([]);
});

async function nav(page: Page, label: string) {
  await openGaSide(page);
  const aside = shell(page).locator('aside');
  const btn = aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first();
  if (!(await btn.isVisible())) for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
  await aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const sh = (page: Page) => page.locator('[data-testid="ga-shell"]:visible').first();
const xlsxBuf = (book: XLSX.WorkBook) => XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

test('總務下載範本、在第 4 列起填資料；故意有錯的檔預檢報錯、不能匯入；改正後預檢通過並匯入', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const ref = (await callApi(ga, 'GET', 'property/opening/reference')).body;
  const cat = (ref.itemCategories as any[]).find((c) => c.mgmt_code === '01' && !c.is_info_storage && c.default_asset_class_code && c.default_useful_life_years)
    || (ref.itemCategories as any[]).find((c) => c.default_asset_class_code && c.default_useful_life_years && !c.is_info_storage);
  expect(cat, 'DEV 沒有可用的品類').toBeTruthy();
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const n = (t: string) => (S.names[t] = m7Name(`GJ4 ${t}`));
  // 第二批：期初範本已沒有「設備分類代碼」欄；品類由「品類代碼」決定，卡號 = 品類 4 碼 + 取得日期 + 流水 3 碼
  const base = { item_category_code: cat.code, acquired_at: today } as Record<string, string | number>;
  const good: Record<string, string | number>[] = [
    { ...base, name: n('門市螢幕'), amount_gross: 31500, quantity: 3, store_code: 'VW001' }, // 列管同批 3 件
    { ...base, name: n('門市主機'), amount_gross: 105000, quantity: 1, store_code: 'VW001' }, // 列帳 1 件
    { ...base, name: n('門市小物'), amount_gross: 800, quantity: 1, store_code: 'VW001' }, // 不編號 1 件
    { ...base, name: n('倉庫備品'), amount_gross: 31500, quantity: 1, location: S.whCode }, // 放在庫存位置
  ];
  const bad = { ...base, name: n('缺品類'), amount_gross: 31500, quantity: 1, store_code: 'VW001', item_category_code: '' }; // 沒品號也沒品類代碼
  const rowOf = (r: Record<string, string | number>) => OPENING_COLUMNS.map((c) => r[c.key] ?? '');

  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '期初建檔');
    const s = sh(page);
    // 下載範本（畫面按鈕）並讀回
    const dl = page.waitForEvent('download', { timeout: 20_000 });
    await page.getByTestId('download-template').locator('visible=true').click();
    const tplPath = await (await dl).path();
    const book = XLSX.read(fs.readFileSync(tplPath!));
    expect(book.SheetNames).toEqual(['說明', '填寫', '代碼對照', '清單']);
    const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['填寫'], { header: 1, defval: '' });
    expect(grid[0]).toContain('名稱*');
    expect(grid).toHaveLength(3); // 表頭＋兩列範例
    const codeMap = JSON.stringify(XLSX.utils.sheet_to_json(book.Sheets['代碼對照'], { header: 1 }));
    expect(codeMap, '代碼對照含剛建的庫存位置').toContain(S.whCode);
    // 填寫分頁第 4 列起：先做「有錯」的檔（正確 4 列＋缺品類 1 列）
    const bookBad = XLSX.read(fs.readFileSync(tplPath!));
    XLSX.utils.sheet_add_aoa(bookBad.Sheets['填寫'], [...good, bad].map(rowOf), { origin: 'A4' });
    await s.getByTestId('import-file').setInputFiles({ name: `${m7Name('GJ4 有錯')}.xlsx`, mimeType: XLSX_MIME, buffer: xlsxBuf(bookBad) });
    await expect(s.getByTestId('import-preview')).toBeVisible({ timeout: 30_000 });
    await expect(s.getByTestId('error-count')).toHaveText('1');
    await expect(s.getByTestId('commit-import')).toBeDisabled();
    await expect(s.getByTestId('import-preview')).toContainText(S.names['缺品類']);
    expect(await db().from('ga_equipment').select('id').like('name', '%GJ4 %').then((r) => r.data || []), '預檢有錯，整批不寫入').toHaveLength(0);
    // 改正後（只有 4 列正確資料）重新上傳
    const bookGood = XLSX.read(fs.readFileSync(tplPath!));
    XLSX.utils.sheet_add_aoa(bookGood.Sheets['填寫'], good.map(rowOf), { origin: 'A4' });
    await s.getByTestId('import-file').setInputFiles({ name: `${m7Name('GJ4 期初建檔')}.xlsx`, mimeType: XLSX_MIME, buffer: xlsxBuf(bookGood) });
    await expect(s.getByTestId('error-count')).toHaveText('0', { timeout: 30_000 });
    await expect(s.getByTestId('commit-import')).toBeEnabled();
    await expect(s.getByTestId('commit-import')).toContainText('6 件');
    await s.getByTestId('commit-import').click();
    await expect(s.getByTestId('import-done')).toBeVisible({ timeout: 60_000 });
    expect(real(errors)).toEqual([]);

    // 總務建檔確認：前往建檔確認 → 只顯示剛匯入的一批 → 全選 → 確認
    await s.getByTestId('go-confirm').click();
    const c = sh(page);
    await expect(c.getByTestId('batch-note')).toBeVisible();
    await expect(c.getByTestId('confirm-row').locator('visible=true')).toHaveCount(6);
    await page.getByLabel('全選本頁').locator('visible=true').check();
    await page.getByTestId('confirm-open').locator('visible=true').click();
    await dialog(page).getByTestId('confirm-ok').click();
    await expect(page.getByTestId('confirm-result').locator('visible=true')).toBeVisible({ timeout: 30_000 });
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  const eq = (await db().from('ga_equipment').select('*').in('name', Object.values(S.names).filter((x) => x !== S.names['缺品類'])).order('asset_code')).data || [];
  expect(eq).toHaveLength(6);
  for (const e of eq) expect(e.registration_status, '建檔確認後').toBe('CONFIRMED');
  expect(eq.filter((e: any) => e.name === S.names['門市螢幕'])).toHaveLength(3);
  expect(eq.find((e: any) => e.name === S.names['門市主機']).property_type).toBe('LEDGER');
  expect(eq.find((e: any) => e.name === S.names['門市小物']).property_type).toBe('NONE');
  expect(eq.find((e: any) => e.name === S.names['倉庫備品']).store_id ?? null).toBeNull();
  // 第二批：卡號是品類碼格式；庫存位置的卡沒填狀態預設「庫存中」（IN_STOCK），門市的卡預設「使用中」
  for (const e of eq) expect(e.asset_code, `${e.name} 卡號`).toMatch(new RegExp(`^${cat.code}\\d{8}\\d{3}$`));
  expect(eq.find((e: any) => e.name === S.names['倉庫備品']).status, '庫存位置的卡預設庫存中').toBe('IN_STOCK');
  for (const e of eq.filter((x: any) => x.name !== S.names['倉庫備品'])) expect(e.status, `${e.name} 門市的卡預設使用中`).toBe('ACTIVE');
  S.eq = eq;
});

test('總務建盤點計畫（範圍 VW001，含剛匯入的 5 件門市設備），計畫直接進入初盤', async () => {
  S.planName = m7Name('GJ4 上線盤點');
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const r = await callApi(ga, 'POST', 'stocktakes', { name: S.planName, stocktake_type: 'FULL', base_date: today, scopes: [{ kind: 'STORE', id: sid.VW001 }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.data.equipment_count).toBeGreaterThanOrEqual(5);
  S.plan = r.body.data;
  const d = await callApi(ga, 'GET', `stocktakes/${S.plan.id}`);
  expect(d.body.data.status).toBe('COUNTING');
  S.unit = d.body.data.units[0];
  const inPlan = (await callApi(sm, 'GET', `stocktakes/${S.plan.id}/items?unitId=${S.unit.id}`)).body.data as any[];
  for (const e of S.eq.filter((x: any) => x.name !== S.names['倉庫備品'])) expect(inPlan.some((i) => i.equipment_id === e.id), `${e.name} 在清冊內`).toBe(true);
  expect(inPlan.some((i) => i.equipment_id === S.eq.find((x: any) => x.name === S.names['倉庫備品']).id), '倉庫備品不在門市清冊').toBe(false);
});

test('店長手機初盤：相機掃一件、一件不在（盤虧）、一件毀損＋地點不符、清冊外盤盈；其餘補標後回報完成', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const byName = (t: string) => S.eq.filter((e: any) => e.name === S.names[t]);
  S.scanned = byName('門市螢幕')[0];
  S.absent = byName('門市主機')[0];
  S.mismatch = byName('門市小物')[0];
  S.surplusName = m7Name('GJ4 清冊外的投影機');
  // 假相機影像：被掃設備的永久網址（沒有 qr_token 就用設備卡號）
  const content = S.scanned.qr_token ? `http://localhost:3002/general-affairs/assets/scan/${S.scanned.qr_token}` : S.scanned.asset_code;
  fs.copyFileSync(writeQrY4m(content, 'j4scan'), camFile);
  const { ctx, page, errors } = await pageForUser(browser, sm.state, testInfo);
  try {
    await page.setViewportSize({ width: 390, height: 844 }); // 不論 project，店長一律用手機畫面
    await page.addInitScript('delete window.BarcodeDetector;'); // 強制走 jsQR 解碼（iOS Safari 與多數桌機的情況）
    await openGaCenter(page);
    await nav(page, '掃描初盤');
    const s = sh(page);
    await s.getByTestId('count-unit').locator('visible=true').filter({ hasText: S.planName }).getByTestId('count-open').click();
    // 相機掃 QR → 標在
    await s.getByTestId('count-camera').click();
    await expect(dialog(page).getByTestId('scanner-video')).toHaveAttribute('data-engine', 'jsqr', { timeout: 15_000 });
    await expect(dialog(page).getByRole('heading', { name: S.scanned.name })).toBeVisible({ timeout: 20_000 });
    await dialog(page).getByTestId('mark-present').click();
    await dialog(page).getByTestId('mark-save').click();
    await expect(s.getByTestId('count-notice')).toContainText('已記錄');
    // 輸入設備卡號：主機標不在（盤虧）
    await s.getByTestId('count-code').fill(S.absent.asset_code);
    await s.getByTestId('count-lookup').click();
    await dialog(page).getByTestId('mark-absent').click();
    await dialog(page).getByTestId('mark-note').fill('找不到，請總務確認');
    await dialog(page).getByTestId('mark-save').click();
    await expect(s.getByTestId('count-notice')).toContainText('已記錄');
    // 小物：在，但毀損＋地點不符（資料不符）
    await s.getByTestId('count-code').fill(S.mismatch.asset_code);
    await s.getByTestId('count-lookup').click();
    await dialog(page).getByTestId('mark-present').click();
    await dialog(page).getByTestId('mark-condition').selectOption('DAMAGED');
    await dialog(page).getByTestId('mark-location').check();
    await dialog(page).getByTestId('mark-actual-location').fill('倉庫後方');
    await dialog(page).getByTestId('mark-note').fill('螢幕破裂');
    await dialog(page).getByTestId('mark-save').click();
    await expect(s.getByTestId('count-notice')).toContainText('已記錄');
    // 清冊外物品（盤盈）
    await s.getByTestId('count-free-surplus').click();
    await dialog(page).getByTestId('surplus-name').fill(S.surplusName);
    await dialog(page).getByTestId('surplus-save').click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(s.getByTestId('count-notice')).toContainText('GJ4 清冊外的投影機');
    // 沒盤完不能回報完成
    await s.getByTestId('count-finish').click();
    await dialog(page).getByTestId('finish-confirm').click();
    await expect(dialog(page).getByTestId('finish-error')).toContainText('沒有盤');
    await page.keyboard.press('Escape');
    // 其餘（另外 2 件螢幕與 DEV 門市原有的設備）用 API 補標在、數量品項填帳面數
    const list = (await callApi(sm, 'GET', `stocktakes/${S.plan.id}/items?unitId=${S.unit.id}`)).body.data as any[];
    for (const i of list) {
      if (i.item_kind === 'SURPLUS' || i.count_result || i.counted_qty !== null) continue;
      const r = await callApi(sm, 'POST', `stocktakes/items/${i.id}/mark`, i.item_kind === 'QUANTITY' ? { counted_qty: Number(i.system_qty) } : { result: 'PRESENT' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    await s.getByTestId('count-finish').click();
    await dialog(page).getByTestId('finish-confirm').click();
    await expect(page.locator('dialog[open]')).toHaveCount(0, { timeout: 20_000 });
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  const list = (await callApi(sm, 'GET', `stocktakes/${S.plan.id}/items?unitId=${S.unit.id}`)).body.data as any[];
  const of = (e: any) => list.find((i: any) => i.equipment_id === e.id && i.item_kind === 'EQUIPMENT');
  expect(of(S.scanned).count_result).toBe('PRESENT');
  expect(of(S.absent).count_result).toBe('ABSENT');
  expect(of(S.mismatch)).toMatchObject({ count_result: 'PRESENT', condition: 'DAMAGED', location_mismatch: true });
  expect(list.filter((i: any) => i.item_kind === 'SURPLUS').map((i: any) => i.item_name)).toContain(S.surplusName);
  const plan = (await callApi(ga, 'GET', `stocktakes/${S.plan.id}`)).body.data;
  expect(plan.units[0].count_done_at, '單位已回報完成').toBeTruthy();
});

test('總務在畫面結束初盤進入複盤，再送審', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '盤點計畫');
    const s = sh(page);
    await s.getByTestId('stocktake-row').locator('visible=true').filter({ hasText: S.planName }).getByTestId('stocktake-open').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('初盤');
    await sh(page).getByTestId('stocktake-act-start_recount').click();
    await dialog(page).getByTestId('stocktake-act-confirm').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('複盤', { timeout: 20_000 });
    await sh(page).getByTestId('stocktake-act-submit').click();
    await dialog(page).getByTestId('stocktake-act-note').fill('請人資主管核准');
    await dialog(page).getByTestId('stocktake-act-confirm').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('待核准', { timeout: 20_000 });
    // 總務沒有核准權限：畫面沒有核准按鈕
    await expect(sh(page).getByTestId('stocktake-act-approve')).toHaveCount(0);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  expect((await callApi(ga, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'approve' })).status).toBe(403);
});

test('人資主管在畫面核准盤點（只有 approve，沒有 view／manage）', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, hr.state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '盤點計畫');
    const s = sh(page);
    await expect(s.getByTestId('stocktake-create'), '人資主管不能新增盤點計畫').toHaveCount(0);
    await expect(s.getByTestId('stocktake-pending-note')).toContainText('等你核准');
    const row = s.getByTestId('stocktake-row').locator('visible=true').filter({ hasText: S.planName });
    await expect(row.getByTestId('stocktake-open')).toContainText('查看並核准');
    await row.getByTestId('stocktake-open').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('待核准');
    // 差異報告看得到盤虧、盤盈、資料不符
    await expect(page.getByTestId('stocktake-tag-SURPLUS').locator('visible=true')).toBeVisible();
    await expect(page.getByTestId('stocktake-tag-MISSING').locator('visible=true')).toBeVisible();
    await expect(page.getByTestId('stocktake-tag-MISMATCH').locator('visible=true')).toBeVisible();
    // 人資主管只有交接唯讀（handover.view）：差異頁不能出現「建立店長交接單」與「建立人員設備交接單」按鈕
    await expect(page.getByTestId('stocktake-store-handover'), '人資主管看不到「建立店長交接單」').toHaveCount(0);
    await expect(page.getByTestId('stocktake-custody-handover'), '人資主管看不到「建立人員設備交接單」').toHaveCount(0);
    await sh(page).getByTestId('stocktake-act-approve').click();
    await dialog(page).getByTestId('stocktake-act-note').fill('核准上線盤點');
    await dialog(page).getByTestId('stocktake-act-confirm').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('已結案', { timeout: 30_000 });
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  const plan = (await db().from('ga_stocktake_plans').select('status,approved_by_name').eq('id', S.plan.id).single()).data as any;
  expect(plan).toMatchObject({ status: 'CLOSED', approved_by_name: 'GAJ4 人資主管' });
  const scraps = ((await db().from('ga_equipment_scrap_orders').select('id,scrap_no,status,source_type,source_id,equipment_id').eq('equipment_id', S.absent.id)).data || []) as any[];
  expect(scraps, '盤虧的主機產生報廢單草稿').toHaveLength(1);
  expect(scraps[0]).toMatchObject({ status: 'DRAFT', source_type: 'STOCKTAKE', source_id: S.plan.id });
  S.scrapNo = scraps[0].scrap_no;
  const todos = ((await db().from('ga_stocktake_card_todos').select('item_name,status').eq('plan_id', S.plan.id)).data || []) as any[];
  expect(todos).toEqual([expect.objectContaining({ item_name: S.surplusName, status: 'OPEN' })]);
  // 毀損＋地點不符的小物：核准後暫停使用、位置說明更新
  const m = (await db().from('ga_equipment').select('status,location_detail').eq('id', S.mismatch.id).single()).data as any;
  expect(m).toMatchObject({ status: 'TEMPORARILY_STOPPED', location_detail: '倉庫後方' });
});

test('人資主管在畫面匯出差異報告：讀回核准人、盤虧的報廢單草稿、盤盈的補建卡待辦', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, hr.state, testInfo);
  let fileBuf: Buffer = Buffer.alloc(0);
  try {
    await openGaCenter(page);
    await nav(page, '盤點計畫');
    await sh(page).getByRole('tab', { name: '已結案／取消' }).click();
    await sh(page).getByTestId('stocktake-row').locator('visible=true').filter({ hasText: S.planName }).getByTestId('stocktake-open').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('已結案');
    const dl = page.waitForEvent('download', { timeout: 30_000 }).catch(() => null);
    await page.getByTestId('stocktake-export').locator('visible=true').click();
    const got = await dl;
    if (!got) throw new Error('沒有下載：' + (await sh(page).locator('.notice').allTextContents()).join('|'));
    fileBuf = fs.readFileSync((await got.path())!); // 關閉瀏覽器前先讀走，關閉後下載檔會被刪除
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  const wb = XLSX.read(fileBuf);
  expect(wb.SheetNames).toEqual(['摘要', '差異明細', '全部盤點明細']);
  const sum = new Map((XLSX.utils.sheet_to_json(wb.Sheets['摘要'], { header: 1 }) as any[][]).map((r) => [r[0], r[1]]));
  expect(sum.get('計畫號')).toBe(S.plan.plan_no);
  expect(sum.get('狀態')).toBe('已結案');
  expect(sum.get('核准人')).toBe('GAJ4 人資主管');
  expect(sum.get('核准意見')).toBe('核准上線盤點');
  const diff = XLSX.utils.sheet_to_json(wb.Sheets['差異明細']) as any[];
  const mine = (name: string) => diff.find((r) => JSON.stringify(r).includes(name));
  expect(mine(S.absent.name)?.['差異類型']).toContain('盤虧');
  expect(mine(S.absent.name)?.['處理結果']).toContain(`報廢單 ${S.scrapNo}（草稿）`);
  expect(mine(S.surplusName)?.['差異類型']).toContain('盤盈');
  expect(mine(S.surplusName)?.['處理結果']).toContain('補建卡待辦（待處理）');
  const mm = mine(S.mismatch.name)?.['差異類型'] as string;
  expect(mm).toContain('資料不符');
  expect(mm).toContain('毀損');
  expect(diff.filter((r) => String(r['差異類型']).includes('盤虧'))).toHaveLength(1);
  // 相機掃到的那件沒有差異
  expect(mine(S.scanned.name) && JSON.stringify(mine(S.scanned.name))).toBeFalsy();
  expect((XLSX.utils.sheet_to_json(wb.Sheets['全部盤點明細']) as any[]).length).toBeGreaterThan(diff.length);
});

test('人資主管看不到不該看的：不能建盤點、不能期初建檔與建檔確認；看得到保管設備提醒、交接單與暫管清單', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  expect((await callApi(hr, 'POST', 'stocktakes', { name: m7Name('GJ4 人資亂建'), base_date: today, scopes: [{ kind: 'STORE', id: sid.VW001 }] })).status).toBe(403);
  expect((await callApi(hr, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'cancel', note: '想取消' })).status).toBeGreaterThanOrEqual(400);
  expect((await callApi(hr, 'GET', 'property/opening/reference')).status).toBe(403);
  expect((await callApi(hr, 'GET', 'property/confirm')).status).toBe(403);
  expect((await callApi(hr, 'GET', 'property/opening/template')).status).toBe(403);
  // 補建卡待辦：人資主管（核准權限）看得到清單，但不能處理（建檔、取消都要財產管理或盤點管理權限）
  const todoList = await callApi(hr, 'GET', `stocktakes/card-todos?planId=${S.plan.id}`);
  expect(todoList.status, JSON.stringify(todoList.body)).toBe(200);
  const todoId = (todoList.body.data as any[]).find((t) => t.item_name === S.surplusName)?.id;
  expect(todoId, '看得到盤盈的補建卡待辦').toBeTruthy();
  expect((await callApi(hr, 'POST', `stocktakes/card-todos/${todoId}/cancel`, { reason: '人資不能取消' })).status).toBe(403);
  expect((await callApi(hr, 'POST', `stocktakes/card-todos/${todoId}/complete`, { equipment_id: S.absent.id })).status).toBe(403);
  expect((await callApi(hr, 'GET', 'stocktakes/mine')).body?.data ?? [], '人資主管沒有初盤單位').toEqual([]);
  // 保管設備提醒、人員設備交接單、總務暫管清單
  expect((await callApi(hr, 'GET', 'custody-reminder?employeeCode=NOBODY1')).status).toBe(200);
  expect((await callApi(hr, 'GET', 'custody-handovers')).status).toBe(200);
  expect((await callApi(hr, 'GET', 'custody-holding')).status).toBe(200);
  // 交接唯讀（handover.view）：看得到店長交接單清單（但不能建單），寫入類 API 一律 403（不能只靠隱藏按鈕）
  const storeList = await callApi(hr, 'GET', 'handovers');
  expect(storeList.status, JSON.stringify(storeList.body)).toBe(200);
  expect(storeList.body.permissions?.create, '人資主管不能建店長交接單').toBe(false);
  const FAKE = '99999999-9999-4999-8999-999999999999';
  expect((await callApi(hr, 'POST', 'custody-handovers', { employee_id: FAKE })).status, '建立人員設備交接單').toBe(403);
  expect((await callApi(hr, 'PATCH', `custody-handovers/${FAKE}`, { note: 'x' })).status, '編輯人員設備交接單').toBe(403);
  expect((await callApi(hr, 'POST', `custody-handovers/${FAKE}/sign`, { method: 'PAPER' })).status, '簽名登記').toBe(403);
  expect((await callApi(hr, 'POST', `custody-handovers/${FAKE}/close`, {})).status, '結案').toBe(403);
  expect((await callApi(hr, 'POST', `custody-handovers/${FAKE}/cancel`, { reason: 'x' })).status, '取消').toBe(403);
  expect((await callApi(hr, 'POST', `custody-holding/${FAKE}/transfer`, { receiver_employee_id: FAKE })).status, '整份轉給新人').toBe(403);
  expect((await callApi(hr, 'POST', 'handovers', { store_id: sid.VW001, out_user_id: FAKE, in_user_id: hr.id })).status, '建立店長交接單').toBe(403);
  expect((await callApi(hr, 'POST', `handovers/${FAKE}/close`, {})).status, '店長交接單結案').toBe(403);
  // 店長與總務對照：店長看不到差異報告匯出
  expect((await sm.api.fetch(`/api/workspace/general-affairs/stocktakes/${S.plan.id}/report/export`)).status()).toBe(403);

  const { ctx, page, errors } = await pageForUser(browser, hr.state, testInfo);
  try {
    await openGaCenter(page);
    await openGaSide(page);
    const aside = shell(page).locator('aside');
    for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
    const labels = (await aside.getByRole('button').allTextContents()).join('|');
    for (const gone of ['期初建檔', '建檔確認', '商品主檔設定', '掃描初盤']) expect(labels, `人資主管側欄不該有「${gone}」`).not.toContain(gone);
    for (const want of ['盤點計畫', '人員設備交接單', '總務暫管清單']) expect(labels, `人資主管側欄應有「${want}」`).toContain(want);
    // 開人員設備交接單與總務暫管清單：能進頁，但沒有「建立交接單」按鈕
    await nav(page, '人員設備交接單');
    await expect(page.getByRole('heading', { name: '人員設備交接單' }).locator('visible=true').first()).toBeVisible();
    await expect(page.getByText('你沒有使用這個頁面的權限')).toHaveCount(0);
    await expect(page.locator('[data-testid="custody-create"]:visible'), '人資主管看不到「建立交接單」').toHaveCount(0);
    await nav(page, '總務暫管清單');
    await expect(page.getByRole('heading', { name: '總務暫管清單' }).locator('visible=true').first()).toBeVisible();
    await expect(page.getByText('你沒有使用這個頁面的權限')).toHaveCount(0);
    await expect(page.locator('[data-testid="holding-transfer"]:visible'), '人資主管看不到「整份轉給新人」').toHaveCount(0);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
