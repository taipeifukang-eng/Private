import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import {
  adminDb, apiForUser, assertGaBaseline, cleanupM7M8, m7Code, m7Name, row, rowsWhere, seedBalance, seedEquipment,
  seedLocation, seedPartWithCategory, seedServiceRequest, seedTransfer, setupM7Users, M7_FILE_PREFIX, type M7User,
} from '../support/m7m8-fixtures';
import { makePng } from '../support/png';

// M7/M8 第 1 批（G01-G05）整合層：/api/workspace/general-affairs/**。
// 涵蓋：權限與資料庫語意（Q5 店長看料件不含備註、管理員後備只在導覽）、Q4 分類停用／刪除、Q6 料件新增（重複確認）／編輯（單位鎖定）／停用／刪除、
//      Q7 型號與架型（用中只能停用、歸戶前後比對與同時修改保護）、G05 適用料件整批取代（版本碼、失敗全部回復）、Q3 附件（4MB、數量、格式、只標記刪除）、選擇器搜尋分頁。
// 資料只用測試門市 VW／ZT 與帶標記的總務資料；測試結束只刪自己建立的資料。
const BASE = '/api/workspace/general-affairs';
const apis: Record<string, APIRequestContext> = {};
let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
const ROLES = ['ga_staff', 'ga_works', 'ga_part_view', 'ga_part_edit', 'ga_category_view', 'ga_category_edit', 'ga_template_view', 'ga_template_edit', 'ga_facility_view', 'ga_facility_edit', 'ga_store_manager_b', 'denied'];
let ctx: { itemCat: any };

// 新增料件必須選品類（品號由系統產生）：測試專用品類，結束時一併清掉
const dropItemCat = async () => {
  const cats = (await adminDb().from('ga_item_categories').select('id').eq('code', 'GBQA')).data || [];
  if (!cats.length) return;
  await adminDb().from('ga_item_part_seq').delete().in('item_category_id', cats.map((c: any) => c.id));
  await adminDb().from('ga_item_categories').delete().in('id', cats.map((c: any) => c.id));
};

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  for (const k of ROLES) apis[k] = await apiAs(k);
  const s = await setupM7Users(['real_store_manager', 'admin_ungranted']);
  users = s.users;
  teardownUsers = s.teardown;
  for (const k of Object.keys(users)) apis[k] = await apiForUser(users[k]);
  await dropItemCat();
  const itemCat = await adminDb().from('ga_item_categories').insert({ mgmt_code: '01', code: 'GBQA', name: '[自動測試]M7M8 GB 品類', default_asset_class_code: null, default_useful_life_years: 3, label_spec: 'BIG' }).select('*').single();
  if (itemCat.error) throw new Error(`建立測試品類失敗：${itemCat.error.message}`);
  ctx = { itemCat: itemCat.data };
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  await dropItemCat();
  expect(await teardownUsers(), '清除帳號').toEqual([]);
});

const form = (files: { name: string; mimeType: string; buffer: Buffer }[], fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files) fd.append('files', new Blob([new Uint8Array(f.buffer)], { type: f.mimeType }), f.name);
  return fd;
};
const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(`${BASE}/${p}`));
const send = async (k: string, method: 'post' | 'patch' | 'put' | 'delete', p: string, data?: unknown) => j(await (apis[k] as any)[method](`${BASE}/${p}`, data === undefined ? {} : { data }));

// ----------------------------------------------------------------------------- 權限與入口
test('G01 未登入 401；沒有任何總務權限的帳號一律 403，且 session 看不到任何總務頁', async () => {
  const anon = await (await import('@playwright/test')).request.newContext({ baseURL: TEST_ORIGIN });
  expect((await anon.get(`${BASE}/parts`)).status()).toBe(401);
  await anon.dispose();
  for (const p of ['parts', 'item-categories', 'parts/3f2b8c1e-5b0e-4f6a-9d3e-0a1b2c3d4e5f/compat', 'sites?type=store']) {
    expect((await get('denied', p)).status, p).toBe(403);
  }
  const session = await (await apis.denied.get('/api/workspace/session')).json();
  expect(Object.entries(session.capabilities).filter(([k, v]) => k.startsWith('ga') && v)).toEqual([]);
  const kinds = (session.gaNavigation || []).flatMap((g: any) => g.items.flatMap((i: any) => [i, ...(i.children || [])])).filter((i: any) => i.kind);
  expect(kinds).toEqual([]);
});

