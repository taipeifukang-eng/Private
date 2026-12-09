import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedEquipment, seedFacilityCard, seedRepairRequest, stores } from '../support/m7m8-fixtures';

// M7/M8 第 2 批 G09 維修紀錄 API（/api/workspace/general-affairs/asset-maintenance/**）整合層（Q11：改讀需求單與其工單、完整分頁）。
// 涵蓋：逐筆與彙總（只含報修類；設施卡併入設備，type=facility 等同 equipment）、分頁與精確筆數（超過舊版 100 筆）、搜尋含逗號括號、狀態與日期與門市篩選、
//      範圍（總務看全部、門市負責人只看自己門市且看不到處理人姓名、他店看不到、無權限 403）、參數驗證 400、唯讀（寫入 405）。
const BASE = '/api/workspace/general-affairs/asset-maintenance';
const apis: Record<string, APIRequestContext> = {};
const ROLES = ['ga_works', 'ga_equipment_view', 'ga_facility_view', 'ga_equipment_edit', 'store_manager', 'ga_store_manager_b', 'denied'];
const EQ_CAT = 'MONI'; // 第二批整併：設備卡由品號建立；設施是 07 設備卡，維修紀錄不再分設備與設施（type=facility 一律當設備）
let managerA = '';
let sid: Record<string, string> = {};

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  for (const k of ROLES) apis[k] = await apiAs(k);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  managerA = (await (await apis.store_manager.get('/api/workspace/session')).json()).user.id;
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
});

const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(`${BASE}/${p}`));
const mine = (rows: any[]) => rows.filter((r) => String(r.title).startsWith(m7Name('')));
const withWo = async (reqId: string, storeCode: string, suffix: string, status: string) => {
  const wo = (await adminDb().from('maintenance_requests').insert({ store_id: sid[storeCode], title: m7Name(suffix), reported_by: managerA, reporter_name: 'm7m8', status, assignee_name: '王處理' }).select('id').single()).data;
  await adminDb().from('ga_service_requests').update({ maintenance_request_id: wo.id }).eq('id', reqId);
  return wo.id as string;
};

test('逐筆：只含報修類需求單（添購不算）、設施卡（07）與設備卡一起列、帶工單狀態；總務看到處理人姓名', async () => {
  const eq = await seedEquipment('ZT01', EQ_CAT, 'H-EQ');
  const fac = await seedFacilityCard('ZT01', 'H-FAC');
  const r1 = await seedRepairRequest('ZT01', { equipmentId: eq.id }, 'H-r1', 'IN_PROGRESS', managerA);
  await seedRepairRequest('ZT01', { equipmentId: eq.id }, 'H-r2', 'COMPLETED', managerA);
  await seedRepairRequest('ZT01', { equipmentId: fac.id }, 'H-r3', 'WAITING_GA_REVIEW', managerA);
  await seedRepairRequest('ZT01', { equipmentId: eq.id }, 'H-purchase', 'IN_PROGRESS', managerA, { request_type: 'PURCHASE_SUPPLEMENT' });
  await withWo(r1.id, 'ZT01', 'H-wo1', 'PROCESSING');
  const q = `q=${encodeURIComponent(m7Name('H-'))}&pageSize=100`;
  const e = await get('ga_works', `history?type=equipment&${q}`);
  expect(e.status).toBe(200);
  const titles = e.body.data.map((r: any) => r.title).sort();
  expect(titles).toEqual([m7Name('H-r1'), m7Name('H-r2'), m7Name('H-r3')].sort()); // 設施卡 H-FAC 的 r3 也在內
  const row1 = e.body.data.find((r: any) => r.id === r1.id);
  expect(row1).toMatchObject({ main_status: 'IN_PROGRESS', asset_id: eq.id, asset_name: eq.name, store_code: 'ZT01', work_order: { status: 'PROCESSING', assignee_name: '王處理' } });
  expect(e.body.permissions).toEqual({ seeAll: true, seeAssignee: true, seeCost: true }); // seeCost：第一期 A 組（119）成本遮罩新增的欄位，總務有 asset_cost.view
  expect(e.body.total).toBe(3);
  // 舊參數 type=facility 等同 equipment（設施併入設備卡，不再單獨分類）
  const f = await get('ga_works', `history?type=facility&${q}`);
  expect(f.body.data.map((r: any) => r.title).sort()).toEqual(titles);
  // 只看設施卡那一台
  expect((await get('ga_works', `history?type=equipment&assetId=${fac.id}`)).body.data.map((r: any) => r.title)).toEqual([m7Name('H-r3')]);
  // 不帶類型：一樣是設備卡全部；每台設備的彙總
  expect((await get('ga_works', `history?${q}`)).body.total).toBe(3);
  expect((await get('ga_works', 'history?type=bogus')).status).toBe(400);
  const sum = await get('ga_works', `summary?type=equipment&q=${encodeURIComponent(eq.name)}`);
  expect(sum.body.data).toHaveLength(1);
  expect(sum.body.data[0]).toMatchObject({ asset_id: eq.id, repair_count: 2, open_count: 1, store_code: 'ZT01' });
  // 只看某一台
  expect((await get('ga_works', `history?type=equipment&assetId=${eq.id}`)).body.total).toBe(2);
});

