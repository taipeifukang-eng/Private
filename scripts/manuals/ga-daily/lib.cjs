'use strict';
// 手冊截圖共用工具：登入（API）→ 開頁 → 進總務服務中心 → 側欄導覽 → 標註截圖。只連本機測試站（預設 http://localhost:3002，連 DEV 資料）。
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', '..', '..');
const { chromium, request } = require(path.join(root, 'node_modules', '@playwright/test'));
const BASE = process.env.MANUAL_BASE_URL || 'http://localhost:3002';
const CRED = path.join(root, '.tmp-check', 'ga-daily-accounts.json');
const OUT = process.env.MANUAL_OUT ? path.resolve(process.env.MANUAL_OUT) : path.join(root, 'docs', 'vue-workspace', 'manuals', 'ga-daily'); // MANUAL_OUT：只想試拍、不覆蓋手冊資料夾時指到別處
const DESKTOP = { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 };
const MOBILE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

const accounts = () => JSON.parse(fs.readFileSync(CRED, 'utf8')).accounts;

async function storageFor(key) {
  const a = accounts()[key];
  const ctx = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE } });
  const res = await ctx.post('/api/workspace/login', { data: { email: a.email, password: a.password } });
  if (!res.ok()) throw new Error(`帳號 ${key} 登入失敗（HTTP ${res.status()}）`);
  const state = await ctx.storageState();
  await ctx.dispose();
  return state;
}

/** 開瀏覽器 context：role = ga / sm / sm2 / hr；mobile = true 用 390×844。回傳 { browser, ctx, page, errors, api }。 */
async function openAs(role, { mobile = false, browser, launchArgs = [] } = {}) {
  const b = browser || (await chromium.launch({ args: launchArgs }));
  const state = await storageFor(role);
  const ctx = await b.newContext({ baseURL: BASE, storageState: state, serviceWorkers: 'block', locale: 'zh-TW', timezoneId: 'Asia/Taipei', ...(mobile ? MOBILE : DESKTOP),
    extraHTTPHeaders: { Origin: BASE }, permissions: mobile ? ['camera'] : [] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return { browser: b, ctx, page, errors };
}

async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete), null, { timeout: 8000 }).catch(() => {});
  // 清單、表單還在「載入中…」就先不拍（拍到空白表格是這類手冊最常見的毛病）
  await page.waitForFunction(() => !/載入中/.test(document.body.innerText), null, { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(350);
}

const shell = (page) => page.locator('[data-testid="ga-shell"]:visible').first();

async function enterGa(page) {
  await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
  await page.waitForSelector('.menu-toggle');
  await page.click('.menu-toggle');
  await page.locator('.workspace-menu button.catalog-item[title="服務中心首頁"]').click();
  await shell(page).waitFor();
  await settle(page);
}

async function openSide(page) {
  const bar = shell(page).getByRole('button', { name: '總務選單', exact: true });
  if ((await bar.isVisible().catch(() => false)) && (await bar.getAttribute('aria-expanded')) !== 'true') await bar.click();
}

/** 側欄切換頁面（必要時展開收合的群組）。 */
async function nav(page, label) {
  await openSide(page);
  const aside = shell(page).locator('aside');
  const btn = () => aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first();
  // 一次展開一個收合的群組，找到目標就停（全部展開再點會因為重複切換而關掉）
  if (!(await btn().isVisible().catch(() => false))) {
    for (const g of await aside.locator('button[aria-expanded="false"]').all()) {
      await g.click().catch(() => undefined);
      if (await btn().isVisible().catch(() => false)) break;
    }
  }
  await btn().click();
  await settle(page);
}

const sh = (page) => page.locator('[data-testid="ga-shell"]:visible').first();
const dialog = (page) => page.locator('dialog[open]');

/**
 * 在畫面上疊「紅框＋編號」再截圖，截完還原。marks = [{ sel: Locator | string, n: 1, pad: 4 }]；
 * opts.full 整頁；opts.clip 指定區域；opts.hide = [selector] 暫時隱藏（例如個資）。
 */
async function shot(page, file, marks = [], opts = {}) {
  const abs = path.isAbsolute(file) ? file : path.join(OUT, file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  await settle(page);
  // 示範資料名稱都帶 GAP1M- 前綴（清資料用），拍照時把畫面上的前綴暫時拿掉，手冊看起來才自然；拍完還原
  await page.evaluate(() => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    window.__gapStripped = []; window.__gapInputs = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) if (/GAP1M/.test(n.nodeValue)) { window.__gapStripped.push([n, n.nodeValue]); n.nodeValue = n.nodeValue.replace(/GAP1M-/g, '').replace(/GAP1M01/g, 'SD01'); }
    window.__gapPh = [];
    document.querySelectorAll('input,textarea').forEach((el) => { if (/GAP1M/.test(el.placeholder || '')) { window.__gapPh.push([el, el.placeholder]); el.placeholder = el.placeholder.replace(/GAP1M-/g, '').replace(/GAP1M01/g, 'SD01'); } });
    document.querySelectorAll('input,textarea').forEach((el) => { if (typeof el.value === 'string' && /GAP1M/.test(el.value)) { window.__gapInputs.push([el, el.value]); el.value = el.value.replace(/GAP1M-/g, '').replace(/GAP1M01/g, 'SD01'); } });
  });
  const boxes = [];
  for (const m of marks) {
    const loc = typeof m.sel === 'string' ? page.locator(m.sel).locator('visible=true').first() : m.sel;
    const box = await loc.boundingBox().catch(() => null);
    if (!box) { console.log(`  [標註略過] ${file} 第 ${m.n} 項找不到：${m.sel}`); continue; }
    boxes.push({ ...box, n: m.n, pad: m.pad ?? 4, label: m.label || '' });
  }
  const hidden = [];
  for (const h of opts.hide || []) hidden.push(await page.evaluate((s) => { const els = Array.from(document.querySelectorAll(s)); els.forEach((e) => { e.dataset.prevVis = e.style.visibility; e.style.visibility = 'hidden'; }); return els.length; }, h));
  if (boxes.length) {
    await page.evaluate((bs) => {
      // 彈窗（dialog）在最上層，標註要放進彈窗裡才看得到；一律用視窗座標（fixed）
      const dlgs = Array.from(document.querySelectorAll('dialog[open]'));
      const host = dlgs[dlgs.length - 1] || document.body;
      const layer = document.createElement('div');
      layer.id = '__manual_marks';
      layer.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:none';
      for (const b of bs) {
        const r = document.createElement('div');
        r.style.cssText = `position:fixed;left:${b.x - b.pad}px;top:${b.y - b.pad}px;width:${b.width + b.pad * 2}px;height:${b.height + b.pad * 2}px;border:3px solid #e11d48;border-radius:6px;box-shadow:0 0 0 2px rgba(255,255,255,.85)`;
        const tag = document.createElement('div');
        tag.textContent = String(b.n);
        const left = Math.max(2, b.x - b.pad - 14);
        const top = Math.max(2, b.y - b.pad - 14);
        tag.style.cssText = `position:fixed;left:${left}px;top:${top}px;min-width:26px;height:26px;border-radius:13px;background:#e11d48;color:#fff;font:700 15px/26px system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.4)`;
        layer.appendChild(r); layer.appendChild(tag);
      }
      host.appendChild(layer);
    }, boxes);
  }
  await page.screenshot({ path: abs, fullPage: !!opts.full, ...(opts.clip ? { clip: opts.clip } : {}) });
  await page.evaluate(() => { (window.__gapStripped || []).forEach(([n, v]) => { n.nodeValue = v; }); (window.__gapInputs || []).forEach(([e, v]) => { e.value = v; }); (window.__gapPh || []).forEach(([e, v]) => { e.placeholder = v; }); window.__gapStripped = []; window.__gapInputs = []; document.querySelectorAll('#__manual_marks').forEach((e) => e.remove()); document.querySelectorAll('[data-prev-vis]').forEach((e) => { e.style.visibility = e.dataset.prevVis; delete e.dataset.prevVis; }); }).catch(() => {});
  console.log(`  截圖 ${path.relative(OUT, abs)}${boxes.length ? `（標註 ${boxes.length}）` : ''}`);
  return abs;
}

