import { randomUUID } from 'node:crypto';
import { expect, request as playwrightRequest, test, type Page } from '@playwright/test';
import { apiAs, loginAs, TEST_ORIGIN } from '../support/auth';
import { applyProjectViewport, noPageOverflow } from '../support/w04-ui';
import { TASK_CAPABILITIES, TASK_HREFS, TASK_LABELS, TASK_MODULES_ON } from '../support/task-modules';

// 任務四模組停用（預設）：系統管理員、店長、督導；桌機 1440 與手機 390 各跑一次。只讀取，不寫入任何資料。
test.skip(TASK_MODULES_ON, '任務四模組已啟用（NEXT_PUBLIC_TASK_MODULES_ENABLED=true），停用畫面測試不適用');

const ID = randomUUID();
const APIS = ['tasks', 'dashboard', 'task-archive', 'task-management', 'task-template', `task-detail?id=${ID}`, `task-dispatch?id=${ID}`];
const LEGACY = ['/my-tasks', '/admin/templates', '/admin/archived', '/admin/create', `/admin/assign/${ID}`, `/admin/template/${ID}`, `/admin/edit/${ID}`, `/assignment/${ID}`];

test('未登入：任務 API 仍是 401', async () => {
  const anon = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN });
  try {
    for (const path of APIS) expect((await anon.get(`/api/workspace/${path}`)).status(), path).toBe(401);
  } finally {
    await anon.dispose();
  }
});

test('未登入：任務舊頁與儀表板照舊導去登入頁', async ({ page }) => {
  test.setTimeout(240_000);
  for (const path of [...LEGACY, '/dashboard']) {
    await page.goto(path, { waitUntil: 'networkidle' });
    await expect(page, path).toHaveURL(/\/login/);
  }
});

async function expectDisabledTab(page: Page, hash: string) {
  await page.goto('about:blank');
  await page.goto(`/workspace/index.html#/open/${hash}`, { waitUntil: 'networkidle' });
  const notice = page.getByTestId('task-module-disabled');
  await expect(notice, hash).toContainText('此功能已停用');
  await notice.getByRole('button', { name: '回首頁' }).click();
  await expect(page.getByRole('heading', { name: /^歡迎回來，/ })).toBeVisible();
}

for (const role of ['admin', 'store_manager', 'supervisor']) {
  test(`${role}：選單沒有四項、直接開網址看到停用畫面、API 被擋、首頁正常`, async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const api = await apiAs(role);
    let session: any;
    try {
      session = await (await api.get('/api/workspace/session')).json();
      expect(session.taskModules).toBe(false);
      for (const key of TASK_CAPABILITIES) expect(session.capabilities[key], key).toBe(false);
      const hrefs = session.navigation.flatMap((g: any) => g.items.map((i: any) => i.href));
      for (const href of TASK_HREFS) expect(hrefs).not.toContain(href);
      expect(session.navigation.map((g: any) => g.label)).not.toContain('派發任務');
      for (const path of APIS) {
        const res = await api.get(`/api/workspace/${path}`);
        expect(res.status(), path).toBe(410);
        expect(await res.text(), path).toContain('此功能已停用');
      }
      expect((await api.post('/api/workspace/task-detail', { data: {} })).status()).toBe(410);
      expect((await api.delete('/api/workspace/task-management', { data: {} })).status()).toBe(410);
      const home = await (await api.get('/api/workspace/home')).json();
      expect(home.tasks.rows).toEqual([]);
    } finally {
      await api.dispose();
    }

    const ctx = await loginAs(browser, role);
    const errors: string[] = [];
    try {
      const page = await ctx.newPage();
      await applyProjectViewport(page, testInfo);
      page.on('pageerror', (e) => errors.push(String(e)));

      // 舊版頁面
      for (const path of LEGACY) {
        await page.goto(path, { waitUntil: 'networkidle' });
        await expect(page.getByRole('heading', { name: '此功能已停用' }), path).toBeVisible();
        await expect(page.getByRole('link', { name: '回首頁' })).toHaveAttribute('href', '/');
        expect(await noPageOverflow(page), path).toBe(true);
      }
      // /dashboard 與沒權限被導去 /dashboard 的舊頁：停在首頁，不循環
      for (const path of ['/dashboard', '/admin/roles']) {
        await page.goto(path, { waitUntil: 'networkidle' });
        const finalPath = new URL(page.url()).pathname;
        expect(finalPath, path).not.toBe('/dashboard');
        if (path === '/dashboard') expect(finalPath).toBe('/');
      }
      // 舊版首頁與選單
      await page.goto('/', { waitUntil: 'networkidle' });
      for (const href of TASK_HREFS) await expect(page.locator(`a[href="${href}"], a[href$="#/open${href}"]`), href).toHaveCount(0);
      await expect(page.getByText('派發任務')).toHaveCount(0);

      // 新版工作台
      await page.goto('about:blank');
      await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { name: /^歡迎回來，/ })).toBeVisible();
      await expect(page.locator('[data-home-card="monthly-release"]')).toBeVisible();
      await expect(page.locator('[data-home-card="tasks"]')).toHaveCount(0);
      expect(await noPageOverflow(page)).toBe(true);
      await page.click('.menu-toggle');
      for (const label of TASK_LABELS) await expect(page.locator(`.workspace-menu .catalog-item[title="${label}"]`), label).toHaveCount(0);
      // 工作安排（依角色權限，測試不改角色）：有權限的人照常開啟
      const planner = page.locator('.workspace-menu button.catalog-item[title="工作安排"]');
      await expect(planner).toHaveCount(session.capabilities.workPlanner ? 1 : 0);
      if (session.capabilities.workPlanner) {
        await planner.click();
        await expect(page.locator('[role="tabpanel"]:visible')).not.toContainText('此功能已停用');
        await expect(page.locator('[role="tabpanel"]:visible .notice.error')).toHaveCount(0);
      }
      for (const hash of ['my-tasks', 'dashboard', 'task-management', 'task-archive', `task-runner/${ID}`, `task-template-editor/${ID}`]) await expectDisabledTab(page, hash);
      expect(errors, errors.join('\n')).toEqual([]);
    } finally {
      await ctx.close();
    }
  });
}
