import { expect, test, type Browser } from '@playwright/test';
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { apiForUser, M5_SCENARIOS, setupM5Users, type M5User } from '../support/m5-fixtures';
import { adminDb } from '../support/w05-fixtures';
import { collectErrors, noPageOverflow, openNativePage, PURCHASE_TITLE } from '../support/p01-fixtures';

// 離職前員購（補丁 173）：獨立權限、金額歸類、明細、匯出。資料只用保留年份 2099 與員編 FKF5 9901～9903，測前測後都清除。
const API = '/api/workspace/employee-purchases/leavers';
const A = 'FKF59901', B = 'FKF59902', C = 'FKF59903';
const CODES = [A, B, C];
M5_SCENARIOS.pl_view = { desc: '員購查看＋離職前員購', perms: ['employee_purchase.view', 'employee_purchase.leavers'], profileRole: 'member', appts: [] };
M5_SCENARIOS.pl_noleavers = { desc: '只有員購查看，舊式身分是管理員', perms: ['employee_purchase.view'], profileRole: 'admin', appts: [] };
M5_SCENARIOS.pl_only = { desc: '只有離職前員購', perms: ['employee_purchase.leavers'], profileRole: 'member', appts: [] };

let users: Record<string, M5User> = {};
let teardown: () => Promise<string[]> = async () => [];

async function purge() {
  const db = adminDb();
  for (const [t, col] of [['employee_purchase_sales', 'sale_sequence'], ['employee_movement_history', 'employee_code']] as const) {
    const r = t === 'employee_purchase_sales' ? await db.from(t).delete().like(col, 'ZTPL-%') : await db.from(t).delete().in(col, CODES);
    if (r.error) throw new Error(`${t}: ${r.error.message}`);
  }
}
test.beforeAll(async () => {
  test.setTimeout(180_000);
  await purge();
  const s = await setupM5Users(['pl_view', 'pl_noleavers', 'pl_only']);
  users = s.users;
  teardown = s.teardown;
  const db = adminDb();
  const { data: store } = await db.from('stores').select('id').eq('store_code', 'ZT01').single();
  const mv = (code: string, name: string, type: string, date: string) => ({ employee_code: code, employee_name: name, store_id: store.id, movement_type: type, movement_date: date, notes: '自動測試 PL01' });
  const m = await db.from('employee_movement_history').insert([
    mv(A, 'ZT離職甲', 'resignation', '2099-05-20'),
    mv(B, 'ZT離職乙', 'resignation', '2099-04-10'), mv(B, 'ZT離職乙', 'return_to_work', '2099-05-01'),
    mv(C, 'ZT離職丙', 'resignation', '2099-05-02'),
  ]);
  if (m.error) throw new Error(m.error.message);
  let n = 0;
  const sale = (date: string, amount: number, member: string, name: string, status: string, code: string | null) => ({
    year_month: date.slice(0, 7), store_id: store.id, store_code: 'ZT01', sale_date: date, sale_sequence: `ZTPL-${(n += 1)}`, member_code: member, member_name: name, product_code: `P${n}`, product_name: `測試品${n}`,
    quantity: 1, gross_profit: 1, total_amount: amount, employee_code: code, employee_name: code ? name : null, match_status: status,
  });
  // 親屬卡：離職日當天 1 筆、離職後 1 筆
  const family = [sale('2099-05-20', 88, 'FKFFP59901', '(親)ZT甲眷', 'unmatched', null), sale('2099-05-25', 33, 'FKFFP59901', '(親)ZT甲眷', 'unmatched', null)].map((x) => ({ ...x, gross_profit: 5 }));
  const bulk = Array.from({ length: 1100 }, () => sale('2099-05-10', 1, A, 'ZT離職甲', 'employee_code', A)); // 超過一次 1000 列的上限
  const r = await db.from('employee_purchase_sales').insert([
    ...bulk, ...family,
    sale('2099-05-20', 400, A, 'ZT離職甲', 'employee_code', A), sale('2099-05-21', 70, A, 'ZT離職甲', 'employee_code', A),
    sale('2099-02-19', 9000, A, 'ZT離職甲', 'employee_code', A), sale('2099-05-05', 55, '0900', 'ZT離職甲', 'employee_name', A),
    sale('2099-04-01', 200, B, 'ZT離職乙', 'employee_code', B), sale('2099-05-02', 300, B, 'ZT離職乙', 'employee_code', B),
  ]);
  if (r.error) throw new Error(r.error.message);
});
test.afterAll(async () => {
  try { await purge(); } finally { expect(await teardown()).toEqual([]); }
});
const ctxFor = async (browser: Browser, key: string) => {
  const api = await apiForUser(users[key]);
  const storageState = await api.storageState();
  await api.dispose();
  return browser.newContext({ baseURL: 'http://localhost:3002', storageState });
};