test('篩選：狀態（未結案、已結案、單一狀態）、日期、門市、搜尋含逗號與括號不壞；參數錯誤 400', async () => {
  const eq = await seedEquipment('ZT02', EQ_CAT, 'F-EQ');
  await seedRepairRequest('ZT02', { equipmentId: eq.id }, 'F-open', 'PENDING_INTAKE', managerA);
  await seedRepairRequest('ZT02', { equipmentId: eq.id }, 'F-done', 'COMPLETED', managerA);
  await seedRepairRequest('ZT02', { equipmentId: eq.id }, 'F-rej', 'REJECTED', managerA);
  const base = `history?type=equipment&storeId=${sid.ZT02}&assetId=${eq.id}&pageSize=100`;
  const titles = async (extra: string) => (await get('ga_works', `${base}${extra}`)).body.data.map((r: any) => String(r.title).replace(m7Name(''), '')).sort();
  expect(await titles('')).toEqual(['F-done', 'F-open', 'F-rej']);
  expect(await titles('&status=OPEN')).toEqual(['F-open']);
  expect(await titles('&status=CLOSED')).toEqual(['F-done', 'F-rej']);
  expect(await titles('&status=REJECTED')).toEqual(['F-rej']);
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  expect(await titles(`&from=${today}&to=${today}`)).toHaveLength(3);
  expect(await titles('&from=2000-01-01&to=2000-01-02')).toEqual([]);
  expect((await get('ga_works', `history?type=equipment&storeId=${sid.ZT03}&assetId=${eq.id}`)).body.total).toBe(0);
  for (const s of ['a,b)(', '")', '螺絲(M4),長', '100%', 'x_y']) expect((await get('ga_works', `history?type=equipment&q=${encodeURIComponent(s)}`)).status, s).toBe(200);
  expect((await get('ga_works', 'history?type=bogus')).status).toBe(400);
  expect((await get('ga_works', 'history?status=NOPE')).status).toBe(400);
  expect((await get('ga_works', 'history?from=2026/01/01')).status).toBe(400);
  expect((await get('ga_works', 'history?storeId=abc')).status).toBe(400);
  expect((await get('ga_works', 'history?assetId=abc')).status).toBe(400);
  expect((await get('ga_works', 'summary')).status).toBe(400); // 彙總必須指定類型
  expect((await get('ga_works', 'nothing')).status).toBe(404);
});