test('G01 總務角色的 session：服務中心側欄照舊版分組，已移植頁面帶 kind；Q25 工務與總務完全相同', async () => {
  const staff = await (await apis.ga_staff.get('/api/workspace/session')).json();
  const works = await (await apis.ga_works.get('/api/workspace/session')).json();
  expect(works.gaNavigation).toEqual(staff.gaNavigation);
  const ga = Object.fromEntries(Object.entries(staff.capabilities).filter(([k]) => k.startsWith('ga')));
  expect(ga).toEqual({ gaCenter: true, gaParts: true, gaPartCreate: true, gaEquipment: true, gaEquipmentCreate: true, gaFacilities: true, gaEquipmentWarranties: true, gaEquipmentHistory: true, gaOnboardingTasks: true, gaOnboardingReview: true, gaEquipmentLabels: true, gaTransfers: true, gaOnboardingProgress: true, gaAssetImport: true, gaInventoryLocations: true, gaInventory: true, gaInventoryTransfers: true, gaReportCreate: true, gaMyReports: true, gaRequests: true, gaPartFulfillments: true, gaPurchaseOrders: true, gaPurchaseApprovals: false, gaPurchaseAnalysis: true, gaVendorStats: false, gaWorkOrders: true, gaCrossDeptMaintenance: true, gaVendors: false, gaVendorCategories: true, gaVendorRegions: true, gaVendorManage: false, gaUtilityBills: true, gaUtilityBillManage: true, gaPurchaseInvoices: false, gaPaymentManage: false, gaPaymentRequests: false, gaEquipmentScraps: true, gaEquipmentScrapManage: true, gaEquipmentScrapApprove: false, gaItemMaster: true, gaItemMasterManage: true, gaPropertyCatalog: false, gaPropertyRegister: false, gaStocktake: false, gaStocktakeCount: false, gaStocktakeManage: false, gaStocktakeApprove: false, gaCustodyView: false, gaHandover: false, gaHandoverRead: false, gaHandoverManage: false, gaHandoverSign: false, gaDueBoard: true, gaDueBoardManage: true }); // ga-s2 F4 設備報廢旗標；第 5、6 批與第 4.5 批請款旗標（purchase_payment 權限碼不自動授權，ga_staff 為 false）（ga_staff 沒有廠商檢視／管理，所以 gaVendors 為 false）
  const groups = staff.gaNavigation.map((g: any) => g.label);
  expect(groups).toEqual(expect.arrayContaining(['工作台', '作業管理', '資產與庫存', '費用管理', '合作廠商']));
  const flat = staff.gaNavigation.flatMap((g: any) => g.items.flatMap((i: any) => [i, ...(i.children || [])]));
  const kinds = flat.filter((i: any) => i.kind).map((i: any) => i.kind).sort();
  expect(kinds).toEqual(['ga-asset-import', 'ga-center', 'ga-due-board', 'ga-equipment', 'ga-equipment-history', 'ga-equipment-labels', 'ga-equipment-scraps', 'ga-equipment-warranties', 'ga-facilities', 'ga-inventory', 'ga-inventory', 'ga-inventory-locations', 'ga-inventory-transfers', 'ga-item-master', 'ga-my-reports', 'ga-onboarding-progress', 'ga-onboarding-review', 'ga-onboarding-tasks', 'ga-part-create', 'ga-part-fulfillments', 'ga-parts', 'ga-purchase-analysis', 'ga-purchase-orders', 'ga-report-create', 'ga-requests', 'ga-transfers', 'ga-utility-bills', 'ga-utility-bills-report', 'ga-vendor-categories', 'ga-vendor-regions', 'ga-work-orders']);
  // 全域導覽的服務中心首頁入口改為新版頁籤（網址維持 /general-affairs）
  const home = staff.navigation.flatMap((g: any) => g.items).find((i: any) => i.href === '/general-affairs');
  expect(home).toMatchObject({ kind: 'ga-center' });
});

test('G01 舊式管理員（沒掛任何角色）：導覽與旗標看得到，但資料庫語意沒權限，API 一律 403 並說明（不是空清單）', async () => {
  const session = await (await apis.admin_ungranted.get('/api/workspace/session')).json();
  expect(session.capabilities).toMatchObject({ gaCenter: true, gaParts: true, gaPartCreate: true });
  for (const p of ['parts', 'item-categories']) {
    const r = await get('admin_ungranted', p);
    expect(r.status, p).toBe(403);
    expect(r.body.error).toMatch(/沒有/);
  }
  const create = await send('admin_ungranted', 'post', 'parts', { item_category_id: ctx.itemCat.id, name: m7Name('adm'), base_unit: '個' });
  expect(create.status).toBe(403);
  expect(await rowsWhere('ga_parts', 'name', m7Name('adm'))).toEqual([]);
});

test('G01 access 端點回報可見旗標與資料庫端實際可操作旗標', async () => {
  const a = await get('admin_ungranted', 'access');
  expect(a.body.flags.gaParts).toBe(true);
  // 第二批整併：分類權限旗標退場，access 端點只回報資料庫端實際能不能進總務中心
  expect(a.body.actual).toEqual({ center: false });
  const s = await get('ga_staff', 'access');
  expect(s.body.actual).toEqual({ center: true });
});

