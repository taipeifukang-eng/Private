'use strict';
// 第 3 段：總務複盤與送審 → 人資主管核准與匯出差異報告 → 總務看盤虧報廢草稿與盤盈補建卡待辦。
// 前置：第 2 段已完成（店長已回報完成）。人資主管截圖放 hr/shots，總務放 ga/shots。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const L = require('./lib.cjs');
const G = 'ga/shots';
const H = 'hr/shots';
const PLAN_NAME = '2026 年末設備盤點（示範中山店）';
const open = async (page, label, name) => {
  await L.nav(page, label);
  await L.sh(page).getByTestId('stocktake-row').filter({ hasText: name }).getByTestId('stocktake-open').click();
  await page.getByTestId('stocktake-detail-status').locator('visible=true').waitFor({ timeout: 30000 });
  await L.settle(page);
};

/** 把匯出的 xlsx 讀回，畫成像 Excel 的表格頁面再截圖（手冊上讓人知道檔案長怎樣）。 */
async function shotXlsx(browser, file, sheetNames, outPng) {
  const wb = XLSX.read(fs.readFileSync(file));
  const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const sheets = sheetNames.map((n) => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' });
    return `<h3>分頁：${esc(n)}</h3><table>${rows.slice(0, 14).map((r, i) => `<tr>${r.slice(0, 14).map((c) => `<${i === 0 ? 'th' : 'td'}>${esc(c)}</${i === 0 ? 'th' : 'td'}>`).join('')}</tr>`).join('')}</table>`;
  }).join('');
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 400 } });
  const p = await ctx.newPage();
  await p.setContent(`<style>body{font:14px "Microsoft JhengHei","Noto Sans TC",sans-serif;margin:20px;background:#fff}h3{margin:18px 0 6px;color:#217346}table{border-collapse:collapse;margin-bottom:8px}td,th{border:1px solid #c8c8c8;padding:4px 10px;white-space:nowrap}th{background:#e8f0e8}</style><div style="border:1px solid #bbb;padding:8px 16px"><b style="color:#217346">差異報告匯出檔（Excel 開啟的樣子）</b>${sheets}</div>`);
  await p.screenshot({ path: outPng, fullPage: true });
  await ctx.close();
  console.log('  截圖', path.relative(L.OUT, outPng));
}

