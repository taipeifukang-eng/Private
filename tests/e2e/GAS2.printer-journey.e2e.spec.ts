import fs from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type BrowserContext, type Locator, type Page, test } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { BYPASS_HEADERS, TEST_ORIGIN } from '../support/auth';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Code, m7Name, seedEquipment, stores } from '../support/m7m8-fixtures';
import { seedVendor, setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { gaNavTo, gaNavToIn, noPageOverflow, openGaCenter, openGaSide, shell, visibleHeading } from '../support/g01-ui';
import { dialog, notice } from '../support/g12-ui';
import { makePng } from '../support/png';
import { addDays, taipeiToday } from '../../lib/workspace/general-affairs/backdate-rules';

// ga-s2 劇本 2「總務採購印表機、貼標、報廢舊機」多角色接力 e2e（桌機 1920x1080 與店長手機 390x844，只在 desktop-1440 project 跑一次）。
//  老闆劇本：南港店店長（VW001）說舊 EPSON 要淘汰、申請噴墨連續印表機 → 總務受理、採購評估轉採購 → 人資主管核准採購單（> 5000）→ 事後補登下訂日 →
//  到貨、系統建立南港設備（到貨直接建立設備）→ 總務印 QR 標籤 → 店長手機上傳設備照與貼標位置照（依型號的貼標位置說明與範例圖）→ 總務複核 → 需求單請門市確認、店長確認 →
//  採購單請款、會計付款、採購單結案 → 總務對舊 EPSON 開報廢單 → 主管確認報廢 → 店長手機回報已丟棄（附照片）→ 報廢單結案。
//  並驗證：開單人不能自己核准（採購單與報廢單，開單的總務同時持有兩項核准權限）、店長不能提出報廢、設備資料頁不能直接改成報廢（畫面、API、資料庫三層）。
// 測試資料只用 VW001 門市，名稱帶 [自動測試]M7M8 標記，結束清除自己建的資料。補登日期受「今天往前 60 天」限制，所以用今天往前的日期（例外於 2038 年規則）。
// 截圖存到 GAS2_SHOTS_DIR（預設為 scratchpad 的 s2-dev-shots），檔名「序號-中文步驟名.png」；步驟結果寫在同資料夾 steps.json。
const SHOTS_DIR = process.env.GAS2_SHOTS_DIR || 'C:/Users/user/AppData/Local/Temp/claude/36e794268116a3de/898eeb0b-3421-41c5-b9bb-ca6fa1ac61a8/scratchpad/s2-dev-shots';
const P = '/api/workspace/general-affairs';
const PO_API = `${P}/purchase-orders`;
const PR_API = `${P}/payment-requests`;
const SCRAP_API = `${P}/equipment-scraps`;
const EQ_API = `${P}/equipment`;
const TAG = Date.now().toString(36);
const png = () => makePng({ width: 320, height: 200, colorful: true });
const photoFile = (n: string) => ({ name: `m7m8t-${n}.png`, mimeType: 'image/png', buffer: png() });
const today = () => taipeiToday();
const ago = (n: number) => addDays(today(), -n);
const REPORTED_ON = ago(24); // 劇本 11/05（需求單實際提出日）
const ORDERED_ON = ago(14); // 劇本 11/15（MOMO 下單，事後補登）
const ARRIVED_ON = ago(9); // 劇本 11/20（到貨）
const NOTE_HINT = '貼在機身正面右下角、電源鍵旁邊，不要貼在墨水盒蓋上';
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const desktop = { viewport: { width: 1920, height: 1080 } };

type Rec = { no: number; role: string; title: string; shot: string[]; note: string };
const recs: Rec[] = [];
const allErrors: string[] = [];
const layoutIssues: string[] = [];
let seq = 0;
let cur: Rec = { no: 0, role: '', title: '', shot: [], note: '' };
let users: Record<string, PoUser> = {};
let teardown: () => Promise<string[]> = async () => [];
const states: Record<string, any> = {};
let sid: Record<string, string> = {};
let vendor: any;
const S = { cat: null as any, tpl: null as any, oldEq: null as any, reqNo: '', reqId: '', reqTitle: '', poNo: '', poId: '', newEq: null as any, prNo: '', prId: '', scrapNo: '', scrapId: '' };

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== 'desktop-1440') return;
  test.setTimeout(300_000);
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  for (const f of fs.readdirSync(SHOTS_DIR)) if (/^\d.*\.png$/.test(f) || f === 'steps.json') fs.rmSync(path.join(SHOTS_DIR, f), { force: true });
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(['s2j_ga', 's2j_boss', 's2j_acct', 'rq_store_a']);
  users = made.users;
  teardown = made.teardown;
  for (const k of Object.keys(users)) {
    const c = await apiForUser(users[k] as any);
    states[k] = await c.storageState();
    await c.dispose();
  }
  const st = await stores();
  sid = { VW001: st.VW001.id };
  vendor = await seedVendor('S2J-MOMO');
});
test.afterAll(async ({}, testInfo) => {
  if (testInfo.project.name !== 'desktop-1440') return;
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

type Who = { ctx: BrowserContext; page: Page };
async function open(browser: Browser, who: 'ga' | 'boss' | 'acct' | 'store'): Promise<Who> {
  const key = { ga: 's2j_ga', boss: 's2j_boss', acct: 's2j_acct', store: 'rq_store_a' }[who];
  const ctx = await browser.newContext({ baseURL: TEST_ORIGIN, storageState: states[key], serviceWorkers: 'block', extraHTTPHeaders: BYPASS_HEADERS, ...(who === 'store' ? mobile : desktop) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => allErrors.push(`[${cur.no} ${cur.title}] ${String(e)}`));
  page.on('console', (m) => m.type() === 'error' && allErrors.push(`[${cur.no} ${cur.title}] ${m.text()}`));
  return { ctx, page };
}
async function shot(page: Page, name: string, focus?: Locator) {
  if (focus) await focus.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.evaluate(() => (document as any).fonts?.ready).catch(() => undefined);
  seq += 1;
  const file = `${String(seq).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: path.join(SHOTS_DIR, file) });
  cur.shot.push(file);
  if (!(await noPageOverflow(page).catch(() => true))) layoutIssues.push(`${file}：頁面有橫向捲動`);
}
const note = (t: string) => { cur.note += (cur.note ? '；' : '') + t; };
async function step(role: string, title: string, fn: () => Promise<void>) {
  cur = { no: recs.length + 1, role, title, shot: [], note: '' };
  recs.push(cur);
  await test.step(`${cur.no} ${title}（${role}）`, fn);
  fs.writeFileSync(path.join(SHOTS_DIR, 'steps.json'), JSON.stringify({ recs, allErrors, layoutIssues }, null, 2));
}

async function nav(page: Page, label: string) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const searchBox = (page: Page) => page.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first();
const heading = (page: Page, name: string) => visibleHeading(page, name);
const vis = (page: Page, testid: string): Locator => page.getByTestId(testid).locator('visible=true');
const detail = (page: Page) => dialog(page).getByTestId('request-detail');
const dbReq = async () => (await adminDb().from('ga_service_requests').select('*').eq('id', S.reqId).single()).data as any;
const dbPo = async () => (await adminDb().from('ga_purchase_orders').select('*').eq('id', S.poId).single()).data as any;
const dbScrap = async () => (await adminDb().from('ga_equipment_scrap_orders').select('*').eq('id', S.scrapId).single()).data as any;
const dbEq = async (id: string) => (await adminDb().from('ga_equipment').select('*').eq('id', id).single()).data as any;
async function pickCategory(page: Page, scope: Locator, label: string, code: string) {
  const box = scope.getByRole('combobox', { name: new RegExp(label) });
  await box.fill(code);
  await scope.getByRole('option').filter({ hasText: code }).first().getByRole('button').first().click();
}
async function pickIn(scope: Locator, testid: string, term: string) {
  const input = scope.getByTestId(testid).locator('visible=true').first();
  await input.click();
  await input.fill(term);
  const opt = scope.getByTestId(`${testid}-option`).filter({ hasText: term }).first();
  await expect(opt).toBeVisible();
  await opt.click();
  await expect(scope.getByTestId(`${testid}-picked`).locator('visible=true').first()).toBeVisible();
}
async function openRq(page: Page, where: 'rq' | 'mr') {
  await searchBox(page).fill(S.reqNo);
  const row = page.locator(where === 'rq' ? '[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible' : '[data-testid="mr-card"]:visible', { hasText: S.reqNo });
  await expect(row).toHaveCount(1);
  await row.getByTestId('open-detail').click();
  await expect(detail(page)).toBeVisible();
}
async function openPo(page: Page) {
  await nav(page, '採購單');
  await expect(heading(page, '採購單')).toBeVisible();
  await vis(page, 'po-search').fill(S.poNo);
  const card = page.locator('[data-testid="po-card"]:visible', { hasText: S.poNo });
  await expect(card).toHaveCount(1);
  await card.getByTestId('open-detail').click();
  await expect(dialog(page).getByTestId('po-detail')).toBeVisible();
}
async function poAct(page: Page, action: string, noteText: string | undefined, expectNotice: RegExp) {
  const d = dialog(page);
  await d.getByTestId(`act-${action}`).click();
  await expect(d.getByTestId('action-form')).toBeVisible();
  if (noteText !== undefined) await d.getByTestId('f-note').fill(noteText);
  await d.getByTestId('action-submit').click();
  await expect(d.getByTestId('pd-notice')).toContainText(expectNotice);
}
const scrapRows = (page: Page, text: string) => page.locator('[data-testid="scrap-row"]:visible, [data-testid="scrap-card"]:visible', { hasText: text });
async function openScrapPage(page: Page) {
  await openGaCenter(page);
  await nav(page, '設備報廢');
  await expect(heading(page, '設備報廢')).toBeVisible();
}
async function openScrapRow(page: Page, text: string) {
  const r = scrapRows(page, text);
  await expect(r).toHaveCount(1);
  await r.getByRole('button', { name: /查看|確認報廢|回報已處理/ }).first().click();
  await expect(dialog(page).getByTestId('scrap-detail')).toBeVisible();
}

test('GAS2 劇本 2：印表機分類與型號 → 店長需求 → 採購評估 → 核准 → 補登下訂 → 到貨建設備 → 貼標 → 複核 → 門市確認 → 請款結案 → 舊機報廢單到結案', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '劇本固定使用桌機＋店長手機，只在桌機 project 跑一次');
  test.setTimeout(1_800_000);

  // ============================================================ A. 型號準備
  await step('總務豪豪', '在「列印設備」底下建立子分類「噴墨連續印表機」', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await gaNavTo(w.page, '設備分類', '設備管理');
      await expect(heading(w.page, '設備分類')).toBeVisible();
      const name = m7Name('S2J-噴墨連續印表機分類');
      const code = m7Code(`S2J${TAG}`);
      // 要能產生資產編號，分類必須在第二層（含）以下：所以建在既有的「列印設備（IC02）」底下
      await searchBox(w.page).fill('IC02');
      const parentRow = w.page.locator('tr:visible').filter({ hasText: /IC02(?!\d)/ }).filter({ hasText: '列印設備' });
      await expect(parentRow).toHaveCount(1);
      await parentRow.getByRole('button', { name: '新增子分類' }).click();
      await expect(dialog(w.page)).toContainText('列印設備');
      await dialog(w.page).getByLabel('名稱', { exact: false }).first().fill(name);
      await dialog(w.page).getByLabel('代碼', { exact: false }).first().fill(code);
      await shot(w.page, '新增設備分類');
      await dialog(w.page).getByRole('button', { name: '儲存' }).click();
      await expect(notice(w.page, '已新增分類')).toBeVisible();
      await searchBox(w.page).fill(code);
      await expect(w.page.locator('tr:visible', { hasText: name })).toHaveCount(1);
      await shot(w.page, '設備分類已建立');
      const row = (await adminDb().from('ga_equipment_categories').select('*').eq('name', name).single()).data as any;
      expect(row.is_active).toBe(true);
      expect(row.parent_id).toBeTruthy();
      note('新分類必須建在第二層以下（例如列印設備 IC02 底下）才能在到貨時產生資產編號；若建成最上層分類，到貨會被擋並提示補第二層分類代碼');
      S.cat = row;
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪', '建立設備型號 EPSON 噴墨連續印表機，填貼標位置說明並上傳範例圖', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await gaNavTo(w.page, '公司設備型號', '設備管理');
      await expect(heading(w.page, '公司設備型號')).toBeVisible();
      const tplName = m7Name('S2J-EPSON 噴墨連續印表機');
      await w.page.getByRole('button', { name: '新增設備型號' }).locator('visible=true').click();
      const form = dialog(w.page);
      await form.getByLabel('設備型號名稱').fill(tplName);
      await pickCategory(w.page, form, '設備分類', S.cat.code);
      await form.getByLabel('品牌', { exact: true }).fill('EPSON');
      await form.getByLabel('型號', { exact: true }).fill(`L6490-${TAG}`);
      await form.getByLabel('預設保固月數').fill('12');
      await shot(w.page, '新增設備型號');
      await form.getByRole('button', { name: '儲存' }).click();
      await expect(notice(w.page, `已儲存設備型號「${tplName}」`)).toBeVisible();
      S.tpl = (await adminDb().from('ga_equipment_templates').select('*').eq('name', tplName).single()).data;
      expect(S.tpl.category_id).toBe(S.cat.id);
      // 重新開啟編輯：貼標位置說明與範例圖
      await searchBox(w.page).fill(tplName);
      await w.page.locator('tr:visible', { hasText: tplName }).first().getByRole('button', { name: '編輯' }).click();
      const f2 = dialog(w.page);
      await f2.getByTestId('tpl-hint-note').fill(NOTE_HINT);
      await f2.getByTestId('tpl-hint-save').click();
      await expect(f2.getByTestId('tpl-hint-notice')).toContainText('已儲存貼標位置說明');
      await f2.getByTestId('tpl-hint-image-input').getByTestId('upload-input').setInputFiles(photoFile('hint-sample'));
      await f2.getByTestId('tpl-hint-image-replace').click();
      await expect(f2.getByTestId('tpl-hint-notice')).toContainText('已儲存貼標位置範例圖');
      await expect(f2.getByTestId('tpl-hint-image-preview')).toBeVisible();
      await f2.getByTestId('tpl-hint-note').scrollIntoViewIfNeeded();
      await shot(w.page, '型號貼標位置說明與範例圖');
      await f2.getByRole('button', { name: '儲存', exact: true }).click();
      await expect(w.page.locator('.notice:visible', { hasText: `已儲存設備型號「${tplName}」` }).first()).toBeVisible();
      const t = (await adminDb().from('ga_equipment_templates').select('label_position_note').eq('id', S.tpl.id).single()).data as any;
      expect(t.label_position_note).toBe(NOTE_HINT);
      expect(((await adminDb().from('ga_equipment_template_label_images').select('id').eq('template_id', S.tpl.id).is('deleted_at', null)).data || [])).toHaveLength(1);
      // 背景：舊 EPSON（已在使用的設備，準備之後報廢；用資料庫直接建立，因為老闆劇本裡它本來就存在）
      S.oldEq = await seedEquipment('VW001', S.cat.id, 'S2J-舊EPSON印表機', { brand: 'EPSON', status: 'ACTIVE', onboarding_status: 'COMPLETED' });
      note('舊 EPSON 是劇本前就存在的設備，以資料庫種子建立（不走畫面）');
    } finally { await w.ctx.close(); }
  });

  // ============================================================ B. 需求與採購
  await step('南港店店長小小（手機 390）', '開需求單（其他採購）：舊 EPSON 要淘汰、申請噴墨連續印表機，補登實際提出日', async () => {
    const w = await open(browser, 'store');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '新增需求');
      await expect(w.page.getByTestId('report-form').locator('visible=true')).toBeVisible();
      S.reqTitle = m7Name('S2J-噴墨連續印表機需求');
      await w.page.getByTestId('type-purchase').check();
      await w.page.getByTestId('f-resource').selectOption('OTHER_PURCHASE');
      await w.page.getByTestId('f-qty').fill('1');
      await w.page.getByTestId('f-unit').fill('台');
      await w.page.getByTestId('f-title').fill(S.reqTitle);
      await w.page.getByTestId('f-description').fill('舊 EPSON 印表機要淘汰，申請一台噴墨連續印表機');
      await vis(w.page, 'rc-reported-on').fill(REPORTED_ON);
      await shot(w.page, '店長開需求單補登提出日');
      await w.page.getByTestId('create-submit').click();
      await expect(w.page.getByTestId('create-done')).toBeVisible();
      S.reqNo = (await w.page.getByTestId('created-no').textContent())!.trim();
      const row = (await adminDb().from('ga_service_requests').select('*').eq('request_no', S.reqNo).single()).data as any;
      S.reqId = row.id;
      expect(row).toMatchObject({ reported_on: REPORTED_ON, main_status: 'PENDING_INTAKE', store_id: sid.VW001 });
      expect(new Date(row.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })).toBe(today()); // 歷程仍是真正建單時間
      await w.page.getByTestId('go-mine').click();
      const card = w.page.locator('[data-testid="mr-card"]:visible', { hasText: S.reqNo });
      await expect(card).toHaveCount(1);
      await expect(card.getByTestId('req-reported-on')).toHaveText(REPORTED_ON);
      await expect(card.getByTestId('req-backfill-tag')).toBeVisible();
      await shot(w.page, '店長我的追蹤顯示補登');
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪', '受理需求單、採購評估選進入採購（看到設備提醒）並產生採購單草稿', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '總務需求工作台');
      await searchBox(w.page).fill(S.reqNo);
      const row = w.page.locator('[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible', { hasText: S.reqNo });
      await expect(row).toHaveCount(1);
      await expect(row.getByTestId('req-reported-on')).toHaveText(REPORTED_ON);
      await expect(row.getByTestId('req-backfill-tag')).toBeVisible();
      await shot(w.page, '總務工作台需求單顯示補登');
      await row.getByTestId('open-detail').click();
      await expect(detail(w.page)).toBeVisible();
      await dialog(w.page).getByTestId('act-accept').click();
      await dialog(w.page).getByTestId('f-route').selectOption('PURCHASE_REVIEW');
      await dialog(w.page).getByTestId('f-role').selectOption('GENERAL_AFFAIRS');
      await dialog(w.page).getByTestId('action-submit').click();
      await expect(dialog(w.page).getByTestId('detail-notice')).toBeVisible();
      expect(await dbReq()).toMatchObject({ main_status: 'ACCEPTED', intake_route: 'PURCHASE_REVIEW' });
      await dialog(w.page).getByTestId('act-purchase-review').click();
      const form = dialog(w.page);
      await expect(form.getByTestId('review-form')).toBeVisible();
      await expect(form.getByTestId('rv-equipment-hint')).toBeVisible();
      await expect(form.getByTestId('rv-equipment-hint')).toContainText('到貨直接建立設備');
      await form.getByTestId('rv-qty').fill('1');
      await form.getByTestId('rv-vendor').selectOption({ label: vendor.name });
      await form.getByTestId('rv-note').fill('舊機老舊，評估後同意購買噴墨連續印表機（MOMO）');
      await shot(w.page, '採購評估轉採購含設備提醒');
      await form.getByTestId('rv-submit').click();
      await expect(form.getByTestId('review-result')).toBeVisible();
      S.poNo = (await form.getByTestId('review-po-no').textContent())!.trim();
      await form.getByTestId('review-done').click();
      const po = (await adminDb().from('ga_purchase_orders').select('*').eq('po_no', S.poNo).single()).data as any;
      S.poId = po.id;
      expect(po).toMatchObject({ status: 'DRAFT', source_request_id: S.reqId, vendor_id: vendor.id });
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪', '採購單草稿：品項提醒、改成到貨直接建立設備（南港店、新型號、12,000）並送核准；開單人自己不能核准', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await openPo(w.page);
      await dialog(w.page).getByTestId('act-edit').click();
      await expect(heading(w.page, '編輯採購單')).toBeVisible();
      const form = w.page.getByTestId('po-form').locator('visible=true');
      // 採購評估自動帶出的品項預設為「不入庫」且連結需求單 → 提醒
      await expect(form.getByTestId('pe-mode-0')).toHaveValue('NO_STOCK');
      await expect(w.page.getByTestId('pe-equipment-hint-0').locator('visible=true')).toContainText('到貨直接建立設備');
      await shot(w.page, '採購單品項不入庫提醒');
      await form.getByTestId('pe-mode-0').selectOption('DIRECT_ASSET');
      await pickIn(form, 'pe-store-0', 'VW001');
      await pickIn(form, 'pe-template-0', S.tpl.name);
      await form.getByTestId('pe-price-0').fill('12000');
      await expect(w.page.getByTestId('pe-equipment-hint-0').locator('visible=true')).toHaveCount(0);
      await expect(form.getByTestId('pe-approval-hint')).not.toContainText('可直接下訂');
      await form.getByTestId('pe-save').click();
      await expect(w.page.getByTestId('pe-saved').locator('visible=true')).toBeVisible();
      await shot(w.page, '採購單改成到貨直接建設備');
      await w.page.getByTestId('back-list').locator('visible=true').click();
      await openPo(w.page);
      await expect(dialog(w.page).getByTestId('act-place_order')).toHaveCount(0); // 含稅 > 5000 只能送核准
      await poAct(w.page, 'submit', '含稅超過 5000，請崴崴核准', /已送核准/);
      await shot(w.page, '採購單送核准');
      expect((await dbPo()).status).toBe('PENDING_APPROVAL');
      // 開單人（同時持有採購核准權限）自己不能核准：畫面沒有核准按鈕、API 403
      await expect(dialog(w.page).getByTestId('act-approve')).toHaveCount(0);
      const api = await apiForUser(users.s2j_ga as any);
      const po = await dbPo();
      const self = await api.post(`${PO_API}/${S.poId}/actions`, { data: { action: 'approve', expected_updated_at: po.updated_at } });
      expect(self.status()).toBe(403);
      expect((await self.json()).code).toBe('SELF_APPROVAL');
      await api.dispose();
      expect((await dbPo()).status).toBe('PENDING_APPROVAL');
      note('驗證：開單人（持有採購核准權限）自己核准 → 畫面無核准鈕、API 403 SELF_APPROVAL');
    } finally { await w.ctx.close(); }
  });

  await step('人資主管崴崴', '在待簽核採購單核准', async () => {
    const w = await open(browser, 'boss');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '待簽核採購單');
      const card = w.page.locator('[data-testid="ap-card"]:visible', { hasText: S.poNo });
      await expect(card).toHaveCount(1);
      await shot(w.page, '主管待簽核採購單');
      await card.getByTestId('open-approve').click();
      await poAct(w.page, 'approve', '同意購買', /已核准/);
      await shot(w.page, '主管核准採購單');
      expect((await dbPo()).status).toBe('APPROVED');
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪', 'MOMO 下單後補登實際下訂日，再登錄到貨（系統建立南港設備）', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await openPo(w.page);
      const d = dialog(w.page);
      await d.getByTestId('act-place_order').click();
      await expect(d.getByTestId('action-form')).toBeVisible();
      const input = d.getByTestId('po-ordered-on');
      await expect(input).toHaveAttribute('max', today());
      await expect(input).toHaveAttribute('min', ago(60));
      await input.fill(ORDERED_ON);
      await shot(w.page, '下訂面板補登實際下訂日');
      await d.getByTestId('action-submit').click();
      await expect(d.getByTestId('pd-notice')).toContainText('已下訂');
      await expect(d.getByTestId('po-ordered-on-view')).toContainText(ORDERED_ON);
      await expect(d.getByTestId('po-backfill-tag')).toBeVisible();
      await shot(w.page, '採購單詳情顯示下訂日補登');
      const po = await dbPo();
      expect(po.status).toBe('ORDERED');
      expect(po.ordered_on).toBe(ORDERED_ON);
      expect(new Date(po.ordered_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })).toBe(today());
      await d.getByTestId('act-receipt').click();
      await expect(d.getByTestId('receipt-form')).toBeVisible();
      await expect(d.getByTestId('rc-date')).toHaveAttribute('min', ORDERED_ON);
      await d.getByTestId('rc-date').fill(ARRIVED_ON);
      await d.getByTestId('rc-submit').click();
      await expect(d.getByTestId('pd-notice')).toContainText('到貨已登錄並驗入');
      await expect(d.getByTestId('pd-status')).toHaveText('全部到貨');
      await shot(w.page, '登錄到貨建立設備');
      await d.getByTestId('pd-close').click();
      const eqs = ((await adminDb().from('ga_equipment').select('*').eq('source_purchase_order_id', S.poId)).data || []) as any[];
      expect(eqs).toHaveLength(1);
      S.newEq = eqs[0];
      expect(S.newEq).toMatchObject({ store_id: sid.VW001, template_id: S.tpl.id, onboarding_status: 'NEEDS_EQUIPMENT_PHOTO', source_request_id: S.reqId });
      if ('purchase_date' in S.newEq) expect(S.newEq.purchase_date).toBe(ARRIVED_ON); // 設備購置日＝到貨日
      note(`新設備 ${S.newEq.asset_code}`);
    } finally { await w.ctx.close(); }
  });

  // ============================================================ C. 貼標
  await step('總務豪豪', '印 QR 標籤：標籤列印頁在畫面上顯示型號的貼標位置說明與範例圖', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await gaNavToIn(w.page, '設備管理', 'QR 標籤列印');
      await expect(heading(w.page, '設備 QR 標籤列印')).toBeVisible();
      await searchBox(w.page).fill(S.newEq.asset_code);
      const wrap = w.page.locator('li.label-wrap:visible', { hasText: S.newEq.asset_code });
      await expect(wrap).toHaveCount(1);
      await expect(wrap.getByTestId('label-card')).toBeVisible();
      await expect(wrap.getByTestId('label-hint-note')).toHaveText(NOTE_HINT);
      await expect(wrap.getByTestId('label-hint-image')).toBeVisible();
      expect(await wrap.getByTestId('label-card').innerText()).not.toContain('電源鍵旁邊');
      await shot(w.page, '標籤列印頁顯示貼標說明', wrap);
    } finally { await w.ctx.close(); }
  });

  await step('南港店店長小小（手機 390）', '貼標待辦：先上傳設備照，再依說明與範例圖上傳貼標位置照', async () => {
    const w = await open(browser, 'store');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '貼標待辦');
      await expect(heading(w.page, '貼標待辦')).toBeVisible();
      const card = w.page.locator('li[data-testid="onb-card"]:visible', { hasText: S.newEq.asset_code });
      await expect(card).toHaveCount(1);
      await shot(w.page, '店長貼標待辦第一步設備照', card);
      await card.getByTestId('upload-input').setInputFiles(photoFile('equip'));
      await card.getByRole('button', { name: '上傳照片' }).click();
      await expect(notice(w.page, /已上傳.*設備照片，接著請上傳貼標位置照片/)).toBeVisible();
      const card2 = w.page.locator('li[data-testid="onb-card"]:visible', { hasText: S.newEq.asset_code });
      await expect(card2).toContainText('第 2 步：拍貼標位置照片');
      await expect(card2.getByTestId('label-hint-note')).toHaveText(NOTE_HINT);
      await expect(card2.getByTestId('label-hint-image')).toBeVisible();
      expect((await card2.getByTestId('label-hint-zoom').boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await shot(w.page, '店長貼標待辦第二步看說明與範例圖', card2);
      await card2.getByTestId('label-hint-zoom').click();
      await expect(dialog(w.page).getByTestId('label-hint-zoom-image')).toBeVisible();
      await shot(w.page, '店長點開範例圖放大');
      await dialog(w.page).getByTestId('label-hint-zoom-close').click();
      await card2.getByTestId('upload-input').setInputFiles(photoFile('label'));
      await card2.getByRole('button', { name: '上傳照片' }).click();
      await expect(notice(w.page, /已上傳.*貼標位置照片，等總務複核/)).toBeVisible();
      await expect(w.page.locator('li[data-testid="onb-card"]:visible', { hasText: S.newEq.asset_code })).toHaveCount(0);
      await shot(w.page, '店長貼標完成等複核');
      expect((await dbEq(S.newEq.id)).onboarding_status).toBe('PENDING_GA_REVIEW');
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪', '貼標複核通過', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '貼標複核');
      const rc = w.page.locator('li[data-testid="review-card"]:visible', { hasText: S.newEq.asset_code });
      await expect(rc).toBeVisible();
      await shot(w.page, '總務貼標複核待辦');
      await rc.getByRole('button', { name: '通過' }).click();
      await dialog(w.page).getByRole('button', { name: '確認通過' }).click();
      await expect(notice(w.page, /已通過.*的貼標複核/)).toBeVisible();
      await expect(rc).toHaveCount(0);
      await shot(w.page, '貼標複核通過');
      expect((await dbEq(S.newEq.id)).onboarding_status).toBe('COMPLETED');
    } finally { await w.ctx.close(); }
  });

  // ============================================================ D. 門市確認、請款、結案
  await step('總務豪豪', '料件處理中心交付，需求單送門市確認', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '料件處理中心');
      await searchBox(w.page).fill(S.reqNo);
      const card = w.page.locator('[data-testid="fl-card"]:visible', { hasText: S.reqNo });
      await expect(card).toHaveCount(1);
      await card.getByTestId('open-detail').click();
      await expect(dialog(w.page).getByTestId('fd-ready')).toBeVisible();
      await shot(w.page, '處理單待交付');
      await dialog(w.page).getByTestId('deliver').click();
      await expect.poll(async () => (await dbReq()).main_status).toBe('WAITING_STORE_CONFIRMATION');
      await shot(w.page, '處理單已送門市確認');
    } finally { await w.ctx.close(); }
  });

  await step('南港店店長小小（手機 390）', '我的追蹤確認完成', async () => {
    const w = await open(browser, 'store');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '我的追蹤');
      await openRq(w.page, 'mr');
      await shot(w.page, '店長待確認需求單');
      await w.page.getByTestId('act-confirm_complete').click();
      await w.page.getByTestId('action-submit').click();
      await expect(w.page.getByTestId('detail-notice')).toBeVisible();
      await shot(w.page, '店長確認完成');
      expect((await dbReq()).main_status).toBe('COMPLETED');
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪、會計', '採購單請款（總務開單送出、會計付款）、採購單結案', async () => {
    const receipts = ((await adminDb().from('ga_purchase_receipts').select('id').eq('po_id', S.poId)).data || []) as any[];
    expect(receipts.length).toBeGreaterThan(0);
    const ga = await apiForUser(users.s2j_ga as any);
    const created = await ga.post(PR_API, { data: { vendor_id: vendor.id, lines: receipts.map((r) => ({ receipt_id: r.id })), notes: m7Name('S2J-印表機請款'), idempotency_key: `s2j-pr-${TAG}` } });
    expect(created.status(), await created.text()).toBe(201);
    const pr = (await created.json()).data;
    S.prId = pr.id;
    S.prNo = pr.pr_no;
    const sub = await ga.post(`${PR_API}/${pr.id}/actions`, { data: { action: 'submit', expected_updated_at: pr.updated_at, idempotency_key: `s2j-prs-${TAG}` } });
    expect(sub.status(), await sub.text()).toBe(200);
    await ga.dispose();
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '請款單');
      await expect(heading(w.page, '請款單')).toBeVisible();
      await vis(w.page, 'pr-search').fill(S.prNo);
      await expect(w.page.locator('[data-testid="pr-card"]:visible')).toHaveCount(1);
      await shot(w.page, '請款單已送出待付款');
      // 會計付款
      const ac = await apiForUser(users.s2j_acct as any);
      const cur2 = (await adminDb().from('ga_payment_requests').select('updated_at').eq('id', S.prId).single()).data as any;
      const paid = await ac.post(`${PR_API}/${S.prId}/actions`, { data: { action: 'mark_paid', expected_updated_at: cur2.updated_at, idempotency_key: `s2j-prp-${TAG}`, pay_method: 'TRANSFER', paid_date: today(), reference_no: 'S2J-0001' } });
      expect(paid.status(), await paid.text()).toBe(200);
      await ac.dispose();
      await w.page.reload();
      await openGaCenter(w.page);
      await nav(w.page, '請款單');
      await expect(heading(w.page, '請款單')).toBeVisible();
      await vis(w.page, 'pr-search').fill(S.prNo);
      await expect(w.page.locator('[data-testid="pr-card"]:visible', { hasText: S.prNo }).getByTestId('pr-status')).toHaveText('已付款');
      await shot(w.page, '會計付款後請款單已付款');
      expect((await adminDb().from('ga_payment_requests').select('status').eq('id', S.prId).single()).data).toMatchObject({ status: 'PAID' });
      // 採購單結案
      await openPo(w.page);
      await expect(dialog(w.page).getByTestId('po-ordered-on-view')).toContainText(ORDERED_ON);
      await dialog(w.page).getByTestId('act-close').click();
      await expect(dialog(w.page).getByTestId('action-form')).toBeVisible();
      await dialog(w.page).getByTestId('action-submit').click();
      await expect(dialog(w.page).getByTestId('pd-status')).toHaveText('已結案');
      await shot(w.page, '採購單結案');
      expect((await dbPo()).status).toBe('CLOSED');
    } finally { await w.ctx.close(); }
  });

  // ============================================================ E. 舊機報廢
  await step('總務豪豪', '對舊 EPSON 開報廢單（附照片、取代它的新設備、相關需求單）並送出', async () => {
    const w = await open(browser, 'ga');
    try {
      await openScrapPage(w.page);
      await w.page.getByTestId('scrap-create').click();
      const dlg = dialog(w.page);
      await dlg.getByTestId('scrap-equipment-search').fill(S.oldEq.name);
      const opt = dlg.getByTestId('scrap-equipment-option').filter({ hasText: S.oldEq.name });
      await expect(opt).toHaveCount(1);
      await opt.getByRole('button').click();
      await expect(dlg.getByTestId('scrap-equipment-picked')).toContainText('舊EPSON');
      await dlg.getByTestId('scrap-reason').fill('使用多年噴頭堵塞、維修報價高於重購，已由新機取代');
      await dlg.getByTestId('scrap-method').selectOption('DISCARD');
      await dlg.getByTestId('scrap-photos').getByTestId('upload-input').setInputFiles(photoFile('scrap-propose'));
      await dlg.getByTestId('scrap-replacement-picker').getByRole('searchbox', { name: '搜尋取代的新設備' }).fill(S.newEq.asset_code);
      await dlg.getByTestId('scrap-replacement-picker').getByRole('button', { name: '選這台' }).first().click();
      await dlg.getByTestId('scrap-request-picker').getByRole('searchbox', { name: '搜尋相關需求單' }).fill(S.reqTitle);
      await dlg.getByTestId('scrap-request-picker').getByRole('button', { name: '選這張' }).first().click();
      await shot(w.page, '新增設備報廢單');
      await dlg.getByTestId('scrap-submit').click();
      await expect(w.page.getByTestId('scrap-notice')).toContainText('已送出報廢單');
      const o = (await adminDb().from('ga_equipment_scrap_orders').select('*').eq('equipment_id', S.oldEq.id).single()).data as any;
      S.scrapId = o.id;
      S.scrapNo = o.scrap_no;
      expect(o).toMatchObject({ status: 'PENDING_APPROVAL', disposal_method: 'DISCARD', replacement_equipment_id: S.newEq.id, request_id: S.reqId });
      await expect(scrapRows(w.page, S.oldEq.name)).toHaveCount(1);
      await shot(w.page, '報廢單已送出待主管確認');
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪、店長', '驗證：開單人不能自己確認報廢；店長不能提出報廢', async () => {
    const w = await open(browser, 'ga');
    try {
      await openScrapPage(w.page);
      await openScrapRow(w.page, S.oldEq.name);
      const dlg = dialog(w.page);
      await expect(dlg.getByTestId('scrap-problem')).toContainText('不能自己確認');
      await expect(dlg.getByTestId('scrap-act-approve')).toHaveCount(0);
      await expect(dlg.getByTestId('scrap-act-reject')).toHaveCount(0);
      await shot(w.page, '開單人不能自己確認報廢');
    } finally { await w.ctx.close(); }
    const ga = await apiForUser(users.s2j_ga as any);
    const o = await dbScrap();
    const selfApprove = await ga.post(`${SCRAP_API}/${S.scrapId}/actions`, { data: { action: 'approve', expected_updated_at: o.updated_at } });
    expect(selfApprove.status(), await selfApprove.text()).toBe(403);
    await ga.dispose();
    expect((await dbScrap()).status).toBe('PENDING_APPROVAL');
    expect((await dbEq(S.oldEq.id)).status).toBe('ACTIVE');
    // 店長：API 不能提出；畫面沒有新增按鈕
    const sm = await apiForUser(users.rq_store_a as any);
    const spare = await seedEquipment('VW001', S.cat.id, 'S2J-店長想報廢的備用機', { status: 'ACTIVE' });
    const tryCreate = await sm.post(SCRAP_API, { data: { equipment_id: spare.id, reason: '店長想自己報廢', disposal_method: 'DISCARD' } });
    expect(tryCreate.status(), await tryCreate.text()).toBe(403);
    await sm.dispose();
    expect(((await adminDb().from('ga_equipment_scrap_orders').select('id').eq('equipment_id', spare.id)).data || [])).toHaveLength(0);
    const w2 = await open(browser, 'store');
    try {
      await openGaCenter(w2.page);
      await nav(w2.page, '設備報廢');
      await expect(heading(w2.page, '設備報廢')).toBeVisible();
      await expect(w2.page.getByTestId('scrap-create')).toHaveCount(0);
      await shot(w2.page, '店長設備報廢頁沒有新增按鈕');
    } finally { await w2.ctx.close(); }
    note('驗證：開單人自己確認 → 畫面無確認鈕、API 403；店長提出報廢 → API 403、畫面無新增鈕');
  });

  await step('總務豪豪', '驗證：設備資料頁不能直接改成報廢（畫面、API、資料庫三層）', async () => {
    const w = await open(browser, 'ga');
    try {
      await openGaCenter(w.page);
      await gaNavTo(w.page, '設備清冊', '設備管理');
      await searchBox(w.page).fill(S.oldEq.name);
      const r = w.page.locator('tr:visible, li.asset-card:visible', { hasText: S.oldEq.name });
      await expect(r).toHaveCount(1);
      await r.getByRole('button', { name: /查看/ }).click();
      let dlg = dialog(w.page);
      await expect(dlg.getByTestId('equip-scrap-link')).toContainText(S.scrapNo);
      await dlg.getByRole('button', { name: '編輯' }).click();
      const status = dialog(w.page).locator('select[aria-label="狀態"]');
      await expect(status).toBeVisible();
      await expect(status.locator('option[value="SCRAPPED"]')).toHaveCount(0);
      await expect(dialog(w.page).getByTestId('status-scrap-hint')).toContainText('設備報廢');
      await shot(w.page, '設備資料頁沒有報廢選項');
      await dialog(w.page).getByRole('button', { name: '取消' }).click();
      await dialog(w.page).getByRole('button', { name: '刪除', exact: true }).click();
      await expect(dialog(w.page).getByRole('button', { name: '改為報廢' })).toHaveCount(0);
      await dialog(w.page).getByRole('button', { name: /取消|關閉/ }).first().click();
    } finally { await w.ctx.close(); }
    // API
    const ga = await apiForUser(users.s2j_ga as any);
    const cur2 = await dbEq(S.oldEq.id);
    const patch = await ga.patch(`${EQ_API}/${S.oldEq.id}`, { data: { status: 'SCRAPPED', expected_updated_at: cur2.updated_at } });
    expect(patch.status(), await patch.text()).toBe(400);
    expect((await patch.json()).code).toBe('USE_SCRAP_ORDER');
    await ga.dispose();
    // 資料庫：登入使用者直接更新被觸發器擋下
    const direct = await users.s2j_ga.client.from('ga_equipment').update({ status: 'SCRAPPED' }).eq('id', S.oldEq.id).select('id');
    const blocked = !!direct.error || (direct.data || []).length === 0;
    expect(blocked, JSON.stringify(direct)).toBe(true);
    if (direct.error) expect(String(direct.error.message)).toMatch(/SCRAP_ORDER_REQUIRED|row-level|permission/i);
    expect((await dbEq(S.oldEq.id)).status).toBe('ACTIVE');
    note('驗證：畫面無報廢選項與「改為報廢」；API 400 USE_SCRAP_ORDER；資料庫直接更新被擋，設備仍為使用中');
  });

  await step('人資主管崴崴', '在設備報廢確認報廢單', async () => {
    const w = await open(browser, 'boss');
    try {
      await openScrapPage(w.page);
      await expect(w.page.getByTestId('scrap-create')).toHaveCount(0);
      await expect(w.page.getByTestId('scrap-tab-pending')).toHaveAttribute('aria-selected', 'true');
      await openScrapRow(w.page, S.oldEq.name);
      await shot(w.page, '主管待確認報廢單詳情');
      const dlg = dialog(w.page);
      await dlg.getByTestId('scrap-act-approve').click();
      await expect(dlg).toContainText('設備會立刻變成「報廢」');
      await dlg.getByTestId('scrap-act-confirm').click();
      await expect(dlg.getByTestId('scrap-status')).toContainText('待門市處理');
      await expect(dlg).toContainText('設備已報廢、QR 已作廢');
      await shot(w.page, '主管確認報廢後待門市處理');
      const eq = await dbEq(S.oldEq.id);
      expect(eq.status).toBe('SCRAPPED');
      expect(eq.qr_token_revoked_at).toBeTruthy();
      expect(eq.deleted_at).toBeNull();
      expect((await dbScrap()).status).toBe('WAITING_DISPOSAL');
    } finally { await w.ctx.close(); }
  });

  await step('南港店店長小小（手機 390）', '貼標待辦「待處理報廢」卡片：沒附照片被擋，拍照回報已丟棄', async () => {
    const w = await open(browser, 'store');
    try {
      await openGaCenter(w.page);
      await nav(w.page, '貼標待辦');
      const card = w.page.getByTestId('scrap-todo-list').getByTestId('scrap-todo-card').filter({ hasText: S.oldEq.name });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText('丟棄');
      expect((await card.getByTestId('scrap-todo-submit').boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await shot(w.page, '店長待處理報廢卡片', card);
      await card.getByTestId('scrap-todo-submit').click();
      await expect(card.getByTestId('scrap-todo-error')).toContainText('請至少上傳 1 張處理照片');
      expect((await dbScrap()).status).toBe('WAITING_DISPOSAL');
      await shot(w.page, '店長沒附照片被擋', card);
      await card.getByTestId('scrap-todo-photo').getByTestId('upload-input').setInputFiles(photoFile('dispose'));
      await card.getByTestId('scrap-todo-note').fill('已丟棄，交給資源回收車');
      await card.getByTestId('scrap-todo-submit').click();
      await expect(w.page.locator('.notice:visible', { hasText: '已結案' }).first()).toBeVisible();
      await expect(w.page.getByTestId('scrap-todo-card').filter({ hasText: S.oldEq.name })).toHaveCount(0);
      await shot(w.page, '店長回報已丟棄報廢單結案');
      const o = await dbScrap();
      expect(o.status).toBe('CLOSED');
      expect(o.disposed_by_proxy).toBe(false);
    } finally { await w.ctx.close(); }
  });

  await step('總務豪豪', '報廢單結案：完整時間軸與處理照片，設備清冊看到報廢', async () => {
    const w = await open(browser, 'ga');
    try {
      await openScrapPage(w.page);
      await w.page.getByTestId('scrap-tab-closed').click();
      await openScrapRow(w.page, S.oldEq.name);
      const dlg = dialog(w.page);
      await expect(dlg.getByTestId('scrap-status')).toContainText('已結案');
      await expect(dlg.getByTestId('scrap-events')).toContainText('主管確認報廢');
      await expect(dlg.getByTestId('scrap-events')).toContainText('回報已處理');
      await expect(dlg.getByTestId('scrap-disposal-photos').locator('img')).toHaveCount(1);
      await shot(w.page, '報廢單結案詳情與時間軸');
      await dlg.getByRole('button', { name: /關閉/ }).first().click().catch(() => w.page.keyboard.press('Escape'));
      await gaNavTo(w.page, '設備清冊', '設備管理');
      await searchBox(w.page).fill(S.oldEq.name);
      const r = w.page.locator('tr:visible, li.asset-card:visible', { hasText: S.oldEq.name });
      await expect(r).toHaveCount(1);
      await expect(r).toContainText('報廢');
      await shot(w.page, '設備清冊舊機已報廢');
      const ev = ((await adminDb().from('ga_equipment_scrap_events').select('event_type').eq('order_id', S.scrapId)).data || []) as any[];
      note(`報廢單歷程 ${ev.length} 筆：${ev.map((e) => e.event_type).join('、')}`);
    } finally { await w.ctx.close(); }
  });

  // 收尾：整體檢查
  expect(layoutIssues, '版面橫向捲動').toEqual([]);
  const real = allErrors.filter((e) => !/Failed to load resource/.test(e));
  fs.writeFileSync(path.join(SHOTS_DIR, 'steps.json'), JSON.stringify({ recs, allErrors, layoutIssues }, null, 2));
  expect(real, 'console 錯誤').toEqual([]);
});
