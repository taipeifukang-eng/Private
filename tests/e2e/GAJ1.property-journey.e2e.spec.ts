import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { OPENING_COLUMNS } from '../../lib/workspace/general-affairs/property-import-columns';
import { expect, type Page, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, seedCategory, seedEquipmentTemplate, seedLocation, seedLocationPart, seedPart, stores } from '../support/m7m8-fixtures';
import { seedVendor, setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { noPageOverflow, openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';

// 劇本一（第一批：商品主檔、期初建檔、建檔確認、財產目錄、採購建卡）。多角色接力，桌機 1440 與手機 390 各跑一次：
//  1. 總務建品類（GJQA 一般、GJQB 沒有預設資產分類碼、GJQC 資訊儲存）與品號（料件取得 01GJQA001）。
//  2. 總務期初匯入 Excel：列帳 1 件、列管同批 3 件、不編號 1 件、資訊儲存低價 1 件，另有一列缺資產分類碼：預檢報錯、整批不寫；拿掉錯誤列後寫入，編號與子編碼正確（草稿）。
//  3. 總務建檔確認（勾選確認）；已確認後不能再改。
//  4. 會計（只有「財產查看」一個權限）：開得了財產目錄、看到正確編號、可匯出 Excel；不能期初建檔也不能建檔確認。
//  5. 採購驗收建卡：採購單到貨直接建設備 2 台，確認財產編號與子編碼，再由總務確認、會計在目錄看到。
// 測試資料名稱帶 [自動測試]M7M8 標記；品類英文碼 GJQA／GJQB／GJQC，結束清除；臨時角色 m7m8_test_gaj_* 不與角色矩陣撞名。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const db = () => adminDb();
const key = () => crypto.randomUUID();

let po: Record<string, PoUser> = {};
let ga: Persona;
let acct: Persona;
let teardownPo: () => Promise<string[]> = async () => [];
let sid: Record<string, string> = {};
const S = { partId: '', partCode: '', batchEq: [] as any[], poEq: [] as any[], names: {} as Record<string, string> };

async function purgeTestCategories() {
  const cats = (await db().from('ga_item_categories').select('id').in('code', ['GJQA', 'GJQB', 'GJQC'])).data || [];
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
  ga = await mkPersona('j1_ga', [
    'general_affairs.service_center.access', 'general_affairs.item_master.manage', 'general_affairs.item_master.view', 'general_affairs.part.manage', 'general_affairs.part.view',
    'general_affairs.equipment.manage', 'general_affairs.equipment.view', 'general_affairs.property.manage', 'general_affairs.property.view',
  ], { fullName: 'GAJ1 總務' });
  acct = await mkPersona('j1_acct', ['general_affairs.property.view'], { fullName: 'GAJ1 會計' });
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga, acct].filter(Boolean)), '清除測試帳號').toEqual([]);
  expect(await teardownPo(), '清除採購測試帳號').toEqual([]);
  await purgeTestCategories();
});

function xlsx(rows: Record<string, string | number>[]): Buffer {
  const heads: string[] = OPENING_COLUMNS.map((c) => c.header);
  const aoa = [heads, ...rows.map((r) => heads.map((h) => (h in r ? r[h] : '')))];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '期初建檔');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
