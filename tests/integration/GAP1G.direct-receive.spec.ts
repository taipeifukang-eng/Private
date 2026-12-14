import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, stores } from '../support/m7m8-fixtures';
import { taipeiToday } from '../support/m7m8-po-fixtures';
import {
  backdateConfirmation, cleanupGap1g, ensureTestDept, gap1gName, removeTestDept, seedGap1gLocation, seedGap1gPart, seedGap1gVendor, setupGap1gUsers, taipeiDate, TEST_DEPT_CODE,
  type Gap1gKey, type Gap1gUser,
} from '../support/gap1g-fixtures';
import { addWorkdays, calendarMissing, workdaysBetween, workdaysLeft, type WorkCalendar } from '../../lib/workspace/general-affairs/workdays-rules';
import { PENDING_CARD_GUARDS, STORE_SIDE_FORBIDDEN_KEYS } from '../../lib/workspace/general-affairs/po-delivery-rules';

// 第二批 G 組 整合測試（資料庫層，連 DEV）：採購單預設出貨對象＋品項覆蓋、驗入先建卡標待確認（暫掛庫存中）、待確認卡只能列印貼標籤（轉移、報廢、盤點、需求單出庫、交接、暫管全擋）、
// 每次到貨每個對象一筆待確認、店長（含代理店長）批次確認、督導與區經理不能確認、回報異常（暫停倒數、總務放行重算或退貨）、部門主管或收貨人確認、
// 超過 5 個工作天總務代確認（原因必填、留紀錄、門市端顯示）、閉店門市只由總務代確認、舊卡不追溯、店長端不含金額與廠商、請款提醒、工作天函式與前端鏡像逐項比對。
// 權限語意照正式區 has_permission：臨時角色 gap1g_*；帳號 email gap1g-test-*；資料用 GAP1G-<runId>- 標記，結束只清自己的（ga_dev_cleanup_gap1g）。
test.describe.configure({ mode: 'serial', retries: 1 });
test.setTimeout(240_000);

const KEYS: Gap1gKey[] = ['ga', 'viewer', 'store_a', 'store_b', 'store_noswitch', 'sup', 'area', 'dept_mgr', 'dept_recv', 'dept_none', 'cal'];
let users: Record<string, Gap1gUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let deptId = '';
let vendor: any;
let part: any;
let loc: any;
let seq = 0;
const db = () => adminDb() as any;
const key = () => crypto.randomUUID();
const fn = (who: Gap1gKey, name: string, args: Record<string, unknown> = {}) => callFn(users[who].client, name, args);
const okData = (r: any) => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
};
function expectErr(r: any, status: number, code?: string, part?: string) {
  expect(r.ok, JSON.stringify(r)).toBe(false);
  expect(r.status, JSON.stringify(r)).toBe(status);
  if (code) expect(r.code, JSON.stringify(r)).toBe(code);
  if (part) expect(r.error as string).toContain(part);
  expect(r.error as string).not.toMatch(/ERROR|SQLSTATE|violates|constraint/i);
}
const hdr = (over: Record<string, unknown> = {}) => ({ notes: gap1gName(`PO${(seq += 1)}`), vendor_id: vendor.id, receiving_location_id: loc.id, ...over });
const line = (qty: number, over: Record<string, unknown> = {}) => ({ part_id: part.id, item_name: part.name, quantity: qty, unit_price: 800, ...over });
async function mk(header: Record<string, unknown>, items: unknown[]) {
  const r = await fn('ga', 'ga_ws_po_create', { p_header: header, p_items: items, p_create_key: key() });
  return okData(r);
}
/** 開單 → 下訂（含稅總額 ≤ 5,000 免核准）。 */
async function ordered(header: Record<string, unknown>, items: unknown[]) {
  const po = await mk(header, items);
  const r = await fn('ga', 'ga_ws_po_action', { p_id: po.id, p_action: 'place_order', p_expected_updated_at: po.updated_at, p_note: null });
  return okData(r);
}
const itemOf = (po: any, no: number) => po.items.find((i: any) => i.line_no === no);
const recv = (po: any, lines: unknown[], date?: string) => fn('ga', 'ga_ws_po_receive', { p_po_id: po.id, p_header: date ? { received_date: date } : {}, p_lines: lines, p_key: key() });
const confirmsOf = async (poId: string) => ((await db().from('ga_po_delivery_confirmations').select('*').eq('po_id', poId).order('created_at').order('id')).data || []) as any[];
const cardsOf = async (poId: string) => ((await db().from('ga_equipment').select('*').eq('source_purchase_order_id', poId).is('deleted_at', null).order('asset_code')).data || []) as any[];
const events = async (poId: string, type: string) => ((await db().from('ga_purchase_order_events').select('*').eq('po_id', poId).eq('event_type', type).order('created_at')).data || []) as any[];
const list = async (who: Gap1gKey, status = 'OPEN', q?: string) => okData(await fn(who, 'ga_ws_po_confirm_list', { p_filters: { status, ...(q ? { q } : {}) } }));
const hasKeyDeep = (v: any, keys: readonly string[]): string | null => {
  if (Array.isArray(v)) { for (const x of v) { const r = hasKeyDeep(x, keys); if (r) return r; } return null; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (keys.includes(k)) return k; const r = hasKeyDeep(x, keys); if (r) return r; }
  return null;
};

// 與資料庫同一份年曆（DEV 目前已發布的年度與假日），讓前端鏡像與資料庫逐項比對。
async function loadCalendar(): Promise<WorkCalendar> {
  const imports = ((await db().from('organization_calendar_holiday_imports').select('id,calendar_year').eq('status', 'published')).data || []) as any[];
  const ids = imports.map((i) => i.id);
  const days: Record<string, any> = {};
  if (ids.length) for (const h of ((await db().from('organization_calendar_holidays').select('holiday_date,day_type,import_id').in('import_id', ids)).data || []) as any[]) days[h.holiday_date] = h.day_type;
  return { publishedYears: imports.map((i) => i.calendar_year), days };
}

