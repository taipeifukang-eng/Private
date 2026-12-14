import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type Page, test } from '@playwright/test';
import { BYPASS_HEADERS, TEST_ORIGIN } from '../support/auth';
import { adminDb, assertGaBaseline, callFn, stores } from '../support/m7m8-fixtures';
import { apiForUser } from '../support/cv01-fixtures';
import { dialog } from '../support/g12-ui';
import { noPageOverflow, openGaCenter, openGaSide, shell } from '../support/g01-ui';
import {
  backdateConfirmation, cleanupGap1g, ensureTestDept, gap1gName, removeTestDept, seedGap1gLocation, seedGap1gPart, seedGap1gVendor, setupGap1gUsers, taipeiDate,
  type Gap1gKey, type Gap1gUser,
} from '../support/gap1g-fixtures';

// 第二批 G 組 多角色劇本（桌機＋手機 390；DEV 專用，只在 desktop-1440 project 跑一次）：
//  1. 總務（桌機）建採購單：單頭預設「指定門市」，其中一個品項覆蓋成「總部部門」；編輯畫面看得到預設出貨對象與品項出貨對象；下訂、登錄到貨（對話框預覽「將建立 2 筆待門市確認」）。
//  2. 店長（手機 390）在首頁看到「待收貨」→ 進清單：只看到單號、品名、數量、到貨日、剩餘工作天（不含金額與廠商）；勾選批次「確認收貨」；設備卡轉使用中。
//  3. 店長另一批「回報異常」：說明必填；標異常保留、倒數暫停。
//  4. 總務（桌機）在「待門市確認」看到異常保留 → 放行；另一批超過 5 個工作天 → 勾選「總務代確認」（原因必填）；門市端顯示「總務代確認」。
//  5. 部門主管（桌機）確認部門那一批。
// 資料名稱帶 GAP1G- 標記，帳號 gap1g-test-*，結束只清自己的（ga_dev_cleanup_gap1g）。
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const desktop = { viewport: { width: 1440, height: 900 } };
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

const KEYS: Gap1gKey[] = ['ga', 'store_a', 'dept_mgr'];
let users: Record<string, Gap1gUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let deptId = '';
let vendor: any;
let part: any;
let loc: any;
const db = () => adminDb() as any;
const key = () => crypto.randomUUID();
const S = { poId: '', poNo: '', items: [] as any[] };
const errorsAll: string[] = [];
// 截圖（桌機 1920×1080、手機 390）：存到 GAP1G_SHOTS_DIR，供驗收與手冊重拍參考。
const SHOTS_DIR = process.env.GAP1G_SHOTS_DIR || path.resolve(__dirname, '..', 'reports', '_g1g', 'shots');
const shot = async (page: Page, name: string) => { try { fs.mkdirSync(SHOTS_DIR, { recursive: true }); await page.screenshot({ path: path.join(SHOTS_DIR, name + '.png'), fullPage: false }); } catch { /* 截圖失敗不影響測試 */ } };
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));

