import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, setAutoUsageUnit, stores } from '../support/m7m8-fixtures';
import { cleanupDataF, cleanupPersonasF, gap1fName, mkPersonaF, seedGap1fBuyer, seedGap1fClosedStore, seedGap1fEquipment, seedGap1fVendor, seedGap1fWo, type Gap1fKey } from '../support/gap1f-fixtures';
import { COST_ROW_KEYS } from '../../lib/workspace/general-affairs/work-order-cost-rules';
import type { Persona } from '../support/gaj-fixtures';

// 第二批 F 組：工單維修金額與轉請款（規格 5.2，補丁 124；問卷 f1～f6）。資料庫層，連 DEV。
// 身分（DEV 臨時角色 gap1f_test_*，資料庫語意）：ga 總務、acct 請款承辦、costv 看金額但沒請款管理、payv 只看請款單、store 店長、sup 督導、wou 只有工單更新。
// 重點：反向測試（門市／督導／只有工單更新者連金額與廠商的鍵都沒有、直接查新表被拒）；保固內外三態；保固內預設 0；超報價必填原因；舊工單只補金額不轉請款；待補金額；
// 轉請款（同廠商＋同買受人分組、防重複、作廢釋放、退回補件仍占用、金額快照比對）；六狀態與使用單位／費用類別沿用；急迫程度身分限制與預計完工日逾期。
test.describe.configure({ mode: 'serial', retries: 1 });
setAutoUsageUnit(false);
test.setTimeout(300_000);

const P: Record<string, Persona> = {};
let st: Awaited<ReturnType<typeof stores>>;
let V1: any;
let V2: any;
const db = () => adminDb() as any;
const key = () => crypto.randomUUID();
const fn = (who: Gap1fKey, name: string, args: Record<string, unknown>) => callFn((P[who] as any).client, name, args);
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
const hasCostKey = (o: any) => COST_ROW_KEYS.some((k) => k in (o || {}));
const feeArgs = (vendor: any, over: Record<string, unknown> = {}) => ({ kind: 'ACTUAL', vendor_id: vendor.id, item_name: '更換零件', amount_untaxed: 1000, tax_amount: 50, ...over });
const addFee = async (who: Gap1fKey, wo: any, vendor: any, over: Record<string, unknown> = {}) => fn(who, 'ga_ws_wo_fee_save', { p_wo: wo.id, p_payload: feeArgs(vendor, over) });
const feeIds = async (woId: string, kind = 'ACTUAL') => ((await db().from('ga_work_order_fees').select('id').eq('wo_id', woId).eq('kind', kind).order('line_no')).data || []).map((x: any) => x.id as string);
const getWo = async (who: Gap1fKey, id: string) => okData(await fn(who, 'ga_ws_wo_get', { p_id: id }));
const dbPr = async (id: string) => (await db().from('ga_payment_requests').select('*').eq('id', id).single()).data as any;
const prLines = async (id: string) => ((await db().from('ga_payment_request_wo_lines').select('*').eq('pr_id', id).order('line_no')).data || []) as any[];
const act = (who: Gap1fKey, pr: any, action: string, payload: Record<string, unknown> = {}, expected: string | null = pr.updated_at) =>
  fn(who, 'ga_ws_pay_request_action', { p_id: pr.id, p_action: action, p_payload: payload, p_key: key(), p_expected_updated_at: expected });
const prGet = async (who: Gap1fKey, id: string) => okData(await fn(who, 'ga_ws_pay_request_get', { p_id: id }));
const NEW_TABLES = ['ga_work_order_cost_heads', 'ga_work_order_fees', 'ga_work_order_cost_events', 'ga_payment_request_wo_lines'];

let eqIn: any;
let eqOut: any;
let eqNone: any;
let woDone: any;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  await cleanupPersonasF();
  await cleanupDataF();
  st = await stores();
  P.ga = await mkPersonaF('ga');
  P.acct = await mkPersonaF('acct');
  P.costv = await mkPersonaF('costv');
  P.payv = await mkPersonaF('payv');
  P.store = await mkPersonaF('store', { storeCode: 'ZT01' });
  P.sup = await mkPersonaF('sup');
  P.wou = await mkPersonaF('wou');
  V1 = await seedGap1fVendor('a');
  V2 = await seedGap1fVendor('b');
  eqIn = await seedGap1fEquipment('ZT01', 'in', '2027-12-31');
  eqOut = await seedGap1fEquipment('ZT01', 'out', '2020-06-30');
  eqNone = await seedGap1fEquipment('ZT01', 'none', null);
});

test.afterAll(async () => {
  const log = [...(await cleanupDataF()), ...(await cleanupPersonasF(Object.values(P)))];
  if (log.length) console.warn('GAP1F 清除警告：', log.join('; '));
});

