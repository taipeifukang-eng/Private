import crypto from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import {
  adminDb, assertGaBaseline, cleanupM7M8, seedBalance, seedItemCategory, seedLocation, seedLocationPart, seedPartWithCategory, seedStockCard, stores,
} from '../support/m7m8-fixtures';
import { seedRequest, setupPoUsers, type PoKey, type PoUser } from '../support/m7m8-po-fixtures';

// 第二批 G4：需求單選卡出庫 API（/api/workspace/general-affairs/requests/:id/card-issue、issue-pools、card-issues、stock-issue）。
// 涵蓋：權限、400 驗證、同識別碼不同卡清單 409 IDEMPOTENCY_CONFLICT（補丁 117b）、卡品號擋數量出庫（USE_CARD_ISSUE）、可選卡清單（最舊在前、缺序號被擋）、選卡出庫成功（卡 IN_STOCK→ACTIVE、出庫單號、事件、履行文件）、
//      固定識別重送、超量 OVER_REQUEST、已出庫的卡不可再出、替代品需原因、出庫單查詢、03/04/05 數量與選卡並存。
// 只在輪到整合測試的時段執行（DEV 共用資料庫）；資料帶 [自動測試]M7M8 標記，結束清除。
const R = '/api/workspace/general-affairs/requests';
const KEYS: PoKey[] = ['rq_staff', 'rq_manage_only', 'rq_store_a', 'ful_manage_only', 'nobody'];
let users: Record<string, PoUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
const apis: Record<string, APIRequestContext> = {};
let sid: Record<string, string> = {};
let loc: any;
let loc2: any;
let part: any;
let part2: any;
let serialPart: any;
let qtyPart: any;
let seq = 0;
const db = () => adminDb();
const key = () => crypto.randomUUID();
const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(p));
const send = async (k: string, method: 'post' | 'patch', p: string, data?: unknown) => j(await (apis[k] as any)[method](p, { data: data ?? {} }));
const mk = async (partId: string, qty: number, over: Record<string, unknown> = {}) =>
  seedRequest(sid.VW001, users.rq_store_a.id, `CI${(seq += 1)}`, { part_id: partId, desired_quantity: qty, desired_unit: '個', main_status: 'ACCEPTED', intake_route: 'STOCK_ISSUE', ...over });
const dbCard = async (id: string) => (await db().from('ga_equipment').select('*').eq('id', id).single()).data as any;
const dbReq = async (id: string) => (await db().from('ga_service_requests').select('*').eq('id', id).single()).data as any;

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  for (const k of KEYS) apis[k] = await apiForUser(users[k] as any);
  const st = await stores();
  sid = { VW001: st.VW001.id };
  // 卡品號（管理分類 01）：同品類兩個品號（一個當替代品）；另建一個「要序號」的品類驗證缺序號被擋；03 紙品做數量與選卡並存。
  part = await seedPartWithCategory('MONI', 'CI-P1');
  part2 = await seedPartWithCategory('MONI', 'CI-P2');
  const serialCat = await seedItemCategory('CI-SER', { mgmt_code: '01', requires_serial_number: true });
  serialPart = await seedPartWithCategory(serialCat.id, 'CI-SERP');
  qtyPart = await seedPartWithCategory('PAPR', 'CI-QTY', { allow_fractional_issue: false, minimum_issue_qty: 1 });
  loc = await seedLocation(null, 'CI-倉A');
  loc2 = await seedLocation(null, 'CI-倉B');
  await seedLocationPart(loc.id, qtyPart.id);
  await seedBalance(loc.id, qtyPart.id, 10);
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