test.beforeAll(async () => {
  await assertGaBaseline();
  st = await stores();
  await cleanupGap1g();
  deptId = await ensureTestDept();
  const s = await setupGap1gUsers(KEYS, { unitId: deptId });
  users = s.users;
  teardownUsers = s.teardown;
  vendor = await seedGap1gVendor('A');
  part = await seedGap1gPart('P1');
  loc = await seedGap1gLocation('L1');
});
test.afterAll(async () => {
  expect(await cleanupGap1g(), '清除 GAP1G 採購資料').toEqual([]);
  await removeTestDept();
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

let poMain: any; // 單頭預設指定門市 VW001、品項 2 覆蓋為總部部門
let receiptDate = taipeiDate();
let storeConfId = '';
let deptConfId = '';

test('採購單單頭預設出貨對象＋品項覆蓋：品項沿用單頭、覆蓋成部門；舊欄位 target_store_id 相容；總部倉庫的單維持原樣', async () => {
  poMain = await ordered(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [
    line(2, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' }),
    line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'DEPARTMENT', dest_unit_id: deptId }),
  ]);
  expect(poMain).toMatchObject({ dest_type: 'STORE', dest_store_id: st.VW001.id, status: 'ORDERED' });
  expect(poMain.dest_label).toBeTruthy();
  const i1 = itemOf(poMain, 1);
  const i2 = itemOf(poMain, 2);
  expect(i1).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', dest_type: null, effective_dest_type: 'STORE', target_store_id: st.VW001.id });
  expect(i2).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', dest_type: 'DEPARTMENT', dest_unit_id: deptId, effective_dest_type: 'DEPARTMENT', target_store_id: null });
  // 舊式：到貨直送＋指定門市（不帶 dest_type）→ 視為指定門市，欄位相容
  const legacy = await mk(hdr(), [line(1, { fulfil_mode: 'DIRECT_ASSET', target_store_id: st.VW002.id })]);
  expect(itemOf(legacy, 1)).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', target_store_id: st.VW002.id, dest_type: 'STORE', dest_store_id: st.VW002.id });
  // 預設是總部倉庫（單頭沒帶對象）：入總部庫存，沒有出貨對象
  const wh = await mk(hdr(), [line(1)]);
  expect(wh).toMatchObject({ dest_type: 'WAREHOUSE', dest_store_id: null, dest_unit_id: null });
  expect(itemOf(wh, 1)).toMatchObject({ fulfil_mode: 'STOCK', dest_type: null });
  // 單頭預設門市但品項明確入總部倉庫（覆蓋）
  const mixed = await mk(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(1, { dest_type: 'WAREHOUSE' }), line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  expect([itemOf(mixed, 1).fulfil_mode, itemOf(mixed, 2).fulfil_mode]).toEqual(['STOCK', 'DIRECT_ASSET']);
  // 沒有任何對象的直送被擋；單頭對象缺門市／部門被擋
  expectErr(await fn('ga', 'ga_ws_po_create', { p_header: hdr(), p_items: [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })], p_create_key: key() }), 400, 'TARGET_STORE_REQUIRED');
  expectErr(await fn('ga', 'ga_ws_po_create', { p_header: hdr({ dest_type: 'STORE' }), p_items: [line(1)], p_create_key: key() }), 400, 'TARGET_STORE_REQUIRED');
  expectErr(await fn('ga', 'ga_ws_po_create', { p_header: hdr({ dest_type: 'DEPARTMENT' }), p_items: [line(1)], p_create_key: key() }), 400, 'TARGET_UNIT_REQUIRED');
  expectErr(await fn('ga', 'ga_ws_po_create', { p_header: hdr({ dest_type: 'MOON' }), p_items: [line(1)], p_create_key: key() }), 400, 'DEST_INVALID');
});

test('登錄到貨預覽：直送門市與部門各一筆待確認、到期日＝到貨日次一工作天起算第 5 個工作天（與前端鏡像一致）', async () => {
  const cal = await loadCalendar();
  const lines = [{ po_item_id: itemOf(poMain, 1).id, delivered_qty: '2' }, { po_item_id: itemOf(poMain, 2).id, delivered_qty: '1' }];
  const pv = okData(await fn('ga', 'ga_ws_po_receive_preview', { p_po_id: poMain.id, p_received_date: receiptDate, p_lines: lines }));
  expect(pv.groups).toHaveLength(2);
  expect(pv.groups.map((g: any) => [g.dest_type, g.card_count]).sort()).toEqual([['DEPARTMENT', 1], ['STORE', 2]]);
  expect(pv.due_on).toBe(addWorkdays(cal, receiptDate, 5));
  expect(pv.calendar_missing).toBe(calendarMissing(cal, receiptDate, pv.due_on));
  // 沒有登錄到貨權限的人（只有檢視）不能預覽
  expectErr(await fn('viewer', 'ga_ws_po_receive_preview', { p_po_id: poMain.id, p_received_date: receiptDate, p_lines: lines }), 403);
});

test('登錄到貨（分兩次）：每次到貨每個對象一筆待確認；卡暫掛庫存中、標待確認、掛送往的門市或部門；總部倉庫的單不建待確認', async () => {
  const cal = await loadCalendar();
  const r1 = await recv(poMain, [{ po_item_id: itemOf(poMain, 1).id, delivered_qty: 1 }, { po_item_id: itemOf(poMain, 2).id, delivered_qty: 1 }], receiptDate);
  expect(r1.ok, JSON.stringify(r1)).toBe(true);
  expect(r1.cards_created).toBe(2);
  expect(r1.data.confirmations).toHaveLength(2);
  const r2 = await recv(r1.po, [{ po_item_id: itemOf(poMain, 1).id, delivered_qty: 1 }], receiptDate);
  expect(r2.ok, JSON.stringify(r2)).toBe(true);
  const cs = await confirmsOf(poMain.id);
  expect(cs).toHaveLength(3); // 第一次：門市一筆＋部門一筆；第二次：門市一筆
  for (const c of cs) {
    expect(c).toMatchObject({ status: 'PENDING', arrived_on: receiptDate });
    expect(c.due_on).toBe(addWorkdays(cal, receiptDate, 5));
  }
  const storeConfs = cs.filter((c) => c.dest_type === 'STORE');
  const deptConfs = cs.filter((c) => c.dest_type === 'DEPARTMENT');
  expect([storeConfs.length, deptConfs.length]).toEqual([2, 1]);
  expect(storeConfs.every((c) => c.dest_store_id === st.VW001.id && c.card_count === 1)).toBe(true);
  expect(deptConfs[0]).toMatchObject({ dest_unit_id: deptId, card_count: 1 });
  storeConfId = storeConfs[0].id;
  deptConfId = deptConfs[0].id;
  const cards = await cardsOf(poMain.id);
  expect(cards).toHaveLength(3);
  for (const c of cards) expect(c).toMatchObject({ status: 'IN_STOCK', inventory_location_id: null });
  expect(cards.filter((c) => c.store_id === st.VW001.id)).toHaveLength(2);
  expect(cards.filter((c) => c.use_department_id === deptId)).toHaveLength(1);
  for (const c of cards) {
    expect(c.confirm_id).toBeTruthy();
    expect(await db().rpc('ga_card_pending_confirm', { p_equipment_id: c.id }).then((x: any) => x.data)).toBe(true);
  }
  // 採購單詳情與進貨單回傳各批確認狀態
  expect((r2.po.confirmations || []).length).toBe(3);
  expect(r1.data.items[0].equipment[0]).toMatchObject({ status: 'IN_STOCK', confirm_status: 'PENDING' });
  // 總部倉庫的單：沒有待確認、卡掛倉庫、confirm_id 空
  const wh = await ordered(hdr(), [line(1)]);
  const rw = await recv(wh, [{ po_item_id: itemOf(wh, 1).id, delivered_qty: 1 }]);
  expect(rw.ok, JSON.stringify(rw)).toBe(true);
  expect(await confirmsOf(wh.id)).toHaveLength(0);
  expect(await cardsOf(wh.id)).toMatchObject([{ status: 'IN_STOCK', store_id: null, use_department_id: null, confirm_id: null }]);
  expect(rw.data.confirmations).toEqual([]);
});

