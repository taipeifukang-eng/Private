import { expect, test, type Page } from '@playwright/test';
import { apiAs } from '../support/auth';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { setupM7Users, type M7User } from '../support/m7m8-fixtures';
import { adminDb } from '../support/m3-fixtures';
import { runIdOrThrow, testStoreIds } from '../support/w01a-fixtures';

// 2026-12-17 名單尚未初始化的月份（M 月名單 M+1 月 1 號才建）：店長可先填單品獎金、育才、春節、誤餐費，並按「預覽填寫結果」核對；
// 交通費改存暫存（完整流程見 W01e）。保留月份 2099-11（桌機）／2099-12（手機），ZT01，測後由 sweeper 清除。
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
async function shot(page: Page, name: string) {
  const tag = page.viewportSize()!.width >= 1000 ? 'desktop-1920x1080' : 'mobile-390';
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${tag}-${name}.png`, fullPage: false });
}
async function openMonthly(page: Page) {
  await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
  await page.waitForSelector('.menu-toggle');
  await page.click('.menu-toggle');
  await page.locator('.workspace-menu button.catalog-item[title="每月人員狀態"]').click();
  await expect(page.getByRole('heading', { name: '每月人員狀態', exact: true })).toBeVisible();
  await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
}

test('名單未初始化：店長先填四種獎金、交通費視窗是暫存模式、預覽看得到結果', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  runIdOrThrow();
  const mobile = testInfo.project.name === 'mobile-390';
  const month = mobile ? '2099-12' : '2099-11';
  const admin = await apiAs('admin');
  const sm = await apiForUser(users.monthly_store_manager as any);
  const errors: string[] = [];
  try {
    const zt01 = (await testStoreIds(admin, month)).ZT01;
    const pick = await (await sm.get('/api/workspace/monthly/tools', { params: { store: zt01, month, op: 'employees', q: 'FK' } })).json();
    expect(pick.records.length, 'DEV 員工主檔要有可選人員').toBeGreaterThan(1);
    const [a, b] = pick.records as { employee_code: string; employee_name: string }[];

    const { ctx, page } = await pageForUser(browser, await sm.storageState(), testInfo);
    try {
      if (!mobile) await page.setViewportSize({ width: 1920, height: 1080 });
      page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
      await openMonthly(page);
      await page.getByLabel('門市', { exact: true }).selectOption({ label: 'ZT01 ZT 測試門市 01' });
      await page.getByLabel('月份').fill(month);
      await page.getByRole('button', { name: '查詢人員' }).click();
      await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
      for (const name of ['上個月單品獎金', '育才獎金', '春節出勤獎金', '誤餐費登記', '預覽填寫結果']) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
      await shot(page, '01-未初始化月份工具列');

      // 空預覽
      await page.getByTestId('open-allowance-preview').click();
      const pv = page.getByRole('dialog', { name: '本月獎金／津貼填寫預覽' });
      await expect(pv.getByTestId('preview-uninit')).toBeVisible();
      await expect(pv.getByTestId('preview-empty')).toBeVisible();
      await pv.getByRole('button', { name: '關閉' }).click();

      // 交通費：說明本月名冊沒有人
      await page.getByRole('button', { name: '交通費用', exact: true }).click();
      const tr = page.getByRole('dialog', { name: '交通費用' });
      await expect(tr.getByTestId('transport-pending-mode')).toBeVisible();
      await tr.getByRole('button', { name: '關閉' }).click();

      // 單品獎金（畫面）：從主檔選人
      await page.getByRole('button', { name: '上個月單品獎金', exact: true }).click();
      const sup = page.getByRole('dialog', { name: '上個月單品獎金' });
      await sup.getByRole('button', { name: '新增一筆' }).click();
      await sup.getByRole('button', { name: '選擇人員' }).click();
      await sup.getByPlaceholder('輸入後顯示暫時候選名單').fill(a.employee_code);
      await sup.locator('.monthly-candidates button', { hasText: a.employee_code }).first().click();
      await sup.getByRole('spinbutton', { name: '單品獎金' }).fill('500');
      await sup.getByRole('button', { name: /儲存/ }).click();
      await expect(sup).toHaveCount(0, { timeout: 20_000 });
    } finally {
      await ctx.close();
    }

    // 育才、春節、誤餐費（API，同畫面使用的端點）
    const post = async (kind: string, records: any[]) => {
      const cur = await (await sm.get('/api/workspace/monthly/tools', { params: { store: zt01, month, op: 'allowance', kind } })).json();
      const res = await sm.post('/api/workspace/monthly/tools', { data: { store: zt01, month, op: 'allowance', kind, expected: cur.expected, records } });
      expect(res.status(), await res.text()).toBe(200);
    };
    await post('talent', [{ employee_code: a.employee_code, employee_name: a.employee_name, cultivation_bonus: 300, cultivation_target: '新人甲' }]);
    await post('spring', [{ employee_code: b.employee_code, employee_name: b.employee_name, attendance_date: `${month}-02`, category: '專員', bonus_amount: 1500 }]);
    await post('meal', [{ employee_code: b.employee_code, employee_name: b.employee_name, record_date: `${month.slice(5)}/03`, work_hours: '09:00-21:00', meal_period: '晚餐', employee_type: '非藥師' }]);

    // 預覽
    const { ctx: ctx2, page: page2 } = await pageForUser(browser, await sm.storageState(), testInfo);
    try {
      if (!mobile) await page2.setViewportSize({ width: 1920, height: 1080 });
      page2.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
      page2.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
      await openMonthly(page2);
      await page2.getByLabel('門市', { exact: true }).selectOption({ label: 'ZT01 ZT 測試門市 01' });
      await page2.getByLabel('月份').fill(month);
      await page2.getByRole('button', { name: '查詢人員' }).click();
      await page2.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
      await page2.getByTestId('open-allowance-preview').click();
      const pv = page2.getByRole('dialog', { name: '本月獎金／津貼填寫預覽' });
      await expect(pv.getByTestId('allowance-preview').locator('tbody tr')).toHaveCount(3); // 甲、乙、合計
      await expect(pv.getByTestId('preview-total')).toHaveText('2,400'); // 500＋300＋1500＋100
      await expect(pv.getByTestId('preview-uninit')).toBeVisible();
      await shot(page2, '02-預覽填寫結果');
      expect(await page2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '頁面層級水平溢出').toBeLessThanOrEqual(0);
    } finally {
      await ctx2.close();
    }
    expect(errors).toEqual([]);
  } finally {
    // 單品獎金、育才、春節帶 created_by（指向測試帳號）：先刪這四張表的測試資料，帳號才刪得掉。
    const db = adminDb();
    const store = (await testStoreIds(admin, month).catch(() => ({} as Record<string, string>))).ZT01;
    if (store) for (const table of ['support_staff_bonus', 'talent_cultivation_bonus', 'spring_festival_bonus', 'meal_allowance_records']) await db.from(table).delete().eq('store_id', store).eq('year_month', month);
    await sm.dispose();
    await admin.dispose();
  }
});