const upload = (buf: Buffer, tag: string, k?: string) => ({ file: { name: `${m7Name(tag)}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf }, ...(k ? { idempotencyKey: k } : {}) });

test('總務建品類與品號：新增三個品類（一般、無預設分類碼、資訊儲存），料件取得新品號', async () => {
  const mk = async (code: string, extra: Record<string, unknown>) => {
    const r = await callApi(ga, 'POST', 'item-categories', { mgmt_code: '01', code, name: m7Name(`GJ ${code}`), label_spec: 'BIG', ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };
  await mk('GJQA', { default_asset_class_code: '71', default_useful_life_years: 3 });
  await mk('GJQB', { default_useful_life_years: 3 });
  await mk('GJQC', { default_asset_class_code: '71', default_useful_life_years: 3, is_info_storage: true });
  const dup = await callApi(ga, 'POST', 'item-categories', { mgmt_code: '01', code: 'gjqa', name: m7Name('GJ 重複') });
  expect(dup.status).toBeGreaterThanOrEqual(400);
  const partCat = await seedCategory('part', 'GJ1');
  const cats = (await callApi(ga, 'GET', 'item-categories?search=GJQA')).body.data;
  const catA = cats.find((c: any) => c.code === 'GJQA');
  const r = await callApi(ga, 'POST', 'parts', { name: m7Name('GJ1 品號料件'), category_id: partCat.id, base_unit: '台', item_category_id: catA.id });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.data.part_code).toMatch(/^01GJQA\d{3}$/);
  S.partId = r.body.data.id;
  S.partCode = r.body.data.part_code;
  // 品號用過後品類鎖住（不能再改英文碼）
  const after = (await callApi(ga, 'GET', 'item-categories?search=GJQA')).body.data.find((c: any) => c.code === 'GJQA');
  expect(after.locked).toBe(true);
});

test('期初匯入：缺分類碼的一列使預檢報錯、整批不寫；拿掉後寫入，列帳 1、列管同批 3、不編號 1、資訊儲存低價 1', async () => {
  test.setTimeout(240_000);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const n = (t: string) => (S.names[t] = m7Name(`GJ1 ${t}`));
  const base = { 取得日期: today, 門市代碼: 'VW001', 設備分類代碼: 'IC0201' };
  const good = [
    { ...base, 品號: S.partCode, 名稱: n('列帳'), 含稅金額: 105000, 數量: 1 },
    { ...base, 品類代碼: 'GJQA', 名稱: n('列管'), 含稅金額: 31500, 未稅金額: 30000, 數量: 3 },
    { ...base, 品類代碼: 'GJQA', 名稱: n('不編號'), 含稅金額: 1000, 數量: 1 },
    { ...base, 品類代碼: 'GJQC', 名稱: n('資訊儲存'), 含稅金額: 1000, 數量: 1 },
  ];
  const bad = { ...base, 品類代碼: 'GJQB', 名稱: n('缺分類碼'), 含稅金額: 31500, 數量: 1 };
  // 權限：會計不能期初建檔
  expect((await callApi(acct, 'POST', 'property/opening/check', undefined, { multipart: upload(xlsx(good), '會計') })).status).toBe(403);
  // 含缺分類碼的檔案：預檢報錯，canCommit=false；直接送寫入也整批不寫
  const withBad = xlsx([...good, bad]);
  const chk = await callApi(ga, 'POST', 'property/opening/check', undefined, { multipart: upload(withBad, '預檢') });
  expect(chk.status, JSON.stringify(chk.body)).toBe(200);
  expect(chk.body.canCommit).toBe(false);
  expect(chk.body.summary.errorCount, JSON.stringify(chk.body.rows.map((r: any) => [r.name, r.errors]))).toBe(1);
  const badRow = chk.body.rows.find((r: any) => r.name === S.names['缺分類碼']);
  expect(badRow.ok).toBe(false);
  expect(badRow.errors.join('')).toContain('資產分類碼');
  const refused = await callApi(ga, 'POST', 'property/opening/commit', undefined, { multipart: upload(withBad, '寫入被拒', key()) });
  expect(refused.body?.committed).toBeFalsy();
  const none = await db().from('ga_equipment').select('id').like('name', `%GJ1 %`).like('name', '[自動測試]M7M8 T%');
  expect(none.data || [], '有錯誤時整批不寫').toHaveLength(0);

  // 修正後：預檢通過並看到預計的編號，再寫入
  const goodBuf = xlsx(good);
  const ok = await callApi(ga, 'POST', 'property/opening/check', undefined, { multipart: upload(goodBuf, '預檢通過') });
  expect(ok.body.canCommit, JSON.stringify(ok.body)).toBe(true);
  expect(ok.body.summary.equipmentCount).toBe(6);
  const k = key();
  const done = await callApi(ga, 'POST', 'property/opening/commit', undefined, { multipart: upload(goodBuf, '正式寫入', k) });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  expect(done.body.committed).toBe(true);
  // 同一份檔案同一把識別碼再送一次：不重複建立
  const again = await callApi(ga, 'POST', 'property/opening/commit', undefined, { multipart: upload(goodBuf, '正式寫入', k) });
  expect(again.body.alreadyImported).toBe(true);

  const eq = (await db().from('ga_equipment').select('*').in('name', Object.values(S.names)).order('asset_code')).data || [];
  expect(eq).toHaveLength(6);
  for (const e of eq) expect(e.registration_status).toBe('DRAFT');
  const of = (name: string) => eq.filter((e: any) => e.name === S.names[name]);
  const [led] = of('列帳');
  expect(led.property_type).toBe('LEDGER');
  expect(led.property_no).toMatch(/^FKR171\d{5}$/);
  expect(led.property_sub ?? null).toBeNull();
  const ctl = of('列管').sort((a: any, b: any) => a.property_no.localeCompare(b.property_no));
  expect(ctl).toHaveLength(3);
  for (const e of ctl) expect(e.property_no).toMatch(/^FKR871\d{5}\d{3}$/);
  expect(new Set(ctl.map((e: any) => e.property_no.slice(6, 11))).size, '同批共用流水').toBe(1);
  expect(ctl.map((e: any) => e.property_no.slice(11))).toEqual(['001', '002', '003']);
  for (const e of ctl) expect(Number(e.acquisition_amount_gross)).toBe(31500);
  const [none1] = of('不編號');
  expect(none1.property_type).toBe('NONE');
  expect(none1.property_no).toBeNull();
  expect(none1.asset_code, '設備卡號沿用原規則').toBeTruthy();
  const [info] = of('資訊儲存');
  expect(info.property_type, '資訊儲存設備至少列管').toBe('CONTROL');
  expect(info.property_no).toMatch(/^FKR871\d{5}$/);
  S.batchEq = eq;
});

test('建檔確認：總務勾選確認後鎖定，不能再改；會計不能操作建檔確認', async () => {
  const ids = S.batchEq.map((e: any) => e.id);
  expect((await callApi(acct, 'GET', 'property/confirm')).status).toBe(403);
  expect((await callApi(acct, 'POST', 'property/confirm/confirm', { ids })).status).toBe(403);
  const list = await callApi(ga, 'GET', 'property/confirm');
  expect(list.status).toBe(200);
  expect(list.body.draftTotal).toBeGreaterThanOrEqual(6);
  // 確認前可編輯
  const edit = await callApi(ga, 'PATCH', `property/confirm/items/${ids[0]}`, { patch: { location_detail: '3 樓財務部' }, expectedUpdatedAt: S.batchEq[0].updated_at });
  expect(edit.status, JSON.stringify(edit.body)).toBe(200);
  const c = await callApi(ga, 'POST', 'property/confirm/confirm', { ids });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  const rows = (await db().from('ga_equipment').select('id,registration_status').in('id', ids)).data || [];
  expect(rows.every((r: any) => r.registration_status === 'CONFIRMED')).toBe(true);
  const locked = await callApi(ga, 'PATCH', `property/confirm/items/${ids[0]}`, { patch: { location_detail: '改不動' } });
  expect(locked.status).toBe(409);
});

async function nav(page: Page, label: string) {
  await openGaSide(page);
  const aside = shell(page).locator('aside');
  const btn = aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first();
  if (!(await btn.isVisible())) for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
  await aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}

test('會計只開財產目錄：看到正確的財產編號、可匯出 Excel；不看得到期初建檔與建檔確認', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const led = S.batchEq.find((e: any) => e.name === S.names['列帳']);
  const ctl = S.batchEq.filter((e: any) => e.name === S.names['列管']);
  // API：目錄與匯出資料
  const cat = await callApi(acct, 'GET', `property/catalog?type=ALL&q=${encodeURIComponent(led.property_no)}`);
  expect(cat.status, JSON.stringify(cat.body)).toBe(200);
  expect(cat.body.rows).toHaveLength(1);
  expect(cat.body.rows[0]).toMatchObject({ propertyNo: led.property_no, propertyType: 'LEDGER' });
  const serial = ctl[0].property_no.slice(0, 11);
  const exp = await callApi(acct, 'GET', `property/catalog/export?type=ALL&q=${serial}`);
  expect(exp.body.rows.map((r: any) => r.propertyNo).sort()).toEqual(ctl.map((e: any) => e.property_no).sort());
  expect((await callApi(acct, 'GET', 'property/opening/reference')).status).toBe(403);

  const { ctx, page, errors } = await pageForUser(browser, acct.state, testInfo);
  try {
    await openGaCenter(page);
    await openGaSide(page);
    const labels = await shell(page).locator('aside').getByRole('button').allTextContents();
    expect(labels.join('|')).not.toContain('期初建檔');
    expect(labels.join('|')).not.toContain('建檔確認');
    await nav(page, '財產目錄');
    const sh = page.locator('[data-testid="ga-shell"]:visible').first();
    await sh.getByTestId('catalog-search').fill(led.property_no);
    await expect(sh.getByTestId('catalog-row').locator('visible=true').first()).toContainText(led.property_no);
    expect(await noPageOverflow(page)).toBe(true);
    await sh.getByTestId('catalog-search').fill(serial);
    await expect(sh.getByTestId('catalog-total')).toContainText('共 3 筆');
    // 匯出 Excel：檔內有 3 筆列管編號
    const dl = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
    await page.getByTestId('catalog-export').locator('visible=true').click();
    const got = await dl;
    if (!got) throw new Error('沒有下載：' + (await sh.locator('.notice').allTextContents()).join('|'));
    const file = await got.path();
    const wb = XLSX.readFile(file!);
    const text = JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }));
    for (const e of ctl) expect(text).toContain(e.property_no);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('採購驗收建卡：到貨直接建設備 2 台，同批子編碼 001、002，總務確認後會計在目錄看得到', async () => {
  test.setTimeout(240_000);
  const partCat = await seedCategory('part', 'GJ1P');
  const eqCat = (await db().from('ga_equipment_categories').select('id').eq('code', 'IC0201').is('deleted_at', null).single()).data;
  const tpl = await seedEquipmentTemplate(eqCat.id, 'GJ1-T1', { default_warranty_months: 12 });
  const catA = (await db().from('ga_item_categories').select('id').eq('code', 'GJQA').single()).data;
  const part = await seedPart(partCat.id, 'GJ1-P1', { equipment_template_id: tpl.id, item_category_id: catA.id });
  const loc = await seedLocation(null, 'GJ1-W');
  await seedLocationPart(loc.id, part.id);
  const vendor = await seedVendor('GJ1-A');
  const fn = (who: 'purchaser' | 'approver', name: string, args: Record<string, unknown>) => callFn(po[who].client, name, args);
  const made = await fn('purchaser', 'ga_ws_po_create', {
    p_header: { notes: m7Name('GJ1 PO'), vendor_id: vendor.id, receiving_location_id: loc.id },
    p_items: [{ part_id: part.id, quantity: 2, unit_price: 30000, fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.VW001, equipment_template_id: tpl.id }],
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
  const line = cur.items[0];
  const rc = await fn('purchaser', 'ga_ws_po_receive', { p_po_id: cur.id, p_header: {}, p_lines: [{ po_item_id: line.id, delivered_qty: 2 }], p_key: key() });
  expect(rc.ok, JSON.stringify(rc)).toBe(true);
  const eq = ((await db().from('ga_equipment').select('*').eq('source_purchase_order_id', cur.id).order('property_no')).data || []) as any[];
  expect(eq).toHaveLength(2);
  expect(eq.map((e) => e.property_no.slice(11))).toEqual(['001', '002']);
  expect(new Set(eq.map((e) => e.property_no.slice(6, 11))).size).toBe(1);
  for (const e of eq) {
    expect(e.property_no).toMatch(/^FKR871\d{5}\d{3}$/);
    expect(e.property_type).toBe('CONTROL');
    expect(e.registration_status).toBe('DRAFT');
    expect(Number(e.acquisition_amount_gross)).toBe(31500);
    expect(e.part_id).toBe(part.id);
  }
  // 總務建檔確認 → 會計在目錄看到
  const c = await callApi(ga, 'POST', 'property/confirm/confirm', { ids: eq.map((e) => e.id) });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  const cat = await callApi(acct, 'GET', `property/catalog?type=CONTROL&q=${eq[0].property_no.slice(0, 11)}`);
  expect(cat.body.rows.map((r: any) => r.propertyNo).sort()).toEqual(eq.map((e) => e.property_no).sort());
  S.poEq = eq;
});

test('Excel 範本：下載的範本說明頁在前、填寫頁有範例與下拉；填資料後預檢通過（範例列自動略過、不寫入）', async () => {
  test.setTimeout(120_000);
  const r = await ga.api.fetch('/api/workspace/general-affairs/property/opening/template');
  expect(r.status()).toBe(200);
  expect(r.headers()['content-type']).toContain('spreadsheetml');
  const tpl = await r.body();
  const book = XLSX.read(tpl);
  expect(book.SheetNames).toEqual(['說明', '填寫', '代碼對照', '清單']);
  expect(book.Workbook?.Sheets?.[3]?.Hidden).toBe(1);
  const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['填寫'], { header: 1, defval: '' });
  expect(grid[0]).toContain('名稱*');
  expect(grid).toHaveLength(3); // 表頭＋兩列範例
  // 原封不動上傳：只有範例列 -> 沒有資料列（不是欄位標題錯誤）
  const empty = await callApi(ga, 'POST', 'property/opening/check', undefined, { multipart: upload(Buffer.from(tpl), '範本原樣') });
  expect(empty.status).toBe(400);
  expect(JSON.stringify(empty.body)).toContain('沒有任何資料列');
  // 在第 4 列填資料後預檢
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const row = OPENING_COLUMNS.map((c) => ({ item_category_code: 'GJQA', name: m7Name('GJ1 範本預檢'), acquired_at: today, amount_gross: 31500, quantity: 2, equipment_category_code: 'IC0201', store_code: 'VW001' } as Record<string, string | number>)[c.key] ?? '');
  XLSX.utils.sheet_add_aoa(book.Sheets['填寫'], [row], { origin: 'A4' });
  const filled = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const chk = await callApi(ga, 'POST', 'property/opening/check', undefined, { multipart: upload(filled, '範本預檢') });
  expect(chk.status, JSON.stringify(chk.body)).toBe(200);
  expect(chk.body.canCommit, JSON.stringify(chk.body.rows)).toBe(true);
  expect(chk.body.summary).toMatchObject({ total: 1, okCount: 1, errorCount: 0, equipmentCount: 2 });
  expect(chk.body.rows[0].rowNo).toBe(4);
  expect(chk.body.rows[0].propertyType).toBe('CONTROL');
});
