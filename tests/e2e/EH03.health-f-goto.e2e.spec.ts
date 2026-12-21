import { expect, test, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { openNativePage, workPanel } from '../support/w05-fixtures';
import { adminDb, ehEmployee, ehLatest, ehMaster, ehMovement, ehStores, type EhStores, ehc2, purgeEh } from '../support/eh2-fixtures';
import { cleanupEhcUsers, non403, setupEhcUsers, unexpected403, watch403, type EhcUser } from '../support/eh-fixtures';

// 健檢 F「去處理」：帶提示、月份、標亮到人員異動紀錄分頁。員編 FKF5 0270～0279。
// F 員工：主檔在 ZT02，入職異動在 ZT01（異動日 MOVE_DATE，早於基準日 D）；對照組：主檔與異動都在 ZT01、同日入職。
const c = { f: ehc2(70), ctl: ehc2(71) };
const MOVE_DATE = '2025-03-12';
const MOVE_MONTH = '2025-03';

test.describe.configure({ mode: 'serial' });
test.describe('EH03 健檢 F 去處理帶入人員異動紀錄', () => {
  let st: EhStores;
  let users: Record<string, EhcUser> = {};
  let teardownUsers: () => Promise<string[]> = async () => [];
  const storeIds = () => [st.ZT01.id, st.ZT02.id, st.ZT03.id, st.ZT04.id, st.ZT05.id, st.HQ.id];

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    st = await ehStores();
    const l = await ehLatest();
    expect(MOVE_DATE < l.cutoff, '異動日需早於基準日').toBe(true);
    await cleanupEhcUsers();
    await purgeEh(storeIds());
    await ehMaster(c.f, '去處理甲', st.ZT02.id, { start_date: MOVE_DATE });
    await ehMovement(c.f, '去處理甲', st.ZT01.id, 'onboarding', MOVE_DATE);
    await ehEmployee(c.ctl, '對照乙', st.ZT01.id, { start: MOVE_DATE });
    const made = await setupEhcUsers(['hq'], st.ZT01.id);
    users = made.users;
    teardownUsers = made.teardown;
  });
  test.afterAll(async () => {
    await purgeEh(st ? storeIds() : []).catch(() => undefined);
    const left = await teardownUsers();
    expect(left, '清除臨時帳號與角色').toEqual([]);
    const rest = await adminDb().from('store_employees').select('employee_code').in('employee_code', Object.values(c));
    expect(rest.data ?? [], '測試主檔清乾淨').toEqual([]);
    const mv = await adminDb().from('employee_movement_history').select('id').in('employee_code', Object.values(c));
    expect(mv.data ?? [], '測試異動清乾淨').toEqual([]);
  });

  test('F 列去處理：開啟人員異動紀錄、月份、提示、標亮、關閉提示', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-1440', '固定員編與共用 DEV 資料，只在桌機專案執行，避免兩個專案同時寫入');
    test.setTimeout(300_000);
    const hq = await apiForUser(users.hq as any);
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    const f403 = watch403(page);
    try {
      await openNativePage(page, '員工管理');
      await workPanel(page).getByTestId('view-tab-health').click();
      const panel = workPanel(page).getByTestId('employee-health');
      await expect(panel.getByTestId('health-month')).toBeEnabled({ timeout: 30_000 });
      await panel.getByTestId('health-item').selectOption('F');
      const frow = panel.locator(`tbody tr[data-code="${c.f}"][data-item="F"]`);
      await expect(frow).toBeVisible({ timeout: 30_000 });
      await expect(panel.locator(`tbody tr[data-code="${c.ctl}"]`)).toHaveCount(0);
      await frow.getByTestId('health-handle').click();
      await expect(panel).toContainText(`已開啟「人員異動紀錄」並帶入 ${c.f} 的提示。`);
      // 異動紀錄分頁（切到前景後該頁可見）
      const mp = page.locator('section.work-page:not([hidden])');
      await expect(mp.getByRole('heading', { name: '人員異動紀錄', exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(mp.getByLabel('生效月份')).toHaveValue(MOVE_MONTH);
      const hint = mp.getByTestId('movement-focus-hint');
      await expect(hint).toBeVisible();
      await expect(hint).toContainText(c.f);
      await expect(hint).toContainText(st.ZT01.name);
      await expect(hint).toContainText(MOVE_DATE);
      await expect(hint).toContainText('不是改員工資料');
      const mrow = (code: string) => mp.locator('tbody tr:not([data-item])', { hasText: code });
      await expect(mrow(c.f)).toHaveCount(1, { timeout: 30_000 });
      await expect(mrow(c.f)).toHaveClass(/focused/);
      await expect(mrow(c.ctl)).toHaveCount(1);
      await expect(mrow(c.ctl)).not.toHaveClass(/focused/);
      await page.screenshot({ path: testInfo.outputPath('f-goto-hint.png'), fullPage: false });
      await hint.getByRole('button', { name: '關閉提示' }).click();
      await expect(hint).toHaveCount(0);
      await expect(mrow(c.f)).toBeVisible();
      await expect(mrow(c.f)).toHaveClass(/focused/);
      expect(non403(errors), 'console 錯誤').toEqual([]);
      expect(unexpected403(f403), '非預期 403').toEqual([]);
    } finally {
      await ctx.close();
      await hq.dispose();
    }
  });
});
