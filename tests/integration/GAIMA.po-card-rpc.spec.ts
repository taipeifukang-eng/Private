import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, seedLocation, seedPartWithCategory, stores } from '../support/m7m8-fixtures';
import { clientForCredentials, setupPoUsers, seedVendor, type PoKey, type PoUser } from '../support/m7m8-po-fixtures';

// 商品主檔 A 線（資料庫層）：採購建卡接上品號與財產編號。
// 涵蓋（整併第二批改寫：入庫即建卡、無型號範本、無配發）：到貨直送門市建卡（同批共用流水＋子編碼、單件 11 碼、低價不編號、含稅取得金額與品項料件寫入、asset_code 規則不變、新建為 DRAFT）、
//   入庫建卡路徑（分次到貨的子編碼延續同一批；配發 API 固定 409 DISPATCH_RETIRED）、缺資產分類碼整筆回復（ASSET_CLASS_REQUIRED）、改判斷（原因必填、留事件、確認後鎖定）、選分類碼、安裝於（防循環、留事件）。
// 測試資料：名稱帶 [自動測試]M7M8 標記；品類用自己的 4 碼英文碼（GQAA／GQAB），結束一併清除；臨時角色代碼 gaima_prop_mgr 不與角色矩陣撞名。
test.describe.configure({ mode: 'serial' });

const KEYS: PoKey[] = ['purchaser', 'approver'];
let users: Record<string, PoUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let sid: Record<string, string> = {};
let vendor: any;
let loc: any;
let catOk: any; // 品類 GQAA：預設資產分類碼 71、耐用 3 年
let catNoClass: any; // 品類 GQAB：沒有預設資產分類碼
let partOk: any;
let partNoClass: any;
let mgr: { id: string; client: any } | null = null;
let seq = 0;
const key = () => crypto.randomUUID();
const db = () => adminDb();

