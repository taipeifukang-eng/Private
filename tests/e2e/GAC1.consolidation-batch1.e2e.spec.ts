import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, seedCategory, seedLocation, seedLocationPart, seedPart, seedEquipmentTemplate, stores } from '../support/m7m8-fixtures';
import { seedVendor, setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { buildImportXlsx, importEquipmentLine, importFacilityLine, importFileName } from '../support/m7m8-import';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { noPageOverflow, openGaCenter, openGaKind, openGaSide, pageForUser, shell } from '../support/g01-ui';

// 總務整併第一批（A 關旁門＋F 選單）多角色劇本：
//  1. 總務打開舊「新增設備」頁：只剩說明與按鈕，按下去被帶到期初建檔的單筆新增；舊新增設備 API 一律被擋（400 USE_PROPERTY_OPENING）。
//  2. 總務用期初建檔單筆新增建出設備：有品號（料件）、設備卡號與財產編號。
//  3. 舊 Excel 匯入含設備列：預檢與寫入都被擋、不建任何設備；只有設施列的檔案不受影響。
//  4. 新增料件：不選品類被擋、不能手打品號；選品類後自動取得品號。
//  5. 採購單：選「到貨直接建設備」但只打自由品名被擋；選「只登錄到貨」的運費可以只打自由品名，還能走到到貨。
//  6. 選單：看不到「新增設備」、停用的「規劃中」項目；看得到「設備轉移單」「庫存調撥與收貨」。
//  7. 建檔確認頁：每一列顯示貼標狀態，可以用貼標狀態篩選。
// 測試資料名稱帶 [自動測試]M7M8 標記；品類英文碼 GCQA，結束清除；臨時角色 m7m8_test_gaj_* 不與角色矩陣撞名。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const db = () => adminDb();
const key = () => crypto.randomUUID();
const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

let po: Record<string, PoUser> = {};
let teardownPo: () => Promise<string[]> = async () => [];
let ga: Persona;
let sid: Record<string, string> = {};
const S = { catId: '', singleName: '', singleEq: null as any, confirmEq: [] as any[] };

async function purgeTestCategories() {
  const cats = (await db().from('ga_item_categories').select('id').in('code', ['GCQA'])).data || [];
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
  const made = await setupPoUsers(['purchaser', 'approver']);
  po = made.users;
  teardownPo = made.teardown;
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersona('c1_ga', [
    'general_affairs.service_center.access', 'general_affairs.item_master.manage', 'general_affairs.item_master.view', 'general_affairs.part.manage', 'general_affairs.part.view',
    'general_affairs.equipment.manage', 'general_affairs.equipment.view', 'general_affairs.facility.manage', 'general_affairs.property.manage', 'general_affairs.property.view',
    'general_affairs.inventory_transfer.manage', 'general_affairs.inventory_transfer.view',
  ], { fullName: 'GAC1 總務' });
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga].filter(Boolean)), '清除測試帳號').toEqual([]);
  expect(await teardownPo(), '清除採購測試帳號').toEqual([]);
  await purgeTestCategories();
});

