import { expect, test } from '@playwright/test';
import { apiAs } from '../support/auth';
import { noPageOverflow, openFromMenu, pageFor, shell } from '../support/g01-ui';

// 總務整併第二批 G6：全域選單「庫存管理」改開新版庫存總覽（kind = ga-inventory）。
// 1. 有庫存餘額／流水／過帳權限的人（總務 ga_staff、管理員）：點選單直接開新版頁籤，不跳舊版網址。
// 2. 只有「庫存調撥」權限的人（ga_inv_transfer_only）：進不了庫存總覽頁，選單不再列這個入口（原本會看得到卻進不去）。
// 3. 沒有「進入總務服務中心」開關的帳號，選單看不到，也打不開。
// 只讀測試，不寫資料；桌機 1440 與手機 390 都會跑（由 Playwright project 決定 viewport）。
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));

test.describe.configure({ mode: 'serial' });

test('總務與管理員：全域選單「庫存管理」開新版庫存總覽頁籤', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  for (const role of ['ga_staff', 'admin']) {
    const { ctx, page, errors } = await pageFor(browser, role, testInfo);
    try {
      await openFromMenu(page, '庫存管理');
      // 新版頁籤：總務外殼出現，標題是庫存餘額與流水（同一頁，預設庫存總覽）
      await expect(shell(page), role).toBeVisible();
      await expect(page.getByRole('heading', { name: /庫存/ }).locator('visible=true').first(), role).toBeVisible();
      // 沒有被導去舊版網址
      expect(page.url(), role).toContain('/workspace/');
      expect(page.url(), role).not.toMatch(/\/general-affairs\/inventory$/);
      expect(await noPageOverflow(page), role).toBe(true);
      expect(real(errors), `${role} console 錯誤`).toEqual([]);
    } finally {
      await ctx.close();
    }
  }
});

test('只有庫存調撥權限的人：選單沒有「庫存管理」入口（不會看得到卻進不去）', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const api = await apiAs('ga_inv_transfer_only');
  try {
    const res = await api.get('/api/workspace/session');
    expect(res.status()).toBe(200);
    const hrefs: string[] = (await res.json()).navigation.flatMap((g: { items: { href: string }[] }) => g.items.map((i) => i.href));
    expect(hrefs).not.toContain('/general-affairs/inventory');
  } finally {
    await api.dispose();
  }
  const { ctx, page } = await pageFor(browser, 'ga_inv_transfer_only', testInfo);
  try {
    await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
    await page.waitForSelector('.menu-toggle');
    await page.click('.menu-toggle');
    await expect(page.locator('.workspace-menu button.catalog-item[title="庫存管理"]')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test('庫存記帳與庫存餘額的單一權限帳號：選單有「庫存管理」，session 的導覽項目帶新版頁面種類', async () => {
  for (const role of ['ga_inv_txn_only', 'ga_po_stock_only']) {
    const api = await apiAs(role);
    try {
      const res = await api.get('/api/workspace/session');
      expect(res.status(), role).toBe(200);
      const items = (await res.json()).navigation.flatMap((g: { items: { href: string; kind?: string }[] }) => g.items);
      expect(items.find((i: { href: string }) => i.href === '/general-affairs/inventory'), role).toMatchObject({ kind: 'ga-inventory' });
    } finally {
      await api.dispose();
    }
  }
});
