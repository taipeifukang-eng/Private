import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Code, m7Name, seedLocation, seedPartWithCategory, stores } from '../support/m7m8-fixtures';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { makePng } from '../support/png';

// A4 列印與手機電子簽名：
//  1. 盤點表（A4 橫式，依單位分頁）：總務在盤點計畫按「列印盤點表」→ 列印區出現、側欄與按鈕在列印時隱藏 → 輸出 PDF（tests/reports/ga-print/）。
//  2. 店長交接單（A4 直式）：含雙方簽名圖、簽名時間、設備清單與點收結果 → 輸出 PDF。
//  3. 人員設備交接單：既有列印版面輸出 PDF。
//  4. 手機（390，觸控）簽名：用觸控事件畫一長筆 → 簽名圖存在、頁面沒有被捲動；太短的點擊不算簽名；旋轉（改變視窗大小）後筆跡保留；空白不能送出。
// 列印類測試只在桌機專案跑一次（版面與視窗大小無關）；簽名類測試以手機專案為主（桌機專案改用 API 簽名，讓列印測試有簽名圖可印）。
// 測試資料名稱帶 [自動測試]M7M8 標記；臨時角色 m7m8_test_gaj_* 不與角色矩陣撞名。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const db = () => adminDb();
const OUT_DIR = path.resolve(__dirname, '..', 'reports', 'ga-print');
const sigPng = () => `data:image/png;base64,${makePng({ width: 400, height: 130, inkPixels: 900 }).toString('base64')}`;

let ga: Persona;
let oldSm: Persona;
let newSm: Persona;
let sid: Record<string, string> = {};
let eqPart: any;
const S = { plan: null as any, planName: '', order: null as any, custody: null as any, emp: null as any, eqNames: [] as string[] };

test.beforeAll(async () => {
  test.setTimeout(300_000);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersona('ps_ga', ['general_affairs.service_center.access', 'general_affairs.stocktake.manage', 'general_affairs.stocktake.view', 'general_affairs.equipment.view', 'general_affairs.handover.manage', 'general_affairs.custody.view'], { fullName: 'GAPS 總務' });
  oldSm = await mkPersona('ps_old', ['general_affairs.handover.sign'], { storeCode: 'VW001', fullName: 'GAPS 舊店長' });
  newSm = await mkPersona('ps_new', ['general_affairs.handover.sign'], { fullName: 'GAPS 新店長' });
  // 第二批：設備分類已退役，設備卡由品號（品類 MONI 螢幕）建立，卡號由資料庫依品類＋取得日期產生或沿用測試指定值
  eqPart = await seedPartWithCategory('MONI', 'PS-P');
  // VW001 設備 30 件（含超長名稱）讓清單跨頁，驗證表頭重複與不切斷列；VW002 再放 3 件，盤點表有兩個單位。
  const rows: any[] = [];
  for (let n = 1; n <= 30; n++) {
    const long = n % 7 === 0 ? '（超長名稱測試）多功能事務機含雙面列印網路掃描傳真與裝訂功能組合' : '';
    rows.push({ store_id: sid.VW001, part_id: eqPart.id, name: m7Name(`PS-${String(n).padStart(2, '0')}${long}`), brand: `品牌${n}`, model: `型號-${n}`, serial_number: `SN${100000 + n}`, asset_code: m7Code(`P${String(n).padStart(2, '0')}`) });
  }
  for (let n = 1; n <= 3; n++) rows.push({ store_id: sid.VW002, part_id: eqPart.id, name: m7Name(`PS-B${n}`), brand: '品牌B', model: `B-${n}`, asset_code: m7Code(`PB${n}`) });
  const ins = await db().from('ga_equipment').insert(rows).select('name');
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  S.eqNames = (ins.data || []).map((r: any) => r.name);
  S.planName = m7Name('PS 列印盤點');
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const r = await callApi(ga, 'POST', 'stocktakes', { name: S.planName, stocktake_type: 'FULL', base_date: today, scopes: [{ kind: 'STORE', id: sid.VW001 }, { kind: 'STORE', id: sid.VW002 }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  S.plan = r.body.data;
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga, oldSm, newSm].filter(Boolean)), '清除測試帳號').toEqual([]);
});

