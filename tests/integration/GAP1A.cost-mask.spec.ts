import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, seedEquipment, seedLocation, seedPartWithCategory, seedStockCard, stores } from '../support/m7m8-fixtures';
import { seedRequest } from '../support/m7m8-po-fixtures';
import { callApi, type Persona } from '../support/gaj-fixtures';
import { cleanupDataA, cleanupPersonasA, GAP1A_MARK, mkPersonaA } from '../support/gap1a-fixtures';
import { ASSET_COST_COLUMNS, CATALOG_COST_KEYS, deepHasCostKey } from '../../lib/workspace/general-affairs/asset-cost-rules';

// 總務第一期 A 組：設備與財產購入／取得金額遮罩（規格 2.1，補丁 119）。DEV 專用，打新舊兩版 API 與資料庫。
// 身分（臨時角色，資料庫語意：只掛指定權限碼、profiles.role 不是 admin）：
//   ga（總務：設備／財產管理＋金額）、acct（會計：財產查看＋金額）、sup（督導：設備與財產查看，沒有金額權限）、sm（店長：入口開關＋門市名單，沒有金額權限）、
//   smc（店長但另外被勾了金額權限：仍只給基本欄位）、hr（人資主管：交接唯讀）、adm（profiles.role = admin 但角色沒有任何總務權限）、ful（料件處理管理，沒金額）、fulc（料件處理管理＋金額）。
// 驗證：店長與督導連 key 都拿不到金額；總務、會計該看的沒被誤鎖；資料庫以登入身分直接讀 ga_equipment 讀不到金額欄；資料庫函式回傳的金額鍵受權限控制。
const COST = { purchase_amount: 12345, acquisition_amount_gross: 13000, acquisition_amount_net: 12380 };
const P: Record<string, Persona> = {};
let card: any;
let req: any;
let stockCard: any;
let fulReq: any;
const db = () => adminDb();

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  await cleanupPersonasA(); // 清掉上次殘留的本組身分與資料
  await cleanupDataA();
  const SW = 'general_affairs.service_center.access';
  P.ga = await mkPersonaA('gap1_ga', [SW, 'general_affairs.equipment.manage', 'general_affairs.equipment.view', 'general_affairs.property.manage', 'general_affairs.property.view', 'general_affairs.asset_cost.view', 'general_affairs.request.view_all']);
  P.acct = await mkPersonaA('gap1_acct', [SW, 'general_affairs.property.view', 'general_affairs.asset_cost.view'], { noClient: true });
  P.sup = await mkPersonaA('gap1_sup', [SW, 'general_affairs.equipment.view', 'general_affairs.property.view', 'general_affairs.request.view_all']);
  P.sm = await mkPersonaA('gap1_sm', [SW, 'general_affairs.request.view_own_store'], { storeCode: 'ZT01' });
  P.smc = await mkPersonaA('gap1_smc', [SW, 'general_affairs.asset_cost.view'], { storeCode: 'ZT01' });
  P.nosw = await mkPersonaA('gap1_nosw', ['general_affairs.request.view_own_store'], { storeCode: 'ZT01', noClient: true });
  P.hr = await mkPersonaA('gap1_hr', ['general_affairs.stocktake.approve', 'general_affairs.custody.view', 'general_affairs.handover.view']);
  P.adm = await mkPersonaA('gap1_adm', [SW, 'general_affairs.equipment.view', 'general_affairs.property.view'], { noClient: true });
  await db().from('profiles').update({ role: 'admin' }).eq('id', P.adm.id);
  P.ful = await mkPersonaA('gap1_ful', [SW, 'general_affairs.part_fulfillment.manage', 'general_affairs.part_fulfillment.view', 'general_affairs.request.view_all']);
  P.eqmgr = await mkPersonaA('gap1_eqmgr', [SW, 'general_affairs.equipment.manage', 'general_affairs.equipment.view'], { noClient: true });
  P.fulc = await mkPersonaA('gap1_fulc', [SW, 'general_affairs.part_fulfillment.manage', 'general_affairs.part_fulfillment.view', 'general_affairs.request.view_all', 'general_affairs.asset_cost.view']);

  const sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  card = await seedEquipment('ZT01', 'MONI', 'GAP1A-cost', { ...COST, name: GAP1A_MARK + 'cost-card' });
  const fresh = (await db().from('ga_equipment').select('*').eq('id', card.id).single()).data as any;
  expect(fresh.purchase_amount, '種子資料要真的有金額').toBe(COST.purchase_amount);
  card = fresh;
  req = await seedRequest(sid.ZT01, P.sm.id, 'GAP1A-req', { title: GAP1A_MARK + 'req', request_type: 'REPAIR', resource_type: 'EQUIPMENT', equipment_id: card.id, part_id: null, desired_quantity: null, main_status: 'ACCEPTED' });
  // 需求單選卡出庫：倉庫有一張帶含稅單價的庫存卡
  const loc = await seedLocation(null, 'GAP1A-loc', { name: GAP1A_MARK + 'loc' });
  const part = await seedPartWithCategory('MONI', 'GAP1A-stockpart', { name: GAP1A_MARK + 'stockpart' });
  stockCard = await seedStockCard(loc.id, part.id, 'GAP1A-stock', { acquisition_amount_gross: 777, name: GAP1A_MARK + 'stock-card' });
  fulReq = await seedRequest(sid.VW001, P.ga.id, 'GAP1A-issue', { title: GAP1A_MARK + 'issue', part_id: part.id, desired_quantity: 1, desired_unit: '個', main_status: 'ACCEPTED', intake_route: 'STOCK_ISSUE' });
});
test.afterAll(async () => {
  expect(await cleanupPersonasA(Object.values(P)), '清除本組測試身分').toEqual([]);
  expect(await cleanupDataA(), '清除本組測試資料').toEqual([]);
});

