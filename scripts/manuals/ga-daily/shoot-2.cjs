'use strict';
// 總務日常作業手冊截圖 第 2 章：工單維修金額與轉請款。
// 前置：prepare.cjs（只連 DEV，資料帶 GAP1M- 標記）。流程：店長（手機）送緊急需求 → 總務受理、填預計完工日、報價與實際（超報價原因）
// → 送門市確認、店長確認完成 → 請款承辦選工單費用轉請款 → 請款單走到已付款 → 工單列表看請款燈號；最後看店長畫面（沒有金額與廠商）。
const L = require('./lib.cjs');
const S = require('./seed-lib.cjs');
const { admin, ok, key } = S;
const SH = 'shots';
const vis = (page, id) => page.getByTestId(id).locator('visible=true').first();
async function openWo(p, term) {
  await p.getByTestId('wob-search').locator('visible=true').first().fill(term);
  const card = p.locator('[data-testid="wob-card"]:visible', { hasText: term }).first();
  await card.waitFor();
  await card.locator('[data-testid="wob-open"]').click();
  await p.getByTestId('wo-detail').locator('visible=true').first().waitFor();
}
const TITLE = 'GAP1M-冷藏櫃壓縮機停擺';

async function seedWo(st, o) {
  let reqId = null;
  if (o.equipmentId) {
    reqId = ok(await admin.from('ga_service_requests').insert({ store_id: st.storeId, created_by: S.accounts().sm.id, request_type: 'REPAIR', title: o.title, description: o.description || '示範工單', resource_type: 'EQUIPMENT', equipment_id: o.equipmentId, main_status: 'ACCEPTED' }).select('id').single(), '建立需求單').id;
  }
  const status = o.status || 'ACCEPTED';
  const wo = ok(await admin.from('maintenance_requests').insert({
    store_id: st.storeId, title: o.title, description: o.description || '示範工單', reported_by: S.accounts().sm.id, reporter_name: '林志明', status, priority: o.priority || 'normal',
    progress_stage: status === 'COMPLETED' ? 'WAITING_STORE_CONFIRMATION' : 'INITIAL_REVIEW', ga_service_request_id: reqId,
    ...(status === 'COMPLETED' ? { completed_at: new Date().toISOString(), completion_method: 'STORE_CONFIRMED' } : {}),
    ...(o.expected ? { expected_done_date: o.expected } : {}),
  }).select('*').single(), '建立工單');
  if (reqId) ok(await admin.from('ga_service_requests').update({ maintenance_request_id: wo.id }).eq('id', reqId), '連結需求單與工單');
  return { ...wo, request_id: reqId };
}