const stubPrint = `window.__printed = 0; window.print = () => { window.__printed++; };`;
const pageCount = (buf: Buffer) => (buf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
/** 列印媒體 + 輸出 A4 PDF（依列印區宣告的橫式／直式）。 */
async function savePdf(page: Page, name: string) {
  await page.emulateMedia({ media: 'print' });
  const buf = await page.pdf({ format: 'A4', preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false });
  fs.writeFileSync(path.join(OUT_DIR, `${name}.pdf`), buf);
  await page.emulateMedia({ media: 'screen' });
  return buf;
}
/** 詳情頁沒有深連結：從總務服務中心的側欄進清單，再進入詳情。 */
async function nav(page: Page, label: string) {
  await openGaCenter(page);
  await openGaSide(page);
  const aside = shell(page).locator('aside');
  const btn = aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first();
  if (!(await btn.isVisible())) for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
  await aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
async function openStocktake(page: Page) {
  await nav(page, '盤點計畫');
  await page.getByTestId('stocktake-row').locator('visible=true').filter({ hasText: S.planName }).getByTestId('stocktake-open').click();
  await expect(page.getByRole('heading', { name: S.planName }).locator('visible=true').first()).toBeVisible();
}
async function openHandover(page: Page, no: string) {
  await nav(page, '店長交接單');
  await page.getByTestId('handover-search').locator('visible=true').first().fill(no);
  await page.getByTestId('handover-row-open').locator('visible=true').first().click();
  await expect(page.getByTestId('handover-info').locator('visible=true').first()).toBeVisible();
}

test('盤點表列印：兩個單位各自分頁、表頭每頁重複、列印時只留列印區', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '列印版面與視窗大小無關，桌機專案跑一次');
  test.setTimeout(180_000);
  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await page.addInitScript(stubPrint);
    await openStocktake(page);
    const btn = page.getByTestId('stocktake-print').locator('visible=true').first();
    await expect(btn).toBeVisible();
    await expect(page.getByTestId('ga-print-output')).toHaveCount(0); // 沒按之前不存在（避免多頁籤疊印）
    await btn.click();
    await expect.poll(() => page.evaluate(() => (window as any).__printed)).toBe(1);
    const out = page.getByTestId('ga-print-output');
    await expect(out).toHaveCount(1);
    await expect(page.getByTestId('stocktake-print-unit')).toHaveCount(2);
    await expect(out).toBeHidden(); // 螢幕上看不到
    await page.emulateMedia({ media: 'print' });
    await expect(out).toBeVisible();
    await expect(page.locator('[data-testid="ga-shell"]:visible')).toHaveCount(0); // 側欄、按鈕、標題列全部隱藏
    await expect(btn).toBeHidden();
    // 所有設備都在表上；VW001 的 30 件 + VW002 的 3 件
    await expect(page.getByTestId('stocktake-print-row')).toHaveCount(33);
    await expect(out).toContainText(S.planName);
    await expect(out).toContainText('財產編號');
    await expect(out).toContainText('簽名');
    // 每頁都沒有被切斷的列：表格寬度不超出列印區
    const overflow = await page.evaluate(() => { const o = document.querySelector('.ga-print-output') as HTMLElement; return o.scrollWidth - o.clientWidth; });
    expect(overflow).toBeLessThanOrEqual(1);
    const buf = await savePdf(page, 'stocktake-sheet');
    expect(pageCount(buf), '兩個單位、30 列的單位會跨頁').toBeGreaterThanOrEqual(3);
    expect(real(errors)).toEqual([]);
    // 列印完（afterprint）列印區收掉
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(page.getByTestId('ga-print-output')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test('店長交接單：建單；舊店長手機觸控簽名（桌機專案改用 API）；新店長簽名', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const r = await callApi(ga, 'POST', 'handovers', { store_id: sid.VW001, out_user_id: oldSm.id, in_user_id: newSm.id, note: m7Name('PS 店長交接') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  S.order = r.body.data;
  const detail = (await callApi(ga, 'GET', `handovers/${S.order.id}`)).body.data;
  expect(detail.items.length).toBeGreaterThanOrEqual(30);
  const checkAll = (p: Persona, first?: string) => callApi(p, 'POST', `handovers/${S.order.id}/check`, { checks: detail.items.map((i: any, n: number) => ({ item_id: i.id, status: n === 0 && first ? 'DIFF' : 'OK', note: n === 0 && first ? first : null })) });
  if (testInfo.project.name === 'mobile-390') {
    // 舊店長：手機觸控簽名（完整流程在下一個測試），這裡先只做新店長
  } else {
    expect((await checkAll(oldSm, '螢幕底座鬆脫')).status).toBe(200);
    expect((await callApi(oldSm, 'POST', `handovers/${S.order.id}/sign`, { signature: sigPng() })).status).toBe(200);
  }
  expect((await checkAll(newSm)).status).toBe(200);
  expect((await callApi(newSm, 'POST', `handovers/${S.order.id}/sign`, { signature: sigPng() })).status).toBe(200);
  void browser;
});

test('手機觸控簽名：長筆畫成功、太短不算、旋轉保留筆跡、頁面不被捲動、空白不能送出', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', '觸控簽名只在手機專案驗證');
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, oldSm.state, testInfo);
  try {
    await page.goto(`/workspace/index.html#/open/ga-handover-sign/${S.order.id}`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('sign-item').locator('visible=true').first()).toBeVisible();
    await page.getByTestId('sign-all-ok').locator('visible=true').click();
    // 還沒簽名：不能送出
    await expect(page.getByTestId('sign-submit').locator('visible=true')).toBeDisabled();
    await expect(page.getByTestId('sign-hint').locator('visible=true')).toContainText('簽名');
    await page.getByRole('button', { name: /開啟簽名板/ }).locator('visible=true').first().click();
    const canvas = page.locator('dialog[open] canvas');
    await expect(canvas).toBeVisible();
    const confirm = page.getByTestId('signature-confirm');
    await expect(confirm).toBeDisabled();
    // 畫布位圖維持 800x260
    const size = await canvas.evaluate((c: HTMLCanvasElement) => ({ w: c.width, h: c.height, touch: getComputedStyle(c).touchAction }));
    expect(size).toEqual({ w: 800, h: 260, touch: 'none' }); // 輸出尺寸維持 800x260（W14 既有規格）
    const box = (await canvas.boundingBox())!;
    const cdp = await ctx.newCDPSession(page);
    const scrollState = () => page.evaluate(() => ({ y: window.scrollY, doc: document.scrollingElement?.scrollTop ?? 0, work: (document.querySelector('.work-page') as HTMLElement | null)?.scrollTop ?? 0, dlg: (document.querySelector('dialog[open]') as HTMLElement | null)?.scrollTop ?? 0 }));
    await page.evaluate(() => { const c = document.querySelector('dialog[open] canvas')!; (window as any).__cancels = 0; c.addEventListener('pointercancel', () => (window as any).__cancels++); });
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x!, y: y!, id: 1 }] });
    // 1) 太短的一點（輕觸）：不算簽名
    await touch('touchStart', box.x + box.width * 0.5, box.y + box.height * 0.5);
    await touch('touchEnd');
    await expect(confirm).toBeDisabled();
    await expect(page.getByTestId('signature-too-short')).toBeVisible();
    await page.getByRole('button', { name: '清除重簽' }).click();
    const before = await scrollState();
    // 2) 一長筆（往下多半是垂直移動，最容易觸發頁面捲動）：連續不斷線
    await touch('touchStart', box.x + box.width * 0.1, box.y + box.height * 0.2);
    for (let i = 1; i <= 40; i++) await touch('touchMove', box.x + box.width * (0.1 + i * 0.02), box.y + box.height * (0.2 + 0.6 * Math.abs(Math.sin(i / 4))));
    await touch('touchEnd');
    await expect(confirm).toBeEnabled();
    await expect(page.getByTestId('signature-too-short')).toHaveCount(0);
    const inkOf = () => canvas.evaluate((c: HTMLCanvasElement) => { const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++; return n; });
    const ink = await inkOf();
    expect(ink, '一長筆應有足夠墨水（筆寬已依縮放換算，不會細到看不見）').toBeGreaterThan(1200);
    // 筆畫連續：所有墨水連成同一塊（沒有被切成一小段一小段，這正是簽名板問題影片的現象）
    const parts = await canvas.evaluate((c: HTMLCanvasElement) => {
      const w = c.width, h = c.height;
      const d = c.getContext('2d')!.getImageData(0, 0, w, h).data;
      const seen = new Uint8Array(w * h);
      let comps = 0;
      for (let i = 0; i < w * h; i++) {
        if (seen[i] || d[i * 4] >= 128) continue;
        comps++;
        const stack = [i];
        seen[i] = 1;
        while (stack.length) {
          const q = stack.pop()!;
          const x = q % w, y = (q - x) / w;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const n = ny * w + nx;
            if (!seen[n] && d[n * 4] < 128) { seen[n] = 1; stack.push(n); }
          }
        }
      }
      return comps;
    });
    expect(parts, '一長筆應是連續的一條線').toBe(1);
    expect(await scrollState(), '畫第一筆時頁面與視窗都不能被捲動').toEqual(before);
    // 3) 旋轉（改變視窗大小）：已畫的筆跡保留
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(canvas).toBeVisible();
    expect(await inkOf()).toBe(ink);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await inkOf()).toBe(ink);
    // 4) 清除重簽 → 又變成不能確認
    await page.getByRole('button', { name: '清除重簽' }).click();
    await expect(confirm).toBeDisabled();
    expect(await inkOf()).toBe(0);
    // 5) 再畫一筆並確認
    const box2 = (await canvas.boundingBox())!;
    const before2 = await scrollState();
    await touch('touchStart', box2.x + box2.width * 0.15, box2.y + box2.height * 0.5);
    for (let i = 1; i <= 30; i++) await touch('touchMove', box2.x + box2.width * (0.15 + i * 0.025), box2.y + box2.height * (0.5 + (i % 2 ? 0.2 : -0.2)));
    await touch('touchEnd');
    await expect(confirm).toBeEnabled();
    const after = await scrollState();
    expect(after, '畫第二筆時頁面與視窗都不能被捲動').toEqual(before2);
    await confirm.click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    const img = page.locator('.signature-input img').locator('visible=true').first();
    await expect(img).toBeVisible();
    const info = await img.evaluate(async (i: HTMLImageElement) => {
      await i.decode();
      const c = document.createElement('canvas');
      c.width = i.naturalWidth;
      c.height = i.naturalHeight;
      const x = c.getContext('2d')!;
      x.drawImage(i, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let k = 0; k < d.length; k += 4) if (d[k] < 128) n++;
      return { w: i.naturalWidth, h: i.naturalHeight, ink: n };
    });
    expect(info.w).toBe(800);
    expect(info.h).toBe(260);
    expect(info.ink).toBeGreaterThan(1000);
    // 送出
    await expect(page.getByTestId('sign-submit').locator('visible=true')).toBeEnabled();
    await page.getByTestId('sign-submit').locator('visible=true').click();
    await expect(page.getByTestId('sign-done').locator('visible=true')).toBeVisible();
    expect(real(errors)).toEqual([]);
    testInfo.annotations.push({ type: 'pointercancel 次數', description: String(await page.evaluate(() => (window as any).__cancels).catch(() => 'n/a')) });
  } finally {
    await ctx.close();
  }
  const o = (await callApi(ga, 'GET', `handovers/${S.order.id}`)).body.data;
  expect(o.out_signed_at).toBeTruthy();
  expect(String(o.out_signature || '').startsWith('data:image/png;base64,')).toBe(true);
});

