import { expect, type Page, test } from '@playwright/test';
import {
  adminDb, apiForUser, assertGaBaseline, cleanupM7M8, m7Name, row, rowsWhere, seedEquipment, seedFacilityCard, seedItemCategory, seedPartWithCategory, seedRepairRequest, setupM7Users, stores,
  type M7User,
} from '../support/m7m8-fixtures';
import { gaNavTo, noPageOverflow, openGaCenter, pageFor, pageForUser, openGaKind } from '../support/g01-ui';
import { makePng } from '../support/png';
import { apiAs } from '../support/auth';

// M7/M8 第 2 批 G06／G07 e2e：設備清冊、新增設備、Q5 店長基本欄位、Q8 恢復、Q10 刪除被擋／更正門市、貼標待辦（店長手機）與貼標複核（總務）、料件手機卡片。
// 桌機 1440 與手機 390 各跑一次；店長一律是真正的 store_manager 角色（VW001），總務是 ga_works。
let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
// 第二批整併：設備卡由品號建立（品類在品號上），沒有設備分類、設施分類、型號範本；測試用既有品類 MONI（01 螢幕）、PAPR（03 紙）、SIGN（07 招牌）。
const EQ_CAT = 'MONI';

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const s = await setupM7Users(['real_store_manager']);
  users = s.users;
  teardownUsers = s.teardown;
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除帳號').toEqual([]);
});

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true }).locator('visible=true').first();
const dialog = (page: Page) => page.locator('dialog[open]').last();
const notice = (page: Page, text: string | RegExp) => page.locator('.notice:visible', { hasText: text }).first();
const searchBox = (page: Page) => page.getByRole('searchbox', { name: /搜尋/ }).locator('visible=true').first();
/** 設備列：桌機是表格列，手機是卡片。 */
const assetRow = (page: Page, text: string) => page.locator('tr:visible, li.asset-card:visible', { hasText: text });
async function openAsset(page: Page, name: string) {
  await searchBox(page).fill(name);
  const r = assetRow(page, name);
  await expect(r).toBeVisible();
  await r.getByRole('button', { name: /查看/ }).click();
  await expect(dialog(page).getByRole('heading', { name })).toBeVisible();
}
async function pickCategory(page: Page, scope: ReturnType<Page['locator']>, label: string, code: string) {
  const box = scope.getByRole('combobox', { name: new RegExp(label) });
  await box.fill(code);
  await scope.getByRole('option').filter({ hasText: code }).first().getByRole('button').first().click();
}
const managerState = async () => {
  const api = await apiForUser(users.real_store_manager);
  const state = await api.storageState();
  await api.dispose();
  return state;
};
const png = () => makePng({ width: 120, height: 80, inkPixels: 20 });