test('待確認卡只能列印貼標籤：轉移、報廢被擋（友善訊息）；七張動作資料表的守衛觸發器逐一擋下（CARD_PENDING_CONFIRM）；已確認的舊卡不受影響', async () => {
  const cards = await cardsOf(poMain.id);
  const target = cards.find((c) => c.store_id === st.VW001.id)!;
  // 轉移（RPC）
  const tr = await fn('ga', 'ga_ws_transfer_create', { p_type: 'EQUIPMENT', p_asset_id: target.id, p_to_store_id: st.VW002.id, p_reason: '測試', p_note: null, p_to_kind: 'STORE', p_to_department_id: null, p_to_custodian_id: null, p_to_location_id: null });
  expectErr(tr, 409, 'CARD_PENDING_CONFIRM');
  expect(tr.error).toContain('確認收貨');
  // 報廢（RPC）：被擋的訊息講清楚
  const sc = await fn('ga', 'ga_ws_scrap_save', { p_id: null, p_payload: { equipment_id: target.id, reason: '測試報廢', disposal_method: 'DISCARD' }, p_expected_updated_at: null });
  expect(sc.ok, JSON.stringify(sc)).toBe(false);
  expect(JSON.stringify(sc)).toContain('確認收貨');
  // 需求單選卡出庫：待確認卡不在倉庫，選卡出庫查無（卡不在倉庫）；資料表守衛另測
  // 七張資料表：BEFORE INSERT 觸發器在欄位檢查之前就擋（只給設備卡 id，一定是 CARD_PENDING_CONFIRM）
  const rows: Record<string, Record<string, unknown>> = {
    ga_asset_transfers: { asset_type: 'EQUIPMENT', asset_id: target.id },
    ga_equipment_scrap_orders: { equipment_id: target.id },
    ga_card_issue_items: { equipment_id: target.id },
    ga_stocktake_items: { equipment_id: target.id },
    ga_handover_items: { equipment_id: target.id },
    ga_custody_handover_items: { equipment_id: target.id },
    ga_custody_holding_items: { equipment_id: target.id },
  };
  expect(Object.keys(rows).sort()).toEqual(PENDING_CARD_GUARDS.map((g) => g.table).sort());
  for (const [table, row] of Object.entries(rows)) {
    const r = await db().from(table).insert(row);
    expect(r.error, `${table} 應被守衛擋下`).toBeTruthy();
    expect(r.error.message, table).toContain('CARD_PENDING_CONFIRM');
    expect(r.error.message, table).toContain('確認收貨');
  }
  // 對照：不是待確認的卡，同一個插入不會被守衛擋（會因欄位或關聯而失敗，但不是 CARD_PENDING_CONFIRM）
  const old = await db().from('ga_equipment').insert({ store_id: st.VW001.id, part_id: part.id, name: gap1gName('OLD'), status: 'ACTIVE' }).select('*').single();
  expect(old.error, old.error?.message).toBeNull();
  expect(await db().rpc('ga_card_pending_confirm', { p_equipment_id: old.data.id }).then((x: any) => x.data)).toBe(false);
  const g = await db().from('ga_card_issue_items').insert({ equipment_id: old.data.id });
  expect(g.error?.message || '').not.toContain('CARD_PENDING_CONFIRM');
  // 設備卡本身：待確認期間不能直接改狀態或所在位置（編輯 API 與 SQL 都擋）；改備註不受影響
  for (const patch of [{ status: 'ACTIVE' }, { status: 'RETIRED' }, { store_id: st.VW002.id }]) {
    const up = await db().from('ga_equipment').update(patch).eq('id', target.id);
    expect(up.error?.message || '', JSON.stringify(patch)).toContain('CARD_PENDING_CONFIRM');
  }
  const noteUp = await db().from('ga_equipment').update({ location_detail: gap1gName('LOC') }).eq('id', target.id);
  expect(noteUp.error, noteUp.error?.message).toBeNull();
  // 友善訊息直接呼叫守衛函式（service_role）
  const a = await db().rpc('ga_assert_card_confirmed', { p_ids: [target.id], p_action: 'x' });
  expect(a.error?.message || '').toContain('CARD_PENDING_CONFIRM');
  // 店長交接單與盤點計畫建立時，待確認的卡不納入（不是拒絕整張單）
  const hand = await fn('ga', 'ga_ws_handover_create', { p_store_id: st.VW001.id, p_out_user_id: users.store_a.id, p_in_user_id: users.store_noswitch.id, p_note: null });
  expect(hand.ok, JSON.stringify(hand)).toBe(true);
  {
    const items = ((await db().from('ga_handover_items').select('equipment_id').eq('order_id', hand.data.id)).data || []) as any[];
    expect(items.map((x) => x.equipment_id)).not.toContain(target.id);
    await db().from('ga_handover_items').delete().eq('order_id', hand.data.id);
    await db().from('ga_handover_orders').delete().eq('id', hand.data.id);
  }
  await db().from('ga_asset_events').delete().eq('asset_id', old.data.id);
  await db().from('ga_equipment').delete().eq('id', old.data.id);
});

test('店長端：只看到自己門市的待確認、不含金額與廠商；別間門市、督導、區經理、無關的人看不到也不能確認；店長端各鍵都不含 unit_price 與廠商', async () => {
  const a = await list('store_a');
  const mine = a.rows.filter((r: any) => r.po_no === poMain.po_no);
  expect(mine.map((r: any) => r.dest_type).sort()).toEqual(['STORE', 'STORE']);
  expect(mine.every((r: any) => r.can_confirm === true && r.status === 'PENDING')).toBe(true);
  expect(mine[0].items[0]).toMatchObject({ item_name: part.name });
  expect(hasKeyDeep(a, STORE_SIDE_FORBIDDEN_KEYS)).toBeNull();
  expect(JSON.stringify(a)).not.toContain(vendor.name);
  expect(a.is_ga).toBe(false);
  for (const who of ['store_b', 'sup', 'area', 'dept_none'] as Gap1gKey[]) {
    const r = await list(who);
    expect(r.rows.filter((x: any) => x.po_no === poMain.po_no), who).toEqual([]);
  }
  // 督導、區經理、別間門市店長、無關的人按確認：被擋（整筆失敗，不是 403 整支）
  for (const who of ['sup', 'area', 'store_b', 'dept_none'] as Gap1gKey[]) {
    const r = okData(await fn(who, 'ga_ws_po_confirm', { p_ids: [storeConfId], p_note: null }));
    expect(r.confirmed, who).toBe(0);
    expect(r.results[0], who).toMatchObject({ ok: false, code: 'NOT_CONFIRMER' });
  }
  expectErr(await fn('sup', 'ga_ws_po_confirm_report', { p_id: storeConfId, p_text: '想回報' }), 403, 'NOT_CONFIRMER');
  expect((await confirmsOf(poMain.id)).every((c) => c.status === 'PENDING')).toBe(true);
  // 首頁待收貨：店長 2 筆；督導 0；總務沒有店長身分
  const home = okData(await fn('store_a', 'ga_ws_home_receive_count'));
  expect(home.store_receive.count).toBeGreaterThanOrEqual(2);
  expect(hasKeyDeep(home, STORE_SIDE_FORBIDDEN_KEYS)).toBeNull();
  expect(okData(await fn('sup', 'ga_ws_home_receive_count')).store_receive.count).toBe(0);
  expect(home.receive_proxy_due ?? null).toBeNull(); // 店長沒有總務的待辦
});

