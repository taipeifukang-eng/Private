import { expect, test, type Page } from '@playwright/test';
import { loginAs } from '../support/auth';
import { applyProjectViewport, collectErrors, noPageOverflow, openNativePage, workPanel } from '../support/w05-fixtures';
import { w06Code, registerW06 } from '../support/w06-fixtures';
import { purgeDual, seedDualEmployee, ztStores } from '../support/w07-dual-fixtures';

// 雙店長異動畫面（人員異動管理 → 雙店長異動）：擔任、確認視窗、收據、歷史頁隱藏編輯刪除、作廢。
// 員編 FKF7xxxx 流水 55／56、日期 2099-08，測後清除。
test('雙店長異動分頁：擔任 → 歷史列不可編輯刪除 → 作廢', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const mobile = testInfo.project.name === 'mobile-390';
  const code = w06Code('FKF', mobile ? 56 : 55);
  const z = await ztStores();
  const zs = Object.values(z).map((x) => x.id);
  await purgeDual([code], zs);
  const ctx = await loginAs(browser, 'admin');
  try {
    await seedDualEmployee(code, z.ZT01);
    await registerW06([code]).catch(() => undefined);
    const page: Page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    const errors = collectErrors(page);
    await openNativePage(page, '人員異動管理');
    await page.getByRole('button', { name: /雙店長異動/ }).click();
    const p = workPanel(page);
    await p.getByTestId('dual-search').fill(code);
    await p.getByTestId('dual-pick-' + code).click();
    await expect(p.getByTestId('dual-status')).toContainText('目前不是雙店長');
    await p.getByTestId('dual-date').fill('2099-08-10');
    await p.getByTestId('dual-store-0').selectOption(z.ZT01.id);
    await p.getByTestId('dual-store-1').selectOption(z.ZT02.id);
    await p.getByTestId('dual-role-1').selectOption('acting_manager');
    await p.getByTestId('dual-notes').fill('E2E 擔任');
    await p.getByTestId('dual-review').click();
    await expect(page.getByTestId('dual-review-summary')).toContainText('代理店長');
    await page.getByTestId('dual-confirm').click();
    await expect(p.getByTestId('dual-receipt')).toBeVisible({ timeout: 60_000 });
    await expect(p.getByTestId('dual-status')).toContainText('目前是雙店長');
    expect(await noPageOverflow(page), '頁面層級水平溢出').toBe(true);

    // 歷史頁：雙店長列有類型、沒有修改刪除按鈕
    await page.getByRole('button', { name: '查看歷史紀錄' }).click();
    await p.getByLabel('生效月份').fill('2099-08');
    await p.getByRole('button', { name: '查詢紀錄' }).click();
    const rows = p.locator('tbody tr', { hasText: code }).filter({ hasText: '擔任雙店長' });
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });
    expect(await rows.count()).toBe(2);
    await expect(rows.first().getByTestId('movement-dual-hint')).toBeVisible();
    await expect(rows.first().getByTestId('movement-edit')).toHaveCount(0);
    await expect(rows.first().getByTestId('movement-delete')).toHaveCount(0);

    // 作廢
    await page.getByRole('button', { name: /雙店長異動/ }).click();
    await expect(p.getByTestId('dual-latest')).toContainText('擔任雙店長');
    await p.getByTestId('dual-void').click();
    await page.getByTestId('dual-void-confirm').click();
    await expect(p.getByTestId('dual-void-receipt')).toBeVisible({ timeout: 60_000 });
    await expect(p.getByTestId('dual-status')).toContainText('目前不是雙店長');
    expect(errors.filter((e) => !/favicon/i.test(e)), errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
    await purgeDual([code], zs).catch(() => undefined);
  }
});