// ----------------------------------------------------------------------------- G03 料件
const partBody = (suffix: string, over: Record<string, unknown> = {}) => ({ item_category_id: ctx.itemCat.id, name: m7Name(suffix), base_unit: '個', ...over });

test('G03 料件新增：欄位驗證、單位換算、寫入欄位回讀；只有管理權限能新增', async () => {
  const ok = await send('ga_part_edit', 'post', 'parts', partBody('N1', { brand: 'B', model: 'M', specification: 'S1', purchase_unit: '箱', purchase_to_base_rate: 12, notes: '內部備註 N1', tags: ['a', 'b'] }));
  expect(ok.status).toBe(201);
  const db = await row('ga_parts', ok.body.data.id);
  expect(db.part_code).toMatch(/^01GBQA\d{3}$/); // 品號由系統依品類產生
  expect(db).toMatchObject({ base_unit: '個', purchase_unit: '箱', is_active: true, notes: '內部備註 N1', tags: ['a', 'b'] });
  expect(Number(db.purchase_to_base_rate)).toBe(12);
  expect(db.created_by).toBeTruthy();
  expect((await send('ga_part_edit', 'post', 'parts', partBody('N2', { name: '' }))).status).toBe(400);
  expect((await send('ga_part_edit', 'post', 'parts', partBody('N3', { base_unit: '' }))).status).toBe(400);
  expect((await send('ga_part_edit', 'post', 'parts', partBody('N4', { purchase_unit: '箱' }))).status).toBe(400); // 沒有換算率
  expect((await send('ga_part_edit', 'post', 'parts', partBody('N5', { item_category_id: 'zz' }))).status).toBe(400);
  expect((await send('ga_part_edit', 'post', 'parts', partBody('N6', { created_by: ok.body.data.created_by }))).status).toBe(400); // 系統欄位不可由前端指定
  expect((await send('ga_part_edit', 'post', 'parts', partBody('N7', { part_code: m7Code('p1') }))).status).toBe(400); // 品號不能手動輸入
  expect((await send('ga_part_edit', 'post', 'parts', { name: m7Name('N7b'), base_unit: '個' })).status).toBe(400); // 沒選品類
  expect((await send('ga_part_view', 'post', 'parts', partBody('N8'))).status).toBe(403);
  expect((await send('ga_store_manager_b', 'post', 'parts', partBody('N9'))).status).toBe(403);
  expect(await rowsWhere('ga_parts', 'name', m7Name('N2'))).toEqual([]);
});

test('Q6 新增遇重複：先回傳既有料件，確認後才建立（舊版直接建立）', async () => {
  const first = await send('ga_part_edit', 'post', 'parts', partBody('DUP1', { brand: 'DupB', model: 'DupM', specification: 'DupS' }));
  expect(first.status).toBe(201);
  const second = await send('ga_part_edit', 'post', 'parts', partBody('DUP2', { brand: 'DupB', model: 'DupM', specification: 'DupS' }));
  expect(second.status).toBe(409);
  expect(second.body.code).toBe('DUPLICATE');
  expect(second.body.duplicates.map((d: any) => d.id)).toEqual([first.body.data.id]);
  expect(await rowsWhere('ga_parts', 'name', m7Name('DUP2'))).toEqual([]); // 沒確認前不建立
  const confirmed = await send('ga_part_edit', 'post', 'parts', partBody('DUP2', { brand: 'DupB', model: 'DupM', specification: 'DupS', confirm_duplicate: true }));
  expect(confirmed.status).toBe(201);
  expect(confirmed.body.duplicates).toHaveLength(1);
  // 三欄沒有填齊就不比對
  expect((await send('ga_part_edit', 'post', 'parts', partBody('DUP3', { brand: 'DupB', model: 'DupM' }))).status).toBe(201);
});