/** 測試品類（GQAA／GQAB）：經由資料庫函式給過號就會被鎖住刪不掉，先清序號列（service_role）再刪品類。 */
async function purgeTestCategories() {
  const cats = (await db().from('ga_item_categories').select('id').in('code', ['GQAA', 'GQAB'])).data || [];
  if (!cats.length) return;
  await db().from('ga_item_part_seq').delete().in('item_category_id', cats.map((c: any) => c.id));
  await db().from('ga_card_no_seq').delete().in('item_category_id', cats.map((c: any) => c.id));
  const r = await db().from('ga_item_categories').delete().in('id', cats.map((c: any) => c.id));
  if (r.error) throw new Error(`清除測試品類失敗：${r.error.message}`);
}
const fn = (who: PoKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
const header = () => ({ notes: m7Name(`GQ${(seq += 1)}`), vendor_id: vendor.id, receiving_location_id: loc.id });

async function mk(its: unknown) {
  const r = await fn('purchaser', 'ga_ws_po_create', { p_header: header(), p_items: its, p_create_key: key() });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
}
const act = (who: PoKey, po: any, action: string) => fn(who, 'ga_ws_po_action', { p_id: po.id, p_action: action, p_expected_updated_at: po.updated_at, p_note: null });
/** 開單 → 送核准 → 核准 → 下訂（金額大，需要核准）。 */
async function ordered(its: unknown) {
  let po = await mk(its);
  let r = await act('purchaser', po, 'submit');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  po = r.data;
  r = await act('approver', po, 'approve');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  po = r.data;
  r = await act('purchaser', po, 'place_order');
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
}
const itemId = (po: any, line = 1) => po.items.find((i: any) => i.line_no === line).id as string;
const recv = (po: any, line = 1, qty?: number) =>
  fn('purchaser', 'ga_ws_po_receive', { p_po_id: po.id, p_header: {}, p_lines: [{ po_item_id: itemId(po, line), delivered_qty: qty ?? Number(po.items.find((i: any) => i.line_no === line).quantity) }], p_key: key() });
const equipOf = async (poId: string) => ((await db().from('ga_equipment').select('*').eq('source_purchase_order_id', poId).order('asset_code')).data || []) as any[];
const direct = (part: any, qty: number, price: number) => [{ part_id: part.id, quantity: qty, unit_price: price, fulfil_mode: 'DIRECT_ASSET', target_store_id: sid.VW001 }];
const subOf = (no: string) => no.slice(11);
const serialOf = (no: string) => no.slice(6, 11);

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  await purgeTestCategories();
  const made = await setupPoUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  const c1 = await db().from('ga_item_categories').insert({ mgmt_code: '01', code: 'GQAA', name: '[自動測試]M7M8 GQ 品類 A', default_asset_class_code: '71', default_useful_life_years: 3, label_spec: 'BIG' }).select('*').single();
  const c2 = await db().from('ga_item_categories').insert({ mgmt_code: '01', code: 'GQAB', name: '[自動測試]M7M8 GQ 品類 B（無分類碼）', default_asset_class_code: null, default_useful_life_years: 3, label_spec: 'BIG' }).select('*').single();
  expect(c1.error, JSON.stringify(c1.error)).toBeNull();
  expect(c2.error, JSON.stringify(c2.error)).toBeNull();
  catOk = c1.data;
  catNoClass = c2.data;
  partOk = await seedPartWithCategory(catOk.id, 'GQ-P1', { default_warranty_months: 12 });
  partNoClass = await seedPartWithCategory(catNoClass.id, 'GQ-P2', { default_warranty_months: 12 });
  loc = await seedLocation(null, 'GQ-W');
  vendor = await seedVendor('GQ-A');
  // 臨時角色：財產管理＋設備管理（角色代碼 gaima_ 開頭，不在角色矩陣內）
  const perms = await db().from('permissions').select('id,code').in('code', ['general_affairs.property.manage', 'general_affairs.equipment.manage']);
  expect(perms.data?.length).toBe(2);
  const email = `m7m8-test-gaima-mgr@example.test`;
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  await db().auth.admin.listUsers().then(async (l: any) => { const old = (l.data?.users || []).find((u: any) => u.email === email); if (old) await db().auth.admin.deleteUser(old.id); });
  await db().from('roles').delete().eq('code', 'gaima_prop_mgr');
  const created = await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: 'GAIMA 財產管理' } });
  expect(created.error, JSON.stringify(created.error)).toBeNull();
  const uid = created.data.user!.id;
  await db().from('profiles').update({ role: 'member' }).eq('id', uid);
  const role = await db().from('roles').insert({ code: 'gaima_prop_mgr', name: 'GAIMA 測試財產管理', description: 'GAIMA 測試臨時角色', is_active: true, is_system: false }).select('id').single();
  await db().from('role_permissions').insert((perms.data || []).map((p: any) => ({ role_id: role.data!.id, permission_id: p.id, is_allowed: true })));
  await db().from('user_roles').insert({ user_id: uid, role_id: role.data!.id, is_active: true });
  mgr = { id: uid, client: await clientForCredentials(email, password) };
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  if (mgr) {
    await db().from('user_roles').delete().eq('user_id', mgr.id);
    await db().from('roles').delete().eq('code', 'gaima_prop_mgr');
    await db().auth.admin.deleteUser(mgr.id);
  }
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
  await purgeTestCategories();
});

test('到貨直接建設備 3 台（含稅單價 31,500）：同批共用流水、子編碼 001 到 003、列管、寫入含稅取得金額與料件，資產編號規則不變', async () => {
  const po = await ordered(direct(partOk, 3, 30000));
  const r = await recv(po);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const eq = await equipOf(po.id);
  expect(eq).toHaveLength(3);
  const nos = eq.map((e) => e.property_no as string).sort();
  for (const no of nos) expect(no).toMatch(/^FKR871\d{5}\d{3}$/);
  expect(new Set(nos.map(serialOf)).size, '同批共用同一個流水碼').toBe(1);
  expect(nos.map(subOf)).toEqual(['001', '002', '003']);
  for (const e of eq) {
    expect(e.property_type).toBe('CONTROL');
    expect(e.asset_class_code).toBe('71');
    expect(Number(e.acquisition_amount_gross)).toBe(31500);
    expect(Number(e.acquisition_amount_net)).toBe(30000);
    expect(Number(e.useful_life_years)).toBe(3);
    expect(e.part_id).toBe(partOk.id);
    expect(e.registration_status).toBe('DRAFT');
    expect(e.asset_code, '資產編號沿用原規則：第二層分類碼 4 碼 + 日期 8 碼 + 流水 3 碼').toMatch(/^[A-Z0-9]{4}\d{8}\d{3}$/);
  }
  const ev = await db().from('ga_property_events').select('event_type,new_property_no').in('equipment_id', eq.map((e) => e.id));
  expect((ev.data || []).filter((x: any) => x.event_type === 'PROPERTY_NO_ISSUED')).toHaveLength(3);
});