test('店長交接單列印：含雙方簽名圖與簽名時間、設備清單與點收結果', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '列印版面與視窗大小無關，桌機專案跑一次');
  test.setTimeout(180_000);
  const o = (await callApi(ga, 'GET', `handovers/${S.order.id}`)).body.data;
  expect(o.out_signed_at && o.in_signed_at).toBeTruthy();
  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await page.addInitScript(stubPrint);
    await openHandover(page, o.handover_no);
    const btn = page.getByTestId('handover-print').locator('visible=true').first();
    await expect(btn).toBeVisible();
    await btn.click();
    await expect.poll(() => page.evaluate(() => (window as any).__printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    const sheet = page.getByTestId('handover-print-sheet');
    await expect(sheet).toBeVisible();
    await expect(page.locator('[data-testid="ga-shell"]:visible')).toHaveCount(0);
    await expect(page.getByTestId('handover-print-row')).toHaveCount(o.items.length);
    await expect(sheet.locator('img')).toHaveCount(2);
    await expect(sheet).toContainText('GAPS 舊店長');
    await expect(sheet).toContainText('GAPS 新店長');
    for (const img of await sheet.locator('img').all()) expect(await img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    const buf = await savePdf(page, 'handover-sheet');
    expect(pageCount(buf)).toBeGreaterThanOrEqual(2);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('人員設備交接單列印（既有版面）：資訊、設備清單與簽名欄', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '列印版面與視窗大小無關，桌機專案跑一次');
  test.setTimeout(180_000);
  const code = `PS${Math.floor(1000 + Math.random() * 8999)}`;
  const e = await db().from('store_employees').insert({ store_id: sid.VW001, employee_code: code, employee_name: m7Name('PS 離職者'), position: '行政', employment_type: 'full_time', is_active: true, start_date: '2026-01-01' }).select('*').single();
  expect(e.error, JSON.stringify(e.error)).toBeNull();
  S.emp = e.data;
  const loc = await seedLocation(null, 'PS-HQ');
  const eqRows = [1, 2, 3, 4, 5, 6].map((n) => ({ store_id: null, inventory_location_id: loc.id, custodian_employee_id: S.emp.id, part_id: eqPart.id, name: m7Name(`PS 總部設備${n}`), brand: 'PS', model: `M${n}`, serial_number: `SNC${n}`, asset_code: m7Code(`PC${n}`) }));
  const ins = await db().from('ga_equipment').insert(eqRows);
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  const r = await callApi(ga, 'POST', 'custody-handovers', { employee_id: S.emp.id, reason_kind: 'RESIGNATION', note: m7Name('PS 離職交接') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  S.custody = r.body.data;
  expect((await callApi(ga, 'POST', `custody-handovers/${S.custody.id}/sign`, { method: 'ELECTRONIC', signature: sigPng() })).status).toBe(200);
  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await page.addInitScript(stubPrint);
    await nav(page, '人員設備交接單');
    await page.getByTestId('custody-search').locator('visible=true').first().fill(code);
    await page.getByTestId('custody-row-open').locator('visible=true').first().click();
    await expect(dialog(page).getByTestId('custody-detail')).toBeVisible();
    await dialog(page).getByTestId('custody-print').click();
    await expect.poll(() => page.evaluate(() => (window as any).__printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    const out = page.getByTestId('custody-print-output');
    await expect(out).toBeVisible();
    await expect(page.locator('dialog[open]')).toBeHidden(); // 列印時對話框本身隱藏，只印列印版
    await expect(out.locator('img')).toHaveCount(1);
    await expect(out).toContainText('人員設備交接單');
    const buf = await savePdf(page, 'custody-sheet');
    expect(pageCount(buf)).toBeGreaterThanOrEqual(1);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
