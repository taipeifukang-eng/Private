'use strict';
// 總務版手冊截圖 第 1 段：期初建檔（預檢錯誤 → 正確匯入）→ 建檔確認 → 財產目錄 → 貼標。
// 必須從乾淨的示範底稿開始（node scripts/seed-ga-stocktake-demo-dev.cjs；已匯入過要先 --rollback 再重建）。
const path = require('node:path');
const L = require('./lib.cjs');
const GOOD = path.join(L.OUT, 'ga', '期初建檔示範資料.xlsx');
const BAD = process.env.DEMO_BAD_XLSX;
const S = 'ga/shots';

module.exports = async function stage1(shared = {}) {
  const { browser, page, errors } = await L.openAs('ga', { browser: shared.browser });
  await L.enterGa(page);
  await L.nav(page, '期初建檔');
  let s = L.sh(page);
  await L.shot(page, `${S}/01-opening-page.png`, [{ sel: page.getByTestId('download-template').locator('visible=true').first(), n: 1 }, { sel: s.getByRole('button', { name: '選擇 Excel 檔' }), n: 2 }]);

  // 預檢有錯的版本
  await s.getByTestId('import-file').setInputFiles(BAD);
  await s.getByTestId('import-preview').waitFor({ timeout: 40000 });
  await L.shot(page, `${S}/03-precheck-errors.png`, [{ sel: s.getByTestId('import-summary').locator('.bad'), n: 1 }, { sel: s.getByTestId('commit-import'), n: 2 }]);
  await s.getByText('只看有問題的列').click();
  await s.locator('tr[data-ok="0"]').first().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 360));
  await L.shot(page, `${S}/03b-precheck-error-rows.png`, [{ sel: s.locator('tr[data-ok="0"]').nth(0), n: 1 }, { sel: s.locator('tr[data-ok="0"]').nth(1), n: 2 }, { sel: s.locator('tr[data-ok="0"]').nth(2), n: 3 }]);

  // 正確的檔
  await s.getByTestId('import-file').setInputFiles(GOOD);
  await page.waitForFunction(() => document.querySelector('[data-testid="error-count"]')?.textContent?.trim() === '0', null, { timeout: 40000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await L.shot(page, `${S}/04-precheck-ok.png`, [{ sel: s.getByTestId('import-summary'), n: 1 }, { sel: s.getByTestId('skipped-examples'), n: 2 }, { sel: s.getByTestId('commit-import'), n: 3 }]);
  await s.getByTestId('commit-import').click();
  await s.getByTestId('import-done').waitFor({ timeout: 90000 });
  await L.shot(page, `${S}/05-import-done.png`, [{ sel: s.getByTestId('done-summary'), n: 1 }, { sel: s.getByTestId('go-confirm'), n: 2 }]);

  // 建檔確認
  await s.getByTestId('go-confirm').click();
  s = L.sh(page);
  await s.getByTestId('confirm-row').first().waitFor({ timeout: 30000 });
  await L.shot(page, `${S}/06-confirm-list.png`, [{ sel: s.getByTestId('batch-note'), n: 1 }, { sel: s.getByTestId('confirm-summary'), n: 2 }, { sel: s.getByTestId('confirm-row').first(), n: 3 }]);
  await page.getByLabel('全選本頁').locator('visible=true').check();
  await L.shot(page, `${S}/07-confirm-selected.png`, [{ sel: page.getByLabel('全選本頁').locator('visible=true'), n: 1 }, { sel: page.getByTestId('confirm-open').locator('visible=true'), n: 2 }]);
  await page.getByTestId('confirm-open').locator('visible=true').click();
  await L.dialog(page).waitFor();
  await L.shot(page, `${S}/08-confirm-dialog.png`, [{ sel: L.dialog(page).getByTestId('confirm-ok'), n: 1 }]);
  await L.dialog(page).getByTestId('confirm-ok').click();
  await page.getByTestId('confirm-result').locator('visible=true').waitFor({ timeout: 40000 });
  await L.shot(page, `${S}/09-confirm-done.png`, [{ sel: page.getByTestId('confirm-result').locator('visible=true'), n: 1 }]);

  // 財產目錄
  await L.nav(page, '財產目錄');
  s = L.sh(page);
  await s.getByTestId('catalog-row').first().waitFor({ timeout: 30000 });
  await s.getByLabel('門市').selectOption({ label: /示範中山店|DEMO1/ }).catch(async () => { console.log('門市下拉選項：', await s.getByLabel('門市').locator('option').allTextContents()); });
  await L.settle(page);
  await L.shot(page, `${S}/10-catalog.png`, [{ sel: s.getByTestId('catalog-search'), n: 1 }, { sel: s.getByLabel('財產類別'), n: 2 }, { sel: s.getByTestId('catalog-total'), n: 3 }, { sel: page.getByTestId('catalog-export').locator('visible=true').first(), n: 4 }]);
  await s.getByTestId('catalog-row').first().click();
  await L.settle(page);
  await L.shot(page, `${S}/11-catalog-detail.png`, [{ sel: page.getByTestId('catalog-detail').locator('visible=true').first(), n: 1 }]);
  console.log('stage1 errors', errors);
  if (!shared.browser) await browser.close();
  return { errors };
};
if (require.main === module) module.exports().catch((e) => { console.error(e); process.exit(1); });
