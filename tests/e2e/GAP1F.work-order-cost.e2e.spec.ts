import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, stores } from '../support/m7m8-fixtures';
import { cleanupDataF, cleanupPersonasF, gap1fName, mkPersonaF, seedGap1fVendor, seedGap1fWo } from '../support/gap1f-fixtures';
import { noPageOverflow, openGaCenter, openGaSide, shell, visibleHeading } from '../support/g01-ui';
import { gaNav, openAs, openCenter, openWo, realErrors, vis } from '../support/g18-journey';
import type { Persona } from '../support/gaj-fixtures';

// 總務第二批 F 組劇本（規格 5.6 F，角色接力；桌機 project 跑完整劇本，手機 390 project 跑版面與反向檢查）：
//  1. 店長（手機）送需求單：急迫程度只有一般／緊急；選緊急不寫原因被擋、寫原因成功。
//  2. 總務（桌機）受理 → 工單；工單中心緊急置頂標紅；調降為「高」並填預計完工日；填報價 → 填實際金額高於報價被要求寫原因 → 寫原因存成功。
//  3. 工單完成（門市確認完成：以資料庫直接設定，狀態流轉本身由 G18 劇本驗證）後，請款承辦（桌機）開「工單維修費」請款：選費用 → 預覽依廠商＋買受人分組 → 建立草稿 → 送簽 → 送財會 → 標已付款。
//  4. 工單燈號依序「未請款」「已付款」；店長（手機）看工單：沒有金額、廠商、請款燈號，只有保固內外與預計完工日；API 與資料庫層一起反向驗證。
// 資料帶 GAP1F- 標記、帳號 gap1f-test-*，結束只清自己的（ga_dev_cleanup_gap1f）。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const P: Record<string, Persona> = {};
let st: Awaited<ReturnType<typeof stores>>;
let vendor: any;
let wo: any;
let reqId = '';
const title = gap1fName('E2E 冷藏櫃停擺');
const db = () => adminDb() as any;
const N = '/api/workspace/general-affairs';
const isoDay = (plus: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + plus * 86_400_000));

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  await cleanupPersonasF();
  await cleanupDataF();
  st = await stores();
  P.ga = await mkPersonaF('ga');
  P.acct = await mkPersonaF('acct');
  P.store = await mkPersonaF('store', { storeCode: 'ZT01' });
  P.sup = await mkPersonaF('sup');
  vendor = await seedGap1fVendor('e2e');
});
test.afterAll(async () => {
  test.setTimeout(300_000);
  const log = [...(await cleanupDataF()), ...(await cleanupPersonasF(Object.values(P)))];
  expect(log, '清除測試資料與帳號').toEqual([]);
});

test('1. 店長（手機）送需求單：急迫程度只有一般／緊急，緊急必填原因', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '劇本固定使用店長手機＋總務桌機，只在桌機 project 跑一次');
  test.setTimeout(240_000);
  const u = await openAs(browser, P.store.state, 'phone');
  try {
    await openGaCenter(u.page);
    await gaNav(u.page, '新增需求');
    await u.page.getByTestId('type-repair').check();
    if (!(await u.page.getByTestId('f-store').inputValue())) await u.page.getByTestId('f-store').selectOption({ index: 1 });
    await u.page.getByTestId('f-kind').selectOption('UNKNOWN');
    await expect(u.page.getByTestId('f-priority').locator('option')).toHaveText(['一般', '緊急']); // 門市沒有低、高
    await u.page.getByTestId('f-title').fill(title);
    await u.page.getByTestId('f-description').fill('冷藏櫃壓縮機不動，裡面的貨快壞了');
    await u.page.getByTestId('f-priority').selectOption('urgent');
    await u.page.getByTestId('create-submit').click();
    await expect(u.page.getByText('選「緊急」必須寫一句原因').first()).toBeVisible(); // 沒寫原因被擋
    expect((await db().from('ga_service_requests').select('id').eq('title', title)).data).toHaveLength(0);
    await u.page.getByTestId('f-urgent-reason').fill('冷藏櫃停擺，藥品要冷藏');
    await u.page.getByTestId('create-submit').click();
    await expect.poll(async () => ((await db().from('ga_service_requests').select('id,priority,urgent_reason').eq('title', title)).data || []).length, { timeout: 20_000 }).toBe(1);
    const row = (await db().from('ga_service_requests').select('id,priority,urgent_reason').eq('title', title).single()).data;
    expect(row).toMatchObject({ priority: 'urgent', urgent_reason: '冷藏櫃停擺，藥品要冷藏' });
    reqId = row.id;
    expect(realErrors(u.errors)).toEqual([]);
  } finally {
    await u.ctx.close();
  }
});

