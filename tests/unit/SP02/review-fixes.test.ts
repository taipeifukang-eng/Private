import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEMPLATE,
  calcPeriod,
  calcStoreMonth,
  planPickToggle,
} from '@/lib/workspace/supervisor-pnl/calc';
import { parseSaveBody, parseSupBody } from '@/lib/workspace/supervisor-pnl/api-rules';
import type { HqMonth, StoreMonthRow, SupMonth } from '@/lib/workspace/supervisor-pnl/types';

const ctx = { year: 2027, template: DEFAULT_TEMPLATE };
const hq = (): HqMonth => ({ daily_gp: 35000, revenue_json: 3390000, days: 31, gross_margin_pct: 32, event_revenue: 0, opening_date: '2016-12-14', is_new: false });
const sup = (over: Partial<SupMonth> = {}): SupMonth => ({
  supervisor_label: '測試', daily_gp: 31000, gp_file: 961000, file_days: 31, one_off: 0, revenue_file: 3003125,
  revenue_source: 'file', implied_margin: 961000 / 3003125, rx_general: 0, rx_chronic: 0, hc_pharmacist: 1, hc_staff: 1,
  hc_admin: 0, hc_parttime: 0, overtime: 0, bonus: 0, rent_house: 1000, rent_other: 0, rent_source: 'file',
  repair: null, marketing: null, entertainment: null, stationery: null, issues: [], ...over,
});
const row = (over: Partial<StoreMonthRow> = {}): StoreMonthRow => ({
  store_id: 's1', month: 1, hq: hq(), sup: sup(), manual: null, fixed_override: null, pick_revenue: null, pick_gp: null, ...over,
});
const UUID = '11111111-1111-4111-8111-111111111111';

describe('審查修正：補改語意', () => {
  it('補改檔內毛利額優先於日均', () => {
    const l = calcStoreMonth(row({ manual: { gp_file: 1_000_000 } }), 'sup', ctx)!;
    expect(l.gp).toBe(1_000_000);
  });
  it('補改隱含毛利率：推算型與暫估型營業額都跟著變', () => {
    const est = row({ sup: sup({ revenue_file: null, revenue_source: 'estimated', implied_margin: null }), manual: { implied_margin: 0.3 } });
    const l = calcStoreMonth(est, 'sup', ctx)!;
    expect(l.revenue).toBeCloseTo(l.gp / 0.3, 4);
    expect(l.marks.estimated).toBe(0);
    expect(l.marks.derived).toBe(1);
  });
  it('補改檔內營業額是當月絕對值，不再依天數縮放', () => {
    const r = row({ month: 2, hq: { ...hq(), days: 28 }, sup: sup({ file_days: 31 }), manual: { revenue_file: 2_000_000 } });
    expect(calcStoreMonth(r, 'sup', ctx)!.revenue).toBe(2_000_000);
  });
  it('補改日均後，推算型營業額跟著毛利額變', () => {
    const base = sup({ revenue_source: 'derived', implied_margin: 0.32 });
    const l = calcStoreMonth(row({ sup: base, manual: { daily_gp: 40000 } }), 'sup', ctx)!;
    expect(l.revenue).toBeCloseTo((40000 * 31) / 0.32, 2);
  });
});

describe('審查修正：彙總與標示', () => {
  it('沒有督導資料的店月不灌入督導欄天數', () => {
    const rows = [row(), row({ store_id: 's2', sup: null })];
    const l = calcPeriod(rows, 'sup', ctx);
    expect(l.days).toBe(31);
    expect(l.daily).toBeCloseTo(l.gp / 31, 4);
  });
  it('單店單月日均不含一次性加項', () => {
    const l = calcStoreMonth(row({ sup: sup({ one_off: 300000 }) }), 'sup', ctx)!;
    expect(l.daily).toBeCloseTo(31000, 4);
  });
  it('例外標示：與範本相同的值不算例外', () => {
    const same = calcStoreMonth(row({ fixed_override: { utilities: DEFAULT_TEMPLATE.utilities } }), 'sup', ctx)!;
    expect(same.marks.exception).toBe(0);
    const diff = calcStoreMonth(row({ fixed_override: { utilities: 99999 } }), 'sup', ctx)!;
    expect(diff.marks.exception).toBe(1);
  });
});

describe('審查修正：點選只算有資料的一側', () => {
  const rows = [row({ store_id: 'a', hq: null }), row({ store_id: 'b', sup: null, manual: null }), row({ store_id: 'c' })];
  it('沒有總部資料的店月不能寫成採總部，沒有督導資料的不能寫成採督導', () => {
    const hqOps = planPickToggle(rows, 2027, { storeIds: ['a', 'b', 'c'], months: [1] }, 'margin', 'hq');
    expect(new Set(hqOps.map((o) => o.store_id))).toEqual(new Set(['b', 'c']));
    const supOps = planPickToggle(rows, 2027, { storeIds: ['a', 'b', 'c'], months: [1] }, 'gp', 'sup');
    expect(new Set(supOps.map((o) => o.store_id))).toEqual(new Set(['a', 'c']));
  });
  it('督導數字已變更的格子仍可單店重新點選（已全選同側＝取消）', () => {
    const r = [row({ pick_revenue: 'sup', pick_gp: 'sup', sup_changed_after_pick: true })];
    const ops = planPickToggle(r, 2027, { storeIds: ['s1'], months: [1] }, 'margin', 'sup');
    expect(ops).toHaveLength(1);
    expect(ops[0].value).toBeNull();
  });
});

describe('審查修正：API 驗證', () => {
  const op = (key: string) => ({ year: 2099, version: 1, ops: [{ type: 'pick', store_id: UUID, month: 1, key, value: 'hq' }] });
  it('點選 key 為原型鏈名稱時回 400', () => {
    for (const k of ['constructor', 'toString', '__proto__']) expect(() => parseSaveBody(op(k))).toThrow(/點選的項目/);
    // 營業額不可點：不再接受 revenue／pick_revenue；毛利率用 margin（RPC 鍵名仍是 revenue＝資料庫欄位 pick_revenue）
    expect(() => parseSaveBody(op('revenue'))).toThrow(/點選的項目/);
    expect(parseSaveBody(op('margin')).ops[0].key).toBe('revenue');
  });
  it('督導列的欄位型別錯誤時回 400', () => {
    const body = (s: unknown) => ({ year: 2099, label: '測試', file: { file_name: 'a.xlsx' }, rows: [{ store_id: UUID, month: 1, sup: s }] });
    expect(() => parseSupBody(body({ daily_gp: 'abc' }))).toThrow(/必須是數字/);
    expect(() => parseSupBody(body({ issues: 5 }))).toThrow(/issues/);
    expect(() => parseSupBody(body({ daily_gp: 100, issues: ['A'] }))).not.toThrow();
  });
});