test('批次確認：逐筆各自成敗（別人的、已處理的略過）；確認後卡轉使用中、confirm_id 保留、留操作紀錄', async () => {
  const cs = (await confirmsOf(poMain.id)).filter((c) => c.dest_type === 'STORE');
  const [c1, c2] = cs;
  // 一次勾 兩筆門市＋一筆部門（店長不能確認部門）＋ 一個不存在的 id
  const ghost = crypto.randomUUID();
  const r = okData(await fn('store_a', 'ga_ws_po_confirm', { p_ids: [c1.id, c2.id, deptConfId, ghost, c1.id], p_note: '標籤已貼好' }));
  expect(r.confirmed).toBe(2);
  expect(r.failed).toBe(2);
  expect(r.results.filter((x: any) => !x.ok).map((x: any) => x.code).sort()).toEqual(['NOT_CONFIRMER', 'NOT_FOUND']);
  const after = await confirmsOf(poMain.id);
  for (const id of [c1.id, c2.id]) expect(after.find((c) => c.id === id)).toMatchObject({ status: 'CONFIRMED', confirmed_by: users.store_a.id, confirm_note: '標籤已貼好' });
  expect(after.find((c) => c.id === deptConfId)!.status).toBe('PENDING');
  const cards = await cardsOf(poMain.id);
  for (const c of cards.filter((x) => x.store_id === st.VW001.id)) expect(c).toMatchObject({ status: 'ACTIVE', confirm_id: expect.any(String) });
  expect(cards.find((x) => x.use_department_id === deptId)!.status).toBe('IN_STOCK');
  expect((await events(poMain.id, 'delivery_confirm')).length).toBe(2);
  // 重複確認同一筆：已處理過
  const again = okData(await fn('store_a', 'ga_ws_po_confirm', { p_ids: [c1.id], p_note: null }));
  expect(again.results[0]).toMatchObject({ ok: false, code: 'INVALID_STATE' });
  // 確認後卡不再被擋（轉移會進入後續驗證，不是 CARD_PENDING_CONFIRM）
  const tr = await fn('ga', 'ga_ws_transfer_create', { p_type: 'EQUIPMENT', p_asset_id: cards.find((x) => x.store_id === st.VW001.id)!.id, p_to_store_id: st.VW002.id, p_reason: '確認後轉移', p_note: null, p_to_kind: 'STORE', p_to_department_id: null, p_to_custodian_id: null, p_to_location_id: null });
  expect(tr.code).not.toBe('CARD_PENDING_CONFIRM');
  // 備註超過 200 字被擋、沒勾被擋
  expectErr(await fn('store_a', 'ga_ws_po_confirm', { p_ids: [c1.id], p_note: 'x'.repeat(201) }), 400, 'NOTE_TOO_LONG');
  expectErr(await fn('store_a', 'ga_ws_po_confirm', { p_ids: [], p_note: null }), 400, 'IDS_REQUIRED');
  await db().from('ga_asset_transfers').delete().eq('asset_id', cards.find((x) => x.store_id === st.VW001.id)!.id);
});

test('部門確認：部門主管、組織指定的收貨人可以確認；與部門無關的人、店長不行；沒有主管也沒有收貨人的部門只能總務代確認', async () => {
  const c = await confirmsOf(poMain.id);
  const dept = c.find((x) => x.dest_type === 'DEPARTMENT')!;
  // 清單：主管與收貨人看得到，無關的人看不到
  for (const who of ['dept_mgr', 'dept_recv'] as Gap1gKey[]) {
    const r = await list(who);
    expect(r.rows.some((x: any) => x.id === dept.id && x.can_confirm), who).toBe(true);
  }
  expect((await list('dept_none')).rows.some((x: any) => x.id === dept.id)).toBe(false);
  // 無關的人、店長按確認：被擋
  for (const who of ['dept_none', 'store_a'] as Gap1gKey[]) {
    const r = okData(await fn(who, 'ga_ws_po_confirm', { p_ids: [dept.id], p_note: null }));
    expect(r.results[0], who).toMatchObject({ ok: false, code: 'NOT_CONFIRMER' });
  }
  // 收貨人確認（主管路徑另用新批次驗）
  const ok = okData(await fn('dept_recv', 'ga_ws_po_confirm', { p_ids: [dept.id], p_note: '部門已收' }));
  expect(ok.confirmed).toBe(1);
  expect((await confirmsOf(poMain.id)).find((x) => x.id === dept.id)).toMatchObject({ status: 'CONFIRMED', confirmed_by: users.dept_recv.id });
  expect((await cardsOf(poMain.id)).find((x) => x.use_department_id === deptId)).toMatchObject({ status: 'ACTIVE', store_id: null });
  // 另一張部門單：主管確認
  const po = await ordered(hdr({ dest_type: 'DEPARTMENT', dest_unit_id: deptId }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  expect(po.dest_type).toBe('DEPARTMENT');
  okData(await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]));
  const dc = (await confirmsOf(po.id))[0];
  expect(okData(await fn('dept_mgr', 'ga_ws_po_confirm', { p_ids: [dc.id], p_note: null })).confirmed).toBe(1);
  // 部門確認人名單：主管＋收貨人
  const cf = okData(await fn('ga', 'ga_ws_po_dept_confirmers', { p_unit: deptId }));
  expect(cf.managers.map((m: any) => m.user_id)).toEqual([users.dept_mgr.id]);
  expect(cf.receivers.map((m: any) => m.user_id)).toEqual([users.dept_recv.id]);
  // 收貨人設定：總務可設、店長不行；設完名單更新
  expectErr(await fn('store_a', 'ga_ws_dept_receivers_set', { p_unit: deptId, p_user_ids: [users.dept_none.id] }), 403, 'PERMISSION_DENIED');
  const set = okData(await fn('ga', 'ga_ws_dept_receivers_set', { p_unit: deptId, p_user_ids: [users.dept_recv.id, users.dept_none.id] }));
  expect(set.receivers).toHaveLength(2);
  okData(await fn('ga', 'ga_ws_dept_receivers_set', { p_unit: deptId, p_user_ids: [users.dept_recv.id] }));
  // 沒有主管、沒有收貨人的部門：只能代確認
  const d2 = await db().from('organization_units').upsert({ code: `${TEST_DEPT_CODE}2`, name: 'GAP1G 無人部門', type: 'department', status: 'active', sort_order: 9999 }, { onConflict: 'code' }).select('id').single();
  const c0 = okData(await fn('ga', 'ga_ws_po_dept_confirmers', { p_unit: d2.data.id }));
  expect([c0.managers.length, c0.receivers.length]).toEqual([0, 0]);
  await db().from('organization_units').delete().eq('id', d2.data.id);
});

