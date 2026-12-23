import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiAs, loginAs } from '../support/auth';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { setupM7Users, type M7User } from '../support/m7m8-fixtures';
import { readRowsAsServiceRole } from '../support/parity';
import { addManual, ensureSummary, readMonth, registerFixtureRows, runIdOrThrow, saveRow, staffCode, testStoreIds } from '../support/w01a-fixtures';

// 2026-12-01 每月人員狀態「已送審」到「已確認」之前仍可補登與編輯（照舊版；使用者問卷決定）。
// 角色接力劇本（桌機 1440、手機 390 各一次；ZT01、保留月份 2099-09／2099-10，測後由 sweeper 清除）：
//  1. 店長（臨時帳號：被指派 ZT01、可編輯／送審／補登）送審。
//  2. 送審後：交通費視窗自動列出本月名冊（2026-12-23 起），移除的人可用「新增一列」從本月名冊加回並存檔；提示「本月已送審…」。
//     誤餐費、支援時數、人員列編輯、手動新增員工都能存；手動新增的人直接是「已送審」。刪除人員仍 409（W01a-q1）。
//  3. 審核者（store_manager，有確認權限）看到新交通費並確認。
//  4. 確認後：補登按鈕消失、API 409。
let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(180_000);
  const made = await setupM7Users(['monthly_store_manager']);
  users = made.users;
  teardownUsers = made.teardown;
});
test.afterAll(async () => {
  expect(await teardownUsers(), '清除帳號').toEqual([]);
});

