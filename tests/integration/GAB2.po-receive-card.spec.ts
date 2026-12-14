import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, seedItemCategory, seedLocation, seedLocationPart, seedPartWithCategory, stores } from '../support/m7m8-fixtures';
import { seedVendor, setupPoUsers, taipeiToday, type PoKey, type PoUser } from '../support/m7m8-po-fixtures';

// 第二批 G3：採購驗收入庫即建卡（資料庫層 ga_ws_po_receive）。
// 涵蓋：卡品項入庫建卡（IN_STOCK、掛倉庫、不入數量庫存、卡號＝品類碼＋日期＋流水）、到貨直送門市（ACTIVE、掛門市）、序號（可帶可空／直送要序號必填／筆數與重複）、
//      替代品建卡（卡品項改收替代品用替代品的品號；03/04/05 品項是否建卡永遠用「PO 原品項」含稅單價判斷）、財產編號同批判斷（同一採購品項共用流水，分批到貨與替代品延續同一批）、
//      同品號價差大時「數量」與「卡」並存（A 批單價 300 數量庫存、B 批單價 25,000 建卡並給財產編號）、整數量與 200 張上限、CARD_PART_NO_QTY、
//      卡號用完回白話 409 CARD_NO_LIMIT（補丁 117b）、入庫建卡的進貨不能作廢（RECEIPT_ASSET_CREATED）、DIRECT_NOT_CARD、配發固定 DISPATCH_RETIRED。
// 只在輪到整合測試的時段執行（DEV 共用資料庫）；資料帶 [自動測試]M7M8 標記，品類用自己的隨機 4 碼英文碼（cleanupM7M8 一併清除卡號流水），結束清除。
test.describe.configure({ mode: 'serial' });