test('舊「新增設備」頁：只剩說明，按鈕帶到期初建檔的單筆新增；舊新增設備 API 被擋', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  // 先備好一個品類給後面各測試用
  const mk = await callApi(ga, 'POST', 'item-categories', { mgmt_code: '01', code: 'GCQA', name: m7Name('GC 品類'), label_spec: 'BIG', default_asset_class_code: '71', default_useful_life_years: 3 });
  expect(mk.status, JSON.stringify(mk.body)).toBe(201);
  S.catId = mk.body.data.id;

  const eqCat = await seedCategory('equipment', 'GC');
  const api = await callApi(ga, 'POST', 'equipment', { name: m7Name('GC 舊新增'), category_id: eqCat.id, store_id: sid.VW001 });
  expect(api.status, JSON.stringify(api.body)).toBe(400);
  expect(JSON.stringify(api.body)).toContain('期初建檔');
  const none = await db().from('ga_equipment').select('id').eq('name', m7Name('GC 舊新增'));
  expect(none.data || []).toHaveLength(0);

  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(page);
    await openGaKind(page, 'ga-equipment-create');
    const moved = page.getByTestId('equipment-create-moved').locator('visible=true').first();
    await expect(moved).toContainText('新增設備請改用「商品與財產 → 期初建檔」的單筆新增');
    await expect(page.getByTestId('f-name')).toHaveCount(0); // 舊表單欄位已不存在
    await moved.getByTestId('go-property-opening').click();
    // 被帶到期初建檔，且直接停在「單筆新增」
    await expect(page.getByTestId('single-form').locator('visible=true').first()).toBeVisible();
    expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('期初建檔單筆新增：建出有品號、設備卡號與財產編號的設備', async () => {
  test.setTimeout(120_000);
  S.singleName = m7Name('GC 單筆新增');
  const row = { item_category_code: 'GCQA', name: S.singleName, acquired_at: today(), amount_gross: '31500', quantity: '1', equipment_category_code: 'IC0201', store_code: 'VW001' };
  const prev = await callApi(ga, 'POST', 'property/opening/single', { row, dryRun: true, idempotencyKey: key() });
  expect(prev.status, JSON.stringify(prev.body)).toBe(200);
  const r = await callApi(ga, 'POST', 'property/opening/single', { row, dryRun: false, idempotencyKey: key() });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.committed, JSON.stringify(r.body)).toBe(true);
  const eq = (await db().from('ga_equipment').select('*').eq('name', S.singleName).single()).data as any;
  expect(eq, '單筆新增有建出設備').toBeTruthy();
  expect(eq.registration_status).toBe('DRAFT');
  expect(eq.asset_code, '設備卡號').toBeTruthy();
  expect(eq.property_type).toBe('CONTROL');
  expect(eq.property_no, '財產編號').toMatch(/^FKR\d{8}(\d{3})?$/);
  expect(eq.part_id, '品號（料件）').toBeTruthy();
  const part = (await db().from('ga_parts').select('part_code').eq('id', eq.part_id).single()).data as any;
  expect(part.part_code).toMatch(/^01GCQA\d{3}$/);
  S.singleEq = eq;
});

test('舊 Excel 匯入：含設備列被擋、什麼都不建；只有設施列不受影響', async () => {
  test.setTimeout(120_000);
  const eqCat = (await db().from('ga_equipment_categories').select('id,code').eq('code', 'IC0201').is('deleted_at', null).single()).data as any;
  const facCat = await seedCategory('facility', 'GCF');
  const eqLine = importEquipmentLine('GC 匯入設備', 'VW001', eqCat.code);
  const facLine = importFacilityLine('GC 匯入設施', 'VW001', facCat.code);
  const upload = (buf: Buffer, tag: string) => ({ file: { name: importFileName(tag), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf }, idempotencyKey: key() });

  const chk = await callApi(ga, 'POST', 'asset-import/check', undefined, { multipart: upload(buildImportXlsx([eqLine, facLine]), 'GC 含設備') });
  expect(JSON.stringify(chk.body), '預檢要講白話原因').toContain('設備請改用期初建檔匯入');
  expect(chk.body.canCommit ?? false, JSON.stringify(chk.body)).toBe(false);
  const done = await callApi(ga, 'POST', 'asset-import/commit', undefined, { multipart: upload(buildImportXlsx([eqLine, facLine]), 'GC 含設備寫入') });
  expect(done.body?.committed ?? false, JSON.stringify(done.body)).toBeFalsy();
  const eqs = (await db().from('ga_equipment').select('id').eq('name', eqLine['名稱'] as string)).data || [];
  expect(eqs, '設備沒被建立').toHaveLength(0);
  const facs = (await db().from('ga_facilities').select('id').eq('name', facLine['名稱'] as string)).data || [];
  expect(facs, '整批不寫').toHaveLength(0);

  const okChk = await callApi(ga, 'POST', 'asset-import/check', undefined, { multipart: upload(buildImportXlsx([facLine]), 'GC 只有設施') });
  expect(okChk.status, JSON.stringify(okChk.body)).toBe(200);
  expect(JSON.stringify(okChk.body)).not.toContain('設備請改用期初建檔匯入');
  expect(okChk.body.canCommit, JSON.stringify(okChk.body)).toBe(true);
});

test('新增料件：不選品類被擋、不能手打品號；選品類後自動取得品號', async () => {
  const partCat = await seedCategory('part', 'GCP');
  const noCat = await callApi(ga, 'POST', 'parts', { name: m7Name('GC 無品類料件'), base_unit: '個' });
  expect(noCat.status, JSON.stringify(noCat.body)).toBe(400);
  expect(JSON.stringify(noCat.body)).toContain('品類');
  // 只選舊料件分類也不行
  const oldCat = await callApi(ga, 'POST', 'parts', { name: m7Name('GC 舊分類料件'), base_unit: '個', category_id: partCat.id });
  expect(oldCat.status, JSON.stringify(oldCat.body)).toBe(400);
  // 選了品類又手打品號：被擋
  const manual = await callApi(ga, 'POST', 'parts', { name: m7Name('GC 手打品號'), base_unit: '個', item_category_id: S.catId, part_code: 'MANUAL-001' });
  expect(manual.status, JSON.stringify(manual.body)).toBe(400);
  const none = (await db().from('ga_parts').select('id').in('name', [m7Name('GC 無品類料件'), m7Name('GC 舊分類料件'), m7Name('GC 手打品號')])).data || [];
  expect(none, '被擋的都沒有建出料件').toHaveLength(0);
  // 選品類：自動品號
  const ok = await callApi(ga, 'POST', 'parts', { name: m7Name('GC 有品類料件'), base_unit: '個', item_category_id: S.catId });
  expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  expect(ok.body.data.part_code).toMatch(/^01GCQA\d{3}$/);
});

