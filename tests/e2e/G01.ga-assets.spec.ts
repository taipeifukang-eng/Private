import { expect, test, type Page } from '@playwright/test';
import {
  adminDb, apiForUser, assertGaBaseline, cleanupM7M8, m7Code, m7Name, rowsWhere, seedBalance, seedCategory, seedLocation, seedPart, setupM7Users,
  M7_FILE_PREFIX, type M7User,
} from '../support/m7m8-fixtures';
import { gaNavTo, noPageOverflow, openGaCenter, pageFor, pageForUser, shell } from '../support/g01-ui';
import { makePng } from '../support/png';

// M7/M8 G01-G05 e2e：真的操作畫面（桌機 1440 與手機 390 各跑一次）。
// 涵蓋：分類（新增、子分類、停用被擋與說明、刪除、停用）、料件（新增、重複確認、編輯、單位鎖定、附件上傳／4MB／只標記刪除、有庫存擋刪除、刪除）、
//      店長只看得到基本欄位、設備型號（含適用料件、歸戶預覽與確認、用中不能刪）、設施架型、適用料件設定（他人同時修改提示）。
let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let ctx: { partCat: any };

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const s = await setupM7Users(['real_store_manager']);
  users = s.users;
  teardownUsers = s.teardown;
  ctx = { partCat: await seedCategory('part', 'PC') };
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除帳號').toEqual([]);
});

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true }).locator('visible=true').first();
const dialog = (page: Page) => page.locator('dialog[open]');
/** 料件列：桌機是表格列，手機（390）是卡片（解讀 (d)）。 */
const partRow = (page: Page, text: string) => page.locator('tr:visible, li.part-card:visible', { hasText: text });
const notice = (page: Page, text: string | RegExp) => page.locator('.notice:visible', { hasText: text }).first();
/** 在分類選擇器裡用代碼搜尋並選取。 */
async function pickCategory(page: Page, scope: ReturnType<Page['locator']>, label: string, code: string) {
  const box = scope.getByRole('combobox', { name: new RegExp(label) });
  await box.fill(code);
  await scope.getByRole('option').filter({ hasText: code }).first().getByRole('button').first().click();
}