async function open(browser: Browser, who: Gap1gKey, kind: 'desktop' | 'phone') {
  const api = await apiForUser(users[who] as any);
  const state = await api.storageState();
  await api.dispose();
  const ctx = await browser.newContext({ baseURL: TEST_ORIGIN, storageState: state, serviceWorkers: 'block', extraHTTPHeaders: BYPASS_HEADERS, ...(kind === 'phone' ? mobile : desktop) });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return { ctx, page, errors };
}
async function nav(page: Page, label: string) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true }).locator('visible=true').first();
const confs = async () => ((await db().from('ga_po_delivery_confirmations').select('*').eq('po_id', S.poId).order('created_at').order('id')).data || []) as any[];

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== 'desktop-1440') return;
  test.setTimeout(240_000);
  await assertGaBaseline();
  st = await stores();
  await cleanupGap1g();
  deptId = await ensureTestDept();
  const s = await setupGap1gUsers(KEYS, { unitId: deptId });
  users = s.users;
  teardownUsers = s.teardown;
  vendor = await seedGap1gVendor('E2E');
  part = await seedGap1gPart('E2E1');
  loc = await seedGap1gLocation('LE2E');
});
test.afterAll(async ({}, testInfo) => {
  if (testInfo.project.name !== 'desktop-1440') return;
  expect(await cleanupGap1g(), '清除 GAP1G 採購資料').toEqual([]);
  await removeTestDept();
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

test('1. 總務建採購單（預設門市＋品項覆蓋部門）：編輯畫面有出貨對象欄位；下訂；登錄到貨預覽與建立待確認', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '劇本固定使用總務桌機＋店長手機，只在桌機 project 跑一次');
  test.setTimeout(300_000);
  // 先用資料庫函式建一張草稿（品項 1 沿用單頭、品項 2 覆蓋成部門），再到編輯畫面確認新欄位
  const r = await callFn(users.ga.client, 'ga_ws_po_create', {
    p_header: { notes: gap1gName('E2E-PO'), vendor_id: vendor.id, receiving_location_id: loc.id, dest_type: 'STORE', dest_store_id: st.VW001.id },
    p_items: [
      { part_id: part.id, item_name: part.name, quantity: 4, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' },
      { part_id: part.id, item_name: part.name, quantity: 1, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'DEPARTMENT', dest_unit_id: deptId },
    ],
    p_create_key: key(),
  });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  S.poId = r.data.id;
  S.poNo = r.data.po_no;
  const ga = await open(browser, 'ga', 'desktop');
  try {
    await openGaCenter(ga.page);
    await nav(ga.page, '採購單');
    await expect(heading(ga.page, '採購單')).toBeVisible();
    await ga.page.getByTestId('po-search').locator('visible=true').fill(S.poNo);
    const card = ga.page.locator('[data-testid="po-card"]:visible', { hasText: S.poNo });
    await expect(card).toHaveCount(1);
    await card.getByTestId('open-detail').click();
    await expect(dialog(ga.page).getByTestId('po-detail')).toBeVisible();
    await expect(dialog(ga.page).getByTestId('pd-dest-default')).toContainText('預設出貨對象');
    await dialog(ga.page).getByTestId('act-edit').click();
    await expect(heading(ga.page, '編輯採購單')).toBeVisible();
    const form = ga.page.getByTestId('po-form').locator('visible=true');
    // 預設出貨對象：指定門市；品項 1 沿用單頭、品項 2 指定部門
    await expect(form.getByTestId('pe-dest-type')).toHaveValue('STORE');
    await expect(form.getByTestId('pe-item-dest-0')).toHaveValue('INHERIT');
    await expect(form.getByTestId('pe-item-dest-1')).toHaveValue('DEPARTMENT');
    await expect(form.getByTestId('pe-item-unit-1')).toHaveValue(deptId);
    // 單頭改成總部部門時，會顯示該部門的確認人說明（有主管）
    await form.getByTestId('pe-dest-type').selectOption('DEPARTMENT');
    await form.getByTestId('pe-dest-unit').selectOption(deptId);
    await expect(form.getByTestId('pe-dest-confirmers')).toContainText('主管');
    // 改回指定門市後儲存（不改內容也可以存）
    await form.getByTestId('pe-dest-type').selectOption('STORE');
    await expect(form.getByTestId('pe-dest-store')).toBeVisible();
    await ga.page.getByTestId('back-list').locator('visible=true').click();
    // 下訂（資料庫函式，含稅 ≤ 5,000 免核准）
    const fresh = await callFn(users.ga.client, 'ga_ws_po_get', { p_id: S.poId });
    const placed = await callFn(users.ga.client, 'ga_ws_po_action', { p_id: S.poId, p_action: 'place_order', p_expected_updated_at: fresh.data.updated_at, p_note: null });
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    S.items = placed.data.items;
    // 登錄到貨（分三次：第一次門市 2 台＋部門 1 台；第二、三次各門市 1 台）
    await nav(ga.page, '採購單');
    await ga.page.getByTestId('po-search').locator('visible=true').fill(S.poNo);
    await ga.page.locator('[data-testid="po-card"]:visible', { hasText: S.poNo }).getByTestId('open-detail').click();
    await dialog(ga.page).getByTestId('act-receipt').click();
    const rf = dialog(ga.page).getByTestId('receipt-form');
    await expect(rf).toBeVisible();
    await rf.getByTestId('rc-delivered-0').fill('2');
    await expect(rf.getByTestId('rc-confirm-preview')).toContainText('將建立 2 筆「待門市確認」');
    await expect(rf.getByTestId('rc-confirm-group')).toHaveCount(2);
    await rf.getByTestId('rc-submit').click();
    await expect(dialog(ga.page).getByTestId('pd-created-cards')).toContainText('待門市確認');
    await expect(dialog(ga.page).getByTestId('pd-confirmation')).toHaveCount(2);
    await dialog(ga.page).getByTestId('pd-close').click();
    const second = await callFn(users.ga.client, 'ga_ws_po_receive', { p_po_id: S.poId, p_header: {}, p_lines: [{ po_item_id: S.items[0].id, delivered_qty: 1 }], p_key: key() });
    expect(second.ok, JSON.stringify(second)).toBe(true);
    const third = await callFn(users.ga.client, 'ga_ws_po_receive', { p_po_id: S.poId, p_header: {}, p_lines: [{ po_item_id: S.items[0].id, delivered_qty: 1 }], p_key: key() });
    expect(third.ok, JSON.stringify(third)).toBe(true);
    expect((await confs())).toHaveLength(4);
    expect(real(ga.errors), '總務端 console／頁面錯誤').toEqual([]);
  } finally {
    await ga.ctx.close();
  }
});

test('2. 店長（手機 390）：首頁待收貨 → 清單（無金額與廠商）→ 批次確認收貨 → 另一批回報異常', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '劇本固定使用總務桌機＋店長手機，只在桌機 project 跑一次');
  test.setTimeout(300_000);
  const sm = await open(browser, 'store_a', 'phone');
  try {
    await openGaCenter(sm.page);
    await expect(sm.page.getByTestId('home-item-store_receive')).toBeVisible();
    await expect(sm.page.getByTestId('home-count-store_receive')).toHaveText('3');
    await sm.page.getByTestId('home-item-store_receive').getByRole('button').first().click();
    await expect(heading(sm.page, '待收貨')).toBeVisible();
    const rows = sm.page.getByTestId('pr-row').locator('visible=true');
    await expect(rows).toHaveCount(3);
    // 手機版面：不橫向捲動；只有單號、品名、數量、到貨日與剩餘工作天，沒有金額與廠商
    expect(await noPageOverflow(sm.page), '手機待收貨清單不該橫向捲動').toBe(true);
    await shot(sm.page, 'po-receive-mobile-390');
    const text = await sm.page.getByTestId('pr-row').first().innerText();
    expect(text).toContain(S.poNo);
    expect(text).toContain(part.name);
    expect(text).toMatch(/剩 \d 個工作天|今天是最後一天/);
    const pageText = await sm.page.locator('body').innerText();
    expect(pageText).not.toContain(vendor.name);
    expect(pageText).not.toMatch(/NT\$|單價|含稅|未稅/);
    // 回報異常：第二批；說明必填
    const secondId = (await confs()).filter((c) => c.dest_type === 'STORE')[1].id;
    await sm.page.getByTestId('pr-report-' + secondId).click();
    await sm.page.getByTestId('pr-report-submit').click();
    await expect(sm.page.getByTestId('pr-report-error')).toContainText('請寫下');
    await sm.page.getByTestId('pr-report-text-input').fill('外箱破損，少 1 台');
    await sm.page.getByTestId('pr-report-submit').click();
    await expect(sm.page.getByTestId('pr-notice')).toContainText('已回報異常');
    await expect.poll(async () => ((await confs()).find((c) => c.id === secondId) as any).status).toBe('REPORTED');
    // 第一批：勾選、寫備註、確認收貨（第三批留著，之後超過期限由總務代確認）
    const firstId = (await confs()).filter((c) => c.dest_type === 'STORE')[0].id;
    await sm.page.getByTestId('pr-check-' + firstId).check();
    await sm.page.getByTestId('pr-note').fill('標籤已貼好');
    await sm.page.getByTestId('pr-confirm').click();
    await expect(sm.page.getByTestId('pr-notice')).toContainText('已確認收貨 1 筆');
    await expect.poll(async () => ((await confs()).find((c) => c.id === firstId) as any).status).toBe('CONFIRMED');
    const cards = ((await db().from('ga_equipment').select('status,confirm_id,store_id').eq('confirm_id', firstId)).data || []) as any[];
    expect(cards.length).toBe(2);
    for (const c of cards) expect(c).toMatchObject({ status: 'ACTIVE', store_id: st.VW001.id });
    // 異常保留的那一列仍在清單，標示異常保留且沒有勾選框
    await expect(sm.page.getByTestId('pr-row').locator('visible=true').filter({ hasText: '異常保留' })).toHaveCount(1);
    expect(real(sm.errors), '店長端 console／頁面錯誤').toEqual([]);
  } finally {
    await sm.ctx.close();
  }
});