test('2. 總務受理轉工單：緊急置頂標紅、調降為高並填預計完工日、填報價與實際金額（超報價要寫原因）', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '桌機 project 跑一次');
  test.setTimeout(300_000);
  // 受理（需求單工作台的流程由 G14～G18 劇本驗證）：以總務身分呼叫資料庫函式
  const q = (await db().from('ga_service_requests').select('updated_at').eq('id', reqId).single()).data;
  const acc = await callFn((P.ga as any).client, 'ga_ws_req_accept', { p_id: reqId, p_expected_updated_at: q.updated_at, p_route: 'REPAIR_DISPATCH', p_role: 'GENERAL_AFFAIRS', p_assignee_user: null, p_assignee_name: null, p_internal_note: null });
  expect(acc.ok, JSON.stringify(acc)).toBe(true);
  wo = (await db().from('maintenance_requests').select('*').eq('id', acc.data.maintenance_request_id).single()).data;
  expect(wo).toMatchObject({ priority: 'urgent', urgent_reason: '冷藏櫃停擺，藥品要冷藏' });

  const u = await openAs(browser, P.ga.state, 'desktop');
  try {
    await openCenter(u.page);
    await vis(u.page, 'wob-search').fill(title);
    await expect(vis(u.page, 'wob-card')).toHaveCount(1);
    await expect(vis(u.page, 'wob-pin')).toHaveText('緊急'); // 緊急置頂標紅
    await vis(u.page, 'wob-open').first().click();
    await expect(vis(u.page, 'wo-detail')).toBeVisible();
    await expect(vis(u.page, 'wo-priority')).toContainText('冷藏櫃停擺，藥品要冷藏');
    // 調降為「高」、填預計完工日（留紀錄）
    await vis(u.page, 'wos-priority').selectOption('high');
    await vis(u.page, 'wos-date').fill(isoDay(7));
    await vis(u.page, 'wos-save').click();
    await expect(vis(u.page, 'wos-saved')).toBeVisible();
    expect((await db().from('maintenance_requests').select('priority,expected_done_date').eq('id', wo.id).single()).data).toEqual({ priority: 'high', expected_done_date: isoDay(7) });
    const ev = (await db().from('ga_work_order_cost_events').select('event_type').eq('wo_id', wo.id)).data.map((x: any) => x.event_type);
    expect(ev).toEqual(expect.arrayContaining(['priority_change', 'expected_date']));
    // 維修費用：報價 1,000（含稅）
    await expect(vis(u.page, 'woc')).toBeVisible();
    await vis(u.page, 'woc-tab-quote').click();
    await vis(u.page, 'woc-add').click();
    const addFee = async (item: string, amount: string, over?: string) => {
      await vis(u.page, 'woc-vendor-search').fill(vendor.name);
      await expect(u.page.locator(`[data-testid="woc-vendor"] option[value="${vendor.id}"]`)).toHaveCount(1, { timeout: 15_000 });
      await vis(u.page, 'woc-vendor').selectOption(vendor.id);
      await vis(u.page, 'woc-item').fill(item);
      await vis(u.page, 'woc-amount').fill(amount);
      await vis(u.page, 'woc-mode').selectOption('INCLUDED');
      await expect(vis(u.page, 'woc-split')).toContainText('合計');
      if (over !== undefined) {
        await expect(vis(u.page, 'woc-over-hint')).toBeVisible(); // 實際高於報價：要求寫一句原因
        await vis(u.page, 'woc-save').click();
        await expect(vis(u.page, 'woc-form-error')).toContainText('超過報價'); // 沒寫原因被擋
        await vis(u.page, 'woc-over-field').fill(over);
      }
      await vis(u.page, 'woc-save').click();
      await expect(u.page.locator('dialog[open]')).toHaveCount(0);
    };
    await addFee('報價：更換壓縮機', '1000');
    await expect(vis(u.page, 'woc-total')).toContainText('1,000');
    await vis(u.page, 'woc-tab-actual').click();
    await vis(u.page, 'woc-add').click();
    await addFee('壓縮機與工資', '1200', '多換了一個啟動器');
    await expect(vis(u.page, 'woc-over-reason')).toContainText('多換了一個啟動器');
    const head = (await db().from('ga_work_order_cost_heads').select('quote_total,actual_total,over_quote_reason').eq('wo_id', wo.id).single()).data;
    expect(head).toMatchObject({ quote_total: 1000, actual_total: 1200, over_quote_reason: '多換了一個啟動器' });
    expect(realErrors(u.errors)).toEqual([]);
  } finally {
    await u.ctx.close();
  }
});