test('API：權限、參數與金額', async () => {
  test.setTimeout(120_000);
  const q = { from: '2099-04', to: '2099-05', window: '3' };
  for (const key of ['pl_noleavers', 'pl_only']) {
    const api = await apiForUser(users[key]);
    expect((await api.get(API, { params: q })).status(), key).toBe(403);
    expect((await api.get(`${API}/detail`, { params: { id: '00000000-0000-4000-8000-000000000000' } })).status(), key).toBe(403);
    await api.dispose();
  }
  const api = await apiForUser(users.pl_view);
  for (const bad of [{ ...q, from: '2099-13' }, { ...q, from: '2099-06' }, { ...q, window: '2' }, { ...q, from: '2090-01' }]) expect((await api.get(API, { params: bad })).status()).toBe(400);
  const res = await api.get(API, { params: q });
  expect(res.status(), await res.text()).toBe(200);
  const mine = (await res.json()).rows.filter((r: any) => CODES.includes(r.employee_code));
  expect(mine.map((r: any) => r.employee_code), '沒有員購的丙不列出').toEqual([A, B]);
  expect(mine[0]).toMatchObject({ store_code: 'ZT01', resigned_on: '2099-05-20', returned_on: null, before_count: 1101, before_amount: 1500, before_profit: 1101, after_count: 1, after_amount: 70, after_profit: 1, pending_count: 1, pending_amount: 55,
    family_before_count: 1, family_before_amount: 88, family_before_profit: 5, family_after_count: 1, family_after_amount: 33, family_amount: 121 });
  expect(mine[1]).toMatchObject({ returned_on: '2099-05-01', before_count: 1, before_amount: 200, after_count: 0 });
  const all = (await (await api.get(API, { params: { ...q, window: 'all' } })).json()).rows.find((r: any) => r.employee_code === A);
  expect(all.before_amount).toBe(10500);
  const d = await (await api.get(`${API}/detail`, { params: { id: mine[0].id, window: '3' } })).json();
  expect(d.items.filter((i: any) => i.bucket === 'before').reduce((s: number, i: any) => s + i.amount, 0)).toBe(1500);
  expect(d.items.filter((i: any) => i.bucket === 'before').reduce((s: number, i: any) => s + i.profit, 0)).toBe(1101);
  expect(d.months.find((m: any) => m.month === '2099-05')).toMatchObject({ family_before_amount: 88, family_after_amount: 33 });
  expect((await api.get(`${API}/detail`, { params: { id: '00000000-0000-4000-8000-000000000000' } })).status()).toBe(404);
  await api.dispose();
});