const costKeysIn = (o: unknown) => deepHasCostKey(o, [...ASSET_COST_COLUMNS, ...CATALOG_COST_KEYS, 'price_gross']);
const nameQ = () => encodeURIComponent(card.name);
const L = (p: Persona, path: string) => p.api.get(`/api/general-affairs/${path}`);

test.describe('新版 API', () => {
  test('設備清單：總務有金額；督導（設備查看）與店長、有金額權限的店長都沒有任何金額鍵', async () => {
    const ga = await callApi(P.ga, 'GET', `equipment?search=${nameQ()}`);
    expect(ga.status).toBe(200);
    expect(ga.body.data.find((r: any) => r.id === card.id)).toMatchObject(COST);
    expect(ga.body.permissions.seeCost).toBe(true);
    for (const k of ['sup', 'sm', 'smc']) {
      const r = await callApi(P[k], 'GET', `equipment?search=${nameQ()}`);
      expect(r.status, k).toBe(200);
      expect(r.body.data.some((x: any) => x.id === card.id), `${k} 看得到自己範圍內的卡`).toBe(true);
      expect(costKeysIn(r.body), `${k} 不能有金額鍵`).toBe(false);
      expect(r.body.permissions.seeCost, k).toBe(false);
    }
    const sm = await callApi(P.sm, 'GET', `equipment?search=${nameQ()}`);
    expect(sm.body.permissions.level).toBe('basic');
    expect(JSON.stringify(sm.body)).not.toMatch(/12345|13000|12380|EM-GAP1A|serial_number/);
  });
  test('設備詳情：同上', async () => {
    const ga = await callApi(P.ga, 'GET', `equipment/${card.id}`);
    expect(ga.status, JSON.stringify(ga.body)).toBe(200);
    expect(ga.body.data).toMatchObject(COST);
    for (const k of ['sup', 'sm', 'smc']) {
      const r = await callApi(P[k], 'GET', `equipment/${card.id}`);
      expect(r.status, k + ' ' + JSON.stringify(r.body)).toBe(200);
      expect(costKeysIn(r.body), k).toBe(false);
    }
    expect((await callApi(P.hr, 'GET', `equipment/${card.id}`)).status).toBe(403);
    expect((await callApi(P.nosw, 'GET', `equipment/${card.id}`)).status).toBe(403);
  });
  test('財產目錄、匯出、單件：總務與會計有金額；督導沒有金額鍵；沒有財產權限 403', async () => {
    for (const k of ['ga', 'acct']) {
      const c = await callApi(P[k], 'GET', `property/catalog?type=ALL&q=${nameQ()}`);
      expect(c.status, k).toBe(200);
      const row = c.body.rows.find((r: any) => r.id === card.id);
      expect(row, `${k} 目錄找得到`).toBeTruthy();
      expect(row).toMatchObject({ grossAmount: 13000, netAmount: 12380 });
      const ex = await callApi(P[k], 'GET', `property/catalog/export?type=ALL&q=${nameQ()}`);
      expect(ex.body.rows.find((r: any) => r.id === card.id)).toMatchObject({ grossAmount: 13000 });
      expect((await callApi(P[k], 'GET', `property/items/${card.id}`)).body.item.netAmount).toBe(12380);
    }
    const c = await callApi(P.sup, 'GET', `property/catalog?type=ALL&q=${nameQ()}`);
    expect(c.status).toBe(200);
    expect(c.body.rows.some((r: any) => r.id === card.id)).toBe(true);
    expect(costKeysIn(c.body)).toBe(false);
    expect(c.body.seeCost).toBe(false);
    expect(costKeysIn((await callApi(P.sup, 'GET', `property/catalog/export?type=ALL&q=${nameQ()}`)).body)).toBe(false);
    expect(costKeysIn((await callApi(P.sup, 'GET', `property/items/${card.id}`)).body)).toBe(false);
    expect((await callApi(P.sm, 'GET', 'property/catalog')).status).toBe(403);
    expect((await callApi(P.smc, 'GET', 'property/catalog')).status).toBe(403);
  });
  test('掃 QR 與需求單：店長拿不到金額（掃描頁本來就不回金額）', async () => {
    const token = (await db().from('ga_equipment').select('qr_token').eq('id', card.id).single()).data!.qr_token as string;
    for (const k of ['ga', 'sm', 'sup']) {
      const r = await callApi(P[k], 'GET', `assets/scan/${token}`);
      expect([200, 403], `${k} 掃描 ${r.status}`).toContain(r.status);
      expect(costKeysIn(r.body), k).toBe(false);
    }
    for (const k of ['ga', 'sm']) {
      const r = await callApi(P[k], 'GET', `requests/${req.id}`);
      expect(costKeysIn(r.body), `需求單 ${k}`).toBe(false);
    }
  });
  test('編輯：沒有金額權限的人（設備管理）改不了購買金額；有金額權限的總務可以改', async () => {
    const eqMgr = P.eqmgr;
    {
      const cur = (await db().from('ga_equipment').select('updated_at').eq('id', card.id).single()).data!.updated_at;
      const r1 = await callApi(eqMgr, 'PATCH', `equipment/${card.id}`, { expected_updated_at: cur, notes: 'GAP1A 備註', purchase_amount: 1 });
      expect(r1.status, JSON.stringify(r1.body)).toBe(200);
      expect(costKeysIn(r1.body)).toBe(false);
      expect((await db().from('ga_equipment').select('purchase_amount,notes').eq('id', card.id).single()).data).toMatchObject({ purchase_amount: COST.purchase_amount, notes: 'GAP1A 備註' });
      const cur2 = (await db().from('ga_equipment').select('updated_at').eq('id', card.id).single()).data!.updated_at;
      const r2 = await callApi(P.ga, 'PATCH', `equipment/${card.id}`, { expected_updated_at: cur2, purchase_amount: 12400 });
      expect(r2.status, JSON.stringify(r2.body)).toBe(200);
      expect(r2.body.data.purchase_amount).toBe(12400);
      await db().from('ga_equipment').update({ purchase_amount: COST.purchase_amount }).eq('id', card.id);
    }
  });
  test('等價（正式區語意）：只靠 profiles.role = admin 的人，沒有任何金額（沒有管理員後備）', async () => {
    const e = await callApi(P.adm, 'GET', `equipment?search=${nameQ()}`);
    expect(costKeysIn(e.body)).toBe(false);
    const c = await callApi(P.adm, 'GET', `property/catalog?type=ALL&q=${nameQ()}`);
    expect(costKeysIn(c.body)).toBe(false);
  });
});

