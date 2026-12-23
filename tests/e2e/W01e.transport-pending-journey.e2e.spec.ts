import { expect, test, type Page } from '@playwright/test';
import { apiAs } from '../support/auth';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { setupM7Users, type M7User } from '../support/m7m8-fixtures';
import { adminDb, bc, guardEmptyMonths, purgeBulk, purgeWholeMonths, rowOf, seedMaster, seedRows, seedSummary, ztStores } from '../support/w06-bulk-init-fixtures';

// 名單未初始化月份先填交通費（補丁 164）多角色接力劇本，桌機 1920x1080：
//   店長（臨時帳號）填交通費＝暫存 → 預覽看到「待併入名冊」→ 管理員初始化名單 → 名冊列帶入交通費 → 找不到對應的人在交通費視窗提醒、可移除。
// 月份：全門市沒有名單資料的真實過去月份 2026-03（上月）／2026-04（本月）；開始前檢查，不空就中止，測後整月清除。
const SHOTS = process.env.JOURNEY_SHOT_DIR || '';
const c = { a: bc(65), ghost: bc(66), other: bc(67) };
let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof ztStores>>;
let guarded = false;
const PREV = '2026-03', CUR = '2026-04';

test.describe.configure({ mode: 'serial' });
test.describe('W01e 暫存交通費劇本', () => {
  test.skip(({ isMobile }) => isMobile, '桌機劇本（1920x1080），手機不重複');
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    st = await ztStores();
    await guardEmptyMonths([PREV, CUR], [st.ZT01.id, st.ZT02.id, st.ZT03.id, st.ZT04.id, st.ZT05.id]);
    guarded = true;
    const made = await setupM7Users(['monthly_store_manager']);
    users = made.users;
    teardownUsers = made.teardown;
    await purgeBulk(Object.values(c), [st.ZT01.id]);
    await seedMaster(c.a, 'W01e 甲', st.ZT01.id);
    await seedMaster(c.ghost, 'W01e 不在名單', st.ZT01.id);
    await seedMaster(c.other, 'W01e 他店人員', st.ZT02.id);
    await seedRows(st.ZT01.id, PREV, [{ code: c.a, employee_name: 'W01e 甲' }]);
    await seedSummary(st.ZT01.id, PREV, 'confirmed', 1, 1);
  });
  test.afterAll(async () => {
    if (guarded) {
      await adminDb().from('monthly_transport_pending').delete().in('year_month', [PREV, CUR]).eq('store_id', st.ZT01.id);
      await purgeWholeMonths([PREV, CUR]).catch((e) => console.error('整月清除失敗', e));
    }
    await purgeBulk(Object.values(c), st ? [st.ZT01.id] : []).catch(() => undefined);
    expect(await teardownUsers(), '清除帳號').toEqual([]);
  });

  async function shot(page: Page, name: string) {
    if (!SHOTS) return;
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${SHOTS}/desktop-1920x1080-${name}.png`, fullPage: false });
  }
  async function openQuery(page: Page) {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
    await page.waitForSelector('.menu-toggle');
    await page.click('.menu-toggle');
    await page.locator('.workspace-menu button.catalog-item[title="每月人員狀態"]').click();
    await expect(page.getByRole('heading', { name: '每月人員狀態', exact: true })).toBeVisible();
    await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
    await page.getByLabel('門市', { exact: true }).selectOption({ label: 'ZT01 ZT 測試門市 01' });
    await page.getByLabel('月份').fill(CUR);
    await page.getByRole('button', { name: '查詢人員' }).click();
    await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
  }

  test('未初始化 → 填交通費 → 預覽 → 初始化 → 名冊上看得到交通費；找不到對應的人有提醒', async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    const sm = await apiForUser(users.monthly_store_manager as any);
    const admin = await apiAs('admin');
    const errors: string[] = [];
    const zt01 = st.ZT01.id;
    try {
      const { ctx, page } = await pageForUser(browser, await sm.storageState(), testInfo);
      try {
        page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
        await openQuery(page);
        await expect(page.getByText('0 位人員')).toBeVisible();
        // 1. 店長在未初始化月份填交通費（畫面，自動列出上個月名冊）
        await page.getByRole('button', { name: '交通費用', exact: true }).click();
        const dlg = page.getByRole('dialog', { name: '交通費用' });
        await expect(dlg.getByTestId('transport-pending-mode')).toBeVisible();
        await expect(dlg.getByTestId('allowance-prefilled')).toContainText(PREV);
        await expect(dlg.locator('tbody tr')).toHaveCount(1);
        await dlg.getByRole('button', { name: '移除此列' }).click();
        await dlg.getByRole('button', { name: '新增一筆' }).click();
        await dlg.getByRole('button', { name: '選擇人員' }).click();
        // 挑人只列本店：他店人員搜不到
        await dlg.getByPlaceholder('輸入後顯示暫時候選名單').fill(c.other);
        await expect(dlg.getByText('尚無搜尋結果')).toBeVisible();
        await expect(dlg.locator('.monthly-candidates button')).toHaveCount(0);
        await dlg.getByPlaceholder('輸入後顯示暫時候選名單').fill(c.a);
        await expect(dlg.locator('.monthly-candidates button', { hasText: c.a }).first()).toBeVisible();
        await shot(page, 'transport-00-挑人只列本店');
        await dlg.locator('.monthly-candidates button', { hasText: c.a }).first().click();
        await dlg.getByRole('spinbutton', { name: '交通費' }).fill('180');
        await dlg.getByRole('textbox', { name: '原因' }).fill('支援分店往返');
        await shot(page, 'transport-01-未初始化填交通費');
        await dlg.getByRole('button', { name: /儲存/ }).click();
        await expect(dlg).toHaveCount(0, { timeout: 20_000 });
        // 非本店人員會被擋（API）
        const cur = await (await sm.get('/api/workspace/monthly/tools', { params: { store: zt01, month: CUR, op: 'allowance', kind: 'transport' } })).json();
        expect(cur.rosterExists).toBe(false);
        expect(cur.pending.map((r: any) => r.employee_code)).toEqual([c.a]);
        const foreign = await sm.post('/api/workspace/monthly/tools', { data: { store: zt01, month: CUR, op: 'transportPending', expected: cur.pending, records: [{ employee_code: 'FK9999X', monthly_transport_expense: 10, transport_expense_notes: 'x' }] } });
        expect(foreign.status()).toBe(400);
        // 另補一位之後不在名單上的人（API，同畫面使用的端點）
        const more = await sm.post('/api/workspace/monthly/tools', { data: { store: zt01, month: CUR, op: 'transportPending', expected: cur.pending,
          records: [{ ...cur.pending[0] }, { employee_code: c.ghost, monthly_transport_expense: 90, transport_expense_notes: '未列名單' }] } });
        expect(more.status(), await more.text()).toBe(200);

        // 2. 預覽
        await page.getByTestId('open-allowance-preview').click();
        const pv = page.getByRole('dialog', { name: '本月獎金／津貼填寫預覽' });
        await expect(pv.getByTestId('allowance-preview').locator('tbody tr')).toHaveCount(3);
        await expect(pv.getByTestId('preview-total')).toHaveText('270');
        await expect(pv.getByTestId('preview-transport-pending').first()).toHaveText('（待併入名冊）');
        await shot(page, 'transport-02-預覽含暫存交通費');
        await pv.getByRole('button', { name: '關閉' }).click();
      } finally {
        await ctx.close();
      }

      // 3. 管理員初始化名單 → 名冊列帶入
      const init = await admin.post('/api/workspace/monthly', { data: { action: 'initialize', store: zt01, month: CUR } });
      expect(init.status(), await init.text()).toBe(200);
      const row = await rowOf(zt01, CUR, c.a);
      expect(row, '名冊有甲').toBeTruthy();
      expect(row).toMatchObject({ monthly_transport_expense: 180, transport_expense_notes: '支援分店往返' });
      expect(await rowOf(zt01, CUR, c.ghost), '不在名單上的人沒有名冊列').toBeUndefined();
      const afterInit = await (await sm.get('/api/workspace/monthly/tools', { params: { store: zt01, month: CUR, op: 'allowance', kind: 'transport' } })).json();
      expect(afterInit.rosterExists).toBe(true);
      expect(afterInit.pending.map((r: any) => r.employee_code), '只剩未對應的人').toEqual([c.ghost]);

      // 4. 名冊上看得到交通費；未對應提醒與移除
      const { ctx: ctx2, page: page2 } = await pageForUser(browser, await sm.storageState(), testInfo);
      try {
        page2.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
        page2.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
        await openQuery(page2);
        await expect(page2.locator(`tr[data-staff="${c.a}"]`)).toBeVisible();
        await shot(page2, 'transport-03-初始化後名冊');
        await page2.getByRole('button', { name: '交通費用', exact: true }).click();
        const d2 = page2.getByRole('dialog', { name: '交通費用' });
        await expect(d2.getByRole('spinbutton', { name: '交通費' })).toHaveValue('180');
        await expect(d2.getByTestId('transport-unmapped')).toContainText(c.ghost);
        await shot(page2, 'transport-04-交通費視窗與未對應提醒');
        await d2.getByTestId('transport-unmapped').getByRole('button', { name: '移除' }).click();
        await expect(d2.getByTestId('transport-unmapped')).toHaveCount(0, { timeout: 20_000 });
        await d2.getByRole('button', { name: '關閉' }).click();
        await page2.getByTestId('open-allowance-preview').click();
        const pv2 = page2.getByRole('dialog', { name: '本月獎金／津貼填寫預覽' });
        await expect(pv2.getByTestId('preview-total')).toHaveText('180');
        await expect(pv2.getByTestId('preview-uninit')).toHaveCount(0);
        await shot(page2, 'transport-05-初始化後預覽');
        expect(await page2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '頁面層級水平溢出').toBeLessThanOrEqual(0);
      } finally {
        await ctx2.close();
      }
      expect((await adminDb().from('monthly_transport_pending').select('employee_code,merged_at').eq('store_id', zt01).eq('year_month', CUR)).data).toEqual([expect.objectContaining({ employee_code: c.a })]);
      expect(errors).toEqual([]);
    } finally {
      await sm.dispose();
      await admin.dispose();
    }
  });
});