test('權限：沒有料件處理管理或庫存交易管理的人不能看來源、不能出庫', async () => {
  const q = await mk(part.id, 2);
  const c1 = await seedStockCard(loc.id, part.id, 'perm-1');
  for (const k of ['nobody', 'rq_store_a']) {
    expect((await get(k, `${R}/${q.id}/issue-pools`)).status, `pools ${k}`).toBe(403);
    expect((await get(k, `${R}/${q.id}/card-issue`)).status, `cards ${k}`).toBe(403);
    expect((await send(k, 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [c1.id], idempotency_key: key() })).status, `issue ${k}`).toBe(403);
  }
  // 只有料件處理管理、沒有庫存交易管理：看得到來源，但不能出庫
  expect((await get('ful_manage_only', `${R}/${q.id}/issue-pools`)).status).toBe(200);
  const noTxn = await send('ful_manage_only', 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [c1.id], idempotency_key: key() });
  expect(noTxn.status).toBe(403);
  expect((await dbCard(c1.id)).status).toBe('IN_STOCK');
});

test('400 驗證：沒選卡、格式錯、重複、超過 200 張、沒有防重複識別碼', async () => {
  const q = await mk(part.id, 2);
  const c = await seedStockCard(loc.id, part.id, 'v-1');
  const url = `${R}/${q.id}/card-issue`;
  expect((await send('rq_staff', 'post', url, { equipment_ids: [], idempotency_key: key() })).status).toBe(400);
  expect((await send('rq_staff', 'post', url, { idempotency_key: key() })).status).toBe(400);
  expect((await send('rq_staff', 'post', url, { equipment_ids: ['x'], idempotency_key: key() })).status).toBe(400);
  expect((await send('rq_staff', 'post', url, { equipment_ids: [c.id, c.id], idempotency_key: key() })).status).toBe(400);
  expect((await send('rq_staff', 'post', url, { equipment_ids: Array.from({ length: 201 }, () => crypto.randomUUID()), idempotency_key: key() })).status).toBe(400);
  expect((await send('rq_staff', 'post', url, { equipment_ids: [c.id], idempotency_key: '' })).status).toBe(400);
  expect((await dbCard(c.id)).status).toBe('IN_STOCK');
  expect((await get('rq_staff', `${R}/${q.id}/card-issue?partId=bad`)).status).toBe(400);
  expect((await get('rq_staff', `${R}/${q.id}/issue-pools?partId=bad`)).status).toBe(400);
});

test('卡品號不能數量出庫（409 USE_CARD_ISSUE）；03 紙品數量與選卡並存', async () => {
  const q = await mk(part.id, 2);
  await seedLocationPart(loc.id, part.id);
  const r = await send('rq_staff', 'post', `${R}/${q.id}/stock-issue`, { location_id: loc.id, part_id: part.id, quantity: 1, input_unit_type: 'BASE', idempotency_key: key() });
  expect(r.status).toBe(409);
  expect(r.body.code).toBe('USE_CARD_ISSUE');
  const pools = await get('rq_staff', `${R}/${q.id}/issue-pools`);
  expect(pools.status).toBe(200);
  expect(pools.body.data.card_only).toBe(true);
  expect(pools.body.data.qty_pools).toEqual([]);
  // 03 紙品：數量池有帳面數量，不是 card_only，仍可數量出庫
  const q3 = await mk(qtyPart.id, 3);
  const p3 = await get('rq_staff', `${R}/${q3.id}/issue-pools`);
  expect(p3.body.data.card_only).toBe(false);
  expect(p3.body.data.qty_pools.map((x: any) => x.location_id)).toContain(loc.id);
  expect(Number(p3.body.data.remaining)).toBe(3);
  const ok = await send('rq_staff', 'post', `${R}/${q3.id}/stock-issue`, { location_id: loc.id, part_id: qtyPart.id, quantity: 2, input_unit_type: 'BASE', idempotency_key: key() });
  expect(ok.status, JSON.stringify(ok.body)).toBe(201);
});