test('G03 料件清單：伺服端搜尋（逗號、括號不壞）、分類與狀態篩選、精確筆數與分頁', async () => {
  await send('ga_part_edit', 'post', 'parts', partBody('S1', { name: m7Name('S1 螺絲(M4),長'), brand: 'SB' }));
  await send('ga_part_edit', 'post', 'parts', partBody('S2', { name: m7Name('S2 螺帽'), brand: 'SB', is_active: false }));
  const list = async (k: string, p: string) => get(k, `parts?${p}`);
  const sp = await list('ga_part_edit', `search=${encodeURIComponent('螺絲(M4),長')}`);
  expect(sp.status).toBe(200);
  expect(sp.body.meta.total).toBe(1);
  expect((await list('ga_part_edit', `search=${encodeURIComponent('"')}`)).status).toBe(200);
  const mark = encodeURIComponent('[自動測試]M7M8');
  const all = await list('ga_part_edit', `search=${mark}&pageSize=3`);
  const dbTotal = (await adminDb().from('ga_parts').select('id', { count: 'exact', head: true }).is('deleted_at', null).like('name', '[自動測試]M7M8%')).count;
  expect(all.body.meta.total).toBe(dbTotal);
  expect(all.body.meta.totalPages).toBe(Math.ceil(dbTotal! / 3));
  expect(all.body.data).toHaveLength(3);
  const p2 = await list('ga_part_edit', `search=${mark}&pageSize=3&page=2`);
  expect(p2.body.data.map((r: any) => r.id)).not.toEqual(expect.arrayContaining(all.body.data.map((r: any) => r.id)));
  expect((await list('ga_part_edit', `search=${mark}&isActive=false`)).body.data.every((r: any) => r.is_active === false)).toBe(true);
  const dbCat = (await adminDb().from('ga_parts').select('id', { count: 'exact', head: true }).is('deleted_at', null).like('name', '[自動測試]M7M8%').eq('item_category_id', ctx.itemCat.id)).count;
  expect((await list('ga_part_edit', `search=${mark}&itemCategoryId=${ctx.itemCat.id}`)).body.meta.total).toBe(dbCat);
  // 只有查看權限看不到停用的料件（資料庫規則），管理權限看得到
  const viewInactive = await list('ga_part_view', `search=${mark}&isActive=false`);
  expect(viewInactive.status).toBe(200);
  expect(viewInactive.body.meta.total).toBe(0);
  expect((await list('ga_part_edit', `search=${mark}&isActive=false`)).body.meta.total).toBeGreaterThan(0);
  expect(all.body.permissions).toEqual({ manage: true, seeNotes: true });
  expect((await list('ga_part_view', `search=${mark}`)).body.permissions).toEqual({ manage: false, seeNotes: true });
});

test('Q5 店長看料件但不含內部備註；有料件權限的人看得到備註；沒有任何身分的人不能看', async () => {
  const part = await seedPartWithCategory(ctx.itemCat.id, 'Q5', { notes: '採購價 99 元，廠商交涉中' });
  const mark = encodeURIComponent(part.name);
  for (const k of ['real_store_manager', 'ga_store_manager_b']) {
    const r = await get(k, `parts?search=${mark}`);
    expect(r.status, k).toBe(200);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).not.toHaveProperty('notes');
    expect(JSON.stringify(r.body)).not.toContain('採購價');
    expect(r.body.permissions).toEqual({ manage: false, seeNotes: false });
    const one = await get(k, `parts/${part.id}`);
    expect(one.status).toBe(200);
    expect(one.body.data).not.toHaveProperty('notes');
    expect(JSON.stringify(one.body)).not.toContain('採購價');
    expect((await get(k, `parts/${part.id}/usage`)).status).toBe(403);
  }
  const staff = await get('ga_part_view', `parts/${part.id}`);
  expect(staff.body.data.notes).toBe('採購價 99 元，廠商交涉中');
  expect((await get('denied', `parts/${part.id}`)).status).toBe(403);
  expect((await get('real_store_manager', `parts?search=${mark}`)).body.meta.total).toBe(1);
  // 店長不能寫
  expect((await send('real_store_manager', 'patch', `parts/${part.id}`, { name: 'x' })).status).toBe(403);
  expect((await send('real_store_manager', 'delete', `parts/${part.id}`, { deletion_reason: 'x' })).status).toBe(403);
});