const SHOTS = process.env.JOURNEY_SHOT_DIR || '';
async function shot(page: Page, name: string, mobile: boolean) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${mobile ? 'mobile' : 'desktop'}-${name}.png`, fullPage: false });
}

async function openMonthly(page: Page) {
  await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
  await page.waitForSelector('.menu-toggle');
  await page.click('.menu-toggle');
  await page.locator('.workspace-menu button.catalog-item[title="每月人員狀態"]').click();
  await expect(page.getByRole('heading', { name: '每月人員狀態', exact: true })).toBeVisible();
  await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
}
async function query(page: Page, month: string) {
  await page.getByLabel('門市', { exact: true }).selectOption({ label: 'ZT01 ZT 測試門市 01' });
  await page.getByLabel('月份').fill(month);
  await page.getByRole('button', { name: '查詢人員' }).click();
  await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
}
const dbRows = (store: string, month: string) =>
  readRowsAsServiceRole('monthly_staff_status', { eq: { store_id: store, year_month: month }, select: 'id,employee_code,status,monthly_transport_expense,transport_expense_notes' });

test('送審後仍可補登交通費（舊版新增一列）、誤餐費、支援時數、人員編輯與手動新增；確認後才鎖', async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  runIdOrThrow();
  const mobile = testInfo.project.name === 'mobile-390';
  const month = mobile ? '2099-10' : '2099-09';
  const admin: APIRequestContext = await apiAs('admin');
  const sm = await apiForUser(users.monthly_store_manager as any);
  const errors: string[] = [];
  try {
    const zt01 = (await testStoreIds(admin, month)).ZT01;
    const codes = { a: staffCode('A'), b: staffCode('C'), late: staffCode('L') };
    // DEV 沒有 monthly.status.add_employee 權限碼（正式區有），手動新增由管理員操作；鎖定規則與操作者無關。
    await addManual(admin, zt01, month, { name: 'E2E 交通甲', code: codes.a });
    await addManual(admin, zt01, month, { name: 'E2E 交通乙', code: codes.b });
    await ensureSummary(admin, zt01, month);
    await registerFixtureRows(zt01, month);

    // 1. 店長送審
    const submit = await sm.post('/api/workspace/monthly', { data: { action: 'submit', store: zt01, month, skipChecks: true } });
    expect(submit.status(), await submit.text()).toBe(200);
    expect((await dbRows(zt01, month)).every((r) => r.status === 'submitted')).toBe(true);

    // 2. 送審後補登（畫面）：交通費
    const { ctx, page } = await pageForUser(browser, await sm.storageState(), testInfo);
    try {
      page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
      await openMonthly(page);
      await query(page, month);
      const transportBtn = page.getByRole('button', { name: '交通費用', exact: true });
      await expect(transportBtn).toBeVisible();
      await expect(page.getByRole('button', { name: '誤餐費登記', exact: true })).toBeVisible();
      await shot(page, '01-已送審仍有補登按鈕', mobile);
      await transportBtn.click();
      const dlg = page.getByRole('dialog', { name: '交通費用' });
      await expect(dlg.getByTestId('submitted-hint')).toHaveText('本月已送審，修改後審核者會看到最新資料。');
      await expect(dlg.locator('tbody tr')).toHaveCount(2);
      const at = [codes.a, codes.b].sort().indexOf(codes.a);
      await expect(dlg.getByRole('combobox', { name: '選擇人員' }).nth(at)).toHaveValue(codes.a);
      await dlg.getByRole('button', { name: '移除此列' }).first().click();
      await dlg.getByRole('button', { name: '移除此列' }).first().click();
      await dlg.getByRole('button', { name: '新增一列' }).click();
      const picker = dlg.getByRole('combobox', { name: '選擇人員' });
      await expect(picker.locator('option')).toHaveCount(3); // 請選擇＋兩位名冊人員
      await picker.selectOption(codes.a);
      await dlg.getByRole('spinbutton', { name: '交通費' }).fill('120');
      await dlg.getByRole('textbox', { name: '原因' }).fill('支援分店往返');
      await shot(page, '02-交通費新增一列', mobile);
      await dlg.getByRole('button', { name: /儲存/ }).click();
      await expect(dlg).toHaveCount(0, { timeout: 20_000 });
      let rows = await dbRows(zt01, month);
      expect(rows.find((r) => r.employee_code === codes.a)).toMatchObject({ monthly_transport_expense: 120, transport_expense_notes: '支援分店往返' });
      expect(Number(rows.find((r) => r.employee_code === codes.b)!.monthly_transport_expense || 0)).toBe(0);
      // 重開：兩人都列出，甲帶出已存金額、乙為 0
      await transportBtn.click();
      await expect(dlg.locator('tbody tr')).toHaveCount(2);
      await expect(dlg.getByRole('spinbutton', { name: '交通費' }).nth(at)).toHaveValue('120');
      await expect(dlg.getByRole('spinbutton', { name: '交通費' }).nth(1 - at)).toHaveValue('0');
      await shot(page, '03-重開列出全部人員', mobile);
      await dlg.getByRole('button', { name: '關閉' }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '頁面層級水平溢出').toBeLessThanOrEqual(0);
    } finally {
      await ctx.close();
    }

    // 送審後補登（API）：誤餐費、支援時數、人員編輯、手動新增；刪除仍擋
    const meal = await sm.get('/api/workspace/monthly/tools', { params: { store: zt01, month, op: 'allowance', kind: 'meal' } });
    const mealSave = await sm.post('/api/workspace/monthly/tools', { data: { store: zt01, month, op: 'allowance', kind: 'meal', expected: (await meal.json()).expected,
      records: [{ employee_code: codes.b, employee_name: 'E2E 交通乙', record_date: month.slice(5) + '/03', work_hours: '09:00-21:00', meal_period: '晚餐', employee_type: '非藥師' }] } });
    expect(mealSave.status(), await mealSave.text()).toBe(200);
    const meta = await (await sm.get('/api/workspace/monthly/tools', { params: { store: zt01, month, op: 'meta' } })).json();
    const hours = await sm.post('/api/workspace/monthly/tools', { data: { store: zt01, month, op: 'supportHours', version: meta.version, updates: { support_to_other_stores_hours: 4, support_from_other_stores_hours: 2 } } });
    expect(hours.status(), await hours.text()).toBe(200);
    const { body } = await readMonth(sm, zt01, month);
    const recB = body.records.find((r: any) => r.employee_code === codes.b);
    const saved = await saveRow(sm, zt01, month, recB, { notes: '送審後補充說明' });
    expect(saved.notes).toBe('送審後補充說明');
    expect(saved.status).toBe('submitted');
    await addManual(admin, zt01, month, { name: 'E2E 送審後新增', code: codes.late });
    await registerFixtureRows(zt01, month);
    const late = (await dbRows(zt01, month)).find((r) => r.employee_code === codes.late)!;
    expect(late.status, '送審後手動新增的人直接是已送審').toBe('submitted');
    const del = await sm.post('/api/workspace/monthly', { data: { action: 'delete', store: zt01, month, id: String(late.id) } });
    expect(del.status(), '刪除仍只限草稿').toBe(409);
    const recompute = await sm.post('/api/workspace/monthly', { data: { action: 'recompute', store: zt01, month } });
    expect([403, 409]).toContain(recompute.status());

    // 3. 審核者看到新交通費並確認
    const reviewer = await loginAs(browser, 'store_manager');
    try {
      const page = await reviewer.newPage();
      page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
      const seen = await (await page.request.get('/api/workspace/monthly/tools', { params: { store: zt01, month, op: 'allowance', kind: 'transport' } })).json().catch(() => null);
      if (seen?.records) expect(seen.records.find((r: any) => r.employee_code === codes.a)?.monthly_transport_expense).toBe(120);
      await openMonthly(page);
      await query(page, month);
      await page.getByRole('button', { name: '確認本月狀態' }).click();
      await page.getByRole('dialog', { name: '確認本月狀態' }).getByRole('button', { name: '確認執行' }).click();
      await expect(page.getByRole('button', { name: '確認本月狀態' })).toHaveCount(0, { timeout: 20_000 });
      await shot(page, '04-審核者確認', mobile);
    } finally {
      await reviewer.close();
    }
    expect((await dbRows(zt01, month)).every((r) => r.status === 'confirmed')).toBe(true);

    // 4. 確認後鎖定：按鈕消失、API 409
    const after = await sm.get('/api/workspace/monthly/tools', { params: { store: zt01, month, op: 'allowance', kind: 'transport' } });
    const locked = await sm.post('/api/workspace/monthly/tools', { data: { store: zt01, month, op: 'allowance', kind: 'transport', expected: (await after.json()).expected, records: [] } });
    expect(locked.status()).toBe(409);
    const { ctx: ctx2, page: page2 } = await pageForUser(browser, await sm.storageState(), testInfo);
    try {
      await openMonthly(page2);
      await query(page2, month);
      await expect(page2.getByRole('button', { name: '交通費用', exact: true })).toHaveCount(0);
      await expect(page2.getByText('本月已確認；如需修改填寫內容，請先使用「取消確認」。')).toBeVisible();
      await shot(page2, '05-確認後補登按鈕消失', mobile);
    } finally {
      await ctx2.close();
    }
    expect(errors).toEqual([]);
  } finally {
    await sm.dispose();
    await admin.dispose();
  }
});