test('回報異常：說明必填；標異常保留、倒數暫停（不可代確認、不可確認）；總務放行重新倒數 5 個工作天；退貨說明必填', async () => {
  const cal = await loadCalendar();
  const po = await ordered(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(2, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  okData(await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]));
  okData(await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]));
  const cs = await confirmsOf(po.id);
  expect(cs).toHaveLength(2);
  const [c1, c2] = cs;
  expectErr(await fn('store_a', 'ga_ws_po_confirm_report', { p_id: c1.id, p_text: '   ' }), 400, 'REPORT_TEXT_REQUIRED');
  const rep = okData(await fn('store_a', 'ga_ws_po_confirm_report', { p_id: c1.id, p_text: '外箱破損，少 1 台' }));
  expect(rep).toMatchObject({ status: 'REPORTED', report_text: '外箱破損，少 1 台', remaining_days: null, proxy_due: false });
  // 卡仍保留（IN_STOCK）、不能確認、不能代確認（即使已過期）
  const dueBefore = (await confirmsOf(po.id)).find((x) => x.id === c1.id)!.due_on;
  await backdateConfirmation(c1.id, taipeiDate(-20), taipeiDate(-10));
  expect(okData(await fn('store_a', 'ga_ws_po_confirm', { p_ids: [c1.id], p_note: null })).results[0]).toMatchObject({ ok: false, code: 'REPORTED' });
  expect(okData(await fn('ga', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id], p_reason: '強行代確認' })).results[0]).toMatchObject({ ok: false, code: 'REPORTED' });
  expectErr(await fn('store_a', 'ga_ws_po_confirm_report', { p_id: c1.id, p_text: '再回報' }), 409, 'INVALID_STATE');
  expect((await cardsOf(po.id)).filter((c) => c.confirm_id === c1.id).every((c) => c.status === 'IN_STOCK')).toBe(true);
  // 總務清單：異常保留標示、可處理；店長不能放行；只有檢視權限的人不能放行
  const gl = await list('ga');
  expect(gl.rows.find((r: any) => r.id === c1.id)).toMatchObject({ status: 'REPORTED', can_release: true, can_proxy: false });
  expect(gl.summary.reported).toBeGreaterThanOrEqual(1);
  expectErr(await fn('store_a', 'ga_ws_po_confirm_release', { p_id: c1.id, p_action: 'RELEASE', p_note: null }), 403, 'PERMISSION_DENIED');
  expectErr(await fn('viewer', 'ga_ws_po_confirm_release', { p_id: c1.id, p_action: 'RELEASE', p_note: null }), 403, 'PERMISSION_DENIED');
  const homeGa = okData(await fn('ga', 'ga_ws_home_receive_count'));
  expect(homeGa.receive_reported.count).toBeGreaterThanOrEqual(1);
  // 放行：回到待確認，到期日從放行日重新算 5 個工作天
  expectErr(await fn('ga', 'ga_ws_po_confirm_release', { p_id: c1.id, p_action: 'MAYBE', p_note: null }), 400, 'ACTION_INVALID');
  const rel = okData(await fn('ga', 'ga_ws_po_confirm_release', { p_id: c1.id, p_action: 'RELEASE', p_note: '已與廠商補寄' }));
  expect(rel).toMatchObject({ status: 'PENDING', release_action: 'RELEASE', proxy_due: false });
  expect(rel.due_on).toBe(addWorkdays(cal, taipeiDate(), 5));
  expect(dueBefore).toBeTruthy();
  expect(okData(await fn('store_a', 'ga_ws_po_confirm', { p_ids: [c1.id], p_note: null })).confirmed).toBe(1);
  // 退貨：說明必填；退貨後這筆維持異常、不再列入待處理、卡仍不能用
  expectErr(await fn('ga', 'ga_ws_po_confirm_release', { p_id: c2.id, p_action: 'RETURN', p_note: '' }), 400, 'NOTE_REQUIRED');
  expectErr(await fn('ga', 'ga_ws_po_confirm_release', { p_id: c2.id, p_action: 'RELEASE', p_note: null }), 409, 'INVALID_STATE'); // 還不是異常
  okData(await fn('store_a', 'ga_ws_po_confirm_report', { p_id: c2.id, p_text: '整台壞掉' }));
  const ret = okData(await fn('ga', 'ga_ws_po_confirm_release', { p_id: c2.id, p_action: 'RETURN', p_note: '已通知廠商退貨' }));
  expect(ret).toMatchObject({ status: 'REPORTED', release_action: 'RETURN', status_label: '異常（退貨處理）' });
  expect((await list('ga', 'ALL')).rows.find((r: any) => r.id === c2.id)!.can_release).toBe(false);
  expect((await list('ga', 'OPEN')).rows.some((r: any) => r.id === c2.id)).toBe(false); // 退貨處理中不再列入待處理
  expect((await cardsOf(po.id)).filter((c) => c.confirm_id === c2.id).every((c) => c.status === 'IN_STOCK')).toBe(true);
  // 退貨處理後：這批卡不再算待確認，可以走報廢（不會卡死）；其他批（放行回待確認）不受影響
  const retCard = (await cardsOf(po.id)).find((c) => c.confirm_id === c2.id)!;
  expect(await db().rpc('ga_card_pending_confirm', { p_equipment_id: retCard.id }).then((x: any) => x.data)).toBe(false);
  expect((await db().rpc('ga_assert_card_confirmed', { p_ids: [retCard.id], p_action: 'x' })).error).toBeNull();
  const scr = await fn('ga', 'ga_ws_scrap_save', { p_id: null, p_payload: { equipment_id: retCard.id, reason: '廠商退貨後報廢', disposal_method: 'DISCARD' }, p_expected_updated_at: null });
  expect(scr.ok, JSON.stringify(scr)).toBe(true);
  expect((await events(po.id, 'delivery_report')).length).toBe(2);
  expect((await events(po.id, 'delivery_release')).length).toBe(2);
});

