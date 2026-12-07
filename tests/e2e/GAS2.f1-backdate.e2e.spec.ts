import crypto from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedLocation, seedLocationPart, seedPartWithCategory, stores } from '../support/m7m8-fixtures';
import { seedVendor, setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { noPageOverflow, openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { addDays, taipeiToday } from '../../lib/workspace/general-affairs/backdate-rules';

// ga-s2 F1 日期補登畫面（桌機 1440 與手機 390 各跑一次）：
//  1. 店長開單頁：「實際提出日」欄位限制（min＝今天−60、max＝今天）、前端錯誤（未來、61 天前）、補登送出 → 店長「我的追蹤」卡片顯示提出日與「補登」。
//  2. 總務工作台：列表與詳情顯示提出日與「補登」；沒補登的單不顯示標記；排序用提出日。
//  3. 採購單：下訂面板填「實際下訂日」（限制、前端錯誤、補登早於建立日）→ 詳情「下訂日（補登）」、時間軸補登標示、列表顯示 → 到貨日不可早於實際下訂日（前端擋）→ 等於下訂日可以到貨。
// 補登日期受「今天往前 60 天」限制，所以這份測試用「今天附近」的日期（例外於 2038 年規則）；只用 VW001 門市；帶 [自動測試]M7M8 標記，結束清除自己建的資料。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
let users: Record<string, PoUser> = {};
let teardown: () => Promise<string[]> = async () => [];
const states: Record<string, any> = {};
let sid: Record<string, string> = {};
let part: any;
let loc: any;
let vendor: any;
const shared = { backNo: '', plainNo: '', poNo: '' };
const today = () => taipeiToday();
const ago = (n: number) => addDays(today(), -n);

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(['rq_store_a', 'rq_staff']);
  users = made.users;
  teardown = made.teardown;
  for (const k of ['rq_store_a', 'rq_staff']) {
    const c = await apiForUser(users[k] as any);
    states[k] = await c.storageState();
    await c.dispose();
  }
  const st = await stores();
  sid = { VW001: st.VW001.id };
  part = await seedPartWithCategory('PAPR', 'F1U-P1');
  loc = await seedLocation(null, 'F1U-W');
  await seedLocationPart(loc.id, part.id);
  vendor = await seedVendor('F1U');
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

async function nav(page: Page, label: string) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const searchBox = (page: Page) => page.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first();
const dbReqByNo = async (no: string) => (await adminDb().from('ga_service_requests').select('*').eq('request_no', no).single()).data as any;
const detail = (page: Page) => dialog(page).getByTestId('request-detail');

test('店長開單：實際提出日欄位限制與前端錯誤；補登送出後在我的追蹤看到提出日與補登標記', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, states.rq_store_a, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '新增需求');
    await expect(page.getByTestId('report-form').locator('visible=true')).toBeVisible();
    const input = page.getByTestId('rc-reported-on').locator('visible=true');
    await expect(input).toHaveAttribute('max', today());
    await expect(input).toHaveAttribute('min', ago(60));
    await expect(page.getByTestId('f-kind').locator('visible=true').locator('option')).toHaveText(['設備或店內設施', '我不確定，讓總務判斷']); // 設施併入設備卡（07），沒有獨立的「環境」選項
    await page.getByTestId('f-kind').locator('visible=true').selectOption('UNKNOWN');
    const title = m7Name('補登提出日');
    await page.getByTestId('f-title').locator('visible=true').fill(title);
    await page.getByTestId('f-description').locator('visible=true').fill('補登實際提出日的畫面測試說明');
    // 前端錯誤：未來、61 天前
    const err = page.getByTestId('rc-reported-on-error').locator('visible=true');
    await input.fill(addDays(today(), 1));
    await page.getByTestId('create-submit').locator('visible=true').click();
    await expect(err).toContainText('實際提出日不可晚於今天');
    await input.fill(ago(61));
    await page.getByTestId('create-submit').locator('visible=true').click();
    await expect(err).toContainText('實際提出日不可早於 60 天前');
    expect(((await adminDb().from('ga_service_requests').select('id').eq('title', title)).data || []), '被前端擋下的不會送出').toHaveLength(0);
    expect(await noPageOverflow(page)).toBe(true);
    // 補登 6 天前
    await input.fill(ago(6));
    await page.getByTestId('create-submit').locator('visible=true').click();
    await expect(page.getByTestId('create-done')).toBeVisible();
    shared.backNo = (await page.getByTestId('created-no').textContent())!.trim();
    const row = await dbReqByNo(shared.backNo);
    expect(row.reported_on).toBe(ago(6));
    expect(row.store_id).toBe(sid.VW001);
    // 對照：另一張不補登（走 API 建立，省時間）
    const c = await apiForUser(users.rq_store_a as any);
    const plain = await c.post('/api/workspace/general-affairs/reports', { data: { store_id: sid.VW001, request_type: 'REPAIR', title: m7Name('沒補登對照'), description: '沒有補登日期的對照單', idempotency_key: crypto.randomUUID() } });
    expect(plain.status(), await plain.text()).toBe(201);
    shared.plainNo = (await plain.json()).data.request_no;
    await c.dispose();
    // 我的追蹤
    await page.getByTestId('go-mine').click();
    const card = page.locator('[data-testid="mr-card"]:visible', { hasText: shared.backNo });
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('req-reported-on')).toHaveText(ago(6));
    await expect(card.getByTestId('req-backfill-tag')).toBeVisible();
    const plainCard = page.locator('[data-testid="mr-card"]:visible', { hasText: shared.plainNo });
    await expect(plainCard).toHaveCount(1);
    await expect(plainCard.getByTestId('req-reported-on')).toHaveText(today());
    await expect(plainCard.getByTestId('req-backfill-tag')).toHaveCount(0);
    expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('總務工作台：列表與詳情顯示提出日與補登標記；沒補登的單不標；歷程仍是真正建單時間', async ({ browser }, testInfo) => {
  test.skip(!shared.backNo, '前一個測試沒有產生補登需求單');
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, states.rq_staff, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '總務需求工作台');
    await searchBox(page).fill(shared.backNo);
    const row = page.locator('[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible', { hasText: shared.backNo });
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('req-reported-on')).toHaveText(ago(6));
    await expect(row.getByTestId('req-backfill-tag')).toBeVisible();
    expect(await noPageOverflow(page)).toBe(true);
    await row.getByTestId('open-detail').click();
    await expect(detail(page)).toBeVisible();
    await expect(detail(page).getByTestId('req-reported-on')).toHaveText(ago(6));
    await expect(detail(page).getByTestId('req-backfill-tag')).toBeVisible();
    // 事件時間軸：建立事件的時間是今天（真正建單時間），不是補登日期
    const ev = (await adminDb().from('ga_service_request_events').select('created_at,metadata').eq('request_id', (await dbReqByNo(shared.backNo)).id).eq('event_type', 'REQUEST_CREATED').single()).data as any;
    expect(new Date(ev.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })).toBe(today());
    expect(ev.metadata.backfilled).toBe(true);
    await dialog(page).getByTestId('detail-close').click().catch(async () => { await page.keyboard.press('Escape'); });
    // 沒補登的單
    await searchBox(page).fill(shared.plainNo);
    const plain = page.locator('[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible', { hasText: shared.plainNo });
    await expect(plain).toHaveCount(1);
    await expect(plain.getByTestId('req-reported-on')).toHaveText(today());
    await expect(plain.getByTestId('req-backfill-tag')).toHaveCount(0);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('採購單：下訂面板填實際下訂日（補登早於建立日）→ 詳情與時間軸標補登；到貨日不可早於實際下訂日', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  // 先用 API 建一張草稿採購單（建立日＝今天）
  const api = await apiForUser(users.rq_staff as any);
  const created = await api.post('/api/workspace/general-affairs/purchase-orders', {
    data: { header: { vendor_id: vendor.id, receiving_location_id: loc.id, notes: m7Name('F1U-採購') }, items: [{ part_id: part.id, quantity: 2, unit_price: 100 }], idempotency_key: crypto.randomUUID() },
  });
  expect(created.status(), await created.text()).toBe(201);
  shared.poNo = (await created.json()).data.po_no;
  await api.dispose();
  const { ctx, page, errors } = await pageForUser(browser, states.rq_staff, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '採購單');
    await page.getByTestId('po-search').locator('visible=true').fill(shared.poNo);
    const card = page.locator('[data-testid="po-card"]:visible', { hasText: shared.poNo });
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('po-ordered-on')).toHaveCount(0); // 草稿還沒有下訂日
    await card.getByTestId('open-detail').click();
    const d = dialog(page);
    await expect(d.getByTestId('po-detail')).toBeVisible();
    await expect(d.getByTestId('po-ordered-on-view')).toHaveCount(0);
    await d.getByTestId('act-place_order').click();
    await expect(d.getByTestId('action-form')).toBeVisible();
    const input = d.getByTestId('po-ordered-on');
    await expect(input).toHaveAttribute('max', today());
    await expect(input).toHaveAttribute('min', ago(60));
    expect(await noPageOverflow(page)).toBe(true);
    // 前端錯誤
    await input.fill(addDays(today(), 1));
    await d.getByTestId('action-submit').click();
    await expect(d.getByTestId('action-error')).toContainText('實際下訂日不可晚於今天');
    await input.fill(ago(61));
    await d.getByTestId('action-submit').click();
    await expect(d.getByTestId('action-error')).toContainText('實際下訂日不可早於 60 天前');
    expect((await adminDb().from('ga_purchase_orders').select('status').eq('po_no', shared.poNo).single()).data).toMatchObject({ status: 'DRAFT' });
    // 補登 8 天前（早於採購單建立日）
    await input.fill(ago(8));
    await d.getByTestId('action-submit').click();
    await expect(d.getByTestId('pd-notice')).toContainText('已下訂');
    await expect(d.getByTestId('po-ordered-on-view')).toContainText(ago(8));
    await expect(d.getByTestId('po-backfill-tag')).toBeVisible();
    await expect(d.getByTestId('pd-event-backfill').first()).toContainText(ago(8));
    const po = (await adminDb().from('ga_purchase_orders').select('ordered_on,ordered_at,created_at').eq('po_no', shared.poNo).single()).data as any;
    expect(po.ordered_on).toBe(ago(8));
    expect(new Date(po.ordered_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })).toBe(today());
    // 登錄到貨：日期欄下限＝實際下訂日；早於它前端擋；等於它可以
    await d.getByTestId('act-receipt').click();
    await expect(d.getByTestId('receipt-form')).toBeVisible();
    const date = d.getByTestId('rc-date');
    await expect(date).toHaveAttribute('min', ago(8));
    await date.fill(ago(9));
    await d.getByTestId('rc-submit').click();
    // 瀏覽器原生的日期下限檢查先擋住（欄位不合法、沒有送出）；伺服端與資料庫的把關另見 API 測試
    expect(await date.evaluate((el) => (el as HTMLInputElement).validity.rangeUnderflow)).toBe(true);
    expect((await adminDb().from('ga_purchase_receipts').select('id').eq('po_id', (await adminDb().from('ga_purchase_orders').select('id').eq('po_no', shared.poNo).single()).data!.id)).data || []).toHaveLength(0);
    await date.fill(ago(8));
    await d.getByTestId('rc-submit').click();
    await expect(d.getByTestId('pd-notice')).toContainText('到貨已登錄並驗入');
    await d.getByTestId('pd-close').click();
    // 列表：顯示實際下訂日與補登
    const row = page.locator('[data-testid="po-card"]:visible', { hasText: shared.poNo });
    await expect(row.getByTestId('po-ordered-on')).toContainText(ago(8));
    await expect(row.getByTestId('po-backfill-tag')).toBeVisible();
    expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