const KEYS: PoKey[] = ['purchaser', 'approver'];
let users: Record<string, PoUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let sid: Record<string, string> = {};
let vendor: any;
let loc: any;
let cat01: any; // 01 品類：一律每件一卡、不要求序號、資產分類碼 71
let catSer: any; // 01 品類：要求序號
let cat03: any; // 03 品類（消耗品）：單價含稅達 20,000 才建卡、資產分類碼 71、耐用 3 年
let card1: any; // 01 品號 A
let card2: any; // 01 品號 B（替代品）
let serPart: any;
let n1: any; // 03 品號 A
let n2: any; // 03 品號 B（替代品）
let seq = 0;
const key = () => crypto.randomUUID();
const db = () => adminDb();
const fn = (who: PoKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
const header = () => ({ notes: m7Name(`GB${(seq += 1)}`), vendor_id: vendor.id, receiving_location_id: loc.id });
const today = () => { const d = taipeiToday(); return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`; };
async function mk(its: unknown) {
  const r = await fn('purchaser', 'ga_ws_po_create', { p_header: header(), p_items: its, p_create_key: key() });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
}
const act = (who: PoKey, po: any, action: string) => fn(who, 'ga_ws_po_action', { p_id: po.id, p_action: action, p_expected_updated_at: po.updated_at, p_note: null });
/** 開單 → 下訂（含稅總額 ≤ 5,000 免核准）。 */
async function ordered(its: unknown) {
  const r = await act('purchaser', await mk(its), 'place_order');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
}
/** 開單 → 送核准 → 核准 → 下訂（金額大，要另一位核准人）。 */
async function orderedBig(its: unknown) {
  let po = await mk(its);
  let r = await act('purchaser', po, 'submit');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  r = await act('approver', r.data, 'approve');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  r = await act('purchaser', r.data, 'place_order');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  po = r.data;
  return po;
}
const itemId = (po: any, line = 1) => po.items.find((i: any) => i.line_no === line).id as string;
const recv = (po: any, lines: unknown[], hdr: Record<string, unknown> = {}) => fn('purchaser', 'ga_ws_po_receive', { p_po_id: po.id, p_header: hdr, p_lines: lines, p_key: key() });
const cardsOf = async (poId: string) => ((await db().from('ga_equipment').select('*').eq('source_purchase_order_id', poId).is('deleted_at', null).order('asset_code')).data || []) as any[];
const balance = async (locationId: string, partId: string) => Number((await db().from('ga_inventory_balances').select('quantity_base').eq('location_id', locationId).eq('part_id', partId).maybeSingle()).data?.quantity_base ?? 0);
const subOf = (no: string) => no.slice(11);
const serialOf = (no: string) => no.slice(6, 11);
const line = (p: any, qty: number, price: number, extra: Record<string, unknown> = {}) => ({ part_id: p.id, quantity: qty, unit_price: price, ...extra });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  cat01 = await seedItemCategory('GB2-C1', { mgmt_code: '01', default_asset_class_code: '71', default_useful_life_years: 3, label_spec: 'SMALL' });
  catSer = await seedItemCategory('GB2-CS', { mgmt_code: '01', requires_serial_number: true, default_asset_class_code: '71', label_spec: 'SMALL' });
  cat03 = await seedItemCategory('GB2-C3', { mgmt_code: '03', default_asset_class_code: '71', default_useful_life_years: 3, label_spec: 'SMALL' });
  card1 = await seedPartWithCategory(cat01.id, 'GB2-卡A', { base_unit: '台', default_warranty_months: 12 });
  card2 = await seedPartWithCategory(cat01.id, 'GB2-卡B', { base_unit: '台' });
  serPart = await seedPartWithCategory(catSer.id, 'GB2-序號卡', { base_unit: '台' });
  n1 = await seedPartWithCategory(cat03.id, 'GB2-耗材A', { base_unit: '台' });
  n2 = await seedPartWithCategory(cat03.id, 'GB2-耗材B', { base_unit: '台' });
  loc = await seedLocation(null, 'GB2-倉');
  await seedLocationPart(loc.id, n1.id); // 03 品號可以設成位置的數量庫存料件；卡品號不行（CARD_PART_NO_QTY）
  await seedLocationPart(loc.id, n2.id);
  vendor = await seedVendor('GB2');
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

test('入庫建卡（STOCK、01 品類）：每件一張卡掛倉庫 IN_STOCK、不入數量庫存、卡號＝品類碼＋日期＋流水、保固與購價、來源連結、CARD_CREATED 事件', async () => {
  const po = await ordered([line(card1, 3, 800)]);
  const r = await recv(po, [{ po_item_id: itemId(po), delivered_qty: 3 }]);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.cards_created).toBe(3);
  expect(r.po.status).toBe('RECEIVED');
  const cards = await cardsOf(po.id);
  expect(cards).toHaveLength(3);
  const ri = ((await db().from('ga_purchase_receipt_items').select('id,inventory_transaction_id').eq('receipt_id', r.data.id)).data || []) as any[];
  for (const c of cards) {
    expect(c).toMatchObject({
      status: 'IN_STOCK', store_id: null, inventory_location_id: loc.id, part_id: card1.id, name: card1.name, brand: card1.brand, model: card1.model,
      has_warranty: true, warranty_start_date: today(), vendor_id: vendor.id, source_purchase_order_id: po.id, source_po_item_id: itemId(po), source_receipt_item_id: ri[0].id,
    });
    expect(Number(c.purchase_amount)).toBe(800);
    expect(c.asset_code).toMatch(new RegExp(`^${cat01.code}${taipeiToday()}\\d{3}$`));
  }
  expect(new Set(cards.map((c) => c.asset_code)).size).toBe(3);
  expect(ri[0].inventory_transaction_id, '卡品項不入數量庫存').toBeNull();
  expect(await balance(loc.id, card1.id)).toBe(0);
  const ev = ((await db().from('ga_asset_events').select('event_type').in('asset_id', cards.map((c) => c.id)).eq('event_type', 'CARD_CREATED')).data || []) as any[];
  expect(ev).toHaveLength(3);
  // 數量入庫對卡品號一律擋
  const post = await fn('purchaser', 'ga_ws_inv_post', { p_transaction_type: 'RECEIPT', p_location_id: loc.id, p_part_id: card1.id, p_quantity: 1, p_input_unit_type: 'BASE', p_reason: 'x', p_notes: null, p_idempotency_key: key() });
  expect(post.ok).toBe(false);
  expect(post.code).toBe('CARD_PART_NO_QTY');
});

test('到貨直送門市（DIRECT_ASSET）：卡直接掛門市、狀態使用中；非卡品項選直送被擋 DIRECT_NOT_CARD（建單與驗收兩層）；配發固定 DISPATCH_RETIRED', async () => {
  const po = await ordered([line(card1, 2, 900, { fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.ZT01 })]);
  const r = await recv(po, [{ po_item_id: itemId(po), delivered_qty: 2 }]);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const cards = await cardsOf(po.id);
  expect(cards).toHaveLength(2);
  for (const c of cards) expect(c).toMatchObject({ status: 'IN_STOCK', store_id: sid.ZT01, inventory_location_id: null, part_id: card1.id });
  // 建單：03 品號低單價（不建卡）選直送 → DIRECT_NOT_CARD；單價達門檻（含稅 ≥ 20,000）就可以直送
  const bad = await fn('purchaser', 'ga_ws_po_create', { p_header: header(), p_items: [line(n1, 1, 300, { fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.ZT01 })], p_create_key: key() });
  expect([bad.status, bad.code]).toEqual([422, 'DIRECT_NOT_CARD']);
  const okBig = await fn('purchaser', 'ga_ws_po_create', { p_header: header(), p_items: [line(n1, 1, 25000, { fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.ZT01 })], p_create_key: key() });
  expect(okBig.ok, JSON.stringify(okBig)).toBe(true);
  // 配發：固定 409 DISPATCH_RETIRED
  const d = await fn('purchaser', 'ga_ws_po_dispatch', { p_po_item_id: itemId(po), p_store_id: sid.VW001, p_quantity: 1, p_template_id: null, p_template_reason: null, p_source_location_id: null, p_serials: null, p_notes: null, p_key: key() });
  expect([d.ok, d.status, d.code]).toEqual([false, 409, 'DISPATCH_RETIRED']);
  expect(await cardsOf(po.id)).toHaveLength(2);
});

test('序號：可帶可空；筆數不可超過卡數；同品號重複擋；直送門市而且品類要序號必填，入倉庫可先不填', async () => {
  const po = await ordered([line(card1, 3, 800)]);
  const it = itemId(po);
  const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
  const err = async (lines: unknown[]) => recv(po, lines);
  const tooMany = await err([{ po_item_id: it, delivered_qty: 2, reason: '分批', serials: ['a', 'b', 'c'] }]);
  expect([tooMany.status, tooMany.code]).toEqual([400, 'TOO_MANY_SERIALS']);
  const bad = await err([{ po_item_id: it, delivered_qty: 2, reason: '分批', serials: 'abc' }]);
  expect([bad.status, bad.code]).toEqual([400, 'SERIALS_INVALID']);
  expect(await cardsOf(po.id)).toHaveLength(0);
  const r1 = await recv(po, [{ po_item_id: it, delivered_qty: 2, serials: [`SN-${tag}`, null] }]);
  expect(r1.ok, JSON.stringify(r1)).toBe(true);
  const c1 = await cardsOf(po.id);
  expect(c1.map((c) => c.serial_number).sort((a, b) => String(a).localeCompare(String(b)))).toEqual([`SN-${tag}`, null].sort((a, b) => String(a).localeCompare(String(b))));
  const dup = await recv(r1.po, [{ po_item_id: it, delivered_qty: 1, serials: [`sn-${tag}`] }]);
  expect([dup.status, dup.code]).toEqual([409, 'SERIAL_DUPLICATE']);
  expect(await cardsOf(po.id)).toHaveLength(2);
  expect(dup.error as string).not.toMatch(/ERROR|SQLSTATE|violates|constraint/i);
  // 要求序號的品類：直送門市沒給序號 -> SERIAL_REQUIRED（整筆回復）；給了就是使用中；入倉庫可以先不填
  const direct = await ordered([line(serPart, 1, 500, { fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.ZT01 })]);
  const noSer = await recv(direct, [{ po_item_id: itemId(direct), delivered_qty: 1 }]);
  expect([noSer.status, noSer.code]).toEqual([422, 'SERIAL_REQUIRED']);
  expect(await cardsOf(direct.id)).toHaveLength(0);
  const withSer = await recv(direct, [{ po_item_id: itemId(direct), delivered_qty: 1, serials: [`SER-${tag}`] }]);
  expect(withSer.ok, JSON.stringify(withSer)).toBe(true);
  expect((await cardsOf(direct.id))[0]).toMatchObject({ status: 'IN_STOCK' /* 第二批 G：直送卡先待門市確認 */, store_id: sid.ZT01, serial_number: `SER-${tag}` });
  const stock = await ordered([line(serPart, 1, 500)]);
  const stockR = await recv(stock, [{ po_item_id: itemId(stock), delivered_qty: 1 }]);
  expect(stockR.ok, JSON.stringify(stockR)).toBe(true);
  expect((await cardsOf(stock.id))[0]).toMatchObject({ status: 'IN_STOCK', serial_number: null });
});

test('替代品建卡：卡品項改收替代品（須變更原因）用替代品的品號建卡；03 品項是否建卡用 PO 原品項單價判斷（原品項貴，替代品便宜也建卡；原品項便宜，替代品貴也不建卡）', async () => {
  const po = await ordered([line(card1, 2, 800)]);
  const it = itemId(po);
  const noReason = await recv(po, [{ po_item_id: it, delivered_qty: 1, reason: '分批', received_part_id: card2.id }]);
  expect([noReason.status, noReason.code]).toEqual([400, 'CHANGE_REASON_REQUIRED']);
  const r = await recv(po, [{ po_item_id: it, delivered_qty: 2, received_part_id: card2.id, change_reason: '廠商缺貨改出替代型號' }]);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const cards = await cardsOf(po.id);
  expect(cards).toHaveLength(2);
  for (const c of cards) expect(c).toMatchObject({ part_id: card2.id, name: card2.name, brand: card2.brand, model: card2.model, status: 'IN_STOCK' });
  // 原品項貴（03、單價 25,000 含稅 26,250 達 20,000）：替代品（同品類）也建卡
  const big = await orderedBig([line(n1, 1, 25000)]);
  const rb = await recv(big, [{ po_item_id: itemId(big), delivered_qty: 1, received_part_id: n2.id, change_reason: '改出替代品' }]);
  expect(rb.ok, JSON.stringify(rb)).toBe(true);
  expect(rb.cards_created).toBe(1);
  expect((await cardsOf(big.id))[0]).toMatchObject({ part_id: n2.id, status: 'IN_STOCK' });
  // 原品項便宜（03、單價 300 未達門檻）：改收替代品只是數量入庫，不建卡
  const cheap = await ordered([line(n1, 2, 300)]);
  const b2 = await balance(loc.id, n2.id);
  const rc = await recv(cheap, [{ po_item_id: itemId(cheap), delivered_qty: 2, received_part_id: n2.id, change_reason: '改出替代品' }]);
  expect(rc.ok, JSON.stringify(rc)).toBe(true);
  expect(rc.cards_created).toBe(0);
  expect(await cardsOf(cheap.id)).toHaveLength(0);
  expect(await balance(loc.id, n2.id)).toBe(b2 + 2);
});

test('財產編號同批判斷：同一採購品項共用流水，分批到貨與替代品延續同一批（子編碼 001、002、003）；高價 03 品項建卡並給財產編號', async () => {
  const po = await orderedBig([line(n1, 3, 25000)]);
  const it = itemId(po);
  const r1 = await recv(po, [{ po_item_id: it, delivered_qty: 2 }]);
  expect(r1.ok, JSON.stringify(r1)).toBe(true);
  const r2 = await recv(r1.po, [{ po_item_id: it, delivered_qty: 1, received_part_id: n2.id, change_reason: '最後一台改出替代品' }]);
  expect(r2.ok, JSON.stringify(r2)).toBe(true);
  const cards = await cardsOf(po.id);
  expect(cards).toHaveLength(3);
  const nos = cards.map((c) => c.property_no as string).sort();
  for (const no of nos) expect(no).toMatch(/^FKR871\d{5}\d{3}$/);
  expect(new Set(nos.map(serialOf)).size, '分批與替代品共用同一個流水碼').toBe(1);
  expect(nos.map(subOf)).toEqual(['001', '002', '003']);
  for (const c of cards) {
    expect(c.property_type).toBe('CONTROL');
    expect(c.asset_class_code).toBe('71');
    expect(Number(c.acquisition_amount_gross)).toBe(26250);
    expect(Number(c.acquisition_amount_net)).toBe(25000);
  }
  expect(cards.filter((c) => c.part_id === n2.id)).toHaveLength(1);
  // 不同採購品項是不同批：另一張單的卡是另一個流水碼
  const po2 = await orderedBig([line(n1, 1, 25000)]);
  expect((await recv(po2, [{ po_item_id: itemId(po2), delivered_qty: 1 }])).ok).toBe(true);
  const [other] = await cardsOf(po2.id);
  expect(serialOf(other.property_no)).not.toBe(serialOf(nos[0]));
  expect(other.property_no, '單件財產編號 11 碼').toMatch(/^FKR871\d{5}$/);
});

test('同品號價差大：A 批單價 300 數量庫存、B 批單價 25,000 建卡並給財產編號，兩者並存；數量庫存與卡互不影響', async () => {
  const a = await ordered([line(n1, 10, 300)]);
  const base = await balance(loc.id, n1.id);
  const ra = await recv(a, [{ po_item_id: itemId(a), delivered_qty: 10 }]);
  expect(ra.ok, JSON.stringify(ra)).toBe(true);
  expect(ra.cards_created).toBe(0);
  expect(await cardsOf(a.id)).toHaveLength(0);
  expect(await balance(loc.id, n1.id)).toBe(base + 10);
  const b = await orderedBig([line(n1, 2, 25000)]);
  const rb = await recv(b, [{ po_item_id: itemId(b), delivered_qty: 2 }]);
  expect(rb.ok, JSON.stringify(rb)).toBe(true);
  expect(rb.cards_created).toBe(2);
  const cards = await cardsOf(b.id);
  expect(cards).toHaveLength(2);
  for (const c of cards) expect(c).toMatchObject({ status: 'IN_STOCK', part_id: n1.id, property_type: 'CONTROL' });
  expect(cards.every((c) => !!c.property_no)).toBe(true);
  expect(await balance(loc.id, n1.id), 'B 批建卡不增加數量庫存').toBe(base + 10);
});

test('整數量與張數上限：非整數數量擋 ASSET_QUANTITY_INTEGER；單次超過 200 張擋 ASSET_QUANTITY_LIMIT，分次 200 張可以', async () => {
  const frac = await ordered([line(card1, 3, 100, { unit: '台' })]);
  const f = await recv(frac, [{ po_item_id: itemId(frac), delivered_qty: 1.5, reason: '分批' }]);
  expect([f.status, f.code]).toEqual([422, 'ASSET_QUANTITY_INTEGER']);
  expect(await cardsOf(frac.id)).toHaveLength(0);
  // 用自己專屬的品類跑 200 張（自己的卡號流水）
  const big = await seedItemCategory('GB2-BIG', { mgmt_code: '01', default_asset_class_code: '71', label_spec: 'SMALL' });
  const bigPart = await seedPartWithCategory(big.id, 'GB2-大量', { base_unit: '台' });
  const po = await ordered([line(bigPart, 201, 1)]);
  const over = await recv(po, [{ po_item_id: itemId(po), delivered_qty: 201 }]);
  expect([over.status, over.code]).toEqual([422, 'ASSET_QUANTITY_LIMIT']);
  expect(await cardsOf(po.id)).toHaveLength(0);
  const ok = await recv(po, [{ po_item_id: itemId(po), delivered_qty: 200, reason: '分次到貨' }]);
  expect(ok.ok, JSON.stringify(ok)).toBe(true);
  expect(ok.cards_created).toBe(200);
  expect((await cardsOf(po.id)).length).toBe(200);
});

test('卡號用完：同品類同一天流水到 999 後再建卡，回白話 409 CARD_NO_LIMIT（不是 500），整筆回復、沒有留下進貨與卡', async () => {
  const lim = await seedItemCategory('GB2-LIM', { mgmt_code: '01', default_asset_class_code: '71', label_spec: 'SMALL' });
  const limPart = await seedPartWithCategory(lim.id, 'GB2-限額', { base_unit: '台' });
  const seed = await db().from('ga_card_no_seq').insert({ item_category_id: lim.id, acquired_on: today(), last_value: 999 });
  expect(seed.error, JSON.stringify(seed.error)).toBeNull();
  const po = await ordered([line(limPart, 1, 100)]);
  const r = await recv(po, [{ po_item_id: itemId(po), delivered_qty: 1 }]);
  expect(r.ok).toBe(false);
  expect(r.status).toBe(409);
  expect(r.code).toBe('CARD_NO_LIMIT');
  expect(r.error as string).toContain('999');
  expect(r.error as string).not.toMatch(/ERROR|SQLSTATE|violates|constraint|UNKNOWN/i);
  expect(await cardsOf(po.id)).toHaveLength(0);
  const rc = await db().from('ga_purchase_receipts').select('id', { count: 'exact', head: true }).eq('po_id', po.id);
  expect(rc.count).toBe(0);
  // 清掉流水用完的標記後同一張單就可以重新驗收（卡號從 001 起）
  const del = await db().from('ga_card_no_seq').delete().eq('item_category_id', lim.id);
  expect(del.error, JSON.stringify(del.error)).toBeNull();
  const r2 = await recv(po, [{ po_item_id: itemId(po), delivered_qty: 1 }]);
  expect(r2.ok, JSON.stringify(r2)).toBe(true);
  expect((await cardsOf(po.id))[0].asset_code).toMatch(new RegExp(`^${lim.code}${taipeiToday()}001$`));
});

test('入庫建卡的進貨不能作廢（RECEIPT_ASSET_CREATED）；只有數量入庫的進貨仍可作廢並沖回', async () => {
  const po = await ordered([line(card1, 2, 300)]);
  const r = await recv(po, [{ po_item_id: itemId(po), delivered_qty: 2 }]);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const rcp = (await db().from('ga_purchase_receipts').select('id,updated_at').eq('id', r.data.id).single()).data as any;
  const v = await fn('purchaser', 'ga_ws_po_receipt_void', { p_po_id: po.id, p_receipt_id: rcp.id, p_reason: '想作廢', p_key: key(), p_expected_updated_at: rcp.updated_at });
  expect([v.ok, v.status, v.code]).toEqual([false, 409, 'RECEIPT_ASSET_CREATED']);
  expect((await db().from('ga_purchase_receipts').select('voided_at').eq('id', rcp.id).single()).data?.voided_at).toBeNull();
  expect(await cardsOf(po.id)).toHaveLength(2);
  // 數量入庫（03 低單價）：可以作廢
  const q = await ordered([line(n2, 2, 300)]);
  const base = await balance(loc.id, n2.id);
  const rq = await recv(q, [{ po_item_id: itemId(q), delivered_qty: 2 }]);
  expect(rq.ok, JSON.stringify(rq)).toBe(true);
  const rcq = (await db().from('ga_purchase_receipts').select('id,updated_at').eq('id', rq.data.id).single()).data as any;
  const vq = await fn('purchaser', 'ga_ws_po_receipt_void', { p_po_id: q.id, p_receipt_id: rcq.id, p_reason: '登錯', p_key: key(), p_expected_updated_at: rcq.updated_at });
  expect(vq.ok, JSON.stringify(vq)).toBe(true);
  expect(await balance(loc.id, n2.id)).toBe(base);
});
