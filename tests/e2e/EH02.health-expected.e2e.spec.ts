import { expect, test, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { openNativePage, workPanel } from '../support/w05-fixtures';
import {
  addDays, adminDb, ehEmployee, ehLatest, ehPromotion, ehQuietWindow, ehRoster, ehStores, type EhStores, ehc2, fixLogOf, purgeEh,
} from '../support/eh2-fixtures';
import { cleanupEhcUsers, non403, setupEhcUsers, unexpected403, watch403, type EhcUser } from '../support/eh-fixtures';

// 補丁 166 健檢「主檔應有值」畫面劇本：總部人資（有 employees.health_check）在最新月份看到判斷基準提示，
// 升職型 H 走「依異動更新主檔」、兼職職稱 H 走「依名單更新主檔」，S 列只有「去處理」「不再提醒」沒有勾選框。
// 角色：臨時帳號 ehc_test_hq（建立與清除由 setupEhcUsers 負責，前綴 ehc_test_，不與角色矩陣撞名）。
// DEV 的升職同步排程每分鐘一次，會把「主檔職位與升職異動不符」的人自動對齊，所以升職型資料在每分鐘的前段才建立並馬上操作。

const c = { hp: ehc2(91), pt: ehc2(92), s1: ehc2(93) };
const benign = non403;

test.describe.configure({ mode: 'serial' });
test.describe('EH02 健檢主檔應有值劇本', () => {
  let st: EhStores;
  let users: Record<string, EhcUser> = {};
  let teardownUsers: () => Promise<string[]> = async () => [];
  let LM = '';
  let D = '';
  const storeIds = () => [st.ZT01.id, st.ZT02.id, st.ZT03.id, st.ZT04.id, st.ZT05.id, st.HQ.id];
  const row = (page: Page, code: string, item: string) => workPanel(page).locator(`[data-testid=employee-health] tbody tr[data-code="${code}"][data-item="${item}"]`);

  async function seed() {
    await purgeEh(storeIds());
    const z1 = st.ZT01.id;
    // 兼職職稱：名單（已確認）寫兼職助理，主檔還是專員
    await ehEmployee(c.pt, '兼職甲', z1, { position: '專員' });
    await ehRoster(z1, LM, c.pt, '兼職甲', { position: '兼職助理', status: 'confirmed', start_date: '2026-01-05' });
    // S：名單寫代理店長但主檔與異動都是專員
    await ehEmployee(c.s1, '單甲', z1, { position: '專員' });
    await ehRoster(z1, LM, c.s1, '單甲', { position: '代理店長', status: 'confirmed', start_date: '2026-01-05' });
  }
  async function seedPromotion() {
    const z1 = st.ZT01.id;
    await ehEmployee(c.hp, '升甲', z1, { position: '專員' });
    await ehPromotion(c.hp, '升甲', z1, addDays(D, -10), '主任', '專員');
    await ehRoster(z1, LM, c.hp, '升甲', { position: '主任', status: 'confirmed', start_date: '2026-01-05' });
  }

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    st = await ehStores();
    const l = await ehLatest();
    LM = l.month;
    D = l.cutoff;
    await cleanupEhcUsers();
    const made = await setupEhcUsers(['hq', 'noperm', 'sm'], st.ZT01.id);
    users = made.users;
    teardownUsers = made.teardown;
  });
  test.afterAll(async () => {
    await purgeEh(st ? storeIds() : []).catch(() => undefined);
    const left = await teardownUsers();
    expect(left, '清除臨時帳號與角色').toEqual([]);
  });

  test('1. 總部人資：判斷基準提示、依異動更新（升職）、依名單更新（兼職職稱）、S 列只能去處理與不再提醒', async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    await seed();
    const hq = await apiForUser(users.hq as any);
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    const f403 = watch403(page);
    try {
      await openNativePage(page, '員工管理');
      await workPanel(page).getByTestId('view-tab-health').click();
      const panel = workPanel(page).getByTestId('employee-health');
      await expect(panel.getByTestId('health-month')).toBeEnabled({ timeout: 30_000 });
      // 升職型資料要在排程空檔建立並馬上操作
      await ehQuietWindow(50);
      await seedPromotion();
      await panel.getByRole('button', { name: '重新整理' }).click();
      await expect(panel.getByTestId('health-month')).toHaveValue(LM);
      await expect(panel.getByTestId('health-basis')).toContainText(D);
      await expect(panel.getByTestId('health-not-latest')).toHaveCount(0);
      await expect(panel.locator('.health-card')).toHaveCount(17);
      await panel.getByTestId('health-store').selectOption('ZT01');
      await expect(row(page, c.hp, 'H')).toBeVisible({ timeout: 30_000 });
      await expect(row(page, c.hp, 'H')).toContainText('依異動應為「主任」');
      // S 列：沒有勾選框，有「去處理」與「不再提醒」，並列出原因
      const s = row(page, c.s1, 'S');
      await expect(s).toBeVisible();
      await expect(s.getByTestId('health-check')).toHaveCount(0);
      await expect(s.getByTestId('health-handle')).toBeVisible();
      await expect(s.getByTestId('health-ack')).toBeVisible();
      await expect(s.getByTestId('health-s-reasons')).toContainText('職位');
      // 依異動更新：兩個按鈕各自只算自己的列
      await expect(panel.getByTestId('health-fix-movement')).toBeDisabled();
      await row(page, c.hp, 'H').getByTestId('health-check').check();
      await expect(panel.getByTestId('health-fix-movement')).toContainText('（1）');
      await expect(panel.getByTestId('health-fix')).toContainText('（0）');
      await panel.getByTestId('health-fix-movement').click();
      const confirm = page.getByRole('dialog', { name: '依異動更新主檔' });
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText('職位：專員 → 主任');
      await expect(confirm).toContainText('升職');
      await confirm.getByTestId('health-fix-confirm').click();
      const result = page.getByRole('dialog', { name: '更新結果' });
      await expect(result.getByTestId('health-fix-summary')).toContainText('已更新 1 筆，跳過 0 筆', { timeout: 30_000 });
      await page.keyboard.press('Escape');
      await expect(row(page, c.hp, 'H')).toHaveCount(0, { timeout: 30_000 });
      const m = await adminDb().from('store_employees').select('position,current_position').eq('employee_code', c.hp).single();
      expect(m.data).toMatchObject({ position: '主任', current_position: '主任' });
      expect((await fixLogOf(c.hp)).some((x) => x.field === 'position' && x.new_value === '主任')).toBe(true);
      // 依名單更新（兼職職稱）
      await row(page, c.pt, 'H').getByTestId('health-check').check();
      await expect(panel.getByTestId('health-fix')).toContainText('（1）');
      await panel.getByTestId('health-fix').click();
      const confirm2 = page.getByRole('dialog', { name: '依名單更新主檔' });
      await expect(confirm2).toContainText('職位：專員 → 兼職助理');
      await confirm2.getByTestId('health-fix-confirm').click();
      await expect(result.getByTestId('health-fix-summary')).toContainText('已更新 1 筆，跳過 0 筆', { timeout: 30_000 });
      await page.keyboard.press('Escape');
      await expect(row(page, c.pt, 'H')).toHaveCount(0, { timeout: 30_000 });
      // S 不再提醒與取消標記
      await s.getByTestId('health-ack').click();
      const dlg = page.getByRole('dialog', { name: '不再提醒' });
      await dlg.getByTestId('health-ack-reason').fill('名單先這樣');
      await dlg.getByTestId('health-ack-submit').click();
      await expect(row(page, c.s1, 'S')).toHaveCount(0);
      await panel.getByTestId('health-show-acked').check();
      await expect(row(page, c.s1, 'S').getByTestId('health-unack')).toBeVisible();
      await row(page, c.s1, 'S').getByTestId('health-unack').click();
      await expect(row(page, c.s1, 'S').getByTestId('health-ack')).toBeVisible();
      // 非最新月份：整頁只供查看
      const other = (await panel.getByTestId('health-month').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).find((v) => v && v !== LM)!;
      await panel.getByTestId('health-month').selectOption(other);
      await expect(panel.getByTestId('health-not-latest')).toBeVisible({ timeout: 30_000 });
      await expect(panel.getByTestId('health-fix-movement')).toBeDisabled();
      await expect(panel.getByTestId('health-fix')).toBeDisabled();
      // 非最新月份不能勾選：沒有任何可勾的選取框
      await expect(panel.locator('[data-testid=health-check]:not([disabled])')).toHaveCount(0);
      expect(benign(errors), 'console 錯誤').toEqual([]);
      expect(unexpected403(f403), '只有名單預覽 API 可以 403').toEqual([]);
    } finally {
      await ctx.close();
      await hq.dispose();
    }
  });

  test('2. 沒有健檢權限的員工管理者與店長：看不到主檔健檢分頁，健檢 API 403（含新的依異動更新動作）', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    await seed();
    const noperm = await apiForUser(users.noperm as any);
    const sm = await apiForUser(users.sm as any);
    try {
      for (const who of [noperm, sm]) {
        expect((await who.get('/api/workspace/employee-health?summary=1')).status()).toBe(403);
        expect((await who.get(`/api/workspace/employee-health?month=${LM}`)).status()).toBe(403);
        const fix = await who.post('/api/workspace/employee-health', { data: { action: 'fix', month: LM, items: [{ item: 'H', employee_code: c.pt, master_id: '00000000-0000-0000-0000-000000000000', old: '專員', new: '兼職助理' }] } });
        expect(fix.status()).toBe(403);
      }
      const { ctx, page, errors } = await pageForUser(browser, await noperm.storageState(), testInfo);
      const f403 = watch403(page);
      try {
        await openNativePage(page, '員工管理');
        await expect(workPanel(page).getByLabel('搜尋員工')).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('view-tab-health')).toHaveCount(0);
        await expect(page.getByTestId('employee-health')).toHaveCount(0);
        expect(unexpected403(f403).filter((u) => !/employee-health/.test(u)), '除了健檢與名單預覽之外不可有 403').toEqual([]);
        void errors;
      } finally {
        await ctx.close();
      }
    } finally {
      await noperm.dispose();
      await sm.dispose();
    }
  });
});