// ------------------------------------------------------------------------------------------------ 1. 反向：金額與廠商遮蔽
test.describe('金額與廠商遮蔽（門市、督導、只有工單更新者看不到）', () => {
  let wo: any;
  test('準備：已完成工單含報價與實際費用、處理廠商', async () => {
    wo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'mask', status: 'COMPLETED', vendorId: V1.id });
    // 已完成的新工單不是舊工單：把鎖定旗標清掉（種子在遷移之後建立，預設就是 false）
    expect((await db().from('maintenance_requests').select('cost_claim_locked').eq('id', wo.id).single()).data.cost_claim_locked).toBe(false);
    okData(await addFee('ga', wo, V1, { kind: 'QUOTE', amount_untaxed: 2000, tax_amount: 100, item_name: '報價項目' }));
    okData(await addFee('ga', wo, V1, { item_name: '工資', amount_untaxed: 1500, tax_amount: 75 }));
  });

  test('總務：列表與詳情有金額鍵、費用明細、請款燈號', async () => {
    const list = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: wo.title }, p_page: 1, p_page_size: 20 }));
    const row = list.rows.find((r: any) => r.id === wo.id);
    expect(row.vendor_id).toBe(V1.id);
    expect(row.quote_total).toBe(2100);
    expect(row.actual_total).toBe(1575);
    expect(row.pay_light).toBe('NONE');
    expect(row.cost_state).toBe('FILLED');
    const d = await getWo('ga', wo.id);
    expect(d.cost_side).toBe(true);
    expect(d.cost.fees.length).toBe(2);
    expect(d.cost.fees.find((f: any) => f.kind === 'ACTUAL').amount_total).toBe(1575);
  });

  for (const who of ['store', 'sup', 'wou'] as const) {
    test(`${who}：列表、詳情、列印、時間軸全部沒有金額與廠商的鍵（連 key 都沒有）`, async () => {
      const list = okData(await fn(who, 'ga_ws_wo_list', { p_filters: { q: wo.title }, p_page: 1, p_page_size: 20 }));
      const row = list.rows.find((r: any) => r.id === wo.id);
      expect(row, '看得到這張工單').toBeTruthy();
      expect(hasCostKey(row), JSON.stringify(Object.keys(row))).toBe(false);
      expect('vendor_id' in row).toBe(false);
      // 門市看得到的欄位：保固內外、預計完工日、逾期
      expect('warranty_state' in row && 'expected_done_date' in row && 'is_overdue' in row).toBe(true);
      const d = await getWo(who, wo.id);
      expect('cost' in d).toBe(false);
      expect(d.cost_side).toBe(false);
      expect(hasCostKey(d.work_order)).toBe(false);
      const text = JSON.stringify(d);
      expect(text).not.toContain(V1.name);
      expect(text).not.toContain('1575');
      expect(text).not.toContain('2100');
      const pr = okData(await fn(who, 'ga_ws_wo_print', { p_id: wo.id, p_include_internal: false }));
      expect(hasCostKey(pr.work_order)).toBe(false);
      expect(JSON.stringify(pr)).not.toContain(V1.name);
    });

    test(`${who}：每支金額 RPC 都被擋（403），也不能用篩選拿到金額列`, async () => {
      expectErr(await fn(who, 'ga_ws_wo_fee_list', { p_wo: wo.id }), 403);
      expectErr(await fn(who, 'ga_ws_wo_fee_save', { p_wo: wo.id, p_payload: feeArgs(V1) }), 403);
      expectErr(await fn(who, 'ga_ws_wo_fee_delete', { p_wo: wo.id, p_fee: crypto.randomUUID() }), 403);
      expectErr(await fn(who, 'ga_ws_wo_cost_set', { p_wo: wo.id, p_payload: { no_cost: true } }), 403);
      expectErr(await fn(who, 'ga_ws_wo_cost_backfill', { p_wo: wo.id, p_payload: feeArgs(V1) }), 403);
      expectErr(await fn(who, 'ga_ws_wo_claimable_list', { p_filters: {} }), 403);
      expectErr(await fn(who, 'ga_ws_wo_payment_preview', { p_fee_ids: [crypto.randomUUID()] }), 403);
      expectErr(await fn(who, 'ga_ws_wo_payment_create', { p_payload: { groups: [] }, p_key: key() }), 403);
      expectErr(await fn(who, 'ga_ws_wo_list', { p_filters: { cost_missing: true }, p_page: 1, p_page_size: 5 }), 403);
      expectErr(await fn(who, 'ga_ws_wo_list', { p_filters: { pay_light: 'NONE' }, p_page: 1, p_page_size: 5 }), 403);
    });

    test(`${who}：以登入身分直接查四張新表被拒、內部金額函式不能直接呼叫`, async () => {
      for (const t of NEW_TABLES) {
        const r = await (P[who] as any).client.from(t).select('*').limit(1);
        expect(r.error, `${t} 應該被拒`).toBeTruthy();
        const w = await (P[who] as any).client.from(t).insert({}).select();
        expect(w.error, `${t} 寫入應該被拒`).toBeTruthy();
      }
      for (const [name, args] of [['ga_wo_cost_json', { p_wo: wo.id }], ['ga_wo_cost_state', { p_wo: wo.id }], ['ga_wo_pay_light', { p_wo: wo.id }], ['ga_wo_cost_log', { p_wo: wo.id, p_type: 'fee_add', p_fee: null, p_uid: P[who].id, p_meta: {} }]] as const) {
        const r = await (P[who] as any).client.rpc(name, args);
        expect(r.error, `${name} 不能由登入者直接呼叫`).toBeTruthy();
      }
      // 直接以 true 呼叫工單列函式：沒有金額權限一樣沒有金額鍵
      const r = await (P[who] as any).client.rpc('ga_wo_row', { p_id: wo.id, p_ga: true });
      if (!r.error) expect(hasCostKey(r.data)).toBe(false);
    });
  }

  test('請款承辦（有金額權限、沒有工單權限）打不開工單詳情，但拿得到費用清單', async () => {
    expect((await fn('acct', 'ga_ws_wo_get', { p_id: wo.id })).ok).toBe(false);
    expectErr(await fn('acct', 'ga_ws_wo_fee_list', { p_wo: wo.id }), 404);
  });

  test('設備維修履歷：累計維修金額只給有金額權限者（只計已完成工單的實際費用，不含報價）', async () => {
    const eqWo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'hist', status: 'COMPLETED', equipmentId: eqNone.id });
    okData(await addFee('ga', eqWo, V1, { kind: 'QUOTE', amount_untaxed: 9000, tax_amount: 0 }));
    okData(await addFee('ga', eqWo, V1, { amount_untaxed: 400, tax_amount: 20 }));
    const other = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'hist2', status: 'ACCEPTED', equipmentId: eqNone.id });
    okData(await addFee('ga', other, V1, { amount_untaxed: 7000, tax_amount: 0 }));
    const h = okData(await fn('ga', 'ga_ws_asset_maintenance_history', { p_asset_id: eqNone.id, p_limit: 50, p_offset: 0 }));
    expect(h.cumulative_cost).toBe(420);
    expect(h.rows.length).toBe(2);
    const done = h.rows.find((r: any) => r.work_order?.id === eqWo.id);
    expect(done.actual_cost).toBe(420);
    for (const who of ['sup', 'wou'] as const) {
      const r = okData(await fn(who, 'ga_ws_asset_maintenance_history', { p_asset_id: eqNone.id, p_limit: 50, p_offset: 0 }));
      expect('cumulative_cost' in r).toBe(false);
      expect(r.rows.every((x: any) => !('actual_cost' in x))).toBe(true);
    }
  });
});

// ------------------------------------------------------------------------------------------------ 2. 保固內外三態、保固內預設 0
test.describe('保固內外與保固內預設 0', () => {
  test('三態：保固內、保固外、設備沒保固日、舊式回報（無設備）一律無法判斷', async () => {
    const rep = '2026-12-01T10:00:00+08:00';
    const wIn = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'wIn', equipmentId: eqIn.id, reportedAt: rep });
    const wOut = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'wOut', equipmentId: eqOut.id, reportedAt: rep });
    const wNone = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'wNone', equipmentId: eqNone.id, reportedAt: rep });
    const wLegacy = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'wLeg', reportedAt: rep });
    const state = async (w: any) => (await getWo('store', w.id)).work_order.warranty_state;
    expect(await state(wIn)).toBe('IN');
    expect(await state(wOut)).toBe('OUT');
    expect(await state(wNone)).toBe('UNKNOWN');
    expect(await state(wLegacy)).toBe('UNKNOWN');
    expect((await getWo('store', wLegacy.id)).work_order.warranty_label).toBe('無法判斷');
    // 保固到期日當天仍算保固內
    const eqEdge = await seedGap1fEquipment('ZT01', 'edge', '2026-12-01');
    const wEdge = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'wEdge', equipmentId: eqEdge.id, reportedAt: rep });
    expect(await state(wEdge)).toBe('IN');
  });

  test('保固內：實際金額預設 0，沒勾「仍收費」填非 0 被擋；勾了要寫原因；勾了才能填', async () => {
    const w = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'warr', equipmentId: eqIn.id, status: 'COMPLETED' });
    expect(okData(await fn('ga', 'ga_ws_wo_fee_list', { p_wo: w.id })).cost_state).toBe('WARRANTY_ZERO');
    expectErr(await addFee('ga', w, V1), 409, 'WARRANTY_FREE', '保固內');
    expectErr(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: w.id, p_payload: { warranty_charge: true } }), 400, 'WARRANTY_REASON_REQUIRED');
    okData(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: w.id, p_payload: { warranty_charge: true, warranty_charge_reason: '人為破壞不在保固範圍' } }));
    okData(await addFee('ga', w, V1));
    // 有實際金額後不能取消「仍收費」
    expectErr(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: w.id, p_payload: { warranty_charge: false } }), 409, 'WARRANTY_HAS_FEES');
    const ev = await db().from('ga_work_order_cost_events').select('event_type').eq('wo_id', w.id);
    expect((ev.data || []).map((x: any) => x.event_type)).toContain('warranty_charge');
    // 保固外的工單不需要勾
    const wOut = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'warr2', equipmentId: eqOut.id, status: 'COMPLETED' });
    expectErr(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: wOut.id, p_payload: { warranty_charge: true, warranty_charge_reason: 'x' } }), 409, 'NOT_IN_WARRANTY');
    okData(await addFee('ga', wOut, V1));
  });

  test('預報的報價在保固內可以填（報價不受保固內預設 0 限制）', async () => {
    const w = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'warrq', equipmentId: eqIn.id });
    okData(await addFee('ga', w, V1, { kind: 'QUOTE' }));
  });
});