test('單件、高價（含稅 105,000、耐用 3 年）列帳 11 碼；低價 1,000 不編財產編號但仍建卡', async () => {
  const po1 = await ordered(direct(partOk, 1, 100000));
  expect((await recv(po1)).ok).toBe(true);
  const [one] = await equipOf(po1.id);
  expect(one.property_type).toBe('LEDGER');
  expect(one.property_no).toMatch(/^FKR171\d{5}$/);
  expect(one.property_sub).toBeNull();
  const po2 = await mk(direct(partOk, 2, 1000));
  const placed = await act('purchaser', po2, 'place_order');
  expect(placed.ok, JSON.stringify(placed)).toBe(true);
  expect((await recv(placed.data)).ok).toBe(true);
  const eq = await equipOf(po2.id);
  expect(eq).toHaveLength(2);
  for (const e of eq) {
    expect(e.property_type).toBe('NONE');
    expect(e.property_no).toBeNull();
    expect(e.asset_code).toBeTruthy();
  }
  // 選分類碼：沒有財產編號且未確認可選；留 ASSET_CLASS_SET 事件（審查補強）
  const sc = await callFn(mgr!.client, 'ga_ws_equipment_set_asset_class', { p_equipment_id: eq[0].id, p_class: '61', p_expected_updated_at: null });
  expect(sc.ok, JSON.stringify(sc)).toBe(true);
  const scEv = (await db().from('ga_property_events').select('event_type,to_value,actor_name').eq('equipment_id', eq[0].id).eq('event_type', 'ASSET_CLASS_SET')).data || [];
  expect(scEv).toHaveLength(1);
  expect(scEv[0].to_value).toBe('61');
});

test('缺資產分類碼：整筆到貨回復，回 422 ASSET_CLASS_REQUIRED 與白話說明，沒有留下設備或驗入量', async () => {
  const po = await ordered(direct(partNoClass, 2, 30000));
  const r = await recv(po);
  expect(r.ok, JSON.stringify(r)).toBe(false);
  expect(r.status).toBe(422);
  expect(r.code).toBe('ASSET_CLASS_REQUIRED');
  expect(r.error).toContain('資產分類碼');
  expect(r.error).not.toMatch(/ERROR|SQLSTATE|violates/i);
  expect(await equipOf(po.id)).toHaveLength(0);
  const it = await db().from('ga_purchase_order_items').select('received_qty').eq('id', itemId(po)).single();
  expect(Number(it.data?.received_qty)).toBe(0);
  // 補上分類碼後同一張單可以重新到貨
  await db().from('ga_item_categories').update({ default_asset_class_code: '71' }).eq('id', catNoClass.id);
  const again = await recv(po);
  expect(again.ok, JSON.stringify(again)).toBe(true);
  const eq = await equipOf(po.id);
  expect(eq.map((e) => e.property_type)).toEqual(['CONTROL', 'CONTROL']);
  await db().from('ga_item_categories').update({ default_asset_class_code: null }).eq('id', catNoClass.id);
});