test('G03 料件畫面：新增、重複確認、編輯、單位鎖定、附件（照片上傳、超過 4MB 被擋、只標記刪除）、有庫存不能刪、刪除', async ({ browser }, testInfo) => {
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_staff', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '新增料件', '料件管理');
    await expect(heading(page, '新增料件')).toBeVisible();
    const form = page.locator('form.ga-create:visible');
    // 總務整併 A3：新增料件必選品類（品號自動產生），不再選舊料件分類
    await form.getByTestId('part-item-category').selectOption({ index: 1 });
    const name1 = m7Name('E2E-甲料件');
    await form.getByLabel('料件名稱').fill(name1);
    await form.getByLabel('品牌', { exact: true }).fill('E2EB');
    await form.getByLabel('型號', { exact: true }).fill('E2EM');
    await form.getByLabel('規格', { exact: true }).fill('E2ES');
    await form.getByLabel('基本庫存單位').fill('個');
    await form.getByLabel('內部備註').fill('E2E 內部備註 99 元');
    // 缺欄位會在畫面上提示
    await form.getByLabel('料件名稱').fill('');
    await form.getByRole('button', { name: '新增料件' }).click();
    await expect(form.getByText('請輸入料件名稱')).toBeVisible();
    await form.getByLabel('料件名稱').fill(name1);
    await form.getByRole('button', { name: '新增料件' }).click();
    await expect(notice(page, `已新增料件「${name1}（品號 `)).toBeVisible();
    // 同品牌＋型號＋規格再新增 -> 先顯示既有料件，確認後才建立
    await form.getByTestId('part-item-category').selectOption({ index: 1 });
    const name2 = m7Name('E2E-乙料件');
    await form.getByLabel('料件名稱').fill(name2);
    await form.getByLabel('品牌', { exact: true }).fill('E2EB');
    await form.getByLabel('型號', { exact: true }).fill('E2EM');
    await form.getByLabel('規格', { exact: true }).fill('E2ES');
    await form.getByLabel('基本庫存單位').fill('個');
    await form.getByRole('button', { name: '新增料件' }).click();
    const dup = page.getByRole('alertdialog', { name: '可能重複的料件' }).locator('visible=true');
    await expect(dup).toContainText(name1);
    expect(await rowsWhere('ga_parts', 'name', name2)).toEqual([]);
    await dup.getByRole('button', { name: '回去修改' }).click();
    await form.getByRole('button', { name: '新增料件' }).click();
    await dup.getByRole('button', { name: '仍要新增' }).click();
    await expect(notice(page, `已新增料件「${name2}（品號 `)).toBeVisible();
    expect((await rowsWhere('ga_parts', 'name', name2))).toHaveLength(1);

    // 列表：搜尋與編輯
    await gaNavTo(page, '料件列表', '料件管理');
    await expect(heading(page, '料件列表')).toBeVisible();
    const search = page.getByRole('searchbox', { name: /搜尋/ }).locator('visible=true').first();
    await search.fill(name1);
    const row = partRow(page, name1);
    await expect(row).toBeVisible();
    await expect(row).toContainText('E2E 內部備註 99 元'); // 總務看得到內部備註
    await row.getByRole('button', { name: '編輯' }).click();
    const edit = dialog(page);
    await edit.getByLabel('料件名稱').fill(m7Name('E2E-甲料件-改'));
    // 還沒有庫存：單位可以改
    await expect(edit.getByLabel('基本庫存單位')).toBeEnabled();
    await edit.getByRole('button', { name: '儲存', exact: true }).click();
    await expect(notice(page, '已儲存料件')).toBeVisible();
    const part = (await rowsWhere('ga_parts', 'name', m7Name('E2E-甲料件-改')))[0];
    expect(part).toBeTruthy();

    // 附件：照片上傳（縮小後）、PDF 超過 4MB 被擋、只標記刪除
    await search.fill(m7Name('E2E-甲料件-改'));
    await partRow(page, m7Name('E2E-甲料件-改')).getByRole('button', { name: '編輯' }).click();
    const panel = dialog(page).getByRole('region', { name: '料件照片與文件' });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('目前沒有附件');
    await panel.getByTestId('upload-input').setInputFiles({ name: `${M7_FILE_PREFIX}e2e.png`, mimeType: 'image/png', buffer: makePng({ width: 120, height: 80, inkPixels: 20 }) });
    await expect(panel.getByText(`${M7_FILE_PREFIX}e2e.png`).first()).toBeVisible();
    await panel.getByRole('button', { name: /上傳 1 個檔案/ }).click();
    await expect(panel.locator('.notice.success')).toContainText('已上傳 1 個檔案');
    await expect(panel.locator('.attachment-grid li')).toHaveCount(1);
    // 大照片（3000x2000）在瀏覽器端先縮小：畫面標示「已縮小」，儲存空間裡的檔案長邊不超過 2000 像素
    await panel.getByTestId('upload-input').setInputFiles({ name: `${M7_FILE_PREFIX}huge.png`, mimeType: 'image/png', buffer: makePng({ width: 3000, height: 2000, inkPixels: 300 }) });
    await expect(panel.locator('.upload-list')).toContainText('已從');
    await expect(panel.locator('.upload-list')).toContainText(`${M7_FILE_PREFIX}huge.jpg`);
    await panel.getByRole('button', { name: /上傳 1 個檔案/ }).click();
    await expect(panel.locator('.attachment-grid li')).toHaveCount(2);
    const huge = (await rowsWhere('ga_resource_attachments', 'resource_id', part.id)).find((r) => r.file_name === `${M7_FILE_PREFIX}huge.jpg`)!;
    expect(huge.content_type).toBe('image/jpeg');
    const bytes = Buffer.from(await (await adminDb().storage.from('general-affairs-attachments').download(huge.storage_path)).data!.arrayBuffer());
    const meta = await (await import('sharp')).default(bytes).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(2000);
    expect(Math.max(meta.width!, meta.height!)).toBeGreaterThan(1500);
    expect(bytes.length).toBeLessThan(4 * 1024 * 1024);
    await panel.getByTestId('upload-input').setInputFiles({ name: `${M7_FILE_PREFIX}big.pdf`, mimeType: 'application/pdf', buffer: Buffer.alloc(4 * 1024 * 1024 + 1, 1) });
    await expect(panel.getByRole('alert')).toContainText('超過 4MB');
    await expect(panel.getByRole('button', { name: /上傳 \d+ 個檔案/ })).toHaveCount(0);
    expect((await rowsWhere('ga_resource_attachments', 'resource_id', part.id)).filter((r) => !r.deleted_at)).toHaveLength(2);
    await panel.getByRole('button', { name: new RegExp('^刪除 ' + M7_FILE_PREFIX + 'e2e') }).click();
    const del = dialog(page).last();
    await expect(del).toContainText('原始檔案仍保留');
    await del.getByRole('button', { name: '確認刪除' }).click();
    await expect(del.getByText('請輸入刪除原因')).toBeVisible();
    await del.getByLabel('刪除原因').fill('拍錯了');
    await del.getByRole('button', { name: '確認刪除' }).click();
    await expect(panel.locator('.notice.success')).toContainText('已標記刪除');
    const att = (await rowsWhere('ga_resource_attachments', 'resource_id', part.id)).find((r) => r.file_name === `${M7_FILE_PREFIX}e2e.png`)!;
    expect(att.deleted_at).toBeTruthy();
    expect((await adminDb().storage.from('general-affairs-attachments').download(att.storage_path)).error).toBeNull();
    await dialog(page).getByRole('button', { name: '取消' }).first().click();

    // 有庫存：單位鎖定、刪除被擋並說明；庫存歸零後可刪
    const loc = await seedLocation(null, 'E2E-L');
    const bal = await seedBalance(loc.id, part.id, 4);
    await partRow(page, m7Name('E2E-甲料件-改')).getByRole('button', { name: '編輯' }).click();
    await expect(dialog(page)).toContainText('基本單位、採購單位與換算率已鎖定');
    await expect(dialog(page).getByLabel('基本庫存單位')).toBeDisabled();
    await dialog(page).getByRole('button', { name: '取消' }).first().click();
    await partRow(page, m7Name('E2E-甲料件-改')).getByRole('button', { name: '刪除' }).click();
    await expect(dialog(page)).toContainText('仍有庫存');
    await expect(dialog(page).getByRole('button', { name: '確認刪除' })).toHaveCount(0);
    await dialog(page).getByRole('button', { name: '關閉' }).click();
    await adminDb().from('ga_inventory_balances').update({ quantity_base: 0 }).eq('id', bal.id);
    await partRow(page, m7Name('E2E-甲料件-改')).getByRole('button', { name: '刪除' }).click();
    await dialog(page).getByLabel('刪除原因').fill('E2E 建錯了');
    await dialog(page).getByRole('button', { name: '確認刪除' }).click();
    await expect(notice(page, '已刪除料件')).toBeVisible();
    expect((await rowsWhere('ga_parts', 'id', part.id))[0]).toMatchObject({ deletion_reason: 'E2E 建錯了' });
    expect(await noPageOverflow(page)).toBe(true);
    // 重複確認流程會有兩次預期中的 409（先擋下、確認後才建立），其餘不得有錯誤
    expect(errors.filter((e) => /status of 409/.test(e))).toHaveLength(2);
    expect(errors.filter((e) => !/status of 409/.test(e))).toEqual([]);
  } finally {
    await c.close();
  }
});