test('畫面：沒有權限看不到分頁；有權限可查詢、看明細、匯出', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const viewport = (info.project.use as any).viewport;
  const no = await ctxFor(browser, 'pl_noleavers');
  const p0 = await no.newPage();
  await p0.setViewportSize(viewport);
  await openNativePage(p0, PURCHASE_TITLE);
  await expect(p0.getByText('職稱金額彙總')).toBeVisible({ timeout: 40_000 });
  await expect(p0.getByRole('button', { name: '離職前員購' })).toHaveCount(0);
  await no.close();

  const ctx = await ctxFor(browser, 'pl_view');
  const page = await ctx.newPage();
  await page.setViewportSize(viewport);
  const errors = collectErrors(page);
  await openNativePage(page, PURCHASE_TITLE);
  await page.getByRole('button', { name: '離職前員購' }).click();
  const box = page.getByTestId('purchase-leavers');
  await box.getByLabel('離職月份（起）').fill('2099-04');
  await box.getByLabel('離職月份（訖）').fill('2099-05');
  await box.getByRole('button', { name: /查詢/ }).click();
  await expect(box.getByText('離職 2099-04～2099-05')).toBeVisible({ timeout: 40_000 });
  const row = box.locator('tbody tr', { hasText: A });
  await expect(row).toContainText('1,500');
  await expect(row).toContainText('70（1 筆）');
  await expect(row).toContainText('55（1 筆）');
  await expect(row).toContainText('88（1 筆）');
  await expect(row.locator('.bad.after')).toHaveText('離職後 33（1 筆）');
  await expect(box.locator('tbody tr', { hasText: B })).toContainText('已復職 2099-05-01');
  // 欄位排序：第一次大到小、第二次小到大、第三次還原。
  const codes = async () => (await box.locator('tbody tr td:nth-child(2)').allTextContents()).filter((c) => CODES.includes(c));
  const amount = box.locator('th', { hasText: '離職前金額' });
  await expect(box.locator('th button')).toHaveCount(11);
  await amount.getByRole('button').click();
  await expect(amount).toHaveAttribute('aria-sort', 'descending');
  expect(await codes()).toEqual([A, B]);
  await amount.getByRole('button').click();
  await expect(amount).toHaveAttribute('aria-sort', 'ascending');
  expect(await codes()).toEqual([B, A]);
  await amount.getByRole('button').click();
  await expect(amount).toHaveAttribute('aria-sort', 'none');
  expect(await codes()).toEqual([A, B]);
  expect(await noPageOverflow(page)).toBe(true);
  await page.screenshot({ path: `tests/reports/pl01-${info.project.name}.png` });
  if (info.project.name === 'desktop-1440') { await page.setViewportSize({ width: 1920, height: 1080 }); await page.screenshot({ path: 'tests/reports/pl01-1080.png' }); }

  const [dl] = await Promise.all([page.waitForEvent('download'), box.getByRole('button', { name: '匯出 Excel' }).click()]);
  expect(dl.suggestedFilename()).toBe('離職前員購_2099-04_2099-05.xlsx');
  const sheet = XLSX.read(fs.readFileSync((await dl.path())!), { type: 'buffer' });
  const out = XLSX.utils.sheet_to_json<any[]>(sheet.Sheets[sheet.SheetNames[0]], { header: 1 });
  expect(out.find((r) => r[5] === A)![9]).toBe(1500);

  await row.getByRole('button', { name: '查看明細' }).click();
  await expect(page.getByTestId('leavers-months').locator('tbody tr')).toContainText(['2099-05'], { timeout: 40_000 });
  await expect(page.getByTestId('leavers-items')).toContainText('親屬・離職後');
  await expect(page.getByTestId('leavers-items').locator('th', { hasText: '毛利' })).toHaveCount(1);
  await expect(page.getByTestId('leavers-months')).toContainText('毛利 1,101');
  await page.screenshot({ path: `tests/reports/pl01-detail-${info.project.name}.png` });
  await page.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
  await page.getByRole('button', { name: '每月統計' }).click();
  await expect(page.getByText('職稱金額彙總')).toBeVisible();
  expect(errors, errors.join('\n')).toEqual([]);
  await ctx.close();
});
