import fs from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Code, m7Name, seedEquipment, seedPartWithCategory, stores } from '../support/m7m8-fixtures';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { fakeCameraArgs, writeQrY4m } from '../support/fake-camera';

// 手機相機掃 QR 盤點（手機 390 為主；桌機 1440 同樣跑一次）：
//  Chromium 假相機（--use-file-for-fake-video-capture）餵一段內含設備 QR 的影像：
//   (a) 沒有 BarcodeDetector（iOS Safari、多數桌機）→ 走 jsQR 解碼，掃到後帶出該設備的標記視窗；
//   (b) 有 BarcodeDetector（Android Chrome）→ 走內建辨識（用假的 BarcodeDetector 回傳指定內容）；
//   (c) 掃到不是本系統的 QR、別的門市（清冊外）的設備 → 有明確提示；
//   (d) 相機權限被拒絕／沒有相機／不是 https → 顯示原因並提示改用輸入設備卡號；
//   (e) 關閉掃描視窗後相機串流一定停止（鏡頭燈熄滅）。
// 測試資料名稱帶 [自動測試]M7M8 標記；臨時角色 m7m8_test_gaj_* 不與角色矩陣撞名。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

let ga: Persona;
let sm: Persona;
let sid: Record<string, string> = {};
const S = { plan: null as any, unit: null as any, eq: {} as Record<string, any>, planName: '', camFile: '' };
const db = () => adminDb();

// 假相機影像固定一份（QR 內容：設備 A 的永久網址），整個檔案共用同一個瀏覽器啟動參數。
const camFile = writeQrY4m('placeholder', 'seed');
test.use({ launchOptions: { args: fakeCameraArgs(camFile) } });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersona('qr_ga', ['general_affairs.service_center.access', 'general_affairs.stocktake.manage', 'general_affairs.stocktake.view', 'general_affairs.equipment.view'], { fullName: 'GAQR 總務' });
  sm = await mkPersona('qr_sm', ['general_affairs.service_center.access', 'general_affairs.stocktake.count'], { storeCode: 'VW001', fullName: 'GAQR 店長' });
  // 第二批：設備分類已退役，設備卡由品號（品類 MONI 螢幕）建立
  const eqPart = await seedPartWithCategory('MONI', 'GQ-P');
  for (const k of ['A', 'B']) S.eq[k] = await seedEquipment('VW001', { partId: eqPart.id }, `GQ-${k}`, { asset_code: m7Code(`Q${k}`) });
  S.eq.E = await seedEquipment('VW002', { partId: eqPart.id }, 'GQ-E', { asset_code: m7Code('QE') });
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  S.planName = m7Name('GQ 掃碼盤點');
  const r = await callApi(ga, 'POST', 'stocktakes', { name: S.planName, stocktake_type: 'FULL', base_date: today, scopes: [{ kind: 'STORE', id: sid.VW001 }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  S.plan = r.body.data;
  S.unit = (await callApi(ga, 'GET', `stocktakes/${S.plan.id}`)).body.data.units[0];
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga, sm].filter(Boolean)), '清除測試帳號').toEqual([]);
});

/** 開啟店長的「掃描初盤」並進入單位，回傳外殼。 */
async function openCount(page: Page) {
  await openGaCenter(page);
  await openGaSide(page);
  const aside = shell(page).locator('aside');
  const btn = aside.getByRole('button', { name: '掃描初盤', exact: true }).locator('visible=true').first();
  if (!(await btn.isVisible())) for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
  await aside.getByRole('button', { name: '掃描初盤', exact: true }).locator('visible=true').first().click();
  const sh = page.locator('[data-testid="ga-shell"]:visible').first();
  await sh.getByTestId('count-unit').locator('visible=true').filter({ hasText: S.planName }).getByTestId('count-open').click();
  await expect(sh.getByTestId('count-camera')).toBeVisible();
  return sh;
}
/** 記錄所有 getUserMedia 取得的串流，之後可檢查是否全部停止。 */
const trackStreams = `(() => {
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;
  const orig = md.getUserMedia.bind(md);
  window.__streams = [];
  md.getUserMedia = async (c) => { const s = await orig(c); window.__streams.push(s); return s; };
})();`;
const liveTracks = (page: Page) => page.evaluate(() => ((window as any).__streams || []).flatMap((s: MediaStream) => s.getTracks()).filter((t: MediaStreamTrack) => t.readyState === 'live').length);
const streamCount = (page: Page) => page.evaluate(() => ((window as any).__streams || []).length);