test('採購單：直建設備只打自由品名被擋；只登錄到貨的運費可以只打自由品名並走到到貨', async () => {
  test.setTimeout(240_000);
  const partCat = await seedCategory('part', 'GCPO');
  const eqCat = (await db().from('ga_equipment_categories').select('id').eq('code', 'IC0201').is('deleted_at', null).single()).data as any;
  const tpl = await seedEquipmentTemplate(eqCat.id, 'GC-T1', { default_warranty_months: 12 });
  const part = await seedPart(partCat.id, 'GC-PO-P1', { equipment_template_id: tpl.id, item_category_id: S.catId });
  const loc = await seedLocation(null, 'GC-W');
  await seedLocationPart(loc.id, part.id);
  const vendor = await seedVendor('GC-A');
  const fn = (who: 'purchaser' | 'approver', name: string, args: Record<string, unknown>) => callFn(po[who].client, name, args);
  const header = (tag: string) => ({ notes: m7Name(tag), vendor_id: vendor.id, receiving_location_id: loc.id });

  // 直建設備、只有自由品名：被擋（資料庫關卡，錯誤碼 PART_REQUIRED）
  const bad = await fn('purchaser', 'ga_ws_po_create', {
    p_header: header('GC PO 自由品名直建'),
    p_items: [{ item_name: m7Name('GC 自由品名設備'), quantity: 1, unit_price: 30000, fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.VW001 }],
    p_create_key: key(),
  });
  expect(bad.ok, JSON.stringify(bad)).toBe(false);
  expect(JSON.stringify(bad)).toMatch(/PART_REQUIRED|品號/);
  // 入總部庫存、只有自由品名：同樣被擋
  const bad2 = await fn('purchaser', 'ga_ws_po_create', {
    p_header: header('GC PO 自由品名入庫'),
    p_items: [{ item_name: m7Name('GC 自由品名入庫'), quantity: 1, unit_price: 100, fulfil_mode: 'STOCK' }],
    p_create_key: key(),
  });
  expect(bad2.ok, JSON.stringify(bad2)).toBe(false);
  const leftover = (await db().from('ga_purchase_orders').select('id').in('notes', [m7Name('GC PO 自由品名直建'), m7Name('GC PO 自由品名入庫')])).data || [];
  expect(leftover, '被擋的採購單沒建出來').toHaveLength(0);

  // 同一張採購單：選品號的直建設備 ＋ 自由品名的運費（只登錄到貨）→ 可以建立、下訂、到貨
  const made = await fn('purchaser', 'ga_ws_po_create', {
    p_header: header('GC PO 正常'),
    p_items: [
      { part_id: part.id, quantity: 1, unit_price: 30000, fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.VW001, equipment_template_id: tpl.id },
      { item_name: m7Name('GC 運費'), quantity: 1, unit_price: 500, fulfil_mode: 'NO_STOCK' },
    ],
    p_create_key: key(),
  });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  const act = (who: 'purchaser' | 'approver', p: any, action: string) => fn(who, 'ga_ws_po_action', { p_id: p.id, p_action: action, p_expected_updated_at: p.updated_at, p_note: null });
  let cur = made.data;
  for (const [who, a] of [['purchaser', 'submit'], ['approver', 'approve'], ['purchaser', 'place_order']] as const) {
    const r = await act(who, cur, a);
    expect(r.ok, `${a}: ${JSON.stringify(r)}`).toBe(true);
    cur = r.data;
  }
  const freight = cur.items.find((i: any) => i.fulfil_mode === 'NO_STOCK');
  const equip = cur.items.find((i: any) => i.fulfil_mode === 'DIRECT_ASSET');
  expect(freight.part_id ?? null).toBeNull();
  // 只登錄運費到貨：自由品名可以收；沒有建任何設備
  const rc = await fn('purchaser', 'ga_ws_po_receive', { p_po_id: cur.id, p_header: {}, p_lines: [{ po_item_id: freight.id, delivered_qty: 1 }], p_key: key() });
  expect(rc.ok, JSON.stringify(rc)).toBe(true);
  const made0 = (await db().from('ga_equipment').select('id').eq('source_purchase_order_id', cur.id)).data || [];
  expect(made0, '運費到貨不建設備').toHaveLength(0);
  // 選了品號的直建設備品項照常建卡（有品號、有財產編號）
  const rc2 = await fn('purchaser', 'ga_ws_po_receive', { p_po_id: cur.id, p_header: {}, p_lines: [{ po_item_id: equip.id, delivered_qty: 1 }], p_key: key() });
  expect(rc2.ok, JSON.stringify(rc2)).toBe(true);
  const eq = ((await db().from('ga_equipment').select('*').eq('source_purchase_order_id', cur.id)).data || []) as any[];
  expect(eq).toHaveLength(1);
  expect(eq[0].part_id).toBe(part.id);
  expect(eq[0].property_no).toMatch(/^FKR\d{8}(\d{3})?$/);
  S.confirmEq = [eq[0]];
});

