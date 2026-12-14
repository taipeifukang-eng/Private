'use strict';
// 總務日常作業手冊截圖 第 1 章：到期提醒（首頁三格、看板、批次標示、店長備註、未設年限、品類預設耐用年數、設備清冊年限欄）。
// 前置：node scripts/manuals/ga-daily/prepare.cjs（只連 DEV，資料帶 GAP1M- 標記）。
const L = require('./lib.cjs');
const S = 'shots';
const vis = (page, id) => page.getByTestId(id).locator('visible=true').first();
const row = (page, text) => page.locator('[data-testid="due-row"]:visible, [data-testid="due-card"]:visible').filter({ hasText: text }).first();

async function pickStore(page, term, label) {
  const s = L.sh(page);
  const input = s.locator('.filter-pick input, .filter-bar input[role="combobox"], .filter-pick [role="combobox"]').first();
  await input.click();
  await input.fill(term);
  await s.getByRole('option').filter({ hasText: label }).first().getByRole('button').click();
  await L.settle(page);
}

module.exports = async function stage1(shared = {}) {
  const errors = [];
  // ---------------------------------------------------------------- 總務（桌機）
  const { browser, page, errors: e1 } = await L.openAs('ga', { browser: shared.browser });
  errors.push(e1);
  await L.enterGa(page);
  await page.getByTestId('home-item-due_warranty').locator('visible=true').first().waitFor({ timeout: 30000 });
  await L.shot(page, `${S}/01-home-due.png`, [
    { sel: vis(page, 'home-item-due_contract'), n: 1 }, { sel: vis(page, 'home-item-due_warranty'), n: 2 }, { sel: vis(page, 'home-item-due_life'), n: 3 },
  ]);

  await L.nav(page, '到期提醒');
  await vis(page, 'due-total').waitFor();
  await pickStore(page, '示範', '示範中山店');
  await L.shot(page, `${S}/02-board-overview.png`, [
    { sel: page.locator('.src-tabs').locator('visible=true').first(), n: 1 },
    { sel: page.locator('.tabs[aria-label="到期範圍"]').locator('visible=true').first(), n: 2 },
    { sel: vis(page, 'due-export'), n: 3 },
    { sel: vis(page, 'due-status-filter'), n: 4 },
  ]);

  // 保固來源：勾一台 → 標處理中
  await vis(page, 'due-src-EQUIPMENT_WARRANTY').click();
  await L.settle(page);
  await row(page, '收銀機 1 號機').getByRole('checkbox').check();
  await L.shot(page, `${S}/03-batch-toolbar.png`, [
    { sel: row(page, '收銀機 1 號機'), n: 1 }, { sel: vis(page, 'due-batch'), n: 2 }, { sel: row(page, '收銀機 1 號機').getByTestId('due-days'), n: 3 },
  ]);
  await vis(page, 'due-batch-progress').click();
  await page.getByTestId('due-status-ok').waitFor();
  await L.shot(page, `${S}/04-status-dialog.png`, [{ sel: L.dialog(page).locator('fieldset.opts'), n: 1 }, { sel: page.getByTestId('due-status-ok'), n: 2 }]);
  await page.getByTestId('due-status-ok').click();
  await page.getByTestId('due-status-result').waitFor();
  await L.shot(page, `${S}/05-status-result.png`, [{ sel: page.getByTestId('due-status-result'), n: 1 }]);
  await page.getByTestId('due-status-close').click();
  await L.settle(page);
  await L.shot(page, `${S}/06-in-progress.png`, [{ sel: row(page, '收銀機 1 號機').getByTestId('due-status'), n: 1 }]);

  // 已逾期那台標「不需處理」（要寫原因）
  await row(page, '標籤印表機').getByRole('checkbox').check();
  await vis(page, 'due-batch-notneeded').click();
  await page.getByTestId('due-status-ok').click();
  await page.getByTestId('due-status-error').waitFor();
  await page.getByTestId('due-status-reason').fill('設備已汰換，改用新機型');
  await L.shot(page, `${S}/07-not-needed-reason.png`, [{ sel: page.getByTestId('due-status-error'), n: 1 }, { sel: page.getByTestId('due-status-reason'), n: 2 }]);
  await page.getByTestId('due-status-ok').click();
  await page.getByTestId('due-status-result').waitFor();
  await page.getByTestId('due-status-close').click();
  await L.settle(page);
  // 看全部（含已處理）
  await vis(page, 'due-status-filter').selectOption('all');
  await L.settle(page);
  await L.shot(page, `${S}/08-status-all.png`, [{ sel: vis(page, 'due-status-filter'), n: 1 }, { sel: row(page, '標籤印表機'), n: 2 }]);

  // 年限來源：未設年限清單
  await vis(page, 'due-status-filter').selectOption('open');
  await vis(page, 'due-src-EQUIPMENT_LIFE').click();
  await L.settle(page);
  await vis(page, 'due-unset-link').click();
  await vis(page, 'due-unset-box').waitFor();
  await L.settle(page);
  await L.shot(page, `${S}/09-unset-list.png`, [{ sel: vis(page, 'due-unset-link'), n: 1 }, { sel: vis(page, 'due-unset-reason'), n: 2 }, { sel: vis(page, 'due-unset-box').locator('tbody tr').first(), n: 3 }]);

  // 品類預設耐用年數（只帶入建議、不儲存）
  await L.nav(page, '商品主檔設定');
  await vis(page, 'im-life-defaults').click();
  await L.dialog(page).getByTestId('due-life-suggest').waitFor();
  await L.dialog(page).getByTestId('due-life-suggest').click();
  await L.dialog(page).getByTestId('due-life-TRAY').scrollIntoViewIfNeeded();
  await L.dialog(page).locator('.table-scroll').evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - 120); });
  await L.shot(page, `${S}/10-life-defaults.png`, [{ sel: L.dialog(page).getByTestId('due-life-suggest'), n: 1 }, { sel: L.dialog(page).getByTestId('due-life-overwrite'), n: 2 }, { sel: L.dialog(page).getByTestId('due-life-TRAY'), n: 3 }, { sel: L.dialog(page).getByTestId('due-life-save'), n: 4 }]);
  await L.dialog(page).getByRole('button', { name: '取消' }).click();

  // 設備清冊的年限到期日欄與篩選
  await L.nav(page, '設備清冊');
  await vis(page, 'eq-life-filter').waitFor();
  await L.settle(page);
  await L.shot(page, `${S}/11-equipment-life-column.png`, [{ sel: vis(page, 'eq-life-filter'), n: 1 }, { sel: page.locator('th', { hasText: '年限到期日' }).locator('visible=true').first(), n: 2 }]);
  console.log('總務端 errors', e1);
  await page.context().close();

  // ---------------------------------------------------------------- 店長（手機 390）
  const sm = await L.openAs('sm', { mobile: true, browser });
  errors.push(sm.errors);
  const p = sm.page;
  await L.enterGa(p);
  await L.nav(p, '到期提醒');
  await vis(p, 'due-total').waitFor();
  await L.settle(p);
  await L.shot(p, `${S}/12-store-board-phone.png`, [{ sel: p.locator('.src-tabs').locator('visible=true').first(), n: 1 }, { sel: p.locator('.tabs[aria-label="到期範圍"]').locator('visible=true').first(), n: 2 }]);
  await p.locator('.due-cards').first().evaluate((el) => { el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); });
  await L.shot(p, `${S}/12b-store-cards-phone.png`, [{ sel: row(p, '收銀機 2 號機').getByRole('button', { name: /^備註/ }), n: 1 }, { sel: row(p, '收銀機 2 號機').locator('.card-tags'), n: 2 }]);
  await row(p, '收銀機 2 號機').getByRole('button', { name: /^備註/ }).click();
  const dlg = p.getByRole('dialog');
  await dlg.getByTestId('due-note-input').fill('店長：機器還在使用，下個月會請廠商來估價');
  await L.shot(p, `${S}/13-store-note-phone.png`, [{ sel: dlg.getByTestId('due-note-input'), n: 1 }, { sel: dlg.getByTestId('due-note-save'), n: 2 }]);
  await dlg.getByTestId('due-note-save').click();
  await dlg.getByTestId('due-note-list').waitFor();
  await L.shot(p, `${S}/14-store-note-saved-phone.png`, [{ sel: dlg.getByTestId('due-note-list'), n: 1 }]);
  await dlg.getByTestId('due-note-close').click();
  console.log('店長端 errors', sm.errors);
  if (!shared.browser) await browser.close();
  return { errors };
};
if (require.main === module) module.exports().then((r) => { const all = r.errors.flat(); console.log('console 錯誤共', all.length, all.slice(0, 5)); }).catch((e) => { console.error(e); process.exit(1); });
