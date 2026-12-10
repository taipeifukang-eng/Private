import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiAs, loginAs } from '../support/auth';
import { setupM7Users, type M7User } from '../support/m7m8-fixtures';
import { apiForUser } from '../support/cv01-fixtures';
import {
  W05_MONTHS, addMonthlyManual, applyProjectViewport, collectErrors, noPageOverflow, openNativePage, openEmployeeCreate, resetMonths, workPanel,
} from '../support/w05-fixtures';
import {
  XLSX_MIME, activeRow, hqWorkbook, insertMaster, purgeStCodes, realUnit, registerStCodes, rowsOf, stCode, stIds, type StIds,
} from '../support/stype-fixtures';

// 員工管理「門市人員／總部人員」多角色劇本（employee-staff-type-spec.md 第 6 節五個情境，桌機 1440、手機 390 各跑一次）：
//  1. 人資（系統管理員）在新增員工選「總部人員」並挑所屬單位 → 員工管理「總部人員」頁籤看得到、單位正確，「門市人員」頁籤看不到。
//  2. 人資在編輯員工把類別改成門市（單位清空、移到門市頁籤）再改回總部並挑單位。
//  3. 人資用「總部人員範本」批次匯入：單位代碼不分大小寫、可留空；預覽顯示單位；壞單位代碼整批擋下。
//  4. 店長（臨時帳號，被指派 ZT01，可補登）在每月人員狀態手動加人搜尋：找得到門市人員、搜尋不到總部人員（含已手動補登過的總部員編）。
//     督導（臨時帳號）與店長開員工管理名冊都被擋（403）。
//  5. 調店：人資登記並確認「總部 → 門市」調店後，類別自動變成門市、單位清空、出現在門市頁籤；再調回總部又變回總部。
// 資料：員編 FKF8hh5x（W05 保留範圍）、ZT01、DEV 的總部門市 0000、DEV 既有單位；月份 2099-11；測後清除。

let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(180_000);
  const made = await setupM7Users(['monthly_store_manager', 'roster_supervisor']);
  users = made.users;
  teardownUsers = made.teardown;
});
test.afterAll(async () => {
  expect(await teardownUsers(), '清除帳號').toEqual([]);
});

const SINCE = new Date().toISOString();
const tab = (page: Page, name: string) => workPanel(page).getByRole('tab', { name: new RegExp(`^${name}（`) });
async function searchRow(page: Page, code: string) {
  const list = workPanel(page);
  await list.getByPlaceholder('員編、姓名或職位').fill(code);
  return list.locator('tbody tr', { hasText: code });
}
async function openList(page: Page) {
  await openNativePage(page, '員工管理');
  await expect(workPanel(page).getByRole('tablist', { name: '人員類別' })).toBeVisible({ timeout: 30_000 });
}
async function transfer(admin: APIRequestContext, code: string, from: string, to: string, date: string) {
  const { randomUUID } = await import('node:crypto');
  const create = await admin.post('/api/workspace/transfers/create', { data: { requestId: randomUUID(), data: { employee_code: code, employee_name: `STT ${code}`, from_store_id: from, to_store_id: to, notes: '' } } });
  expect(create.status(), await create.text()).toBe(200);
  const id = (await create.json()).id as string;
  const pv = await admin.post('/api/workspace/transfers/preview', { data: { id, effective_date: date } });
  expect(pv.status(), await pv.text()).toBe(200);
  const pb = await pv.json();
  expect(pb.canSubmit, JSON.stringify(pb.conflicts)).toBe(true);
  const ok = await admin.post('/api/workspace/transfers/confirm', { data: { id, effective_date: date, version: pb.version } });
  expect(ok.status(), await ok.text()).toBe(200);
}

