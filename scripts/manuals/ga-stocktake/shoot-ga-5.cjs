'use strict';
// 第 5 段：貼標（QR 標籤列印、上線貼標進度）與「填寫範本」畫面圖。前置：第 1 段已完成。
const path = require('node:path');
const XLSX = require('xlsx');
const L = require('./lib.cjs');
const G = 'ga/shots';

/** 把示範資料 xlsx 的「填寫」分頁畫成 Excel 樣子的圖（標出範例列與從第 4 列起填資料）。 */
async function shotSheet(browser) {
  const wb = XLSX.read(require('node:fs').readFileSync(path.join(L.OUT, 'ga', '期初建檔示範資料.xlsx')));
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['填寫'], { header: 1, defval: '' });
  const cols = [0, 1, 2, 3, 4, 5, 7, 8, 10, 13, 14, 15, 16, 17, 18, 19];
  const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const serial = (v, c) => (c === 7 && typeof v === 'number' ? new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10) : v);
  const letter = (i) => String.fromCharCode(65 + i);
  const body = rows.slice(0, 9).map((r, ri) => `<tr class="${ri === 0 ? 'h' : ri < 3 ? 'ex' : ''}"><td class="rn">${ri + 1}</td>${cols.map((c) => `<td>${esc(serial(r[c], c))}</td>`).join('')}</tr>`).join('');
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 560 } });
  const p = await ctx.newPage();
  await p.setContent(`<style>body{font:14px "Microsoft JhengHei","Noto Sans TC",sans-serif;margin:0;background:#fff}
  .bar{background:#217346;color:#fff;padding:8px 16px;font-weight:700}.tab{padding:6px 16px;background:#f3f3f3;border-bottom:1px solid #ccc;font-size:13px}.tab b{background:#fff;border:1px solid #bbb;border-bottom:none;padding:4px 14px;color:#c0392b}
  table{border-collapse:collapse;margin:10px 16px}td,th{border:1px solid #d0d0d0;padding:5px 10px;white-space:nowrap;max-width:230px;overflow:hidden;text-overflow:ellipsis}.rn{background:#f0f0f0;color:#666;text-align:center;font-weight:700}
  tr.h td{background:#c0392b;color:#fff;font-weight:700}tr.ex td{background:#fdf2d9;color:#7a5b00}.note{margin:4px 16px;color:#444}.note b{color:#c0392b}</style>
  <div class="bar">期初建檔示範資料.xlsx</div><div class="tab">分頁：說明 ／ <b>填寫</b> ／ 代碼對照</div>
  <table>${body}</table><p class="note"><b>第 2～3 列</b>是範例列（名稱開頭有「【範例】」，匯入時自動略過）；<b>第 4 列起</b>填你的資料，一列一款設備，數量大於 1 就是同款多件。</p>`);
  await p.screenshot({ path: path.join(L.OUT, G, '02-template-sheet.png') });
  await ctx.close();
  console.log('  截圖 ga/shots/02-template-sheet.png');
}

module.exports = async function stage5(shared = {}) {
  const ga = await L.openAs('ga', { browser: shared.browser });
  const page = ga.page;
  await shotSheet(ga.browser);
  await L.enterGa(page);
  // QR 標籤列印：依門市挑「示範中山店」
  await L.nav(page, 'QR 標籤列印');
  let s = L.sh(page);
  const picker = s.getByRole('combobox').first();
  await picker.click();
  await picker.fill('DEMO1');
  await s.getByRole('option').first().getByRole('button').click();
  await L.settle(page);
  await L.shot(page, `${G}/12-labels.png`, [{ sel: picker, n: 1 }, { sel: s.getByTestId('label-groups'), n: 2 }, { sel: page.getByTestId('label-print').locator('visible=true').first(), n: 3 }]);
  // 上線貼標進度
  await L.nav(page, '上線貼標進度');
  s = L.sh(page);
  await s.getByTestId('progress-summary').waitFor();
  await L.shot(page, `${G}/13-onboarding-progress.png`, [{ sel: s.getByTestId('progress-summary'), n: 1 }]);
  console.log('stage5 errors', ga.errors);
  if (!shared.browser) await ga.browser.close();
  return { errors: ga.errors };
};
if (require.main === module) module.exports().catch((e) => { console.error(e); process.exit(1); });
