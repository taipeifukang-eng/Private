import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { openFromMenu } from '../support/m3-fixtures';
import { BASE, lineEnabled, llWorld, must, session, sessionFacts, type LlUser } from '../support/ll-fixtures';

// LINE 登入劇本：管理員新增使用者（不填 Email）→ 發連結 → 本人在全新瀏覽器綁定 → 使用 → 停用／恢復／解除／重新邀請。
// 需要開啟 LINE 登入的測試站與模擬 LINE（scripts/mock-line-server.cjs）。桌機 1440 與手機 390 各跑一次。

let world: ReturnType<typeof llWorld>;
let admin: LlUser;
let clerk: { id: string; name: string };
let ready = false;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  ready = await lineEnabled();
  if (!ready) return;
  world = llWorld();
  clerk = await world.role('store', ['monthly.status.view_own', 'relationship_member.view', 'relationship_member.edit', 'task.view_own']);
  admin = await world.user({ profileRole: 'admin', name: 'LL管理員' });
});
test.afterAll(async () => {
  test.setTimeout(180_000);
  await world?.cleanup();
});
test.beforeEach(() => test.skip(!ready, '測試站沒有開啟 LINE 登入（用 E2E_BASE_URL 指到開啟的測試站）'));

async function newContext(browser: Browser, testInfo: TestInfo): Promise<BrowserContext> {
  const { viewport, isMobile, hasTouch } = testInfo.project.use;
  return browser.newContext({ baseURL: BASE, viewport, isMobile, hasTouch });
}
/** 只收程式錯誤；操作被擋時瀏覽器記的「載入資源失敗」屬預期。 */
function watch(page: Page, errors: string[]) {
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
}
/** 在模擬 LINE 頁按同意。 */
async function consent(page: Page, lineId: string) {
  await expect(page.getByRole('heading', { name: '模擬 LINE 授權（測試用）' })).toBeVisible({ timeout: 30_000 });
  await page.locator('input[name=line_user_id]').fill(lineId);
  await page.locator('input[name=display_name]').fill('阿明的 LINE');
  await page.getByRole('button', { name: '同意' }).click();
}
async function lineLogin(page: Page, lineId: string) {
  await page.goto('/workspace/index.html#/login');
  await page.reload();
  await page.getByTestId('line-start').click();
  await consent(page, lineId);
}
const signedIn = (page: Page) => expect(page.locator('.menu-toggle')).toBeVisible({ timeout: 45_000 });