test('3. 工單完成後，請款承辦開「工單維修費」請款：選費用 → 預覽分組 → 建草稿 → 送簽 → 送財會 → 標已付款；工單燈號隨之變化', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '桌機 project 跑一次');
  test.setTimeout(400_000);
  // 門市確認完成（G18 劇本驗證過狀態流轉，這裡直接設定結果）
  await db().from('maintenance_requests').update({ status: 'COMPLETED', progress_stage: 'WAITING_STORE_CONFIRMATION', completed_at: new Date().toISOString(), completion_method: 'STORE_CONFIRMED' }).eq('id', wo.id);
  const light = async () => (await callFn((P.ga as any).client, 'ga_ws_wo_list', { p_filters: { q: title }, p_page: 1, p_page_size: 5 })).data.rows[0];
  expect((await light()).pay_light).toBe('NONE');

  const u = await openAs(browser, P.acct.state, 'desktop');
  try {
    await openGaCenter(u.page);
    await gaNav(u.page, '請款單');
    await expect(visibleHeading(u.page, '請款單')).toBeVisible();
    await expect(vis(u.page, 'new-pr-wo')).toBeEnabled();
    await vis(u.page, 'new-pr-wo').click();
    await expect(vis(u.page, 'wp-pick')).toBeVisible();
    await vis(u.page, 'wp-search').fill(title);
    await vis(u.page, 'wp-search-btn').click();
    await expect(vis(u.page, 'wp-fee')).toHaveCount(1);
    await expect(vis(u.page, 'wp-fee').first()).toContainText('1,200');
    await vis(u.page, 'wp-check').first().check();
    await vis(u.page, 'wp-preview').click();
    await expect(vis(u.page, 'wp-group')).toHaveCount(1);
    await expect(vis(u.page, 'wp-will-create')).toContainText('1 張');
    await vis(u.page, 'wp-create').click();
    // 建立成功後自動開啟這張請款單草稿
    await expect(vis(u.page, 'wp-status')).toHaveText('草稿', { timeout: 30_000 });
    await expect(vis(u.page, 'wp-wo-line')).toHaveCount(1);
    await expect(vis(u.page, 'wp-total')).toContainText('1,200');
    const pr = (await db().from('ga_payment_requests').select('id,pr_no,source,status').eq('vendor_id', vendor.id).single()).data;
    expect(pr).toMatchObject({ source: 'WORK_ORDER', status: 'DRAFT' });
    const clickAct = async (a: string, status: string, fill?: () => Promise<void>) => {
      await vis(u.page, `wp-act-${a}`).click();
      if (fill) await fill();
      await vis(u.page, 'wp-act-confirm').click();
      await expect(vis(u.page, 'wp-status')).toHaveText(status, { timeout: 20_000 });
    };
    await clickAct('submit', '待送簽');
    expect((await light()).pay_light).toBe('IN_REQUEST');
    await clickAct('send_finance', '已送財會');
    await clickAct('mark_paid', '已付款');
    expect((await db().from('ga_payment_requests').select('status,amount_total').eq('id', pr.id).single()).data).toMatchObject({ status: 'PAID', amount_total: 1200 });
    expect((await light()).pay_light).toBe('PAID');
    // 列印明細版看得到工單明細
    await vis(u.page, 'wp-print-detail').click();
    await expect(vis(u.page, 'pp-sheet')).toBeVisible();
    await expect(vis(u.page, 'pp-source')).toHaveText('工單維修費');
    await expect(vis(u.page, 'pp-line')).toHaveCount(1);
    expect(realErrors(u.errors)).toEqual([]);
  } finally {
    await u.ctx.close();
  }
  // 總務：工單中心燈號與詳情
  const g = await openAs(browser, P.ga.state, 'desktop');
  try {
    await openCenter(g.page);
    await vis(g.page, 'wob-search').fill(title);
    await expect(vis(g.page, 'wob-light')).toHaveText('已付款');
    await vis(g.page, 'wob-open').first().click();
    await expect(vis(g.page, 'woc-light')).toHaveText('已付款');
    expect(realErrors(g.errors)).toEqual([]);
  } finally {
    await g.ctx.close();
  }
});

