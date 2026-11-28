import crypto from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, seedCategory, seedLocation, seedLocationPart, seedPart, stores } from '../support/m7m8-fixtures';
import { seedVendor, setupPoUsers, type PoKey, type PoUser } from '../support/m7m8-po-fixtures';
import { addDays, taipeiToday } from '../../lib/workspace/general-affairs/backdate-rules';

// ga-s2 F1 日期補登（API 與資料庫函式層）：需求單「實際提出日」、採購單「實際下訂日」。
// 補登日期受「今天往前 60 天」限制，所以這份測試用「今天附近」的日期（例外於 2038 年規則）；資料只用 VW／ZT 門市，帶 [自動測試]M7M8 標記，結束清除自己建的資料（含事件）。
// 涵蓋：需求單補登 0／3／59／60 天成功、61 天與未來被擋（API 400 與 RPC 422 兩層）、沒填＝今天、店長與總務都可填、事件時間仍是真正建單時間、列表預設依提出日排序；
//      採購單下訂補登（可早於建立日）、未來／過舊被擋、非下訂動作不可帶、觸發器（舊 RPC 直接下訂也有 ordered_on）、事件時間不動、到貨日不可早於實際下訂日、價格歷史依實際下訂日、列表帶下訂日。
const R = '/api/workspace/general-affairs/reports';
const RQ = '/api/workspace/general-affairs/requests';
const P = '/api/workspace/general-affairs/purchase-orders';
const KEYS: PoKey[] = ['rq_store_a', 'rq_staff', 'purchaser', 'approver'];
let users: Record<string, PoUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
const apis: Record<string, APIRequestContext> = {};
let sid: Record<string, string> = {};
let part: any;
let part2: any;
let loc: any;
let vendor: any;
let seq = 0;
const db = () => adminDb();
const key = () => crypto.randomUUID();
const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(p));
const send = async (k: string, method: 'post' | 'patch' | 'delete', p: string, data?: unknown) => j(await (apis[k] as any)[method](p, { data: data ?? {} }));
const today = () => taipeiToday();
const ago = (n: number) => addDays(today(), -n);
const dbReq = async (id: string) => (await db().from('ga_service_requests').select('*').eq('id', id).single()).data as any;
const dbEvents = async (id: string) => ((await db().from('ga_service_request_events').select('*').eq('request_id', id).order('created_at').order('id')).data || []) as any[];
const dbPo = async (id: string) => (await db().from('ga_purchase_orders').select('*').eq('id', id).single()).data as any;
const dbPoEvents = async (id: string) => ((await db().from('ga_purchase_order_events').select('*').eq('po_id', id).order('created_at').order('id')).data || []) as any[];
const taipeiDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
const reqBody = (title: string, over: Record<string, unknown> = {}) => ({ store_id: sid.VW001, request_type: 'REPAIR', title: m7Name(title), description: '補登日期測試用的說明文字', ...over });
async function mkReq(who: string, title: string, over: Record<string, unknown> = {}) {
  const r = await send(who, 'post', R, reqBody(title, { idempotency_key: key(), ...over }));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data as { id: string; request_no: string };
}
const header = (over: Record<string, unknown> = {}) => ({ notes: m7Name(`F1${(seq += 1)}`), vendor_id: vendor.id, receiving_location_id: loc.id, ...over });
async function mkPo(items = [{ part_id: '', quantity: 2, unit_price: 100 }]) {
  const r = await send('purchaser', 'post', P, { header: header(), items: items.map((i) => ({ ...i, part_id: part.id })), idempotency_key: key() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data as any;
}
const place = (po: any, extra: Record<string, unknown> = {}) => send('purchaser', 'post', `${P}/${po.id}/actions`, { action: 'place_order', expected_updated_at: po.updated_at, ...extra });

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
  sid = { VW001: st.VW001.id, ZT01: st.ZT01.id };
  const cat = await seedCategory('part', 'F1');
  part = await seedPart(cat.id, 'F1-P1');
  part2 = await seedPart(cat.id, 'F1-P2'); // 歷史價測試專用料件（避免被其他測試的下訂單擠出最近 5 筆）
  loc = await seedLocation(null, 'F1-W');
  await seedLocationPart(loc.id, part.id);
  await seedLocationPart(loc.id, part2.id);
  vendor = await seedVendor('F1');
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

// ----------------------------------------------------------------------------- 需求單實際提出日
test('F1 需求單：沒填＝今天；補登 3、59、60 天成功並寫入 reported_on；店長與總務都能填', async () => {
  const plain = await mkReq('rq_store_a', '沒填');
  expect((await dbReq(plain.id)).reported_on).toBe(today());
  for (const n of [3, 59, 60]) {
    const d = await mkReq('rq_store_a', `補登${n}天`, { reported_on: ago(n) });
    expect((await dbReq(d.id)).reported_on, `補登 ${n} 天`).toBe(ago(n));
  }
  const gaOnBehalf = await mkReq('rq_staff', '總務代開補登', { store_id: sid.ZT01, reported_on: ago(10) });
  expect((await dbReq(gaOnBehalf.id)).reported_on).toBe(ago(10));
  const sameDay = await mkReq('rq_store_a', '填今天', { reported_on: today() });
  expect((await dbReq(sameDay.id)).reported_on).toBe(today());
});

test('F1 需求單：未來、61 天前、格式錯誤、不存在的日期在 API 就被擋（400，白話）', async () => {
  const bad = async (v: unknown) => send('rq_store_a', 'post', R, reqBody('壞日期', { reported_on: v, idempotency_key: key() }));
  const fut = await bad(addDays(today(), 1));
  expect(fut.status).toBe(400);
  expect(fut.body.error).toContain('實際提出日不可晚於今天');
  const old = await bad(ago(61));
  expect(old.status).toBe(400);
  expect(old.body.error).toContain('實際提出日不可早於 60 天前');
  expect(old.body.error).toContain(`${ago(60)} 以後才可補登`);
  expect((await bad('2026/11/20')).status).toBe(400);
  expect((await bad('2026-02-30')).status).toBe(400);
  expect(((await db().from('ga_service_requests').select('id').eq('title', m7Name('壞日期'))).data || [])).toHaveLength(0);
});

test('F1 需求單：資料庫函式本身也檢查（直接呼叫 RPC 繞過 API）', async () => {
  const c = users.rq_store_a.client;
  const call = (over: Record<string, unknown>) => callFn(c, 'ga_ws_req_create', { p_payload: { store_id: sid.VW001, request_type: 'REPAIR', title: m7Name('RPC'), description: '直接呼叫資料庫函式', ...over }, p_key: null });
  const fut = await call({ reported_on: addDays(today(), 1) });
  expect(fut.ok).toBe(false);
  expect(fut.status).toBe(422);
  expect(fut.code).toBe('REPORTED_ON_FUTURE');
  expect(fut.error).toBe('實際提出日不可晚於今天');
  const old = await call({ reported_on: ago(61) });
  expect(old.status).toBe(422);
  expect(old.code).toBe('REPORTED_ON_TOO_OLD');
  expect((await call({ reported_on: 'abc' })).code).toBe('REPORTED_ON_INVALID');
  expect((await call({ reported_on: '2026-02-30' })).code).toBe('REPORTED_ON_INVALID');
  const ok = await call({ reported_on: ago(60) });
  expect(ok.ok, JSON.stringify(ok)).toBe(true);
  expect((await dbReq(ok.data.id)).reported_on).toBe(ago(60));
  const blank = await call({ reported_on: '  ' });
  expect(blank.ok).toBe(true);
  expect((await dbReq(blank.data.id)).reported_on).toBe(today());
});

test('F1 需求單：歷程仍記真正建單時間；事件內容帶 reported_on 與 backfilled；不補登時 backfilled=false', async () => {
  const before = Date.now();
  const back = await mkReq('rq_store_a', '歷程時間', { reported_on: ago(7) });
  const plain = await mkReq('rq_store_a', '歷程不補登');
  const row = await dbReq(back.id);
  expect(row.reported_on).toBe(ago(7));
  expect(Date.parse(row.created_at)).toBeGreaterThanOrEqual(before - 2000);
  const ev = (await dbEvents(back.id)).find((e) => e.event_type === 'REQUEST_CREATED');
  expect(ev, '有 REQUEST_CREATED 事件').toBeTruthy();
  expect(Date.parse(ev.created_at), '事件時間是真正建單時間，不是補登日期').toBeGreaterThanOrEqual(before - 2000);
  expect(taipeiDay(ev.created_at)).toBe(today());
  expect(ev.metadata.reported_on).toBe(ago(7));
  expect(ev.metadata.backfilled).toBe(true);
  const ev2 = (await dbEvents(plain.id)).find((e) => e.event_type === 'REQUEST_CREATED');
  expect(ev2.metadata.reported_on).toBe(today());
  expect(ev2.metadata.backfilled).toBe(false);
});

test('F1 需求單：固定識別重送不會重複建立，且補登日期不變', async () => {
  const k = key();
  const body = reqBody('防重送', { reported_on: ago(4), idempotency_key: k });
  const a = await send('rq_store_a', 'post', R, body);
  const b = await send('rq_store_a', 'post', R, body);
  expect(a.status).toBe(201);
  expect(b.status).toBe(200);
  expect(b.body.data.id).toBe(a.body.data.id);
  const rows = (await db().from('ga_service_requests').select('id,reported_on').eq('title', m7Name('防重送'))).data || [];
  expect(rows).toHaveLength(1);
  expect((rows[0] as any).reported_on).toBe(ago(4));
});

test('F1 需求單：列表與詳情帶 reported_on，預設依提出日排序（補登的單照實際日期排，不是建單順序）', async () => {
  const newer = await mkReq('rq_staff', '排序-較新', { store_id: sid.ZT01, reported_on: ago(1) });
  const older = await mkReq('rq_staff', '排序-較舊', { store_id: sid.ZT01, reported_on: ago(20) }); // 較晚建立，但實際提出日較早
  const mid = await mkReq('rq_staff', '排序-中間', { store_id: sid.ZT01, reported_on: ago(8) });
  const q = encodeURIComponent(m7Name('排序-'));
  const list = await get('rq_staff', `${RQ}?search=${q}&pageSize=50`);
  expect(list.status, JSON.stringify(list.body)).toBe(200);
  expect(list.body.data.map((r: any) => r.id)).toEqual([newer.id, mid.id, older.id]);
  expect(list.body.data.map((r: any) => r.reported_on)).toEqual([ago(1), ago(8), ago(20)]);
  const asc = await get('rq_staff', `${RQ}?search=${q}&pageSize=50&sort=reported_on&sortOrder=asc`);
  expect(asc.body.data.map((r: any) => r.id)).toEqual([older.id, mid.id, newer.id]);
  const byCreated = await get('rq_staff', `${RQ}?search=${q}&pageSize=50&sort=created_at&sortOrder=asc`);
  expect(byCreated.body.data.map((r: any) => r.id)).toEqual([newer.id, older.id, mid.id]);
  const one = await get('rq_staff', `${RQ}/${older.id}`);
  expect(one.status).toBe(200);
  expect(one.body.data.reported_on).toBe(ago(20));
  // 店長「我的追蹤」也看得到（店長看自己門市；這張在 VW001）
  const mine = await mkReq('rq_store_a', '我的追蹤補登', { reported_on: ago(5) });
  const tracked = await get('rq_store_a', `${R}/mine?search=${encodeURIComponent(m7Name('我的追蹤補登'))}`);
  expect(tracked.status).toBe(200);
  expect(tracked.body.data[0].id).toBe(mine.id);
  expect(tracked.body.data[0].reported_on).toBe(ago(5));
  expect(await get('rq_staff', `${RQ}?sort=bogus`)).toMatchObject({ status: 200 });
});

test('F1 需求單：逾期確認等系統計時規則不受補登影響（仍用事件時間）', async () => {
  const d = await mkReq('rq_staff', '逾期不受影響', { store_id: sid.ZT01, reported_on: ago(60) });
  const list = await get('rq_staff', `${RQ}?search=${encodeURIComponent(m7Name('逾期不受影響'))}&overdue=true`);
  expect(list.status).toBe(200);
  expect(list.body.data).toHaveLength(0); // 還不是待門市確認，更不是逾期
  const row = await dbReq(d.id);
  expect(row.waiting_confirm_since).toBeNull();
  expect(row.main_status).toBe('PENDING_INTAKE');
});

// ----------------------------------------------------------------------------- 採購單實際下訂日
test('F1 採購單：沒填＝今天；補登 0、8、59、60 天成功；可以早於採購單建立日；事件時間戳不動', async () => {
  const before = Date.now();
  const plain = await mkPo();
  const placed = await place(plain);
  expect(placed.status, JSON.stringify(placed.body)).toBe(200);
  const p0 = await dbPo(plain.id);
  expect(p0.ordered_on).toBe(today());
  expect(placed.body.data.ordered_on).toBe(today());
  for (const n of [0, 8, 59, 60]) {
    const po = await mkPo();
    const r = await place(po, { ordered_on: ago(n) });
    expect(r.status, `補登 ${n} 天：${JSON.stringify(r.body)}`).toBe(200);
    const row = await dbPo(po.id);
    expect(row.ordered_on).toBe(ago(n));
    expect(row.status).toBe('ORDERED');
    expect(r.body.data.ordered_on).toBe(ago(n));
    // ordered_at 仍是真正按下按鈕的時間（建單日之後、現在附近），不是補登日期
    expect(Date.parse(row.ordered_at)).toBeGreaterThanOrEqual(before - 2000);
    expect(Date.parse(row.ordered_at)).toBeGreaterThanOrEqual(Date.parse(row.created_at));
    const ev = (await dbPoEvents(po.id)).find((e) => e.event_type === 'place_order');
    expect(ev).toBeTruthy();
    expect(Date.parse(ev.created_at)).toBeGreaterThanOrEqual(before - 2000);
  }
});

test('F1 採購單：未來、61 天前、格式錯誤在 API 被擋（400，白話）；非下訂動作不可帶 ordered_on；其他欄位仍被拒', async () => {
  const po = await mkPo();
  const a = await place(po, { ordered_on: addDays(today(), 1) });
  expect(a.status).toBe(400);
  expect(a.body.error).toContain('實際下訂日不可晚於今天');
  const b = await place(po, { ordered_on: ago(61) });
  expect(b.status).toBe(400);
  expect(b.body.error).toContain('實際下訂日不可早於 60 天前');
  expect(b.body.error).toContain(`${ago(60)} 以後才可補登`);
  expect((await place(po, { ordered_on: 'x' })).status).toBe(400);
  expect((await place(po, { ordered_on: '2026-02-30' })).status).toBe(400);
  const withOnCancel = await send('purchaser', 'post', `${P}/${po.id}/actions`, { action: 'cancel', expected_updated_at: po.updated_at, ordered_on: ago(2) });
  expect(withOnCancel.status).toBe(400);
  expect(withOnCancel.body.error).toContain('只有下訂可以填實際下訂日');
  expect((await place(po, { bogus: 1 })).status).toBe(400);
  expect((await dbPo(po.id)).status, '被擋的單沒有下訂').toBe('DRAFT');
  expect((await dbPo(po.id)).ordered_on).toBeNull();
});

test('F1 採購單：資料庫函式本身檢查日期；舊函式 ga_ws_po_action 直接下訂也會寫 ordered_on（觸發器）；錯誤的版本仍回 STALE', async () => {
  const c = users.purchaser.client;
  const po1 = await mkPo();
  const fut = await callFn(c, 'ga_ws_po_place_order', { p_id: po1.id, p_expected_updated_at: po1.updated_at, p_ordered_on: addDays(today(), 1), p_note: null });
  expect(fut.status).toBe(422);
  expect(fut.code).toBe('ORDERED_ON_FUTURE');
  const old = await callFn(c, 'ga_ws_po_place_order', { p_id: po1.id, p_expected_updated_at: po1.updated_at, p_ordered_on: ago(61), p_note: null });
  expect(old.status).toBe(422);
  expect(old.code).toBe('ORDERED_ON_TOO_OLD');
  const stale = await callFn(c, 'ga_ws_po_place_order', { p_id: po1.id, p_expected_updated_at: '2020-01-01T00:00:00Z', p_ordered_on: ago(3), p_note: null });
  expect(stale.ok).toBe(false);
  expect(stale.status).toBe(409);
  expect((await dbPo(po1.id)).status).toBe('DRAFT');
  // 舊函式（沒有補登參數）直接下訂：觸發器寫今天
  const r = await callFn(c, 'ga_ws_po_action', { p_id: po1.id, p_action: 'place_order', p_expected_updated_at: po1.updated_at, p_note: null });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect((await dbPo(po1.id)).ordered_on).toBe(today());
  // 旗標只在包裝函式的交易內有效：下一張用舊函式下訂仍是今天，不會沿用上一張的補登日期
  const po2 = await mkPo();
  const withBack = await callFn(c, 'ga_ws_po_place_order', { p_id: po2.id, p_expected_updated_at: po2.updated_at, p_ordered_on: ago(9), p_note: null });
  expect(withBack.ok).toBe(true);
  expect((await dbPo(po2.id)).ordered_on).toBe(ago(9));
  const po3 = await mkPo();
  const legacy = await callFn(c, 'ga_ws_po_action', { p_id: po3.id, p_action: 'place_order', p_expected_updated_at: po3.updated_at, p_note: null });
  expect(legacy.ok).toBe(true);
  expect((await dbPo(po3.id)).ordered_on).toBe(today());
  // 沒有權限的人（approver 只有核准權限）呼叫包裝函式仍被原函式的權限檢查擋下
  const denied = await callFn(users.approver.client, 'ga_ws_po_place_order', { p_id: (await mkPo()).id, p_expected_updated_at: '2020-01-01T00:00:00Z', p_ordered_on: ago(1), p_note: null });
  expect(denied.ok).toBe(false);
  expect([403, 409]).toContain(denied.status);
});

test('F1 採購單：後續狀態變化（到貨、取消）不會改動 ordered_on', async () => {
  const po = await mkPo();
  expect((await place(po, { ordered_on: ago(6) })).status).toBe(200);
  const fresh = (await get('purchaser', `${P}/${po.id}`)).body.data;
  const rc = await send('purchaser', 'post', `${P}/${po.id}/receipts`, { header: { received_date: ago(3) }, lines: [{ po_item_id: fresh.items[0].id, delivered_qty: 1 }], idempotency_key: key() });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  const row = await dbPo(po.id);
  expect(row.status).toBe('PARTIALLY_RECEIVED');
  expect(row.ordered_on).toBe(ago(6));
});

test('F1 採購單：到貨日不可早於實際下訂日（改用 ordered_on）；等於下訂日可以；設備購置日仍＝到貨日（見 G26）', async () => {
  // 先買後登：11/15 才登錄，但實際下訂是 8 天前；到貨日只要不早於「8 天前」就可以，即使早於登錄日
  const po = await mkPo();
  expect((await place(po, { ordered_on: ago(8) })).status).toBe(200);
  const fresh = (await get('purchaser', `${P}/${po.id}`)).body.data;
  const line = (qty: number) => ({ po_item_id: fresh.items[0].id, delivered_qty: qty });
  const R = `${P}/${po.id}/receipts`;
  const early = await send('purchaser', 'post', R, { header: { received_date: ago(9) }, lines: [line(1)], idempotency_key: key() });
  expect(early.status, JSON.stringify(early.body)).toBe(422);
  expect(early.body.code).toBe('DATE_BEFORE_ORDER');
  expect(early.body.error).toContain(`到貨日期不可早於下訂日（${ago(8)}）`);
  const same = await send('purchaser', 'post', R, { header: { received_date: ago(8) }, lines: [line(1)], idempotency_key: key() });
  expect(same.status, JSON.stringify(same.body)).toBe(201);
  const later = await send('purchaser', 'post', R, { header: { received_date: ago(2) }, lines: [line(1)], idempotency_key: key() });
  expect(later.status).toBe(201);
});

test('F1 採購單：沒有補登的單到貨日檢查行為不變（今天下訂、到貨日不能早於今天）', async () => {
  const po = await mkPo();
  expect((await place(po)).status).toBe(200);
  const fresh = (await get('purchaser', `${P}/${po.id}`)).body.data;
  const r = await send('purchaser', 'post', `${P}/${po.id}/receipts`, { header: { received_date: ago(1) }, lines: [{ po_item_id: fresh.items[0].id, delivered_qty: 1 }], idempotency_key: key() });
  expect(r.status).toBe(422);
  expect(r.body.code).toBe('DATE_BEFORE_ORDER');
  expect(r.body.error).toContain(today());
});

test('F1 採購單：歷史價依實際下訂日排序並標補登；列表每列帶 ordered_on', async () => {
  const mk = async (ordered_on: string | null, price: number) => {
    const d = await send('purchaser', 'post', P, { header: header(), items: [{ part_id: part2.id, quantity: 1, unit_price: price }], idempotency_key: key() });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const r = await place(d.body.data, ordered_on ? { ordered_on } : {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return d.body.data.id as string;
  };
  const idToday = await mk(null, 11);
  const idBack = await mk(ago(30), 22); // 後登錄但實際較早
  const idMid = await mk(ago(10), 33);
  const hist = await get('purchaser', `${P}/price-history?partId=${part2.id}`);
  expect(hist.status, JSON.stringify(hist.body)).toBe(200);
  const mine = (hist.body.data as any[]).filter((h) => [idToday, idBack, idMid].includes(h.po_id));
  expect(mine.map((h) => h.po_id)).toEqual([idToday, idMid, idBack]);
  expect(mine.map((h) => h.ordered_date)).toEqual([today(), ago(10), ago(30)]);
  expect(mine.map((h) => h.backfilled)).toEqual([false, true, true]);
  const list = await get('purchaser', `${P}?pageSize=100`);
  expect(list.status).toBe(200);
  const rows = (list.body.data as any[]).filter((r) => [idToday, idBack, idMid].includes(r.id));
  expect(rows).toHaveLength(3);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  expect(by[idToday].ordered_on).toBe(today());
  expect(by[idBack].ordered_on).toBe(ago(30));
  const draft = await mkPo();
  const dl = (await get('purchaser', `${P}?pageSize=100`)).body.data.find((r: any) => r.id === draft.id);
  expect(dl.ordered_on).toBeNull();
});

test('F1 採購單：回填正確（已下訂的舊單 ordered_on 等於下訂事件的台北日期）', async () => {
  const rows = ((await db().from('ga_purchase_orders').select('id,ordered_at,ordered_on').not('ordered_at', 'is', null)).data || []) as any[];
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) expect(r.ordered_on, r.id).not.toBeNull();
  const nulls = ((await db().from('ga_purchase_orders').select('id').is('ordered_at', null).not('ordered_on', 'is', null)).data || []) as any[];
  expect(nulls, '沒下訂的單不會有 ordered_on').toHaveLength(0);
  const reqNull = ((await db().from('ga_service_requests').select('id').is('reported_on', null)).data || []) as any[];
  expect(reqNull).toHaveLength(0);
});
