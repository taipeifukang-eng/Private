'use strict';
// 第 4 段：店長交接單（總務建單 → 列印 → 兩位店長手機簽收 → 總務結案）→ 人資看保管設備提醒 → 總部人員設備交接（建單、列印、電子簽名、結案）→ 總務暫管清單轉給新人。
// 前置：第 1 段已完成（總部設備已建檔，王建國保管 筆記型電腦／外接螢幕／雷射印表機）。
const L = require('./lib.cjs');
const G = 'ga/shots';
const H = 'hr/shots';
const M = 'store/shots';

/** 在簽名板畫一筆並確認。 */
async function drawSign(page) {
  await page.getByRole('button', { name: /開啟簽名板|重新簽名/ }).locator('visible=true').first().click();
  const canvas = page.locator('dialog[open] canvas');
  await canvas.waitFor();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.55);
  await page.mouse.down();
  for (let i = 1; i <= 16; i++) await page.mouse.move(box.x + box.width * (0.2 + i * 0.04), box.y + box.height * (0.55 + (i % 2 ? 0.18 : -0.18) * Math.sin(i / 2)));
  await page.mouse.up();
}
const confirmSign = async (page) => { await page.getByTestId('signature-confirm').click(); await page.locator('dialog[open] canvas').waitFor({ state: 'detached' }); };

