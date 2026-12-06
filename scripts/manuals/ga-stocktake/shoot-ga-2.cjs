'use strict';
// 第 2 段：總務建盤點計畫 → 列印盤點表 → 店長手機初盤（掃 QR、手動輸入、不在、毀損＋地點不符、盤盈、完成回報）。
// 前置：第 1 段已完成（設備已建檔確認）。店長手機截圖放 store/shots，總務桌機截圖放 ga/shots。
const fs = require('node:fs');
const L = require('./lib.cjs');
const jiti = require('jiti')(__filename, { interopDefault: true });
const { writeQrY4m, fakeCameraArgs } = jiti('../../../tests/support/fake-camera.ts');
const G = 'ga/shots';
const M = 'store/shots';
const PLAN_NAME = '2026 年末設備盤點（示範中山店）';
const SURPLUS = '電子血壓計';


/** 店長把其餘設備標完後：回單位清單 → 重新進入 → 完成回報（可單獨重跑：RESUME 時用 sm 新開頁）。 */
async function tail(sm, plan) {
  const m = sm.page;
  let ms = L.sh(m);
  const back = ms.getByRole('button', { name: /回單位清單/ });
  if (await back.isVisible().catch(() => false)) await back.click();
  await ms.getByTestId('count-unit').filter({ hasText: PLAN_NAME }).getByTestId('count-open').click();
  await L.settle(m);
  await L.shot(m, `${M}/12-count-all-done.png`);
  await ms.getByTestId('count-finish').click();
  await L.shot(m, `${M}/13-finish-dialog.png`, [{ sel: L.dialog(m).getByTestId('finish-confirm'), n: 1 }]);
  await L.dialog(m).getByTestId('finish-confirm').click();
  await m.locator('dialog[open]').waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});
  await L.settle(m);
  await L.shot(m, `${M}/14-finished.png`);
  console.log('店長 errors', sm.errors);
  await sm.ctx.close(); await sm.browser.close();
}

