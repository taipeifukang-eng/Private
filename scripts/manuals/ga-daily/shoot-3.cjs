'use strict';
// 總務日常作業手冊截圖 第 3 章：採購直送門市確認收貨。
// 流程：總務開直送採購單（預設出貨對象＝示範中山店）→ 登錄到貨建待確認卡（分三次）→ 待門市確認清單 → 店長（手機）待收貨：批次確認一筆、回報異常一筆
// → 總務放行 → 請款畫面提醒（門市尚未確認，不擋送簽）→ 超過 5 個工作天由總務代確認 → 部門收貨人設定。
// 前置：prepare.cjs（只連 DEV，資料帶 GAP1M- 標記）。
const L = require('./lib.cjs');
const S = require('./seed-lib.cjs');
const { admin, ok, key } = S;
const SH = 'shots';
const vis = (page, id) => page.getByTestId(id).locator('visible=true').first();

async function openPo(p, poNo) {
  await L.nav(p, '採購單');
  await vis(p, 'po-search').fill(poNo);
  const card = p.locator('[data-testid="po-card"]:visible', { hasText: poNo });
  await card.first().waitFor();
  await card.first().getByTestId('open-detail').click();
  await L.dialog(p).getByTestId('po-detail').waitFor();
  await L.settle(p);
}
const confs = async (poId) => ok(await admin.from('ga_po_delivery_confirmations').select('*').eq('po_id', poId).order('created_at').order('id'), '讀確認單');