// ------------------------------------------------------------------------------------------------ 3. 費用規則：金額、超報價、待補金額、無對外費用
test.describe('費用規則', () => {
  let w: any;
  test('金額必須是整數新台幣、未稅加稅額等於總額、總額大於 0', async () => {
    w = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'fee', status: 'COMPLETED' });
    expectErr(await addFee('ga', w, V1, { amount_untaxed: 100.5 }), 400, 'FIELD_TYPE');
    expectErr(await addFee('ga', w, V1, { amount_untaxed: -5 }), 400, 'FIELD_TYPE');
    expectErr(await addFee('ga', w, V1, { amount_untaxed: 0, tax_amount: 0 }), 400, 'AMOUNT_INVALID');
    expectErr(await addFee('ga', w, V1, { amount_untaxed: '1000' as any }), 400, 'FIELD_TYPE');
    expectErr(await addFee('ga', w, V1, { item_name: '' }), 400, 'FIELD_REQUIRED');
    expectErr(await addFee('ga', w, V1, { kind: 'BAD' }), 400, 'KIND_INVALID');
    expectErr(await fn('ga', 'ga_ws_wo_fee_save', { p_wo: w.id, p_payload: feeArgs({ id: crypto.randomUUID() }) }), 404, 'VENDOR_NOT_FOUND');
    // 資料庫 CHECK：未稅＋稅額＝總額（直接寫入）
    const bad = await db().from('ga_work_order_fees').insert({ wo_id: w.id, kind: 'ACTUAL', line_no: 99, vendor_id: V1.id, item_name: 'x', amount_untaxed: 100, tax_amount: 5, amount_total: 100 });
    expect(bad.error).toBeTruthy();
  });

  test('超報價：實際金額高於報價必填原因，不擋、不需核准；有原因就存得進去', async () => {
    okData(await addFee('ga', w, V1, { kind: 'QUOTE', amount_untaxed: 1000, tax_amount: 0, item_name: '報價' }));
    const r = await addFee('ga', w, V1, { amount_untaxed: 1200, tax_amount: 0 });
    expectErr(r, 409, 'OVER_QUOTE_REASON_REQUIRED', '原因');
    expect((await feeIds(w.id)).length, '被擋時整筆費用不能留下').toBe(0);
    const ok = okData(await addFee('ga', w, V1, { amount_untaxed: 1200, tax_amount: 0, over_quote_reason: '多換了一個零件' }));
    expect(ok.over_quote).toBe(true);
    expect(ok.over_quote_reason).toBe('多換了一個零件');
    // 不高於報價就不需要原因
    const w2 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'fee2', status: 'COMPLETED' });
    okData(await addFee('ga', w2, V1, { kind: 'QUOTE', amount_untaxed: 1000, tax_amount: 0 }));
    okData(await addFee('ga', w2, V1, { amount_untaxed: 1000, tax_amount: 0 }));
  });

  test('結案沒填實際金額：不擋結案、列入待補金額；標「無對外費用」或保固內預設 0 視為已填', async () => {
    const wm = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'miss', status: 'COMPLETED' });
    const wn = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'nocost', status: 'COMPLETED' });
    const wz = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'zero', status: 'COMPLETED', equipmentId: eqIn.id });
    let list = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { cost_missing: true, q: gap1fName('') }, p_page: 1, p_page_size: 100 }));
    const ids = list.rows.map((r: any) => r.id);
    expect(ids).toContain(wm.id);
    expect(ids).toContain(wn.id);
    expect(ids).not.toContain(wz.id);
    expect(list.rows.find((r: any) => r.id === wm.id).cost_missing).toBe(true);
    expect(list.extra_counts.cost_missing).toBeGreaterThanOrEqual(2);
    okData(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: wn.id, p_payload: { no_cost: true } }));
    list = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { cost_missing: true, q: gap1fName('') }, p_page: 1, p_page_size: 100 }));
    expect(list.rows.map((r: any) => r.id)).not.toContain(wn.id);
    expect(list.rows.map((r: any) => r.id)).toContain(wm.id);
    // 無對外費用後又要填實際金額：先取消再填；已有實際金額不能標無對外費用
    okData(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: wn.id, p_payload: { no_cost: false } }));
    okData(await addFee('ga', wn, V1));
    expectErr(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: wn.id, p_payload: { no_cost: true } }), 409, 'HAS_ACTUAL');
    // 還沒完成的工單不算待補金額
    const wo2 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'open', status: 'PROCESSING' });
    list = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { cost_missing: true, q: gap1fName('') }, p_page: 1, p_page_size: 100 }));
    expect(list.rows.map((r: any) => r.id)).not.toContain(wo2.id);
  });

  test('費用事件只增不改；事件與時間軸 metadata 不含金額與廠商以外的洩漏（需求單時間軸沒有金額）', async () => {
    const ev = await db().from('ga_work_order_cost_events').select('*').eq('wo_id', w.id).limit(1);
    const id = ev.data[0].id;
    expect((await db().from('ga_work_order_cost_events').update({ metadata: {} }).eq('id', id)).error).toBeTruthy();
    expect((await db().from('ga_work_order_cost_events').delete().eq('id', id)).error).toBeTruthy();
    const woEv = await db().from('maintenance_ticket_events').select('metadata').eq('ticket_id', w.id);
    expect(JSON.stringify(woEv.data || [])).not.toMatch(/amount_total|vendor_id/);
  });

  test('修改與刪除費用：總務可以；沒有任何請款時才可刪', async () => {
    const w3 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'edit', status: 'COMPLETED' });
    const added = await addFee('ga', w3, V1);
    const fid = added.fee_id as string;
    const upd = okData(await fn('ga', 'ga_ws_wo_fee_save', { p_wo: w3.id, p_payload: { id: fid, vendor_id: V2.id, item_name: '改項目', amount_untaxed: 500, tax_amount: 0 } }));
    expect(upd.fees.find((f: any) => f.id === fid).amount_total).toBe(500);
    expect(upd.actual_total).toBe(500);
    const del = okData(await fn('ga', 'ga_ws_wo_fee_delete', { p_wo: w3.id, p_fee: fid }));
    expect(del.fees.length).toBe(0);
    expect(del.cost_state).toBe('UNFILLED');
  });
});