test('人資新增／編輯／匯入總部員工、店長月結搜尋不到總部、調店自動換類別（UI＋API）', async ({ browser }, testInfo) => {
  test.setTimeout(480_000);
  const mobile = testInfo.project.name === 'mobile-390';
  const o = mobile ? 5 : 0;
  const code = { ui: stCode(o), imp1: stCode(o + 1), imp2: stCode(o + 2), store: stCode(o + 3), xfer: stCode(o + 4) };
  const codes = Object.values(code);
  const admin: APIRequestContext = await apiAs('admin');
  const sm = await apiForUser(users.monthly_store_manager as any);
  const sup = await apiForUser(users.roster_supervisor as any);
  const ctx = await loginAs(browser, 'admin');
  const st: StIds = await stIds();
  const unit = await realUnit();
  const unitLabel = `${unit.code} ${unit.name}`;
  const day = mobile ? '2099-07-2' : '2099-07-1';
  try {
    await purgeStCodes(codes);
    const page = await ctx.newPage();
    await applyProjectViewport(page, testInfo);
    const errors = collectErrors(page);

    // ===== 情境 1：新增總部員工 =====
    await openEmployeeCreate(page);
    const p = workPanel(page);
    await p.getByLabel('員編').first().fill(code.ui);
    await p.getByLabel('姓名').fill('STT 總部新人');
    await expect(p.getByRole('radio', { name: '門市人員' })).toBeChecked(); // 預設門市
    await expect(p.getByTestId('employee-org-unit')).toHaveCount(0);
    await p.getByRole('radio', { name: '總部人員' }).check();
    await p.getByTestId('employee-org-unit').selectOption({ label: unitLabel });
    await p.getByRole('button', { name: '核對並新增' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('總部人員');
    await expect(dialog).toContainText(unitLabel);
    await dialog.getByRole('button', { name: '確認新增' }).click();
    await expect(p.getByRole('status').filter({ hasText: `已新增 ${code.ui}` })).toBeVisible({ timeout: 30_000 });
    expect(await activeRow(code.ui)).toMatchObject({ staff_type: 'hq', org_unit_id: unit.id, store_id: st.hq });
    await registerStCodes(codes);

    await openList(page);
    const list = workPanel(page);
    await tab(page, '總部人員').click();
    let row = await searchRow(page, code.ui);
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row.getByTestId('employee-unit')).toHaveText(unitLabel);
    await tab(page, '門市人員').click();
    await expect(await searchRow(page, code.ui)).toHaveCount(0);
    await tab(page, '全部').click();
    row = await searchRow(page, code.ui);
    await expect(row.getByTestId('employee-staff-type')).toHaveText('總部');

    // ===== 情境 2：編輯改類別 =====
    await tab(page, '總部人員').click();
    row = await searchRow(page, code.ui);
    await row.getByRole('button', { name: '編輯' }).click();
    const edit = page.getByRole('dialog').filter({ hasText: '編輯員工' });
    await expect(edit.getByTestId('employee-edit-type-note')).toContainText('要換門市請用人員異動');
    await expect(edit.getByTestId('employee-edit-type')).toHaveValue('hq');
    await expect(edit.getByTestId('employee-edit-org-unit')).toHaveValue(unit.id);
    await edit.getByTestId('employee-edit-type').selectOption('store');
    await expect(edit.getByTestId('employee-edit-org-unit')).toHaveCount(0);
    await edit.getByRole('button', { name: '儲存變更' }).click();
    await expect(list.getByRole('status').filter({ hasText: '員工資料已儲存' })).toBeVisible({ timeout: 30_000 });
    expect(await activeRow(code.ui)).toMatchObject({ staff_type: 'store', org_unit_id: null, store_id: st.hq }); // 只改類別，不動 store_id
    await expect(await searchRow(page, code.ui)).toHaveCount(0); // 已離開總部頁籤
    await tab(page, '門市人員').click();
    row = await searchRow(page, code.ui);
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    // 改回總部並挑單位
    await row.getByRole('button', { name: '編輯' }).click();
    const edit2 = page.getByRole('dialog').filter({ hasText: '編輯員工' });
    await edit2.getByTestId('employee-edit-type').selectOption('hq');
    await edit2.getByTestId('employee-edit-org-unit').selectOption({ label: unitLabel });
    await edit2.getByRole('button', { name: '儲存變更' }).click();
    await expect.poll(async () => (await activeRow(code.ui)).staff_type, { timeout: 30_000 }).toBe('hq'); // 上一次儲存的提示還在畫面上，改以資料庫結果為準
    expect(await activeRow(code.ui)).toMatchObject({ staff_type: 'hq', org_unit_id: unit.id });
    await tab(page, '總部人員').click();
    await expect(await searchRow(page, code.ui)).toHaveCount(1, { timeout: 30_000 });

    // ===== 情境 3：匯入總部範本 =====
    await openNativePage(page, '批次匯入員工');
    const ip = workPanel(page);
    await ip.getByRole('radio', { name: '總部人員範本' }).check();
    await expect(ip.getByRole('button', { name: '下載總部人員範本' })).toBeVisible();
    const bad = hqWorkbook([[code.imp1, 'STT 匯入甲', '專員', '2090-01-01', 'NOPE-XYZ']]);
    await ip.locator('input[type=file]').setInputFiles({ name: 'hq-bad.xlsx', mimeType: XLSX_MIME, buffer: bad });
    await expect(ip.getByRole('alert')).toContainText('單位代碼 NOPE-XYZ 不存在或已停用', { timeout: 30_000 });
    await expect(ip.getByRole('button', { name: /確認匯入/ })).toBeDisabled();
    // 重新整理後改上傳正確檔案（整批通過才可匯入）
    await openNativePage(page, '批次匯入員工');
    const ip2 = workPanel(page);
    await ip2.getByRole('radio', { name: '總部人員範本' }).check();
    const good = hqWorkbook([[code.imp1, 'STT 匯入甲', '專員', '2090-01-01', unit.code.toLowerCase()], [code.imp2, 'STT 匯入乙', '專員', '2090-01-01', '']]);
    await ip2.locator('input[type=file]').setInputFiles({ name: 'hq-good.xlsx', mimeType: XLSX_MIME, buffer: good });
    const previewRow = ip2.locator('tbody tr', { hasText: code.imp1 });
    await expect(previewRow).toContainText(unitLabel, { timeout: 30_000 });
    await expect(ip2.locator('tbody tr', { hasText: code.imp2 })).toContainText('未設定單位');
    await ip2.getByRole('button', { name: /確認匯入 2 位員工/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: '確認送出' }).click();
    await expect(ip2.getByRole('status').filter({ hasText: '已成功匯入 2 位員工' })).toBeVisible({ timeout: 30_000 });
    expect(await activeRow(code.imp1)).toMatchObject({ staff_type: 'hq', org_unit_id: unit.id, store_id: st.hq });
    expect(await activeRow(code.imp2)).toMatchObject({ staff_type: 'hq', org_unit_id: null, store_id: st.hq });
    await registerStCodes(codes);
    await openList(page);
    await tab(page, '總部人員').click();
    await expect(await searchRow(page, code.imp1)).toContainText(unitLabel, { timeout: 30_000 });
    await expect(await searchRow(page, code.imp2)).toContainText('未設定');

    // ===== 情境 4：店長月結手動加人搜尋不到總部人員；督導與店長看不到員工名冊 =====
    const zt01 = st.zt01;
    await insertMaster(code.store, { store_id: zt01 });
    await registerStCodes(codes);
    const search = async (q: string) => {
      const res = await sm.get('/api/workspace/monthly/tools', { params: { month: W05_MONTHS.draft, store: zt01, op: 'employees', q } });
      expect(res.status(), await res.text()).toBe(200);
      return ((await res.json()).records as { employee_code: string }[]).map((r) => r.employee_code);
    };
    expect(await search(code.store)).toContain(code.store);
    expect(await search(code.ui)).not.toContain(code.ui);
    expect(await search(code.imp1)).not.toContain(code.imp1);
    // 人資先把這位總部人員手動補登到月結名冊：店長仍搜尋不到（手動列的員編屬於總部主檔且沒有門市列）
    expect((await addMonthlyManual(admin, zt01, W05_MONTHS.draft, { employee_name: 'STT 總部新人', employee_code: code.ui })).status).toBe(200);
    expect(await search(code.ui)).not.toContain(code.ui);
    // 人資把該員改成門市人員後，店長就搜尋得到
    const editState = await admin.get('/api/workspace/employees/edit', { params: { employee: code.ui } });
    const es = await editState.json();
    const put = await admin.put('/api/workspace/employees/edit', { data: { requestId: crypto.randomUUID(), expected: es.expected, data: { employee_code: code.ui, employee_name: 'STT 總部新人', current_position: es.employee.current_position || '', staff_type: 'store' } } });
    expect(put.status(), await put.text()).toBe(200);
    expect(await search(code.ui)).toContain(code.ui);
    // 名冊權限：店長、督導都被擋
    expect((await sm.get('/api/workspace/employees')).status()).toBe(403);
    expect((await sup.get('/api/workspace/employees')).status()).toBe(403);
    expect((await sup.post('/api/workspace/employees', { data: { requestId: crypto.randomUUID(), data: { employee_code: stCode(9), employee_name: 'STT 不該成功', staff_type: 'hq' } } })).status()).toBe(403);
    expect((await rowsOf(stCode(9))).length).toBe(0);
    // 還原成總部，供下一情境使用
    const es2 = await (await admin.get('/api/workspace/employees/edit', { params: { employee: code.ui } })).json();
    expect((await admin.put('/api/workspace/employees/edit', { data: { requestId: crypto.randomUUID(), expected: es2.expected, data: { employee_code: code.ui, employee_name: 'STT 總部新人', current_position: es2.employee.current_position || '', staff_type: 'hq', org_unit_id: unit.id } } })).status()).toBe(200);

    // ===== 情境 5：調店 總部 → 門市 → 總部，類別由資料庫自動同步 =====
    await insertMaster(code.xfer, { store_id: st.hq, org_unit_id: unit.id });
    expect(await activeRow(code.xfer)).toMatchObject({ staff_type: 'hq', org_unit_id: unit.id });
    await transfer(admin, code.xfer, st.hq, zt01, `${day}5`);
    expect(await activeRow(code.xfer)).toMatchObject({ staff_type: 'store', org_unit_id: null, store_id: zt01 });
    await openList(page);
    await tab(page, '門市人員').click();
    row = await searchRow(page, code.xfer);
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row.getByTestId('employee-unit')).toHaveText('ZT 測試門市 01');
    await tab(page, '總部人員').click();
    await expect(await searchRow(page, code.xfer)).toHaveCount(0);
    await transfer(admin, code.xfer, zt01, st.hq, `${day}6`);
    expect(await activeRow(code.xfer)).toMatchObject({ staff_type: 'hq', store_id: st.hq });
    await openList(page);
    await tab(page, '總部人員').click();
    await expect(await searchRow(page, code.xfer)).toHaveCount(1, { timeout: 30_000 });

    expect(await noPageOverflow(page), '頁面層級水平溢出').toBe(true);
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await registerStCodes(codes).catch(() => undefined);
    await purgeStCodes(codes, SINCE).catch(() => undefined);
    await resetMonths([st.zt01]).catch(() => undefined);
    await ctx.close();
    await sm.dispose();
    await sup.dispose();
    await admin.dispose();
  }
});