module.exports = async function stage2(shared = {}) {
  const errors = [];
  const browser = shared.browser || (await L.chromium.launch());
  const st = S.loadState();
  const ga = await S.clientFor('ga');
  const storeLabel = /示範中山店/;

  // ---------------------------------------------------------------- 底稿工單（其他兩張：一般單逾期、已完成未填金額；保固內的叫號螢幕）
  await seedWo(st, { title: 'GAP1M-後場照明燈管閃爍', priority: 'normal', expected: S.taipeiDay(-3), description: '後場兩支燈管一直閃' });
  await seedWo(st, { title: 'GAP1M-冷凍櫃門把鬆脫', status: 'COMPLETED', description: '門把鬆了，已鎖緊' });
  const woW = await seedWo(st, { title: 'GAP1M-叫號螢幕黑屏', equipmentId: st.eq.inWarranty, status: 'COMPLETED', description: '螢幕突然黑屏' });

  // ---------------------------------------------------------------- 店長（手機）送緊急需求
  const sm = await L.openAs('sm', { mobile: true, browser });
  errors.push(sm.errors);
  let p = sm.page;
  await L.enterGa(p);
  await L.nav(p, '新增需求');
  await p.getByTestId('type-repair').check();
  if (!(await p.getByTestId('f-store').inputValue())) await p.getByTestId('f-store').selectOption({ index: 1 });
  await p.getByTestId('f-kind').selectOption('UNKNOWN');
  await p.getByTestId('f-title').fill(TITLE);
  await p.getByTestId('f-description').fill('冷藏櫃壓縮機不動，裡面的藥品要冷藏，需要盡快處理');
  await p.getByTestId('f-priority').selectOption('urgent');
  await p.getByTestId('create-submit').click();
  await p.getByText('選「緊急」必須寫一句原因').first().waitFor();
  await p.getByTestId('f-urgent-reason').fill('冷藏櫃停擺，藥品要冷藏');
  await p.getByTestId('f-priority').scrollIntoViewIfNeeded();
  await L.shot(p, `${SH}/20-store-urgent-phone.png`, [{ sel: p.getByTestId('f-priority'), n: 1 }, { sel: p.getByTestId('f-urgent-reason'), n: 2 }, { sel: p.getByTestId('create-submit'), n: 3 }]);
  await p.getByTestId('create-submit').click();
  let req;
  for (let i = 0; i < 40 && !req; i += 1) { await p.waitForTimeout(500); req = (await admin.from('ga_service_requests').select('id,updated_at,request_no').eq('title', TITLE)).data?.[0]; }
  if (!req) throw new Error('需求單沒有建立成功');
  await p.waitForLoadState('networkidle').catch(() => {});
  await sm.ctx.close();

  // 總務受理（需求單工作台流程不是本章重點，用資料庫函式）→ 工單
  const acc = await S.fn(ga, 'ga_ws_req_accept', { p_id: req.id, p_expected_updated_at: req.updated_at, p_route: 'REPAIR_DISPATCH', p_role: 'GENERAL_AFFAIRS', p_assignee_user: null, p_assignee_name: null, p_internal_note: null });
  const woId = acc.maintenance_request_id || (await admin.from('ga_service_requests').select('maintenance_request_id').eq('id', req.id).single()).data.maintenance_request_id;
  S.patchState({ woId, reqId: req.id, reqNo: req.request_no, woWId: woW.id });

  // ---------------------------------------------------------------- 總務（桌機）
  const g = await L.openAs('ga', { browser });
  errors.push(g.errors);
  p = g.page;
  await L.enterGa(p);
  await L.nav(p, '工單中心');
  await vis(p, 'wob-store').waitFor();
  await vis(p, 'wob-store').selectOption({ label: /示範中山店/ }).catch(async () => {
    const opts = await vis(p, 'wob-store').locator('option').allTextContents();
    const hit = opts.find((t) => /示範中山店/.test(t));
    await vis(p, 'wob-store').selectOption({ label: hit });
  });
  await L.settle(p);
  await p.evaluate(() => window.scrollTo(0, 470));
  await L.shot(p, `${SH}/21-wo-list.png`, [
    { sel: p.locator('[data-testid="wob-card"]:visible').first(), n: 1 },
    { sel: vis(p, 'wob-priority'), n: 2 },
    { sel: p.locator('[data-testid="wob-expected"]:visible').first(), n: 3 },
    { sel: p.locator('[data-testid="wob-cost-missing-chip"]:visible').first(), n: 4 },
  ]);

  // 工單詳情：急迫程度與預計完工日
  await openWo(p, '冷藏櫃壓縮機');
  await vis(p, 'wo-schedule').scrollIntoViewIfNeeded();
  await vis(p, 'wos-date').fill(S.taipeiDay(7));
  await L.shot(p, `${SH}/22-schedule.png`, [{ sel: vis(p, 'wos-priority'), n: 1 }, { sel: vis(p, 'wos-date'), n: 2 }, { sel: vis(p, 'wos-save'), n: 3 }]);
  await vis(p, 'wos-save').click();
  await vis(p, 'wos-saved').waitFor();

  // 維修費用：報價（一筆）
  await vis(p, 'woc').scrollIntoViewIfNeeded();
  await vis(p, 'woc-tab-quote').click();
  await vis(p, 'woc-add').click();
  const vendorName = st.repairVendorName;
  const addFee = async (item, amount, over) => {
    await vis(p, 'woc-vendor-search').fill(vendorName.replace('GAP1M-', ''));
    await p.locator(`[data-testid="woc-vendor"] option[value="${st.vendors.repair}"]`).waitFor({ state: 'attached', timeout: 15000 });
    await vis(p, 'woc-vendor').selectOption(st.vendors.repair);
    await vis(p, 'woc-item').fill(item);
    await vis(p, 'woc-amount').fill(amount);
    await vis(p, 'woc-mode').selectOption('INCLUDED');
    return over;
  };
  await addFee('更換壓縮機（報價）', '1000');
  await L.shot(p, `${SH}/23-fee-form.png`, [{ sel: vis(p, 'woc-vendor'), n: 1 }, { sel: vis(p, 'woc-item'), n: 2 }, { sel: vis(p, 'woc-amount'), n: 3 }, { sel: vis(p, 'woc-mode'), n: 4 }]);
  await vis(p, 'woc-save').click();
  await p.locator('dialog[open]').waitFor({ state: 'detached' });
  await L.settle(p);
  // 實際金額：1,200 超過報價 1,000 → 要寫原因
  await vis(p, 'woc-tab-actual').click();
  await vis(p, 'woc-add').click();
  await addFee('壓縮機與工資', '1200');
  await vis(p, 'woc-over-hint').waitFor();
  await vis(p, 'woc-save').click();
  await vis(p, 'woc-form-error').waitFor();
  await vis(p, 'woc-over-field').fill('多換了一個啟動器');
  await L.shot(p, `${SH}/24-over-quote.png`, [{ sel: vis(p, 'woc-over-hint'), n: 1 }, { sel: vis(p, 'woc-form-error'), n: 2 }, { sel: vis(p, 'woc-over-field'), n: 3 }]);
  await vis(p, 'woc-save').click();
  await p.locator('dialog[open]').waitFor({ state: 'detached' });
  await L.settle(p);
  await vis(p, 'woc').scrollIntoViewIfNeeded();
  await L.shot(p, `${SH}/25-cost-summary.png`, [{ sel: vis(p, 'woc-warranty'), n: 1 }, { sel: vis(p, 'woc-tab-quote'), n: 2 }, { sel: vis(p, 'woc-total'), n: 3 }, { sel: vis(p, 'woc-over-reason'), n: 4 }]);

  // 保固內的工單：預設 0，要勾「保固內仍收費」才能填金額
  await vis(p, 'wo-back').click({ timeout: 1500 }).catch(() => undefined);
  await openWo(p, '叫號螢幕');
  await vis(p, 'woc').waitFor();
  await vis(p, 'woc-tab-actual').click();
  await vis(p, 'woc-warranty-box').scrollIntoViewIfNeeded();
  await L.shot(p, `${SH}/26-warranty-in.png`, [{ sel: vis(p, 'woc-warranty'), n: 1 }, { sel: vis(p, 'woc-warranty-box'), n: 2 }]);

  // 送門市確認（資料庫函式）→ 店長（手機）確認完成
  const cur = async () => (await admin.from('ga_service_requests').select('updated_at').eq('id', req.id).single()).data.updated_at;
  await S.fn(ga, 'ga_ws_req_transition', { p_id: req.id, p_action: 'update_progress', p_expected_updated_at: await cur(), p_payload: {} });
  await S.fn(ga, 'ga_ws_req_transition', { p_id: req.id, p_action: 'request_store_confirmation', p_expected_updated_at: await cur(), p_payload: {} });
  await g.ctx.close();

  const s2 = await L.openAs('sm', { mobile: true, browser });
  errors.push(s2.errors);
  p = s2.page;
  await L.enterGa(p);
  await L.nav(p, '我的追蹤');
  await p.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first().fill(req.request_no);
  const card = p.locator('[data-testid="mr-card"]:visible', { hasText: req.request_no });
  await card.getByTestId('open-detail').click();
  await L.dialog(p).getByTestId('request-detail').waitFor();
  await L.settle(p);
  await L.shot(p, `${SH}/27-store-confirm-phone.png`, [{ sel: L.dialog(p).getByTestId('detail-status'), n: 1 }, { sel: L.dialog(p).getByTestId('act-confirm_complete'), n: 2 }]);
  await L.dialog(p).getByTestId('act-confirm_complete').evaluate((el) => el.click());
  await L.dialog(p).getByTestId('action-form').waitFor();
  await L.dialog(p).getByTestId('f-note').fill('冷藏櫃恢復正常，謝謝');
  await L.dialog(p).getByTestId('action-submit').evaluate((el) => el.click());
  await L.dialog(p).getByTestId('detail-notice').waitFor({ timeout: 20000 }).catch(() => undefined);
  await L.settle(p);
  await L.shot(p, `${SH}/27b-store-confirmed-phone.png`, [{ sel: L.dialog(p).getByTestId('detail-status'), n: 1 }]);
  await L.dialog(p).getByTestId('detail-close').evaluate((el) => el.click());
  await p.locator('dialog[open]').waitFor({ state: 'detached', timeout: 10000 }).catch(() => p.keyboard.press('Escape'));
  // 店長看工單：有預計完工日與保固內外，沒有金額與廠商
  await L.nav(p, '工單中心');
  await openWo(p, '冷藏櫃壓縮機');
  await L.settle(p);
  await vis(p, 'wo-expected').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await L.shot(p, `${SH}/28-store-wo-phone.png`, [{ sel: vis(p, 'wo-expected'), n: 1 }, { sel: vis(p, 'wo-warranty'), n: 2 }]);
  const bodyText = await p.locator('body').innerText();
  const leak = /1,200|1,000|2,040|大安維修行/.test(bodyText);
  console.log('店長畫面是否出現金額或廠商：', leak);
  if (leak) errors.push(['店長畫面出現金額或廠商']);
  await s2.ctx.close();

  // ---------------------------------------------------------------- 總務：選工單轉請款
  const g2 = await L.openAs('ga', { browser });
  errors.push(g2.errors);
  p = g2.page;
  await L.enterGa(p);
  await L.nav(p, '請款單');
  await vis(p, 'new-pr-wo').waitFor();
  await L.settle(p);
  await L.shot(p, `${SH}/29-new-pr-menu.png`, [{ sel: vis(p, 'new-pr-wo'), n: 1 }]);
  await vis(p, 'new-pr-wo').click();
  await vis(p, 'wp-pick').waitFor();
  await vis(p, 'wp-search').fill('冷藏櫃壓縮機');
  await vis(p, 'wp-search-btn').click();
  await p.locator('[data-testid="wp-fee"]:visible').first().waitFor();
  await p.locator('[data-testid="wp-check"]:visible').first().check();
  await L.shot(p, `${SH}/30-wo-pay-pick.png`, [{ sel: vis(p, 'wp-search'), n: 1 }, { sel: p.locator('[data-testid="wp-fee"]:visible').first(), n: 2 }, { sel: vis(p, 'wp-preview'), n: 3 }]);
  await vis(p, 'wp-preview').click();
  await vis(p, 'wp-group').waitFor();
  await L.settle(p);
  await L.shot(p, `${SH}/31-wo-pay-preview.png`, [{ sel: vis(p, 'wp-group'), n: 1 }, { sel: vis(p, 'wp-will-create'), n: 2 }, { sel: vis(p, 'wp-create'), n: 3 }]);
  await vis(p, 'wp-create').click();
  await vis(p, 'wp-status').waitFor({ timeout: 30000 });
  await L.settle(p);
  await L.shot(p, `${SH}/32-wo-pay-draft.png`, [{ sel: vis(p, 'wp-status'), n: 1 }, { sel: vis(p, 'wp-wo-lines'), n: 2 }, { sel: vis(p, 'wp-actions-box'), n: 3 }]);
  const clickAct = async (act, status) => {
    await vis(p, `wp-act-${act}`).click();
    await vis(p, 'wp-act-confirm').click();
    await p.waitForFunction((s) => [...document.querySelectorAll('[data-testid="wp-status"]')].some((e) => e.textContent.trim() === s), status, { timeout: 25000 });
  };
  await clickAct('submit', '待送簽');
  await L.shot(p, `${SH}/33-wo-pay-submitted.png`, [{ sel: vis(p, 'wp-status'), n: 1 }, { sel: vis(p, 'wp-actions-box'), n: 2 }]);
  await clickAct('send_finance', '已送財會');
  await clickAct('mark_paid', '已付款');
  console.log('總務端 errors', g2.errors);

  // 工單列表的請款燈號
  await L.nav(p, '工單中心');
  await vis(p, 'wob-search').fill('冷藏櫃壓縮機');
  await p.locator('[data-testid="wob-card"]:visible', { hasText: '冷藏櫃壓縮機' }).first().waitFor();
  await L.settle(p);
  await L.shot(p, `${SH}/34-wo-pay-light.png`, [{ sel: p.locator('[data-testid="wob-light"]:visible').first(), n: 1 }, { sel: vis(p, 'wob-paylight'), n: 2 }]);
  await g2.ctx.close();
  if (!shared.browser) await browser.close();
  return { errors };
};
if (require.main === module) module.exports().then((r) => { const all = r.errors.flat(); console.log('console 錯誤共', all.length, all.slice(0, 5)); }).catch((e) => { console.error(e); process.exit(1); });