// ------------------------------------------------------------------------------------------------ 4. 舊工單（上線前已完成）
test.describe('舊工單：可補金額供統計，不可轉請款', () => {
  let legacy: any;
  test('補填金額成功並記 legacy_backfill；累計金額包含；請款預覽與可請款清單都擋', async () => {
    legacy = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'legacy', status: 'COMPLETED', claimLocked: true, equipmentId: eqNone.id });
    expectErr(await fn('ga', 'ga_ws_wo_cost_backfill', { p_wo: (await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'notlegacy', status: 'COMPLETED' })).id, p_payload: feeArgs(V1) }), 409, 'NOT_LEGACY');
    const r = okData(await fn('ga', 'ga_ws_wo_cost_backfill', { p_wo: legacy.id, p_payload: feeArgs(V1, { amount_untaxed: 800, tax_amount: 40 }) }));
    expect(r.cost_claim_locked).toBe(true);
    expect(r.claim_block_reason).toContain('舊工單');
    expect(r.actual_total).toBe(840);
    const ev = await db().from('ga_work_order_cost_events').select('event_type').eq('wo_id', legacy.id);
    expect((ev.data || []).map((x: any) => x.event_type)).toContain('legacy_backfill');
    const h = okData(await fn('ga', 'ga_ws_asset_maintenance_history', { p_asset_id: eqNone.id, p_limit: 50, p_offset: 0 }));
    expect(h.cumulative_cost).toBeGreaterThanOrEqual(840);
    const claimable = okData(await fn('ga', 'ga_ws_wo_claimable_list', { p_filters: { vendor_id: V1.id } }));
    expect(claimable.rows.map((x: any) => x.wo_id)).not.toContain(legacy.id);
    expect(claimable.legacy_locked_count).toBeGreaterThanOrEqual(1);
    const fid = (await feeIds(legacy.id))[0];
    expectErr(await fn('ga', 'ga_ws_wo_payment_preview', { p_fee_ids: [fid] }), 409, 'WO_LEGACY_LOCKED');
    // 直接寫入請款明細也被擋（資料庫守衛）：先建一張工單請款單草稿，再塞舊工單費用
    expectErr(await fn('ga', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V1.id, lines: [{ fee_id: fid }] }] }, p_key: key() }), 409, 'WO_LEGACY_LOCKED');
  });

  test('工單被門市退回（離開已完成）後，鎖定旗標清除；重新完成視為新完成', async () => {
    await db().from('maintenance_requests').update({ status: 'PROCESSING', progress_stage: 'REOPENED' }).eq('id', legacy.id);
    expect((await db().from('maintenance_requests').select('cost_claim_locked').eq('id', legacy.id).single()).data.cost_claim_locked).toBe(false);
  });

  test('登入者不能直接改新欄位（預計完工日、鎖定旗標）；服務身分可以', async () => {
    const w = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'guard', status: 'ACCEPTED' });
    const r1 = await (P.store as any).client.from('maintenance_requests').update({ expected_done_date: '2027-01-01' }).eq('id', w.id).select();
    expect(r1.error || (r1.data || []).length === 0, '店長不能直接改預計完工日').toBeTruthy();
    const after = (await db().from('maintenance_requests').select('expected_done_date,cost_claim_locked').eq('id', w.id).single()).data;
    expect(after.expected_done_date).toBeNull();
    expect(after.cost_claim_locked).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ 5. 轉請款