test('(a) 沒有 BarcodeDetector：改用 jsQR 解碼，掃到設備 QR 後帶出標記視窗，關閉後相機停止', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  // 假相機影像：設備 A 的永久網址（與標籤上的 QR 內容同格式）
  const token = S.eq.A.qr_token as string | null;
  const content = token ? `http://localhost:3002/general-affairs/assets/scan/${token}` : S.eq.A.asset_code;
  fs.copyFileSync(writeQrY4m(content, 'a'), camFile);
  const { ctx, page, errors } = await pageForUser(browser, sm.state, testInfo);
  try {
    await page.addInitScript(`delete window.BarcodeDetector; ${trackStreams}`);
    const sh = await openCount(page);
    await sh.getByTestId('count-camera').click();
    const video = dialog(page).getByTestId('scanner-video');
    await expect(video).toBeVisible();
    await expect(video).toHaveAttribute('data-engine', 'jsqr', { timeout: 15_000 });
    // 掃到後掃描視窗關閉、帶出設備 A 的標記視窗
    await expect(dialog(page).getByRole('heading', { name: S.eq.A.name })).toBeVisible({ timeout: 20_000 });
    await expect(dialog(page).getByTestId('mark-present')).toBeVisible();
    expect(await streamCount(page)).toBeGreaterThanOrEqual(1);
    await expect.poll(() => liveTracks(page), { message: '掃到後相機串流應停止' }).toBe(0);
    expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('(b) 有 BarcodeDetector：走內建辨識；掃到別的門市設備→清冊外盤盈；掃到無關 QR→明確提示', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const { ctx, page, errors } = await pageForUser(browser, sm.state, testInfo);
  try {
    // 假的 BarcodeDetector：每次 detect 回傳 window.__qr（由測試指定）
    await page.addInitScript(`
      ${trackStreams}
      window.__qr = '';
      window.BarcodeDetector = class { static async getSupportedFormats() { return ['qr_code']; } constructor(o) { this.o = o; } async detect() { return window.__qr ? [{ rawValue: window.__qr, format: 'qr_code' }] : []; } };
    `);
    const sh = await openCount(page);
    // 1) 本單位設備 B
    await page.evaluate((v) => { (window as any).__qr = v; }, S.eq.B.asset_code);
    await sh.getByTestId('count-camera').click();
    await expect(dialog(page).getByTestId('scanner-video')).toHaveAttribute('data-engine', 'native', { timeout: 15_000 });
    await expect(dialog(page).getByRole('heading', { name: S.eq.B.name })).toBeVisible({ timeout: 15_000 });
    await dialog(page).getByTestId('mark-absent').click();
    await dialog(page).getByTestId('mark-note').fill('GAQR 掃到後標不在');
    await dialog(page).getByTestId('mark-save').click();
    await expect(sh.getByTestId('count-notice')).toContainText('已記錄');
    // 2) 別的門市設備 E：不在這份清冊 → 詢問是否記為盤盈
    await page.evaluate((v) => { (window as any).__qr = v; }, S.eq.E.asset_code);
    await sh.getByTestId('count-camera').click();
    await expect(dialog(page).getByTestId('surplus-save')).toBeVisible({ timeout: 15_000 });
    await expect(dialog(page)).toContainText(S.eq.E.name);
    await page.keyboard.press('Escape');
    // 3) 無關的 QR（例如別人的網址）→ 帶著掃到的內容提示找不到
    await page.evaluate(() => { (window as any).__qr = 'https://example.com/not-ours?x=1'; });
    await sh.getByTestId('count-camera').click();
    await expect(sh.getByTestId('count-error')).toContainText('https://example.com/not-ours', { timeout: 15_000 });
    await expect(sh.getByTestId('count-error')).toContainText('找不到');
    await expect.poll(() => liveTracks(page), { message: '三次掃描後相機都應已停止' }).toBe(0);
    expect(await streamCount(page)).toBe(3);
    expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
  } finally {
    await ctx.close();
  }
  // B 的結果確實寫入
  const list = (await callApi(sm, 'GET', `stocktakes/${S.plan.id}/items?unitId=${S.unit.id}`)).body.data as any[];
  expect(list.find((i) => i.equipment_id === S.eq.B.id && i.item_kind !== 'SURPLUS').count_result).toBe('ABSENT');
});

test('(c) 手動關閉視窗：相機停止且不再繼續辨識', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { ctx, page } = await pageForUser(browser, sm.state, testInfo);
  try {
    await page.addInitScript(`
      ${trackStreams}
      window.__detects = 0;
      window.BarcodeDetector = class { static async getSupportedFormats() { return ['qr_code']; } async detect() { window.__detects++; return []; } };
    `);
    const sh = await openCount(page);
    await sh.getByTestId('count-camera').click();
    await expect(dialog(page).getByTestId('scanner-video')).toHaveAttribute('data-engine', 'native', { timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => (window as any).__detects), { timeout: 10_000 }).toBeGreaterThan(2);
    await dialog(page).getByTestId('scanner-close').click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect.poll(() => liveTracks(page), { message: '關閉視窗後相機應停止' }).toBe(0);
    // 關閉後不應再繼續呼叫辨識
    const n = await page.evaluate(() => (window as any).__detects);
    await page.waitForTimeout(900);
    expect(await page.evaluate(() => (window as any).__detects)).toBe(n);
  } finally {
    await ctx.close();
  }
});

for (const c of [
  { name: '權限被拒絕', script: `navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };`, text: '權限被拒絕' },
  { name: '沒有相機', script: `navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('none', 'NotFoundError'); };`, text: '找不到相機' },
  { name: '相機被占用', script: `navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('busy', 'NotReadableError'); };`, text: '占用' },
  { name: '不是 https（沒有 mediaDevices）', script: `Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true }); Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });`, text: 'https' },
  { name: '瀏覽器不支援', script: `Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });`, text: '不支援相機掃描' },
]) {
  test(`(d) 相機不可用：${c.name} → 顯示原因並可改用輸入設備卡號`, async ({ browser }, testInfo) => {
    const { ctx, page } = await pageForUser(browser, sm.state, testInfo);
    try {
      await page.addInitScript(c.script);
      const sh = await openCount(page);
      await sh.getByTestId('count-camera').click();
      await expect(dialog(page).getByTestId('scanner-error')).toContainText(c.text);
      await dialog(page).getByTestId('scanner-close').click();
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      // 手動輸入設備卡號仍可用
      await sh.getByTestId('count-code').fill(S.eq.A.asset_code);
      await sh.getByTestId('count-lookup').click();
      await expect(dialog(page).getByRole('heading', { name: S.eq.A.name })).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
}