test('Q6 單位鎖定的另一半：只有庫存流水、餘額為 0 也鎖定（交易內暫時流水，驗完整個回復，不留資料）', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const root = path.resolve(__dirname, '..', '..');
  const guard = require('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
  const { env } = guard.assertDevEnvironment({ root });
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
  const linked = fs.existsSync(path.join(root, 'supabase/.temp/project-ref')) ? fs.readFileSync(path.join(root, 'supabase/.temp/project-ref'), 'utf8').trim() : '';
  test.skip(linked !== ref, 'supabase CLI 未連結到 DEV，無法在交易內驗證流水鎖定');
  const part = (await send('ga_part_edit', 'post', 'parts', partBody('TX1'))).body.data;
  const loc = await seedLocation(null, 'L-TX1');
  // 前置：沒有流水、沒有庫存時單位可改（API）
  expect((await get('ga_part_edit', `parts/${part.id}/usage`)).body.data).toMatchObject({ stock_locations: 0, transactions: 0, unit_locked: false });
  // 庫存流水不可刪除（append-only），所以只在資料庫交易內插入一筆，驗完用 RAISE EXCEPTION 整個回復
  const sql = `DO $$
DECLARE u jsonb; r jsonb; r2 jsonb; cnt integer;
BEGIN
  INSERT INTO public.ga_inventory_transactions (transaction_no, transaction_type, location_id, part_id, quantity_input, input_unit_type, unit_conversion_rate, quantity_base, balance_before, balance_after, reason, created_by)
  VALUES ('ZT-M7M8-TX-' || gen_random_uuid(), 'RECEIPT', '${loc.id}', '${part.id}', 1, 'BASE', 1, 1, 0, 1, 'ZT M7M8 unit lock', '${part.created_by}');
  PERFORM set_config('request.jwt.claim.sub', '${part.created_by}', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"${part.created_by}","role":"authenticated"}', true);
  u := ga_ws_part_usage('${part.id}');
  r := ga_ws_update_part_guarded('${part.id}', '{"base_unit":"ZTX"}'::jsonb, NULL);
  r2 := ga_ws_update_part_guarded('${part.id}', '{"description":"ZT only"}'::jsonb, NULL);
  SELECT count(*) INTO cnt FROM public.ga_inventory_balances WHERE part_id = '${part.id}';
  RAISE EXCEPTION 'G01RESULT:%', jsonb_build_object('stock', u->'data'->'stock_locations', 'tx', u->'data'->'transactions', 'locked', u->'data'->'unit_locked', 'status', r->'status', 'code', r->'code', 'other_ok', r2->'ok', 'balances', cnt);
END $$;`;
  const file = path.join(os.tmpdir(), `g01-tx-lock-${Math.random().toString(36).slice(2)}.sql`);
  fs.writeFileSync(file, sql);
  try {
    const run = spawnSync('supabase', ['db', 'query', '--linked', '--file', file], { cwd: root, encoding: 'utf8', shell: true });
    const out = `${run.stdout}
${run.stderr}`.replace(/\\"/g, '"');
    const m = /G01RESULT:(\{[^}]*\})/.exec(out);
    expect(m, out.slice(0, 800)).not.toBeNull();
    expect(JSON.parse(m![1])).toMatchObject({ stock: 0, tx: 1, locked: true, status: 409, code: 'UNIT_LOCKED', other_ok: true, balances: 0 });
  } finally {
    fs.rmSync(file, { force: true });
  }
  // 整個交易已回復：沒有留下流水，單位仍可改
  const usage = await get('ga_part_edit', `parts/${part.id}/usage`);
  expect(usage.body.data).toMatchObject({ transactions: 0, unit_locked: false });
  expect((await row('ga_parts', part.id)).base_unit).not.toBe('ZTX');
});

test('Q6 料件編輯與停用：欄位更新、同時修改保護、停用後啟用回復；單位在有庫存或交易後鎖定', async () => {
  const part = (await send('ga_part_edit', 'post', 'parts', partBody('E1', { notes: '舊備註' }))).body.data;
  const edit = await send('ga_part_edit', 'patch', `parts/${part.id}`, { name: m7Name('E1-new'), brand: 'NB', description: '新說明', notes: '新備註', expected_updated_at: part.updated_at });
  expect(edit.status).toBe(200);
  expect(await row('ga_parts', part.id)).toMatchObject({ name: m7Name('E1-new'), brand: 'NB', notes: '新備註', updated_by: expect.any(String) });
  const stale = await send('ga_part_edit', 'patch', `parts/${part.id}`, { name: m7Name('E1-late'), expected_updated_at: part.updated_at });
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe('STALE');
  expect((await row('ga_parts', part.id)).name).toBe(m7Name('E1-new'));
  // 單位：沒有庫存時可以改
  const cur = (await get('ga_part_edit', `parts/${part.id}`)).body.data;
  expect((await send('ga_part_edit', 'patch', `parts/${part.id}`, { base_unit: '箱', expected_updated_at: cur.updated_at })).status).toBe(200);
  expect((await row('ga_parts', part.id)).base_unit).toBe('箱');
  // 有庫存後鎖定單位，但其他欄位照樣可以改
  const loc = await seedLocation(null, 'L-E1');
  const bal = await seedBalance(loc.id, part.id, 5);
  const usage = await get('ga_part_edit', `parts/${part.id}/usage`);
  expect(usage.body.data).toMatchObject({ stock_locations: 1, unit_locked: true });
  const locked = await send('ga_part_edit', 'patch', `parts/${part.id}`, { base_unit: '個' });
  expect(locked.status).toBe(409);
  expect(locked.body.code).toBe('UNIT_LOCKED');
  expect(locked.body.fields).toEqual(['base_unit']);
  expect((await row('ga_parts', part.id)).base_unit).toBe('箱');
  expect((await send('ga_part_edit', 'patch', `parts/${part.id}`, { purchase_unit: '袋', purchase_to_base_rate: 3 })).status).toBe(409);
  expect((await send('ga_part_edit', 'patch', `parts/${part.id}`, { base_unit: '箱', description: '同值不算變更' })).status).toBe(200);
  // 停用與啟用（第 3 批 C2：料件在任何位置仍有庫存時不能停用；清空庫存後才可以）
  const blocked = await send('ga_part_edit', 'patch', `parts/${part.id}`, { is_active: false });
  expect(blocked.status).toBe(409);
  expect(blocked.body.error).toContain('仍有庫存');
  expect((await row('ga_parts', part.id)).is_active).toBe(true);
  await adminDb().from('ga_inventory_balances').update({ quantity_base: 0 }).eq('id', bal.id);
  expect((await send('ga_part_edit', 'patch', `parts/${part.id}`, { is_active: false })).status).toBe(200);
  expect((await row('ga_parts', part.id)).is_active).toBe(false);
  expect((await send('ga_part_edit', 'patch', `parts/${part.id}`, { is_active: true })).status).toBe(200);
  expect((await send('ga_part_view', 'patch', `parts/${part.id}`, { name: 'x' })).status).toBe(403);
});