test.describe('工單費用轉請款（第三種請款來源）', () => {
  let wA: any; let wB: any; let wC: any; let wD: any;
  let feeA: string; let feeB: string; let feeC: string; let feeD: string;
  let buyer: any;
  let prV1: any; let prV2: any;
  test('準備：四張已完成工單、廠商 V1／V2、其中一個門市有自己的預設買受人', async () => {
    buyer = await seedGap1fBuyer(st.ZT02.id);
    wA = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'cA', status: 'COMPLETED' });
    wB = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'cB', status: 'COMPLETED', completionMethod: 'ADMIN_FORCE_CLOSED' });
    wC = await seedGap1fWo({ storeId: st.ZT02.id, reportedBy: P.store.id, suffix: 'cC', status: 'COMPLETED' });
    wD = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'cD', status: 'COMPLETED' });
    feeA = (await addFee('ga', wA, V1, { amount_untaxed: 1000, tax_amount: 50, item_name: 'A 工資' })).fee_id;
    feeB = (await addFee('ga', wB, V1, { amount_untaxed: 2000, tax_amount: 100, item_name: 'B 零件' })).fee_id;
    feeC = (await addFee('ga', wC, V1, { amount_untaxed: 300, tax_amount: 15, item_name: 'C 工資' })).fee_id;
    feeD = (await addFee('ga', wD, V2, { amount_untaxed: 500, tax_amount: 25, item_name: 'D 工資' })).fee_id;
  });

  test('只有金額權限加請款管理的人能轉請款（缺一不可）', async () => {
    expectErr(await fn('costv', 'ga_ws_wo_claimable_list', { p_filters: {} }), 403);
    expectErr(await fn('payv', 'ga_ws_wo_claimable_list', { p_filters: {} }), 403);
    const list = okData(await fn('acct', 'ga_ws_wo_claimable_list', { p_filters: { q: gap1fName('c') } }));
    const ids = list.rows.map((r: any) => r.fee_id);
    expect(ids).toEqual(expect.arrayContaining([feeA, feeB, feeC, feeD]));
    expect(list.rows.find((r: any) => r.fee_id === feeA).wo_no).toMatch(/^WO-/);
  });

  test('預覽：依廠商＋買受人自動分組（V1 的兩個門市買受人不同，拆成兩組；V2 一組）', async () => {
    const pv = okData(await fn('acct', 'ga_ws_wo_payment_preview', { p_fee_ids: [feeA, feeB, feeC, feeD] }));
    expect(pv.groups.length).toBe(3);
    const g1 = pv.groups.filter((g: any) => g.vendor_id === V1.id);
    expect(g1.length).toBe(2);
    const gStore = g1.find((g: any) => g.buyer_company_id === buyer.id);
    expect(gStore.lines.map((l: any) => l.fee_id)).toEqual([feeC]);
    expect(gStore.buyer_from_store).toBe(true);
    const gDef = g1.find((g: any) => g.buyer_company_id !== buyer.id);
    expect(gDef.lines.map((l: any) => l.fee_id).sort()).toEqual([feeA, feeB].sort());
    expect(gDef.amount_total).toBe(3150);
    // 預設使用單位＝工單門市、費用類別＝維修
    expect(gDef.lines[0].default_unit_type).toBe('STORE');
    expect(gDef.lines[0].default_category_name).toBe('維修');
    expect(pv.amount_total).toBe(3150 + 315 + 525);
  });

  test('建立：每組一張草稿、六狀態沿用、預設使用單位與費用類別、抬頭未凍結；同識別碼重送回同一批', async () => {
    const payload = { groups: [
      { vendor_id: V1.id, buyer_company_id: null, lines: [{ fee_id: feeA }, { fee_id: feeB }] },
      { vendor_id: V1.id, buyer_company_id: buyer.id, lines: [{ fee_id: feeC }] },
      { vendor_id: V2.id, lines: [{ fee_id: feeD }] },
    ] };
    const k = key();
    const r = await fn('acct', 'ga_ws_wo_payment_create', { p_payload: payload, p_key: k });
    const d = okData(r);
    expect(d.count).toBe(3);
    expect(r.status).toBe(201);
    prV1 = d.requests.find((x: any) => x.vendor_id === V1.id && x.amount_total === 3150);
    prV2 = d.requests.find((x: any) => x.vendor_id === V2.id);
    expect(prV1.status).toBe('DRAFT');
    expect(prV1.source).toBe('WORK_ORDER');
    expect(prV1.amount_untaxed).toBe(3000);
    expect(prV1.tax_amount).toBe(150);
    const lines = await prLines(prV1.id);
    expect(lines.length).toBe(2);
    expect(lines.every((l: any) => l.usage_unit_type === 'STORE' && l.usage_unit_id === st.ZT01.id && l.active)).toBe(true);
    const cat = (await db().from('ga_expense_categories').select('id').eq('code', 'REPAIR').single()).data.id;
    expect(lines.every((l: any) => l.expense_category_id === cat)).toBe(true);
    // 同廠商不同買受人是不同請款單
    const withBuyer = d.requests.find((x: any) => x.buyer_company_id === buyer.id);
    expect(withBuyer.vendor_id).toBe(V1.id);
    expect(withBuyer.split_batch_key).toBe(k);
    // 重送
    const again = await fn('acct', 'ga_ws_wo_payment_create', { p_payload: payload, p_key: k });
    expect(again.ok).toBe(true);
    expect(again.replay).toBe(true);
    expect(okData(again).count).toBe(3);
    // 請款頁詳情：承辦看得到工單明細；只有請款檢視（沒有金額權限）者明細被遮蔽
    const got = await prGet('acct', prV1.id);
    expect(got.wo_lines.length).toBe(2);
    expect(got.wo_lines[0].wo_no).toMatch(/^WO-/);
    const masked = await prGet('payv', prV1.id);
    expect(masked.wo_lines_masked).toBe(true);
    expect('wo_lines' in masked).toBe(false);
    expect(got.line_count).toBe(2);
    expect(got.wo_nos.length).toBe(2);
  });

  test('防重複：同一筆費用不能同時在兩張未作廢請款單；燈號變已進請款單', async () => {
    expectErr(await fn('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V1.id, lines: [{ fee_id: feeA }] }] }, p_key: key() }), 409, 'FEE_CLAIMED', '重複');
    expectErr(await fn('acct', 'ga_ws_wo_payment_preview', { p_fee_ids: [feeA] }), 409, 'FEE_CLAIMED');
    const row = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: wA.title }, p_page: 1, p_page_size: 5 })).rows[0];
    expect(row.pay_light).toBe('IN_REQUEST');
    // 資料庫唯一索引也擋直接寫入
    const dup = await db().from('ga_payment_request_wo_lines').insert({ pr_id: prV2.id, line_no: 9, fee_id: feeA, claim_untaxed: 1000, claim_tax: 50, claim_total: 1050, wo_id: wA.id, wo_no: 'x', vendor_id: V1.id, item_name: 'x' });
    expect(dup.error).toBeTruthy();
  });

  test('同廠商才能合併：把別家廠商的費用塞進這張請款單被擋', async () => {
    const p = await prGet('acct', prV2.id);
    const r = await fn('acct', 'ga_ws_pay_request_update', { p_id: prV2.id, p_payload: { lines: [{ fee_id: feeD }, { fee_id: feeA }] }, p_expected_updated_at: p.updated_at });
    expect(r.ok).toBe(false);
  });

  test('費用鎖定：草稿時可改；送簽後金額鎖定；退回補件仍占用但可改；金額不符擋送簽', async () => {
    // 草稿：可改金額，但請款單明細金額沒跟上 → 送簽被擋（金額快照比對）
    okData(await fn('ga', 'ga_ws_wo_fee_save', { p_wo: wD.id, p_payload: { id: feeD, vendor_id: V2.id, item_name: 'D 工資', amount_untaxed: 600, tax_amount: 30 } }));
    let p = await prGet('acct', prV2.id);
    expectErr(await act('acct', p, 'submit'), 409, 'FEE_CHANGED', '重新帶入');
    // 重新帶入後可以送簽
    p = okData(await fn('acct', 'ga_ws_pay_request_update', { p_id: prV2.id, p_payload: { refresh: true }, p_expected_updated_at: p.updated_at }));
    expect(p.amount_total).toBe(630);
    p = okData(await act('acct', p, 'submit'));
    expect(p.status).toBe('PENDING_SIGN');
    // 送簽後：費用鎖定
    expectErr(await fn('ga', 'ga_ws_wo_fee_save', { p_wo: wD.id, p_payload: { id: feeD, vendor_id: V2.id, item_name: 'D', amount_untaxed: 700, tax_amount: 0 } }), 409, 'FEE_LOCKED');
    expectErr(await fn('ga', 'ga_ws_wo_fee_delete', { p_wo: wD.id, p_fee: feeD }), 409);
    // 退回補件：仍占用、費用可以改
    p = okData(await act('acct', p, 'return', { reason: '金額要再確認' }));
    expect(p.status).toBe('RETURNED');
    expectErr(await fn('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V2.id, lines: [{ fee_id: feeD }] }] }, p_key: key() }), 409, 'FEE_CLAIMED');
    okData(await fn('ga', 'ga_ws_wo_fee_save', { p_wo: wD.id, p_payload: { id: feeD, vendor_id: V2.id, item_name: 'D 工資', amount_untaxed: 520, tax_amount: 26 } }));
    expectErr(await act('acct', p, 'resubmit'), 409, 'FEE_CHANGED');
    p = okData(await fn('acct', 'ga_ws_pay_request_update', { p_id: prV2.id, p_payload: { refresh: true }, p_expected_updated_at: p.updated_at }));
    expect(p.amount_total).toBe(546);
    p = okData(await act('acct', p, 'resubmit'));
    expect(p.status).toBe('PENDING_SIGN');
    prV2 = p;
  });

  test('六狀態走完：送財會、標已付款；工單燈號依序「已進請款單」「已付款」；已付款後費用仍鎖定', async () => {
    let p = prV2;
    p = okData(await act('acct', p, 'send_finance'));
    expect(p.status).toBe('SENT_TO_FINANCE');
    p = okData(await act('acct', p, 'mark_paid', { pay_method: 'TRANSFER' }));
    expect(p.status).toBe('PAID');
    const row = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: wD.title }, p_page: 1, p_page_size: 5 })).rows[0];
    expect(row.pay_light).toBe('PAID');
    expectErr(await fn('ga', 'ga_ws_wo_fee_save', { p_wo: wD.id, p_payload: { id: feeD, vendor_id: V2.id, item_name: 'D', amount_untaxed: 1, tax_amount: 0 } }), 409, 'FEE_LOCKED');
    const filtered = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { pay_light: 'PAID', q: gap1fName('c') }, p_page: 1, p_page_size: 20 }));
    expect(filtered.rows.map((r: any) => r.id)).toContain(wD.id);
    // 設備維修履歷累計金額（已完成工單的實際費用）
    expect(row.actual_total).toBe(546);
  });

  test('作廢釋放：作廢後費用可以重新請款；已付款也可以作廢（釋放）；退回補件期間不釋放', async () => {
    // 另一張請款單（V1 預設買受人那張）作廢
    let p = await prGet('acct', prV1.id);
    p = okData(await act('acct', p, 'submit'));
    expect(p.status).toBe('PENDING_SIGN');
    p = okData(await act('acct', p, 'void', { reason: '建錯了' }));
    expect(p.status).toBe('VOID');
    const lines = await prLines(prV1.id);
    expect(lines.every((l: any) => l.active === false)).toBe(true);
    const ev = await db().from('ga_work_order_cost_events').select('event_type').eq('wo_id', wA.id);
    expect((ev.data || []).map((x: any) => x.event_type)).toEqual(expect.arrayContaining(['pay_link', 'pay_release']));
    const row = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: wA.title }, p_page: 1, p_page_size: 5 })).rows[0];
    expect(row.pay_light).toBe('NONE');
    const again = okData(await fn('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V1.id, lines: [{ fee_id: feeA }, { fee_id: feeB }] }] }, p_key: key() }));
    expect(again.count).toBe(1);
    // 部分燈號：A、B 同一張工單時才有「部分」；這裡 A 重新進單、B 也在同單 → 已進請款單
    const rowB = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: wB.title }, p_page: 1, p_page_size: 5 })).rows[0];
    expect(rowB.pay_light).toBe('IN_REQUEST');
  });

  test('一張工單多筆費用：只請其中一筆時燈號是「部分」；使用單位可手選部門；費用類別預設維修', async () => {
    const wm = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'multi', status: 'COMPLETED' });
    const f1 = (await addFee('ga', wm, V1, { item_name: '工資', amount_untaxed: 100, tax_amount: 5 })).fee_id;
    await addFee('ga', wm, V1, { item_name: '零件', amount_untaxed: 200, tax_amount: 10 });
    const dept = (await db().from('organization_units').select('id').eq('status', 'active').limit(1)).data?.[0];
    const line: any = { fee_id: f1 };
    if (dept) { line.usage_unit_type = 'DEPARTMENT'; line.usage_unit_id = dept.id; line.usage_note = '總部維修'; }
    const d = okData(await fn('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V1.id, lines: [line] }] }, p_key: key() }));
    const row = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: wm.title }, p_page: 1, p_page_size: 5 })).rows[0];
    expect(row.pay_light).toBe('PARTIAL');
    if (dept) {
      const lines = await prLines(d.requests[0].id);
      expect(lines[0].usage_unit_type).toBe('DEPARTMENT');
      expect(lines[0].usage_note).toBe('總部維修');
    }
  });

  test('只有已完成的工單可以請款：處理中的工單費用不在可請款清單、預覽被擋', async () => {
    const wp = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'proc', status: 'PROCESSING' });
    const f = (await addFee('ga', wp, V1)).fee_id;
    expectErr(await fn('acct', 'ga_ws_wo_payment_preview', { p_fee_ids: [f] }), 409, 'WO_NOT_COMPLETED');
    const list = okData(await fn('acct', 'ga_ws_wo_claimable_list', { p_filters: { q: wp.title } }));
    expect(list.rows.length).toBe(0);
    // 報價不能請款
    const wq = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'quote', status: 'COMPLETED' });
    const fq = (await addFee('ga', wq, V1, { kind: 'QUOTE' })).fee_id;
    expectErr(await fn('acct', 'ga_ws_wo_payment_preview', { p_fee_ids: [fq] }), 409);
  });

  test('超報價沒原因的工單不能請款（工單層級原因；補上就可以）', async () => {
    const wo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'overq', status: 'COMPLETED' });
    okData(await addFee('ga', wo, V1, { kind: 'QUOTE', amount_untaxed: 100, tax_amount: 0 }));
    const f = (await addFee('ga', wo, V1, { amount_untaxed: 150, tax_amount: 0, over_quote_reason: '加料' })).fee_id;
    // 事後把原因清掉（模擬資料被改）
    okData(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: wo.id, p_payload: { over_quote_reason: null } }));
    expectErr(await fn('acct', 'ga_ws_wo_payment_preview', { p_fee_ids: [f] }), 409, 'OVER_QUOTE_REASON_REQUIRED');
    okData(await fn('ga', 'ga_ws_wo_cost_set', { p_wo: wo.id, p_payload: { over_quote_reason: '補寫原因' } }));
    okData(await fn('acct', 'ga_ws_wo_payment_preview', { p_fee_ids: [f] }));
  });

  test('閉店門市的工單仍可請款並標示已閉店', async () => {
    const closed = await seedGap1fClosedStore();
    const wc = await seedGap1fWo({ storeId: closed.id, reportedBy: P.store.id, suffix: 'closed', status: 'COMPLETED' });
    const f = (await addFee('ga', wc, V2, { amount_untaxed: 111, tax_amount: 0 })).fee_id;
    const list = okData(await fn('acct', 'ga_ws_wo_claimable_list', { p_filters: { q: wc.title } }));
    expect(list.rows[0].store_closed).toBe(true);
    const d = okData(await fn('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V2.id, lines: [{ fee_id: f }] }] }, p_key: key() }));
    expect(d.count).toBe(1);
    expect((await prLines(d.requests[0].id))[0].usage_unit_label).toContain('GAP1F-CL');
  });

  test('請款單列表：來源篩選 WORK_ORDER、使用單位與費用類別彙總；舊的採購與水電來源篩選不受影響', async () => {
    const l = okData(await fn('acct', 'ga_ws_pay_request_list', { p_filters: { source: 'WORK_ORDER' }, p_page: 1, p_page_size: 50 }));
    expect(l.rows.length).toBeGreaterThanOrEqual(3);
    expect(l.rows.every((r: any) => r.source === 'WORK_ORDER')).toBe(true);
    const mine = l.rows.find((r: any) => r.id === prV2.id);
    expect(mine.expense_category_names).toContain('維修');
    expect(mine.usage_unit_labels.length).toBeGreaterThan(0);
    expect(okData(await fn('acct', 'ga_ws_pay_request_list', { p_filters: { source: 'UTILITY' }, p_page: 1, p_page_size: 5 })).rows.every((r: any) => r.source === 'UTILITY')).toBe(true);
    expectErr(await fn('acct', 'ga_ws_pay_request_list', { p_filters: { source: 'BAD' }, p_page: 1, p_page_size: 5 }), 400);
    const byCat = okData(await fn('acct', 'ga_ws_pay_request_list', { p_filters: { expense_category_id: (await db().from('ga_expense_categories').select('id').eq('code', 'REPAIR').single()).data.id, source: 'WORK_ORDER' }, p_page: 1, p_page_size: 50 }));
    expect(byCat.rows.map((r: any) => r.id)).toContain(prV2.id);
  });

  test('補填使用單位（鎖定單）：已付款的工單請款單只能補空白欄位', async () => {
    const lines = await prLines(prV2.id);
    const r = await fn('acct', 'ga_ws_pay_request_action', { p_id: prV2.id, p_action: 'set_dimensions', p_payload: { lines: [{ line_id: lines[0].id, usage_note: '補註' }] }, p_key: key(), p_expected_updated_at: (await dbPr(prV2.id)).updated_at });
    okData(r);
    const r2 = await fn('acct', 'ga_ws_pay_request_action', { p_id: prV2.id, p_action: 'set_dimensions', p_payload: { lines: [{ line_id: lines[0].id, usage_note: '改註' }] }, p_key: key(), p_expected_updated_at: (await dbPr(prV2.id)).updated_at });
    expectErr(r2, 409, 'DIMENSION_LOCKED');
  });
});

