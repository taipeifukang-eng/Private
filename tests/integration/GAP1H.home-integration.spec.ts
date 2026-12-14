import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, stores } from '../support/m7m8-fixtures';
import { clientForCredentials } from '../support/m7m8-po-fixtures';
import { cleanupDataE, dayOffset, seedDueEquipment, seedDuePart, seedDueVendor } from '../support/gap1e-fixtures';
import { cleanupDataF, seedGap1fVendor, seedGap1fWo } from '../support/gap1f-fixtures';
import {
  backdateConfirmation, cleanupGap1g, ensureTestDept, gap1gName, removeTestDept, seedGap1gLocation, seedGap1gPart, seedGap1gVendor, setupGap1gUsers, taipeiDate, type Gap1gUser,
} from '../support/gap1g-fixtures';

// 第二批首頁整合（補丁 147）：E→F→G 三組段落一次疊加到 ga_hm_counts／ga_ws_home_summary／ga_ws_home_badges。DEV 專用，直接呼叫資料庫函式。
// 驗：(1) 新鍵只對有權限者出現；(2) 數字與資料一致；(3) 合約格在沒人標處理狀態時與舊 contract_due 等價，標完成後才不同；
// (4) 既有鍵（待請款段、門市退回工單、採購單等）不因新增資料以外的原因改變；(5) 首頁清單各項加總＝合計＝徽章合計；(6) F、G 的 top 不含金額與廠商。
// 臨時角色 gap1h_*、帳號 gap1h-test-*；資料沿用各組的標記（GAP1E-／GAP1F-／GAP1G-），只清自己的。
test.describe.configure({ mode: 'serial', retries: 1 });
test.setTimeout(300_000);

const EMAIL_PREFIX = 'gap1h-test-';
const ROLE_PREFIX = 'gap1h_';
const G = (c: string) => `general_affairs.${c}`;
const SW = G('service_center.access');
const PERSONAS = {
  /** 總務：到期提醒＋工單金額＋請款管理（待轉請款）＋採購評估。 */
  ga: [SW, G('equipment.view'), G('equipment.manage'), G('vendor.view'), G('vendor.manage'), G('due_board.view'), G('due_board.manage'), G('work_order.manage'), G('work_order.update'), G('work_order.view_all'),
    G('work_order_cost.view'), G('work_order_cost.manage'), G('purchase_payment.view'), G('purchase_payment.manage'), G('request.view_all')],
  /** 只有廠商查看（沒有到期提醒權限）：舊的合約格要保留。 */
  vend: [SW, G('vendor.view')],
  /** 只有工單更新：看得到逾期，看不到金額類兩項。 */
  wou: [SW, G('work_order.update'), G('work_order.view_all'), G('request.view_all')],
  /** 看得到到期提醒與金額，但沒有請款管理：沒有待轉請款。 */
  costv: [SW, G('equipment.view'), G('due_board.view'), G('work_order_cost.view'), G('work_order_cost.manage'), G('work_order.view_all')],
  /** 店長（ZT01）：只有門市身分。 */
  store: [SW, G('request.view_own_store'), G('work_order.view_own_store')],
} as const;
type PKey = keyof typeof PERSONAS;
type P = { key: PKey; id: string; client: any };
const personas: Record<string, P> = {};
let gUsers: Record<string, Gap1gUser> = {};
let gTeardown: () => Promise<string[]> = async () => [];
let deptId = '';
const db = () => adminDb() as any;
const must = <T>(r: { data: T; error: { message: string } | null }, what: string): T => { if (r.error) throw new Error(`${what} 失敗：${r.error.message}`); return r.data; };
const okData = (r: any) => { expect(r.ok, JSON.stringify(r)).toBe(true); return r.data as any; };