test('Q6 料件刪除：須填原因；有庫存或未結單（需求單、調撥單）就擋下；結案後可刪；刪除連帶清庫存位置設定；已刪除不能再刪', async () => {
  const mk = async (s: string) => (await send('ga_part_edit', 'post', 'parts', partBody(s))).body.data;
  const noReason = await mk('DEL0');
  expect((await send('ga_part_edit', 'delete', `parts/${noReason.id}`, {})).status).toBe(400);
  expect((await send('ga_part_edit', 'delete', `parts/${noReason.id}`, { deletion_reason: '   ' })).status).toBe(400);
  expect((await send('ga_part_edit', 'delete', `parts/${noReason.id}`, { deletion_reason: 'x'.repeat(201) })).status).toBe(400);
  expect((await send('ga_part_view', 'delete', `parts/${noReason.id}`, { deletion_reason: 'x' })).status).toBe(403);
  // 有庫存
  const a = await mk('DEL1');
  const loc = await seedLocation(null, 'L-D1');
  const bal = await seedBalance(loc.id, a.id, 3);
  const withStock = await send('ga_part_edit', 'delete', `parts/${a.id}`, { deletion_reason: '測試' });
  expect(withStock.status).toBe(409);
  expect(withStock.body.code).toBe('HAS_STOCK');
  expect(withStock.body.error).toContain('仍有庫存');
  expect((await row('ga_parts', a.id)).deleted_at).toBeNull();
  // 庫存歸零後：沒有未結單可以刪；刪除時連帶軟刪除庫存位置設定
  await adminDb().from('ga_inventory_balances').update({ quantity_base: 0 }).eq('id', bal.id);
  const lp = await adminDb().from('ga_inventory_location_parts').insert({ location_id: loc.id, part_id: a.id }).select('id').single();
  expect(lp.error).toBeNull();
  const del = await send('ga_part_edit', 'delete', `parts/${a.id}`, { deletion_reason: '建錯了' });
  expect(del.status).toBe(200);
  expect(await row('ga_parts', a.id)).toMatchObject({ is_active: false, deletion_reason: '建錯了' });
  expect((await row('ga_parts', a.id)).deleted_at).toBeTruthy();
  expect((await row('ga_inventory_location_parts', lp.data.id)).deleted_at).toBeTruthy();
  expect((await get('ga_part_edit', `parts/${a.id}`)).status).toBe(404);
  expect((await send('ga_part_edit', 'delete', `parts/${a.id}`, { deletion_reason: '再刪' })).status).toBe(409);
  // 未結需求單
  const b = await mk('DEL2');
  const req = await seedServiceRequest('VW001', b.id, 'REQ', 'IN_PROGRESS', users.real_store_manager.id);
  const withReq = await send('ga_part_edit', 'delete', `parts/${b.id}`, { deletion_reason: '測試' });
  expect(withReq.status).toBe(409);
  expect(withReq.body.code).toBe('HAS_OPEN_ORDERS');
  expect(withReq.body.usage.open_requests).toBe(1);
  expect((await get('ga_part_edit', `parts/${b.id}/usage`)).body.deleteBlock).toContain('需求單 1 張');
  await adminDb().from('ga_service_requests').update({ main_status: 'COMPLETED' }).eq('id', req.id);
  // 未結調撥單
  const loc2 = await seedLocation(null, 'L-D2');
  const transfer = await seedTransfer(loc.id, loc2.id, b.id, 'TR');
  const withTr = await send('ga_part_edit', 'delete', `parts/${b.id}`, { deletion_reason: '測試' });
  expect(withTr.status).toBe(409);
  expect(withTr.body.usage.open_transfers).toBe(1);
  await adminDb().from('ga_inventory_transfers').update({ status: 'RECEIVED' }).eq('id', transfer.id);
  expect((await send('ga_part_edit', 'delete', `parts/${b.id}`, { deletion_reason: '都結案了' })).status).toBe(200);
});