test('3. 總務（桌機）：待門市確認清單處理異常（放行）、超過 5 個工作天代確認（原因必填）；店長端顯示總務代確認；部門主管確認部門那一批', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '劇本固定使用總務桌機＋店長手機，只在桌機 project 跑一次');
  test.setTimeout(300_000);
  const all = await confs();
  const reported = all.find((c) => c.status === 'REPORTED')!;
  const pending = all.find((c) => c.status === 'PENDING' && c.dest_type === 'STORE')!;
  const dept = all.find((c) => c.dest_type === 'DEPARTMENT')!;
  expect(reported && pending && dept).toBeTruthy();
  await backdateConfirmation(pending.id, taipeiDate(-12), taipeiDate(-1)); // 第 5 個工作天已過
  const ga = await open(browser, 'ga', 'desktop');
  try {
    await openGaCenter(ga.page);
    await nav(ga.page, '待門市確認');
    await expect(heading(ga.page, '待門市確認')).toBeVisible();
    await expect(ga.page.getByTestId('pdc-summary')).toContainText('異常保留');
    await expect(ga.page.getByTestId('pdc-reported')).toHaveText('1');
    await ga.page.setViewportSize({ width: 1920, height: 1080 });
    await shot(ga.page, 'po-delivery-desktop-1920');
    // 異常放行
    await ga.page.getByTestId('pdc-release-' + reported.id).click();
    await ga.page.getByTestId('pdc-rel-note').fill('已與廠商補寄');
    await ga.page.getByTestId('pdc-rel-submit').click();
    await expect(ga.page.getByTestId('pdc-notice')).toContainText('已放行');
    await expect.poll(async () => ((await confs()).find((c) => c.id === reported.id) as any).status).toBe('PENDING');
    // 代確認：勾選超過期限的那一筆；原因必填
    await ga.page.getByTestId('pdc-check-' + pending.id).check();
    await ga.page.getByTestId('pdc-proxy').click();
    await ga.page.getByTestId('pdc-proxy-submit').click();
    await expect(ga.page.getByTestId('pdc-proxy-error')).toContainText('必須填寫原因');
    await ga.page.getByTestId('pdc-proxy-reason').fill('已電話向店長確認貨已到');
    await ga.page.getByTestId('pdc-proxy-submit').click();
    await expect(ga.page.getByTestId('pdc-notice')).toContainText('已代確認 1 筆');
    await expect.poll(async () => ((await confs()).find((c) => c.id === pending.id) as any).status).toBe('PROXY_CONFIRMED');
    expect(((await confs()).find((c) => c.id === pending.id) as any)).toMatchObject({ proxy_reason: '已電話向店長確認貨已到', proxy_by: users.ga.id });
    // 部門收貨人設定視窗可開、可選部門
    await ga.page.getByTestId('pdc-receivers').click();
    await ga.page.getByTestId('pdc-recv-unit').selectOption(deptId);
    await expect(ga.page.getByTestId('pdc-recv-now')).toContainText('主管');
    await dialog(ga.page).getByRole('button', { name: '關閉' }).click();
    expect(real(ga.errors), '總務端 console／頁面錯誤').toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  // 店長端：已完成分頁顯示「總務代確認」與原因（手機）
  const sm = await open(browser, 'store_a', 'phone');
  try {
    await openGaCenter(sm.page);
    await nav(sm.page, '待收貨');
    await sm.page.getByTestId('pr-tab-done').click();
    await expect(sm.page.getByTestId('pr-proxy').first()).toContainText('已電話向店長確認貨已到');
    expect(await noPageOverflow(sm.page)).toBe(true);
    // 放行後回到待確認，可確認
    await sm.page.getByTestId('pr-tab-open').click();
    await sm.page.getByTestId('pr-check-' + reported.id).check();
    await sm.page.getByTestId('pr-confirm').click();
    await expect(sm.page.getByTestId('pr-notice')).toContainText('已確認收貨 1 筆');
    expect(real(sm.errors), '店長端 console／頁面錯誤').toEqual([]);
  } finally {
    await sm.ctx.close();
  }
  // 部門主管確認部門那一批
  const dm = await open(browser, 'dept_mgr', 'desktop');
  try {
    await openGaCenter(dm.page);
    await nav(dm.page, '待收貨');
    await dm.page.getByTestId('pr-check-' + dept.id).check();
    await dm.page.getByTestId('pr-confirm').click();
    await expect(dm.page.getByTestId('pr-notice')).toContainText('已確認收貨 1 筆');
    await expect.poll(async () => ((await confs()).find((c) => c.id === dept.id) as any).status).toBe('CONFIRMED');
    expect((await confs()).every((c) => ['CONFIRMED', 'PROXY_CONFIRMED'].includes(c.status))).toBe(true);
    const cards = ((await db().from('ga_equipment').select('status').eq('source_purchase_order_id', S.poId)).data || []) as any[];
    expect(cards.length).toBe(5);
    expect(cards.every((c) => c.status === 'ACTIVE')).toBe(true);
    expect(real(dm.errors), '部門主管端 console／頁面錯誤').toEqual([]);
  } finally {
    await dm.ctx.close();
  }
  expect(errorsAll).toEqual([]);
});
