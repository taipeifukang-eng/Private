import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { expect, request as playwrightRequest, test, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { noPageOverflow, pageForUser } from '../support/g01-ui';
import { adminDb, spPurge } from '../support/sp-fixtures';
import { NAME, SPJ_ALIAS_NAME, SPJ_SUP_A_FILE, SPJ_SUP_B_FILE, SPJ_HQ_FILE, SPJ_YEAR, writeJourneyFiles } from '../support/sp-journey-files';

// SP05 各督導損益表（多角色劇本）：
//   A manage 角色：匯入總部 JSON 與兩份督導 Excel → 問題清單 → 送出 → 對照 → 點選毛利額與營收毛利率（營業額反推）→ 區小計不可點 → 定案版 → 補改例外＋範本 → 鎖定 → 寫入被擋 → 解鎖。
//   B 只有 view：看得到、全唯讀、可匯出。
//   C 管理員但沒勾碼：選單看不到、API 403。
// 資料：年度 2099、DEV 測試門市 ZT01～ZT03（另用 VW001 驗證別名）；臨時帳號用 DEV 測試角色 vue_workspace_sppnl_manage／_view；測前測後清除。
const EMAIL_PREFIX = 'sp05-test-';
const BASE = '/api/workspace/supervisor-pnl';
const TITLE = '各督導損益表';
const SHOTS = 'C:/Users/user/AppData/Local/Temp/claude/s/682886448867/scratchpad/shots';
type U = { email: string; password: string; id: string };

async function cleanupUsers() {
  const db = adminDb();
  for (let page = 1; page <= 5; page++) {
    const r = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) break;
    for (const u of r.data.users || []) {
      if (u.email?.startsWith(EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        await db.from('user_roles').delete().eq('user_id', u.id);
        await db.auth.admin.deleteUser(u.id);
      }
    }
    if ((r.data.users || []).length < 200) break;
  }
}
async function makeUser(key: string, roleCode: string): Promise<U> {
  const db = adminDb();
  const email = `${EMAIL_PREFIX}${key}@example.test`;
  const password = `${randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `SP05 ${key}` } });
  if (created.error) throw new Error(`建立帳號失敗：${created.error.message}`);
  const id = created.data.user.id;
  await db.from('profiles').update({ role: 'member' }).eq('id', id);
  const role = await db.from('roles').select('id').eq('code', roleCode).single();
  if (role.error) throw new Error(`DEV 缺少角色 ${roleCode}：${role.error.message}`);
  const ur = await db.from('user_roles').insert({ user_id: id, role_id: role.data.id, is_active: true });
  if (ur.error) throw new Error(`指派角色失敗：${ur.error.message}`);
  return { email, password, id };
}
async function loginCtx(u: U): Promise<APIRequestContext> {
  const ctx = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
  const res = await ctx.post('/api/workspace/login', { data: { email: u.email, password: u.password } });
  if (!res.ok()) throw new Error(`登入失敗（HTTP ${res.status()}）`);
  return ctx;
}
async function purgeAll() {
  await spPurge();
  const db = adminDb();
  await db.from('supervisor_pnl_store_aliases').delete().eq('alias', SPJ_ALIAS_NAME);
}

/** 從全站選單開「各督導損益表」，網址帶 pnlYear 直接開 2099 年度 */
async function openPnl(page: Page) {
  await page.goto(`/workspace/index.html?pnlYear=${SPJ_YEAR}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.menu-toggle');
  await page.click('.menu-toggle');
  await page.locator(`.workspace-menu button.catalog-item[title="${TITLE}"]`).click();
  await expect(page.locator('.pnl-top h1')).toHaveText(`${SPJ_YEAR} 年度營業預算`);
  await expect(page.getByText('載入中…')).toHaveCount(0);
}
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const matrix = (page: Page) => page.locator('.pnl-scroll');
const status = (page: Page) => page.locator('.pnl-page > .notice[role="status"]');

/** 第一列表頭的欄名（不含「科目」欄），去掉「補改」按鈕與標籤字樣 */
async function headers(page: Page): Promise<string[]> {
  const raw = await matrix(page).locator('thead tr:first-child th').allInnerTexts();
  return raw.slice(1).map((t) => t.replace(/\s+/g, ' ').replace(/補改$/, '').replace(/無督導資料$/, '').trim());
}
async function colIndex(page: Page, label: string): Promise<number> {
  const h = await headers(page);
  const i = h.findIndex((t) => t === label || t.startsWith(label));
  expect(i, `找不到欄「${label}」，現有欄：${h.join('｜')}`).toBeGreaterThanOrEqual(0);
  return i;
}
const rowOf = (page: Page, label: string): Locator =>
  matrix(page).locator('tbody tr').filter({ has: page.locator('td.f', { hasText: new RegExp(`^\\s*${label}`) }) }).first();
/** 對照版：每欄兩格（督導、總部）；定案版每欄一格 */
const cmpCell = (page: Page, row: string, idx: number, side: 'sup' | 'hq') => rowOf(page, row).locator('td').nth(1 + idx * 2 + (side === 'hq' ? 1 : 0));
const finalCell = (page: Page, row: string, idx: number) => rowOf(page, row).locator('td').nth(1 + idx);
/** 採用後營業額（反推）列：每店兩欄合併成一格 */
const adoptedCell = (page: Page, idx: number) => rowOf(page, '採用後營業額').locator('td').nth(1 + idx);
const digits = (s: string) => Number((s.match(/-?[\d,]+(\.\d+)?/) || ['NaN'])[0].replace(/,/g, ''));

async function seg(page: Page, group: string, name: string) {
  await page.getByRole('group', { name: group }).getByRole('button', { name, exact: true }).click();
}
async function shot(page: Page, testInfo: TestInfo, name: string, fullPage = false) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-${name}.png`, fullPage });
}
function collect(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return errors;
}

test.describe('SP05 各督導損益表（多角色劇本）', () => {
  test.describe.configure({ mode: 'serial' });
  let manage: U, view: U;
  let mgr: APIRequestContext, vw: APIRequestContext, adminApi: APIRequestContext;
  let files: { hq: string; a: string; b: string };
  const storeIds: Record<string, string> = {};

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    files = writeJourneyFiles();
    await cleanupUsers();
    await purgeAll();
    manage = await makeUser('manage', 'vue_workspace_sppnl_manage');
    view = await makeUser('view', 'vue_workspace_sppnl_view');
    mgr = await loginCtx(manage);
    vw = await loginCtx(view);
    adminApi = await apiAs('admin');
  });
  test.afterAll(async () => {
    await Promise.all([mgr?.dispose(), vw?.dispose(), adminApi?.dispose()]);
    await purgeAll().catch(() => undefined);
    await cleanupUsers().catch(() => undefined);
  });
  test.beforeEach(async () => {
    // 劇本 A 從空年度開始（兩個 project 各跑一次）
    if (test.info().title.startsWith('A')) await purgeAll();
  });

  async function load() {
    const res = await mgr.get(`${BASE}?year=${SPJ_YEAR}`);
    expect(res.status()).toBe(200);
    return res.json();
  }

  test('A manage：匯入、問題清單、對照點選、區小計、定案版、補改例外與範本、鎖定拒寫、解鎖', async ({ browser }, testInfo) => {
    test.setTimeout(420_000);
    const { ctx, page } = await pageForUser(browser, await mgr.storageState(), testInfo);
    const errors = collect(page);
    page.setDefaultTimeout(30_000);
    try {
      await openPnl(page);
      await expect(page.getByText('組織與門市 › 各督導損益表')).toBeVisible();
      await expect(page.getByText('未鎖定', { exact: true })).toBeVisible();
      await expect(page.getByText(`${SPJ_YEAR} 年度還沒有資料。`)).toBeVisible();
      await shot(page, testInfo, 'A01-空年度');

      // ---- 匯入：總部 JSON ----
      await tab(page, '匯入').click();
      await page.locator('input[type=file][accept*=json]').setInputFiles(files.hq);
      await expect(page.getByText(`共 4 家門市`)).toBeVisible();
      await expect(page.getByText('已對應 4 家')).toBeVisible();
      await page.getByRole('button', { name: '送出總部目標' }).click();
      await expect(page.locator('.ok-text', { hasText: '已匯入 4 家門市的總部目標' })).toBeVisible();

      // ---- 匯入：兩份督導 Excel（甲檔含一家對不到的門市） ----
      await page.locator('input[type=file][accept*=xlsx]').setInputFiles([files.a, files.b]);
      const fileA = page.locator('.file').filter({ hasText: SPJ_SUP_A_FILE });
      const fileB = page.locator('.file').filter({ hasText: SPJ_SUP_B_FILE });
      await expect(fileA.getByText('讀到 3 家門市')).toBeVisible();
      await expect(fileB.getByText('讀到 1 家門市')).toBeVisible();
      await expect(fileA.getByLabel('督導名稱')).toHaveValue('測試甲');
      // 對不到的門市：阻擋，不能送出；問題清單列出
      await expect(fileA.getByText(`「${SPJ_ALIAS_NAME}」對不到門市：`)).toBeVisible();
      await expect(fileA.getByText('有阻擋問題未解決，不能送出')).toBeVisible();
      await expect(fileA.getByRole('button', { name: '送出這份' })).toBeDisabled();
      await expect(fileA.locator('details')).toHaveAttribute('open', '');
      await expect(fileA.locator('table.iss')).toContainText('對不到系統門市');
      await shot(page, testInfo, 'A02-匯入問題清單');
      // 指定為 VW001（會寫入別名）
      await fileA.locator('.assign select').selectOption({ label: 'VW001 Vue 測試一店' });
      await expect(fileA.getByText('有阻擋問題未解決，不能送出')).toHaveCount(0);
      await expect(fileA.getByRole('button', { name: '送出這份' })).toBeEnabled();
      // 其餘提示（租金沿用、慢箋空白）在問題清單內
      await fileA.locator('summary').click();
      await expect(fileA.locator('table.iss')).toContainText('租金空白，沿用前一個有填的月份');
      await expect(fileA.locator('table.iss')).toContainText('一般箋或慢箋張數空白');
      await fileA.getByRole('button', { name: '送出這份' }).click();
      await expect(fileA.locator('.ok-text', { hasText: '已送出' })).toContainText('已送出 3 家門市');
      await fileB.getByRole('button', { name: '送出這份' }).click();
      await expect(fileB.locator('.ok-text', { hasText: '已送出' })).toContainText('已送出 1 家門市');

      // 資料庫回讀：別名、列數、上傳紀錄
      let body = await load();
      expect(body.aliases).toEqual(expect.arrayContaining([{ alias: SPJ_ALIAS_NAME, storeId: expect.any(String) }]));
      expect(body.uploads.map((u: any) => u.kind).sort()).toEqual(['hq_json', 'sup_excel', 'sup_excel']);
      for (const s of body.stores) storeIds[s.shortName] = s.id;
      expect(Object.keys(storeIds).sort()).toEqual([NAME.vw1, NAME.zt01, NAME.zt02, NAME.zt03].sort());
      expect(body.rows.filter((r: any) => r.hq && r.sup)).toHaveLength(48);

      // ---- 損益表：督導／總部兩欄 ----
      await tab(page, '損益表').click();
      await expect(matrix(page)).toBeVisible();
      await expect(page.getByText(/定案進度（1 月）/)).toBeVisible();
      const h = await headers(page);
      expect(h).toEqual(expect.arrayContaining([NAME.zt01, NAME.zt02, NAME.zt03, NAME.vw1, '全區合計']));
      const c1 = await colIndex(page, NAME.zt01);
      const c2 = await colIndex(page, NAME.zt02);
      await expect(matrix(page).locator('thead tr').nth(1).locator('th').first()).toHaveText('督導');
      await expect(matrix(page).locator('thead tr').nth(1).locator('th').nth(1)).toHaveText('總部');
      // 總部營業額＝JSON 月營業額；督導營業額＝檔內值
      expect(digits(await cmpCell(page, '營收營業額', c1, 'hq').innerText())).toBe(1_300_000);
      expect(digits(await cmpCell(page, '營收營業額', c1, 'sup').innerText())).toBe(1_000_000);
      expect(digits(await cmpCell(page, '營收毛利額', c1, 'sup').innerText())).toBe(310_000); // 日均 10000 × 31 天
      // 推算營業額（ZT02 的公式）要有標示
      await expect(cmpCell(page, '營收營業額', c2, 'sup')).toContainText('推算');
      // 營收毛利率：總部欄＝JSON 毛利率 22.5%；督導欄＝督導毛利額 ÷ 督導營業額（310,000 ÷ 1,000,000）
      await expect(cmpCell(page, '營收毛利率', c1, 'hq')).toContainText('22.50%');
      await expect(cmpCell(page, '營收毛利率', c1, 'sup')).toContainText('31.00%');
      await expect(cmpCell(page, '營收毛利率', c2, 'sup')).toContainText('推算');
      // 營業額列不可點；採用後營業額（反推）列在下方，尚未點選為灰斜體
      await expect(cmpCell(page, '營收營業額', c1, 'hq')).not.toHaveAttribute('role', 'button');
      await expect(cmpCell(page, '營收營業額', c1, 'sup')).not.toHaveAttribute('role', 'button');
      await expect(rowOf(page, '採用後營業額')).toBeVisible();
      await expect(adoptedCell(page, c1)).toHaveClass(/und/);
      expect(await noPageOverflow(page), '對照版不應讓整頁橫向溢出').toBe(true);
      await shot(page, testInfo, 'B01-對照版');

      // ---- 點選：ZT01 營收毛利率採總部、毛利額採督導 ----
      await cmpCell(page, '營收毛利率', c1, 'hq').click();
      await expect(cmpCell(page, '營收毛利率', c1, 'hq')).toHaveAttribute('aria-pressed', 'true');
      await cmpCell(page, '營收毛利額', c1, 'sup').click();
      await expect(cmpCell(page, '營收毛利額', c1, 'sup')).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => {
        const r = (await load()).rows.find((x: any) => x.store_id === storeIds[NAME.zt01] && x.month === 1);
        return [r?.pick_revenue, r?.pick_gp];
      }).toEqual(['hq', 'sup']);
      // 採用後營業額（反推）= 310,000 ÷ 22.5% = 1,377,778；兩項都已點選，不再是灰斜體
      expect(digits(await adoptedCell(page, c1).innerText())).toBe(1_377_778);
      await expect(adoptedCell(page, c1)).not.toHaveClass(/und/);
      // 再點一次取消，再點回來
      await cmpCell(page, '營收毛利率', c1, 'hq').click();
      await expect(cmpCell(page, '營收毛利率', c1, 'hq')).toHaveAttribute('aria-pressed', 'false');
      await cmpCell(page, '營收毛利率', c1, 'hq').click();
      await expect(cmpCell(page, '營收毛利率', c1, 'hq')).toHaveAttribute('aria-pressed', 'true');

      // ---- 區小計與全區合計不可點（整批點選已移除），也沒有整區批次按鈕 ----
      const hAll = await headers(page);
      const subIdx = hAll.findIndex((t, i) => i >= c1 && t.endsWith('小計'));
      expect(subIdx).toBeGreaterThan(c1);
      await expect(cmpCell(page, '營收毛利率', subIdx, 'hq')).not.toHaveAttribute('role', 'button');
      await expect(cmpCell(page, '營收毛利額', subIdx, 'sup')).not.toHaveAttribute('role', 'button');
      const verBefore = (await load()).version;
      await cmpCell(page, '營收毛利率', subIdx, 'hq').click({ force: true });
      expect((await load()).version).toBe(verBefore);
      for (const name of ['整區全採總部', '整區全採督導', '清除選擇']) await expect(page.getByRole('button', { name })).toHaveCount(0);
      await shot(page, testInfo, 'B02-點選與區小計');

      // 進度文字：已定案格數 / 總格數
      const prog = await page.locator('.prog').innerText();
      expect(prog).toMatch(/定案進度（1 月）：\d+ \/ 8 格/);

      // 其他店逐一點選：ZT02 毛利率採督導、毛利額採總部；ZT03、Vue 一店兩項都採督導 → 全部格子有選擇
      const c3 = await colIndex(page, NAME.zt03);
      const c4 = await colIndex(page, NAME.vw1);
      // 畫面儲存中會忽略點擊，所以每點一格都要等它變成已選取再點下一格
      const pickAndWait = async (item: string, ci: number, side: 'hq' | 'sup') => {
        await cmpCell(page, item, ci, side).click();
        await expect(cmpCell(page, item, ci, side)).toHaveAttribute('aria-pressed', 'true');
      };
      await pickAndWait('營收毛利率', c2, 'sup');
      await pickAndWait('營收毛利額', c2, 'hq');
      for (const ci of [c3, c4]) {
        await pickAndWait('營收毛利率', ci, 'sup');
        await pickAndWait('營收毛利額', ci, 'sup');
      }
      await expect(page.locator('.prog b')).toHaveText('8');
      await expect.poll(async () => {
        const r = (await load()).rows.find((x: any) => x.store_id === storeIds[NAME.zt02] && x.month === 1);
        return [r?.pick_revenue, r?.pick_gp];
      }).toEqual(['sup', 'hq']);

      // ---- 定案版：依點選取值 ----
      await seg(page, '檢視', '定案版');
      await expect(page.getByText(/定案版損益表（1 月）/)).toBeVisible();
      const f1 = await colIndex(page, NAME.zt01);
      const f2 = await colIndex(page, NAME.zt02);
      // ZT01：毛利額督導 310,000 ÷ 毛利率總部 22.5% = 1,377,778（反推）
      expect(digits(await finalCell(page, '營收營業額', f1).innerText())).toBe(1_377_778);
      await expect(finalCell(page, '營收營業額', f1)).toContainText('反推');
      expect(digits(await finalCell(page, '營收毛利額', f1).innerText())).toBe(310_000); // 督導
      // ZT02：毛利額總部 279,000 ÷ 督導毛利率 25%（督導 294,500 ÷ 1,178,000）= 1,116,000
      expect(digits(await finalCell(page, '營收營業額', f2).innerText())).toBe(1_116_000);
      expect(digits(await finalCell(page, '營收毛利額', f2).innerText())).toBe(9000 * 31); // 總部日均 9000
      await shot(page, testInfo, 'B03-定案版');

      // ---- 補改單店例外：ZT02 一月水電 99,000；之後改統一範本 ----
      await seg(page, '檢視', '對照＋點選');
      await page.getByRole('button', { name: `補改 ${NAME.zt02} 1 月` }).click();
      const dlg = page.getByRole('dialog', { name: new RegExp(`補改：${NAME.zt02} 1 月`) });
      await expect(dlg).toBeVisible();
      await dlg.locator('label.edit-row').filter({ hasText: '水電費用' }).locator('input').fill('99000');
      await shot(page, testInfo, 'B04-補改對話框');
      await dlg.getByRole('button', { name: '儲存補改' }).click();
      await expect(dlg).toHaveCount(0);
      await expect.poll(async () => {
        const r = (await load()).rows.find((x: any) => x.store_id === storeIds[NAME.zt02] && x.month === 1);
        return r?.fixed_override?.utilities;
      }).toBe(99000);
      // 預設範本水電 20000
      expect(digits(await cmpCell(page, '水電費用', c1, 'sup').innerText())).toBe(20_000);
      expect(digits(await cmpCell(page, '水電費用', c2, 'sup').innerText())).toBe(99_000);

      await tab(page, '統一費用範本').click();
      await expect(page.getByText('門市例外（1 筆）')).toBeVisible();
      await page.locator('.tpl label.row').filter({ hasText: '水電費用' }).locator('input').fill('25000');
      await page.locator('.tpl label.row').filter({ hasText: '稅率' }).locator('input').fill('6.5');
      await shot(page, testInfo, 'C01-統一範本');
      await page.getByRole('button', { name: /^儲存並套用到所有門市/ }).click();
      await expect(status(page)).toContainText('範本已儲存，所有門市已套用');
      body = await load();
      expect(body.template).toMatchObject({ utilities: 25000, tax_rate: 6.5 });

      await tab(page, '損益表').click();
      await expect(matrix(page)).toBeVisible();
      expect(digits(await cmpCell(page, '水電費用', c1, 'sup').innerText())).toBe(25_000); // 範本套用
      expect(digits(await cmpCell(page, '水電費用', c2, 'sup').innerText())).toBe(99_000); // 例外不被覆蓋
      await expect(cmpCell(page, '水電費用', c2, 'sup')).toContainText('例外');

      // ---- 圖表：未鎖定只有管理者看得到預覽 ----
      await tab(page, '圖表').click();
      await expect(page.locator('.pnl-charts .preview')).toContainText('尚未鎖定');
      await expect(page.locator('.pies figure')).toHaveCount(3);
      // 測試門市淨利全為負：淨利不畫圓餅，改列虧損清單
      await expect(page.locator('.pies figure[data-metric="net"] svg')).toHaveCount(0);
      await expect(page.locator('.pies figure[data-metric="net"] .loss li').first()).toContainText('-');
      await expect(page.locator('.pies figure[data-metric="opRevenue"] svg .am').first()).toHaveText(/億|萬/);
      const previewTotals = await page.locator('.pnl-charts tfoot').innerText();
      expect(await noPageOverflow(page), '圖表頁不應讓整頁橫向溢出').toBe(true);
      await shot(page, testInfo, 'C02-圖表預覽', true);
      // 檢視角色在鎖定前看不到
      const early = await pageForUser(browser, await vw.storageState(), testInfo);
      await openPnl(early.page);
      await tab(early.page, '圖表').click();
      await expect(early.page.getByText(`${SPJ_YEAR} 年度尚未鎖定。`)).toBeVisible();
      await expect(early.page.locator('.pies')).toHaveCount(0);
      await early.ctx.close();
      await tab(page, '損益表').click();

      // ---- 鎖定 ----
      await page.getByRole('button', { name: '鎖定整年' }).click();
      const lockDlg = page.getByRole('dialog', { name: '鎖定整年' });
      await expect(lockDlg).toContainText('尚未點選');
      await shot(page, testInfo, 'D01-鎖定前提醒');
      await lockDlg.getByRole('button', { name: /^(仍要鎖定|鎖定)$/ }).click();
      await expect(page.locator('.badge-lock')).toContainText('已鎖定');
      await expect(page.getByRole('button', { name: '鎖定整年' })).toHaveCount(0);
      await expect(page.getByText('本年度已鎖定，唯讀')).toBeVisible();
      await expect(cmpCell(page, '營收毛利率', c1, 'hq')).not.toHaveAttribute('role', 'button');
      await expect(page.getByRole('button', { name: '整區全採總部' })).toHaveCount(0);
      await tab(page, '匯入').click();
      await expect(page.getByText('本年度已鎖定，無法匯入。要修改請先解鎖。')).toBeVisible();
      await expect(page.getByRole('button', { name: '選擇 JSON 檔' })).toBeDisabled();
      await tab(page, '統一費用範本').click();
      await expect(page.getByRole('button', { name: /^儲存並套用到所有門市/ })).toHaveCount(0);
      await shot(page, testInfo, 'D02-已鎖定');
      // 圖表：改讀鎖定快照，數字與鎖定前預覽相同；檢視角色也看得到
      const late = await pageForUser(browser, await vw.storageState(), testInfo);
      const lateErrors = collect(late.page);
      await openPnl(late.page);
      for (const p of [page, late.page]) {
        await tab(p, '圖表').click();
        await expect(p.locator('.pies figure')).toHaveCount(3);
        await expect(p.locator('.pnl-charts .preview')).toHaveCount(0);
        expect(await p.locator('.pnl-charts tfoot').innerText()).toBe(previewTotals);
      }
      const firstSup = late.page.locator('.pnl-charts tbody .lnk').first();
      await firstSup.click();
      await expect(late.page.locator('.pnl-charts h2')).toContainText('每一片是一家門市');
      const [png] = await Promise.all([late.page.waitForEvent('download'), late.page.getByRole('button', { name: '下載圖片' }).click()]);
      expect(png.suggestedFilename()).toMatch(/^督導圓餅圖_2099_.+_全年\.png$/);
      expect(fs.readFileSync(await png.path()).subarray(1, 4).toString()).toBe('PNG');
      expect(lateErrors).toEqual([]);
      await late.ctx.close();
      // API 寫入被擋（409）
      body = await load();
      expect(body.locked).toBe(true);
      const blocked = await mgr.put(`${BASE}/save`, {
        data: { year: SPJ_YEAR, version: body.version, ops: [{ type: 'pick', store_id: storeIds[NAME.zt03], month: 2, key: 'gp', value: 'hq' }] },
      });
      expect(blocked.status()).toBe(409);
      expect((await blocked.json()).error).toContain('鎖定');
      const lockRec = body.locks.find((l: any) => l.action === 'lock');
      expect(lockRec).toBeTruthy();
      const lockDetail = await (await mgr.get(`${BASE}/locks/${lockRec.id}`)).json();
      expect(JSON.stringify(lockDetail.snapshot)).toContain('"template"');

      // ---- 解鎖（必填原因） ----
      await page.getByRole('button', { name: '解鎖…' }).click();
      const unDlg = page.getByRole('dialog', { name: '解鎖' });
      await expect(unDlg.getByRole('button', { name: '解鎖', exact: true })).toBeDisabled();
      await unDlg.locator('textarea').fill('SP05 測試：補登督導修正');
      await unDlg.getByRole('button', { name: '解鎖', exact: true }).click();
      await expect(page.getByText('未鎖定', { exact: true })).toBeVisible();
      body = await load();
      expect(body.locked).toBe(false);
      expect(body.locks.map((l: any) => [l.action, l.reason])).toEqual(
        expect.arrayContaining([['unlock', 'SP05 測試：補登督導修正']]),
      );
      await tab(page, '上傳與鎖定紀錄').click();
      await expect(page.getByText('SP05 測試：補登督導修正')).toBeVisible();
      await expect(page.getByText(SPJ_HQ_FILE).first()).toBeVisible();
      expect(await noPageOverflow(page), '紀錄頁不應讓整頁橫向溢出').toBe(true);
      await shot(page, testInfo, 'D03-上傳與鎖定紀錄');
      // 解鎖後又可寫入
      const ok = await mgr.put(`${BASE}/save`, {
        data: { year: SPJ_YEAR, version: body.version, ops: [{ type: 'pick', store_id: storeIds[NAME.zt03], month: 2, key: 'gp', value: 'hq' }] },
      });
      expect(ok.status()).toBe(200);

      // ---- 1920×1080：首屏與滿版檢視（桌機專案） ----
      if (testInfo.project.name.includes('desktop')) {
        await tab(page, '損益表').click();
        await expect(matrix(page)).toBeVisible();
        await page.setViewportSize({ width: 1920, height: 1080 });
        await page.waitForLoadState('networkidle');
        await shot(page, testInfo, 'E01-1920-首屏');
        await page.getByRole('button', { name: '⤢ 滿版檢視' }).click();
        await expect(page.locator('.pnl-page.focus')).toBeVisible();
        await shot(page, testInfo, 'E02-1920-滿版');
        await page.keyboard.press('Escape');
        await expect(page.locator('.pnl-page.focus')).toHaveCount(0);
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      expect(errors, '頁面不應有 console／頁面錯誤').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('B view：看得到、全部唯讀、可匯出', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    expect((await load()).rows.length).toBeGreaterThan(0);
    const { ctx, page } = await pageForUser(browser, await vw.storageState(), testInfo);
    const errors = collect(page);
    page.setDefaultTimeout(30_000);
    try {
      await openPnl(page);
      await expect(matrix(page)).toBeVisible();
      await expect(tab(page, '匯入')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '鎖定整年' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '解鎖…' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '整區全採總部' })).toHaveCount(0);
      await expect(page.getByText('唯讀（沒有管理權限）')).toBeVisible();
      const c1 = await colIndex(page, NAME.zt01);
      await expect(cmpCell(page, '營收毛利率', c1, 'hq')).not.toHaveAttribute('role', 'button');
      await expect(page.getByRole('button', { name: /^補改 / })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '對照', exact: true })).toBeVisible();
      // 點了也不會寫入
      const before = (await load()).version;
      await cmpCell(page, '營收毛利率', c1, 'hq').click({ force: true });
      expect((await load()).version).toBe(before);
      await tab(page, '統一費用範本').click();
      await expect(page.getByRole('button', { name: /^儲存並套用到所有門市/ })).toHaveCount(0);
      await expect(page.locator('.tpl fieldset[disabled]')).toHaveCount(3);
      await tab(page, '上傳與鎖定紀錄').click();
      await expect(page.getByText(SPJ_HQ_FILE).first()).toBeVisible();
      await shot(page, testInfo, 'F01-view-唯讀');
      // 匯出 Excel
      await tab(page, '損益表').click();
      await page.getByRole('button', { name: '匯出 Excel' }).click();
      const exp = page.getByRole('dialog', { name: '匯出 Excel' });
      await expect(exp).toBeVisible();
      const [dl] = await Promise.all([page.waitForEvent('download'), exp.getByRole('button', { name: '匯出', exact: true }).click()]);
      expect(dl.suggestedFilename()).toBe(`各督導損益表_${SPJ_YEAR}_對照版.xlsx`);
      await shot(page, testInfo, 'F02-view-匯出');
      expect(errors).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('C 管理員沒勾碼：選單看不到、API 403', async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    for (const [method, p] of [['get', `?year=${SPJ_YEAR}`], ['post', '/lock'], ['put', '/save']] as const) {
      const r = await (adminApi as any)[method](`${BASE}${p}`, method === 'get' ? undefined : { data: { year: SPJ_YEAR, version: 1 } });
      expect(r.status(), `${method} ${p}`).toBe(403);
    }
    const { ctx, page } = await pageForUser(browser, await adminApi.storageState(), testInfo);
    page.setDefaultTimeout(30_000);
    try {
      await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
      await page.waitForSelector('.menu-toggle');
      await page.click('.menu-toggle');
      await expect(page.locator('.workspace-menu button.catalog-item').first()).toBeVisible();
      await expect(page.locator(`.workspace-menu button.catalog-item[title="${TITLE}"]`)).toHaveCount(0);
      await expect(page.locator('.workspace-menu').getByText(TITLE)).toHaveCount(0);
      await shot(page, testInfo, 'G01-admin-無選單');
    } finally {
      await ctx.close();
    }
  });
});