test('選單：看不到新增設備與規劃中的項目，看得到「設備轉移單」「庫存調撥與收貨」', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(page);
    await openGaSide(page);
    const aside = shell(page).locator('aside');
    // 展開所有收合的群組，才看得到全部子項
    for (let i = 0; i < 12; i++) {
      const closed = aside.locator('button[aria-expanded="false"]');
      if (!(await closed.count())) break;
      await closed.first().click();
    }
    const text = (await aside.innerText()).replace(/\s+/g, ' ');
    expect(text).toContain('設備轉移單');
    expect(text).toContain('庫存調撥與收貨');
    expect(text).not.toContain('新增設備');
    expect(text).not.toContain('規劃中');
    expect(text).not.toContain('未開放');
    expect(text).not.toMatch(/(^|[^備])轉移單/); // 舊名稱「轉移單」已改成「設備轉移單」
    const labels = (await aside.getByRole('button').allTextContents()).map((s) => s.trim());
    expect(labels.filter((l) => l === '庫存調撥與收貨').length, '調撥與收貨入口不重複').toBe(1);
    expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('建檔確認頁：顯示貼標狀態並可以用貼標狀態篩選', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  expect(S.singleEq?.id, '前面單筆新增的設備').toBeTruthy();
  // 讓兩件草稿設備落在不同的貼標狀態
  const a = S.singleEq.id as string;
  const b = S.confirmEq[0].id as string;
  expect((await db().from('ga_equipment').update({ onboarding_status: 'PENDING_GA_REVIEW' }).eq('id', a)).error).toBeNull();
  expect((await db().from('ga_equipment').update({ onboarding_status: 'COMPLETED' }).eq('id', b)).error).toBeNull();

  // API：篩選與欄位
  const all = await callApi(ga, 'GET', `property/confirm?onboarding=PENDING_GA_REVIEW&q=${encodeURIComponent(S.singleEq.property_no)}`);
  expect(all.status, JSON.stringify(all.body)).toBe(200);
  expect(all.body.rows.map((r: any) => r.id)).toEqual([a]);
  expect(all.body.rows[0].onboardingStatus).toBe('PENDING_GA_REVIEW');

  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(page);
    await openGaSide(page);
    const aside = shell(page).locator('aside');
    const item = aside.getByRole('button', { name: '建檔確認', exact: true }).locator('visible=true').first();
    if (!(await item.isVisible())) for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
    await item.click();
    const sh = page.locator('[data-testid="ga-shell"]:visible').first();
    const search = sh.getByPlaceholder('財產編號、設備卡號、品號、名稱、型號、序號');
    await search.fill(S.singleName);
    const rows = sh.getByTestId('confirm-row').locator('visible=true');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByTestId('onboarding-cell')).toHaveText('待總務複核');
    // 篩選：選「已完成」→ 這一件不見；選「待總務複核」→ 回來
    const filter = sh.getByTestId('filter-onboarding');
    await filter.selectOption('COMPLETED');
    await expect(rows).toHaveCount(0);
    await filter.selectOption('PENDING_GA_REVIEW');
    await expect(rows).toHaveCount(1);
    await filter.selectOption('');
    await expect(rows).toHaveCount(1);
    // 搜尋改成採購建出的那件：貼標狀態「已完成」
    await search.fill(S.confirmEq[0].property_no);
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByTestId('onboarding-cell')).toHaveText('已完成');
    expect(await noPageOverflow(page)).toBe(true);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