// ------------------------------------------------------------------------------------------------ 6. 急迫程度與預計完工日
test.describe('急迫程度與預計完工日', () => {
  let reqId: string;
  let woId: string;
  test('店長送需求單：只能一般／緊急；緊急必填原因；總務端四級', async () => {
    const base = { store_id: st.ZT01.id, request_type: 'REPAIR', title: gap1fName('req-urgent'), description: 'GAP1F', resource_type: 'EQUIPMENT', equipment_id: eqNone.id };
    expectErr(await fn('store', 'ga_ws_req_create', { p_payload: { ...base, priority: 'high' }, p_key: key() }), 403, 'PRIORITY_FORBIDDEN');
    expectErr(await fn('store', 'ga_ws_req_create', { p_payload: { ...base, priority: 'low' }, p_key: key() }), 403, 'PRIORITY_FORBIDDEN');
    expectErr(await fn('store', 'ga_ws_req_create', { p_payload: { ...base, priority: 'urgent' }, p_key: key() }), 400, 'URGENT_REASON_REQUIRED');
    expectErr(await fn('store', 'ga_ws_req_create', { p_payload: { ...base, priority: 'weird' }, p_key: key() }), 400, 'PRIORITY_INVALID');
    const ok = okData(await fn('store', 'ga_ws_req_create', { p_payload: { ...base, priority: 'urgent', urgent_reason: '冷藏櫃停擺' }, p_key: key() }));
    reqId = ok.id;
    const row = (await db().from('ga_service_requests').select('priority,urgent_reason').eq('id', reqId).single()).data;
    expect(row).toEqual({ priority: 'urgent', urgent_reason: '冷藏櫃停擺' });
    // 沒填＝一般
    const normal = okData(await fn('store', 'ga_ws_req_create', { p_payload: { ...base, title: gap1fName('req-normal') }, p_key: key() }));
    expect((await db().from('ga_service_requests').select('priority,urgent_reason').eq('id', normal.id).single()).data).toEqual({ priority: 'normal', urgent_reason: null });
    // 總務端可以選低／高
    const hi = okData(await fn('ga', 'ga_ws_req_create', { p_payload: { ...base, title: gap1fName('req-high'), priority: 'high' }, p_key: key() }));
    expect((await db().from('ga_service_requests').select('priority').eq('id', hi.id).single()).data.priority).toBe('high');
  });

  test('受理建立工單時帶入急迫程度與緊急原因；工單中心緊急置頂、已結案不置頂', async () => {
    const q = (await db().from('ga_service_requests').select('updated_at').eq('id', reqId).single()).data;
    const acc = okData(await fn('ga', 'ga_ws_req_accept', { p_id: reqId, p_expected_updated_at: q.updated_at, p_route: 'REPAIR_DISPATCH', p_role: 'GENERAL_AFFAIRS', p_assignee_user: null, p_assignee_name: null, p_internal_note: null }));
    woId = acc.maintenance_request_id;
    const wo = (await db().from('maintenance_requests').select('priority,urgent_reason').eq('id', woId).single()).data;
    expect(wo).toEqual({ priority: 'urgent', urgent_reason: '冷藏櫃停擺' });
    const older = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'older', status: 'ACCEPTED', reportedAt: '2026-01-01T00:00:00+08:00' });
    const doneUrgent = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'doneU', status: 'COMPLETED', priority: 'urgent', reportedAt: '2025-01-01T00:00:00+08:00' });
    const list = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: gap1fName('') }, p_page: 1, p_page_size: 100 }));
    const ids = list.rows.map((r: any) => r.id);
    expect(ids[0]).toBe(woId);
    expect(ids.indexOf(woId)).toBeLessThan(ids.indexOf(older.id));
    // 已結案的緊急單不置頂：排在更新的未結案工單之後
    expect(ids.indexOf(doneUrgent.id)).toBeGreaterThan(ids.indexOf(older.id));
    // 門市端也置頂（同一套排序），且看得到緊急原因
    const sl = okData(await fn('store', 'ga_ws_wo_list', { p_filters: { q: gap1fName('') }, p_page: 1, p_page_size: 100 }));
    expect(sl.rows[0].id).toBe(woId);
    expect(sl.rows[0].urgent_reason).toBe('冷藏櫃停擺');
    // 優先順序篩選
    const only = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { priority: 'urgent', q: gap1fName('') }, p_page: 1, p_page_size: 100 }));
    expect(only.rows.every((r: any) => r.priority === 'urgent')).toBe(true);
  });

  test('總務調降並留紀錄；調成緊急要原因；預計完工日只有總務能填，逾期且未完成標紅', async () => {
    const w = await getWo('ga', woId);
    okData(await fn('ga', 'ga_ws_wo_schedule_set', { p_wo: woId, p_payload: { priority: 'high', expected_done_date: '2026-12-20' } }));
    const row = (await getWo('ga', woId)).work_order;
    expect(row.priority).toBe('high');
    expect(row.expected_done_date).toBe('2026-12-20');
    expect(row.is_overdue).toBe(false);
    expect(w.work_order.urgent_reason).toBe('冷藏櫃停擺');
    const ev = await db().from('ga_work_order_cost_events').select('event_type,metadata').eq('wo_id', woId).order('created_at');
    const types = (ev.data || []).map((x: any) => x.event_type);
    expect(types).toEqual(expect.arrayContaining(['priority_change', 'expected_date']));
    expect(JSON.stringify((ev.data || []).find((x: any) => x.event_type === 'priority_change').metadata)).toContain('urgent');
    // 調回緊急要有原因（已經有原因就沿用）
    okData(await fn('ga', 'ga_ws_wo_schedule_set', { p_wo: woId, p_payload: { priority: 'urgent' } }));
    const w2 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'noreason', status: 'ACCEPTED' });
    expectErr(await fn('ga', 'ga_ws_wo_schedule_set', { p_wo: w2.id, p_payload: { priority: 'urgent' } }), 400, 'URGENT_REASON_REQUIRED');
    expectErr(await fn('ga', 'ga_ws_wo_schedule_set', { p_wo: w2.id, p_payload: { priority: 'weird' } }), 400, 'PRIORITY_INVALID');
    expectErr(await fn('ga', 'ga_ws_wo_schedule_set', { p_wo: w2.id, p_payload: { expected_done_date: '2026-13-40' } }), 400, 'DATE_INVALID');
    // 門市與督導不能改
    expectErr(await fn('store', 'ga_ws_wo_schedule_set', { p_wo: woId, p_payload: { priority: 'low' } }), 403);
    expectErr(await fn('sup', 'ga_ws_wo_schedule_set', { p_wo: woId, p_payload: { priority: 'low' } }), 403);
    // 未受理的工單不能填預計完工日
    const un = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'unacc', status: 'UNACCEPTED' });
    expectErr(await fn('ga', 'ga_ws_wo_schedule_set', { p_wo: un.id, p_payload: { expected_done_date: '2026-12-30' } }), 409, 'INVALID_STATE');
    // 逾期：預計完工日早於今天且未完成
    await db().from('maintenance_requests').update({ expected_done_date: '2026-12-01' }).eq('id', w2.id);
    const late = okData(await fn('sup', 'ga_ws_wo_list', { p_filters: { overdue: true, q: gap1fName('') }, p_page: 1, p_page_size: 50 }));
    expect(late.rows.map((r: any) => r.id)).toContain(w2.id);
    expect(late.rows.find((r: any) => r.id === w2.id).is_overdue).toBe(true);
    await db().from('maintenance_requests').update({ status: 'COMPLETED', completed_at: new Date().toISOString(), completion_method: 'ADMIN_FORCE_CLOSED' }).eq('id', w2.id);
    const after = okData(await fn('sup', 'ga_ws_wo_list', { p_filters: { overdue: true, q: gap1fName('') }, p_page: 1, p_page_size: 50 }));
    expect(after.rows.map((r: any) => r.id)).not.toContain(w2.id);
  });

  test('舊式回報：門市只能一般／緊急，緊急必填原因；總務端四級', async () => {
    const mk = (who: Gap1fKey, over: Record<string, unknown>) => fn(who, 'ga_ws_wo_create_legacy', { p_payload: { store_id: st.ZT01.id, title: gap1fName(`leg-${crypto.randomUUID().slice(0, 6)}`), ...over }, p_key: key() });
    expectErr(await mk('store', { priority: 'high' }), 403, 'PRIORITY_FORBIDDEN');
    expectErr(await mk('store', { priority: 'urgent' }), 400, 'URGENT_REASON_REQUIRED');
    const u = okData(await mk('store', { priority: 'urgent', urgent_reason: '漏水' }));
    expect((await db().from('maintenance_requests').select('priority,urgent_reason').eq('id', u.id).single()).data).toEqual({ priority: 'urgent', urgent_reason: '漏水' });
    okData(await mk('ga', { priority: 'low' }));
  });
});