test('G07 新增設備畫面（整併第一批 A1）：只剩說明與按鈕，按下去直接到期初建檔的單筆新增，不再有建設備的表單', async ({ browser }, testInfo) => {
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_works', testInfo);
  try {
    await openGaCenter(page);
    await openGaKind(page, 'ga-equipment-create'); // 整併第一批：選單已拿掉入口，改用深連結
    await expect(heading(page, '新增設備')).toBeVisible();
    await expect(page.getByText('新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號。').locator('visible=true')).toBeVisible();
    await expect(page.locator('form.ga-create:visible')).toHaveCount(0);
    // ga_works 沒有「期初建檔」權限（general_affairs.property.manage）：按鈕停用並說明；有權限者按下去到單筆新增，見 GAC1 劇本。
    await expect(page.getByTestId('go-property-opening').locator('visible=true')).toBeDisabled();
    await expect(page.getByText('你目前沒有期初建檔的使用權限，請聯絡總務主管開通。').locator('visible=true')).toBeVisible();
    expect(await noPageOverflow(page)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});

test('G06 設備清冊畫面：搜尋（含逗號括號）、詳情、編輯只送有改的欄位（供應商與保固申請方式保留）、改資產編號提醒標籤重印、離開未儲存的編輯要確認', async ({ browser }, testInfo) => {
  const eq = await seedEquipment('ZT04', EQ_CAT, 'E2E-編輯', {
    asset_code: `E2E-AC-${Date.now()}`, location_detail: '倉庫', has_warranty: true, warranty_end_date: '2031-05-05', purchase_amount: 1200, notes: '舊備註',
    specs: { entry_mode: 'NEW_PURCHASE', purchase_source_supplier: '原廠直營', warranty_claim_method: 'ONLINE_REGISTRATION', warranty_claim_notes: null },
  });
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_works', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    await expect(heading(page, '設備清冊')).toBeVisible();
    await searchBox(page).fill('a,b)(');
    await expect(page.getByText('找不到符合的設備').locator('visible=true').first()).toBeVisible();
    await openAsset(page, eq.name);
    await expect(dialog(page)).toContainText('原廠直營');
    await expect(dialog(page)).toContainText('申請保固方式');
    // 編輯：改位置與備註，沒碰供應商與保固申請方式
    await dialog(page).getByRole('button', { name: '編輯' }).click();
    await expect(dialog(page).getByRole('heading', { name: '編輯設備' })).toBeVisible();
    await expect(dialog(page)).toContainText('不能在這裡修改');
    await expect(dialog(page).getByLabel('購買來源／供應商')).toHaveValue('原廠直營');
    await dialog(page).getByLabel('放置位置').fill('收銀台旁');
    // 有未儲存的修改時取消會確認
    await dialog(page).getByRole('button', { name: '取消' }).click();
    await expect(dialog(page)).toContainText('有尚未儲存的修改');
    await dialog(page).getByRole('button', { name: '繼續編輯' }).click();
    await dialog(page).getByLabel('設備卡號').fill(`${eq.asset_code}-NEW`);
    await dialog(page).getByRole('button', { name: '儲存' }).click();
    await expect(notice(page, `已儲存設備「${eq.name}」`)).toBeVisible();
    await expect(notice(page, '已印出的 QR 標籤編號要重新列印')).toBeVisible();
    const db = await row('ga_equipment', eq.id);
    expect(db).toMatchObject({ location_detail: '收銀台旁', asset_code: `${eq.asset_code}-NEW`, notes: '舊備註', warranty_end_date: '2031-05-05', purchase_amount: 1200 });
    expect(db.specs).toMatchObject({ purchase_source_supplier: '原廠直營', warranty_claim_method: 'ONLINE_REGISTRATION' });
    // 另一個人同時改過：版本衝突，不蓋掉
    const other = await (await import('../support/auth')).apiAs('ga_works');
    const cur = await row('ga_equipment', eq.id);
    expect((await other.patch(`/api/workspace/general-affairs/equipment/${eq.id}`, { data: { area: '別人改的', expected_updated_at: cur.updated_at } })).status()).toBe(200);
    await other.dispose();
    await dialog(page).getByRole('button', { name: '編輯' }).click();
    await dialog(page).getByLabel('區域').fill('我改的');
    await dialog(page).getByRole('button', { name: '儲存' }).click();
    await expect(dialog(page)).toContainText('已被其他人修改');
    expect((await row('ga_equipment', eq.id)).area).toBe('別人改的');
    expect(await noPageOverflow(page)).toBe(true);
    expect(errors.filter((e) => !/status of 409/.test(e))).toEqual([]); // 版本衝突的 409 是預期中的
  } finally {
    await c.close();
  }
});

test('Q10／Q8 畫面：有未結案單時刪除被擋並顯示張數、可改為報廢；報廢後總務恢復使用並沿用原 QR；更正所屬門市（原因必填、寫異動紀錄）；結案後可刪除', async ({ browser }, testInfo) => {
  const eq = await seedEquipment('ZT04', EQ_CAT, 'E2E-刪除');
  const req = await seedRepairRequest('ZT04', { equipmentId: eq.id }, 'E2E-open', 'IN_PROGRESS', users.real_store_manager.id);
  const token = eq.qr_token;
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_works', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    await openAsset(page, eq.name);
    // 刪除被擋
    await dialog(page).getByRole('button', { name: '刪除', exact: true }).click();
    await expect(dialog(page)).toContainText('還有 1 張未結案單，不能刪除。要淘汰這台設備，請到「設備報廢」開報廢單');
    // ga-s2 F4：沒有「改為報廢」捷徑
    await expect(dialog(page).getByRole('button', { name: '改為報廢' })).toHaveCount(0);
    await expect(dialog(page).getByRole('button', { name: '確認刪除' })).toHaveCount(0);
    expect((await row('ga_equipment', eq.id)).deleted_at).toBeNull();
    // 報廢改走設備報廢單（有專屬測試）；這裡用後台維護身分模擬報廢結果，接著驗證總務恢復使用
    await dialog(page).getByRole('button', { name: '關閉' }).click();
    await page.keyboard.press('Escape'); // 關掉設備詳情，回到清冊
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    expect((await adminDb().from('ga_equipment').update({ status: 'SCRAPPED' }).eq('id', eq.id)).error).toBeNull();
    expect((await row('ga_equipment', eq.id)).qr_token_revoked_at).toBeTruthy();
    // 掃描入口作廢；總務在詳情看到說明並可恢復
    await openAsset(page, eq.name);
    await expect(dialog(page)).toContainText('QR 標籤目前作廢');
    await dialog(page).getByRole('button', { name: '恢復使用並重新啟用 QR' }).click();
    await dialog(page).getByRole('button', { name: '確認恢復' }).click();
    await expect(dialog(page).getByText('請輸入恢復原因')).toBeVisible();
    await dialog(page).getByLabel('恢復原因').fill('E2E 誤報廢');
    await dialog(page).getByRole('button', { name: '確認恢復' }).click();
    await expect(notice(page, '原 QR 標籤可以繼續使用')).toBeVisible();
    expect(await row('ga_equipment', eq.id)).toMatchObject({ status: 'ACTIVE', qr_token: token, qr_token_revoked_at: null });
    // 更正所屬門市
    await openAsset(page, eq.name);
    await dialog(page).getByRole('button', { name: '更正所屬門市' }).click();
    await expect(dialog(page).last()).toContainText('只用在「建檔時選錯門市」');
    await dialog(page).last().getByRole('combobox', { name: /更正為/ }).fill('VW002');
    await dialog(page).last().getByRole('option').filter({ hasText: 'VW002' }).first().getByRole('button').click();
    await expect(dialog(page).last()).toContainText('還有 1 張未結案單');
    await dialog(page).last().getByRole('button', { name: '確認更正' }).click();
    await expect(dialog(page).last().getByText('請輸入更正原因')).toBeVisible();
    await dialog(page).last().getByLabel('更正原因').fill('E2E 建檔選錯');
    await dialog(page).last().getByRole('button', { name: '確認更正' }).click();
    await expect(notice(page, '已更正設備')).toBeVisible();
    const moved = await row('ga_equipment', eq.id);
    expect(moved.store_id).not.toBe(eq.store_id);
    const ev = await rowsWhere('ga_asset_events', 'asset_id', eq.id);
    expect(ev.find((e) => e.event_type === 'STORE_CORRECTION')).toMatchObject({ reason: 'E2E 建檔選錯', open_request_count: 1 });
    // 結案後可刪除
    await adminDb().from('ga_service_requests').update({ main_status: 'COMPLETED' }).eq('id', req.id);
    await openAsset(page, eq.name);
    await dialog(page).getByRole('button', { name: '刪除', exact: true }).click();
    await dialog(page).last().getByLabel('刪除原因').fill('E2E 清理');
    await dialog(page).last().getByRole('button', { name: '確認刪除' }).click();
    await expect(notice(page, '已刪除設備')).toBeVisible();
    expect((await row('ga_equipment', eq.id)).deleted_at).toBeTruthy();
    expect(await noPageOverflow(page)).toBe(true);
    expect(errors.filter((e) => !/status of 40[49]/.test(e))).toEqual([]);
  } finally {
    await c.close();
  }
});