test('可選卡清單：最舊在前、依位置篩選、缺序號被擋並說明原因', async () => {
  const q = await mk(part.id, 5);
  const newer = await seedStockCard(loc.id, part.id, 'l-new', { purchased_at: '2026-06-01' });
  const older = await seedStockCard(loc.id, part.id, 'l-old', { purchased_at: '2026-01-01' });
  const other = await seedStockCard(loc2.id, part.id, 'l-loc2', { purchased_at: '2026-03-01' });
  const all = await get('rq_staff', `${R}/${q.id}/card-issue?partId=${part.id}`);
  expect(all.status).toBe(200);
  const ids: string[] = all.body.data.cards.map((c: any) => c.id);
  expect(ids.indexOf(older.id)).toBeLessThan(ids.indexOf(other.id));
  expect(ids.indexOf(other.id)).toBeLessThan(ids.indexOf(newer.id));
  expect(all.body.data.cards.every((c: any) => c.can_issue)).toBe(true);
  const onlyB = await get('rq_staff', `${R}/${q.id}/card-issue?partId=${part.id}&locationId=${loc2.id}`);
  expect(onlyB.body.data.cards.map((c: any) => c.id)).toEqual([other.id]);
  const pools = await get('rq_staff', `${R}/${q.id}/issue-pools`);
  const poolByLoc = Object.fromEntries(pools.body.data.card_pools.map((p: any) => [p.location_id, p.available]));
  expect(poolByLoc[loc2.id]).toBe(1);
  // 品類要序號、卡沒序號 → 不能出
  const qs = await mk(serialPart.id, 1);
  const noSerial = await seedStockCard(loc.id, serialPart.id, 'l-noserial');
  const list = await get('rq_staff', `${R}/${qs.id}/card-issue?partId=${serialPart.id}`);
  const hit = list.body.data.cards.find((c: any) => c.id === noSerial.id);
  expect(hit.can_issue).toBe(false);
  expect(hit.blocked_reason).toContain('序號');
  const blocked = await send('rq_staff', 'post', `${R}/${qs.id}/card-issue`, { equipment_ids: [noSerial.id], idempotency_key: key() });
  expect(blocked.status).toBe(422);
  expect(blocked.body.code).toBe('SERIAL_REQUIRED');
  expect((await dbCard(noSerial.id)).status).toBe('IN_STOCK');
});