test('超過 5 個工作天由總務代確認：原因必填、未超過被擋、非總務被擋；寫操作紀錄；門市端顯示總務代確認；卡轉使用中', async () => {
  const cal = await loadCalendar();
  const po = await ordered(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(2, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  okData(await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]));
  okData(await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]));
  const [c1, c2] = await confirmsOf(po.id);
  // 未超過：被擋（到貨當天起算，今天還在期限內）
  expect(okData(await fn('ga', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id], p_reason: '想提早' })).results[0]).toMatchObject({ ok: false, code: 'NOT_DUE' });
  // 原因必填、非總務被擋、檢視者被擋
  expectErr(await fn('ga', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id], p_reason: '  ' }), 400, 'PROXY_REASON_REQUIRED');
  expectErr(await fn('store_a', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id], p_reason: '我要代確認' }), 403, 'PERMISSION_DENIED');
  expectErr(await fn('viewer', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id], p_reason: '我要代確認' }), 403, 'PERMISSION_DENIED');
  // 到期日當天結束前仍不可代確認（今天 = 到期日）；超過一天才可
  await backdateConfirmation(c1.id, taipeiDate(-10), taipeiDate());
  expect(okData(await fn('ga', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id], p_reason: '到期日當天' })).results[0]).toMatchObject({ ok: false, code: 'NOT_DUE' });
  await backdateConfirmation(c1.id, taipeiDate(-12), taipeiDate(-1));
  await backdateConfirmation(c2.id, taipeiDate(-12), taipeiDate(-1));
  const gl = await list('ga');
  expect(gl.rows.find((r: any) => r.id === c1.id)).toMatchObject({ status: 'PENDING', proxy_due: true, can_proxy: true, remaining_days: 0 });
  expect(gl.summary.proxy_due).toBeGreaterThanOrEqual(2);
  expect(okData(await fn('ga', 'ga_ws_home_receive_count')).receive_proxy_due.count).toBeGreaterThanOrEqual(2);
  const r = okData(await fn('ga', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id, c2.id], p_reason: '已電話向店長確認貨已到' }));
  expect(r.confirmed).toBe(2);
  const after = await confirmsOf(po.id);
  for (const c of after) expect(c).toMatchObject({ status: 'PROXY_CONFIRMED', proxy_by: users.ga.id, proxy_reason: '已電話向店長確認貨已到' });
  expect((await cardsOf(po.id)).every((c) => c.status === 'ACTIVE')).toBe(true);
  const ev = await events(po.id, 'delivery_proxy');
  expect(ev).toHaveLength(2);
  expect(ev[0]).toMatchObject({ actor_id: users.ga.id, note: '已電話向店長確認貨已到' });
  // 門市端看得到「總務代確認」與原因
  const done = okData(await fn('store_a', 'ga_ws_po_confirm_list', { p_filters: { status: 'DONE' } }));
  const mine = done.rows.find((x: any) => x.id === c1.id);
  expect(mine).toMatchObject({ status: 'PROXY_CONFIRMED', status_label: '總務代確認', proxy_reason: '已電話向店長確認貨已到' });
  // 已處理的不能再代確認
  expect(okData(await fn('ga', 'ga_ws_po_confirm_proxy', { p_ids: [c1.id], p_reason: '再來一次' })).results[0]).toMatchObject({ ok: false, code: 'INVALID_STATE' });
  expect(cal.days).toBeDefined();
});

