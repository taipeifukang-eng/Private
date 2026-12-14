import crypto from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { adminDb, assertGaBaseline, stores } from '../support/m7m8-fixtures';
import { apiForUser } from '../support/cv01-fixtures';
import { TEST_ORIGIN } from '../support/auth';
import {
  cleanupGap1g, ensureTestDept, gap1gName, removeTestDept, seedGap1gLocation, seedGap1gPart, seedGap1gVendor, setupGap1gUsers, type Gap1gKey, type Gap1gUser,
} from '../support/gap1g-fixtures';
import { STORE_SIDE_FORBIDDEN_KEYS } from '../../lib/workspace/general-affairs/po-delivery-rules';

// 第二批 G 組 API 整合測試（HTTP，連 DEV 測試站）：確認收貨／回報異常／代確認／放行／預覽／收貨人設定的路由、入口開關（店長沒勾「進入總務服務中心」就看不到也不能做）、
// 輸入驗證（400）、Origin 檢查（403）、店長端回傳不含金額與廠商、session 旗標與導覽（待收貨只給確認人、待門市確認只給採購評估檢視／管理）、採購單 API 的出貨對象欄位。
test.describe.configure({ mode: 'serial', retries: 1 });
test.setTimeout(240_000);

const BASE = '/api/workspace/general-affairs';
const D = `${BASE}/po-delivery`;
const KEYS: Gap1gKey[] = ['ga', 'viewer', 'store_a', 'store_noswitch', 'sup', 'dept_mgr', 'dept_none'];
let users: Record<string, Gap1gUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
const apis: Record<string, APIRequestContext> = {};
let st: Awaited<ReturnType<typeof stores>>;
let deptId = '';
let vendor: any;
let part: any;
let loc: any;
let seq = 0;
const db = () => adminDb() as any;
const key = () => crypto.randomUUID();
const j = async (r: any) => ({ status: r.status() as number, body: await r.json().catch(() => ({})) });
const send = async (who: Gap1gKey, method: 'get' | 'post' | 'put' | 'patch', url: string, data?: unknown) => {
  const r = await (apis[who] as any)[method](url, method === 'get' ? undefined : { data: data ?? {}, headers: { Origin: TEST_ORIGIN } });
  return j(r);
};

