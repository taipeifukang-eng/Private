import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs } from '../support/auth';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, getItemCategory, row, rpcClientFor, seedEquipment, seedFacilityCard, seedLocation, stores } from '../support/m7m8-fixtures';

// 整併第二批 G2：設施（管理分類 07）併入設備卡。
// 重點：設施清冊＝設備清冊加管理分類 07；facility.view／manage 只能看／管 07；設施（07）設備轉移單目的地只能是門市（D10）；
//       舊設施 API 與舊 Excel 匯入回 410；IN_STOCK 庫存中的卡可在設備清冊看到。
// 只寫不跑：DEV 共用一份資料庫，整合測試由主迴圈排時段輪流執行。
const BASE = '/api/workspace/general-affairs';
const apis: Record<string, APIRequestContext> = {};
const ROLES = ['ga_works', 'ga_facility_view', 'ga_facility_edit', 'denied'];
let sid: Record<string, string> = {};

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  for (const k of ROLES) apis[k] = await apiAs(k);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
});

const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(`${BASE}/${p}`));
const send = async (k: string, method: 'post' | 'patch' | 'delete', p: string, data?: unknown) => j(await (apis[k] as any)[method](`${BASE}/${p}`, data === undefined ? {} : { data }));

test('07 設施卡：品類在 07 管理分類，卡號是品類 4 碼＋日期＋流水；設備清冊用 mgmtCode=07 只列設施', async () => {
  const sign = await getItemCategory('SIGN');
  const fac = await seedFacilityCard('VW002', 'F07-sign');
  const eq = await seedEquipment('VW002', 'MONI', 'F07-monitor');
  expect(fac.asset_code).toMatch(/^SIGN\d{8}\d{3}$/);
  const all = await get('ga_works', `equipment?storeId=${sid.VW002}&search=${encodeURIComponent('F07-')}&pageSize=50`);
  expect(all.status).toBe(200);
  const ids = all.body.data.map((r: any) => r.id);
  expect(ids).toEqual(expect.arrayContaining([fac.id, eq.id]));
  const only = await get('ga_works', `equipment?storeId=${sid.VW002}&search=${encodeURIComponent('F07-')}&mgmtCode=07&pageSize=50`);
  expect(only.body.data.map((r: any) => r.id)).toEqual([fac.id]);
  expect(only.body.data[0].item_category.code).toBe('SIGN');
  expect(only.body.data[0].is_facility).toBe(true);
  const byCat = await get('ga_works', `equipment?itemCategoryId=${sign.id}&search=${encodeURIComponent('F07-')}&pageSize=50`);
  expect(byCat.body.data.map((r: any) => r.id)).toEqual([fac.id]);
});

test('D11：只有設施查看權限的人只看得到 07 設施卡，看不到一般設備卡；設施管理可發起設施卡的設備轉移單', async () => {
  const fac = await seedFacilityCard('VW002', 'F07-perm');
  const eq = await seedEquipment('VW002', 'MONI', 'F07-perm-eq');
  const list = await get('ga_facility_view', `equipment?search=${encodeURIComponent('F07-perm')}&pageSize=50`);
  expect(list.status).toBe(200);
  expect(list.body.data.map((r: any) => r.id)).toEqual([fac.id]);
  expect((await get('ga_facility_view', `equipment/${fac.id}`)).status).toBe(200);
  expect((await get('ga_facility_view', `equipment/${eq.id}`)).status).toBe(404);
  expect((await get('denied', `equipment?pageSize=5`)).status).toBe(403);
});

test('D10：設施（07）設備轉移單轉到倉庫或總部被擋（FACILITY_STORE_ONLY／設施只能轉到門市），轉到另一家門市可以；一般設備卡轉倉庫不受限', async () => {
  const fac = await seedFacilityCard('VW002', 'F07-xfer');
  const eq = await seedEquipment('VW002', 'MONI', 'F07-xfer-eq');
  const loc = await seedLocation(null, 'F07-wh');
  const toWarehouse = await send('ga_works', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: fac.id, toKind: 'WAREHOUSE', toLocationId: loc.id, reason: '測試設施轉倉庫' });
  expect(toWarehouse.status).toBe(400);
  expect(String(toWarehouse.body.error)).toContain('設施只能轉到門市');
  const okStore = await send('ga_works', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: fac.id, toKind: 'STORE', toStoreId: sid.VW001, reason: '測試設施轉另一家門市' });
  expect(okStore.status).toBe(201);
  const eqWarehouse = await send('ga_works', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: eq.id, toKind: 'WAREHOUSE', toLocationId: loc.id, reason: '一般設備轉倉庫' });
  expect(eqWarehouse.status).toBe(201);
  // 資料庫層最後防線：直接寫入設施卡轉倉庫的轉移單，觸發器一樣擋
  const bad = await adminDb().from('ga_asset_transfers').insert({ asset_type: 'EQUIPMENT', asset_id: fac.id, asset_name: 'x', from_kind: 'STORE', to_kind: 'WAREHOUSE', to_location_id: loc.id, status: 'PENDING_HANDOVER', reason: 'x' });
  expect(String(bad.error?.message || '')).toContain('FACILITY_STORE_ONLY');
});

