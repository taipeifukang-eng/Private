import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { apiForUser, setupM5Users, type M5User } from '../support/m5-fixtures';
import { createAdminLevelRole, createAuthUser, createPlainRole, deleteAdminLevelRole, profileRole, userRoleRows } from '../support/m5-org-fixtures';
import { applyProjectViewport, noPageOverflow } from '../support/w04-ui';
import { openFromMenu } from '../support/m3-fixtures';
import { loginAs } from '../support/auth';
import { adminDb } from '../support/w05-fixtures';

// P06 e2e（M5 Q13、Q14）：把人改成管理員、或加進管理員等級角色之前，畫面先跳出醒目確認；取消就不會寫入。
// 重置密碼按鈕只有舊式身分為管理員的人看得到。桌機 1440 與手機 390 各跑一次。

let users: Record<string, M5User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let target: { id: string; email: string };
let plainRole: { id: string; code: string; name: string };
let ownerRole: { id: string; code: string; name: string } | null = null;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const s = await setupM5Users(['user_editor', 'user_admin', 'role_assigner']);
  users = s.users;
  teardownUsers = s.teardown;
  await deleteAdminLevelRole();
  plainRole = await createPlainRole('p06e2eplain');
  ownerRole = await createAdminLevelRole();
  target = await createAuthUser('p06-e2e-target', { employeeCode: 'ZTP06E2E' });
});
test.afterAll(async () => {
  await deleteAdminLevelRole();
  expect(await teardownUsers(), '清除帳號與角色').toEqual([]);
});

async function contextFor(browser: Browser, key: string): Promise<BrowserContext> {
  const api = await apiForUser(users[key]);
  const state = await api.storageState();
  await api.dispose();
  return browser.newContext({ baseURL: 'http://localhost:3002', storageState: state });
}
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}
async function openUsers(page: Page) {
  await openFromMenu(page, '使用者管理');
  await expect(page.getByRole('heading', { name: '使用者管理', exact: true })).toBeVisible();
  await page.getByLabel('搜尋姓名／帳號／員編').fill(target.email);
  await expect(page.locator('tbody tr').filter({ hasText: target.email })).toHaveCount(1);
}