test('4. 反向：店長（手機）、督導看工單：沒有金額、廠商、請款燈號與維修費用區塊；API 與資料庫層也沒有', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440', '桌機 project 跑一次');
  test.setTimeout(240_000);
  for (const who of ['store', 'sup'] as const) {
    const u = await openAs(browser, P[who].state, who === 'store' ? 'phone' : 'desktop');
    try {
      await openCenter(u.page);
      await vis(u.page, 'wob-search').fill(title);
      await expect(vis(u.page, 'wob-card')).toHaveCount(1);
      await expect(vis(u.page, 'wob-light')).toHaveCount(0);
      await expect(vis(u.page, 'wob-cost-missing-chip')).toHaveCount(0);
      await expect(vis(u.page, 'wob-paylight')).toHaveCount(0);
      await expect(vis(u.page, 'wob-cost-missing')).toHaveCount(0);
      await vis(u.page, 'wob-open').first().click();
      await expect(vis(u.page, 'wo-detail')).toBeVisible();
      await expect(vis(u.page, 'woc')).toHaveCount(0);
      await expect(vis(u.page, 'wo-vendor')).toHaveCount(0);
      await expect(vis(u.page, 'wo-expected')).toContainText(isoDay(7)); // 預計完工日門市看得到
      await expect(vis(u.page, 'wo-warranty')).toContainText('無法判斷');
      const body = await u.page.locator('body').innerText();
      expect(body).not.toContain(vendor.name);
      expect(body).not.toMatch(/1,200|1,000/);
      if (who === 'store') expect(await noPageOverflow(u.page)).toBe(true);
      expect(realErrors(u.errors)).toEqual([]);
    } finally {
      await u.ctx.close();
    }
    const r = await P[who].api.get(`${N}/work-orders/${wo.id}`);
    expect(r.status()).toBe(200);
    const json = await r.json();
    const txt = JSON.stringify(json);
    expect(txt).not.toContain(vendor.name);
    expect('cost' in json.data, '詳情沒有維修費用區塊').toBe(false);
    expect(json.page_abilities.cost.canView).toBe(false);
    expect(txt).not.toContain('vendor_id');
    expect(txt).not.toMatch(/quote_total|actual_total|pay_light/);
    expect((await P[who].api.get(`${N}/work-order-costs/${wo.id}`)).status()).toBe(403);
    expect((await P[who].api.get(`${N}/work-order-costs/claimable`)).status()).toBe(403);
    for (const t of ['ga_work_order_fees', 'ga_work_order_cost_heads', 'ga_payment_request_wo_lines', 'ga_work_order_cost_events']) {
      expect((await (P[who] as any).client.from(t).select('*').limit(1)).error, `${who} 直接查 ${t}`).toBeTruthy();
    }
  }
});

test('手機 390：總務的維修費用區塊與請款承辦的建立頁可用、不橫向捲動；店長看不到金額', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', '只在手機 project 跑');
  test.setTimeout(300_000);
  const store = st.ZT01.id;
  const mw = await seedGap1fWo({ storeId: store, reportedBy: P.store.id, suffix: 'm390', status: 'COMPLETED' });
  const f = await callFn((P.ga as any).client, 'ga_ws_wo_fee_save', { p_wo: mw.id, p_payload: { kind: 'ACTUAL', vendor_id: vendor.id, item_name: '手機版測試費用', amount_untaxed: 500, tax_amount: 25 } });
  expect(f.ok, JSON.stringify(f)).toBe(true);
  const g = await openAs(browser, P.ga.state, 'phone');
  try {
    await openCenter(g.page);
    await vis(g.page, 'wob-search').fill(mw.title);
    await expect(vis(g.page, 'wob-card')).toHaveCount(1);
    await vis(g.page, 'wob-open').first().click();
    await expect(vis(g.page, 'woc')).toBeVisible();
    await expect(vis(g.page, 'woc-fee')).toHaveCount(1);
    await expect(vis(g.page, 'woc-fee').first()).toContainText('525');
    await vis(g.page, 'woc-add').click();
    await expect(g.page.locator('dialog[open]')).toBeVisible();
    expect(await noPageOverflow(g.page)).toBe(true);
    await vis(g.page, 'woc-cancel').click();
    expect(await noPageOverflow(g.page)).toBe(true);
    expect(realErrors(g.errors)).toEqual([]);
  } finally {
    await g.ctx.close();
  }
  const a = await openAs(browser, P.acct.state, 'phone');
  try {
    await openGaCenter(a.page);
    await gaNav(a.page, '請款單');
    await vis(a.page, 'new-pr-wo').click();
    await expect(vis(a.page, 'wp-pick')).toBeVisible();
    await vis(a.page, 'wp-search').fill(mw.title);
    await vis(a.page, 'wp-search-btn').click();
    await expect(vis(a.page, 'wp-fee')).toHaveCount(1);
    await vis(a.page, 'wp-check').first().check();
    await vis(a.page, 'wp-preview').click();
    await expect(vis(a.page, 'wp-group')).toHaveCount(1);
    expect(await noPageOverflow(a.page)).toBe(true);
    expect(realErrors(a.errors)).toEqual([]);
  } finally {
    await a.ctx.close();
  }
  const s = await openAs(browser, P.store.state, 'phone');
  try {
    await openCenter(s.page);
    await vis(s.page, 'wob-search').fill(mw.title);
    await vis(s.page, 'wob-open').first().click();
    await expect(vis(s.page, 'wo-detail')).toBeVisible();
    await expect(vis(s.page, 'woc')).toHaveCount(0);
    expect(await s.page.locator('body').innerText()).not.toContain('手機版測試費用');
    expect(await noPageOverflow(s.page)).toBe(true);
  } finally {
    await s.ctx.close();
  }
});

void shell;
void openGaSide;