module.exports = async function stage4(shared = {}) {
  const errors = [];
  const ga = await L.openAs('ga', { browser: shared.browser });
  const page = ga.page;
  await L.enterGa(page);

  let s;
  if (!process.env.ONLY_CUSTODY) {
  // ================= 店長交接單
  await L.nav(page, '店長交接單');
  s = L.sh(page);
  await L.shot(page, `${G}/40-handover-list.png`, [{ sel: page.getByTestId('handover-create').locator('visible=true').first(), n: 1 }]);
  await page.getByTestId('handover-create').locator('visible=true').first().click();
  const d = L.dialog(page);
  await d.getByTestId('handover-store').locator('option').nth(1).waitFor({ state: 'attached', timeout: 20000 });
  await d.getByTestId('handover-store').selectOption({ label: 'DEMO1 中山店' }).catch(async () => { console.log(await d.getByTestId('handover-store').locator('option').allTextContents()); });
  await d.getByTestId('handover-out').locator('option').nth(1).waitFor({ state: 'attached', timeout: 20000 });
  await d.getByTestId('handover-out').selectOption({ index: 1 });
  await d.getByTestId('handover-in-search').fill('示範新店長');
  await d.getByTestId('handover-in-option').first().click();
  const note = d.locator('textarea, input[type="text"]');
  if (await note.count()) await note.first().fill('[示範] 營業部通知店長異動').catch(() => {});
  await L.shot(page, `${G}/41-handover-create.png`, [{ sel: d.getByTestId('handover-store'), n: 1 }, { sel: d.getByTestId('handover-out'), n: 2 }, { sel: d.getByTestId('handover-in-search').or(d.locator('.chosen')), n: 3 }, { sel: d.getByTestId('handover-create-submit'), n: 4 }]);
  await d.getByTestId('handover-create-submit').click();
  await L.settle(page);
  await page.getByTestId('handover-info').locator('visible=true').waitFor({ timeout: 30000 });
  s = L.sh(page);
  const order = (await L.db().from('ga_handover_orders').select('id,handover_no').order('created_at', { ascending: false }).limit(1).single()).data;
  console.log('交接單', order);
  await L.shot(page, `${G}/42-handover-detail.png`, [{ sel: s.getByTestId('handover-info'), n: 1 }, { sel: s.getByTestId('handover-qr'), n: 2 }, { sel: s.getByTestId('handover-print'), n: 3 }]);
  // A4 列印
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await s.getByTestId('handover-print').click();
  await page.getByTestId('ga-print-output').waitFor({ state: 'attached', timeout: 20000 });
  const restore = await L.printPreview(page, false);
  await L.shot(page, `${G}/43-print-handover.png`);
  await restore();

  // 兩位店長在手機簽收
  const signUrl = `/workspace/index.html#/open/ga-handover-sign/${order.id}`;
  for (const [who, tag] of [['sm', 'out'], ['sm2', 'in']]) {
    const p = await L.openAs(who, { mobile: true, browser: ga.browser });
    const m = p.page;
    await m.goto(signUrl, { waitUntil: 'networkidle' });
    await m.getByTestId('sign-item').locator('visible=true').first().waitFor({ timeout: 30000 });
    await L.settle(m);
    if (tag === 'out') {
      await L.shot(m, `${M}/20-sign-page.png`, [{ sel: m.getByTestId('sign-item').locator('visible=true').first(), n: 1 }, { sel: m.getByTestId('sign-all-ok').locator('visible=true'), n: 2 }]);
      await m.getByTestId('sign-item').locator('visible=true').first().getByTestId('sign-diff').click();
      await m.getByTestId('sign-all-ok').locator('visible=true').click();
      await L.shot(m, `${M}/21-sign-diff.png`, [{ sel: m.getByTestId('sign-hint').locator('visible=true'), n: 1 }]);
      await m.getByTestId('sign-item').locator('visible=true').first().getByTestId('sign-note').fill('螢幕底座鬆脫');
    } else {
      await m.getByTestId('sign-all-ok').locator('visible=true').click();
    }
    await drawSign(m);
    if (tag === 'out') await L.shot(m, `${M}/22-sign-pad.png`);
    await confirmSign(m);
    await L.settle(m);
    if (tag === 'out') await L.shot(m, `${M}/23-sign-ready.png`, [{ sel: m.getByTestId('sign-submit').locator('visible=true'), n: 1 }]);
    await m.getByTestId('sign-submit').locator('visible=true').click();
    await m.getByTestId('sign-done').locator('visible=true').waitFor({ timeout: 30000 });
    await L.settle(m);
    if (tag === 'out') await L.shot(m, `${M}/24-sign-done.png`);
    errors.push(...p.errors);
    await p.ctx.close();
  }
  // 總務結案
  await page.reload({ waitUntil: 'networkidle' }).catch(() => {});
  await L.enterGa(page);
  await L.nav(page, '店長交接單');
  s = L.sh(page);
  await s.getByTestId('handover-row').first().getByTestId('handover-row-open').click();
  await page.getByTestId('handover-info').locator('visible=true').waitFor();
  s = L.sh(page);
  await L.settle(page);
  await L.shot(page, `${G}/44-handover-signed.png`, [{ sel: s.getByTestId('handover-signatures'), n: 1 }, { sel: s.getByTestId('handover-close'), n: 2 }]);
  await s.getByTestId('handover-close').click();
  await L.settle(page);
  const cd = L.dialog(page);
  if (await cd.count()) { await L.shot(page, `${G}/45-handover-close-dialog.png`); await cd.getByRole('button', { name: /確定|結案/ }).last().click(); await L.settle(page); }
  await L.shot(page, `${G}/46-handover-closed.png`);

  }

  // ================= 人資：保管設備提醒
  const hr = await L.openAs('hr', { browser: ga.browser });
  const hp = hr.page;
  await hp.goto('/workspace/index.html', { waitUntil: 'networkidle' });
  await hp.getByRole('button', { name: '選單' }).click();
  await hp.getByRole('navigation', { name: '全站功能選單' }).getByRole('button', { name: '人員異動管理', exact: true }).click();
  await hp.getByRole('navigation', { name: '人員異動功能' }).getByRole('button', { name: '批次輸入異動' }).waitFor();
  await L.settle(hp);
  await L.shot(hp, `${H}/10-movement-page.png`);
  await hp.getByLabel('員編', { exact: true }).locator('visible=true').first().fill('DEMO001');
  await hp.getByLabel('異動類型').locator('visible=true').first().selectOption({ label: '離職' });
  const remind = hp.getByTestId('custody-reminder').locator('visible=true').first();
  await remind.waitFor({ timeout: 20000 });
  await L.settle(hp);
  await L.shot(hp, `${H}/11-custody-reminder.png`, [{ sel: hp.getByLabel('員編', { exact: true }).locator('visible=true').first(), n: 1 }, { sel: hp.getByLabel('異動類型').locator('visible=true').first(), n: 2 }, { sel: remind, n: 3 }]);
  errors.push(...hr.errors);

  // ================= 總部人員設備交接（總務）
  await L.nav(page, '人員設備交接單');
  s = L.sh(page);
  await L.shot(page, `${G}/50-custody-list.png`, [{ sel: page.getByTestId('custody-create').locator('visible=true').first(), n: 1 }]);
  await page.getByTestId('custody-create').locator('visible=true').first().click();
  let cdl = L.dialog(page);
  await cdl.getByTestId('custody-employee-search').fill('王建國');
  await cdl.getByTestId('custody-employee-option').first().click();
  await cdl.getByTestId('custody-reason').selectOption({ index: 1 }).catch(() => {});
  await L.shot(page, `${G}/51-custody-create.png`, [{ sel: cdl.locator('.chosen, .picked, [data-testid="custody-reason"]').first(), n: 1 }, { sel: cdl.getByTestId('custody-create-submit'), n: 2 }]);
  await cdl.getByTestId('custody-create-submit').click();
  await L.settle(page);
  cdl = L.dialog(page);
  await cdl.getByTestId('custody-detail').waitFor({ timeout: 30000 });
  await L.shot(page, `${G}/52-custody-detail.png`, [{ sel: cdl.getByTestId('custody-item').first(), n: 1 }, { sel: cdl.getByTestId('custody-print'), n: 2 }, { sel: cdl.getByTestId('custody-sign'), n: 3 }]);
  // 列印
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await cdl.getByTestId('custody-print').click();
  await page.getByTestId('custody-print-output').waitFor({ state: 'attached', timeout: 20000 });
  const r2 = await L.printPreview(page, false);
  await L.shot(page, `${G}/53-print-custody.png`);
  await r2();
  // 電子簽名
  const top = () => page.locator('dialog[open]').last();
  await cdl.getByTestId('custody-sign').click();
  await L.settle(page);
  await L.shot(page, `${G}/54-custody-sign-choice.png`, [{ sel: top().getByRole('button', { name: '開啟簽名板' }), n: 1 }, { sel: top().getByRole('button', { name: '登記紙本已簽' }), n: 2 }]);
  await drawSign(page);
  await L.shot(page, `${G}/55-custody-sign-pad.png`);
  await confirmSign(page);
  await L.settle(page);
  await L.shot(page, `${G}/56-custody-sign-drawn.png`, [{ sel: top().getByTestId('custody-sign-electronic'), n: 1 }]);
  await top().getByTestId('custody-sign-electronic').click();
  await L.settle(page);
  await L.shot(page, `${G}/57-custody-signed.png`, [{ sel: top().getByTestId('custody-close'), n: 1 }]);
  await top().getByTestId('custody-close').click();
  await L.settle(page);
  await L.shot(page, `${G}/58-custody-close-dialog.png`);
  await top().getByTestId('custody-close-ok').click();
  await L.settle(page);
  await L.shot(page, `${G}/59-custody-closed.png`, [{ sel: top().getByTestId('custody-open-holding'), n: 1 }]);
  await page.keyboard.press('Escape');

  // ================= 人資（只有 handover.view）：看交接單與暫管清單。放在「整份轉給新人」之前，才拍得到暫管中的清單。
  await L.enterGa(hp);
  await L.nav(hp, '人員設備交接單');
  const hs = L.sh(hp);
  await hs.getByTestId('custody-tab-all').click(); // 清單預設只顯示「進行中」，剛結案的單要切到「全部」才看得到
  await L.settle(hp);
  await hs.getByTestId('custody-row').first().waitFor({ timeout: 30000 });
  if (await hp.getByTestId('custody-create').locator('visible=true').count()) throw new Error('人資（唯讀）不應看到「建立交接單」');
  await L.shot(hp, `${H}/12-custody-list.png`, [{ sel: hs.getByTestId('custody-row').first(), n: 1 }, { sel: hs.getByTestId('custody-row-open').locator('visible=true').first(), n: 2 }]);
  await hs.getByTestId('custody-row-open').locator('visible=true').first().click();
  await L.settle(hp);
  const hcd = L.dialog(hp);
  await hcd.getByTestId('custody-detail').waitFor({ timeout: 30000 });
  for (const t of ['custody-sign', 'custody-close', 'custody-cancel']) if (await hcd.getByTestId(t).count()) throw new Error('人資（唯讀）不應看到按鈕 ' + t);
  await L.shot(hp, `${H}/12b-custody-detail.png`, [{ sel: hcd.getByTestId('custody-item').first(), n: 1 }, { sel: hcd.getByTestId('custody-print'), n: 2 }]);
  await hp.keyboard.press('Escape');
  await L.nav(hp, '總務暫管清單');
  await hs.getByTestId('holding-row').first().waitFor({ timeout: 30000 });
  await L.shot(hp, `${H}/13-holding-list.png`, [{ sel: hs.getByTestId('holding-row').first(), n: 1 }]);
  await hs.getByTestId('holding-row').first().getByTestId('holding-row-open').click();
  await L.settle(hp);
  const hhd = L.dialog(hp);
  await hhd.getByTestId('holding-detail').waitFor();
  if (await hhd.getByTestId('holding-transfer').count()) throw new Error('人資（唯讀）不應看到「整份轉給新人」');
  await L.shot(hp, `${H}/13b-holding-detail.png`, [{ sel: hhd.getByTestId('holding-item').first(), n: 1 }]);
  await hp.keyboard.press('Escape');

  // ================= 總務暫管清單 → 新人到職整份轉移
  await L.nav(page, '總務暫管清單');
  s = L.sh(page);
  await s.getByTestId('holding-row').first().waitFor({ timeout: 30000 });
  await L.shot(page, `${G}/60-holding-list.png`, [{ sel: s.getByTestId('holding-row').first(), n: 1 }]);
  await s.getByTestId('holding-row').first().getByTestId('holding-row-open').click();
  await L.settle(page);
  let hd = L.dialog(page);
  await hd.getByTestId('holding-detail').waitFor();
  await L.shot(page, `${G}/61-holding-detail.png`, [{ sel: hd.getByTestId('holding-detail'), n: 1 }, { sel: hd.getByTestId('holding-item').first(), n: 2 }]);
  await hd.getByTestId('emp-search').fill('李美玲');
  await hd.getByTestId('emp-option').first().click();
  await L.settle(page);
  await L.shot(page, `${G}/62-holding-transfer.png`, [{ sel: hd.getByTestId('emp-chosen'), n: 1 }, { sel: hd.getByTestId('holding-transfer'), n: 2 }]);
  await hd.getByTestId('holding-transfer').click();
  await L.settle(page);
  await L.shot(page, `${G}/62b-holding-transfer-confirm.png`);
  await page.locator('dialog[open]').last().getByTestId('holding-transfer-ok').click();
  await page.locator('dialog[open]').last().getByTestId('holding-notice').waitFor({ timeout: 20000 }).catch(() => {});
  await L.settle(page);
  await L.shot(page, `${G}/63-holding-transferred.png`);

  errors.push(...ga.errors, ...hr.errors);
  console.log('stage4 errors', errors);
  if (!shared.browser) await ga.browser.close();
  return { errors };
};
if (require.main === module) module.exports().catch((e) => { console.error(e); process.exit(1); });