test('選卡出庫：卡轉到門市且 IN_STOCK 變 ACTIVE、卡號不變、有出庫單號、事件與履行文件同步；固定識別重送不重複', async () => {
  const q = await mk(part.id, 3);
  const a = await seedStockCard(loc.id, part.id, 'i-a', { purchased_at: '2026-02-01' });
  const b = await seedStockCard(loc.id, part.id, 'i-b', { purchased_at: '2026-02-02' });
  const codeA = a.asset_code;
  const k1 = key();
  const r = await send('rq_staff', 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [a.id, b.id], idempotency_key: k1, notes: '測試出庫' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.data.issue_no).toMatch(/^CIS-\d{8}-\d{3,}$/);
  expect(r.body.data.card_count).toBe(2);
  expect(r.body.idempotent_replay).toBe(false);
  for (const id of [a.id, b.id]) {
    const c = await dbCard(id);
    expect(c).toMatchObject({ status: 'ACTIVE', store_id: sid.VW001, inventory_location_id: null, source_request_id: q.id });
  }
  expect((await dbCard(a.id)).asset_code).toBe(codeA);
  const issue = (await db().from('ga_card_issues').select('*').eq('issue_no', r.body.data.issue_no).single()).data as any;
  expect(issue).toMatchObject({ request_id: q.id, store_id: sid.VW001, issued_count: 2 });
  const items = ((await db().from('ga_card_issue_items').select('*').eq('issue_id', issue.id)).data || []) as any[];
  expect(items.map((x) => x.equipment_id).sort()).toEqual([a.id, b.id].sort());
  const events = ((await db().from('ga_asset_events').select('event_type,asset_id').eq('event_type', 'CARD_ISSUED').in('asset_id', [a.id, b.id])).data || []) as any[];
  expect(events).toHaveLength(2);
  const ful = (await db().from('ga_part_fulfillments').select('*').eq('request_id', q.id).single()).data as any;
  expect(ful.status).toBe('STOCK_ISSUE');
  expect(Number(ful.fulfilled_quantity)).toBe(2);
  const docs = ((await db().from('ga_part_fulfillment_documents').select('*').eq('fulfillment_id', ful.id)).data || []) as any[];
  expect(docs).toHaveLength(1);
  expect(docs[0]).toMatchObject({ document_type: 'STOCK_ISSUE', document_no: r.body.data.issue_no });
  expect((await dbReq(q.id)).main_status).toBe('IN_PROGRESS');
  // 同一個防重複識別重送：回原單、不重複出庫
  const again = await send('rq_staff', 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [a.id, b.id], idempotency_key: k1 });
  expect(again.status).toBe(200);
  expect(again.body.idempotent_replay).toBe(true);
  expect(again.body.data.issue_no).toBe(r.body.data.issue_no);
  expect(((await db().from('ga_card_issues').select('id').eq('request_id', q.id)).data || [])).toHaveLength(1);
  // 補丁 117b：同一個識別碼但卡清單不同（多一張或換一張）→ 409 IDEMPOTENCY_CONFLICT，不當成重送、也不再出庫
  const extra = await seedStockCard(loc.id, part.id, 'i-extra', { purchased_at: '2026-02-03' });
  const conflict = await send('rq_staff', 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [a.id, extra.id], idempotency_key: k1 });
  expect(conflict.status, JSON.stringify(conflict.body)).toBe(409);
  expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
  expect((await dbCard(extra.id)).status).toBe('IN_STOCK');
  expect(((await db().from('ga_card_issues').select('id').eq('request_id', q.id)).data || [])).toHaveLength(1);
  // 出庫單查詢（列印簽收用）
  const doc = await get('rq_staff', `${R}/${q.id}/card-issues`);
  expect(doc.status, JSON.stringify(doc.body)).toBe(200);
  expect(doc.body.data.issues).toHaveLength(1);
  expect(doc.body.data.issues[0].items.map((x: any) => x.asset_code).sort()).toEqual([codeA, b.asset_code].sort());
  expect(doc.body.data.request.request_no).toBe(q.request_no);
  // 已出庫的卡不能再出
  const q2 = await mk(part.id, 1);
  const dup = await send('rq_staff', 'post', `${R}/${q2.id}/card-issue`, { equipment_ids: [a.id], idempotency_key: key() });
  expect(dup.status).toBe(409);
  expect(dup.body.code).toBe('CARD_NOT_IN_STOCK');
});

test('超過剩餘需求量 OVER_REQUEST、卡沒動', async () => {
  const q = await mk(part.id, 1);
  const a = await seedStockCard(loc.id, part.id, 'o-a');
  const b = await seedStockCard(loc.id, part.id, 'o-b');
  const r = await send('rq_staff', 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [a.id, b.id], idempotency_key: key() });
  expect(r.status).toBe(409);
  expect(r.body.code).toBe('OVER_REQUEST');
  expect((await dbCard(a.id)).status).toBe('IN_STOCK');
  expect((await dbCard(b.id)).status).toBe('IN_STOCK');
});

test('替代品：品號和需求單不同要填原因；需求單狀態不對不能出', async () => {
  const q = await mk(part.id, 1);
  const s = await seedStockCard(loc.id, part2.id, 's-a');
  const noReason = await send('rq_staff', 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [s.id], idempotency_key: key() });
  expect(noReason.status).toBe(422);
  expect(noReason.body.code).toBe('SUBSTITUTE_REASON_REQUIRED');
  const ok = await send('rq_staff', 'post', `${R}/${q.id}/card-issue`, { equipment_ids: [s.id], substitute_reason: '原品號缺貨', idempotency_key: key() });
  expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  expect((await dbCard(s.id)).status).toBe('ACTIVE');
  // 還沒分流成庫存出庫的需求單
  const wrong = await mk(part.id, 1, { intake_route: 'TRANSFER' });
  const c = await seedStockCard(loc.id, part.id, 's-b');
  const r = await send('rq_staff', 'post', `${R}/${wrong.id}/card-issue`, { equipment_ids: [c.id], idempotency_key: key() });
  expect(r.status).toBe(409);
  expect(r.body.code).toBe('INVALID_STATE');
});