test('舊設施 API 與舊 Excel 匯入回 410，白話說明改用設備清冊與期初建檔', async () => {
  const fac = await get('ga_works', 'facilities');
  expect(fac.status).toBe(410);
  expect(String(fac.body.error)).toContain('設施已併入設備清冊');
  const imp = await get('ga_works', 'asset-import/reference');
  expect(imp.status).toBe(410);
  expect(String(imp.body.error)).toContain('期初建檔');
  expect((await get('denied', 'asset-import/reference')).status).toBe(403);
});

test('IN_STOCK 庫存中的倉庫卡在設備清冊看得到，狀態篩選可用', async () => {
  const loc = await seedLocation(null, 'F07-stock');
  const stock = await seedEquipment(null, 'MONI', 'F07-stock-card', { status: 'IN_STOCK', inventory_location_id: loc.id });
  const r = await get('ga_works', `equipment?status=IN_STOCK&search=${encodeURIComponent('F07-stock')}&pageSize=20`);
  expect(r.status).toBe(200);
  expect(r.body.data.map((x: any) => x.id)).toEqual([stock.id]);
  expect((await row('ga_equipment', stock.id)).status).toBe('IN_STOCK');
});

test('D11 多角色：只有設施權限的人，對 07 設施卡能看、能轉（管理者），對非 07 的一般設備卡看不到、轉不了，也打不開整份設備範圍的頁面（API 與資料庫兩層）', async () => {
  const fac = await seedFacilityCard('VW002', 'D11-fac');
  const eq = await seedEquipment('VW002', 'MONI', 'D11-eq');
  const rpc = { view: await rpcClientFor('ga_facility_view'), edit: await rpcClientFor('ga_facility_edit'), works: await rpcClientFor('ga_works') };
  const search = encodeURIComponent('D11-');

  // 看：清冊只列 07；詳情 07 可看、非 07 看不到；掃描非 07 卡 NO_ACCESS、掃 07 卡完整欄位
  for (const k of ['ga_facility_view', 'ga_facility_edit']) {
    const list = await get(k, `equipment?search=${search}&pageSize=50`);
    expect(list.status, k).toBe(200);
    expect(list.body.data.map((r: any) => r.id), k).toEqual([fac.id]);
    expect((await get(k, `equipment/${fac.id}`)).status, k).toBe(200);
    expect([403, 404], k).toContain((await get(k, `equipment/${eq.id}`)).status);
    const scanEq = await get(k, `assets/scan/${eq.qr_token}`);
    expect(scanEq.status, k).toBe(403);
    expect(scanEq.body.code, k).toBe('NO_ACCESS');
    const scanFac = await get(k, `assets/scan/${fac.qr_token}`);
    expect(scanFac.status, k).toBe(200);
    expect(scanFac.body.data.access.level, k).toBe('full');
  }
  // 整份設備範圍的入口，設施權限不放行：貼標複核清單、維修紀錄
  for (const k of ['ga_facility_view', 'ga_facility_edit']) {
    expect((await get(k, 'onboarding/review')).status, `${k} 貼標複核`).toBe(403);
    expect((await get(k, 'asset-maintenance/history?type=equipment')).status, `${k} 維修紀錄`).toBe(403);
  }

  // 轉：只有設施「管理」能發起，而且只能對 07 卡；設施「查看」一律不行
  const toStore = { toKind: 'STORE', toStoreId: sid.VW001, reason: 'D11 測試' };
  expect((await send('ga_facility_view', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: fac.id, ...toStore })).status).toBe(403);
  expect((await send('ga_facility_view', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: eq.id, ...toStore })).status).toBe(403);
  const badEq = await send('ga_facility_edit', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: eq.id, ...toStore });
  expect(badEq.status).toBe(403);
  expect(await rowsOfTransfers(eq.id), '被擋的轉移單沒有建出來').toHaveLength(0);
  const okFac = await send('ga_facility_edit', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: fac.id, ...toStore });
  expect(okFac.status, JSON.stringify(okFac.body)).toBe(201);
  // 資料庫函式同規則（不經 API，直接用登入身分呼叫）
  expect((await callFn(rpc.edit, 'ga_ws_transfer_create', { p_type: 'EQUIPMENT', p_asset_id: eq.id, p_to_store_id: sid.VW001, p_reason: 'D11 資料庫層' })).status).toBe(403);
  expect((await callFn(rpc.view, 'ga_ws_transfer_create', { p_type: 'EQUIPMENT', p_asset_id: fac.id, p_to_store_id: sid.VW001, p_reason: 'D11 資料庫層' })).status).toBe(403);

  // 取消：設施管理能取消 07 卡的單，不能取消一般設備卡的單（總務發起的）
  const eqTransfer = await send('ga_works', 'post', 'transfers', { assetType: 'EQUIPMENT', assetId: eq.id, ...toStore });
  expect(eqTransfer.status).toBe(201);
  expect((await send('ga_facility_edit', 'post', `transfers/${eqTransfer.body.data.id}/cancel`, { reason: 'D11 越權取消' })).status).toBe(403);
  expect((await send('ga_facility_edit', 'post', `transfers/${okFac.body.data.id}/cancel`, { reason: 'D11 取消自己的設施單' })).status).toBe(200);
  expect((await send('ga_works', 'post', `transfers/${eqTransfer.body.data.id}/cancel`, { reason: 'D11 清理' })).status).toBe(200);
  // 沒有任何權限者什麼都看不到
  expect((await get('denied', `equipment/${fac.id}`)).status).toBe(403);
});
const rowsOfTransfers = async (assetId: string) => ((await adminDb().from('ga_asset_transfers').select('id').eq('asset_id', assetId)).data || []) as any[];
