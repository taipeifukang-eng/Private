import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { setupM7Users, type M7User } from '../support/m7m8-fixtures';
import { stIds } from '../support/stype-fixtures';
import { adminDb, bc, purgeBulk, seedMaster, seedRows, ztStores } from '../support/w06-bulk-init-fixtures';

// 2026-12-23 五個獎金／津貼視窗：本月名單還沒初始化時自動列出上個月名冊；沒填的人不存也不擋；預覽只列有填的人。
// 保留月份：桌機 2099-03（名冊 02）、手機 2099-05（名冊 04），ZT01。丙不在本店主檔（已調走），交通費不帶出。
// hq：總部督導（staff_type='hq'、掛 0000 門市），不在任何名冊，獎金視窗要能用搜尋挑到。
const c = { a: bc(71), b: bc(72), gone: bc(73), hq: bc(74) };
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
  // 人員搜尋依主檔帶身分：乙是藥師
  await adminDb().from('store_employees').update({ is_pharmacist: true }).eq('employee_code', c.b);
  const hqStore = (await stIds()).hq;
  await seedMaster(c.hq, 'ZT督導丁', hqStore, { position: '督導' });
  const marked = await adminDb().from('store_employees').update({ staff_type: 'hq' }).eq('employee_code', c.hq).select('staff_type,position,store_id');
  expect(marked.error).toBeNull();
  expect(marked.data).toEqual([{ staff_type: 'hq', position: '督導', store_id: hqStore }]);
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
    await expect(title === '誤餐費登記' ? dlg(title).getByTestId('meal-person') : dlg(title).locator('tbody tr')).toHaveCount(count);
    if (title === '上個月單品獎金') await page.screenshot({ path: `tests/reports/w01f-support-${mobile ? 'mobile' : '1080'}.png` });
  };
  const save = async (title: string) => {
    await dlg(title).getByRole('button', { name: '儲存', exact: true }).click();
    await expect(dlg(title)).toHaveCount(0);
    await page.waitForFunction(() => !document.querySelector('[role=status]')?.textContent?.includes('載入'));
  };
  // 在視窗的人員搜尋框輸入員編，回傳實際送出的 scope 與 API 找到的員編
  const searchIn = async (d: Locator, code: string) => {
    const waiting = page.waitForResponse((r) => r.url().includes('op=employees') && new URL(r.url()).searchParams.get('q') === code);
    await d.getByLabel('搜尋員編或姓名').fill(code);
    const res = await waiting;
    return { scope: new URL(res.url()).searchParams.get('scope'), codes: ((await res.json()).records as { employee_code: string }[]).map((r) => r.employee_code) };
  };
  // 既有列按「更換人員」只開搜尋、不改資料
  const peek = async (title: string, code: string) => {
    await row(title, code).getByRole('button', { name: '更換人員' }).click();
    const found = await searchIn(dlg(title), c.hq);
    await dlg(title).getByRole('button', { name: '關閉搜尋' }).click();
    return found;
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
    // 總部督導：新增一筆、搜尋得到、選取並存檔
    const bonus = dlg('上個月單品獎金');
    await bonus.getByRole('button', { name: '新增一筆' }).click();
    await bonus.locator('tbody tr').last().getByRole('button', { name: '選擇人員' }).click();
    expect(await searchIn(bonus, c.hq)).toEqual({ scope: 'all', codes: [c.hq] });
    await bonus.locator('.monthly-candidates button', { hasText: `${c.hq} ZT督導丁` }).click();
    await row('上個月單品獎金', c.hq).getByRole('spinbutton').fill('700');
    await save('上個月單品獎金');
    expect(await saved('support_staff_bonus', 'employee_code,employee_name,bonus_amount')).toEqual([{ employee_code: c.a, employee_name: 'ZT名單甲', bonus_amount: 500 }, { employee_code: c.hq, employee_name: 'ZT督導丁', bonus_amount: 700 }]);
    await open('上個月單品獎金', 4);
    await expect(row('上個月單品獎金', c.hq).getByRole('spinbutton')).toHaveValue('700');
    await bonus.getByRole('button', { name: '關閉' }).click();
    // API：scope=all 找得到總部督導；手動新增（不帶 scope）與交通費（scope=store）找不到
    const find = async (scope?: string) => {
      const res = await sm.get('/api/workspace/monthly/tools', { params: { store, month, op: 'employees', q: c.hq, ...(scope ? { scope } : {}) } });
      expect(res.status(), await res.text()).toBe(200);
      return ((await res.json()).records as { employee_code: string }[]).map((r) => r.employee_code);
    };
    expect(await find('all')).toEqual([c.hq]);
    expect(await find()).toEqual([]);
    expect(await find('store')).toEqual([]);

    // 交通費：已不在本店的人不帶出；有金額沒寫原因會被擋
    await open('交通費用', 2);
    expect(await peek('交通費用', c.a)).toEqual({ scope: 'store', codes: [] });
    await row('交通費用', c.b).getByRole('spinbutton').fill('180');
    await dlg('交通費用').getByRole('button', { name: '儲存', exact: true }).click();
    await expect(dlg('交通費用')).toBeVisible();
    await row('交通費用', c.b).getByRole('textbox', { name: '原因' }).fill('支援');
    await save('交通費用');
    expect(await saved('monthly_transport_pending', 'employee_code')).toEqual([{ employee_code: c.b }]);

    // 育才
    await open('育才獎金', 3);
    expect(await peek('育才獎金', c.a)).toEqual({ scope: 'all', codes: [c.hq] });
    await row('育才獎金', c.a).getByRole('spinbutton').fill('300');
    await row('育才獎金', c.a).getByRole('textbox').fill('新人');
    await save('育才獎金');
    expect(await saved('talent_cultivation_bonus', 'employee_code')).toEqual([{ employee_code: c.a }]);

    // 春節：選日期才帶出金額；同一人可再加一天
    await open('春節出勤獎金', 3);
    await expect(row('春節出勤獎金', c.b).getByRole('spinbutton')).toHaveValue('0');
    expect(await peek('春節出勤獎金', c.a)).toEqual({ scope: 'all', codes: [c.hq] });
    await row('春節出勤獎金', c.b).getByLabel('出勤日期').fill(`${month}-02`);
    await expect(row('春節出勤獎金', c.b).getByRole('spinbutton')).toHaveValue('2500');
    await row('春節出勤獎金', c.b).getByRole('button', { name: '再加一筆' }).click();
    await row('春節出勤獎金', c.b).nth(1).getByLabel('出勤日期').fill(`${month}-03`);
    await save('春節出勤獎金');
    expect(await saved('spring_festival_bonus', 'employee_code,category,bonus_amount')).toEqual([1, 2].map(() => ({ employee_code: c.b, category: '藥師', bonus_amount: 2500 })));

    // 誤餐費：一人一張卡、卡內多列；身分自動帶；只填一半會被擋
    const meal = dlg('誤餐費登記');
    const card = (code: string) => meal.getByTestId('meal-person').filter({ hasText: code });
    const mealRow = (code: string, i: number) => card(code).getByTestId('meal-row').nth(i);
    const fillRow = async (r: ReturnType<typeof mealRow>, day: string) => {
      await r.getByLabel('日期（MM/DD）').fill(`${mm}/${day}`);
      await r.getByLabel(/上班區間/).fill('09:00-21:00');
      await r.getByLabel('誤餐時段').selectOption('晚餐');
    };
    const mealSaveButton = meal.getByRole('button', { name: '儲存', exact: true });
    await open('誤餐費登記', 3);
    await expect(card(c.b).getByLabel('身分')).toHaveValue('藥師');
    await expect(card(c.a).getByLabel('身分')).toHaveValue('非藥師');
    await expect(meal.getByRole('group', { name: `${c.b} ZT名單乙` })).toBeVisible();
    // 同一人故意不照順序填日期（05、03、04），存檔重開後要由早到晚
    await mealRow(c.b, 0).getByLabel('日期（MM/DD）').fill(`${mm}/05`);
    await mealSaveButton.click();
    await expect(meal.getByRole('alert')).toContainText(`${c.b} ZT名單乙：還沒填上班區間、誤餐時段`);
    await fillRow(mealRow(c.b, 0), '05');
    // 同一人加到 3 列；新列游標停在日期欄
    for (const [i, day] of [[1, '03'], [2, '04']] as const) {
      await card(c.b).getByRole('button', { name: '新增日期列' }).click();
      await expect(mealRow(c.b, i).getByLabel('日期（MM/DD）')).toBeFocused();
      await fillRow(mealRow(c.b, i), day);
    }
    await fillRow(mealRow(c.a, 0), '06');
    await expect(meal.getByTestId('meal-count')).toHaveText('共 4 筆');
    await save('誤餐費登記');
    const mealSaved = async () => (await adminDb().from('meal_allowance_records').select('employee_code,record_date,employee_type').eq('store_id', store).eq('year_month', month).order('employee_code').order('record_date')).data;
    const rec = (code: string, day: string) => ({ employee_code: code, record_date: `${mm}/${day}`, employee_type: code === c.b ? '藥師' : '非藥師' });
    expect(await mealSaved()).toEqual([rec(c.a, '06'), rec(c.b, '03'), rec(c.b, '04'), rec(c.b, '05')]);

    // 重開：同一人合併一張卡，3 列依日期排序；沒改過可直接關閉
    await open('誤餐費登記', 3);
    await expect(card(c.b).getByTestId('meal-row')).toHaveCount(3);
    for (const [i, day] of ['03', '04', '05'].entries()) await expect(mealRow(c.b, i).getByLabel('日期（MM/DD）')).toHaveValue(`${mm}/${day}`);
    await meal.getByRole('button', { name: '關閉', exact: true }).click();
    await expect(meal).toHaveCount(0);
    await open('誤餐費登記', 3);
    // 空白列按「移除此列」畫面沒變，關閉時不該問要不要放棄
    await mealRow(c.a, 0).getByLabel('日期（MM/DD）').press('Enter');
    await expect(meal).toBeVisible();
    await meal.getByTestId('meal-person').last().getByTestId('meal-row').first().getByRole('button', { name: '移除此列' }).click();
    await meal.getByRole('button', { name: '關閉', exact: true }).click();
    await expect(meal).toHaveCount(0);
    await open('誤餐費登記', 3);
    // 平板與縮窄視窗：欄位不可擠到看不清楚
    if (!mobile) {
      for (const width of [640, 768, 900, 901]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const label of ['日期（MM/DD）', '上班區間（HH:MM-HH:MM）', '誤餐時段']) {
          const field = mealRow(c.b, 0).getByLabel(label);
          expect((await field.boundingBox())!.width, `${width}px ${label}`).toBeGreaterThanOrEqual(80);
          expect(await field.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px ${label} 被截掉`).toBeLessThanOrEqual(0);
        }
        expect(await meal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        if (width === 768) await page.screenshot({ path: 'tests/reports/w01f-meal-768.png' });
      }
      await page.setViewportSize({ width: 1920, height: 1080 });
    }
    await page.screenshot({ path: `tests/reports/w01f-meal-${mobile ? 'mobile' : '1080'}.png` });
    if (mobile) {
      expect(await meal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      for (const b of await meal.locator('.meal-list button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    }
    // 清空已存紀錄不能默默刪除
    await mealRow(c.a, 0).getByLabel('日期（MM/DD）').fill('');
    await mealRow(c.a, 0).getByLabel(/上班區間/).fill('');
    await mealRow(c.a, 0).getByLabel('誤餐時段').selectOption('');
    await mealSaveButton.click();
    await expect(meal.getByRole('alert')).toContainText('移除此列');
    await fillRow(mealRow(c.a, 0), '06');
    // 刪一列
    await mealRow(c.b, 1).getByRole('button', { name: '移除此列' }).click();
    await expect(meal.getByTestId('meal-count')).toHaveText('共 3 筆');
    // 移除此人：有紀錄要先確認，取消就什麼都不動
    await card(c.b).getByRole('button', { name: '移除此人' }).click();
    const ask = dlg('移除此人？');
    await expect(ask).toContainText(`${c.b} ZT名單乙 有 2 筆`);
    await ask.getByRole('button', { name: '取消' }).click();
    await expect(card(c.b).getByTestId('meal-row')).toHaveCount(2);
    // 新增人員：沒選人要擋；選到已有卡的人會併進去
    await meal.getByRole('button', { name: '新增人員' }).click();
    await expect(meal.getByTestId('meal-person')).toHaveCount(4);
    const added = meal.getByRole('group', { name: '尚未選擇人員' });
    await fillRow(added.getByTestId('meal-row'), '07');
    await mealSaveButton.click();
    await expect(meal.getByRole('alert')).toContainText('請為每一張卡選擇人員，或移除空白卡');
    await added.getByRole('button', { name: '選擇人員' }).click();
    expect(await searchIn(added, c.hq)).toEqual({ scope: 'all', codes: [c.hq] });
    await expect(added.getByRole('button', { name: `${c.hq} ZT督導丁` })).toBeVisible();
    await added.getByLabel('搜尋員編或姓名').fill(c.b);
    await added.getByLabel('搜尋員編或姓名').press('Enter'); // 不可直接存檔關窗
    await expect(meal).toBeVisible();
    await added.getByRole('button', { name: `${c.b} ZT名單乙` }).click();
    await expect(meal.getByTestId('meal-person')).toHaveCount(3);
    await expect(card(c.b).getByTestId('meal-row')).toHaveCount(3);
    await save('誤餐費登記');
    expect(await mealSaved()).toEqual([rec(c.a, '06'), rec(c.b, '03'), rec(c.b, '05'), rec(c.b, '07')]);

    // 預覽：只有甲、乙與合計，沒填的丙不出現
    await page.getByTestId('open-allowance-preview').click();
    const pv = dlg('本月獎金／津貼填寫預覽');
    await expect(pv.getByTestId('allowance-preview').locator('tbody tr')).toHaveCount(4); // 甲、乙、督導、合計
    await expect(pv.locator('tbody tr', { hasText: c.hq })).toContainText('700');
    await expect(pv.getByTestId('allowance-preview')).not.toContainText(c.gone);
    await expect(pv.locator('tbody tr', { hasText: c.a }).locator('td').nth(4)).toHaveText('—'); // 沒填的項目不顯示 0
    await expect(pv.getByTestId('preview-total')).toHaveText('7,380'); // 500＋督導 700＋180＋300＋5000＋誤餐（藥師 200×3＋非藥師 100×1）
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