module.exports = async function stage3(shared = {}) {
  const errors = [];
  const browser = shared.browser || (await L.chromium.launch());
  const st = S.loadState();
  const ga = await S.clientFor('ga');

  // ---------------------------------------------------------------- 底稿：直送門市的採購單（草稿）
  const created = await S.fn(ga, 'ga_ws_po_create', {
    p_header: { notes: 'GAP1M-直送示範（收銀螢幕 3 台）', vendor_id: st.vendors.supply, receiving_location_id: st.locId, dest_type: 'STORE', dest_store_id: st.storeId },
    p_items: [{ part_id: st.parts.direct, item_name: st.parts.directName, quantity: 3, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' }],
    p_create_key: key(),
  });
  const po = created.data || created;
  const poId = po.id;
  const poNo = po.po_no || (await admin.from('ga_purchase_orders').select('po_no').eq('id', poId).single()).data.po_no;
  S.patchState({ poId, poNo });

  // ---------------------------------------------------------------- 總務（桌機）
  const g = await L.openAs('ga', { browser });
  errors.push(g.errors);
  let p = g.page;
  await L.enterGa(p);
  await openPo(p, poNo);
  await L.dialog(p).getByTestId('act-edit').click();
  await vis(p, 'pe-dest').waitFor({ timeout: 30000 });
  await L.settle(p);
  await p.evaluate(() => window.scrollTo(0, 640));
  await L.shot(p, `${SH}/40-po-dest.png`, [{ sel: vis(p, 'pe-dest-type'), n: 1 }, { sel: vis(p, 'pe-dest'), n: 2 }, { sel: vis(p, 'pe-item-dest-0'), n: 3 }]);

  // 下訂（資料庫函式；核准流程不是本章重點）
  const cur = ok(await admin.from('ga_purchase_orders').select('updated_at').eq('id', poId).single(), '讀採購單');
  await S.fn(ga, 'ga_ws_po_action', { p_id: poId, p_action: 'place_order', p_expected_updated_at: cur.updated_at, p_note: null });

  // 第一次到貨：用畫面登錄（預覽會告訴你建幾筆待確認）
  await openPo(p, poNo);
  await L.dialog(p).getByTestId('act-receipt').click();
  const form = L.dialog(p).getByTestId('receipt-form');
  await form.waitFor();
  await form.getByTestId('rc-delivered-0').fill('1');
  await form.getByTestId('rc-confirm-preview').waitFor({ timeout: 15000 });
  await L.settle(p);
  await L.shot(p, `${SH}/41-receipt-form.png`, [{ sel: form.getByTestId('rc-delivered-0'), n: 1 }, { sel: form.getByTestId('rc-confirm-preview'), n: 2 }, { sel: form.getByTestId('rc-submit'), n: 3 }]);
  await form.getByTestId('rc-submit').evaluate((el) => el.click());
  await L.dialog(p).getByTestId('pd-notice').filter({ hasText: '到貨已登錄' }).waitFor({ timeout: 30000 });
  await L.settle(p);
  await L.dialog(p).getByTestId('pd-confirmations').scrollIntoViewIfNeeded();
  await L.shot(p, `${SH}/42-po-confirmations.png`, [{ sel: L.dialog(p).getByTestId('pd-confirmations'), n: 1 }, { sel: L.dialog(p).getByTestId('pd-open-delivery'), n: 2 }]);
  await L.dialog(p).getByTestId('pd-close').evaluate((el) => el.click());

  // 第二、三次到貨（資料庫函式）
  const item = ok(await admin.from('ga_purchase_order_items').select('id').eq('po_id', poId), '讀採購品項')[0];
  const recv = (lines) => S.fn(ga, 'ga_ws_po_receive', { p_po_id: poId, p_header: {}, p_lines: lines, p_key: key() });
  await recv([{ po_item_id: item.id, delivered_qty: 1 }]);
  const rc3 = await recv([{ po_item_id: item.id, delivered_qty: 1 }]);
  const list = await confs(poId);
  if (list.length !== 3) throw new Error(`預期 3 筆待確認，實際 ${list.length}`);
  const [cA, cB, cC] = list;
  const rc3Id = (rc3.data || rc3).id || cC.receipt_id;

  // 待門市確認清單（總務）
  await L.nav(p, '待門市確認');
  await vis(p, 'pdc-search').fill(poNo);
  await p.locator('[data-testid="pdc-row"]:visible').first().waitFor();
  await L.settle(p);
  await L.shot(p, `${SH}/43-pdc-list.png`, [{ sel: vis(p, 'pdc-summary'), n: 1 }, { sel: p.locator('[data-testid="pdc-row"]:visible').first(), n: 2 }, { sel: vis(p, 'pdc-receivers'), n: 3 }]);

  // ---------------------------------------------------------------- 店長（手機）：待收貨
  const sm = await L.openAs('sm', { mobile: true, browser });
  errors.push(sm.errors);
  const s = sm.page;
  await L.enterGa(s);
  await vis(s, 'home-item-store_receive').waitFor({ timeout: 30000 });
  await L.shot(s, `${SH}/44-store-home-phone.png`, [{ sel: vis(s, 'home-item-store_receive'), n: 1 }]);
  await L.nav(s, '待收貨');
  await s.locator('[data-testid="pr-row"]:visible').first().waitFor();
  await s.getByTestId('pr-check-' + cA.id).check();
  await s.getByTestId('pr-note').fill('外箱完整，已貼好標籤');
  await s.getByTestId('pr-bar').scrollIntoViewIfNeeded();
  await s.locator('[data-testid="pr-row"]:visible').first().evaluate((el) => el.scrollIntoView({ block: 'center' })); // 卡片完整露出在確認列上方
  await L.settle(s);
  await L.shot(s, `${SH}/45-store-receive-list-phone.png`, [{ sel: s.locator('[data-testid="pr-row"]:visible').first(), n: 1 }, { sel: s.getByTestId('pr-note'), n: 2 }, { sel: s.getByTestId('pr-confirm'), n: 3 }]);
  await s.getByTestId('pr-confirm').evaluate((el) => el.click());
  await s.getByTestId('pr-notice').filter({ hasText: '已確認收貨' }).waitFor({ timeout: 20000 });
  await L.shot(s, `${SH}/46-store-confirmed-phone.png`, [{ sel: s.getByTestId('pr-notice'), n: 1 }]);
  // 回報異常（說明必填）
  await s.getByTestId('pr-report-' + cB.id).evaluate((el) => el.click());
  await s.getByTestId('pr-report-submit').evaluate((el) => el.click());
  await s.getByTestId('pr-report-error').waitFor();
  await s.getByTestId('pr-report-text-input').fill('外箱破損，裡面少 1 台');
  await s.getByTestId('pr-report-text-input').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await L.shot(s, `${SH}/47-store-report-phone.png`, [{ sel: s.getByTestId('pr-report-error'), n: 1 }, { sel: s.getByTestId('pr-report-text-input'), n: 2 }, { sel: s.getByTestId('pr-report-submit'), n: 3 }], { hide: ['[data-testid="pr-bar"]'] });
  await s.getByTestId('pr-report-submit').evaluate((el) => el.click());
  await s.getByTestId('pr-notice').filter({ hasText: '已回報異常' }).waitFor({ timeout: 20000 });
  // 已確認 tab
  await s.getByTestId('pr-tab-done').click();
  await L.settle(s);
  await L.shot(s, `${SH}/48-store-done-phone.png`, [{ sel: s.getByTestId('pr-tab-done'), n: 1 }]);
  // 店長看不到金額與廠商
  const sText = await s.locator('body').innerText();
  const leak = /NT\$|單價|含稅|未稅|松山設備行/.test(sText);
  console.log('店長待收貨畫面是否出現金額或廠商：', leak);
  if (leak) errors.push(['店長待收貨畫面出現金額或廠商']);
  console.log('店長端 errors', sm.errors);
  await sm.ctx.close();

  // ---------------------------------------------------------------- 總務：放行異常
  await L.nav(p, '待門市確認');
  await vis(p, 'pdc-search').fill(poNo);
  await p.getByTestId('pdc-release-' + cB.id).waitFor();
  await L.settle(p);
  await p.getByTestId('pdc-release-' + cB.id).evaluate((el) => el.click());
  await p.getByTestId('pdc-rel-note').fill('已與廠商聯絡，補寄 1 台');
  await L.shot(p, `${SH}/49-release-form.png`, [{ sel: p.getByTestId('pdc-release-form'), n: 1 }, { sel: p.getByTestId('pdc-rel-release'), n: 2 }, { sel: p.getByTestId('pdc-rel-return'), n: 3 }, { sel: p.getByTestId('pdc-rel-submit'), n: 4 }]);
  await p.getByTestId('pdc-rel-submit').evaluate((el) => el.click());
  await p.getByTestId('pdc-notice').filter({ hasText: '已放行' }).waitFor({ timeout: 20000 });

  // 請款單提醒：只請第三次到貨（門市尚未確認）
  const cat = ok(await admin.from('ga_expense_categories').select('id').eq('code', 'EQUIPMENT').single(), '費用類別');
  const pr = await S.fn(ga, 'ga_ws_pay_request_create', { p_payload: { vendor_id: st.vendors.supply, notes: 'GAP1M-直送請款', lines: [{ receipt_id: rc3Id, usage_unit_type: 'STORE', usage_unit_id: st.storeId, expense_category_id: cat.id }] }, p_key: key() });
  const prRow = pr.data || pr;
  await L.nav(p, '請款單');
  await vis(p, 'pr-search').fill(prRow.pr_no);
  const prCard = p.locator('[data-testid="pr-card"]:visible', { hasText: prRow.pr_no });
  await prCard.first().waitFor();
  await prCard.first().getByTestId('open-pr').click();
  await vis(p, 'pe-unconfirmed').waitFor({ timeout: 20000 });
  await L.settle(p);
  await L.shot(p, `${SH}/50-pay-unconfirmed.png`, [{ sel: vis(p, 'pe-unconfirmed'), n: 1 }]);

  // 超過 5 個工作天：總務代確認（原因必填）。示範資料把到貨日往前調。
  const day = (n) => S.taipeiDay(n);
  ok(await admin.from('ga_po_delivery_confirmations').update({ arrived_on: day(-12), due_on: day(-1) }).eq('id', cC.id), '調整到貨日');
  await L.nav(p, '待門市確認');
  await vis(p, 'pdc-search').fill(poNo);
  await p.getByTestId('pdc-check-' + cC.id).waitFor();
  await p.getByTestId('pdc-check-' + cC.id).check();
  await p.getByTestId('pdc-proxy').evaluate((el) => el.click());
  await p.getByTestId('pdc-proxy-submit').evaluate((el) => el.click());
  await p.getByTestId('pdc-proxy-error').waitFor();
  await p.getByTestId('pdc-proxy-reason').fill('已電話向店長確認貨已到、設備可使用');
  await L.shot(p, `${SH}/51-proxy-form.png`, [{ sel: p.getByTestId('pdc-proxy-form'), n: 1 }, { sel: p.getByTestId('pdc-proxy-error'), n: 2 }, { sel: p.getByTestId('pdc-proxy-reason'), n: 3 }, { sel: p.getByTestId('pdc-proxy-submit'), n: 4 }]);
  await p.getByTestId('pdc-proxy-submit').evaluate((el) => el.click());
  await p.getByTestId('pdc-notice').filter({ hasText: '已代確認' }).waitFor({ timeout: 20000 });
  await L.settle(p);
  await L.shot(p, `${SH}/52-pdc-done.png`, [{ sel: p.getByTestId('pdc-notice'), n: 1 }]);

  // 部門收貨人設定（只看，不存檔）
  await vis(p, 'pdc-receivers').click();
  await p.getByTestId('pdc-recv').waitFor();
  const unit = p.getByTestId('pdc-recv-unit');
  await p.waitForFunction(() => (document.querySelector('[data-testid="pdc-recv-unit"]')?.options.length || 0) > 1, null, { timeout: 10000 }).catch(() => undefined);
  const opts = await unit.locator('option').allTextContents();
  if (opts.length > 1) { await unit.selectOption(opts.includes('示範採購部') ? { label: '示範採購部' } : { index: 1 }); await p.getByTestId('pdc-recv-now').waitFor({ timeout: 10000 }).catch(() => undefined); }
  await L.settle(p);
  await L.shot(p, `${SH}/53-dept-receivers.png`, [{ sel: p.getByTestId('pdc-recv-unit'), n: 1 }, { sel: p.getByTestId('pdc-recv-now'), n: 2 }, { sel: p.getByTestId('pdc-recv-search'), n: 3 }]);
  console.log('總務端 errors', g.errors);
  await g.ctx.close();
  if (!shared.browser) await browser.close();
  return { errors };
};
if (require.main === module) module.exports().then((r) => { const all = r.errors.flat(); console.log('console 錯誤共', all.length, all.slice(0, 5)); }).catch((e) => { console.error(e); process.exit(1); });