test('入庫建卡路徑：入庫 4 台（STOCK）分兩次到貨，卡掛倉庫 IN_STOCK，子編碼延續同一批（001、002，再 003、004）；配發 API 固定 DISPATCH_RETIRED', async () => {
  const po = await ordered([{ part_id: partOk.id, quantity: 4, unit_price: 30000, fulfil_mode: 'STOCK' }]);
  const r1 = await recv(po, 1, 2);
  expect(r1.ok, JSON.stringify(r1)).toBe(true);
  expect(r1.cards_created).toBe(2);
  const r2 = await recv(r1.po, 1, 2);
  expect(r2.ok, JSON.stringify(r2)).toBe(true);
  const eq = await equipOf(po.id);
  expect(eq).toHaveLength(4);
  for (const e of eq) expect(e).toMatchObject({ status: 'IN_STOCK', store_id: null, inventory_location_id: loc.id, part_id: partOk.id });
  const nos = eq.map((e) => e.property_no as string).sort();
  expect(new Set(nos.map(serialOf)).size, '分批到貨共用同一個流水碼').toBe(1);
  expect(nos.map(subOf)).toEqual(['001', '002', '003', '004']);
  // 配發已退場
  const d = await fn('purchaser', 'ga_ws_po_dispatch', { p_po_item_id: itemId(po), p_store_id: sid.VW001, p_quantity: 1, p_template_id: null, p_template_reason: null, p_source_location_id: null, p_serials: null, p_notes: null, p_key: key() });
  expect(d.ok).toBe(false);
  expect(d.status).toBe(409);
  expect(d.code).toBe('DISPATCH_RETIRED');
  expect(await equipOf(po.id)).toHaveLength(4);
});

test('改判斷成不編號：舊財產編號同交易作廢（不用勾重新產號）、清空編號；確認後擋下', async () => {
  const po = await ordered(direct(partOk, 2, 30000));
  expect((await recv(po)).ok).toBe(true);
  const [a, b] = await equipOf(po.id);
  expect(a.property_no).toBeTruthy();
  const m = mgr!.client;
  let r = await callFn(m, 'ga_ws_property_change_judgement', { p_equipment_id: a.id, p_new_type: 'NONE', p_reason: '複核後不需編號', p_regenerate: false, p_expected_updated_at: null });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.property_type).toBe('NONE');
  expect(r.data.property_no).toBeNull();
  const row = (await db().from('ga_equipment').select('property_no,property_serial,property_sub,property_batch_id').eq('id', a.id).single()).data as any;
  expect([row.property_no, row.property_serial, row.property_sub, row.property_batch_id]).toEqual([null, null, null, null]);
  const ev = (await db().from('ga_property_events').select('event_type,voided_property_no').eq('equipment_id', a.id)).data || [];
  expect(ev.find((x: any) => x.event_type === 'PROPERTY_NO_VOIDED')?.voided_property_no).toBe(a.property_no);
  expect(ev.find((x: any) => x.event_type === 'JUDGEMENT_CHANGED')).toBeTruthy();
  // 已是不編號又沒有編號：判斷沒有變
  r = await callFn(m, 'ga_ws_property_change_judgement', { p_equipment_id: a.id, p_new_type: 'NONE', p_reason: '再改一次', p_regenerate: false, p_expected_updated_at: null });
  expect(r.ok).toBe(false);
  // 確認後一律擋
  const conf = await callFn(m, 'ga_ws_registration_confirm', { p_ids: [b.id] });
  expect(conf.ok, JSON.stringify(conf)).toBe(true);
  r = await callFn(m, 'ga_ws_property_change_judgement', { p_equipment_id: b.id, p_new_type: 'NONE', p_reason: '確認後想改', p_regenerate: false, p_expected_updated_at: null });
  expect(r.ok).toBe(false);
  expect(r.code).toBe('CONFIRMED_LOCKED');
  const keep = (await db().from('ga_equipment').select('property_no').eq('id', b.id).single()).data as any;
  expect(keep.property_no).toBe(b.property_no);
});