test('新增使用者到重新邀請的完整劇本', async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  const mobile = testInfo.project.name.startsWith('mobile');
  const suffix = mobile ? 'M' : 'D';
  const code = world.code(`J${suffix}`);
  const name = `LL新人${suffix}`;
  const line = world.lineId(`new${suffix}`);
  const stores = await world.stores();
  must(await world.db.from('store_employees').insert({ store_id: stores.ZT01.id, employee_code: code, employee_name: name, current_position: '店長', employment_type: 'full_time', is_active: true }), '員工主檔');

  const errors: string[] = [];
  const adminCtx = await newContext(browser, testInfo);
  const adminPage = await adminCtx.newPage();
  watch(adminPage, errors);
  expect((await adminCtx.request.post('/api/workspace/login', { headers: { Origin: BASE }, data: { email: admin.email, password: admin.password } })).status()).toBe(200);

  const row = () => adminPage.locator('tbody tr').filter({ hasText: code });
  const manage = async (action: 'disable' | 'enable' | 'unbind', button: string) => {
    await row().getByTestId('row-manage').click();
    await adminPage.getByTestId(`account-${action}`).click();
    await adminPage.getByRole('button', { name: button }).click();
    await expect(adminPage.getByRole('button', { name: button })).toHaveCount(0, { timeout: 30_000 });
  };
  const inviteUrl = async () => {
    const field = adminPage.getByTestId('invite-url');
    await expect(field).toBeVisible({ timeout: 30_000 });
    const url = await field.inputValue();
    await expect(adminPage.getByRole('img', { name: 'LINE 綁定連結 QR Code' })).toBeVisible();
    await adminPage.getByRole('dialog').getByRole('button', { name: '關閉', exact: true }).last().click();
    return url;
  };

  // 1. 管理員新增使用者（不填 Email）並發連結
  await openFromMenu(adminPage, '使用者管理');
  await adminPage.getByTestId('add-user-button').click();
  await adminPage.getByTestId('employee-search').fill(code);
  await adminPage.getByRole('button', { name: '帶入' }).click();
  await adminPage.getByRole('dialog').getByLabel(clerk.name).check();
  await adminPage.getByRole('button', { name: '建立使用者' }).click();
  await expect(adminPage.getByTestId('create-done')).toContainText(code, { timeout: 30_000 });
  await adminPage.getByRole('button', { name: '發送 LINE 綁定連結' }).click();
  const url = await inviteUrl();
  expect(url.startsWith(`${BASE}/workspace/index.html#/line-invite/`)).toBe(true);
  await adminPage.getByLabel('搜尋姓名／帳號／員編').fill(code);
  await expect(row()).toContainText('未填');
  await expect(row().getByTestId('line-status')).toHaveAttribute('data-status', 'invited');
  const userId = (must(await world.db.from('profiles').select('id,email').eq('employee_code', code).single(), '新帳號') as any).id as string;
  await world.assignStore(userId, 'ZT01');

  // 2. 本人在全新瀏覽器開連結 → LINE → 員編先錯一次再對
  const ctx = await newContext(browser, testInfo);
  const page = await ctx.newPage();
  watch(page, errors);
  await page.goto(url);
  await expect(page.getByTestId('line-invite')).toContainText('○');
  await expect(page.getByTestId('line-invite')).not.toContainText(name);
  await page.getByTestId('line-start').click();
  await consent(page, line);
  await page.getByTestId('line-employee-code').fill('WRONG001');
  await page.getByRole('button', { name: '完成綁定' }).click();
  await expect(page.getByRole('alert')).toContainText('還可以試 4 次');
  await page.getByTestId('line-employee-code').fill(code.toLowerCase());
  await page.getByRole('button', { name: '完成綁定' }).click();
  await signedIn(page);

  // 3. 功能、權限、門市與密碼登入的同角色同仁相同
  const peer = await world.user({ roleId: clerk.id, store: 'ZT01' });
  // 部門與職稱會影響部分選單（例如診所自費藥），比對前讓兩人的人員資料一致，差別只剩登入方式
  const profile = must(await world.db.from('profiles').select('job_title,department').eq('id', userId).single(), '新人資料') as any;
  must(await world.db.from('profiles').update(profile).eq('id', peer.id), '對照組資料');
  const peerApi = await world.passwordLogin(peer);
  const expected = sessionFacts((await session(peerApi)).body);
  await peerApi.dispose();
  const mine = await session(ctx.request);
  expect(mine.body.user.id).toBe(userId);
  expect(sessionFacts(mine.body)).toEqual(expected);
  expect(sessionFacts(mine.body).stores).toEqual(['ZT01']);
  const monthly = async (store: string) => (await ctx.request.get(`/api/workspace/monthly?month=2026-11&store=${store}`)).status();
  expect(await monthly(stores.ZT01.id), '自己門市').toBe(200);
  expect(await monthly(stores.ZT02.id), '別的門市').toBe(403);

  // 4. 登出 → 用 LINE 再登入
  await page.getByRole('button', { name: '登出' }).click();
  await expect(page.getByTestId('line-login')).toBeVisible({ timeout: 30_000 });
  expect((await session(ctx.request)).status).toBe(401);
  await page.getByTestId('line-start').click();
  await consent(page, line);
  await signedIn(page);

  // 5. 做一次會寫入資料的操作（關係會員申請，清除時刪除）
  await openFromMenu(page, '關係會員');
  await page.getByRole('button', { name: '新增關係會員申請' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('關係會員姓名').fill(`LL測試會員${world.tag}${suffix}`);
  await dialog.getByLabel('電話').fill('0900000000');
  await dialog.getByLabel('關係', { exact: true }).fill('朋友');
  await dialog.getByRole('button', { name: '送出申請' }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  const saved = must(await world.db.from('relationship_members').select('member_name').eq('created_by', userId), '寫入結果') as any[];
  expect(saved.map((r) => r.member_name)).toEqual([`LL測試會員${world.tag}${suffix}`]);

  // 6. 停用 → 立即被擋、不能再登入
  const before = await ctx.storageState();
  await adminPage.getByRole('button', { name: '重新整理' }).click();
  await expect(row().getByTestId('line-status')).toHaveAttribute('data-status', 'bound');
  await manage('disable', '確認停用');
  await expect(row()).toContainText('停用登入');
  expect([401, 403]).toContain((await session(ctx.request)).status);
  expect([401, 403]).toContain(await monthly(stores.ZT01.id));
  await lineLogin(page, line);
  await expect(page.getByTestId('line-result')).toContainText('這個帳號已停用', { timeout: 30_000 });

  // 7. 恢復 → 停用前的舊登入沒有復活，可重新登入
  await manage('enable', '確認恢復');
  const old = await browser.newContext({ baseURL: BASE, storageState: before });
  expect((await session(old.request)).status, '舊登入').toBe(401);
  await old.close();
  await lineLogin(page, line);
  await signedIn(page);

  // 8. 解除綁定 → 被登出，LINE 登入顯示未綁定
  await manage('unbind', '確認解除');
  await expect(row().getByTestId('line-status')).toHaveAttribute('data-status', 'none');
  expect((await session(ctx.request)).status).toBe(401);
  await lineLogin(page, line);
  await expect(page.getByTestId('line-result')).toContainText('尚未綁定任何帳號', { timeout: 30_000 });

  // 9. 重新邀請 → 舊連結無效，新連結可綁定
  await row().getByTestId('row-invite').click();
  const again = await inviteUrl();
  expect(again).not.toBe(url);
  await page.goto(url);
  await expect(page.getByTestId('line-invite').getByRole('alert')).toContainText('這個綁定連結無法使用');
  await page.goto(again);
  await page.getByTestId('line-start').click();
  await consent(page, line);
  await page.getByTestId('line-employee-code').fill(code);
  await page.getByRole('button', { name: '完成綁定' }).click();
  await signedIn(page);
  expect((await session(ctx.request)).body.user.id).toBe(userId);

  expect(errors, errors.join('\n')).toEqual([]);
  await ctx.close();
  await adminCtx.close();
});

test('舊版 /login 頁：有「使用 LINE 登入」，密碼表單保留，登入後回首頁', async ({ browser }, testInfo) => {
  test.setTimeout(150_000);
  const ctx = await newContext(browser, testInfo);
  try {
    const probe = await ctx.request.get('/login', { maxRedirects: 0 });
    test.skip(probe.status() !== 200, '此測試站把 /login 轉到新版工作台（DEV 預設）；舊版頁只在沒有開轉址的環境看得到');
    const u = await world.user({ roleId: clerk.id });
    const line = world.lineId(`legacy${testInfo.project.name}`);
    must(await world.db.from('line_login_accounts').insert({ user_id: u.id, line_user_id: line, bound_via: 'invite' }), '綁定');
    const page = await ctx.newPage();
    await page.goto('/login', { waitUntil: 'networkidle' });
    await expect(page.locator('input[type=password]')).toBeVisible();
    await page.getByTestId('line-start').click();
    await consent(page, line);
    await page.waitForURL(`${BASE}/`, { timeout: 45_000 });
    expect((await session(ctx.request)).body.user.id).toBe(u.id);
  } finally {
    await ctx.close();
  }
});