/** DEV 資料庫（service role，經環境守衛，只連 DEV）：只給截圖腳本查設備代碼與等候條件用。 */
function db() {
  const { assertDevEnvironment } = require(path.join(root, 'tests', 'support', 'env-guard.cjs'));
  const { createClient } = require(path.join(root, 'node_modules', '@supabase', 'supabase-js'));
  const { env } = assertDevEnvironment({ root });
  if (!new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.startsWith('mjpd')) throw new Error('不是 DEV');
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}
/** 示範門市的設備（依名稱找）。 */
async function demoEquipment() {
  const d = db();
  const st = (await d.from('stores').select('id').eq('store_code', 'DEMO1').single()).data;
  const eq = (await d.from('ga_equipment').select('id,name,asset_code,property_no,qr_token,status,use_department_id,custodian_employee_id,store_id').eq('store_id', st.id).is('deleted_at', null)).data || [];
  return { store: st, byName: (n) => eq.filter((e) => e.name === n), all: eq };
}
/** 用 A4 大小預覽列印版面（stub window.print；列印媒體）。回傳還原函式。 */
async function printPreview(page, landscape) {
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  const prev = page.viewportSize();
  await page.setViewportSize(landscape ? { width: 1123, height: 794 } : { width: 794, height: 1123 });
  await page.emulateMedia({ media: 'print' });
  return async () => { await page.emulateMedia({ media: 'screen' }); await page.setViewportSize(prev); await page.evaluate(() => window.dispatchEvent(new Event('afterprint'))); };
}

module.exports = { db, demoEquipment, printPreview, BASE, OUT, root, accounts, openAs, enterGa, nav, openSide, settle, shell, sh, dialog, shot, chromium, request };