test.describe('舊版 API（M9 回舊版退路）', () => {
  test('設備清單：沒有任何權限 403；店長沒入口開關 403；店長（入口開關）基本欄位；設備查看者沒有金額；有金額權限才有', async () => {
    expect((await L(P.hr, `equipment?search=${nameQ()}`)).status()).toBe(403);
    expect((await L(P.nosw, `equipment?search=${nameQ()}`)).status()).toBe(403);
    const sm = await L(P.sm, `equipment?search=${nameQ()}`);
    expect(sm.status()).toBe(200);
    const smBody = await sm.json();
    expect(smBody.permissions).toEqual({ level: 'basic', seeCost: false });
    expect(costKeysIn(smBody)).toBe(false);
    expect(JSON.stringify(smBody)).not.toMatch(/12345|serial_number|EM-GAP1A/);
    for (const k of ['sup', 'smc']) {
      const r = await L(P[k], `equipment?search=${nameQ()}`);
      expect(r.status(), k).toBe(200);
      expect(costKeysIn(await r.json()), k).toBe(false);
    }
    const ga = await (await L(P.ga, `equipment?search=${nameQ()}`)).json();
    expect(ga.data.find((r: any) => r.id === card.id)).toMatchObject(COST);
  });
  test('設備單筆：同上；店長直接呼叫拿不到購買金額', async () => {
    for (const k of ['sm', 'smc', 'sup']) {
      const r = await L(P[k], `equipment/${card.id}`);
      expect(r.status(), k).toBe(200);
      expect(costKeysIn(await r.json()), k).toBe(false);
    }
    expect((await L(P.hr, `equipment/${card.id}`)).status()).toBe(403);
    const ga = await (await L(P.ga, `equipment/${card.id}`)).json();
    expect(ga.data).toMatchObject(COST);
  });
  test('舊版需求單帶設備資訊：沒有金額鍵', async () => {
    for (const k of ['ga', 'sm']) {
      const r = await L(P[k], `requests/${req.id}`);
      if (r.status() === 200) expect(costKeysIn(await r.json()), k).toBe(false);
    }
  });
  test('舊版頁面入口檢查：沒有入口開關也沒有任何總務權限的店長進不去；有權限的進得去', async () => {
    const page = async (p: Persona) => { const r = await p.api.get('/general-affairs/equipment'); return { status: r.status(), html: await r.text() }; };
    const no = await page(P.nosw);
    expect(no.html).toContain('沒有總務服務中心權限');
    const ga = await page(P.ga);
    expect(ga.html).not.toContain('沒有總務服務中心權限');
  });
});