async function removePersonas(): Promise<string[]> {
  const log: string[] = [];
  const { data: profs } = await db().from('profiles').select('id,email').like('email', `${EMAIL_PREFIX}%@example.test`);
  for (const p of profs || []) {
    await db().from('store_managers').delete().eq('user_id', p.id);
    await db().from('user_roles').delete().eq('user_id', p.id);
    const r = await db().auth.admin.deleteUser(p.id);
    if (r.error) log.push(`刪除帳號 ${p.email}：${r.error.message}`);
  }
  const roles = await db().from('roles').select('id').like('code', `${ROLE_PREFIX}%`);
  for (const r of roles.data || []) {
    await db().from('role_permissions').delete().eq('role_id', r.id);
    const d = await db().from('roles').delete().eq('id', r.id);
    if (d.error) log.push(`刪除角色：${d.error.message}`);
  }
  return log;
}
async function mkPersona(key: PKey, storeCode?: string): Promise<P> {
  const perms = [...PERSONAS[key]];
  const rows = must(await db().from('permissions').select('id,code').in('code', perms), `權限碼 ${key}`) as { id: string; code: string }[];
  const missing = perms.filter((c) => !rows.some((r) => r.code === c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);
  const email = `${EMAIL_PREFIX}${key}@example.test`;
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  const created = await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `GAP1H ${key}` } });
  if (created.error) throw new Error(`建立帳號 ${key}：${created.error.message}`);
  const uid = created.data.user.id as string;
  must(await db().from('profiles').update({ role: 'member', job_title: '測試', department: null, full_name: `GAP1H ${key}` }).eq('id', uid), `profile ${key}`);
  const role = must(await db().from('roles').insert({ code: `${ROLE_PREFIX}${key}`, name: `GAP1H 測試 ${key}`, description: '首頁整合測試臨時角色', is_active: true, is_system: false }).select('id').single(), `角色 ${key}`) as { id: string };
  must(await db().from('role_permissions').insert(rows.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
  must(await db().from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
  if (storeCode) {
    const st = await stores();
    must(await db().from('store_managers').insert({ user_id: uid, store_id: st[storeCode].id, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  return { key, id: uid, client: await clientForCredentials(email, password) };
}

// ga_hm_counts 不對外開放 RPC（只由首頁摘要與徽章函式呼叫），計數一律從徽章函式的 items（＝ga_hm_counts 扣掉 po_menu）與採購單選單徽章取得。
const counts = async (c: any) => {
  const b = okData(await callFn(c.client ?? c, 'ga_ws_home_badges', {}));
  return { ...(b.items as Record<string, number>), ...(b.menu?.purchase_orders !== undefined ? { po_menu: b.menu.purchase_orders as number } : {}) } as Record<string, number>;
};
const summary = async (c: any) => okData(await callFn(c.client ?? c, 'ga_ws_home_summary', {}));
const badges = async (c: any) => okData(await callFn(c.client ?? c, 'ga_ws_home_badges', {}));
const item = (s: any, key: string) => (s.items as any[]).find((i) => i.key === key);
/** 首頁清單各項加總＝合計＝徽章合計；清單鍵＝計數鍵（扣掉採購單聯集 po_menu 與被取代的舊合約格）。 */
async function invariant(c: any, who: string) {
  const k = await counts(c);
  const s = await summary(c);
  const b = await badges(c);
  const replaced = 'due_contract' in k;
  const expectKeys = Object.keys(k).filter((x) => x !== 'po_menu' && !(replaced && x === 'contract_due')).sort();
  expect((s.items as any[]).map((i) => i.key).sort(), `${who} 清單鍵`).toEqual(expectKeys);
  for (const it of s.items as any[]) expect(it.count, `${who} ${it.key} 數字`).toBe(k[it.key]);
  const sum = (s.items as any[]).reduce((a, i) => a + i.count, 0);
  expect(s.total, `${who} 合計`).toBe(sum);
  expect(b.total, `${who} 徽章合計`).toBe(sum);
  return { k, s, b };
}
const NEW = ['due_contract', 'due_warranty', 'due_life', 'wo_overdue', 'wo_cost_missing', 'wo_pay_pending', 'store_receive', 'receive_proxy_due', 'receive_reported'];
const OLD_KEYS = ['request_intake', 'bill_overdue', 'contract_due', 'transfer_overdue', 'store_wait', 'po_pending', 'po_overdue', 'po_menu', 'pay_unclaimed', 'pay_submitted', 'pay_stale_draft', 'wo_store_rejected', 'onboarding_review'];
const MONEY_OR_VENDOR = /amount|price|total_amount|vendor|NT\$|tax/i;

test.beforeAll(async () => {
  await assertGaBaseline();
  // 先清資料（工單、費用、事件會參照帳號），再清帳號與角色
  await cleanupDataE();
  await cleanupDataF();
  await cleanupGap1g();
  await removePersonas();
  for (const k of Object.keys(PERSONAS) as PKey[]) personas[k] = await mkPersona(k, k === 'store' ? 'ZT01' : undefined);
  deptId = await ensureTestDept();
  const s = await setupGap1gUsers(['ga', 'store_a', 'store_noswitch', 'sup'], { unitId: deptId });
  gUsers = s.users;
  gTeardown = s.teardown;
});
test.afterAll(async () => {
  expect(await cleanupDataE(), '清除 E 組資料').toEqual([]);
  expect(await cleanupDataF(), '清除 F 組資料').toEqual([]);
  expect(await cleanupGap1g(), '清除 G 組資料').toEqual([]);
  await removeTestDept();
  expect(await gTeardown(), '清除 G 組測試帳號').toEqual([]);
  expect(await removePersonas(), '清除首頁整合測試身分').toEqual([]);
});

let base: Record<string, number> = {};
let baseCostv: Record<string, number> = {};
test('基準：所有身分的清單與合計、徽章合計一致；新鍵只出現在有權限者；沒權限的人沒有任何新鍵', async () => {
  const ga = await invariant(personas.ga, 'ga');
  base = ga.k;
  baseCostv = (await invariant(personas.costv, 'costv')).k;
  for (const k of ['due_contract', 'due_warranty', 'due_life', 'wo_overdue', 'wo_cost_missing', 'wo_pay_pending']) expect(base, `ga ${k}`).toHaveProperty(k);
  expect(base).not.toHaveProperty('store_receive'); // 總務不是確認人
  expect(base).not.toHaveProperty('receive_proxy_due'); // 沒有採購評估管理
  // 只有廠商查看：保留舊合約格，沒有到期提醒三格
  const vend = await invariant(personas.vend, 'vend');
  expect(vend.k).toHaveProperty('contract_due');
  for (const k of NEW) expect(vend.k, `vend ${k}`).not.toHaveProperty(k);
  expect(item(vend.s, 'contract_due')).toBeTruthy();
  // 只有工單更新：有逾期，沒有金額類兩項
  const wou = await invariant(personas.wou, 'wou');
  expect(wou.k).toHaveProperty('wo_overdue');
  for (const k of ['wo_cost_missing', 'wo_pay_pending', 'due_contract', 'due_warranty', 'due_life']) expect(wou.k, `wou ${k}`).not.toHaveProperty(k);
  // 有金額但沒有請款管理：有待補金額，沒有待轉請款
  expect(baseCostv).toHaveProperty('wo_cost_missing');
  expect(baseCostv).not.toHaveProperty('wo_pay_pending');
  expect(baseCostv).not.toHaveProperty('due_contract'); // 沒有廠商查看
  expect(baseCostv).toHaveProperty('due_warranty');
  // 店長：什麼新鍵都沒有（沒有到期提醒檢視、工單權限、確認人身分以外的項目；店長是確認人但這個身分在 G 段另測）
  const store = await invariant(personas.store, 'store');
  for (const k of NEW.filter((x) => x !== 'store_receive')) expect(store.k, `store ${k}`).not.toHaveProperty(k);
});

test('E：合約格與舊 contract_due 等價（沒人標處理狀態時）；設備保固與年限進到期提醒三格；標完成後合約格才與舊數字不同', async () => {
  const handled = await db().from('ga_due_reminder_states').select('id', { count: 'exact', head: true }).in('status', ['DONE', 'NOT_NEEDED']).eq('source', 'VENDOR_CONTRACT');
  const equalNow = (handled.count || 0) === 0;
  if (equalNow) expect(base.due_contract, '合約格與舊算法等價').toBe(base.contract_due);

  const v = await seedDueVendor('home', { contract_end_date: dayOffset(20) });
  const tray = await seedDuePart('TRAY', 'home-tray');
  const warr = await seedDueEquipment('ZT01', tray.id, 'home-warr', { has_warranty: true, warranty_end_date: dayOffset(25) });
  const far = await seedDueEquipment('ZT01', tray.id, 'home-far', { has_warranty: true, warranty_end_date: dayOffset(60) }); // 31 天以上不算首頁格
  const life = await seedDueEquipment('ZT01', tray.id, 'home-life', { purchased_at: dayOffset(-4 * 365), useful_life_years: 3 });
  const a = await invariant(personas.ga, 'ga 加資料後');
  expect(a.k.due_contract).toBe(base.due_contract + 1);
  expect(a.k.contract_due).toBe(base.contract_due + 1);
  expect(a.k.due_warranty).toBe(base.due_warranty + 1);
  expect(a.k.due_life).toBe(base.due_life + 1);
  const it = item(a.s, 'due_contract');
  expect(it).toMatchObject({ label: '合約到期', menu: 'due_board' });
  expect((it.top as any[]).length).toBeLessThanOrEqual(5);
  expect(item(a.s, 'contract_due'), '被取代的舊項目不再出現').toBeUndefined();
  expect(item(a.s, 'due_warranty').menu).toBe('due_board');
  expect(a.b.menu.due_board).toBe(a.k.due_contract + a.k.due_warranty + a.k.due_life);
  expect(a.b.menu.vendors, '廠商選單徽章維持舊數字').toBe(a.k.contract_due);
  // 沒有廠商查看的 costv：保固與年限有，合約沒有
  const c = await invariant(personas.costv, 'costv 加資料後');
  expect(c.k.due_warranty).toBe(baseCostv.due_warranty + 1);
  expect(c.k).not.toHaveProperty('due_contract');
  // 標處理中仍算；標完成後合約格 -1，舊 contract_due 不變
  const key = { source: 'VENDOR_CONTRACT', ref_id: v.id, due_date: v.contract_end_date };
  expect(okData(await callFn(personas.ga.client, 'ga_ws_due_set_status', { p_items: [key], p_status: 'IN_PROGRESS', p_reason: null, p_note: null })).updated).toBe(1);
  expect((await counts(personas.ga)).due_contract).toBe(base.due_contract + 1);
  expect(okData(await callFn(personas.ga.client, 'ga_ws_due_set_status', { p_items: [key], p_status: 'DONE', p_reason: null, p_note: null })).updated).toBe(1);
  const d = await invariant(personas.ga, 'ga 標完成後');
  expect(d.k.due_contract).toBe(base.due_contract);
  expect(d.k.contract_due).toBe(base.contract_due + 1);
  // 既有鍵不變
  for (const k of OLD_KEYS.filter((x) => x !== 'contract_due')) expect(d.k[k], `既有鍵 ${k}`).toBe(base[k]);
  expect(warr.id && far.id && life.id).toBeTruthy();
});

test('F：逾期未完工、待補金額、待轉請款各依權限出現；top 不含金額與廠商；第一批既有鍵不變', async () => {
  const st = await stores();
  const vendor = await seedGap1fVendor('home');
  const before = await counts(personas.ga);
  const od = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: personas.ga.id, suffix: 'home-od', status: 'ACCEPTED' });
  must(await db().from('maintenance_requests').update({ expected_done_date: dayOffset(-3) }).eq('id', od.id), '設預計完工日');
  const future = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: personas.ga.id, suffix: 'home-future', status: 'ACCEPTED' });
  must(await db().from('maintenance_requests').update({ expected_done_date: dayOffset(5) }).eq('id', future.id), '設未來完工日');
  const miss = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: personas.ga.id, suffix: 'home-miss', status: 'COMPLETED' });
  const pay = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: personas.ga.id, suffix: 'home-pay', status: 'COMPLETED' });
  okData(await callFn(personas.ga.client, 'ga_ws_wo_fee_save', { p_wo: pay.id, p_payload: { kind: 'ACTUAL', vendor_id: vendor.id, item_name: '更換零件', amount_untaxed: 1000, tax_amount: 50 } }));
  const a = await invariant(personas.ga, 'ga F');
  expect(a.k.wo_overdue).toBe(before.wo_overdue + 1);
  expect(a.k.wo_cost_missing).toBe(before.wo_cost_missing + 1);
  expect(a.k.wo_pay_pending).toBe(before.wo_pay_pending + 1);
  for (const k of ['wo_store_rejected', 'pay_unclaimed', 'pay_submitted', 'pay_stale_draft', 'request_intake', 'po_pending', 'po_overdue', 'po_menu']) expect(a.k[k], `既有鍵 ${k}`).toBe(before[k]);
  expect(item(a.s, 'wo_overdue')).toMatchObject({ label: '逾期未完工工單', menu: 'work_orders' });
  expect(item(a.s, 'wo_pay_pending')).toMatchObject({ label: '待轉請款工單', menu: 'payment_requests' });
  // top：有這張工單、只有 id／title／sub／at 四個欄位，整段文字沒有金額與廠商
  const topOd = (item(a.s, 'wo_overdue').top as any[]).find((t) => String(t.title).includes(od.title));
  expect(topOd, '逾期工單在 top 內').toBeTruthy();
  for (const key of ['wo_overdue', 'wo_cost_missing', 'wo_pay_pending']) {
    for (const t of item(a.s, key).top as any[]) expect(Object.keys(t).sort(), key).toEqual(['at', 'id', 'sub', 'title']);
    expect(JSON.stringify(item(a.s, key)), key).not.toMatch(MONEY_OR_VENDOR);
    expect(JSON.stringify(item(a.s, key)), key).not.toContain(vendor.name);
  }
  expect((item(a.s, 'wo_cost_missing').top as any[]).some((t) => String(t.title).includes(miss.title))).toBe(true);
  expect((item(a.s, 'wo_pay_pending').top as any[]).some((t) => String(t.title).includes(pay.title))).toBe(true);
  // 其他身分：只有工單更新者只多逾期；有金額無請款管理者多待補金額；店長什麼都沒多
  const w = await invariant(personas.wou, 'wou F');
  expect(w.k.wo_overdue).toBe(a.k.wo_overdue);
  const c = await invariant(personas.costv, 'costv F');
  expect(c.k.wo_cost_missing).toBe(baseCostv.wo_cost_missing + 1);
  expect(c.k).not.toHaveProperty('wo_pay_pending');
  const s = await invariant(personas.store, 'store F');
  expect(s.k).not.toHaveProperty('wo_overdue');
  // 補完金額（待補金額 -1、待轉請款 +1）
  okData(await callFn(personas.ga.client, 'ga_ws_wo_fee_save', { p_wo: miss.id, p_payload: { kind: 'ACTUAL', vendor_id: vendor.id, item_name: '工資', amount_untaxed: 500, tax_amount: 0 } }));
  const b = await counts(personas.ga);
  expect(b.wo_cost_missing).toBe(before.wo_cost_missing);
  expect(b.wo_pay_pending).toBe(before.wo_pay_pending + 2);
  // 完工後逾期消失
  must(await db().from('maintenance_requests').update({ expected_done_date: dayOffset(-1) }).eq('id', future.id), '改成逾期');
  expect((await counts(personas.ga)).wo_overdue).toBe(before.wo_overdue + 2);
  // 舊工單（上線前完成）不進待補金額與待轉請款
  const old = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: personas.ga.id, suffix: 'home-old', status: 'COMPLETED', claimLocked: true });
  const o = await counts(personas.ga);
  expect(o.wo_cost_missing).toBe(b.wo_cost_missing);
  expect(old.id).toBeTruthy();
});