test('Q5 店長看設備清冊：只有自己門市設備的基本資料（沒有金額、供應商、備註、序號），沒有新增、編輯、刪除；他店設備看不到；手機是一筆一張卡片', async ({ browser }, testInfo) => {
  const mine = await seedEquipment('VW001', EQ_CAT, 'E2E-店長', { serial_number: 'SN-E2E-秘', purchase_amount: 77777, notes: '內部備註-秘', specs: { purchase_source_supplier: '秘密供應商' }, area: '賣場', location_detail: '大門口' });
  const theirs = await seedEquipment('ZT01', EQ_CAT, 'E2E-他店');
  const { ctx: c, page, errors } = await pageForUser(browser, await managerState(), testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    await expect(heading(page, '設備清冊')).toBeVisible();
    await expect(page.getByText('店長身分只顯示自己門市設備的基本資料')).toBeVisible();
    await expect(page.getByRole('button', { name: '新增設備' }).locator('visible=true')).toHaveCount(0);
    await searchBox(page).fill(mine.name);
    const r = assetRow(page, mine.name);
    await expect(r).toBeVisible();
    await expect(r).toContainText('大門口');
    if (testInfo.project.name === 'mobile-390') {
      await expect(page.locator('li.asset-card:visible').first()).toBeVisible();
      await expect(page.locator('.asset-table:visible')).toHaveCount(0);
      const box = await r.getByRole('button', { name: /查看/ }).boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    } else {
      await expect(page.locator('.asset-table:visible')).toHaveCount(1);
    }
    await r.getByRole('button', { name: /查看/ }).click();
    await expect(dialog(page)).toContainText('大門口');
    for (const hidden of ['77777', '內部備註', '秘密供應商', 'SN-E2E', '編輯', '刪除', '更正所屬門市']) await expect(dialog(page)).not.toContainText(hidden);
    await expect(dialog(page).getByRole('button', { name: '編輯' })).toHaveCount(0);
    await dialog(page).getByRole('button', { name: '關閉' }).click();
    // 他店設備：搜尋不到
    await searchBox(page).fill(theirs.name);
    await expect(page.getByText('找不到符合的設備').locator('visible=true').first()).toBeVisible();
    expect(await noPageOverflow(page)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});

test('貼標流程：店長手機逐台上傳設備照與貼標照（設備與設施）→ 總務複核退回（必填原因）→ 店長看到原因兩張都重傳 → 總務通過 → 完成；店長沒有複核頁', async ({ browser }, testInfo) => {
  const eq = await seedEquipment('VW001', EQ_CAT, 'E2E-貼標設備');
  const fac = await seedFacilityCard('VW001', 'E2E-貼標設施');
  const state = await managerState();
  const mgr = await pageForUser(browser, state, testInfo);
  const ga = await pageFor(browser, 'ga_works', testInfo);
  try {
    // 店長：貼標待辦
    await openGaCenter(mgr.page);
    await gaNavTo(mgr.page, '貼標待辦');
    await expect(heading(mgr.page, '貼標待辦')).toBeVisible();
    const card = (p: Page, name: string) => p.locator('[data-testid="onb-card"]:visible', { hasText: name });
    await expect(card(mgr.page, eq.name)).toBeVisible();
    await expect(card(mgr.page, fac.name)).toBeVisible(); // 設施也是設備卡（07），貼標待辦一律顯示「設備」
    await expect(card(mgr.page, eq.name)).toContainText('第 1 步');
    // 店長沒有複核頁
    await expect(mgr.page.locator('[data-testid="ga-shell"]:visible aside .ga-link', { hasText: '貼標複核' })).toHaveCount(0);
    const upload = async (name: string, expectText: string) => {
      const c1 = card(mgr.page, name);
      await c1.getByTestId('upload-input').setInputFiles({ name: 'm7m8t-e2e.png', mimeType: 'image/png', buffer: png() });
      await expect(c1.getByRole('button', { name: '上傳照片' })).toBeEnabled();
      await c1.getByRole('button', { name: '上傳照片' }).click();
      await expect(notice(mgr.page, expectText)).toBeVisible();
    };
    await upload(eq.name, '接著請上傳貼標位置照片');
    await expect(card(mgr.page, eq.name)).toContainText('第 2 步');
    expect((await row('ga_equipment', eq.id)).onboarding_status).toBe('NEEDS_LABEL_PHOTO');
    await upload(eq.name, '等總務複核');
    expect((await row('ga_equipment', eq.id)).onboarding_status).toBe('PENDING_GA_REVIEW');
    await expect(card(mgr.page, eq.name)).toHaveCount(0); // 已離開「待我處理」
    await upload(fac.name, '接著請上傳貼標位置照片');
    await upload(fac.name, '等總務複核');
    expect((await row('ga_equipment', fac.id)).onboarding_status).toBe('PENDING_GA_REVIEW');
    expect(await noPageOverflow(mgr.page)).toBe(true);

    // 總務：貼標複核
    await openGaCenter(ga.page);
    await gaNavTo(ga.page, '貼標複核');
    await expect(heading(ga.page, '貼標複核')).toBeVisible();
    const rcard = (name: string) => ga.page.locator('[data-testid="review-card"]:visible', { hasText: name });
    await expect(rcard(eq.name)).toBeVisible();
    await expect(rcard(eq.name).locator('img')).toHaveCount(2);
    await expect(rcard(fac.name)).toBeVisible();
    await rcard(eq.name).getByRole('button', { name: '退回重拍' }).click();
    await dialog(ga.page).getByRole('button', { name: '確認退回' }).click();
    await expect(dialog(ga.page).getByText('退回重拍時必須填寫原因')).toBeVisible();
    await dialog(ga.page).getByLabel('退回原因').fill('貼標位置看不清楚');
    await dialog(ga.page).getByRole('button', { name: '確認退回' }).click();
    await expect(notice(ga.page, '店長需要重新上傳')).toBeVisible();
    expect(await row('ga_equipment', eq.id)).toMatchObject({ onboarding_status: 'NEEDS_EQUIPMENT_PHOTO', onboarding_requires_primary_photo: true, onboarding_requires_label_photo: true });
    await rcard(fac.name).getByRole('button', { name: '通過' }).click();
    await dialog(ga.page).getByRole('button', { name: '確認通過' }).click();
    await expect(notice(ga.page, '已通過')).toBeVisible();
    expect((await row('ga_equipment', fac.id)).onboarding_status).toBe('COMPLETED');

    // 店長：看到退回原因，兩張都要重傳
    await mgr.page.getByRole('tab', { name: '等總務複核' }).click();
    await mgr.page.getByRole('tab', { name: '待我處理' }).click();
    await expect(card(mgr.page, eq.name)).toContainText('總務退回：貼標位置看不清楚');
    await expect(card(mgr.page, eq.name)).toContainText('兩張都要');
    await upload(eq.name, '接著請上傳貼標位置照片');
    await upload(eq.name, '等總務複核');
    // 總務通過
    await ga.page.getByRole('button', { name: '下一頁' }).locator('visible=true').first().isVisible();
    await gaNavTo(ga.page, '貼標複核');
    await ga.page.getByLabel('搜尋').locator('visible=true').first().fill(eq.name);
    await expect(rcard(eq.name)).toBeVisible();
    await rcard(eq.name).getByRole('button', { name: '通過' }).click();
    await dialog(ga.page).getByLabel('複核說明').fill('照片清楚');
    await dialog(ga.page).getByRole('button', { name: '確認通過' }).click();
    await expect(notice(ga.page, `已通過「${eq.name}」`)).toBeVisible();
    expect(await row('ga_equipment', eq.id)).toMatchObject({ onboarding_status: 'COMPLETED', onboarding_review_note: '照片清楚' });
    // 主圖只留一張，附件共 4 張（兩輪各兩張）
    const atts = await rowsWhere('ga_resource_attachments', 'resource_id', eq.id);
    expect(atts.filter((a) => a.purpose === 'PRIMARY_IMAGE' && a.is_primary && !a.deleted_at)).toHaveLength(1);
    expect(atts).toHaveLength(4);
    expect(await noPageOverflow(ga.page)).toBe(true);
    expect(mgr.errors.filter((e) => !/status of 409/.test(e))).toEqual([]);
    expect(ga.errors.filter((e) => !/status of 409/.test(e))).toEqual([]);
  } finally {
    await mgr.ctx.close();
    await ga.ctx.close();
  }
});

test('解讀 (d) 料件列表：手機（390）一筆一張卡片、操作按鈕在卡片底部且高度不小於 44px、不水平捲動；桌機維持表格', async ({ browser }, testInfo) => {
  const part = await seedPartWithCategory('PAPR', 'E2E-卡片料件', { brand: '卡片品牌', model: '卡片型號', specification: '卡片規格' });
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_works', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '料件列表', '料件管理');
    await expect(heading(page, '料件列表')).toBeVisible();
    await searchBox(page).fill(part.name);
    if (testInfo.project.name === 'mobile-390') {
      const card = page.locator('li.part-card:visible', { hasText: part.name });
      await expect(card).toBeVisible();
      await expect(card).toContainText('卡片品牌 / 卡片型號 / 卡片規格');
      await expect(page.locator('tbody tr:visible')).toHaveCount(0); // 手機看不到表格列，只有卡片
      for (const name of ['編輯', '停用', '刪除']) {
        const box = await card.getByRole('button', { name, exact: true }).boundingBox();
        expect(box!.height, name).toBeGreaterThanOrEqual(44);
      }
      expect(await page.locator('li.part-card:visible').count()).toBe(1); // 搜尋後一筆一張
    } else {
      await expect(page.locator('tr:visible', { hasText: part.name })).toBeVisible();
      await expect(page.locator('li.part-card:visible')).toHaveCount(0);
    }
    expect(await noPageOverflow(page)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});

test('編輯料件：品號的品類要顯示在「品類與品號」區（品號不能改品類），不改分類直接儲存，品號與品類都不變（PATCH 不送 item_category_id）', async ({ browser }, testInfo) => {
  // 第二批整併：料件分類（含子層）與公司設備型號（範本）已退場，品類由品號帶出；品牌、型號、保固月數、貼標說明都在品號上。
  const cat = await seedItemCategory('E2E-品類顯示', { mgmt_code: '03' });
  const part = await seedPartWithCategory(cat.id, 'E2E-品類顯示料件');
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_works', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '料件列表', '料件管理');
    await searchBox(page).fill(part.name);
    await page.locator('tr:visible, li.part-card:visible', { hasText: part.name }).getByRole('button', { name: '編輯', exact: true }).click();
    await expect(dialog(page).getByRole('heading', { name: '編輯料件' })).toBeVisible();
    await expect(dialog(page).getByTestId('part-code-final')).toContainText(part.part_code);
    await expect(dialog(page).getByTestId('part-code-final')).toContainText(cat.name);
    await expect(dialog(page).getByTestId('part-item-category')).toHaveCount(0); // 已有新品號：不能改品類
    await dialog(page).getByLabel('品牌', { exact: true }).fill('品類顯示品牌');
    const patch = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(`/parts/${part.id}`));
    await dialog(page).getByRole('button', { name: '儲存' }).click();
    expect(Object.keys((await patch).postDataJSON())).not.toContain('item_category_id');
    await expect(notice(page, `已儲存料件「${part.name}」`)).toBeVisible();
    expect(await row('ga_parts', part.id)).toMatchObject({ item_category_id: cat.id, part_code: part.part_code, brand: '品類顯示品牌' });
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});

test('B9 畫面：有進行中轉移單時，編輯畫面的報廢／退役選項停用並提示（附轉移單連結）、刪除對話框的「改為報廢」停用並提示；取消轉移單後恢復可用', async ({ browser }, testInfo) => {
  const eq = await seedEquipment('ZT04', EQ_CAT, 'E2E-B9');
  await seedRepairRequest('ZT04', { equipmentId: eq.id }, 'E2E-B9open', 'IN_PROGRESS', users.real_store_manager.id);
  const api = await apiAs('ga_works');
  const toStore = (await stores()).VW002.id;
  const made = await api.post('/api/workspace/general-affairs/transfers', { data: { assetType: 'EQUIPMENT', assetId: eq.id, toStoreId: toStore, reason: 'E2E B9' } });
  expect(made.status()).toBe(201);
  const t = (await made.json()).data as { id: string; transfer_no: string };
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_works', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    await openAsset(page, eq.name);
    await expect(dialog(page)).toContainText(t.transfer_no);
    // 編輯畫面：報廢與退役停用，其他狀態可選；提示附轉移單連結
    await dialog(page).getByRole('button', { name: '編輯' }).click();
    const status = dialog(page).locator('select[aria-label="狀態"]');
    await expect(status.locator('option[value="SCRAPPED"]'), 'ga-s2 F4：狀態下拉沒有報廢選項').toHaveCount(0);
    await expect(dialog(page).getByTestId('status-scrap-hint')).toContainText('設備報廢');
    await expect(status.locator('option[value="RETIRED"]')).toHaveJSProperty('disabled', true);
    await expect(status.locator('option[value="TEMPORARILY_STOPPED"]')).toHaveJSProperty('disabled', false);
    const hint = dialog(page).getByTestId('status-locked-hint');
    await expect(hint).toContainText(t.transfer_no);
    await expect(hint.getByRole('link', { name: '到設備轉移單取消' })).toHaveAttribute('href', '#/open/ga-transfers');
    // 版面：提示在狀態欄下方，同排的重要程度與條碼上緣仍與狀態欄對齊（桌機三欄；手機一欄直排，不比對）
    if ((page.viewportSize()?.width ?? 0) > 700) {
      const tops = await Promise.all([status, dialog(page).getByLabel('重要程度'), dialog(page).getByLabel('條碼')].map(async (l) => (await l.boundingBox())!.y));
      expect(Math.max(...tops) - Math.min(...tops), `同排欄位上緣差 ${tops.join('/')}`).toBeLessThan(4);
    }
    await dialog(page).getByRole('button', { name: '取消' }).click();
    // 刪除對話框：有未結案單又有轉移單時，轉移單提示優先，「改為報廢」停用，沒有「確認刪除」
    await dialog(page).getByRole('button', { name: '刪除', exact: true }).click();
    const del = dialog(page);
    await expect(del.getByTestId('delete-open-transfer')).toContainText('有進行中的設備轉移單');
    await expect(del.getByRole('button', { name: '改為報廢' })).toHaveCount(0);
    await expect(del.getByRole('button', { name: '確認刪除' })).toHaveCount(0);
    await del.getByRole('button', { name: '關閉' }).click();
    expect((await row('ga_equipment', eq.id)).status).toBe('ACTIVE');
    // 取消轉移單後：編輯畫面的報廢選項可用、沒有提示
    expect((await api.post(`/api/workspace/general-affairs/transfers/${t.id}/cancel`, { data: { reason: 'E2E 取消' } })).status()).toBe(200);
    await page.reload({ waitUntil: 'networkidle' });
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    await openAsset(page, eq.name);
    await dialog(page).getByRole('button', { name: '編輯' }).click();
    await expect(dialog(page).locator('select[aria-label="狀態"] option[value="SCRAPPED"]')).toHaveCount(0);
    await expect(dialog(page).locator('select[aria-label="狀態"] option[value="RETIRED"]')).toHaveJSProperty('disabled', false);
    await expect(dialog(page).getByTestId('status-locked-hint')).toHaveCount(0);
    expect(await noPageOverflow(page)).toBe(true);
    expect(errors.filter((e) => !/status of 40[49]/.test(e))).toEqual([]);
  } finally {
    await api.dispose();
    await c.close();
  }
});

test('編輯設備：品類來自品號，詳情顯示品類名稱與品號；不動欄位直接儲存不送出；品類停用後改其他欄位仍可儲存，PATCH 不送 part_id／item_category_id，品號與品類不被改掉', async ({ browser }, testInfo) => {
  // 第二批整併：設備卡沒有「設備分類」欄位，也沒有分類選單；品類與品牌型號由品號帶出，編輯表單不能改品號。
  const cat = await seedItemCategory('E2E-停用品類', { mgmt_code: '01' });
  const part = await seedPartWithCategory(cat.id, 'E2E-停用品號');
  const eq = await seedEquipment('ZT04', { partId: part.id }, 'E2E-品類顯示', { location_detail: '倉庫' });
  expect(eq.asset_code, '設備卡號由資料庫依品類碼＋日期＋流水產生').toMatch(new RegExp(`^${cat.code}\\d{8}\\d{3}$`));
  expect((await adminDb().from('ga_item_categories').update({ is_active: false }).eq('id', cat.id)).error).toBeNull(); // 建檔後才停用
  const { ctx: c, page, errors } = await pageFor(browser, 'ga_works', testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    await openAsset(page, eq.name);
    await expect(dialog(page)).toContainText(cat.name); // 詳情的「品類」
    await expect(dialog(page)).toContainText(part.part_code); // 詳情的「品號」
    await dialog(page).getByRole('button', { name: '編輯' }).click();
    await expect(dialog(page).getByRole('heading', { name: '編輯設備' })).toBeVisible();
    await expect(dialog(page).getByRole('combobox', { name: /設備分類|品類/ })).toHaveCount(0); // 編輯表單沒有分類選單
    // 完全沒改就儲存：不送出任何欄位（不會呼叫伺服器）
    await dialog(page).getByRole('button', { name: '儲存' }).click();
    await expect(notice(page, '沒有修改任何欄位')).toBeVisible();
    expect(await row('ga_equipment', eq.id)).toMatchObject({ part_id: part.id });
    await dialog(page).getByRole('button', { name: '編輯' }).click(); // 沒改欄位儲存後回到詳情，再按編輯
    // 只改位置再儲存：品類停用不影響修改其他欄位，PATCH 內容沒有品號／品類
    await dialog(page).getByLabel('放置位置').fill('收銀台旁');
    const patch = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes(`/equipment/${eq.id}`));
    await dialog(page).getByRole('button', { name: '儲存' }).click();
    const keys = Object.keys((await patch).postDataJSON());
    for (const k of ['part_id', 'item_category_id', 'category_id', 'template_id']) expect(keys).not.toContain(k);
    await expect(notice(page, `已儲存設備「${eq.name}」`)).toBeVisible();
    expect(await row('ga_equipment', eq.id)).toMatchObject({ part_id: part.id, location_detail: '收銀台旁', asset_code: eq.asset_code });
    expect((await row('ga_item_categories', cat.id)).is_active).toBe(false); // 品類仍是停用，修改照樣成功
    await expect(dialog(page)).toContainText(cat.name);
    expect(errors).toEqual([]);
  } finally {
    await c.close();
  }
});