// ----------------------------------------------------------------------------- G04 型號與架型
test('Q3 附件：上傳、列表（短效期連結）、每次開啟重新簽發、只標記刪除（實體檔保留）；4MB、格式、數量與權限', async () => {
  const part = await seedPartWithCategory(ctx.itemCat.id, 'ATT');
  const png = makePng({ width: 64, height: 64, inkPixels: 10 });
  const upload = (k: string, files: { name: string; mimeType: string; buffer: Buffer }[], extra: Record<string, string> = {}, resourceId = part.id) =>
    apis[k].post(`${BASE}/attachments`, { multipart: form(files, { resource_type: 'PART', resource_id: resourceId, purpose: 'GENERAL', ...extra }) });
  const ok = await upload('ga_part_edit', [{ name: `${M7_FILE_PREFIX}a.png`, mimeType: 'image/png', buffer: png }, { name: `${M7_FILE_PREFIX}b.pdf`, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') }]);
  expect(ok.status()).toBe(201);
  const created = (await ok.json()).data as any[];
  expect(created).toHaveLength(2);
  const dbRows = await rowsWhere('ga_resource_attachments', 'resource_id', part.id);
  expect(dbRows.map((r) => r.file_name).sort()).toEqual([`${M7_FILE_PREFIX}a.png`, `${M7_FILE_PREFIX}b.pdf`]);
  expect(dbRows[0].storage_bucket).toBe('general-affairs-attachments');
  expect(dbRows[0].storage_path).toMatch(new RegExp(`^part/${part.id}/general/\\d+-[0-9a-f-]{36}\\.(png|pdf)$`));
  expect(dbRows[0].uploaded_by).toBeTruthy();
  const list = await get('ga_part_edit', `attachments?resourceType=PART&resourceId=${part.id}`);
  expect(list.body.data).toHaveLength(2);
  expect(list.body.data.every((a: any) => typeof a.signed_url === 'string' && !('storage_path' in a))).toBe(true);
  expect(list.body.limits).toEqual({ maxFileBytes: 4 * 1024 * 1024, maxFiles: 10 });
  const img = list.body.data.find((a: any) => a.content_type === 'image/png');
  const fetched = await fetch(img.signed_url);
  expect(fetched.status).toBe(200);
  const open1 = await get('ga_part_edit', `attachments/${img.id}/url`);
  await new Promise((r) => setTimeout(r, 1100)); // 簽名連結的發行時間以秒計，同一秒內兩次會相同
  const open2 = await get('ga_part_edit', `attachments/${img.id}/url`);
  expect(open1.status).toBe(200);
  expect(open1.body.expires_in).toBe(300);
  expect(open1.body.url).not.toBe(open2.body.url); // 每次開啟重新簽發
  // 驗證：超過 4MB、不支援格式、空檔案、超過 10 個、缺資源 id、資源類型錯誤 -> 全部不留下任何紀錄
  const before = (await rowsWhere('ga_resource_attachments', 'resource_id', part.id)).length;
  const big = await upload('ga_part_edit', [{ name: `${M7_FILE_PREFIX}big.pdf`, mimeType: 'application/pdf', buffer: Buffer.alloc(4 * 1024 * 1024 + 1, 1) }]);
  expect(big.status()).toBe(400);
  expect((await big.json()).error).toContain('4MB');
  expect((await upload('ga_part_edit', [{ name: `${M7_FILE_PREFIX}x.txt`, mimeType: 'text/plain', buffer: Buffer.from('hi') }])).status()).toBe(400);
  expect((await upload('ga_part_edit', [{ name: `${M7_FILE_PREFIX}e.pdf`, mimeType: 'application/pdf', buffer: Buffer.alloc(0) }])).status()).toBe(400);
  // 一個好、一個壞：整批不留任何紀錄（全成或全不變）
  expect((await upload('ga_part_edit', [{ name: `${M7_FILE_PREFIX}good.png`, mimeType: 'image/png', buffer: png }, { name: `${M7_FILE_PREFIX}bad.txt`, mimeType: 'text/plain', buffer: Buffer.from('x') }])).status()).toBe(400);
  const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `${M7_FILE_PREFIX}${i}.png`, mimeType: 'image/png', buffer: png }));
  expect((await upload('ga_part_edit', eleven)).status()).toBe(400);
  expect((await upload('ga_part_edit', [{ name: `${M7_FILE_PREFIX}o.png`, mimeType: 'image/png', buffer: png }], { resource_type: 'WORK_ORDER' })).status()).toBe(400);
  expect((await upload('ga_part_edit', [{ name: `${M7_FILE_PREFIX}o.png`, mimeType: 'image/png', buffer: png }], {}, 'not-a-uuid')).status()).toBe(400);
  expect((await rowsWhere('ga_resource_attachments', 'resource_id', part.id)).length).toBe(before);
  // 權限：沒有料件管理權限的人（資料庫規則）不能上傳、也看不到
  expect((await upload('ga_part_view', [{ name: `${M7_FILE_PREFIX}v.png`, mimeType: 'image/png', buffer: png }])).status()).toBe(403);
  expect((await upload('denied', [{ name: `${M7_FILE_PREFIX}d.png`, mimeType: 'image/png', buffer: png }])).status()).not.toBe(201);
  expect((await get('denied', `attachments?resourceType=PART&resourceId=${part.id}`)).body.data ?? []).toEqual([]);
  expect((await get('denied', `attachments/${img.id}/url`)).status).toBe(404);
  // 刪除：必須有原因、只標記、實體檔保留（Q3）
  expect((await send('ga_part_edit', 'delete', `attachments/${img.id}`, {})).status).toBe(400);
  expect((await send('ga_part_view', 'delete', `attachments/${img.id}`, { deletion_reason: '測試' })).status).toBe(403);
  const del = await send('ga_part_edit', 'delete', `attachments/${img.id}`, { deletion_reason: '拍錯了' });
  expect(del.status).toBe(200);
  const marked = await row('ga_resource_attachments', img.id);
  expect(marked).toMatchObject({ deletion_reason: '拍錯了' });
  expect(marked.deleted_at).toBeTruthy();
  const stillThere = await adminDb().storage.from('general-affairs-attachments').download(marked.storage_path);
  expect(stillThere.error).toBeNull(); // 實體檔仍在
  expect((await get('ga_part_edit', `attachments?resourceType=PART&resourceId=${part.id}`)).body.data).toHaveLength(1);
  expect((await send('ga_part_edit', 'delete', `attachments/${img.id}`, { deletion_reason: '再刪' })).status).toBe(409);
  expect((await get('ga_part_edit', `attachments/${img.id}/url`)).status).toBe(404);
});