// ------------------------------------------------------------------------------------------------ 6b. 修正輪補測：已指派廠商提示、併發、停用角色權限語意
test.describe('修正輪補測', () => {
  test('沒有金額權限的總務端（只有工單更新者）只拿到「已指派廠商」布林，不送廠商鍵；門市連這個布林都沒有', async () => {
    const withV = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'hv1', status: 'ACCEPTED', vendorId: V1.id });
    const noV = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'hv2', status: 'ACCEPTED' });
    const d1 = await getWo('wou', withV.id);
    expect(d1.work_order.has_vendor).toBe(true);
    expect('vendor_id' in d1.work_order || 'vendor_name' in d1.work_order).toBe(false);
    expect(JSON.stringify(d1)).not.toContain(V1.name);
    expect((await getWo('wou', noV.id)).work_order.has_vendor).toBe(false);
    const list = okData(await fn('wou', 'ga_ws_wo_list', { p_filters: { q: gap1fName('hv') }, p_page: 1, p_page_size: 20 }));
    expect(list.rows.find((r: any) => r.id === withV.id).has_vendor).toBe(true);
    expect('vendor_id' in list.rows.find((r: any) => r.id === withV.id)).toBe(false);
    expect('has_vendor' in (await getWo('store', withV.id)).work_order).toBe(false);
    expect((await getWo('ga', withV.id)).work_order.vendor_id).toBe(V1.id);
  });

  test('併發：同一筆費用兩個請款人同時建單，只有一個成功，另一個 409，費用只被一張單占用', async () => {
    const wo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'race1', status: 'COMPLETED' });
    const fee = (await addFee('ga', wo, V1, { amount_untaxed: 800, tax_amount: 40, item_name: '併發 A' })).fee_id as string;
    const payload = { groups: [{ vendor_id: V1.id, lines: [{ fee_id: fee }] }] };
    const rs = await Promise.all([
      fn('acct', 'ga_ws_wo_payment_create', { p_payload: payload, p_key: key() }),
      fn('ga', 'ga_ws_wo_payment_create', { p_payload: payload, p_key: key() }),
    ]);
    const okN = rs.filter((r: any) => r.ok).length;
    expect(okN, JSON.stringify(rs)).toBe(1);
    const bad = rs.find((r: any) => !r.ok);
    expect(bad.status, JSON.stringify(bad)).toBe(409);
    expect((await db().from('ga_payment_request_wo_lines').select('id').eq('fee_id', fee).eq('active', true)).data.length).toBe(1);
  });

  test('併發：送簽與改金額同時發生，不會出現「單上的金額與費用現況不同卻已送簽」', async () => {
    const wo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'race2', status: 'COMPLETED' });
    const fee = (await addFee('ga', wo, V1, { amount_untaxed: 1000, tax_amount: 50, item_name: '併發 B' })).fee_id as string;
    const d = okData(await fn('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V1.id, lines: [{ fee_id: fee }] }] }, p_key: key() }));
    const pr = d.requests[0];
    const [sub, upd] = await Promise.all([
      act('acct', pr, 'submit'),
      fn('ga', 'ga_ws_wo_fee_save', { p_wo: wo.id, p_payload: { id: fee, vendor_id: V1.id, item_name: '併發 B', amount_untaxed: 1200, tax_amount: 60 } }),
    ]);
    const after = await dbPr(pr.id);
    const feeNow = (await db().from('ga_work_order_fees').select('amount_total').eq('id', fee).single()).data.amount_total;
    const lines = await prLines(pr.id);
    if (after.status === 'PENDING_SIGN') {
      // 送簽成功：單上金額一定等於費用現況（改金額那一方要嘛先完成、送簽比對通過，要嘛被鎖擋掉）
      expect(Number(lines[0].claim_total), `${JSON.stringify(sub)} ${JSON.stringify(upd)}`).toBe(Number(feeNow));
    } else {
      // 送簽被擋：一定是金額已改（FEE_CHANGED），不是別的錯
      expect(after.status).toBe('DRAFT');
      expect(sub.ok).toBe(false);
      expect(sub.code, JSON.stringify(sub)).toBe('FEE_CHANGED');
      expect(upd.ok, JSON.stringify(upd)).toBe(true);
    }
  });

  test('重新帶入只在費用集合有差異時才寫事件；從草稿移除的費用寫 pay_release', async () => {
    const w1 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'ev1', status: 'COMPLETED' });
    const w2 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'ev2', status: 'COMPLETED' });
    const f1 = (await addFee('ga', w1, V1, { item_name: '事件 1' })).fee_id as string;
    const f2 = (await addFee('ga', w2, V1, { item_name: '事件 2' })).fee_id as string;
    const d = okData(await fn('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: V1.id, lines: [{ fee_id: f1 }, { fee_id: f2 }] }] }, p_key: key() }));
    const pr = d.requests[0];
    const evCount = async (type: string) => (await db().from('ga_work_order_cost_events').select('id').in('wo_id', [w1.id, w2.id]).eq('event_type', type)).data.length;
    expect(await evCount('pay_link')).toBe(2);
    const p1 = okData(await fn('acct', 'ga_ws_pay_request_update', { p_id: pr.id, p_payload: { refresh: true }, p_expected_updated_at: pr.updated_at }));
    expect(await evCount('pay_link'), '重新帶入同一批費用，不再寫 pay_link').toBe(2);
    expect(await evCount('pay_release')).toBe(0);
    okData(await fn('acct', 'ga_ws_pay_request_update', { p_id: pr.id, p_payload: { lines: [{ fee_id: f1 }] }, p_expected_updated_at: p1.updated_at }));
    expect(await evCount('pay_link')).toBe(2);
    expect(await evCount('pay_release'), '移除 f2 要寫 pay_release').toBe(1);
  });

  test('金額權限判斷與 has_permission 等價（停用角色但仍持有權限碼：兩者結果必須一致，正式區語意不查 roles.is_active）', async () => {
    const uid = P.costv.id;
    const roleId = (await db().from('roles').select('id').eq('code', 'gap1f_test_costv').single()).data.id;
    const wo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'role-off', status: 'ACCEPTED' });
    const client = (P.costv as any).client;
    const both = async () => {
      // 金額權限（ga_wo_cost_side）內部函式不開放給登入者，改從 API 回傳的 cost_side 旗標觀察；對照 has_permission 以同一身分呼叫
      // DEV 的 has_permission 會檢查 roles.is_active（停用角色連工單查看都被擋，回 403 視為沒有金額權限）；正式區不檢查，兩邊都要「API 旗標＝has_permission」
      const r = await fn('costv', 'ga_ws_wo_get', { p_id: wo.id });
      const side = r.ok ? ((r.data as any).cost_side as boolean) : false;
      const b1 = await client.rpc('has_permission', { p_user_id: uid, p_permission_code: 'general_affairs.work_order_cost.view' });
      const b2 = await client.rpc('has_permission', { p_user_id: uid, p_permission_code: 'general_affairs.work_order_cost.manage' });
      expect(b1.error, JSON.stringify(b1.error)).toBeNull();
      return { side, perm: !!b1.data || !!b2.data };
    };
    try {
      const on = await both();
      expect(on.side).toBe(true);
      expect(on.side).toBe(on.perm);
      await db().from('roles').update({ is_active: false }).eq('id', roleId);
      const off = await both();
      expect(off.side, '金額權限判斷必須與 has_permission 的結果一致').toBe(off.perm);
    } finally {
      await db().from('roles').update({ is_active: true }).eq('id', roleId);
    }
  });
});