test('Q5 店長看料件：只有基本資料（沒有內部備註欄、沒有新增與編輯），側欄不列分類與型號', async ({ browser }, testInfo) => {
  const part = await seedPart(ctx.partCat.id, 'E2E-Q5', { notes: '採購價 99 元，廠商交涉中' });
  const api = await apiForUser(users.real_store_manager);
  const state = await api.storageState();
  await api.dispose();
  const { ctx: c, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '料件列表', '料件管理');
    await expect(heading(page, '料件列表')).toBeVisible();
    await page.getByRole('searchbox', { name: /搜尋/ }).locator('visible=true').first().fill(part.name);
    await expect(partRow(page, part.name)).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '內部備註' }).locator('visible=true')).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: '操作' }).locator('visible=true')).toHaveCount(0);
    await expect(page.getByText('採購價 99 元')).toHaveCount(0);
    await expect(page.getByText('店長身分只顯示料件基本資料')).toBeVisible();
    await expect(page.getByRole('button', { name: '新增料件' }).locator('visible=true')).toHaveCount(0);
    const labels = (await shell(page).locator('aside .ga-link').allTextContents()).map((t) => t.trim());
    for (const hidden of ['料件分類', '新增料件', '適用料件設定', '公司設備型號', '公司設施架型']) expect(labels.some((t) => t.startsWith(hidden)), hidden).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});