test.describe('資料庫層', () => {
  test('以登入身分直接查 ga_equipment：金額欄讀不到（permission denied），其他欄位正常；select * 也不行', async () => {
    for (const k of ['ga', 'sup', 'sm', 'smc']) {
      for (const col of ASSET_COST_COLUMNS) {
        const r = await P[k].client.from('ga_equipment').select(`id,${col}`).eq('id', card.id);
        expect(r.error?.code, `${k} ${col}`).toBe('42501');
      }
      const star = await P[k].client.from('ga_equipment').select('*').eq('id', card.id);
      expect(star.error?.code, `${k} select *`).toBe('42501');
    }
    const ok = await P.sm.client.from('ga_equipment').select('id,name,asset_code,status').eq('id', card.id);
    expect(ok.error).toBeNull();
    expect(ok.data).toHaveLength(1);
  });
  test('欄位授權不漏：除金額三欄外，ga_equipment 所有欄位 authenticated 都讀得到（之後新增欄位沒同步授權會在這裡報錯）', async () => {
    // card 是以服務端身分讀出的整列，鍵就是資料表目前所有欄位。
    const names = Object.keys(card).filter((c) => !(ASSET_COST_COLUMNS as readonly string[]).includes(c));
    const r = await P.ga.client.from('ga_equipment').select(names.join(',')).eq('id', card.id);
    expect(r.error, '所有非金額欄位都要能以登入身分讀取').toBeNull();
  });
  test('ga_ws_equipment_cost：有金額權限才回金額，沒有就 403；店長（即使勾了金額權限）也不回金額', async () => {
    const ga = await P.ga.client.rpc('ga_ws_equipment_cost', { p_ids: [card.id] });
    expect(ga.data.ok).toBe(true);
    expect(ga.data.data[0]).toMatchObject({ id: card.id, ...COST });
    for (const k of ['sup', 'sm', 'hr']) {
      const r = await P[k].client.rpc('ga_ws_equipment_cost', { p_ids: [card.id] });
      expect(r.data.ok, k).toBe(false);
      expect(r.data.status, k).toBe(403);
    }
    const smc = await P.smc.client.rpc('ga_ws_equipment_cost', { p_ids: [card.id] });
    expect(smc.data.data).toEqual([]); // 店長即使勾了金額權限，也不能只靠店長身分取得金額（只給白名單欄位）
    const other = await P.smc.client.rpc('ga_ws_equipment_cost', { p_ids: [stockCard.id] });
    expect(other.data.data).toEqual([]); // 倉庫卡不在他的範圍
    expect((await P.ga.client.rpc('ga_ws_equipment_cost', { p_ids: Array.from({ length: 501 }, () => card.id) })).data.status).toBe(400);
    const anon = await P.ga.client.auth.getSession();
    expect(anon.data.session).toBeTruthy();
  });
  test('需求單選卡出庫 ga_ws_req_issuable_cards：沒有金額權限的 cards[] 連 price_gross 這個鍵都沒有', async () => {
    const no = await P.ful.client.rpc('ga_ws_req_issuable_cards', { p_id: fulReq.id, p_part_id: null, p_location_id: null, p_limit: 20 });
    expect(no.error).toBeNull();
    expect(no.data.ok, JSON.stringify(no.data)).toBe(true);
    expect(no.data.data.cards.length).toBeGreaterThan(0);
    expect(deepHasCostKey(no.data, ['price_gross'])).toBe(false);
    const yes = await P.fulc.client.rpc('ga_ws_req_issuable_cards', { p_id: fulReq.id, p_part_id: null, p_location_id: null, p_limit: 20 });
    expect(yes.data.data.cards[0].price_gross).toBe(777);
    // 透過 API 也一樣
    const api = await callApi(P.ful, 'GET', `requests/${fulReq.id}/card-issue`);
    expect(api.status, JSON.stringify(api.body)).toBe(200);
    expect(costKeysIn(api.body)).toBe(false);
  });
});