test('Q13 使用者管理：改成管理員前先跳出醒目確認，取消不寫入、確認才寫入；改成主管不需確認', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const ctx = await contextFor(browser, 'user_editor');
  try {
    const page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    const errors = watchErrors(page);
    await openUsers(page);
    const row = () => page.locator('tbody tr').filter({ hasText: target.email });
    // 重置密碼只有舊式管理員看得到
    await expect(row().getByRole('button', { name: '重置密碼' })).toHaveCount(0);

    await row().getByRole('button', { name: '變更角色' }).click();
    await page.getByRole('dialog').getByLabel('相容角色').selectOption('admin');
    await page.getByRole('button', { name: '確認變更' }).click();
    const warning = page.getByTestId('admin-grant-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('此人將擁有完整管理權限');
    expect(await profileRole(target.id), '確認前尚未寫入').toBe('member');
    // 取消：回到變更角色視窗、不寫入
    await page.getByRole('dialog').filter({ has: warning }).getByRole('button', { name: '取消' }).click();
    await expect(warning).toHaveCount(0);
    expect(await profileRole(target.id)).toBe('member');
    // 再來一次並確認
    await page.getByRole('button', { name: '確認變更' }).click();
    await expect(warning).toBeVisible();
    await page.getByTestId('admin-grant-confirm').click();
    await expect(page.getByRole('status').filter({ hasText: '已更新使用者' })).toBeVisible({ timeout: 30_000 });
    expect(await profileRole(target.id)).toBe('admin');

    // 降級與改成主管都不需要這道確認
    await row().getByRole('button', { name: '變更角色' }).click();
    await page.getByRole('dialog').getByLabel('相容角色').selectOption('manager');
    await page.getByRole('button', { name: '確認變更' }).click();
    await expect(page.getByRole('status').filter({ hasText: '已更新使用者' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('admin-grant-warning')).toHaveCount(0);
    await expect.poll(() => profileRole(target.id), { timeout: 30_000 }).toBe('manager');
    expect(await noPageOverflow(page), '頁面層級水平溢出').toBe(true);
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('Q14 重置密碼按鈕：舊式身分是管理員的人看得到；持有使用者權限但不是管理員的人看不到', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const ctx = await contextFor(browser, 'user_admin');
  try {
    const page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    await openUsers(page);
    await expect(page.locator('tbody tr').filter({ hasText: target.email }).getByRole('button', { name: '重置密碼' })).toBeVisible();
  } finally {
    await ctx.close();
  }
});

test('Q13 角色管理：加進一般角色直接成功；加進管理員等級角色先跳出醒目確認，取消不寫入、確認才寫入', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const ctx = await contextFor(browser, 'role_assigner');
  try {
    const page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    const errors = watchErrors(page);
    const openRoleUsers = async (name: string) => {
      await openFromMenu(page, '角色權限管理');
      await page.getByLabel('搜尋角色').fill(name);
      await page.locator('tbody tr').filter({ hasText: name }).getByRole('button', { name: '查看／設定' }).click();
      await page.getByRole('button', { name: '使用者指派' }).click();
      await expect(page.getByLabel('批次指派員工編號')).toBeVisible();
    };

    // 一般角色：沒有確認、直接指派
    await openRoleUsers(plainRole.name);
    await page.getByLabel('批次指派員工編號').fill('ZTP06E2E');
    await page.getByRole('button', { name: '指派使用者' }).click();
    await expect(page.getByTestId('admin-grant-warning')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: '成功指派' }).first()).toBeVisible({ timeout: 30_000 });
    expect((await userRoleRows(target.id, plainRole.id)).length).toBe(1);

    if (!ownerRole) return; // DEV 已有 owner_role 角色：不動別人的角色
    await openRoleUsers(ownerRole.name);
    await page.getByLabel('批次指派員工編號').fill('ZTP06E2E');
    await page.getByRole('button', { name: '指派使用者' }).click();
    const warning = page.getByTestId('admin-grant-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('此人將擁有完整管理權限');
    expect(await userRoleRows(target.id, ownerRole.id), '確認前尚未寫入').toEqual([]);
    await page.getByRole('dialog').filter({ has: warning }).getByRole('button', { name: '取消' }).click();
    await expect(warning).toHaveCount(0);
    expect(await userRoleRows(target.id, ownerRole.id)).toEqual([]);
    await page.getByRole('button', { name: '指派使用者' }).click();
    await expect(warning).toBeVisible();
    await page.getByTestId('admin-grant-confirm').click();
    await expect(page.getByRole('status').filter({ hasText: '成功指派' }).first()).toBeVisible({ timeout: 30_000 });
    expect((await userRoleRows(target.id, ownerRole.id)).length).toBe(1);
    expect(await noPageOverflow(page), '頁面層級水平溢出').toBe(true);
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('角色權限：角色帶有已停用的權限時，儲存不會被誤判成「已被其他管理者更新」；真的被別人改過才擋', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const db = adminDb();
  const code = 'zt.p06inactive.view', tag = testInfo.project.name.replace(/\W/g, '');
  const role = await createPlainRole(`p06perm${tag}`);
  const ctx = await loginAs(browser, 'admin');
  try {
    await db.from('permissions').delete().eq('code', code);
    const added = await db.from('permissions').insert({ module: 'zt', feature: 'p06inactive', code, action: 'view', description: '自動測試：已停用權限', is_active: false }).select('id').single();
    expect(added.error).toBeNull();
    expect((await db.from('role_permissions').insert({ role_id: role.id, permission_id: added.data!.id, is_allowed: true })).error).toBeNull();
    const granted = async () => ((await db.from('role_permissions').select('permissions(code)').eq('role_id', role.id)).data as any[]).map((r) => r.permissions.code);

    const page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    await openFromMenu(page, '角色權限管理');
    await page.getByLabel('搜尋角色').fill(role.code);
    await page.locator('tbody tr', { hasText: role.code }).getByRole('button').first().click();
    const dialog = page.getByRole('dialog').first();
    await dialog.getByRole('button', { name: '權限設定' }).click();
    const save = async (search: string) => {
      await dialog.getByLabel('搜尋權限').fill(search);
      const box = dialog.locator('input[data-permission-id]').first();
      await box.evaluate((el) => { const d = el.closest('details'); if (d) d.open = true; });
      await box.click();
      await dialog.getByRole('button', { name: '檢視變更並儲存' }).click();
      await page.getByRole('button', { name: '確認儲存權限' }).click();
    };
    // 連續存兩次都要成功
    await save('employee_purchase.view');
    await expect.poll(granted, { timeout: 30_000 }).toContain('employee_purchase.view');
    await expect(page.getByText('已被其他管理者更新')).toHaveCount(0);
    await save('employee_purchase.import');
    await expect.poll(granted, { timeout: 30_000 }).toContain('employee_purchase.import');
    // 真的有人在別處改過：仍要擋下
    const other = await db.from('permissions').select('id').eq('code', 'employee_purchase.leavers').single();
    expect((await db.from('role_permissions').insert({ role_id: role.id, permission_id: other.data!.id, is_allowed: true })).error).toBeNull();
    await save('employee_purchase.import');
    await expect(page.getByText('已被其他管理者更新')).toBeVisible({ timeout: 30_000 });
    expect(await granted()).toContain('employee_purchase.leavers');
  } finally {
    await ctx.close();
    await db.from('role_permissions').delete().eq('role_id', role.id);
    await db.from('permissions').delete().eq('code', code);
    await db.from('roles').delete().eq('id', role.id);
  }
});