test('Q3 水電帳單附件只認費用權限：總務可，沒有費用權限的人不行；帳單不存在 404', async () => {
  const fake = '3f2b8c1e-5b0e-4f6a-9d3e-0a1b2c3d4e5f';
  const r = await apis.ga_part_edit.get(`${BASE}/attachments?resourceType=UTILITY_BILL&resourceId=${fake}`);
  expect(r.status()).toBe(403);
  const r2 = await apis.ga_staff.get(`${BASE}/attachments?resourceType=UTILITY_BILL&resourceId=${fake}`);
  expect(r2.status()).toBe(404);
});

// ----------------------------------------------------------------------------- 選擇器
test('G01 據點選擇器：伺服端搜尋與分頁、精確筆數、scope=mine 只列自己管的門市、位置需要庫存權限', async () => {
  const all = await get('ga_staff', 'sites?type=store&pageSize=3');
  expect(all.status).toBe(200);
  const dbCount = (await adminDb().from('stores').select('id', { count: 'exact', head: true }).eq('is_active', true)).count;
  expect(all.body.meta.total).toBe(dbCount);
  expect(all.body.data).toHaveLength(3);
  const p2 = await get('ga_staff', 'sites?type=store&pageSize=3&page=2');
  expect(p2.body.data.map((s: any) => s.id)).not.toEqual(expect.arrayContaining([all.body.data[0].id]));
  const vw = await get('ga_staff', 'sites?type=store&search=VW001');
  expect(vw.body.data.map((s: any) => s.store_code)).toEqual(['VW001']);
  expect((await get('ga_staff', `sites?type=store&search=${encodeURIComponent('a,b)(")')}`)).status).toBe(200);
  const mine = await get('real_store_manager', 'sites?type=store&scope=mine');
  expect(mine.body.data.map((s: any) => s.store_code)).toEqual(['VW001']);
  const mineB = await get('ga_store_manager_b', 'sites?type=store&scope=mine');
  expect(mineB.body.data.map((s: any) => s.store_code)).toEqual(['VW001']);
  expect((await get('denied', 'sites?type=store&scope=mine')).body.data).toEqual([]); // 沒指派門市
  expect((await get('denied', 'sites?type=store')).status).toBe(403);
  const loc = await seedLocation('VW001', 'LOC');
  expect((await get('ga_staff', `sites?type=location&search=${encodeURIComponent(loc.code)}`)).body.data.map((l: any) => l.id)).toEqual([loc.id]);
  expect((await get('ga_part_view', 'sites?type=location')).status).toBe(403);
  expect((await get('ga_staff', 'sites?type=bogus')).status).toBe(400);
});

