import { expect, test, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { setupM7Users, type M7User } from '../support/m7m8-fixtures';
import { adminDb, bc, purgeBulk, seedMaster, seedRows, ztStores } from '../support/w06-bulk-init-fixtures';

// 2026-12-23 五個獎金／津貼視窗：本月名單還沒初始化時自動列出上個月名冊；沒填的人不存也不擋；預覽只列有填的人。
// 保留月份：桌機 2099-03（名冊 02）、手機 2099-05（名冊 04），ZT01。丙不在本店主檔（已調走），交通費不帶出。
const c = { a: bc(71), b: bc(72), gone: bc(73) };
const TABLES = ['support_staff_bonus', 'talent_cultivation_bonus', 'spring_festival_bonus', 'meal_allowance_records', 'monthly_transport_pending'];
let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let store = '';
async function clean() {
  for (const t of TABLES) await adminDb().from(t).delete().eq('store_id', store).in('year_month', ['2099-03', '2099-05']);
  await adminDb().from('monthly_staff_status').delete().eq('store_id', store).in('year_month', ['2099-02', '2099-03', '2099-04', '2099-05']);
}
test.beforeAll(async () => {
  test.setTimeout(180_000);
  store = (await ztStores()).ZT01.id;
  const made = await setupM7Users(['monthly_store_manager']);
  users = made.users;
  teardownUsers = made.teardown;
  await clean();
  await purgeBulk(Object.values(c), [store]);
  await seedMaster(c.a, 'ZT名單甲', store);
  await seedMaster(c.b, 'ZT名單乙', store);
});
test.afterAll(async () => {
  await clean();
  await purgeBulk(Object.values(c), [store]).catch(() => undefined);
  expect(await teardownUsers(), '清除帳號').toEqual([]);
});

async function openMonth(page: Page, month: string) {
  await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
  await page.click('.menu-toggle');
  await page.locator('.workspace-menu button.catalog-item[title="每月人員狀態"]').click();
  await expect(page.getByRole('heading', { name: '每月人員狀態', exact: true })).toBeVisible();
  await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
  await page.getByLabel('門市', { exact: true }).selectOption({ label: 'ZT01 ZT 測試門市 01' });
  await page.getByLabel('月份').fill(month);
  await page.getByRole('button', { name: '查詢人員' }).click();
  await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
}

test('未初始化月份：五個視窗自動列出上個月人員，只存有填的人，預覽只列有填的人', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const mobile = testInfo.project.name === 'mobile-390';
  const [prev, month] = mobile ? ['2099-04', '2099-05'] : ['2099-02', '2099-03'];
  const mm = month.slice(5);
  await seedRows(store, prev, [
    { code: c.a, employee_name: 'ZT名單甲', position: '店長' },
    { code: c.b, employee_name: 'ZT名單乙', is_pharmacist: true },
    { code: c.gone, employee_name: 'ZT名單丙' },
  ]);
  const sm = await apiForUser(users.monthly_store_manager as any);
  const errors: string[] = [];
  const { ctx, page } = await pageForUser(browser, await sm.storageState(), testInfo);
  page.setDefaultTimeout(20_000);
  const dlg = (title: string) => page.getByRole('dialog', { name: title });
  const row = (title: string, code: string) => dlg(title).locator('tbody tr', { hasText: code });
  const open = async (title: string, count: number) => {
    await page.getByRole('button', { name: title, exact: true }).click();
    await expect(dlg(title).getByTestId('allowance-prefilled')).toContainText(prev);
    await expect(dlg(title).locator('tbody tr')).toHaveCount(count);
    if (title === '上個月單品獎金' || title === '誤餐費登記') await page.screenshot({ path: `tests/reports/w01f-${title === '誤餐費登記' ? 'meal' : 'support'}-${mobile ? 'mobile' : '1080'}.png` });
  };
  const save = async (title: string) => {
    await dlg(title).getByRole('button', { name: '儲存', exact: true }).click();
    await expect(dlg(title)).toHaveCount(0);
    await page.waitForFunction(() => !document.querySelector('[role=status]')?.textContent?.includes('載入'));
  };
  const saved = async (table: string, cols: string) => (await adminDb().from(table).select(cols).eq('store_id', store).eq('year_month', month).order('employee_code')).data;
  try {
    if (!mobile) await page.setViewportSize({ width: 1920, height: 1080 });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    await openMonth(page, month);

    // 單品獎金：沒改過可直接關閉、沒有寫入；移除一人、填一人
    await open('上個月單品獎金', 3);
    await dlg('上個月單品獎金').getByRole('button', { name: '關閉' }).click();
    await expect(dlg('上個月單品獎金')).toHaveCount(0);
    expect(await saved('support_staff_bonus', 'employee_code')).toEqual([]);
    await open('上個月單品獎金', 3);
    await row('上個月單品獎金', c.gone).getByRole('button', { name: '移除此列' }).click();
    await row('上個月單品獎金', c.a).getByRole('spinbutton').fill('500');
    await save('上個月單品獎金');
    expect(await saved('support_staff_bonus', 'employee_code,bonus_amount')).toEqual([{ employee_code: c.a, bonus_amount: 500 }]);
    // 重開：已存的帶出金額，還沒填的人仍在
    await open('上個月單品獎金', 3);
    await expect(row('上個月單品獎金', c.a).getByRole('spinbutton')).toHaveValue('500');
    await dlg('上個月單品獎金').getByRole('button', { name: '關閉' }).click();

    // 交通費：已不在本店的人不帶出；有金額沒寫原因會被擋
    await open('交通費用', 2);
    await row('交通費用', c.b).getByRole('spinbutton').fill('180');
    await dlg('交通費用').getByRole('button', { name: '儲存', exact: true }).click();
    await expect(dlg('交通費用')).toBeVisible();
    await row('交通費用', c.b).getByRole('textbox', { name: '原因' }).fill('支援');
    await save('交通費用');
    expect(await saved('monthly_transport_pending', 'employee_code')).toEqual([{ employee_code: c.b }]);

    // 育才
    await open('育才獎金', 3);
    await row('育才獎金', c.a).getByRole('spinbutton').fill('300');
    await row('育才獎金', c.a).getByRole('textbox').fill('新人');
    await save('育才獎金');
    expect(await saved('talent_cultivation_bonus', 'employee_code')).toEqual([{ employee_code: c.a }]);

    // 春節：選日期才帶出金額；同一人可再加一天
    await open('春節出勤獎金', 3);
    await expect(row('春節出勤獎金', c.b).getByRole('spinbutton')).toHaveValue('0');
    await row('春節出勤獎金', c.b).getByLabel('出勤日期').fill(`${month}-02`);
    await expect(row('春節出勤獎金', c.b).getByRole('spinbutton')).toHaveValue('2500');
    await row('春節出勤獎金', c.b).getByRole('button', { name: '再加一筆' }).click();
    await row('春節出勤獎金', c.b).nth(1).getByLabel('出勤日期').fill(`${month}-03`);
    await save('春節出勤獎金');
    expect(await saved('spring_festival_bonus', 'employee_code,category,bonus_amount')).toEqual([1, 2].map(() => ({ employee_code: c.b, category: '藥師', bonus_amount: 2500 })));

    // 誤餐費：身分自動帶；只填一半會被擋
    await open('誤餐費登記', 3);
    await expect(row('誤餐費登記', c.b).getByLabel('身分')).toHaveValue('藥師');
    await row('誤餐費登記', c.b).getByLabel('日期（MM/DD）').fill(`${mm}/03`);
    await dlg('誤餐費登記').getByRole('button', { name: '儲存', exact: true }).click();
    await expect(dlg('誤餐費登記')).toBeVisible();
    await row('誤餐費登記', c.b).getByLabel(/上班區間/).fill('09:00-21:00');
    await row('誤餐費登記', c.b).getByLabel('誤餐時段').selectOption('晚餐');
    await save('誤餐費登記');
    expect(await saved('meal_allowance_records', 'employee_code,employee_type')).toEqual([{ employee_code: c.b, employee_type: '藥師' }]);

    // 預覽：只有甲、乙與合計，沒填的丙不出現
    await page.getByTestId('open-allowance-preview').click();
    const pv = dlg('本月獎金／津貼填寫預覽');
    await expect(pv.getByTestId('allowance-preview').locator('tbody tr')).toHaveCount(3);
    await expect(pv.getByTestId('allowance-preview')).not.toContainText(c.gone);
    await expect(pv.locator('tbody tr', { hasText: c.a }).locator('td').nth(4)).toHaveText('—'); // 沒填的項目不顯示 0
    await expect(pv.getByTestId('preview-total')).toHaveText('6,180'); // 500＋180＋300＋5000＋200
    await page.screenshot({ path: `tests/reports/w01f-preview-${mobile ? 'mobile' : '1080'}.png` });
    await pv.getByRole('button', { name: '關閉' }).click();

    // 本月名單已建立：育才等改列本月名冊；單品獎金仍列上個月名冊
    await seedRows(store, month, [{ code: c.a, employee_name: 'ZT名單甲' }]);
    const get = async (kind: string) => (await sm.get('/api/workspace/monthly/tools', { params: { store, month, op: 'allowance', kind } })).json();
    expect((await get('talent'))).toMatchObject({ rosterMonth: month, roster: [{ employee_code: c.a }] });
    expect((await get('support')).rosterMonth).toBe(prev);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
    await sm.dispose();
  }
});