test('改判斷：原因必填、預設不改號、留事件；勾重新產號則舊號作廢；確認後鎖定；選分類碼與安裝於', async () => {
  const po = await ordered(direct(partOk, 2, 30000));
  expect((await recv(po)).ok).toBe(true);
  const [a, b] = await equipOf(po.id);
  const m = mgr!.client;
  // 沒有原因 → 400
  let r = await callFn(m, 'ga_ws_property_change_judgement', { p_equipment_id: a.id, p_new_type: 'LEDGER', p_reason: ' ', p_regenerate: false, p_expected_updated_at: null });
  expect(r.ok).toBe(false);
  expect(r.status).toBe(400);
  // 沒有財產管理權限的採購人員不能改
  r = await fn('purchaser', 'ga_ws_property_change_judgement', { p_equipment_id: a.id, p_new_type: 'LEDGER', p_reason: '不該成功', p_regenerate: false, p_expected_updated_at: null });
  expect(r.ok).toBe(false);
  expect(r.status).toBe(403);
  // 只改類別，編號不變
  r = await callFn(m, 'ga_ws_property_change_judgement', { p_equipment_id: a.id, p_new_type: 'LEDGER', p_reason: '總務複核認定為列帳', p_regenerate: false, p_expected_updated_at: null });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.property_type).toBe('LEDGER');
  expect(r.data.property_no).toBe(a.property_no);
  // 重新產號：舊號作廢、新號是列帳 1 開頭的單件 11 碼
  r = await callFn(m, 'ga_ws_property_change_judgement', { p_equipment_id: b.id, p_new_type: 'LEDGER', p_reason: '改列帳並重新編號', p_regenerate: true, p_expected_updated_at: null });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.property_no).toMatch(/^FKR171\d{5}$/);
  expect(r.data.property_no).not.toBe(b.property_no);
  const ev = (await db().from('ga_property_events').select('event_type,voided_property_no,new_property_no,reason,actor_name').eq('equipment_id', b.id).order('created_at')).data || [];
  expect(ev.map((x: any) => x.event_type)).toEqual(expect.arrayContaining(['PROPERTY_NO_VOIDED', 'PROPERTY_NO_ISSUED', 'JUDGEMENT_CHANGED']));
  expect(ev.find((x: any) => x.event_type === 'PROPERTY_NO_VOIDED')?.voided_property_no).toBe(b.property_no);
  expect(ev.find((x: any) => x.event_type === 'JUDGEMENT_CHANGED')?.reason).toBe('改列帳並重新編號');
  // 選分類碼：已有財產編號不能直接改
  r = await callFn(m, 'ga_ws_equipment_set_asset_class', { p_equipment_id: a.id, p_class: '61', p_expected_updated_at: null });
  expect(r.ok).toBe(false);
  expect(r.code).toBe('PROPERTY_NO_ISSUED');
  // 安裝於：a 裝在 b 上；b 不能再裝回 a（循環）
  r = await callFn(m, 'ga_ws_equipment_install', { p_equipment_id: a.id, p_installed_in: b.id, p_note: '加購硬碟' });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  r = await callFn(m, 'ga_ws_equipment_install', { p_equipment_id: b.id, p_installed_in: a.id, p_note: null });
  expect(r.ok).toBe(false);
  expect(r.error).toContain('循環');
  const inst = (await db().from('ga_property_events').select('event_type').eq('equipment_id', a.id).eq('event_type', 'INSTALL_CHANGED')).data || [];
  expect(inst).toHaveLength(1);
  const keep = (await db().from('ga_equipment').select('property_no,installed_in_equipment_id').eq('id', a.id).single()).data as any;
  expect(keep.property_no, '換裝不改財產編號').toBe(a.property_no);
  expect(keep.installed_in_equipment_id).toBe(b.id);
  // 建檔確認後不能再改判斷
  const conf = await callFn(m, 'ga_ws_registration_confirm', { p_ids: [a.id] });
  expect(conf.ok, JSON.stringify(conf)).toBe(true);
  expect(conf.data.confirmed).toBe(1);
  r = await callFn(m, 'ga_ws_property_change_judgement', { p_equipment_id: a.id, p_new_type: 'CONTROL', p_reason: '確認後想改', p_regenerate: false, p_expected_updated_at: null });
  expect(r.ok).toBe(false);
  expect(r.status).toBe(409);
  expect(r.code).toBe('CONFIRMED_LOCKED');
});
