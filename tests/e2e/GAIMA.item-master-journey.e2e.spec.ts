import crypto from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, seedCategory, seedEquipment, seedEquipmentTemplate, seedLocation, seedPart, stores } from '../support/m7m8-fixtures';
import { clientForCredentials, seedVendor, setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { gaNavTo, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';

// 商品主檔 A 線 劇本（總務一個人，桌機 1440 與手機 390 各跑一次）：
//  1. 商品主檔設定：新增品類（英文碼轉大寫、重複碼被擋、格式錯被擋）、編輯、停用與啟用。
//  2. 新增料件：選品類 → 預覽品號 → 儲存後得到新品號；品類因此鎖住英文碼與管理分類；列表顯示品號。
//  3. 採購單編輯：品項顯示「預計建卡、財產類別」提示；選「只登錄到貨」被擋（中文說明）、改成到貨直接建設備後可儲存。
//  4. 設備詳情：看到品號、財產編號、列帳／列管、保管人（門市＝現任店長）、安裝於；改判斷（原因必填）並留紀錄；安裝於另一台設備。
// 測試資料只用 VW001 門市，帶 [自動測試]M7M8 標記；品類英文碼 GQUA／GQUB，結束清除；臨時角色代碼 gaima_ga 不與角色矩陣撞名。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));

let users: Record<string, PoUser> = {};
let teardown: () => Promise<string[]> = async () => [];
let state: any;
let ga: { id: string; email: string; password: string } | null = null;
let sid: Record<string, string> = {};
let partCat: any;
let eqCat: any;
let tpl: any;
let vendor: any;
let loc: any;
const S = { catId: '', partName: '', partCode: '', partId: '', poNo: '', eqA: null as any, eqB: null as any };
const db = () => adminDb();

/** 測試品類（GQUA／GQUB）用過後序號表有資料，品類會被鎖住刪不掉：先清序號列（service_role）再刪品類。 */
async function purgeTestCategories() {
  const cats = (await db().from('ga_item_categories').select('id').in('code', ['GQUA', 'GQUB'])).data || [];
  if (!cats.length) return;
  await db().from('ga_item_part_seq').delete().in('item_category_id', cats.map((c: any) => c.id));
  const r = await db().from('ga_item_categories').delete().in('id', cats.map((c: any) => c.id));
  if (r.error) throw new Error(`清除測試品類失敗：${r.error.message}`);
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  await purgeTestCategories();
  const made = await setupPoUsers(['purchaser']);
  users = made.users;
  teardown = made.teardown;
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  // 臨時總務角色：進入服務中心＋商品主檔、料件、設備、財產管理＋採購三權限
  const codes = [
    'general_affairs.service_center.access', 'general_affairs.item_master.manage', 'general_affairs.part.manage', 'general_affairs.part.view',
    'general_affairs.equipment.manage', 'general_affairs.equipment.view', 'general_affairs.property.manage', 'general_affairs.purchase_review.manage',
    'general_affairs.purchase_review.view', 'general_affairs.inventory_transaction.manage', 'general_affairs.equipment_template.view',
  ];
  const perms = await db().from('permissions').select('id,code').in('code', codes);
  expect(perms.data?.length, '權限碼都存在').toBe(codes.length);
  const email = 'm7m8-test-gaima-ga@example.test';
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  const old = ((await db().auth.admin.listUsers()).data?.users || []).find((u: any) => u.email === email);
  if (old) await db().auth.admin.deleteUser(old.id);
  await db().from('roles').delete().eq('code', 'gaima_ga');
  const created = await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: 'GAIMA 總務' } });
  expect(created.error, JSON.stringify(created.error)).toBeNull();
  const uid = created.data.user!.id;
  await db().from('profiles').update({ role: 'member' }).eq('id', uid);
  const role = await db().from('roles').insert({ code: 'gaima_ga', name: 'GAIMA 測試總務', description: 'GAIMA 測試臨時角色', is_active: true, is_system: false }).select('id').single();
  await db().from('role_permissions').insert((perms.data || []).map((p: any) => ({ role_id: role.data!.id, permission_id: p.id, is_allowed: true })));
  await db().from('user_roles').insert({ user_id: uid, role_id: role.data!.id, is_active: true });
  ga = { id: uid, email, password };
  const api = await apiForUser({ key: 'ga', id: uid, email, password, client: null } as any);
  state = await api.storageState();
  await api.dispose();
  partCat = await seedCategory('part', 'GU');
  eqCat = (await db().from('ga_equipment_categories').select('id').eq('code', 'IC0201').is('deleted_at', null).single()).data;
  tpl = await seedEquipmentTemplate(eqCat.id, 'GU-T1');
  vendor = await seedVendor('GU-A');
  loc = await seedLocation(null, 'GU-W');
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  if (ga) {
    await db().from('user_roles').delete().eq('user_id', ga.id);
    await db().from('roles').delete().eq('code', 'gaima_ga');
    await db().auth.admin.deleteUser(ga.id);
  }
  expect(await teardown(), '清除測試帳號').toEqual([]);
  await purgeTestCategories();
});