module.exports = async function stage2(shared = {}) {
  const eq = await L.demoEquipment();
  const scanned = eq.byName('收銀機')[0];
  const absent = eq.byName('外接硬碟')[0];
  const mismatch = eq.byName('門市電腦')[0];
  if (!scanned || !absent || !mismatch) throw new Error('找不到示範設備，請先跑第 1 段');

  // ---------- A. 總務建立盤點計畫
  const ga = await L.openAs('ga', { browser: shared.browser });
  const page = ga.page;
  await L.enterGa(page);
  await L.nav(page, '盤點計畫');
  let s = L.sh(page);
  await L.shot(page, `${G}/20-plans-list.png`, [{ sel: page.getByTestId('stocktake-create').locator('visible=true').first(), n: 1 }]);
  await page.getByTestId('stocktake-create').locator('visible=true').first().click();
  const d = L.dialog(page);
  await d.getByTestId('stocktake-name').fill(PLAN_NAME);
  await d.getByRole('tab', { name: '門市' }).click().catch(() => {});
  await d.getByRole('searchbox').first().fill('示範');
  await L.settle(page);
  await d.locator('li', { hasText: '中山' }).first().getByRole('checkbox').check();
  await d.locator('textarea').fill('[示範] 手冊示範用盤點，截圖後會清除');
  await L.shot(page, `${G}/21-plan-create.png`, [{ sel: d.getByTestId('stocktake-name'), n: 1 }, { sel: d.getByTestId('stocktake-scope-picker'), n: 2 }, { sel: d.getByTestId('stocktake-create-save'), n: 3 }]);
  await d.getByTestId('stocktake-create-save').click();
  await page.getByTestId('stocktake-detail-status').locator('visible=true').waitFor({ timeout: 40000 }).catch(async () => { await L.settle(page); });
  await L.settle(page);
  const plan = (await L.db().from('ga_stocktake_plans').select('id,plan_no,status').like('name', '%示範中山店%').order('created_at', { ascending: false }).limit(1).single()).data;
  console.log('計畫', plan);
  s = L.sh(page);
  await L.shot(page, `${G}/22-plan-detail.png`, [{ sel: page.getByTestId('stocktake-detail-status').locator('visible=true'), n: 1 }, { sel: s.getByTestId('stocktake-unit').first(), n: 2 }, { sel: s.getByTestId('stocktake-print'), n: 3 }]);

  // ---------- B. 列印盤點表（A4 橫式預覽）
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await s.getByTestId('stocktake-print').click();
  await page.getByTestId('ga-print-output').waitFor({ state: 'attached', timeout: 20000 });
  const restore = await L.printPreview(page, true);
  await L.shot(page, `${G}/23-print-stocktake.png`);
  await restore();

  // ---------- C. 店長手機初盤
  const camFile = writeQrY4m('placeholder', 'manual');
  const content = scanned.qr_token ? `http://localhost:3002/general-affairs/assets/scan/${scanned.qr_token}` : scanned.asset_code;
  const realCam = writeQrY4m(content, 'manualscan');
  const otherCam = writeQrY4m('https://example.test/not-a-device', 'manualother');
  fs.copyFileSync(otherCam, camFile); // 第一次開相機先看「對準 QR」的畫面（影像裡的 QR 不是設備），第二次才換成設備 QR
  const sm = await L.openAs('sm', { mobile: true, launchArgs: fakeCameraArgs(camFile) });
  const m = sm.page;
  await m.addInitScript('delete window.BarcodeDetector;');
  await L.enterGa(m);
  await L.shot(m, `${M}/01-ga-home.png`);
  await L.openSide(m);
  await L.shot(m, `${M}/02-side-menu.png`, [{ sel: L.shell(m).locator('aside').getByRole('button', { name: '掃描初盤', exact: true }), n: 1 }]);
  await L.nav(m, '掃描初盤');
  let ms = L.sh(m);
  await ms.getByTestId('count-unit').first().waitFor({ timeout: 30000 });
  await L.shot(m, `${M}/03-count-units.png`, [{ sel: ms.getByTestId('count-open').first(), n: 1 }]);
  await ms.getByTestId('count-unit').filter({ hasText: PLAN_NAME }).getByTestId('count-open').click();
  await L.settle(m);
  await L.shot(m, `${M}/04-count-page.png`, [{ sel: ms.getByTestId('count-camera'), n: 1 }, { sel: ms.getByTestId('count-code'), n: 2 }, { sel: ms.getByTestId('count-free-surplus'), n: 3 }, { sel: ms.getByTestId('count-finish'), n: 4 }]);
  // 相機掃 QR → 標在
  await ms.getByTestId('count-camera').click();
  await L.dialog(m).getByTestId('scanner-video').waitFor({ timeout: 20000 });
  await m.waitForTimeout(1500);
  await L.shot(m, `${M}/05-camera-scanning.png`);
  await m.keyboard.press('Escape');
  await m.locator('dialog[open]').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  fs.copyFileSync(realCam, camFile);
  await ms.getByTestId('count-camera').click();
  await L.dialog(m).getByTestId('scanner-video').waitFor({ timeout: 20000 });
  await L.dialog(m).getByRole('heading', { name: scanned.name }).waitFor({ timeout: 25000 });
  await L.dialog(m).getByTestId('mark-present').click();
  await L.shot(m, `${M}/06-mark-present.png`, [{ sel: L.dialog(m).getByTestId('mark-present'), n: 1 }, { sel: L.dialog(m).getByTestId('mark-save'), n: 2 }]);
  await L.dialog(m).getByTestId('mark-save').click();
  await ms.getByTestId('count-notice').waitFor();
  await m.locator('dialog[open]').waitFor({ state: 'detached', timeout: 30000 });
  await L.settle(m);
  // 手動輸入設備卡號：外接硬碟標「不在」
  await ms.getByTestId('count-code').fill(absent.asset_code);
  await L.shot(m, `${M}/07-manual-code.png`, [{ sel: ms.getByTestId('count-code'), n: 1 }, { sel: ms.getByTestId('count-lookup'), n: 2 }]);
  await ms.getByTestId('count-lookup').click();
  await L.dialog(m).getByTestId('mark-absent').click();
  await L.dialog(m).getByTestId('mark-note').fill('找不到，已問過同事');
  await L.shot(m, `${M}/08-mark-absent.png`, [{ sel: L.dialog(m).getByTestId('mark-absent'), n: 1 }, { sel: L.dialog(m).getByTestId('mark-note'), n: 2 }]);
  await L.dialog(m).getByTestId('mark-save').click();
  await ms.getByTestId('count-notice').waitFor();
  await m.locator('dialog[open]').waitFor({ state: 'detached', timeout: 30000 });
  await L.settle(m);
  // 門市電腦：在，但毀損＋地點不符
  await ms.getByTestId('count-code').fill(mismatch.asset_code);
  await ms.getByTestId('count-lookup').click();
  await L.dialog(m).getByTestId('mark-present').click();
  await L.dialog(m).getByTestId('mark-condition').selectOption('DAMAGED');
  await L.dialog(m).getByTestId('mark-location').check();
  await L.dialog(m).getByTestId('mark-actual-location').fill('後場倉庫');
  await L.dialog(m).getByTestId('mark-note').fill('螢幕破裂，已移到後場');
  await L.shot(m, `${M}/09-mark-damaged.png`, [{ sel: L.dialog(m).getByTestId('mark-condition'), n: 1 }, { sel: L.dialog(m).getByTestId('mark-location'), n: 2 }, { sel: L.dialog(m).getByTestId('mark-actual-location'), n: 3 }]);
  await L.dialog(m).getByTestId('mark-save').click();
  await ms.getByTestId('count-notice').waitFor();
  await m.locator('dialog[open]').waitFor({ state: 'detached', timeout: 30000 });
  await L.settle(m);
  // 盤盈：清冊外的物品
  await ms.getByTestId('count-free-surplus').click();
  await L.dialog(m).getByTestId('surplus-name').fill(SURPLUS);
  await L.shot(m, `${M}/10-surplus.png`, [{ sel: L.dialog(m).getByTestId('surplus-name'), n: 1 }, { sel: L.dialog(m).getByTestId('surplus-save'), n: 2 }]);
  await L.dialog(m).getByTestId('surplus-save').click();
  await m.locator('dialog[open]').waitFor({ state: 'detached' }).catch(() => {});
  await L.settle(m);
  // 沒盤完不能回報完成
  await ms.getByTestId('count-finish').click();
  await L.dialog(m).getByTestId('finish-confirm').click();
  await L.dialog(m).getByTestId('finish-error').waitFor();
  await L.shot(m, `${M}/11-finish-error.png`, [{ sel: L.dialog(m).getByTestId('finish-error'), n: 1 }]);
  await m.keyboard.press('Escape');
  // 其餘設備逐件標「在」（用 API 加速；畫面做法與手動輸入相同）
  const sess = await sm.ctx.request.get(`${L.BASE}/api/workspace/general-affairs/stocktakes/${plan.id}`);
  const unit = (await sess.json()).data.units[0];
  const list = (await (await sm.ctx.request.get(`${L.BASE}/api/workspace/general-affairs/stocktakes/${plan.id}/items?unitId=${unit.id}`)).json()).data;
  for (const i of list) {
    if (i.item_kind === 'SURPLUS' || i.count_result || i.counted_qty !== null) continue;
    const r = await sm.ctx.request.post(`${L.BASE}/api/workspace/general-affairs/stocktakes/items/${i.id}/mark`, { data: i.item_kind === 'QUANTITY' ? { counted_qty: Number(i.system_qty) } : { result: 'PRESENT' }, headers: { Origin: L.BASE } });
    if (!r.ok()) throw new Error(`標在失敗 ${await r.text()}`);
  }
  await tail(sm, plan);
  // ---------- D. 總務看初盤進度
  await L.nav(page, '盤點計畫');
  await L.sh(page).getByTestId('stocktake-row').filter({ hasText: PLAN_NAME }).getByTestId('stocktake-open').click();
  await L.settle(page);
  await L.shot(page, `${G}/24-progress-done.png`, [{ sel: L.sh(page).getByTestId('stocktake-unit').first(), n: 1 }, { sel: L.sh(page).getByTestId('stocktake-act-start_recount'), n: 2 }]);
  console.log('總務 errors', ga.errors);
  if (!shared.browser) await ga.browser.close();
  return { plan, errors: [...ga.errors, ...sm.errors] };
};
module.exports.tail = tail;
if (require.main === module) module.exports().catch((e) => { console.error(e); process.exit(1); });
