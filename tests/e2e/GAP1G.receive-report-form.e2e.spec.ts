import { expect, type Browser, type Page, test } from '@playwright/test';
import { loginAs } from '../support/auth';
import { gaNavTo, openGaCenter } from '../support/g01-ui';

// 手機（390×844）兩個畫面問題的回歸，只跑 mobile-390；清單與明細一律用假回應，不寫任何資料。
//  A. 待收貨展開「回報異常」表單時，底部確認列不可蓋住「送出異常回報」；取消後底部列恢復、勾選與備註保留。
//  B. 沒有工單權限的人開需求單詳情，不可發出 work-orders 請求（伺服端會回 403）。
test.use({ viewport: { width: 390, height: 844 }, actionTimeout: 20_000 });
test.beforeEach(({}, testInfo) => { test.skip(testInfo.project.name !== 'mobile-390', '手機版面，只在 mobile-390 跑'); });

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** 開一個已登入的頁面，並把 session 的頁面能力改成指定值（其餘沿用真實回應）。 */
async function open(browser: Browser, capabilities: Record<string, boolean>) {
  const ctx = await loginAs(browser, 'admin');
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(/\/api\/workspace\/session(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    Object.assign(body.capabilities, capabilities);
    // 側欄由伺服端決定：測試帳號沒有的入口（待收貨）在這裡補上
    if (capabilities.gaPoReceive) body.gaNavigation = [{ id: 'operations', label: '作業管理', items: [{ id: 'po-receive-new', label: '待收貨', kind: 'ga-po-receive' }] }];
    await route.fulfill({ response: res, json: body });
  });
  return { ctx, page };
}

const delivery = (n: number) => ({
  id: `row-${n}`, po_no: `PO-TEST-${n}`, dest_label: '測試門市', arrived_on: '2026-01-05', due_on: '2026-01-12', status: 'PENDING', status_label: '待確認',
  remaining_days: 3, proxy_due: false, can_confirm: true, can_report: true, items: [{ item_name: '測試品項', qty: 1, asset_codes: [] }],
});

/** 元素中心點最上層的東西就是它自己（或它的子元素），代表沒有被蓋住。 */
const uncovered = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => {
  const r = el.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return r.top >= 0 && r.bottom <= window.innerHeight && !!top && el.contains(top);
});

test('A. 回報異常表單：送出鈕沒被蓋住；取消後底部列恢復、勾選與備註保留；清單重載後不卡住', async ({ browser }) => {
  const { ctx, page } = await open(browser, { gaCenter: true, gaPoReceive: true });
  let rows = [1, 2, 3, 4].map(delivery);
  let offline = false;
  await page.route(/\/api\/workspace\/general-affairs\/po-delivery\?status=/, (route) =>
    offline ? route.abort() : route.fulfill(json({ data: { rows, summary: { open: rows.length, proxy_due: 0, reported: 0 }, is_ga: false, can_manage: false, today: '2026-01-06', calendar_years_missing: [] } })));
  try {
    await openGaCenter(page);
    await gaNavTo(page, '待收貨');
    await expect(page.getByTestId('pr-bar')).toBeVisible();
    await page.getByTestId('pr-check-row-1').check();
    await page.getByTestId('pr-note').fill('已貼好標籤');
    for (const id of ['row-1', 'row-2', 'row-4']) {
      await page.getByTestId('pr-report-' + id).click();
      await expect(page.getByTestId('pr-report-text-input')).toBeFocused();
      await expect(page.getByTestId('pr-bar')).toHaveCount(0);
      await expect.poll(() => uncovered(page, 'pr-report-submit'), { message: `${id} 的送出鈕不可被蓋住` }).toBe(true);
    }
    await page.getByTestId('pr-report-form-row-4').getByRole('button', { name: '取消' }).click();
    await expect(page.getByTestId('pr-bar')).toBeVisible();
    await expect(page.getByTestId('pr-check-row-1')).toBeChecked();
    await expect(page.getByTestId('pr-note')).toHaveValue('已貼好標籤');
    // 表單開著時重載失敗再成功：表單與已打的說明要回來
    await page.getByTestId('pr-report-row-2').click();
    await page.getByTestId('pr-report-text-input').fill('外箱破損');
    offline = true;
    await page.getByTestId('pr-tab-open').click();
    await expect(page.getByTestId('pr-row')).toHaveCount(0);
    offline = false;
    await page.getByTestId('pr-tab-open').click();
    await expect(page.getByTestId('pr-report-text-input')).toHaveValue('外箱破損');
    // 表單開著時清單重載、那一列不見了：底部列要回來
    await expect(page.getByTestId('pr-bar')).toHaveCount(0);
    rows = rows.filter((r) => r.id !== 'row-2');
    await page.getByTestId('pr-tab-open').click();
    await expect(page.getByTestId('pr-row')).toHaveCount(3);
    await expect(page.getByTestId('pr-bar')).toBeVisible();
    await expect(page.getByTestId('pr-check-row-1')).toBeChecked();
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await ctx.close();
  }
});

for (const allowed of [false, true]) {
  test(`B. 需求單詳情：${allowed ? '有工單權限時照常讀工單摘要' : '沒有工單權限時不發出 work-orders 請求'}`, async ({ browser }) => {
    const { ctx, page } = await open(browser, { gaCenter: true, gaMyReports: true, gaWorkOrders: allowed });
    const row = {
      id: 'req-1', request_no: 'REQ-TEST-1', title: '測試需求', request_type: 'MAINTENANCE', main_status: 'IN_PROGRESS', maintenance_request_id: 'wo-1',
      store: { store_code: 'T001', store_name: '測試門市', short_name: '測試店' }, created_at: '2026-01-05T01:00:00Z', updated_at: '2026-01-05T01:00:00Z', reported_on: '2026-01-05',
    };
    const workOrderCalls: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/general-affairs/work-orders/wo-1')) workOrderCalls.push(r.url()); });
    await page.route(/\/general-affairs\/reports\/mine/, (route) => route.fulfill(json({ data: [row], total: 1, stats: {}, permissions: { stores: [] } })));
    await page.route(/\/general-affairs\/requests\/req-1/, (route) => route.fulfill(json({ data: row, events: [], comments: [], abilities: {}, purchase_orders: [], fulfillment: null })));
    await page.route(/\/general-affairs\/work-orders\/wo-1/, (route) => route.fulfill(json({ data: { work_order: { wo_no: 'WO-TEST-1', status_label: '處理中' }, timeline: [] } })));
    try {
      await openGaCenter(page);
      await gaNavTo(page, '我的追蹤');
      await page.getByTestId('open-detail').locator('visible=true').first().click();
      await expect(page.getByTestId('request-detail').getByTestId('detail-status')).toBeVisible();
      await page.waitForLoadState('networkidle');
      if (allowed) {
        await expect(page.getByTestId('wos-no')).toHaveText('WO-TEST-1');
        expect(workOrderCalls.length).toBeGreaterThan(0);
      } else {
        await expect(page.getByTestId('wo-summary')).toHaveCount(0);
        expect(workOrderCalls).toEqual([]);
      }
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await ctx.close();
    }
  });
}