test.beforeAll(async () => {
  await assertGaBaseline();
  st = await stores();
  await cleanupGap1g();
  deptId = await ensureTestDept();
  const s = await setupGap1gUsers(KEYS, { unitId: deptId });
  users = s.users;
  teardownUsers = s.teardown;
  for (const k of KEYS) apis[k] = await apiForUser(users[k] as any);
  vendor = await seedGap1gVendor('API');
  part = await seedGap1gPart('API1');
  loc = await seedGap1gLocation('LAPI');
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupGap1g(), '清除 GAP1G 採購資料').toEqual([]);
  await removeTestDept();
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

let po: any;
let storeConf: any;
let deptConf: any;

test('採購單 API：單頭預設出貨對象與品項覆蓋（沿用單頭／覆蓋成部門）、輸入驗證；到貨後詳情含各批確認狀態', async () => {
  const header = { notes: gap1gName(`API${(seq += 1)}`), vendor_id: vendor.id, receiving_location_id: loc.id, dest_type: 'STORE', dest_store_id: st.VW001.id };
  const items = [
    { part_id: part.id, item_name: part.name, quantity: 2, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' },
    { part_id: part.id, item_name: part.name, quantity: 1, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'DEPARTMENT', dest_unit_id: deptId },
  ];
  const bad = await send('ga', 'post', `${BASE}/purchase-orders`, { header: { ...header, dest_type: 'MOON' }, items, idempotency_key: key() });
  expect(bad.status).toBe(400);
  const noStore = await send('ga', 'post', `${BASE}/purchase-orders`, { header: { ...header, dest_store_id: undefined }, items, idempotency_key: key() });
  expect(noStore.status).toBe(400);
  const created = await send('ga', 'post', `${BASE}/purchase-orders`, { header, items, idempotency_key: key() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(created.body.data).toMatchObject({ dest_type: 'STORE', dest_store_id: st.VW001.id });
  expect(created.body.data.items[0]).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', effective_dest_type: 'STORE', dest_type: null });
  expect(created.body.data.items[1]).toMatchObject({ effective_dest_type: 'DEPARTMENT', dest_unit_id: deptId });
  const placed = await send('ga', 'post', `${BASE}/purchase-orders/${created.body.data.id}/actions`, { action: 'place_order', expected_updated_at: created.body.data.updated_at });
  expect(placed.status, JSON.stringify(placed.body)).toBe(200);
  po = placed.body.data;
  const rc = await send('ga', 'post', `${BASE}/purchase-orders/${po.id}/receipts`, {
    header: {}, lines: [{ po_item_id: po.items[0].id, delivered_qty: 2 }, { po_item_id: po.items[1].id, delivered_qty: 1 }], idempotency_key: key(),
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  expect(rc.body.cards_created).toBe(3);
  expect((rc.body.order.confirmations || []).length).toBe(2);
  const detail = await send('ga', 'get', `${BASE}/purchase-orders/${po.id}`);
  expect(detail.status).toBe(200);
  expect(detail.body.data.confirmations.map((c: any) => c.status)).toEqual(['PENDING', 'PENDING']);
});

test('入口開關與身分：店長沒勾「進入總務服務中心」看不到也不能確認；督導不是確認人；一般人看不到待確認；總務預覽需要採購評估管理', async () => {
  expect((await send('store_noswitch', 'get', D)).status).toBe(403);
  expect((await send('store_noswitch', 'get', `${D}/home`)).status).toBe(403);
  expect((await send('store_noswitch', 'post', `${D}/confirm`, { ids: [crypto.randomUUID()] })).status).toBe(403);
  const own = await send('store_a', 'get', D);
  expect(own.status, JSON.stringify(own.body)).toBe(200);
  const rows = own.body.data.rows.filter((r: any) => r.po_no === po.po_no);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ dest_type: 'STORE', can_confirm: true, can_report: true, can_proxy: false, can_release: false });
  storeConf = rows[0];
  // 店長端不含金額與廠商
  const text = JSON.stringify(own.body);
  expect(text).not.toContain(vendor.name);
  const findKey = (v: any): string | null => {
    if (Array.isArray(v)) { for (const x of v) { const r = findKey(x); if (r) return r; } return null; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if ((STORE_SIDE_FORBIDDEN_KEYS as readonly string[]).includes(k)) return k; const r = findKey(x); if (r) return r; }
    return null;
  };
  expect(findKey(own.body)).toBeNull();
  const sup = await send('sup', 'get', D);
  expect(sup.status).toBe(200);
  expect(sup.body.data.rows.filter((r: any) => r.po_no === po.po_no)).toEqual([]);
  const dm = await send('dept_mgr', 'get', D);
  deptConf = dm.body.data.rows.find((r: any) => r.po_no === po.po_no);
  expect(deptConf).toMatchObject({ dest_type: 'DEPARTMENT', can_confirm: true });
  // 總務看全部（含兩筆）、可預覽；只有檢視的人看得到清單但預覽被擋
  const ga = await send('ga', 'get', D);
  expect(ga.body.data.is_ga).toBe(true);
  expect(ga.body.data.rows.filter((r: any) => r.po_no === po.po_no)).toHaveLength(2);
  const lines = [{ po_item_id: po.items[0].id, delivered_qty: '1' }];
  expect((await send('ga', 'post', `${D}/receive-preview`, { po_id: po.id, received_date: undefined, lines })).status).toBe(200);
  expect((await send('viewer', 'post', `${D}/receive-preview`, { po_id: po.id, lines })).status).toBe(403);
  expect((await send('viewer', 'get', D)).status).toBe(200);
});

test('輸入驗證與 Origin：確認／回報／代確認／放行／預覽／收貨人的格式錯誤回 400；不明欄位 400；缺 Origin 403；沒權限 403', async () => {
  const id = storeConf.id;
  expect((await send('store_a', 'post', `${D}/confirm`, { ids: [] })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/confirm`, { ids: ['bad'] })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/confirm`, { ids: [id], extra: 1 })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/confirm`, { ids: [id], note: 'x'.repeat(201) })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/${id}/report`, { text: '  ' })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/${id}/report`, { text: 'x'.repeat(501) })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/not-a-uuid/report`, { text: '壞了' })).status).toBe(404);
  expect((await send('ga', 'post', `${D}/proxy`, { ids: [id], reason: '' })).status).toBe(400);
  expect((await send('ga', 'post', `${D}/proxy`, { ids: [id] })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/proxy`, { ids: [id], reason: '我想代確認' })).status).toBe(403);
  expect((await send('viewer', 'post', `${D}/proxy`, { ids: [id], reason: '我想代確認' })).status).toBe(403);
  expect((await send('ga', 'post', `${D}/${id}/release`, { action: 'MAYBE' })).status).toBe(400);
  expect((await send('ga', 'post', `${D}/${id}/release`, { action: 'RETURN' })).status).toBe(400);
  expect((await send('store_a', 'post', `${D}/${id}/release`, { action: 'RELEASE' })).status).toBe(403);
  expect((await send('ga', 'post', `${D}/receive-preview`, { po_id: 'x', lines: [] })).status).toBe(400);
  expect((await send('ga', 'post', `${D}/receive-preview`, { po_id: po.id, lines: [{ po_item_id: po.items[0].id, delivered_qty: 'abc' }] })).status).toBe(400);
  expect((await send('ga', 'put', `${D}/units/${deptId}/receivers`, { user_ids: ['bad'] })).status).toBe(400);
  expect((await send('store_a', 'put', `${D}/units/${deptId}/receivers`, { user_ids: [] })).status).toBe(403);
  expect((await send('ga', 'get', `${D}/pay-unconfirmed`)).status).toBe(400);
  expect((await send('store_a', 'get', `${D}/units`)).status).toBe(403);
  // 缺 Origin：寫入一律 403
  const noOrigin = await apis.store_a.post(`${D}/confirm`, { data: { ids: [id] }, headers: { Origin: 'http://evil.example' } });
  expect(noOrigin.status()).toBe(403);
  // 未登入：401
  const anon = await (await import('@playwright/test')).request.newContext({ baseURL: TEST_ORIGIN });
  expect((await anon.get(D)).status()).toBe(401);
  await anon.dispose();
  // 狀態沒被這些失敗請求改動
  expect(((await db().from('ga_po_delivery_confirmations').select('status').eq('id', id).single()).data as any).status).toBe('PENDING');
});

test('店長與部門確認人用 API 確認收貨：店長批次確認、部門主管確認；督導被擋；總務代確認的流程（回報異常→放行→代確認）', async () => {
  // 督導不能確認（整筆失敗）
  const sup = await send('sup', 'post', `${D}/confirm`, { ids: [storeConf.id] });
  expect(sup.status).toBe(200);
  expect(sup.body.data).toMatchObject({ confirmed: 0, failed: 1 });
  // 店長回報異常 → 異常保留；總務放行；店長確認
  const rep = await send('store_a', 'post', `${D}/${storeConf.id}/report`, { text: '外箱破損' });
  expect(rep.status, JSON.stringify(rep.body)).toBe(200);
  expect(rep.body.data.status).toBe('REPORTED');
  const rel = await send('ga', 'post', `${D}/${storeConf.id}/release`, { action: 'RELEASE', note: '已補寄' });
  expect(rel.status, JSON.stringify(rel.body)).toBe(200);
  expect(rel.body.data.status).toBe('PENDING');
  const ok = await send('store_a', 'post', `${D}/confirm`, { ids: [storeConf.id], note: '收到了' });
  expect(ok.body.data).toMatchObject({ confirmed: 1, failed: 0 });
  const dm = await send('dept_mgr', 'post', `${D}/confirm`, { ids: [deptConf.id] });
  expect(dm.body.data.confirmed).toBe(1);
  const none = await send('dept_none', 'get', D);
  expect(none.body.data.rows.filter((r: any) => r.po_no === po.po_no)).toEqual([]);
  const cards = (await db().from('ga_equipment').select('status,confirm_id').eq('source_purchase_order_id', po.id)).data as any[];
  expect(cards.every((c) => c.status === 'ACTIVE' && c.confirm_id)).toBe(true);
  // 已完成分頁：店長看得到自己確認的紀錄
  const done = await send('store_a', 'get', `${D}?status=DONE`);
  expect(done.body.data.rows.some((r: any) => r.id === storeConf.id && r.status === 'CONFIRMED')).toBe(true);
  // 新單：未超過 5 個工作天，總務代確認被擋（逐筆失敗）
  const header = { notes: gap1gName(`API${(seq += 1)}`), vendor_id: vendor.id, receiving_location_id: loc.id, dest_type: 'STORE', dest_store_id: st.VW001.id };
  const c2 = await send('ga', 'post', `${BASE}/purchase-orders`, { header, items: [{ part_id: part.id, item_name: part.name, quantity: 1, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' }], idempotency_key: key() });
  const p2 = await send('ga', 'post', `${BASE}/purchase-orders/${c2.body.data.id}/actions`, { action: 'place_order', expected_updated_at: c2.body.data.updated_at });
  await send('ga', 'post', `${BASE}/purchase-orders/${c2.body.data.id}/receipts`, { header: {}, lines: [{ po_item_id: p2.body.data.items[0].id, delivered_qty: 1 }], idempotency_key: key() });
  const conf2 = (await db().from('ga_po_delivery_confirmations').select('id').eq('po_id', c2.body.data.id).single()).data as any;
  const early = await send('ga', 'post', `${D}/proxy`, { ids: [conf2.id], reason: '想提早' });
  expect(early.status).toBe(200);
  expect(early.body.data).toMatchObject({ confirmed: 0, failed: 1 });
  expect(early.body.data.results[0].code).toBe('NOT_DUE');
});

test('session：待收貨旗標只給確認人（要有入口開關）、待門市確認旗標只給採購評估檢視／管理；導覽出現對應項目', async () => {
  const cap = async (who: Gap1gKey) => {
    const r = await send(who, 'get', '/api/workspace/session');
    expect(r.status, who).toBe(200);
    return r.body;
  };
  const kinds = (body: any) => {
    const flat = (items: any[]): any[] => items.flatMap((i) => [i, ...(i.children ? flat(i.children) : [])]);
    return flat((body.gaNavigation || []).flatMap((g: any) => g.items)).map((i) => i.kind).filter(Boolean);
  };
  const a = await cap('store_a');
  expect([a.capabilities.gaPoReceive, a.capabilities.gaPoDelivery]).toEqual([true, false]);
  expect(kinds(a)).toContain('ga-po-receive');
  const n = await cap('store_noswitch');
  expect(n.capabilities.gaPoReceive).toBe(false);
  expect(kinds(n)).not.toContain('ga-po-receive');
  const s = await cap('sup');
  expect([s.capabilities.gaPoReceive, s.capabilities.gaPoDelivery]).toEqual([false, false]);
  const d = await cap('dept_mgr');
  expect(d.capabilities.gaPoReceive).toBe(true);
  expect(kinds(await cap('dept_none'))).not.toContain('ga-po-receive');
  const g = await cap('ga');
  expect([g.capabilities.gaPoReceive, g.capabilities.gaPoDelivery]).toEqual([false, true]);
  expect(kinds(g)).toContain('ga-po-delivery');
  const v = await cap('viewer');
  expect(v.capabilities.gaPoDelivery).toBe(true);
});

test('部門收貨人設定與首頁待辦：總務可設定收貨人（店長不行）；首頁待收貨與可代確認計數；請款提醒路由需要請款檢視', async () => {
  const set = await send('ga', 'put', `${D}/units/${deptId}/receivers`, { user_ids: [users.dept_none.id] });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  expect(set.body.data.receivers.map((x: any) => x.user_id)).toEqual([users.dept_none.id]);
  const cf = await send('ga', 'get', `${D}/units/${deptId}/confirmers`);
  expect(cf.body.data.managers.map((x: any) => x.user_id)).toEqual([users.dept_mgr.id]);
  const units = await send('ga', 'get', `${D}/units`);
  expect(units.body.data.some((u: any) => u.id === deptId)).toBe(true);
  const found = await send('ga', 'get', `${D}/user-options?q=GAP1G`);
  expect(found.status).toBe(200);
  expect(found.body.data.length).toBeGreaterThan(0);
  const homeS = await send('store_a', 'get', `${D}/home`);
  expect(homeS.status).toBe(200);
  expect(homeS.body.data.store_receive.count).toBeGreaterThanOrEqual(1);
  expect(homeS.body.data.receive_proxy_due ?? null).toBeNull();
  const homeG = await send('ga', 'get', `${D}/home`);
  expect(homeG.body.data.receive_proxy_due).toBeTruthy();
  expect((await send('store_a', 'get', `${D}/pay-unconfirmed?requestId=${crypto.randomUUID()}`)).status).toBe(403);
  expect((await send('ga', 'get', `${D}/pay-unconfirmed?requestId=${crypto.randomUUID()}`)).status).toBe(200);
  expect((await send('ga', 'get', `${D}/is-confirmer`)).body.data.confirmer).toBe(false);
  expect((await send('store_a', 'get', `${D}/is-confirmer`)).body.data.confirmer).toBe(true);
  expect((await send('store_a', 'get', `${D}/nope`)).status).toBe(404);
});

test('標籤頁：待門市確認的卡標 pendingConfirm（仍可列印）；確認後不再標；退貨處理後也不標', async () => {
  const header = { notes: gap1gName(`LBL${(seq += 1)}`), vendor_id: vendor.id, receiving_location_id: loc.id, dest_type: 'STORE', dest_store_id: st.VW001.id };
  const items = [{ part_id: part.id, item_name: part.name, quantity: 1, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' }];
  const created = await send('ga', 'post', `${BASE}/purchase-orders`, { header, items, idempotency_key: key() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const placed = await send('ga', 'post', `${BASE}/purchase-orders/${created.body.data.id}/actions`, { action: 'place_order', expected_updated_at: created.body.data.updated_at });
  expect(placed.status, JSON.stringify(placed.body)).toBe(200);
  const rc = await send('ga', 'post', `${BASE}/purchase-orders/${placed.body.data.id}/receipts`, { header: {}, lines: [{ po_item_id: placed.body.data.items[0].id, delivered_qty: 1 }], idempotency_key: key() });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  const card = ((await db().from('ga_equipment').select('id,confirm_id').eq('source_purchase_order_id', placed.body.data.id)).data || [])[0];
  const labelOf = async () => {
    const r = await send('ga', 'get', `${BASE}/qr/labels?type=equipment&ids=${card.id}`);
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    expect(r.body.items).toHaveLength(1); // 待確認卡仍可印標籤
    return r.body.items[0];
  };
  expect((await labelOf()).pendingConfirm).toBe(true);
  const u1 = await db().from('ga_po_delivery_confirmations').update({ status: 'REPORTED', report_text: '測試', reported_by: users.store_a.id, reported_at: new Date().toISOString(), release_action: 'RETURN', released_by: users.ga.id, released_at: new Date().toISOString(), release_note: '退貨' }).eq('id', card.confirm_id);
  expect(u1.error?.message ?? null).toBeNull();
  expect((await labelOf()).pendingConfirm).toBe(false);
  await db().from('ga_po_delivery_confirmations').update({ status: 'REPORTED', release_action: null, released_by: null, released_at: null, release_note: null }).eq('id', card.confirm_id);
  expect((await labelOf()).pendingConfirm).toBe(true);
  await db().from('ga_po_delivery_confirmations').update({ status: 'CONFIRMED' }).eq('id', card.confirm_id);
  expect((await labelOf()).pendingConfirm).toBe(false);
});