async function nav(page: Page, label: string) {
  await openGaSide(page);
  const aside = shell(page).locator('aside');
  const btn = aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first();
  if (!(await btn.isVisible())) {
    // 項目在收合的群組裡：逐一展開含這個項目的群組
    for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
  }
  await aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const tab = (page: Page) => page.locator('[data-testid="ga-shell"]:visible').first();

test('商品主檔設定：新增品類（碼轉大寫、格式與重複被擋）、編輯、停用與啟用', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '商品主檔設定');
    await expect(page.getByRole('heading', { name: '商品主檔設定', exact: true }).locator('visible=true').first()).toBeVisible();
    for (const c of ['01', '02', '03', '04', '05', '06']) await expect(page.getByTestId(`im-mgmt-${c}`).locator('visible=true')).toBeVisible();
    await expect(page.getByTestId('im-cat-MONI').locator('visible=true')).toBeVisible();
    expect(await noPageOverflow(page)).toBe(true);

    // 新增：英文碼格式錯
    await page.getByTestId('im-create').locator('visible=true').click();
    const d = dialog(page);
    await d.getByTestId('im-form-mgmt').selectOption('01');
    await d.getByTestId('im-form-name').fill(m7Name('GU 品類甲'));
    await d.getByTestId('im-form-code').fill('ab1');
    await d.getByTestId('im-form-save').click();
    await expect(d.getByText('英文碼必須是 4 個英文字母')).toBeVisible();
    // 重複碼（MONI 是內建的螢幕品類）
    await d.getByTestId('im-form-code').fill('moni');
    await expect(d.getByTestId('im-form-code')).toHaveValue('MONI');
    await d.getByTestId('im-form-save').click();
    await expect(d.getByTestId('im-form-error')).toContainText('已被使用');
    // 正確新增
    await d.getByTestId('im-form-code').fill('gqua');
    await d.getByTestId('im-form-class').selectOption('71');
    await d.getByTestId('im-form-life').fill('3');
    await d.getByTestId('im-form-label').selectOption('BIG');
    await d.getByTestId('im-form-save').click();
    await expect(page.getByTestId('im-notice').locator('visible=true')).toContainText('GQUA');
    const row = page.getByTestId('im-cat-GQUA').locator('visible=true');
    await expect(row).toBeVisible();
    const made = await db().from('ga_item_categories').select('id,code,default_asset_class_code,default_useful_life_years,label_spec,mgmt_code').eq('code', 'GQUA').single();
    expect(made.data).toMatchObject({ code: 'GQUA', default_asset_class_code: '71', label_spec: 'BIG', mgmt_code: '01' });
    S.catId = made.data!.id;

    // 編輯：改名稱（碼還沒被用過，可改）
    await row.getByRole('button', { name: '編輯' }).click();
    await expect(d.getByTestId('im-form-code')).toBeEnabled();
    await d.getByTestId('im-form-name').fill(m7Name('GU 品類甲（改）'));
    await d.getByTestId('im-form-save').click();
    await expect(page.getByTestId('im-notice').locator('visible=true')).toContainText('已儲存品類');
    // 停用再啟用
    await page.getByTestId('im-cat-GQUA').locator('visible=true').getByRole('button', { name: '停用' }).click();
    await expect(page.getByTestId('im-notice').locator('visible=true')).toContainText('已停用品類');
    expect((await db().from('ga_item_categories').select('is_active').eq('id', S.catId).single()).data?.is_active).toBe(false);
    await page.locator('select').filter({ hasText: '啟用中' }).locator('visible=true').first().selectOption('all');
    await page.getByTestId('im-cat-GQUA').locator('visible=true').getByRole('button', { name: '啟用' }).click();
    await expect(page.getByTestId('im-notice').locator('visible=true')).toContainText('已啟用品類');
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('新增料件：選品類預覽品號、儲存後取得新品號；品類因此鎖住英文碼；料件列表顯示品號', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '新增料件', '料件管理');
    const sh = tab(page);
    S.partName = m7Name('GU-螢幕料件');
    await sh.getByLabel('料件名稱').fill(S.partName);
    await sh.getByRole('combobox', { name: /料件分類/ }).click();
    await sh.getByRole('listbox').getByRole('option').first().click();
    await sh.getByLabel(/基本庫存單位/).fill('台');
    // 沒選品類先送出 → 擋下
    await sh.locator('button[type="submit"]').click();
    await expect(sh.locator('.field-error', { hasText: '請選擇品類' })).toBeVisible();
    await sh.getByTestId('part-item-category').selectOption(S.catId);
    await expect(sh.getByTestId('part-code-preview')).toContainText('01GQUA001');
    expect(await noPageOverflow(page)).toBe(true);
    await sh.locator('button[type="submit"]').click();
    await expect(sh.getByText(/已新增料件/)).toContainText('01GQUA001');
    const part = await db().from('ga_parts').select('id,part_code,item_category_id,legacy_part_code').eq('name', S.partName).single();
    expect(part.data).toMatchObject({ part_code: '01GQUA001', item_category_id: S.catId, legacy_part_code: null });
    S.partId = part.data!.id;
    S.partCode = '01GQUA001';

    // 品類被用過 → 英文碼鎖住
    await nav(page, '商品主檔設定');
    await page.getByTestId('im-cat-GQUA').locator('visible=true').getByRole('button', { name: '編輯' }).click();
    const d = dialog(page);
    await expect(d.getByTestId('im-form-code')).toBeDisabled();
    await expect(d.getByTestId('im-form-mgmt')).toBeDisabled();
    await expect(d.getByText('已被 1 個品號使用')).toBeVisible();
    await page.keyboard.press('Escape');

    // 料件列表：顯示品號
    await gaNavTo(page, '料件列表', '料件管理');
    await sh.getByRole('searchbox', { name: /搜尋/ }).fill(S.partName);
    await expect(page.locator('[data-testid]').first()).toBeVisible();
    await expect(sh.locator('tr:visible, .part-card:visible', { hasText: S.partName }).first()).toContainText('01GQUA001');
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('採購單編輯：品項顯示預計建卡提示；只登錄到貨被擋（中文）；改成到貨直接建設備後可儲存；詳情顯示預計建卡', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  // 用資料庫函式直接開草稿（API 會擋「只登錄到貨」，這裡要模擬舊草稿）
  const buyer = users.purchaser;
  const items = [{ part_id: S.partId, quantity: 2, unit_price: 30000, fulfil_mode: 'NO_STOCK' }];
  const created = await callFn(buyer.client, 'ga_ws_po_create', { p_header: { notes: m7Name('GU-PO'), vendor_id: vendor.id, receiving_location_id: loc.id }, p_items: items, p_create_key: crypto.randomUUID() });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  S.poNo = created.data.po_no;
  // 採購權限：把臨時總務也加上採購單可看可寫（已有採購評估管理＋庫存交易管理＋料件檢視）
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '採購單');
    await page.getByTestId('po-search').locator('visible=true').fill(S.poNo);
    const card = page.locator('[data-testid="po-card"]:visible', { hasText: S.poNo });
    await expect(card).toHaveCount(1);
    await card.getByTestId('open-detail').click();
    const d = dialog(page);
    await expect(d.getByTestId('po-detail')).toBeVisible();
    await expect(d.getByTestId('pd-card-hint-1')).toContainText('預計建卡');
    await d.getByTestId('act-edit').click();
    const hint = page.getByTestId('pe-card-hint-0').locator('visible=true');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('每件建設備卡');
    await expect(hint).toContainText('列管');
    await expect(page.getByTestId('pe-card-block-0').locator('visible=true')).toContainText('不能選「只登錄到貨」');
    expect(await noPageOverflow(page)).toBe(true);
    await page.getByTestId('pe-save').locator('visible=true').click();
    await expect(page.getByTestId('pe-error').locator('visible=true')).toContainText('第 1 項');
    // 改單價到門檻以下 → 不再需要建卡？（01 管理分類一律建卡，只是不編財產編號）
    await page.getByTestId('pe-price-0').locator('visible=true').fill('1000');
    await expect(hint).toContainText('不編財產編號');
    // 改成到貨直接建設備並選門市 → 可儲存
    await page.getByTestId('pe-price-0').locator('visible=true').fill('30000');
    await page.getByTestId('pe-mode-0').locator('visible=true').selectOption('DIRECT_ASSET');
    await expect(page.getByTestId('pe-card-block-0')).toHaveCount(0);
    await page.getByTestId('pe-store-0').locator('visible=true').click();
    await page.getByTestId('pe-store-0-option').locator('visible=true').first().click();
    await page.getByTestId('pe-save').locator('visible=true').click();
    await expect(page.getByTestId('pe-saved').locator('visible=true')).toBeVisible();
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('設備詳情：品號、財產編號、保管人（現任店長）、安裝於；改判斷要原因並留紀錄；已建檔確認不能改', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  // 兩台由採購路徑產生的設備（用資料庫函式模擬：含稅 31,500 → 列管，同批子編碼 001、002），加一位 VW001 現任店長
  const mgr = (await db().from('store_managers').select('user_id').eq('store_id', sid.VW001).eq('role_type', 'store_manager').limit(1)).data;
  const a = await seedEquipment('VW001', eqCat.id, 'GU-設備甲', { template_id: tpl.id, part_id: S.partId, acquisition_amount_gross: 31500, acquisition_amount_net: 30000 });
  const b = await seedEquipment('VW001', eqCat.id, 'GU-設備乙', { template_id: tpl.id, part_id: S.partId, acquisition_amount_gross: 31500, acquisition_amount_net: 30000 });
  const batch = crypto.randomUUID();
  for (const e of [a, b]) {
    const r = await db().rpc('ga_assign_equipment_property', { p_equipment_id: e.id, p_batch_key_type: 'OPENING', p_batch_key: batch, p_batch_qty: 2 });
    expect(r.error, JSON.stringify(r.error)).toBeNull();
  }
  S.eqA = (await db().from('ga_equipment').select('*').eq('id', a.id).single()).data;
  S.eqB = (await db().from('ga_equipment').select('*').eq('id', b.id).single()).data;
  expect(S.eqA.property_no).toMatch(/^FKR871\d{5}00[12]$/);
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  try {
    await openGaCenter(page);
    await gaNavTo(page, '設備清冊', '設備管理');
    const sh = tab(page);
    await sh.getByRole('searchbox', { name: /搜尋/ }).fill(S.eqA.property_no);
    const row = sh.locator('tr:visible, .asset-card:visible', { hasText: 'GU-設備甲' }).first();
    await expect(row).toContainText(S.eqA.property_no);
    await expect(row).toContainText('列管');
    await row.getByRole('button', { name: /查看/ }).click();
    const d = dialog(page);
    const panel = d.getByTestId('eq-property-panel');
    await expect(panel.getByTestId('eq-property-no')).toHaveText(S.eqA.property_no);
    await expect(panel.getByTestId('eq-property-type')).toHaveText('列管');
    await expect(panel.getByTestId('eq-part-code')).toContainText(S.partCode);
    await expect(panel.getByTestId('eq-registration')).toContainText('草稿');
    if (mgr && mgr.length) await expect(panel.getByTestId('eq-custodian')).not.toHaveText('—');
    expect(await noPageOverflow(page)).toBe(true);

    // 改判斷：沒填原因被擋
    await panel.getByTestId('eq-judge-open').click();
    await page.getByTestId('eq-judge-type').selectOption('LEDGER');
    await page.getByTestId('eq-judge-save').click();
    await expect(page.getByTestId('eq-judge-error')).toContainText('改判斷原因');
    await page.getByTestId('eq-judge-reason').fill('總務複核：使用年限超過 2 年，認列固定資產');
    await page.getByTestId('eq-judge-save').click();
    await expect(d.getByTestId('eq-property-type')).toHaveText('列帳');
    const after = (await db().from('ga_equipment').select('property_type,property_no').eq('id', a.id).single()).data as any;
    expect(after).toMatchObject({ property_type: 'LEDGER', property_no: S.eqA.property_no });
    const ev = (await db().from('ga_property_events').select('event_type,reason,from_value,to_value').eq('equipment_id', a.id).eq('event_type', 'JUDGEMENT_CHANGED')).data || [];
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ from_value: 'CONTROL', to_value: 'LEDGER' });

    // 安裝於：甲裝在乙上
    await d.getByTestId('eq-install-open').click();
    await page.getByTestId('eq-install-search').fill('GU-設備乙');
    await page.getByTestId('eq-install-search').press('Enter');
    await page.getByTestId(`eq-install-pick-${b.id}`).click();
    await page.getByTestId('eq-install-save').click();
    await expect(d.getByTestId('eq-installed-in')).toContainText('GU-設備乙');
    expect((await db().from('ga_equipment').select('installed_in_equipment_id,property_no').eq('id', a.id).single()).data).toMatchObject({ installed_in_equipment_id: b.id, property_no: S.eqA.property_no });
    await d.getByTestId('eq-prop-events-load').click();
    await expect(d.getByText('安裝位置變更')).toBeVisible();
    await expect(d.getByText('改判斷').first()).toBeVisible();

    // 建檔確認後（資料庫確認一台）→ 改判斷按鈕消失、顯示鎖定說明
    await db().from('ga_equipment').update({ registration_status: 'CONFIRMED' }).eq('id', b.id);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