test('閉店門市：待收貨不進店長待辦與清單，只有總務能看並代確認；設備卡維持庫存中（卡不能在閉店門市變使用中）', async () => {
  const code = `GP${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const s = await db().from('stores').insert({ store_code: code, store_name: gap1gName('閉店店'), is_active: true }).select('id').single();
  if (s.error) { test.skip(true, `無法建立測試門市：${s.error.message}`); return; }
  const storeId = s.data.id as string;
  try {
    await db().from('store_managers').insert({ user_id: users.store_b.id, store_id: storeId, role_type: 'store_manager', is_primary: false });
    const po = await ordered(hdr({ notes: gap1gName('CLOSED-PO'), dest_type: 'STORE', dest_store_id: storeId }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
    okData(await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]));
    const c = (await confirmsOf(po.id))[0];
    expect((await list('store_b')).rows.some((x: any) => x.id === c.id)).toBe(true);
    expect(okData(await fn('store_b', 'ga_ws_home_receive_count')).store_receive.count).toBeGreaterThanOrEqual(1);
    await db().from('stores').update({ is_active: false }).eq('id', storeId);
    expect((await list('store_b')).rows.some((x: any) => x.id === c.id)).toBe(false);
    expect(okData(await fn('store_b', 'ga_ws_home_receive_count')).store_receive.top.some((x: any) => x.id === c.id)).toBe(false);
    expect(okData(await fn('store_b', 'ga_ws_po_confirm', { p_ids: [c.id], p_note: null })).results[0]).toMatchObject({ ok: false, code: 'STORE_CLOSED' });
    expectErr(await fn('store_b', 'ga_ws_po_confirm_report', { p_id: c.id, p_text: '閉店後回報' }), 409, 'STORE_CLOSED');
    const g = (await list('ga')).rows.find((x: any) => x.id === c.id);
    expect(g).toMatchObject({ store_closed: true, can_confirm: false });
    await backdateConfirmation(c.id, taipeiDate(-12), taipeiDate(-1));
    const p = okData(await fn('ga', 'ga_ws_po_confirm_proxy', { p_ids: [c.id], p_reason: '門市已閉店，總務代確認' }));
    expect(p.confirmed).toBe(1);
    expect(p.results[0].cards).toBe(0); // 卡不會在閉店門市變使用中
    expect((await cardsOf(po.id))[0]).toMatchObject({ status: 'IN_STOCK', store_id: storeId });
    expect((await confirmsOf(po.id))[0].status).toBe('PROXY_CONFIRMED');
    await db().from('stores').update({ is_active: true }).eq('id', storeId);
  } finally {
    await db().from('store_managers').delete().eq('store_id', storeId);
    // 只清這一張閉店門市的採購單（標記更窄，不會動到其他測試用的品號與廠商）
    const cl = await db().rpc('ga_dev_cleanup_gap1g', { p_marker: gap1gName('CLOSED%') });
    expect(cl.error, cl.error?.message).toBeNull();
    await db().from('ga_asset_events').delete().eq('to_store_id', storeId);
    const del = await db().from('stores').delete().eq('id', storeId);
    expect(del.error, del.error?.message).toBeNull();
  }
});

test('舊卡不追溯：confirm_id 為空的卡一律視為已確認、不進待辦；待收貨清單與首頁只算新單', async () => {
  const old = await db().from('ga_equipment').insert({ store_id: st.VW001.id, part_id: part.id, name: gap1gName('OLDCARD'), status: 'ACTIVE' }).select('*').single();
  expect(old.error, old.error?.message).toBeNull();
  expect(old.data.confirm_id).toBeNull();
  expect(await db().rpc('ga_card_pending_confirm', { p_equipment_id: old.data.id }).then((x: any) => x.data)).toBe(false);
  const all = await list('store_a', 'ALL');
  expect(JSON.stringify(all)).not.toContain(old.data.id);
  await db().from('ga_asset_events').delete().eq('asset_id', old.data.id);
  await db().from('ga_equipment').delete().eq('id', old.data.id);
  // 遷移沒有替任何舊單補確認列：每筆確認列的到貨日都不早於遷移當天之前不存在的舊單（確認列一定對應到進貨單）
  const orphan = await db().from('ga_po_delivery_confirmations').select('id,receipt_id');
  expect(orphan.error).toBeNull();
  expect((orphan.data || []).every((c: any) => !!c.receipt_id)).toBe(true);
});

test('採購請款的使用單位預設：依品項實際出貨對象（單一門市帶門市、單一部門帶部門、混合多個對象不預設）', async () => {
  const dims = async (poId: string) => (await db().rpc('ga_p1c_line_dims', { p_src: 'PURCHASE', p_pr: crypto.randomUUID(), p_key: 'k1', p_store: null, p_expense_type: null, p_el: null, p_po: poId })).data as any;
  const poStore = await mk(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  expect(await dims(poStore.id)).toMatchObject({ usage_unit_type: 'STORE', usage_unit_id: st.VW001.id });
  const poDept = await mk(hdr({ dest_type: 'DEPARTMENT', dest_unit_id: deptId }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  expect(await dims(poDept.id)).toMatchObject({ usage_unit_type: 'DEPARTMENT', usage_unit_id: deptId });
  const mixed = await mk(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' }), line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'DEPARTMENT', dest_unit_id: deptId })]);
  const d = await dims(mixed.id);
  expect(d.usage_unit_type ?? null).toBeNull();
  const wh = await mk(hdr(), [line(1)]);
  expect((await dims(wh.id)).usage_unit_type ?? null).toBeNull();
  // 舊式（到貨直送＋指定門市）照舊帶門市
  const legacy = await mk(hdr(), [line(1, { fulfil_mode: 'DIRECT_ASSET', target_store_id: st.VW002.id })]);
  expect(await dims(legacy.id)).toMatchObject({ usage_unit_type: 'STORE', usage_unit_id: st.VW002.id });
});

test('請款提醒：請款單含門市尚未確認的採購時回報（只提醒、不擋）；確認後不再提醒；沒有請款檢視權限的人不能查', async () => {
  const po = await ordered(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  const rc = await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]);
  okData(rc);
  const receiptId = rc.data.id as string;
  // 直接寫一張請款草稿與一列採購明細（只為驗證提醒函式的查詢；不走請款 RPC，避免牽涉發票與額度規則）
  const pr = await db().from('ga_payment_requests').insert({ pr_no: `GAP1G-${crypto.randomBytes(3).toString('hex')}`, status: 'DRAFT', source: 'PURCHASE', amount_untaxed: 800, tax_amount: 40, amount_total: 840, vendor_id: vendor.id, vendor_name_snapshot: vendor.name, idempotency_key: key(), payload_hash: key() } as any).select('id').single();
  if (pr.error) { test.skip(true, `無法直接建立請款草稿：${pr.error.message}`); return; }
  try {
    const ln = await db().from('ga_payment_request_lines').insert({ pr_id: pr.data.id, line_no: 1, po_id: po.id, receipt_id: receiptId, claim_untaxed: 800, claim_tax: 40, claim_total: 840 } as any);
    if (ln.error) { test.skip(true, `無法直接建立請款明細：${ln.error.message}`); return; }
    const r1 = okData(await fn('ga', 'ga_pay_po_unconfirmed', { p_pr: pr.data.id }));
    expect(r1.count).toBe(1);
    expect(r1.items[0]).toMatchObject({ po_no: po.po_no, pending: 1 });
    expectErr(await fn('store_a', 'ga_pay_po_unconfirmed', { p_pr: pr.data.id }), 403, 'PERMISSION_DENIED');
    okData(await fn('store_a', 'ga_ws_po_confirm', { p_ids: [(await confirmsOf(po.id))[0].id], p_note: null }));
    expect(okData(await fn('ga', 'ga_pay_po_unconfirmed', { p_pr: pr.data.id })).count).toBe(0);
  } finally {
    await db().from('ga_payment_request_lines').delete().eq('pr_id', pr.data.id);
    await db().from('ga_payment_requests').delete().eq('id', pr.data.id);
  }
});

test('工作天函式與前端鏡像逐項比對（跨年、補班週六、假日遇週末、未匯入退回只扣週六日並回旗標、到貨日當天不算）', async () => {
  // 以 2099 年做控制：發布一份年曆（含連假、補班週六、週末的假日）；2098 沒有年曆
  const rows = [
    { holiday_date: '2099-01-01', day_type: 'national_holiday', name: '元旦' }, // 週四
    { holiday_date: '2099-01-02', day_type: 'substitute_holiday', name: '補假' }, // 週五
    { holiday_date: '2099-01-03', day_type: 'makeup_workday', name: '補班' }, // 週六補班：算上班
    { holiday_date: '2099-01-10', day_type: 'national_holiday', name: '假日遇週六' },
    { holiday_date: '2099-02-18', day_type: 'national_holiday', name: '平日假日' }, // 週三
    { holiday_date: '2099-12-31', day_type: 'national_holiday', name: '跨年前夕' }, // 週四
  ];
  // 走正式的匯入並發布函式（需要組織年曆維護權限，用臨時角色 gap1g_cal）
  const pub = await users.cal.client.rpc('organization_calendar_publish_holiday_import', { p_calendar_year: 2099, p_source_name: 'GAP1G 測試', p_source_url: 'https://example.test/gap1g', p_source_revision: 'gap1g', p_holidays: rows });
  expect(pub.error, pub.error?.message).toBeNull();
  const imp = pub.data as string;
  try {
    const cal = await loadCalendar();
    expect(cal.publishedYears).toContain(2099);
    const rpc = async (name: string, args: Record<string, unknown>) => (await db().rpc(name, args)).data;
    const cases: Array<[string, number]> = [['2098-12-28', 5], ['2099-01-05', 5], ['2099-01-08', 3], ['2099-02-12', 3], ['2099-12-28', 4], ['2099-12-30', 2], ['2099-06-04', 5], ['2099-01-01', 2]];
    for (const [from, n] of cases) {
      const d = await rpc('ga_add_workdays', { p_from: from, p_n: n });
      expect(d, `${from} + ${n}`).toBe(addWorkdays(cal, from, n));
    }
    for (const [a, b] of [['2099-01-01', '2099-01-12'], ['2099-02-15', '2099-02-20'], ['2099-12-28', '2100-01-05'], ['2098-12-29', '2099-01-06']] as const) {
      expect(await rpc('ga_workdays_between', { p_from: a, p_to: b }), `${a}~${b}`).toBe(workdaysBetween(cal, a, b));
    }
    expect(await rpc('ga_workdays_left', { p_today: '2099-02-17', p_due: '2099-02-20' })).toBe(workdaysLeft(cal, '2099-02-17', '2099-02-20'));
    expect(await rpc('ga_workdays_left', { p_today: '2099-02-21', p_due: '2099-02-20' })).toBe(0);
    for (const d of ['2099-01-01', '2099-01-02', '2099-01-03', '2099-01-04', '2099-01-10', '2099-02-18', '2099-12-31']) expect(await rpc('ga_is_workday', { p_d: d }), d).toBe(isWorkdayMirror(cal, d));
    // 補班週六算上班、平日假日不算、週六假日不影響週五
    expect(await rpc('ga_is_workday', { p_d: '2099-01-03' })).toBe(true);
    expect(await rpc('ga_is_workday', { p_d: '2099-02-18' })).toBe(false);
    // 2099 有年曆、2098 與 2100 沒有：跨到沒有年曆的年度回旗標；沒匯入就只扣週六日
    expect(await rpc('ga_calendar_missing', { p_from: '2099-03-01', p_to: '2099-03-10' })).toBe(false);
    expect(await rpc('ga_calendar_missing', { p_from: '2099-12-28', p_to: '2100-01-05' })).toBe(true);
    expect(await rpc('ga_calendar_missing', { p_from: '2098-12-28', p_to: '2099-01-05' })).toBe(true);
    expect(calendarMissing(cal, '2099-12-28', '2100-01-05')).toBe(true);
    expect(await rpc('ga_is_workday', { p_d: '2100-01-01' })).toBe(isWorkdayMirror(cal, '2100-01-01'));
    // 到貨日當天不算：週一到貨，第 1 個工作天是週二
    expect(await rpc('ga_add_workdays', { p_from: '2099-03-02', p_n: 1 })).toBe('2099-03-03');
    expect(await rpc('ga_add_workdays', { p_from: '2099-03-02', p_n: 0 })).toBe('2099-03-02');
  } finally {
    await db().from('organization_calendar_holidays').delete().eq('import_id', imp);
    await db().from('organization_calendar_holiday_imports').delete().eq('id', imp);
  }
});
function isWorkdayMirror(cal: WorkCalendar, d: string): boolean {
  const t = cal.days[d];
  if (t === 'makeup_workday') return true;
  if (t === 'national_holiday' || t === 'substitute_holiday') return false;
  const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
  return dow >= 1 && dow <= 5;
}

test('權限與入口：身分旗標（導覽入口）只有確認人為 true；總務清單只給採購評估檢視／管理；未登入全部拒絕；內部函式不開放給登入者', async () => {
  for (const [who, expected] of [['store_a', true], ['dept_mgr', true], ['dept_recv', true], ['store_noswitch', true], ['sup', false], ['area', false], ['dept_none', false], ['ga', false]] as Array<[Gap1gKey, boolean]>) {
    const r = await users[who].client.rpc('ga_ws_po_is_confirmer');
    expect(r.data, who).toBe(expected);
  }
  // 沒有任何權限的店長（沒勾入口開關）：資料庫函式只看身分，入口開關由 API 與導覽把關（見 GAP1G.direct-receive-api）
  expect((await list('store_noswitch')).rows).toBeDefined();
  // 內部函式（工作天、守衛、確認資料列）登入者不能直接呼叫
  const { anonClient } = await import('../support/m7m8-po-fixtures');
  for (const [name, args] of [['ga_card_pending_confirm', { p_equipment_id: crypto.randomUUID() }], ['ga_add_workdays', { p_from: '2026-01-01', p_n: 5 }], ['ga_po_confirm_json', { p_id: crypto.randomUUID() }], ['ga_po_can_confirm', { p_uid: users.ga.id, p_type: 'STORE', p_store: st.VW001.id, p_unit: null }]] as const) {
    const r = await users.ga.client.rpc(name, args as any);
    expect(r.error, `${name} 不應開放給登入者`).toBeTruthy();
  }
  // 未登入：全部拒絕
  const anon = anonClient();
  for (const [name, args] of [['ga_ws_po_confirm_list', { p_filters: {} }], ['ga_ws_po_confirm', { p_ids: [crypto.randomUUID()], p_note: null }], ['ga_ws_home_receive_count', {}]] as const) {
    const r = await anon.rpc(name, args as any);
    expect(r.error || r.data?.ok === false, `${name} 未登入應被拒`).toBeTruthy();
  }
  // 與部門無關、沒有採購權限的人看不到部門確認人名單
  expectErr(await fn('store_a', 'ga_ws_po_dept_confirmers', { p_unit: deptId }), 403, 'PERMISSION_DENIED');
  expectErr(await fn('store_a', 'ga_ws_po_units'), 403, 'PERMISSION_DENIED');
  expectErr(await fn('store_a', 'ga_ws_po_user_options', { p_q: 'GAP1G' }), 403, 'PERMISSION_DENIED');
  const ug = okData(await fn('ga', 'ga_ws_po_user_options', { p_q: 'GAP1G' }));
  expect(ug.length).toBeGreaterThan(0);
  expect(Object.keys(ug[0]).sort()).toEqual(['employee_code', 'job_title', 'name', 'user_id']);
  expect(taipeiToday()).toBeTruthy();
});

test('單頭改預設出貨對象：沿用單頭的品項同步改送新門市；品項沒有出貨對象時到貨回友善訊息（不是 500）', async () => {
  const draft = await mk(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' }), line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'STORE', dest_store_id: st.VW002.id })]);
  expect(itemOf(draft, 1)).toMatchObject({ target_store_id: st.VW001.id });
  // 只改單頭（不重送品項）：沿用單頭的品項跟著改，自己指定門市的品項不動
  const upd = await fn('ga', 'ga_ws_po_update', { p_id: draft.id, p_header: { dest_type: 'STORE', dest_store_id: st.VW002.id }, p_items: null, p_expected_updated_at: draft.updated_at });
  const after = okData(upd);
  expect(itemOf(after, 1)).toMatchObject({ target_store_id: st.VW002.id });
  expect(itemOf(after, 2)).toMatchObject({ target_store_id: st.VW002.id, dest_type: 'STORE' });
  const toWh = okData(await fn('ga', 'ga_ws_po_update', { p_id: draft.id, p_header: { dest_type: 'WAREHOUSE' }, p_items: null, p_expected_updated_at: after.updated_at }));
  expect(itemOf(toWh, 1).target_store_id).toBeNull();
  // 品項沒有出貨對象（資料被改成沒有對象）：到貨回 TARGET_STORE_REQUIRED（422），不建任何卡
  const po = await ordered(hdr({ dest_type: 'STORE', dest_store_id: st.VW001.id }), [line(1, { fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })]);
  await db().from('ga_purchase_order_items').update({ target_store_id: null }).eq('po_id', po.id);
  await db().from('ga_purchase_orders').update({ dest_type: 'WAREHOUSE', dest_store_id: null, dest_unit_id: null }).eq('id', po.id);
  expectErr(await recv(po, [{ po_item_id: itemOf(po, 1).id, delivered_qty: 1 }]), 422, 'TARGET_STORE_REQUIRED');
  expect(await cardsOf(po.id)).toHaveLength(0);
});