test('分頁與精確筆數：超過舊版 100 筆上限也完整可翻頁，總筆數精確', async () => {
  const eq = await seedEquipment('ZT04', EQ_CAT, 'P-EQ');
  const rows = Array.from({ length: 105 }, (_, i) => ({
    store_id: sid.ZT04, created_by: managerA, request_type: 'REPAIR', title: m7Name(`P-${String(i).padStart(3, '0')}`), description: 'm7m8 測試', resource_type: 'EQUIPMENT', equipment_id: eq.id, main_status: 'COMPLETED',
  }));
  const ins = await adminDb().from('ga_service_requests').insert(rows);
  expect(ins.error).toBeNull();
  const p1 = await get('ga_works', `history?type=equipment&assetId=${eq.id}&pageSize=100&page=1`);
  const p2 = await get('ga_works', `history?type=equipment&assetId=${eq.id}&pageSize=100&page=2`);
  expect(p1.body.total).toBe(105);
  expect(p1.body.data).toHaveLength(100);
  expect(p2.body.data).toHaveLength(5);
  expect(p1.body.meta).toMatchObject({ page: 1, pageSize: 100, total: 105, totalPages: 2 });
  const ids = new Set([...p1.body.data, ...p2.body.data].map((r: any) => r.id));
  expect(ids.size).toBe(105); // 沒有重複也沒有漏
  expect((await get('ga_works', `history?type=equipment&assetId=${eq.id}&pageSize=500`)).body.data.length).toBe(100); // 單頁上限 100
  const sum = await get('ga_works', `summary?type=equipment&q=${encodeURIComponent(eq.name)}`);
  expect(sum.body.data[0]).toMatchObject({ repair_count: 105, open_count: 0 });
});

test('範圍：門市負責人只看自己門市且看不到處理人；他店店長看不到；設備查看與管理者看全部；只有設施權限的人不能看設備維修紀錄（D11）；無權限被擋', async () => {
  const a = await seedEquipment('ZT01', EQ_CAT, 'S-A');
  const b = await seedEquipment('VW001', EQ_CAT, 'S-B');
  const ra = await seedRepairRequest('ZT01', { equipmentId: a.id }, 'S-ra', 'IN_PROGRESS', managerA);
  const rb = await seedRepairRequest('VW001', { equipmentId: b.id }, 'S-rb', 'IN_PROGRESS', managerA);
  await withWo(ra.id, 'ZT01', 'S-woa', 'ACCEPTED');
  await withWo(rb.id, 'VW001', 'S-wob', 'ACCEPTED');
  const q = `type=equipment&q=${encodeURIComponent(m7Name('S-'))}&pageSize=100`;
  // A 店店長：只有 A 店，看不到處理人姓名
  const sm = await get('store_manager', `history?${q}`);
  expect(sm.status).toBe(200);
  expect(sm.body.data.map((r: any) => r.id)).toEqual([ra.id]);
  expect(sm.body.permissions).toEqual({ seeAll: false, seeAssignee: false });
  expect(sm.body.data[0].work_order.assignee_name ?? null).toBeNull();
  expect(JSON.stringify(sm.body)).not.toContain('王處理');
  // B 店店長：只有 B 店
  expect((await get('ga_store_manager_b', `history?${q}`)).body.data.map((r: any) => r.id)).toEqual([rb.id]);
  // 店長用 storeId 指定他店：結果是空（不是他店資料）
  expect((await get('store_manager', `history?${q}&storeId=${sid.VW001}`)).body.total).toBe(0);
  // 彙總同樣只看自己門市
  const smSum = await get('store_manager', `summary?type=equipment&q=${encodeURIComponent(m7Name('S-'))}`);
  expect(smSum.body.data.map((r: any) => r.asset_id)).toEqual([a.id]);
  // 設備查看、設備管理、總務：看全部
  for (const k of ['ga_equipment_view', 'ga_equipment_edit', 'ga_works']) {
    const r = await get(k, `history?${q}`);
    expect(r.status, k).toBe(200);
    expect(r.body.data.map((x: any) => x.id).sort(), k).toEqual([ra.id, rb.id].sort());
    expect(r.body.permissions.seeAssignee, k).toBe(true);
  }
  // D11：只有設施權限的帳號不能看維修紀錄（設施權限只能看／管 07 設施卡，不放行整份設備維修紀錄；也不是名單店長）：type=equipment 與舊的 type=facility 都是 403
  expect((await get('ga_facility_view', `history?${q}`)).status).toBe(403);
  expect((await get('ga_facility_view', 'summary?type=equipment')).status).toBe(403);
  expect((await get('ga_facility_view', 'history?type=facility')).status).toBe(403);
  // 舊參數 type=facility 對設備權限者等同 equipment
  expect((await get('ga_equipment_edit', 'history?type=facility')).status).toBe(200);
  // 無權限
  for (const p of ['history?type=equipment', 'history?type=facility', 'history', 'summary?type=equipment', 'summary?type=facility']) expect((await get('denied', p)).status, p).toBe(403);
  expect((await j(await apis.denied.get(BASE + '/history?type=equipment'))).body.error).toMatch(/沒有查看維修紀錄/);
  // 唯讀：寫入一律 405
  expect((await j(await apis.ga_works.post(`${BASE}/history`, { data: {} }))).status).toBe(405);
  const anon = await (await import('@playwright/test')).request.newContext({ baseURL: TEST_ORIGIN });
  expect((await anon.get(`${BASE}/history?type=equipment`)).status()).toBe(401);
  await anon.dispose();
});

