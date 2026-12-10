import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type BrowserContext, type Locator, type Page, test } from '@playwright/test';
import { BYPASS_HEADERS, TEST_ORIGIN } from '../support/auth';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedLocation, seedLocationPart, stores } from '../support/m7m8-fixtures';
import { seedRequest, seedVendor, taipeiToday } from '../support/m7m8-po-fixtures';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { gaNavTo, gaNavToIn, noPageOverflow, openGaCenter, openGaSide, shell, sideLabels, visibleHeading } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { CARD_PART_HINT } from '../../lib/workspace/general-affairs/inventory-stock-rules';

// GAC2 多角色劇本：總務整併第二批驗收（取代 GAS2.printer-journey 與 M9-GAJ.printer-journey 的範圍；DEV 專用，只在 desktop-1440 project 跑一次）。
// 角色：總務、採購核准主管、店長 A（VW001，手機 390）、店長 B（ZT01，手機 390）、設施專屬權限角色、人資主管（只讀交接）。
//  1. 總務在商品主檔建品類（必填設定：品牌、型號、序號、保固）並建品號（01 螢幕、02 剪刀、03 影印紙、04 高價線材、07 招牌）；螢幕品號沒填保固被擋。
//  2. 採購單：品項必須選品號（自由品名不能入庫）；送核准、主管核准、下訂、驗收入庫 → 卡號＝品類 4 碼＋日期＋流水 001、狀態庫存中、列管／列帳財產編號依該批含稅單價；03 只入數量；04 A 批低價只入數量、B 批高價建卡。
//  3. 店長 A 開兩張需求單（剪刀 2 把、影印紙 3 包）→ 總務選卡出庫（列印出庫單）與數量出庫；數量出庫卡品號被擋；店長 A 在設備清冊看到卡、貼標待辦出現。
//  4. 卡品號不能做數量入庫（CARD_PART_NO_QTY 白話訊息）。
//  5. 門市退回螢幕：設備轉移單轉回倉庫，卡號、財產編號不變、狀態回庫存中、數量庫存不增加。
//  6. 07 招牌卡：設備轉移單轉到另一家門市（店長 B 收貨）；轉到倉庫或總部被擋「設施只能轉到門市」。
//  7. 設施專屬權限角色：看得到 07 卡、看不到一般設備卡。
//  8. 人資主管唯讀交接仍正常（回歸）。
// 資料名稱帶 [自動測試]M7M8 標記，品類用隨機 4 碼英文碼；結束清除。截圖存到 GAC2_SHOTS_DIR。
const SHOTS_DIR = process.env.GAC2_SHOTS_DIR || 'C:/Users/user/AppData/Local/Temp/claude/36e794268116a3de/d1e4e6e3-27a0-4dd4-9541-2a60dc84acc3/scratchpad/gac2-shots';
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const desktop = { viewport: { width: 1920, height: 1080 } };
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

const GA_PERMS = [
  'general_affairs.service_center.access', 'general_affairs.item_master.manage', 'general_affairs.item_master.view', 'general_affairs.part.manage', 'general_affairs.part.view',
  'general_affairs.equipment.manage', 'general_affairs.equipment.view', 'general_affairs.property.manage', 'general_affairs.property.view',
  'general_affairs.purchase_review.manage', 'general_affairs.purchase_review.view', 'general_affairs.inventory_transaction.manage', 'general_affairs.inventory_location.manage',
  'general_affairs.vendor.view', 'general_affairs.request.manage', 'general_affairs.request.view_all', 'general_affairs.request.view_own_store', 'general_affairs.request.create',
  'general_affairs.part_fulfillment.manage', 'general_affairs.part_fulfillment.view',
];
const STORE_PERMS = [
  'general_affairs.service_center.access', 'general_affairs.request.create', 'general_affairs.request.view_own_store', 'general_affairs.request.comment_own_store', 'general_affairs.request.confirm_own_store',
];
const BOSS_PERMS = ['general_affairs.service_center.access', 'general_affairs.purchase_order.approve', 'general_affairs.purchase_review.view'];
const FAC_PERMS = ['general_affairs.service_center.access', 'general_affairs.facility.view', 'general_affairs.facility.manage'];
const HR_PERMS = ['general_affairs.stocktake.approve', 'general_affairs.custody.view', 'general_affairs.handover.view', 'employee.promotion.batch'];

const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const db = () => adminDb();
const today8 = () => taipeiToday();
const A = '/api/workspace/general-affairs';

let ga: Persona; let boss: Persona; let smA: Persona; let smB: Persona; let fac: Persona; let hr: Persona;
let sid: Record<string, string> = {};
let vendor: any; let loc: any;
const S = {
  cats: {} as Record<string, { id: string; code: string; name: string }>,
  parts: {} as Record<string, any>,
  po1: { no: '', id: '' }, po2: { no: '', id: '' },
  cards: {} as Record<string, any[]>,
  reqScissors: { no: '', id: '' }, reqPaper: { no: '', id: '' },
  issueNo: '', screenCard: null as any, signCard: null as any, paperBefore: 0,
};
const allErrors: string[] = [];
const layoutIssues: string[] = [];
const steps: { step: string; result: string; shots: string[] }[] = [];
let curShots: string[] = [];
let seq = 0;

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== 'desktop-1440') return;
  test.setTimeout(300_000);
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  for (const f of fs.readdirSync(SHOTS_DIR)) if (/^\d.*\.png$/.test(f) || f === 'steps.json') fs.rmSync(path.join(SHOTS_DIR, f), { force: true });
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersona('c2_ga', GA_PERMS, { fullName: 'GAC2 總務' });
  boss = await mkPersona('c2_boss', BOSS_PERMS, { fullName: 'GAC2 採購主管' });
  smA = await mkPersona('c2_sma', STORE_PERMS, { storeCode: 'VW001', fullName: 'GAC2 店長A' });
  smB = await mkPersona('c2_smb', STORE_PERMS, { storeCode: 'ZT01', fullName: 'GAC2 店長B' });
  fac = await mkPersona('c2_fac', FAC_PERMS, { fullName: 'GAC2 設施專員' });
  hr = await mkPersona('c2_hr', HR_PERMS, { fullName: 'GAC2 人資主管' });
  vendor = await seedVendor('GC2');
  loc = await seedLocation(null, 'GC2-總部倉');
});
test.afterAll(async ({}, testInfo) => {
  if (testInfo.project.name !== 'desktop-1440') return;
  fs.writeFileSync(path.join(SHOTS_DIR, 'steps.json'), JSON.stringify({ steps, allErrors, layoutIssues }, null, 2));
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga, boss, smA, smB, fac, hr].filter(Boolean)), '清除測試帳號').toEqual([]);
});
test.beforeEach(({}, testInfo) => { test.skip(testInfo.project.name !== 'desktop-1440', '劇本固定使用桌機＋店長手機，只在桌機 project 跑一次'); curShots = []; });
test.afterEach(({}, testInfo) => { steps.push({ step: testInfo.title, result: testInfo.status || '', shots: curShots }); });

