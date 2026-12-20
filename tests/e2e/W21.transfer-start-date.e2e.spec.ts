import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiAs, loginAs } from '../support/auth';
import {
  adminDb, applyProjectViewport, collectErrors, masterOf, openNativePage, p02Code, p02Stores, purgeP02, purgeReceipts, registerP02, seedMaster, workPanel,
} from '../support/p02-fixtures';

// W21 e2e（補丁 167）：調店帶到職日。角色接力：
//   店長／督導申請調店（走與新版「新增調店申請」相同的 API）→ 總部（管理員代確認）在「調店登記確認」確認生效
//   → 員工管理（新店）看到這位員工的到職日有值（沿用原店）→ 人資的「主檔健檢」頁在新店沒有這位員工的 Q（到職日缺漏），
//   而刻意留空到職日的對照員工會出現 Q（證明 Q 清單有在運作）。
// 資料：員編 FKF6xxxx（P02 保留範圍，編號用 70／71 避開 P02 自己的案例）；門市 ZT01（原店）→ ZT04（新店）。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

test('調店確認後，新店主檔帶到職日、員工管理看得到、健檢頁沒有 Q', async ({ browser }, testInfo) => {
  const mobile = testInfo.project.name === 'mobile-390';
  const code = p02Code('FKF', mobile ? 71 : 70);
  const ctl = p02Code('FKF', mobile ? 73 : 72);
  const st = await p02Stores();
  const started = new Date().toISOString();
  const admin: APIRequestContext = await apiAs('admin');
  await purgeP02([code, ctl]);
  const ctx = await loginAs(browser, 'admin');
  try {
    await registerP02([code, ctl]);
    await seedMaster(code, 'W21 調店甲', st.ZT01, { startDate: '2090-03-15' });
    await seedMaster(ctl, 'W21 對照乙', st.ZT04, { startDate: '2090-03-15' });
    await adminDb().from('store_employees').update({ start_date: null }).eq('employee_code', ctl);
    // 1) 申請調店（店長／督導的申請動作）
    const created = await admin.post('/api/workspace/transfers/create', { data: { requestId: randomUUID(), data: { employee_code: code, employee_name: 'W21 調店甲', from_store_id: st.ZT01, to_store_id: st.ZT04, notes: '' } } });
    expect(created.status(), await created.text()).toBe(200);

    // 2) 總部在畫面上確認生效
    const page: Page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    const errors = collectErrors(page);
    await openNativePage(page, '人員異動管理');
    await page.getByRole('button', { name: '調店登記確認' }).click();
    const p = workPanel(page);
    await p.getByLabel('搜尋申請').fill(code);
    const row = p.locator('tbody tr', { hasText: code });
    await expect(row).toBeVisible({ timeout: 60_000 });
    await row.getByRole('button', { name: '確認調店' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('生效日期').fill('2099-08-20');
    await dialog.getByRole('button', { name: '核對調店影響' }).click();
    await dialog.getByRole('button', { name: '確認生效' }).click();
    await expect(p.getByText(/主檔與月資料已同步/)).toBeVisible({ timeout: 60_000 });

    // 3) 資料層：新店只有一筆在職列，到職日沿用原店
    const active = (await masterOf(code)).filter((m) => m.is_active);
    expect(active.map((m) => m.store_id)).toEqual([st.ZT04]);
    expect(active[0].start_date).toBe('2090-03-15');

    // 4) 員工管理：新店的這位員工到職日有值
    await openNativePage(page, '員工管理');
    const emp = workPanel(page);
    await emp.getByLabel('搜尋員工').fill(code);
    const erow = emp.locator('tbody tr', { hasText: code });
    await expect(erow.first()).toBeVisible({ timeout: 60_000 });
    await expect(erow.first()).toContainText('2090-03-15');

    // 5) 人資的主檔健檢：新店沒有這位員工的 Q，對照員工（到職日留空）有 Q
    await emp.getByTestId('view-tab-health').click();
    const panel = emp.getByTestId('employee-health');
    await expect(panel.getByTestId('health-month')).toBeEnabled({ timeout: 30_000 });
    await panel.getByTestId('health-store').selectOption('ZT04');
    const q = (c: string) => panel.locator(`tbody tr[data-code="${c}"][data-item="Q"]`);
    await expect(q(ctl)).toBeVisible({ timeout: 30_000 });
    await expect(q(code)).toHaveCount(0);
    expect(errors.filter((e) => !/status of 403/.test(e)), errors.join('\n')).toEqual([]);
  } finally {
    await registerP02([code, ctl]).catch(() => undefined);
    await purgeP02([code, ctl]).catch(() => undefined);
    await purgeReceipts(started, [st.ZT01, st.ZT04]).catch(() => undefined);
    await admin.dispose();
    await ctx.close();
  }
});