test('G：店長看到待收貨（無金額與廠商）；沒勾入口開關、督導看不到；總務在超過 5 個工作天後多「可代確認」', async () => {
  const stn = await stores();
  const vendor = await seedGap1gVendor('home');
  const part = await seedGap1gPart('home1');
  const loc = await seedGap1gLocation('Lhome');
  const ga = gUsers.ga;
  const before = await counts(ga);
  const storeBefore = await counts(gUsers.store_a);
  const header = { notes: gap1gName('home-po'), vendor_id: vendor.id, receiving_location_id: loc.id, dest_type: 'STORE', dest_store_id: stn.VW001.id };
  const items = [{ part_id: part.id, item_name: part.name, quantity: 1, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' }];
  const po = okData(await callFn(ga.client, 'ga_ws_po_create', { p_header: header, p_items: items, p_create_key: crypto.randomUUID() }));
  const ordered = okData(await callFn(ga.client, 'ga_ws_po_action', { p_id: po.id, p_action: 'place_order', p_expected_updated_at: po.updated_at, p_note: null }));
  okData(await callFn(ga.client, 'ga_ws_po_receive', { p_po_id: ordered.id, p_header: {}, p_lines: [{ po_item_id: ordered.items[0].id, delivered_qty: '1' }], p_key: crypto.randomUUID() }));
  const s = await invariant(gUsers.store_a, 'store_a G');
  expect(s.k.store_receive).toBe((storeBefore.store_receive || 0) + 1);
  expect(s.k).not.toHaveProperty('receive_proxy_due');
  const it = item(s.s, 'store_receive');
  expect(it).toMatchObject({ label: '待收貨', menu: 'po_receive' });
  const top = (it.top as any[]).find((t) => String(t.title).includes(po.po_no));
  expect(top, '待收貨 top 有這張採購單').toBeTruthy();
  expect(Object.keys(top).sort()).toEqual(['at', 'id', 'sub', 'title']);
  expect(JSON.stringify(it)).not.toMatch(MONEY_OR_VENDOR);
  expect(JSON.stringify(it)).not.toContain(vendor.name);
  expect(s.b.menu.po_receive).toBe(s.k.store_receive);
  // 店長沒勾入口開關、督導：沒有待收貨
  expect(await counts(gUsers.store_noswitch)).not.toHaveProperty('store_receive');
  expect(await counts(gUsers.sup)).not.toHaveProperty('store_receive');
  // 總務：沒超過 5 個工作天前，可代確認沒增加
  const g1 = await invariant(ga, 'ga G 未逾期');
  expect(g1.k.receive_proxy_due).toBe(before.receive_proxy_due);
  expect(g1.k.receive_reported).toBe(before.receive_reported);
  const conf = (await db().from('ga_po_delivery_confirmations').select('*').eq('po_id', po.id)).data as any[];
  expect(conf).toHaveLength(1);
  await backdateConfirmation(conf[0].id, taipeiDate(-12), taipeiDate(-3));
  const g2 = await invariant(ga, 'ga G 逾期');
  expect(g2.k.receive_proxy_due).toBe(before.receive_proxy_due + 1);
  const proxy = item(g2.s, 'receive_proxy_due');
  expect(proxy).toMatchObject({ label: '可代確認（超過 5 個工作天）', menu: 'po_delivery' });
  expect(JSON.stringify(proxy)).not.toMatch(MONEY_OR_VENDOR);
  expect(g2.b.menu.po_delivery).toBe(g2.k.receive_proxy_due + g2.k.receive_reported);
  // 店長端數字不受代確認條件影響（還是待收貨 1 筆，剩餘工作天為 0 或負）
  expect((await counts(gUsers.store_a)).store_receive).toBe((storeBefore.store_receive || 0) + 1);
  // 第一批既有鍵不變
  for (const k of OLD_KEYS.filter((x) => x in before && x !== 'pay_unclaimed' && x !== 'po_menu')) expect(g2.k[k], `既有鍵 ${k}`).toBe(before[k]);
});