test('B6 補充：資產轉到新門市後，新門市店長看得到該資產所有歷史報修（含舊門市時期），原門市店長仍看得到自己門市的單，第三間門市店長看不到；店長看不到處理人；設施卡（07）同規則', async () => {
  const eq = await seedEquipment('ZT01', EQ_CAT, 'M-EQ');
  const fac = await seedFacilityCard('ZT01', 'N-FAC'); // 名稱與單名不含「M-」，不混進下面以 M- 搜尋的設備清單
  const eqOld = await seedRepairRequest('ZT01', { equipmentId: eq.id }, 'M-eqold', 'COMPLETED', managerA);
  const facOld = await seedRepairRequest('ZT01', { equipmentId: fac.id }, 'N-facold', 'IN_PROGRESS', managerA);
  await withWo(eqOld.id, 'ZT01', 'M-wo', 'ACCEPTED');
  const q = (t: string) => `type=${t}&q=${encodeURIComponent(m7Name('M-'))}&pageSize=100`;
  const ids = async (k: string, t: string, extra = '') => (await get(k, `history?${q(t)}${extra}`)).body.data.map((r: any) => r.id).sort();
  // 轉移前：B 店店長（VW001）看不到
  expect(await ids('ga_store_manager_b', 'equipment')).toEqual([]);
  expect(await ids('store_manager', 'equipment')).toEqual([eqOld.id]);
  // 轉到 B 店（VW001，與轉移單完成後的資料狀態相同）；之後在 B 店又報修一張
  await adminDb().from('ga_equipment').update({ store_id: sid.VW001 }).eq('id', eq.id);
  await adminDb().from('ga_equipment').update({ store_id: sid.VW001 }).eq('id', fac.id);
  const eqNew = await seedRepairRequest('VW001', { equipmentId: eq.id }, 'M-eqnew', 'IN_PROGRESS', managerA);
  // B 店店長：舊門市時期與新門市的單都看得到；單上的門市仍是報修當時的門市
  const b = await get('ga_store_manager_b', `history?${q('equipment')}`);
  expect(b.body.data.map((r: any) => r.id).sort()).toEqual([eqOld.id, eqNew.id].sort());
  expect(b.body.data.find((r: any) => r.id === eqOld.id).store_code).toBe('ZT01');
  expect(b.body.permissions).toEqual({ seeAll: false, seeAssignee: false });
  expect(JSON.stringify(b.body)).not.toContain('王處理'); // 店長看不到處理人
  expect(b.body.data.find((r: any) => r.id === eqOld.id).work_order.assignee_name ?? null).toBeNull();
  // 用「新門市」篩選也看得到舊門市時期的單
  expect(await ids('ga_store_manager_b', 'equipment', `&storeId=${sid.VW001}`)).toEqual([eqOld.id, eqNew.id].sort());
  // 指定資產：B 店店長看該設備的完整維修歷程
  expect((await get('ga_store_manager_b', `history?type=equipment&assetId=${eq.id}&pageSize=100`)).body.total).toBe(2);
  // A 店店長：仍看得到自己門市時期的單，看不到 B 店時期的
  expect(await ids('store_manager', 'equipment')).toEqual([eqOld.id]);
  // 總務看全部
  expect(await ids('ga_works', 'equipment')).toEqual([eqOld.id, eqNew.id].sort());
  // 每台次數：B 店店長 2 次（含舊門市時期）；A 店店長 1 次（只有自己門市時期的單）
  const sumB = await get('ga_store_manager_b', `summary?type=equipment&q=${encodeURIComponent(m7Name('M-'))}`);
  expect(sumB.body.data.map((r: any) => [r.asset_id, r.repair_count, r.store_code])).toEqual([[eq.id, 2, 'VW001']]);
  const sumA = await get('store_manager', `summary?type=equipment&q=${encodeURIComponent(m7Name('M-'))}`);
  expect(sumA.body.data.map((r: any) => [r.asset_id, r.repair_count])).toEqual([[eq.id, 1]]);
  // 每台次數的門市篩選與逐筆一致：選 A 店（ZT01）時，A 店店長與總務都看得到這台（A 店時期 1 次）；選 B 店（VW001）時 B 店店長看到 2 次
  const sumQ = encodeURIComponent(m7Name('M-'));
  const rowsOf = async (k: string, store: string) => (await get(k, `summary?type=equipment&q=${sumQ}&storeId=${sid[store]}`)).body.data.map((r: any) => [r.asset_id, r.repair_count]);
  expect(await rowsOf('store_manager', 'ZT01')).toEqual([[eq.id, 1]]);
  expect(await rowsOf('ga_works', 'ZT01')).toEqual([[eq.id, 1]]);
  expect(await rowsOf('ga_store_manager_b', 'VW001')).toEqual([[eq.id, 2]]);
  expect(await rowsOf('ga_works', 'VW001')).toEqual([[eq.id, 2]]);
  expect(await rowsOf('ga_store_manager_b', 'ZT01')).toEqual([[eq.id, 1]]); // B 店店長選 A 店：只算 A 店時期的單
  expect(await rowsOf('store_manager', 'VW001')).toEqual([[eq.id, 1]]); // A 店店長選 B 店：資產目前在 B 店但只看得到自己時期的單
  // 設施卡（07）同規則：轉到 VW001 後，B 店店長看得到舊門市時期的單，A 店店長仍看得到自己時期的單
  const facIds = async (k: string) => (await get(k, `history?type=equipment&assetId=${fac.id}&pageSize=100`)).body.data.map((r: any) => r.id);
  expect(await facIds('ga_store_manager_b')).toEqual([facOld.id]);
  expect(await facIds('store_manager')).toEqual([facOld.id]);
  const sumF = await get('ga_store_manager_b', `summary?type=equipment&q=${encodeURIComponent(m7Name('N-'))}`);
  expect(sumF.body.data.map((r: any) => [r.asset_id, r.repair_count])).toEqual([[fac.id, 1]]);
  // 第三間門市（資產再轉到 VW002）：B 店（VW001）店長看不到；A 店店長仍看自己門市的單
  await adminDb().from('ga_equipment').update({ store_id: sid.VW002 }).eq('id', eq.id);
  expect(await ids('ga_store_manager_b', 'equipment')).toEqual([eqNew.id]); // 自己門市時期的單（eqNew 當時在 VW001）仍看得到
  expect(await ids('store_manager', 'equipment')).toEqual([eqOld.id]);
  expect((await get('ga_store_manager_b', `history?type=equipment&assetId=${eq.id}&pageSize=100`)).body.total).toBe(1);
  // 完全無關的資產：B 店店長看不到（A 店資產、A 店時期的單）
  const other = await seedEquipment('ZT01', EQ_CAT, 'M-OTHER');
  await seedRepairRequest('ZT01', { equipmentId: other.id }, 'M-other', 'IN_PROGRESS', managerA);
  expect((await ids('ga_store_manager_b', 'equipment')).length).toBe(1);
});