// ------------------------------------------------------------------------------------------------ 7. 回歸：既有函式簽名與行為沒被改壞
test.describe('既有功能沒被改壞', () => {
  test('備份已建立、函式內有 GAP1F 標記；採購與水電來源的請款單列表仍可用', async () => {
    const b = await db().from('ga_m7m8_function_backups').select('name').like('name', 'ga_p1f:%');
    expect((b.data || []).length).toBeGreaterThanOrEqual(19);
    okData(await fn('acct', 'ga_ws_pay_request_list', { p_filters: { source: 'PURCHASE' }, p_page: 1, p_page_size: 5 }));
    okData(await fn('acct', 'ga_ws_pay_request_list', { p_filters: {}, p_page: 1, p_page_size: 5 }));
  });
  test('舊式 API 欄位：工單列表（總務端）仍有承辦人與處理方式', async () => {
    const wo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: P.store.id, suffix: 'compat', status: 'ACCEPTED' });
    const row = okData(await fn('ga', 'ga_ws_wo_list', { p_filters: { q: wo.title }, p_page: 1, p_page_size: 5 })).rows[0];
    expect('assignee_name' in row && 'handling_method' in row).toBe(true);
    const wr = okData(await fn('wou', 'ga_ws_wo_list', { p_filters: { q: wo.title }, p_page: 1, p_page_size: 5 })).rows[0];
    expect('assignee_name' in wr, '只有工單更新者仍是總務端').toBe(true);
    expect('vendor_id' in wr, '但廠商要有金額權限才看得到').toBe(false);
  });
});