module.exports = async function stage3(shared = {}) {
  const plan = (await L.db().from('ga_stocktake_plans').select('id,plan_no,status').like('name', '%示範中山店%').order('created_at', { ascending: false }).limit(1).single()).data;
  const errors = [];

  // ---------- 總務：結束初盤、進入複盤
  const ga = await L.openAs('ga', { browser: shared.browser });
  let page = ga.page;
  await L.enterGa(page);
  await open(page, '盤點計畫', PLAN_NAME);
  let s = L.sh(page);
  await L.shot(page, `${G}/25-detail-counting.png`, [{ sel: s.getByTestId('stocktake-unit').first(), n: 1 }, { sel: s.getByTestId('stocktake-summary'), n: 2 }]);
  await s.getByTestId('stocktake-act-start_recount').click();
  await L.dialog(page).getByTestId('stocktake-act-confirm').waitFor();
  await L.shot(page, `${G}/26-start-recount.png`, [{ sel: L.dialog(page).getByTestId('stocktake-act-confirm'), n: 1 }]);
  await L.dialog(page).getByTestId('stocktake-act-confirm').click();
  await page.getByTestId('stocktake-detail-status').locator('visible=true').filter({ hasText: '複盤' }).waitFor({ timeout: 30000 });
  await L.settle(page);
  // 複盤：只看有差異；對「不在」的外接硬碟做複盤確認
  s = L.sh(page);
  await s.getByTestId('stocktake-tag-MISSING').click();
  await L.settle(page);
  await page.getByText('載入中…').locator('visible=true').waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
  await s.getByTestId('stocktake-item').filter({ hasText: '外接硬碟' }).first().waitFor({ timeout: 30000 });
  await s.getByTestId('stocktake-item').filter({ hasText: '門市電腦' }).waitFor({ state: 'detached', timeout: 30000 });
  await L.shot(page, `${G}/27-recount-missing.png`, [{ sel: s.getByTestId('stocktake-summary'), n: 1 }, { sel: s.getByTestId('stocktake-item').first(), n: 2 }, { sel: s.getByTestId('stocktake-review').first(), n: 3 }]);
  await s.getByTestId('stocktake-review').first().click();
  await L.dialog(page).getByTestId('review-save').waitFor();
  await L.dialog(page).getByTestId('review-absent').click().catch(() => {});
  await L.dialog(page).getByTestId('review-note').fill('複盤再找一次，確定不在').catch(() => {});
  await L.shot(page, `${G}/28-review-dialog.png`, [{ sel: L.dialog(page).getByTestId('review-disposition'), n: 1 }, { sel: L.dialog(page).getByTestId('review-save'), n: 2 }]);
  await L.dialog(page).getByTestId('review-save').click();
  await L.settle(page);
  // 送審
  s = L.sh(page);
  await s.getByTestId('stocktake-tag-MISSING').click().catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0));
  await L.shot(page, `${G}/29-before-submit.png`, [{ sel: s.getByTestId('stocktake-act-submit'), n: 1 }]);
  await s.getByTestId('stocktake-act-submit').click();
  await L.dialog(page).getByTestId('stocktake-act-note').fill('複盤完成，請人資主管核准');
  await L.shot(page, `${G}/30-submit-dialog.png`, [{ sel: L.dialog(page).getByTestId('stocktake-act-note'), n: 1 }, { sel: L.dialog(page).getByTestId('stocktake-act-confirm'), n: 2 }]);
  await L.dialog(page).getByTestId('stocktake-act-confirm').click();
  await page.getByTestId('stocktake-detail-status').locator('visible=true').filter({ hasText: '待核准' }).waitFor({ timeout: 30000 });
  await L.settle(page);
  await L.shot(page, `${G}/31-submitted.png`, [{ sel: page.getByTestId('stocktake-detail-status').locator('visible=true'), n: 1 }]);
  errors.push(...ga.errors);

  // ---------- 人資主管：核准與匯出
  const hr = await L.openAs('hr', { browser: ga.browser });
  const hp = hr.page;
  await L.enterGa(hp);
  await L.nav(hp, '盤點計畫');
  let hs = L.sh(hp);
  await L.shot(hp, `${H}/01-plans-pending.png`, [{ sel: hs.getByTestId('stocktake-pending-note'), n: 1 }, { sel: hs.getByTestId('stocktake-row').filter({ hasText: PLAN_NAME }).getByTestId('stocktake-open'), n: 2 }]);
  await hs.getByTestId('stocktake-row').filter({ hasText: PLAN_NAME }).getByTestId('stocktake-open').click();
  await hp.getByTestId('stocktake-detail-status').locator('visible=true').waitFor();
  await L.settle(hp);
  await hp.getByText('載入中…').locator('visible=true').waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
  hs = L.sh(hp);
  await L.shot(hp, `${H}/02-report-summary.png`, [{ sel: hs.getByTestId('stocktake-summary'), n: 1 }, { sel: hs.getByTestId('stocktake-act-approve'), n: 2 }]);
  await hs.getByTestId('stocktake-tag-SURPLUS').click();
  await L.settle(hp);
  await hp.getByText('載入中…').locator('visible=true').waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
  await hs.getByTestId('stocktake-item').first().waitFor();
  await L.shot(hp, `${H}/03-report-surplus.png`, [{ sel: hs.getByTestId('stocktake-item').first(), n: 1 }]);
  await hs.getByTestId('stocktake-tag-MISMATCH').click();
  await L.settle(hp);
  await hp.getByText('載入中…').locator('visible=true').waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
  await hs.getByTestId('stocktake-item').first().waitFor();
  await L.shot(hp, `${H}/04-report-mismatch.png`, [{ sel: hs.getByTestId('stocktake-item').first(), n: 1 }]);
  await hp.evaluate(() => window.scrollTo(0, 0));
  await hs.getByTestId('stocktake-act-approve').click();
  await L.dialog(hp).getByTestId('stocktake-act-note').fill('同意核准，盤虧請總務依程序報廢');
  await L.shot(hp, `${H}/05-approve-dialog.png`, [{ sel: L.dialog(hp).getByTestId('stocktake-act-note'), n: 1 }, { sel: L.dialog(hp).getByTestId('stocktake-act-confirm'), n: 2 }]);
  await L.dialog(hp).getByTestId('stocktake-act-confirm').click();
  await hp.getByTestId('stocktake-detail-status').locator('visible=true').filter({ hasText: '已結案' }).waitFor({ timeout: 40000 });
  await L.settle(hp);
  hs = L.sh(hp);
  await hs.getByTestId('stocktake-tag-MISSING').click().catch(() => {});
  await L.settle(hp);
  await hp.getByText('載入中…').locator('visible=true').waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
  await hs.getByTestId('stocktake-item').first().waitFor().catch(() => {});
  await hp.evaluate(() => window.scrollTo(0, 0));
  await L.shot(hp, `${H}/06-approved.png`, [{ sel: hp.getByTestId('stocktake-detail-status').locator('visible=true'), n: 1 }, { sel: hs.getByTestId('stocktake-export'), n: 2 }]);
  // 匯出
  const dl = hp.waitForEvent('download', { timeout: 40000 });
  await hs.getByTestId('stocktake-export').click();
  const file = path.join(os.tmpdir(), `ga-demo-diff-${Date.now()}.xlsx`);
  await (await dl).saveAs(file);
  await shotXlsx(hr.browser, file, ['摘要', '差異明細'], path.join(L.OUT, H, '07-export-xlsx.png'));
  fs.copyFileSync(path.join(L.OUT, H, '07-export-xlsx.png'), path.join(L.OUT, G, '32-export-xlsx.png'));
  errors.push(...hr.errors);
  await hr.ctx.close();

  // ---------- 總務：盤虧的報廢單草稿、盤盈的補建卡待辦
  await page.reload({ waitUntil: 'networkidle' }).catch(() => {});
  page = ga.page;
  await L.enterGa(page);
  await open(page, '盤點計畫', PLAN_NAME).catch(async () => { await L.sh(page).getByRole('tab', { name: '已結案／取消' }).click(); await L.sh(page).getByTestId('stocktake-row').filter({ hasText: PLAN_NAME }).getByTestId('stocktake-open').click(); await L.settle(page); });
  s = L.sh(page);
  await s.getByTestId('stocktake-scrap-drafts').scrollIntoViewIfNeeded();
  await L.shot(page, `${G}/33-scrap-drafts.png`, [{ sel: s.getByTestId('stocktake-scrap-drafts'), n: 1 }, { sel: s.getByTestId('stocktake-scrap-open').first(), n: 2 }]);
  await s.getByTestId('stocktake-scrap-open').first().click();
  await L.settle(page);
  await L.shot(page, `${G}/34-scrap-detail.png`);
  await page.keyboard.press('Escape');
  await L.dialog(page).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  s = L.sh(page);
  await s.getByTestId('card-todos').scrollIntoViewIfNeeded();
  await L.shot(page, `${G}/35-card-todos.png`, [{ sel: s.getByTestId('card-todos'), n: 1 }, { sel: s.getByTestId('card-todo-build').first(), n: 2 }]);
  await s.getByTestId('card-todo-build').first().click();
  await L.settle(page);
  await L.shot(page, `${G}/36-card-todo-build.png`, [{ sel: page.getByTestId('single-todo-banner').locator('visible=true'), n: 1 }]);
  errors.push(...ga.errors);
  console.log('stage3 errors', errors);
  if (!shared.browser) await ga.browser.close();
  return { errors };
};
if (require.main === module) module.exports().catch((e) => { console.error(e); process.exit(1); });