// ------------------------------------------------------------------ 共用工具
type Who = { ctx: BrowserContext; page: Page };
async function open(browser: Browser, p: Persona, kind: 'desktop' | 'phone' = 'desktop'): Promise<Who> {
  const ctx = await browser.newContext({ baseURL: TEST_ORIGIN, storageState: p.state, serviceWorkers: 'block', extraHTTPHeaders: BYPASS_HEADERS, ...(kind === 'phone' ? mobile : desktop) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => allErrors.push(`[${p.key}] ${String(e)}`));
  page.on('console', (m) => m.type() === 'error' && allErrors.push(`[${p.key}] ${m.text()}`));
  await page.addInitScript(() => { (window as any).print = () => { (window as any).__printed = ((window as any).__printed || 0) + 1; }; });
  return { ctx, page };
}
async function shot(page: Page, name: string) {
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.evaluate(() => (document as any).fonts?.ready).catch(() => undefined);
  seq += 1;
  const file = `${String(seq).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: path.join(SHOTS_DIR, file) });
  curShots.push(file);
  if (!(await noPageOverflow(page).catch(() => true))) layoutIssues.push(`${file}：頁面有橫向捲動`);
}
async function nav(page: Page, label: string) {
  await openGaSide(page);
  const aside = shell(page).locator('aside');
  const btn = aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first();
  if (!(await btn.isVisible())) for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
  await aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const sh = (page: Page) => page.locator('[data-testid="ga-shell"]:visible').first();
const vis = (page: Page, testid: string): Locator => page.getByTestId(testid).locator('visible=true');
const searchBox = (page: Page) => page.getByRole('searchbox', { name: /搜尋/ }).locator('visible=true').first();
const heading = (page: Page, name: string) => visibleHeading(page, name);
async function pickIn(scope: Locator, testid: string, term: string) {
  const input = scope.getByTestId(testid).locator('visible=true').first();
  await input.click();
  await input.fill(term);
  const opt = scope.getByTestId(`${testid}-option`).filter({ hasText: term }).first();
  await expect(opt).toBeVisible();
  await opt.click();
  await expect(scope.getByTestId(`${testid}-picked`).locator('visible=true').first()).toBeVisible();
}
const LEGACY_TERMS = ['設備分類', '型號範本', '架型', '料件分類'];
async function noLegacyTerms(page: Page, where: string) {
  const text = await page.locator('body').innerText();
  for (const t of LEGACY_TERMS) if (text.includes(t)) legacyHits.push(`${where}：出現「${t}」`);
}
const legacyHits: string[] = [];
const partName = (k: string) => S.parts[k].name as string;
const cardsOfPo = async (poId: string) => ((await db().from('ga_equipment').select('*').eq('source_purchase_order_id', poId).is('deleted_at', null).order('asset_code')).data || []) as any[];
const cardsOfPart = (k: string) => (S.cards[k] || []);
const dbCard = async (id: string) => (await db().from('ga_equipment').select('*').eq('id', id).single()).data as any;
const balance = async (partId: string) => Number((await db().from('ga_inventory_balances').select('quantity_base').eq('location_id', loc.id).eq('part_id', partId).maybeSingle()).data?.quantity_base ?? 0);
const dbPo = async (id: string) => (await db().from('ga_purchase_orders').select('*').eq('id', id).single()).data as any;

async function uniqueCode(tag: string): Promise<string> {
  for (let n = 0; n < 60; n += 1) {
    const h = crypto.createHash('sha1').update(`gc2|${Date.now()}|${tag}|${n}|${Math.random()}`).digest();
    const code = Array.from({ length: 4 }, (_, i) => String.fromCharCode(65 + (h[i] % 26))).join('');
    const exist = await db().from('ga_item_categories').select('id').eq('code', code).maybeSingle();
    if (!exist.data) return code;
  }
  throw new Error('找不到可用的品類英文碼');
}

// ------------------------------------------------------------------ 1. 商品主檔
type CatSpec = { key: string; mgmt: string; label: string; cls: string; life: string; flags: string[] };
const CAT_SPECS: CatSpec[] = [
  { key: 'monitor', mgmt: '01', label: 'GC2 螢幕', cls: '71', life: '3', flags: ['requires_brand', 'requires_model', 'requires_serial_number', 'requires_warranty'] },
  { key: 'scissors', mgmt: '02', label: 'GC2 剪刀', cls: '51', life: '', flags: [] },
  { key: 'paper', mgmt: '03', label: 'GC2 影印紙', cls: '51', life: '', flags: [] },
  { key: 'cable', mgmt: '04', label: 'GC2 高價線材', cls: '71', life: '3', flags: [] },
];
type PartSpec = { key: string; cat: string; label: string; unit: string; brand?: string; model?: string; warranty?: string; note?: string };
const PART_SPECS: PartSpec[] = [
  { key: 'monitor', cat: 'monitor', label: 'GC2 螢幕', unit: '台', brand: 'ASUS', model: 'VA24-GC2', warranty: '12', note: 'GC2 貼在螢幕背面右下角' },
  { key: 'scissors', cat: 'scissors', label: 'GC2 剪刀', unit: '把' },
  { key: 'paper', cat: 'paper', label: 'GC2 影印紙', unit: '包' },
  { key: 'cable', cat: 'cable', label: 'GC2 HDMI 線', unit: '條' },
  { key: 'sign', cat: 'SIGN', label: 'GC2 招牌', unit: '座' },
];

test('1 總務在商品主檔建品類必填設定、建品號（01 螢幕、02 剪刀、03 影印紙、04 高價線材、07 招牌）；螢幕沒填保固被擋', async ({ browser }) => {
  test.setTimeout(600_000);
  const w = await open(browser, ga);
  const page = w.page;
  try {
    await openGaCenter(page);
    await nav(page, '商品主檔設定');
    await expect(heading(page, '商品主檔設定')).toBeVisible();
    for (const spec of CAT_SPECS) {
      const code = await uniqueCode(spec.key);
      await vis(page, 'im-create').click();
      const d = dialog(page);
      await d.getByTestId('im-form-mgmt').selectOption(spec.mgmt);
      await d.getByTestId('im-form-name').fill(m7Name(spec.label));
      await d.getByTestId('im-form-code').fill(code);
      await d.getByTestId('im-form-class').selectOption(spec.cls);
      if (spec.life) await d.getByTestId('im-form-life').fill(spec.life);
      await d.getByTestId('im-form-label').selectOption('SMALL');
      for (const f of spec.flags) await d.getByTestId(`im-form-${f}`).check();
      if (spec.key === 'monitor') await shot(page, '商品主檔新增螢幕品類必填設定');
      await d.getByTestId('im-form-save').click();
      await expect(vis(page, 'im-notice')).toContainText(code);
      const row = (await db().from('ga_item_categories').select('*').eq('code', code).single()).data as any;
      expect(row).toMatchObject({ mgmt_code: spec.mgmt, default_asset_class_code: spec.cls, label_spec: 'SMALL' });
      for (const f of ['requires_brand', 'requires_model', 'requires_serial_number', 'requires_warranty']) expect(row[f], `${spec.key}.${f}`).toBe(spec.flags.includes(f));
      S.cats[spec.key] = { id: row.id, code, name: row.name };
    }
    const sign = (await db().from('ga_item_categories').select('id,code,name,mgmt_code').eq('code', 'SIGN').single()).data as any;
    expect(sign.mgmt_code).toBe('07');
    S.cats.SIGN = { id: sign.id, code: 'SIGN', name: sign.name };
    await expect(vis(page, `im-cat-${S.cats.monitor.code}`)).toBeVisible();
    await expect(vis(page, `im-req-${S.cats.monitor.code}`)).toContainText('保固');
    await noLegacyTerms(page, '商品主檔設定');
    await shot(page, '商品主檔品類列表');

    // 建品號
    for (const p of PART_SPECS) {
      await gaNavTo(page, '新增料件', '料件管理');
      const f = sh(page);
      await f.getByLabel('料件名稱').fill(m7Name(p.label));
      await f.getByTestId('part-item-category').selectOption(S.cats[p.cat].id);
      await f.getByLabel(/基本庫存單位/).fill(p.unit);
      if (p.brand) await f.getByLabel('品牌').fill(p.brand);
      if (p.model) await f.getByLabel('型號').fill(p.model);
      if (p.key === 'monitor') {
        // 品類勾必填保固：沒填保固月數被擋（品號層檢查）
        await f.locator('button[type="submit"]').click();
        await expect(f.getByRole('alert').filter({ hasText: '預設保固月數' }).first()).toBeVisible();
        expect(((await db().from('ga_parts').select('id').eq('name', m7Name(p.label))).data || [])).toHaveLength(0);
        await shot(page, '螢幕品號沒填保固被擋');
        await f.getByTestId('part-warranty-months').fill(p.warranty!);
        if (p.note) await f.getByTestId('part-label-note').fill(p.note);
      }
      await f.locator('button[type="submit"]').click();
      await expect(f.getByText(/已新增料件/)).toBeVisible();
      const row = (await db().from('ga_parts').select('*').eq('name', m7Name(p.label)).single()).data as any;
      expect(row.item_category_id).toBe(S.cats[p.cat].id);
      expect(row.part_code, `${p.key} 品號`).toMatch(new RegExp(`^0[1-7]${S.cats[p.cat].code}\\d{3}$`));
      S.parts[p.key] = row;
    }
    expect(S.parts.monitor.part_code.startsWith('01')).toBe(true);
    expect(S.parts.sign.part_code.startsWith('07')).toBe(true);
    // 03、04 品號可以當倉庫的數量庫存料件；卡品號不行（見步驟 4）
    await seedLocationPart(loc.id, S.parts.paper.id);
    await seedLocationPart(loc.id, S.parts.cable.id);
    expect(real(allErrors)).toEqual([]);
  } finally { await w.ctx.close(); }
});

// ------------------------------------------------------------------ 2. 採購單
async function buildPo(page: Page, lines: { key: string; qty: string; price: string }[], noteTag: string) {
  await nav(page, '採購單');
  await expect(heading(page, '採購單')).toBeVisible();
  await vis(page, 'new-po').click();
  const form = page.getByTestId('po-form').locator('visible=true');
  await expect(form).toBeVisible();
  await pickIn(form, 'pe-vendor', vendor.name);
  await pickIn(form, 'pe-location', loc.name);
  await form.getByTestId('pe-notes').fill(m7Name(noteTag));
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) await form.getByTestId('pe-add-item').click();
    await form.getByTestId(`pe-mode-part-${i}`).check();
    await pickIn(form, `pe-part-${i}`, partName(lines[i].key));
    await form.getByTestId(`pe-qty-${i}`).fill(lines[i].qty);
    await form.getByTestId(`pe-price-${i}`).fill(lines[i].price);
  }
  return form;
}
async function openPo(page: Page, poNo: string) {
  await nav(page, '採購單');
  await expect(heading(page, '採購單')).toBeVisible();
  await vis(page, 'po-search').fill(poNo);
  const card = page.locator('[data-testid="po-card"]:visible', { hasText: poNo });
  await expect(card).toHaveCount(1);
  await card.getByTestId('open-detail').click();
  await expect(dialog(page).getByTestId('po-detail')).toBeVisible();
}
async function poAct(page: Page, action: string, expectNotice: RegExp, noteText?: string) {
  const d = dialog(page);
  await d.getByTestId(`act-${action}`).click();
  await expect(d.getByTestId('action-form')).toBeVisible();
  if (noteText !== undefined) await d.getByTestId('f-note').fill(noteText);
  await d.getByTestId('action-submit').click();
  await expect(d.getByTestId('pd-notice')).toContainText(expectNotice);
}

test('2a 採購單：品項必須選品號（自由品名不能入庫）；開兩張單（螢幕、剪刀、影印紙、線材 A 批、招牌；線材 B 批與列帳螢幕）送核准、主管核准、下訂', async ({ browser }) => {
  test.setTimeout(600_000);
  const w = await open(browser, ga);
  const page = w.page;
  try {
    await openGaCenter(page);
    // PO1
    const form = await buildPo(page, [
      { key: 'monitor', qty: '2', price: '30000' }, { key: 'scissors', qty: '3', price: '150' }, { key: 'paper', qty: '10', price: '60' },
      { key: 'cable', qty: '10', price: '300' }, { key: 'sign', qty: '1', price: '2000' },
    ], 'GC2-PO1');
    await expect(form.getByTestId('pe-card-hint-0')).toBeVisible(); // 螢幕：預計建卡提示
    await expect(form.getByTestId('pe-card-hint-1')).toBeVisible();
    // 自由品名不能入庫：加一項自由品名 → 到貨處理只剩「不入庫」，並說明要選品號
    await form.getByTestId('pe-add-item').click();
    await form.getByTestId('pe-mode-free-5').check();
    await expect(form.getByTestId('pe-free-note-5')).toContainText('要入庫或建設備卡請改選「選料件」');
    await expect(form.getByTestId('pe-mode-5').locator('option[value="STOCK"]')).toHaveCount(0);
    await expect(form.getByTestId('pe-mode-5').locator('option[value="DIRECT_ASSET"]')).toHaveCount(0);
    await shot(page, '採購單品項必須選品號');
    await form.getByTestId('pe-remove-5').click();
    await expect(form.getByTestId('pe-item')).toHaveCount(5);
    await noLegacyTerms(page, '採購單編輯');
    await shot(page, '採購單五個品項');
    await form.getByTestId('pe-save').click();
    await expect(vis(page, 'pe-saved')).toBeVisible();
    S.po1.no = (await vis(page, 'pe-po-no').textContent())!.trim();
    S.po1.id = ((await db().from('ga_purchase_orders').select('id').eq('po_no', S.po1.no).single()).data as any).id;
    const items = ((await db().from('ga_purchase_order_items').select('part_id,quantity,unit_price,fulfil_mode').eq('po_id', S.po1.id)).data || []) as any[];
    expect(items).toHaveLength(5);
    expect(items.every((i) => !!i.part_id && i.fulfil_mode === 'STOCK')).toBe(true);
    await vis(page, 'back-list').click();

    // PO2：線材 B 批（高價）＋列帳螢幕
    const f2 = await buildPo(page, [{ key: 'cable', qty: '2', price: '25000' }, { key: 'monitor', qty: '1', price: '100000' }], 'GC2-PO2');
    await f2.getByTestId('pe-save').click();
    await expect(vis(page, 'pe-saved')).toBeVisible();
    S.po2.no = (await vis(page, 'pe-po-no').textContent())!.trim();
    S.po2.id = ((await db().from('ga_purchase_orders').select('id').eq('po_no', S.po2.no).single()).data as any).id;
    await vis(page, 'back-list').click();

    // 送核准
    for (const po of [S.po1, S.po2]) {
      await openPo(page, po.no);
      await poAct(page, 'submit', /已送核准/, 'GAC2 請主管核准');
      await dialog(page).getByTestId('pd-close').click();
      expect((await dbPo(po.id)).status).toBe('PENDING_APPROVAL');
    }
    await shot(page, '兩張採購單已送核准');
  } finally { await w.ctx.close(); }

  const b = await open(browser, boss);
  try {
    await openGaCenter(b.page);
    await nav(b.page, '待簽核採購單');
    for (const po of [S.po1, S.po2]) {
      const card = b.page.locator('[data-testid="ap-card"]:visible', { hasText: po.no });
      await expect(card).toHaveCount(1);
      await card.getByTestId('open-approve').click();
      await poAct(b.page, 'approve', /已核准/, '同意');
      await dialog(b.page).getByTestId('pd-close').click().catch(() => undefined);
      expect((await dbPo(po.id)).status).toBe('APPROVED');
    }
    await shot(b.page, '主管核准採購單');
  } finally { await b.ctx.close(); }

  const w2 = await open(browser, ga);
  try {
    await openGaCenter(w2.page);
    for (const po of [S.po1, S.po2]) {
      await openPo(w2.page, po.no);
      await poAct(w2.page, 'place_order', /已下訂/);
      await dialog(w2.page).getByTestId('pd-close').click();
      expect((await dbPo(po.id)).status).toBe('ORDERED');
    }
  } finally { await w2.ctx.close(); }
});

test('2b 驗收入庫：卡號品類碼＋日期＋001、庫存中、列管／列帳財產編號依該批含稅單價；03 與 04 A 批只入數量', async ({ browser }) => {
  test.setTimeout(600_000);
  const w = await open(browser, ga);
  const page = w.page;
  try {
    await openGaCenter(page);
    await openPo(page, S.po1.no);
    const d = dialog(page);
    await d.getByTestId('act-receipt').click();
    await expect(d.getByTestId('receipt-form')).toBeVisible();
    await expect(d.getByTestId('rc-line')).toHaveCount(5);
    await shot(page, '驗收入庫表單');
    await d.getByTestId('rc-submit').click();
    await expect(d.getByTestId('pd-notice')).toContainText('已建 6 張設備卡');
    await expect(d.getByTestId('pd-created-card')).toHaveCount(6);
    await expect(d.getByTestId('pd-status')).toHaveText('全部到貨');
    await shot(page, '驗收入庫建卡完成');
    await d.getByTestId('pd-close').click();

    await openPo(page, S.po2.no);
    await d.getByTestId('act-receipt').click();
    await d.getByTestId('rc-submit').click();
    await expect(d.getByTestId('pd-notice')).toContainText('已建 3 張設備卡');
    await d.getByTestId('pd-close').click();
  } finally { await w.ctx.close(); }

  const t = today8();
  const c1 = await cardsOfPo(S.po1.id);
  const c2 = await cardsOfPo(S.po2.id);
  const by = (list: any[], k: string) => list.filter((c) => c.part_id === S.parts[k].id);
  for (const k of ['monitor', 'scissors', 'cable', 'sign']) S.cards[k] = [...by(c1, k), ...by(c2, k)];
  // 螢幕：PO1 兩台列管（同批子編碼 001、002）＋PO2 一台列帳；卡號＝品類 4 碼＋日期＋流水
  const mon1 = by(c1, 'monitor');
  expect(mon1).toHaveLength(2);
  expect(mon1.map((c) => c.asset_code).sort()).toEqual([`${S.cats.monitor.code}${t}001`, `${S.cats.monitor.code}${t}002`]);
  for (const c of mon1) expect(c).toMatchObject({ status: 'IN_STOCK', store_id: null, inventory_location_id: loc.id, property_type: 'CONTROL', asset_class_code: '71', has_warranty: true });
  expect(mon1.map((c) => c.property_no).sort().every((n: string) => /^FKR871\d{5}00[12]$/.test(n))).toBe(true);
  expect(Number(mon1[0].acquisition_amount_gross)).toBe(31500);
  const mon2 = by(c2, 'monitor');
  expect(mon2).toHaveLength(1);
  expect(mon2[0]).toMatchObject({ status: 'IN_STOCK', property_type: 'LEDGER', asset_class_code: '71' });
  expect(mon2[0].property_no).toMatch(/^FKR171\d{5}$/);
  expect(mon2[0].asset_code).toBe(`${S.cats.monitor.code}${t}003`);
  expect(Number(mon2[0].acquisition_amount_gross)).toBe(105000);
  // 剪刀：3 張卡、庫存中；單價 150 不編財產編號
  const sc = by(c1, 'scissors');
  expect(sc.map((c) => c.asset_code).sort()).toEqual([1, 2, 3].map((n) => `${S.cats.scissors.code}${t}00${n}`));
  for (const c of sc) { expect(c).toMatchObject({ status: 'IN_STOCK', store_id: null, inventory_location_id: loc.id }); expect(c.property_no).toBeNull(); }
  // 招牌（07）：一張卡，卡號是 SIGN＋日期＋001，庫存中
  const sg = by(c1, 'sign');
  expect(sg).toHaveLength(1);
  expect(sg[0].asset_code).toMatch(new RegExp(`^SIGN${t}\\d{3}$`));
  expect(sg[0].status).toBe('IN_STOCK');
  // 影印紙（03）：只入數量，不建卡
  expect(by(c1, 'paper')).toHaveLength(0);
  expect(await balance(S.parts.paper.id)).toBe(10);
  // 線材：A 批（單價 300）只入數量；B 批（單價 25,000 含稅 26,250）建卡並給財產編號（列管），數量庫存不變
  const cab = by(c2, 'cable');
  expect(by(c1, 'cable')).toHaveLength(0);
  expect(cab).toHaveLength(2);
  expect(cab.map((c) => c.asset_code).sort()).toEqual([`${S.cats.cable.code}${t}001`, `${S.cats.cable.code}${t}002`]);
  for (const c of cab) { expect(c).toMatchObject({ status: 'IN_STOCK', property_type: 'CONTROL' }); expect(c.property_no).toMatch(/^FKR871\d{5}00[12]$/); expect(Number(c.acquisition_amount_gross)).toBe(26250); }
  expect(await balance(S.parts.cable.id)).toBe(10);
  // 卡品號沒有數量庫存列
  for (const k of ['monitor', 'scissors', 'sign']) expect(await balance(S.parts[k].id), `${k} 卡品號不入數量庫存`).toBe(0);
  expect(real(allErrors)).toEqual([]);
});

// ------------------------------------------------------------------ 3. 店長 A 需求單 → 總務出庫
async function storeCreateRequest(page: Page, key: string, qty: string, title: string, desc: string) {
  await openGaCenter(page);
  await nav(page, '新增需求');
  await expect(vis(page, 'report-form')).toBeVisible();
  await vis(page, 'type-purchase').check();
  await vis(page, 'f-resource').selectOption('PART');
  await vis(page, 'f-part-search').fill(partName(key));
  const opt = vis(page, 'f-part').locator(`option:has-text("${partName(key)}")`);
  await expect(opt).toHaveCount(1);
  await vis(page, 'f-part').selectOption((await opt.getAttribute('value'))!);
  await vis(page, 'f-qty').fill(qty);
  await vis(page, 'f-title').fill(title);
  await vis(page, 'f-description').fill(desc);
  await shot(page, `店長開需求單-${key}`);
  await vis(page, 'create-submit').click();
  await expect(vis(page, 'create-done')).toBeVisible();
  const no = (await vis(page, 'created-no').textContent())!.trim();
  const id = ((await db().from('ga_service_requests').select('id').eq('request_no', no).single()).data as any).id as string;
  return { no, id };
}
const detail = (page: Page) => dialog(page).getByTestId('request-detail');
async function openRq(page: Page, no: string) {
  await nav(page, '總務需求工作台');
  await searchBox(page).fill(no);
  const row = page.locator('[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible', { hasText: no });
  await expect(row).toHaveCount(1);
  await row.getByTestId('open-detail').click();
  await expect(detail(page)).toBeVisible();
}
async function acceptStockIssue(page: Page, no: string) {
  await openRq(page, no);
  await detail(page).getByTestId('act-accept').click();
  await dialog(page).getByTestId('f-route').selectOption('STOCK_ISSUE');
  await dialog(page).getByTestId('f-role').selectOption('GENERAL_AFFAIRS');
  await dialog(page).getByTestId('action-submit').click();
  await expect(dialog(page).getByTestId('detail-notice')).toBeVisible();
}
async function closeDialogs(page: Page) {
  for (let i = 0; i < 4 && (await page.locator('dialog[open]').count()) > 0; i += 1) {
    const btn = page.locator('dialog[open]').last().getByRole('button', { name: /^(關閉|完成)$/ }).first();
    if (await btn.count()) await btn.click(); else await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

test('3a 店長 A（手機）開需求單：剪刀 2 把、影印紙 3 包', async ({ browser }) => {
  test.setTimeout(300_000);
  const w = await open(browser, smA, 'phone');
  try {
    S.reqScissors = await storeCreateRequest(w.page, 'scissors', '2', m7Name('GC2 剪刀需求'), '門市需要兩把剪刀');
    S.reqPaper = await storeCreateRequest(w.page, 'paper', '3', m7Name('GC2 影印紙需求'), '門市需要三包影印紙');
    const r1 = (await db().from('ga_service_requests').select('*').eq('id', S.reqScissors.id).single()).data as any;
    const r2 = (await db().from('ga_service_requests').select('*').eq('id', S.reqPaper.id).single()).data as any;
    expect(r1).toMatchObject({ part_id: S.parts.scissors.id, resource_type: 'PART', store_id: sid.VW001, main_status: 'PENDING_INTAKE' });
    expect(Number(r1.desired_quantity)).toBe(2);
    expect(r2).toMatchObject({ part_id: S.parts.paper.id, store_id: sid.VW001 });
    expect(Number(r2.desired_quantity)).toBe(3);
    expect(real(allErrors)).toEqual([]);
  } finally { await w.ctx.close(); }
});

test('3b 總務受理後：剪刀只能選卡出庫（選卡、列印出庫單；數量出庫被擋 USE_CARD_ISSUE）；影印紙數量出庫', async ({ browser }) => {
  test.setTimeout(600_000);
  const w = await open(browser, ga);
  const page = w.page;
  try {
    await openGaCenter(page);
    // 剪刀
    await acceptStockIssue(page, S.reqScissors.no);
    await detail(page).getByTestId('act-stock-issue').click();
    const d = dialog(page);
    await expect(d.getByTestId('stock-issue-form')).toBeVisible();
    await expect(d.getByTestId('si-card-only')).toBeVisible();
    await expect(d.getByTestId('si-tab-qty')).toHaveCount(0);
    await expect(d.getByTestId('si-card-row')).toHaveCount(3);
    await d.getByTestId('si-auto-n').fill('2');
    await d.getByTestId('si-auto-pick').click();
    await expect(d.getByTestId('si-selected')).toContainText('已選 2 張');
    await shot(page, '選卡出庫剪刀');
    await d.getByTestId('si-card-submit').click();
    await expect(d.getByTestId('issue-result')).toBeVisible();
    S.issueNo = (await d.getByTestId('issue-result-no').textContent())!.trim();
    expect(S.issueNo).toMatch(/^CIS-\d{8}-\d{3,}$/);
    // 列印出庫單
    await d.getByTestId(`issue-print-${S.issueNo}`).click();
    await expect(page.getByTestId('issue-print-row')).toHaveCount(2);
    await expect(page.getByTestId('issue-print-sheet')).toContainText(S.issueNo);
    await shot(page, '選卡出庫完成與列印出庫單');
    await d.getByTestId('issue-result-done').click();
    await closeDialogs(page);
    const issued = ((await db().from('ga_card_issue_items').select('equipment_id, ga_card_issues!inner(issue_no,request_id,store_id)').eq('ga_card_issues.issue_no', S.issueNo)).data || []) as any[];
    expect(issued).toHaveLength(2);
    const before = Object.fromEntries(S.cards.scissors.map((c: any) => [c.id, c]));
    for (const it of issued) {
      const now = await dbCard(it.equipment_id);
      expect(now).toMatchObject({ status: 'ACTIVE', store_id: sid.VW001, inventory_location_id: null, asset_code: before[it.equipment_id].asset_code, source_request_id: S.reqScissors.id });
    }
    // 數量出庫被擋（API 與資料庫都擋）
    const q = await callApi(ga, 'POST', `requests/${S.reqScissors.id}/stock-issue`, { location_id: loc.id, part_id: S.parts.scissors.id, quantity: 1, input_unit_type: 'BASE', idempotency_key: crypto.randomUUID() });
    expect(q.status).toBe(409);
    expect(q.body.code).toBe('USE_CARD_ISSUE');
    expect(String(q.body.error)).not.toMatch(/SQLSTATE|violates|constraint/i);
    expect((await db().from('ga_equipment').select('id').eq('part_id', S.parts.scissors.id).eq('status', 'IN_STOCK')).data).toHaveLength(1);

    // 影印紙（03，不是卡品號）：數量出庫
    S.paperBefore = await balance(S.parts.paper.id);
    await closeDialogs(page);
    await acceptStockIssue(page, S.reqPaper.no);
    await detail(page).getByTestId('act-stock-issue').click();
    await expect(d.getByTestId('stock-issue-form')).toBeVisible();
    await expect(d.getByTestId('si-card-only')).toHaveCount(0);
    await d.getByTestId('si-tab-qty').click();
    await d.getByTestId('si-location').selectOption(loc.id);
    await d.getByTestId('si-qty').fill('3');
    await shot(page, '數量出庫影印紙');
    await d.getByTestId('si-submit').click();
    await expect(d.getByTestId('stock-issue-form')).toHaveCount(0, { timeout: 20_000 });
    expect(await balance(S.parts.paper.id)).toBe(S.paperBefore - 3);
    expect(((await db().from('ga_equipment').select('id').eq('part_id', S.parts.paper.id)).data || [])).toHaveLength(0);
    expect(real(allErrors)).toEqual([]);
  } finally { await w.ctx.close(); }
});

test('3c 店長 A 在設備清冊看到剪刀卡、貼標待辦出現', async ({ browser }) => {
  test.setTimeout(300_000);
  const w = await open(browser, smA, 'phone');
  const page = w.page;
  try {
    await openGaCenter(page);
    const issued = ((await db().from('ga_equipment').select('*').eq('part_id', S.parts.scissors.id).eq('store_id', sid.VW001)).data || []) as any[];
    expect(issued).toHaveLength(2);
    await gaNavTo(page, '設備清冊', '設備管理');
    await searchBox(page).fill(S.parts.scissors.name);
    for (const c of issued) await expect(page.locator('li.asset-card:visible, tr:visible', { hasText: c.asset_code }).first()).toBeVisible();
    await noLegacyTerms(page, '設備清冊');
    await shot(page, '店長設備清冊看到剪刀卡');
    await nav(page, '貼標待辦');
    await expect(heading(page, '貼標待辦')).toBeVisible();
    for (const c of issued) await expect(page.locator('li[data-testid="onb-card"]:visible', { hasText: c.asset_code })).toHaveCount(1);
    await shot(page, '店長貼標待辦剪刀');
    expect(real(allErrors)).toEqual([]);
  } finally { await w.ctx.close(); }
});

// ------------------------------------------------------------------ 4. 卡品號不能做數量入庫
test('4 卡品號不能數量入庫：API 回 CARD_PART_NO_QTY 白話訊息；位置料件設定也不能加；畫面提示同一句話', async () => {
  const r = await callApi(ga, 'POST', 'inventory/transactions/post', {
    transaction_type: 'RECEIPT', location_id: loc.id, part_id: S.parts.monitor.id, quantity: 1, input_unit_type: 'BASE', reason: 'GAC2 想數量入庫', idempotency_key: crypto.randomUUID(),
  });
  expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(400);
  expect(r.body.code).toBe('CARD_PART_NO_QTY');
  expect(String(r.body.error)).toMatch(/設備卡|採購單|期初建檔/);
  expect(String(r.body.error)).not.toMatch(/SQLSTATE|violates|constraint|CARD_PART_NO_QTY/);
  expect(CARD_PART_HINT).toContain('每件都有設備卡');
  expect(await balance(S.parts.monitor.id)).toBe(0);
  // 資料庫函式同規則（登入身分直接呼叫）
  const post = await ga.client.rpc('ga_ws_inv_post', { p_transaction_type: 'RECEIPT', p_location_id: loc.id, p_part_id: S.parts.sign.id, p_quantity: 1, p_input_unit_type: 'BASE', p_reason: 'x', p_notes: null, p_idempotency_key: crypto.randomUUID() });
  expect(post.data?.ok).toBe(false);
  expect(post.data?.code).toBe('CARD_PART_NO_QTY');
});

// ------------------------------------------------------------------ 5. 退回螢幕
const transferRow = (page: Page, text: string) => page.locator('tr[data-testid="transfer-row"]:visible, li[data-testid="transfer-card"]:visible', { hasText: text });
const tab = (page: Page, name: string | RegExp) => page.getByRole('tab', { name }).locator('visible=true').first();
async function issueCardToStore(card: any, storeId: string, suffix: string, partKey: string) {
  const req = await seedRequest(storeId, smA.id, suffix, { part_id: S.parts[partKey].id, desired_quantity: 1, desired_unit: S.parts[partKey].base_unit || '個', main_status: 'ACCEPTED', intake_route: 'STOCK_ISSUE', resource_type: 'PART' });
  const r = await callApi(ga, 'POST', `requests/${req.id}/card-issue`, { equipment_ids: [card.id], idempotency_key: crypto.randomUUID() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return req;
}
async function pickTransferAsset(page: Page, card: any) {
  await vis(page, 'transfer-start').click().catch(async () => { await page.getByRole('button', { name: '發起設備轉移單' }).locator('visible=true').click(); });
  await dialog(page).getByRole('searchbox', { name: '搜尋要轉移的資產' }).fill(card.asset_code);
  await dialog(page).getByRole('button', { name: /^選擇 / }).first().click();
  await expect(dialog(page).getByTestId('transfer-picked')).toContainText(card.asset_code);
}

test('5 門市退回螢幕：設備轉移單轉回倉庫（店長 A 交出、總務收），卡號與財產編號不變、狀態回庫存中、數量庫存不增加', async ({ browser }) => {
  test.setTimeout(600_000);
  // 先把一台列管螢幕出庫到店長 A（需求單選卡出庫；劇本前置，用 API）
  const screen = S.cards.monitor.find((c: any) => c.property_type === 'CONTROL');
  // 螢幕品類要求序號：沒有序號的卡不能出庫（白話訊息），總務補填序號後才能出庫
  const reqNoSerial = await seedRequest(sid.VW001, smA.id, 'GC2 螢幕缺序號', { part_id: S.parts.monitor.id, desired_quantity: 1, desired_unit: '台', main_status: 'ACCEPTED', intake_route: 'STOCK_ISSUE', resource_type: 'PART' });
  const blocked = await callApi(ga, 'POST', `requests/${reqNoSerial.id}/card-issue`, { equipment_ids: [screen.id], idempotency_key: crypto.randomUUID() });
  expect(blocked.status).toBe(422);
  expect(blocked.body.code).toBe('SERIAL_REQUIRED');
  expect(String(blocked.body.error)).toContain('序號');
  expect((await dbCard(screen.id)).status).toBe('IN_STOCK');
  const cur = await dbCard(screen.id);
  const patched = await callApi(ga, 'PATCH', `equipment/${screen.id}`, { serial_number: `GC2-SN-${Date.now().toString(36)}`, expected_updated_at: cur.updated_at });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  await issueCardToStore(screen, sid.VW001, 'GC2 螢幕需求', 'monitor');
  S.screenCard = await dbCard(screen.id);
  expect(S.screenCard).toMatchObject({ status: 'ACTIVE', store_id: sid.VW001 });
  const g = await open(browser, ga);
  const a = await open(browser, smA, 'phone');
  try {
    await openGaCenter(g.page);
    await nav(g.page, '設備轉移單');
    await expect(heading(g.page, '設備轉移單')).toBeVisible();
    await g.page.getByRole('button', { name: '發起設備轉移單' }).locator('visible=true').first().click();
    await dialog(g.page).getByRole('searchbox', { name: '搜尋要轉移的資產' }).fill(S.screenCard.asset_code);
    await dialog(g.page).getByRole('button', { name: /^選擇 / }).first().click();
    await expect(dialog(g.page).getByTestId('transfer-picked')).toContainText(S.screenCard.asset_code);
    await dialog(g.page).getByTestId('place-kind-WAREHOUSE').check();
    await dialog(g.page).getByTestId('place-loc').selectOption({ label: loc.name });
    await dialog(g.page).getByLabel('轉移原因').fill(m7Name('GC2 門市退回螢幕'));
    await noLegacyTerms(g.page, '設備轉移單');
    await shot(g.page, '總務發起退回螢幕轉移單');
    await dialog(g.page).getByRole('button', { name: '送出設備轉移單' }).click();
    await expect(g.page.locator('.notice:visible', { hasText: /已發起設備轉移單 AT\d{8}-\d{4}/ }).first()).toBeVisible();
    const t = ((await db().from('ga_asset_transfers').select('*').eq('asset_id', S.screenCard.id)).data || [])[0] as any;
    expect(t).toMatchObject({ status: 'PENDING_HANDOVER', to_kind: 'WAREHOUSE', to_location_id: loc.id, from_store_id: sid.VW001 });

    // 店長 A 確認交出
    await openGaCenter(a.page);
    await nav(a.page, '設備轉移單');
    const cardA = transferRow(a.page, S.screenCard.asset_code);
    await expect(cardA).toBeVisible();
    await cardA.getByRole('button', { name: '確認交出' }).click();
    await dialog(a.page).getByLabel('備註').fill('螢幕已裝箱退回倉庫');
    await dialog(a.page).getByRole('button', { name: '確認交出' }).last().click();
    await expect(a.page.locator('.notice:visible', { hasText: '已確認交出' }).first()).toBeVisible();
    expect((await dbCard(S.screenCard.id)).status).toBe('ACTIVE'); // 還沒收到

    // 總務確認收到
    await g.page.reload({ waitUntil: 'networkidle' });
    await openGaCenter(g.page);
    await nav(g.page, '設備轉移單');
    await tab(g.page, '進行中').click();
    const rowG = transferRow(g.page, S.screenCard.asset_code);
    await expect(rowG).toContainText('等總務確認收到');
    await rowG.getByRole('button', { name: '確認收到' }).click();
    await dialog(g.page).getByRole('button', { name: '確認收到' }).last().click();
    await expect(g.page.locator('.notice:visible', { hasText: '已確認收到' }).first()).toBeVisible();
    await shot(g.page, '總務確認收到退回螢幕');
    expect(real(allErrors)).toEqual([]);
  } finally { await g.ctx.close(); await a.ctx.close(); }
  const back = await dbCard(S.screenCard.id);
  expect(back).toMatchObject({ status: 'IN_STOCK', store_id: null, inventory_location_id: loc.id, asset_code: S.screenCard.asset_code, property_no: S.screenCard.property_no, property_type: S.screenCard.property_type });
  expect(await balance(S.parts.monitor.id), '退回走設備轉移單，不增加數量庫存').toBe(0);
  const done = ((await db().from('ga_asset_transfers').select('status').eq('asset_id', S.screenCard.id)).data || [])[0] as any;
  expect(done.status).toBe('COMPLETED');
});

// ------------------------------------------------------------------ 6. 07 招牌
test('6 07 招牌卡：設備轉移單只能轉到門市（店長 A 交出、店長 B 收貨）；轉到倉庫或總部被擋「設施只能轉到門市」', async ({ browser }) => {
  test.setTimeout(600_000);
  S.signCard = S.cards.sign[0];
  await issueCardToStore(S.signCard, sid.VW001, 'GC2 招牌需求', 'sign');
  expect(await dbCard(S.signCard.id)).toMatchObject({ status: 'ACTIVE', store_id: sid.VW001 });
  const g = await open(browser, ga);
  const a = await open(browser, smA, 'phone');
  const b = await open(browser, smB, 'phone');
  try {
    await openGaCenter(g.page);
    await nav(g.page, '設備轉移單');
    await g.page.getByRole('button', { name: '發起設備轉移單' }).locator('visible=true').first().click();
    await dialog(g.page).getByRole('searchbox', { name: '搜尋要轉移的資產' }).fill(S.signCard.asset_code);
    await dialog(g.page).getByRole('button', { name: /^選擇 / }).first().click();
    // 設施：畫面只剩門市可選，並說明
    await expect(dialog(g.page).getByTestId('transfer-facility-note')).toContainText('只能轉到另一家門市');
    await expect(dialog(g.page).getByTestId('place-kind-WAREHOUSE')).toHaveCount(0);
    await expect(dialog(g.page).getByTestId('place-kind-DEPARTMENT')).toHaveCount(0);
    await shot(g.page, '設施轉移只能選門市');
    await g.page.keyboard.press('Escape');
    // API：轉倉庫、轉總部都被擋，白話訊息
    const toWh = await callApi(ga, 'POST', 'transfers', { assetType: 'EQUIPMENT', assetId: S.signCard.id, toKind: 'WAREHOUSE', toLocationId: loc.id, reason: m7Name('GC2 招牌轉倉庫') });
    expect(toWh.status).toBe(400);
    expect(String(toWh.body.error)).toContain('設施只能轉到門市');
    const depts = await callApi(ga, 'GET', 'transfers/targets');
    const deptId = depts.body?.departments?.[0]?.id || crypto.randomUUID();
    const toHq = await callApi(ga, 'POST', 'transfers', { assetType: 'EQUIPMENT', assetId: S.signCard.id, toKind: 'DEPARTMENT', toDepartmentId: deptId, reason: m7Name('GC2 招牌轉總部') });
    expect(toHq.status).toBe(400);
    expect(String(toHq.body.error)).toContain('設施只能轉到門市');
    // 資料庫最後防線
    const bad = await db().from('ga_asset_transfers').insert({ asset_type: 'EQUIPMENT', asset_id: S.signCard.id, asset_name: m7Name('GC2 防線'), from_kind: 'STORE', to_kind: 'WAREHOUSE', to_location_id: loc.id, status: 'PENDING_HANDOVER', reason: m7Name('GC2 防線') });
    expect(String(bad.error?.message || '')).toContain('FACILITY_STORE_ONLY');
    expect(((await db().from('ga_asset_transfers').select('id').eq('asset_id', S.signCard.id)).data || [])).toHaveLength(0);

    // 轉到另一家門市（畫面）
    await g.page.getByRole('button', { name: '發起設備轉移單' }).locator('visible=true').first().click();
    await dialog(g.page).getByRole('searchbox', { name: '搜尋要轉移的資產' }).fill(S.signCard.asset_code);
    await dialog(g.page).getByRole('button', { name: /^選擇 / }).first().click();
    await dialog(g.page).getByRole('combobox', { name: /轉入門市/ }).fill('ZT01');
    await dialog(g.page).getByRole('option').filter({ hasText: 'ZT01' }).first().getByRole('button').click();
    await dialog(g.page).getByLabel('轉移原因').fill(m7Name('GC2 招牌轉到B店'));
    await dialog(g.page).getByRole('button', { name: '送出設備轉移單' }).click();
    await expect(g.page.locator('.notice:visible', { hasText: /已發起設備轉移單 AT\d{8}-\d{4}/ }).first()).toBeVisible();
    // 店長 A 交出
    await openGaCenter(a.page);
    await nav(a.page, '設備轉移單');
    const cardA = transferRow(a.page, S.signCard.asset_code);
    await expect(cardA).toBeVisible();
    await cardA.getByRole('button', { name: '確認交出' }).click();
    await dialog(a.page).getByRole('button', { name: '確認交出' }).last().click();
    await expect(a.page.locator('.notice:visible', { hasText: '已確認交出' }).first()).toBeVisible();
    // 店長 B 收貨
    await openGaCenter(b.page);
    await nav(b.page, '設備轉移單');
    const cardB = transferRow(b.page, S.signCard.asset_code);
    await expect(cardB).toBeVisible();
    await shot(b.page, '店長B待收貨招牌');
    await cardB.getByRole('button', { name: '確認收到' }).click();
    await dialog(b.page).getByRole('button', { name: '確認收到' }).last().click();
    await expect(b.page.locator('.notice:visible', { hasText: /已確認收到/ }).first()).toBeVisible();
    await shot(b.page, '店長B已收到招牌');
    expect(real(allErrors)).toEqual([]);
  } finally { await g.ctx.close(); await a.ctx.close(); await b.ctx.close(); }
  const moved = await dbCard(S.signCard.id);
  expect(moved).toMatchObject({ store_id: sid.ZT01, status: 'ACTIVE', asset_code: S.signCard.asset_code });
});

// ------------------------------------------------------------------ 7. 設施專屬權限角色
test('7 設施專屬權限角色：看得到 07 招牌卡、看不到一般設備卡（畫面與 API）', async ({ browser }) => {
  test.setTimeout(300_000);
  const list = await callApi(fac, 'GET', `equipment?search=${encodeURIComponent('GC2')}&pageSize=100`);
  expect(list.status, JSON.stringify(list.body)).toBe(200);
  const ids: string[] = list.body.data.map((r: any) => r.id);
  expect(ids).toContain(S.signCard.id);
  expect(ids.length, '只看得到 07 卡').toBe(1);
  expect((await callApi(fac, 'GET', `equipment/${S.signCard.id}`)).status).toBe(200);
  expect([403, 404]).toContain((await callApi(fac, 'GET', `equipment/${S.screenCard.id}`)).status);
  expect([403, 404]).toContain((await callApi(fac, 'GET', `equipment/${S.cards.scissors[0].id}`)).status);
  const w = await open(browser, fac);
  const page = w.page;
  try {
    await openGaCenter(page);
    const labels = (await sideLabels(page)).join('|');
    expect(labels).toContain('設施清冊');
    await gaNavTo(page, '設施清冊', '設施管理').catch(async () => nav(page, '設施清冊'));
    await expect(heading(page, '設施清冊')).toBeVisible();
    await searchBox(page).fill(S.parts.sign.name);
    await expect(page.locator('tr:visible, li.asset-card:visible', { hasText: S.signCard.asset_code }).first()).toBeVisible();
    await searchBox(page).fill(S.parts.monitor.name);
    await expect(page.locator('tr:visible, li.asset-card:visible', { hasText: S.screenCard.asset_code })).toHaveCount(0);
    await searchBox(page).fill(S.parts.scissors.name);
    await expect(page.locator('tr:visible, li.asset-card:visible', { hasText: S.cards.scissors[0].asset_code })).toHaveCount(0);
    await shot(page, '設施專屬角色看不到一般設備卡');
    expect(real(allErrors)).toEqual([]);
  } finally { await w.ctx.close(); }
});

// ------------------------------------------------------------------ 8. 人資主管唯讀交接回歸
test('8 人資主管唯讀交接仍正常：看得到人員設備交接單、暫管清單、店長交接單，寫入一律 403，沒有建立按鈕', async ({ browser }) => {
  test.setTimeout(300_000);
  const FAKE = '99999999-9999-4999-8999-999999999999';
  expect((await callApi(hr, 'GET', 'custody-handovers')).status).toBe(200);
  expect((await callApi(hr, 'GET', 'custody-holding')).status).toBe(200);
  const storeList = await callApi(hr, 'GET', 'handovers');
  expect(storeList.status, JSON.stringify(storeList.body)).toBe(200);
  expect(storeList.body.permissions?.create).toBe(false);
  expect((await callApi(hr, 'POST', 'custody-handovers', { employee_id: FAKE })).status).toBe(403);
  expect((await callApi(hr, 'POST', `custody-handovers/${FAKE}/sign`, { method: 'PAPER' })).status).toBe(403);
  expect((await callApi(hr, 'POST', `custody-handovers/${FAKE}/close`, {})).status).toBe(403);
  expect((await callApi(hr, 'POST', `custody-holding/${FAKE}/transfer`, { receiver_employee_id: FAKE })).status).toBe(403);
  expect((await callApi(hr, 'POST', 'handovers', { store_id: sid.VW001, out_user_id: FAKE, in_user_id: hr.id })).status).toBe(403);
  // 第二批新功能對人資主管同樣沒有寫入權：不能選卡出庫、不能發起轉移、不能期初建檔
  expect((await callApi(hr, 'POST', `requests/${S.reqScissors.id}/card-issue`, { equipment_ids: [S.cards.scissors[2].id], idempotency_key: crypto.randomUUID() })).status).toBe(403);
  expect((await callApi(hr, 'POST', 'transfers', { assetType: 'EQUIPMENT', assetId: S.cards.scissors[2].id, toKind: 'STORE', toStoreId: sid.ZT01, reason: m7Name('GC2 人資亂轉') })).status).toBe(403);
  expect((await callApi(hr, 'GET', 'property/opening/reference')).status).toBe(403);
  const w = await open(browser, hr);
  const page = w.page;
  try {
    await openGaCenter(page);
    await openGaSide(page);
    const aside = shell(page).locator('aside');
    for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
    const labels = (await aside.getByRole('button').allTextContents()).join('|');
    for (const gone of ['期初建檔', '建檔確認', '商品主檔設定', '採購單']) expect(labels, `人資主管側欄不該有「${gone}」`).not.toContain(gone);
    for (const want of ['人員設備交接單', '總務暫管清單']) expect(labels, `人資主管側欄應有「${want}」`).toContain(want);
    await nav(page, '人員設備交接單');
    await expect(heading(page, '人員設備交接單')).toBeVisible();
    await expect(page.getByText('你沒有使用這個頁面的權限')).toHaveCount(0);
    await expect(page.locator('[data-testid="custody-create"]:visible')).toHaveCount(0);
    await nav(page, '總務暫管清單');
    await expect(heading(page, '總務暫管清單')).toBeVisible();
    await expect(page.locator('[data-testid="holding-transfer"]:visible')).toHaveCount(0);
    await shot(page, '人資主管唯讀交接');
    expect(real(allErrors)).toEqual([]);
  } finally { await w.ctx.close(); }
});

test('9 全程檢查：頁面沒有橫向捲動、沒有 console 錯誤；介面沒有「設備分類」「型號範本」「架型」「料件分類」字樣', async () => {
  expect(legacyHits, '舊用語').toEqual([]);
  expect(layoutIssues, '版面橫向捲動').toEqual([]);
  expect(real(allErrors), 'console 錯誤').toEqual([]);
  void gaNavToIn;
});
