import { describe, expect, it } from 'vitest';
import {
  ALL_MONTHS,
  DEFAULT_TEMPLATE,
  buildLockSnapshot,
  calcPeriod,
  calcSelection,
  calcStoreMonth,
  effectiveDays,
  eventBonus,
  hqMargin,
  pickableCells,
  supMargin,
  hqRevenue,
  isMonthVisible,
  listUndecided,
  normalizeTemplate,
  planPickToggle,
  progressStats,
  quarterMonths,
  sumLines,
} from '@/lib/workspace/supervisor-pnl/calc';
import * as calcModule from '@/lib/workspace/supervisor-pnl/calc';
import { PNL_ROWS, rowValue } from '@/lib/workspace/supervisor-pnl/rows';
import type { HqMonth, StoreMonthRow, SupMonth } from '@/lib/workspace/supervisor-pnl/types';

const ctx = { year: 2027, template: DEFAULT_TEMPLATE };

function hq(over: Partial<HqMonth> = {}): HqMonth {
  return {
    daily_gp: 35000,
    revenue_json: 3390000,
    days: 31,
    gross_margin_pct: 32,
    event_revenue: 0,
    opening_date: '2016-12-14',
    is_new: false,
    ...over,
  };
}

function sup(over: Partial<SupMonth> = {}): SupMonth {
  return {
    supervisor_label: '測試督導',
    daily_gp: 31000,
    gp_file: 961000,
    file_days: 31,
    one_off: 0,
    revenue_file: 3003125,
    revenue_source: 'file',
    implied_margin: 961000 / 3003125,
    rx_general: 190,
    rx_chronic: 1200,
    hc_pharmacist: 2,
    hc_staff: 4,
    hc_admin: 1,
    hc_parttime: 1,
    overtime: 10000,
    bonus: 5000,
    rent_house: 80000,
    rent_other: 2000,
    rent_source: 'file',
    repair: null,
    marketing: null,
    entertainment: null,
    stationery: null,
    issues: [],
    ...over,
  };
}

function row(over: Partial<StoreMonthRow> = {}): StoreMonthRow {
  return {
    store_id: 's1',
    month: 1,
    hq: hq(),
    sup: sup(),
    manual: null,
    fixed_override: null,
    pick_revenue: null,
    pick_gp: null,
    ...over,
  };
}

describe('總部欄', () => {
  it('營業天數 D = JSON 天數時，總部營業額恰為 JSON 的月營業額', () => {
    const l = calcStoreMonth(row(), 'hq', ctx)!;
    expect(l.revenue).toBeCloseTo(3390000, 6);
    expect(l.gp).toBe(35000 * 31);
    expect(l.days).toBe(31);
    expect(l.daily).toBeCloseTo(35000, 6);
    expect(l.gpMargin).toBeCloseTo((35000 * 31) / 3390000, 9);
  });

  it('D 改變時營業額 = mt×D÷gm + (R − mt×md÷gm)，活動加成保留', () => {
    // 南港 4 月：基礎 + 活動加成
    const h = hq({ daily_gp: 39000, revenue_json: 3960000, days: 30, gross_margin_pct: 33.7, event_revenue: 600000 });
    const gm = 0.337;
    const bonus = 3960000 - (39000 * 30) / gm;
    expect(hqRevenue(h, 30)).toBeCloseTo(3960000, 6);
    expect(hqRevenue(h, 28)).toBeCloseTo((39000 * 28) / gm + bonus, 6);
    const l = calcStoreMonth(row({ month: 4, hq: h }), 'hq', ctx)!;
    expect(l.marks.event).toBe(1);
    expect(calcStoreMonth(row({ hq: hq() }), 'hq', ctx)!.marks.event).toBe(0);
  });

  it('總部毛利額不加活動加成', () => {
    const h = hq({ event_revenue: 600000, revenue_json: 4000000 });
    expect(calcStoreMonth(row({ hq: h }), 'hq', ctx)!.gp).toBe(35000 * 31);
  });

  it('沒有總部資料時總部欄為 null', () => {
    expect(calcStoreMonth(row({ hq: null }), 'hq', ctx)).toBeNull();
  });
});

describe('開幕月與天數', () => {
  it('開幕當月只算開幕日之後（四捨五入到 0.5），開幕前月份不顯示', () => {
    const h = hq({ days: 31, opening_date: '2027-05-17' });
    expect(isMonthVisible(h, 2027, 4)).toBe(false);
    expect(isMonthVisible(h, 2027, 5)).toBe(true);
    expect(effectiveDays(h, 2027, 5)).toBe(15); // 31 × 15 / 31
    expect(effectiveDays(h, 2027, 6)).toBe(31);
    expect(calcStoreMonth(row({ month: 4, hq: h }), 'sup', ctx)).toBeNull();
    expect(effectiveDays(hq({ days: 26, opening_date: '2027-03-10' }), 2027, 3)).toBe(18.5); // 26×22/31=18.45
  });

  it('開幕日在目標年度之後，整年不顯示；去年開幕不受影響', () => {
    expect(isMonthVisible(hq({ opening_date: '2028-01-05' }), 2027, 12)).toBe(false);
    expect(isMonthVisible(hq({ opening_date: '2026-05-01' }), 2027, 1)).toBe(true);
    expect(effectiveDays(hq({ days: 31, opening_date: '2026-05-01' }), 2027, 1)).toBe(31);
  });

  it('開幕月總部與督導都用同一個天數', () => {
    const h = hq({ days: 31, opening_date: '2027-05-17' });
    const r = row({ month: 5, hq: h });
    expect(calcStoreMonth(r, 'hq', ctx)!.days).toBe(15);
    expect(calcStoreMonth(r, 'sup', ctx)!.days).toBe(15);
    expect(calcStoreMonth(r, 'sup', ctx)!.gp).toBe(31000 * 15);
  });

  it('東科這類上班日型店：2 月 15 天', () => {
    const l = calcStoreMonth(row({ month: 2, hq: hq({ days: 15 }) }), 'sup', ctx)!;
    expect(l.days).toBe(15);
    expect(l.gp).toBe(31000 * 15);
  });
});

describe('督導欄', () => {
  it('毛利額 = 日均 × D + 一次性加項，一次性加項另列', () => {
    const l = calcStoreMonth(row({ sup: sup({ daily_gp: 39681, one_off: 250000 }) }), 'sup', ctx)!;
    expect(l.gp).toBe(39681 * 31 + 250000);
    expect(l.oneOff).toBe(250000);
  });

  it('D 與檔內天數不同時，營業額按天數比例縮放（檔案值）', () => {
    const l = calcStoreMonth(row({ hq: hq({ days: 30 }) }), 'sup', ctx)!;
    expect(l.revenue).toBeCloseTo((3003125 * 30) / 31, 6);
    expect(l.gp).toBe(31000 * 30);
    expect(l.marks.estimated).toBe(0);
    expect(l.marks.derived).toBe(0);
  });

  it('推算營業額（derived）標推算；沒有營業額檔案值時用隱含毛利率', () => {
    const r = row({ sup: sup({ revenue_file: null, revenue_source: 'derived', implied_margin: 0.32 }) });
    const l = calcStoreMonth(r, 'sup', ctx)!;
    expect(l.revenue).toBeCloseTo((31000 * 31) / 0.32, 6);
    expect(l.marks.derived).toBe(1);
    const l2 = calcStoreMonth(row({ sup: sup({ revenue_source: 'derived' }) }), 'sup', ctx)!;
    expect(l2.marks.derived).toBe(1);
  });

  it('營業額缺漏：用總部毛利率推算並標暫估', () => {
    const l = calcStoreMonth(
      row({ sup: sup({ revenue_file: null, revenue_source: 'estimated', implied_margin: null }) }),
      'sup',
      ctx,
    )!;
    expect(l.revenue).toBeCloseTo((31000 * 31) / 0.32, 6);
    expect(l.marks.estimated).toBe(1);
  });

  it('只有整月毛利額沒有日均：毛利額直接用檔內值，不依 D 縮放', () => {
    const l = calcStoreMonth(
      row({ hq: hq({ days: 30 }), sup: sup({ daily_gp: null, gp_file: 775000, file_days: 31, one_off: 0 }) }),
      'sup',
      ctx,
    )!;
    expect(l.gp).toBe(775000);
  });

  it('只有整月毛利額：含一次性加項仍等於檔內值；營業額（第 4 列數字）不縮放', () => {
    const l = calcStoreMonth(
      row({ hq: hq({ days: 20 }), sup: sup({ daily_gp: null, gp_file: 775000, file_days: 31, one_off: 250000 }) }),
      'sup',
      ctx,
    )!;
    expect(l.gp).toBe(775000);
    expect(l.revenue).toBe(3003125);
  });

  it('只有整月毛利額：推算營業額用未縮放整月毛利額；暫估同理', () => {
    const d = calcStoreMonth(
      row({
        hq: hq({ days: 20 }),
        sup: sup({ daily_gp: null, gp_file: 775000, revenue_source: 'derived', implied_margin: 0.25 }),
      }),
      'sup',
      ctx,
    )!;
    expect(d.revenue).toBeCloseTo(775000 / 0.25, 6);
    expect(d.marks.derived).toBe(1);
    const e = calcStoreMonth(
      row({
        hq: hq({ days: 20 }),
        sup: sup({ daily_gp: null, gp_file: 775000, revenue_file: null, revenue_source: 'estimated', implied_margin: null }),
      }),
      'sup',
      ctx,
    )!;
    expect(e.revenue).toBeCloseTo(775000 / 0.32, 6);
    expect(e.marks.estimated).toBe(1);
  });

  it('解析器反推的日均（issues 含 GP_ONLY）不算日均來源；補改日均才算', () => {
    const base = { daily_gp: 25000, gp_file: 775000, file_days: 31, one_off: 0, issues: ['GP_ONLY'] };
    const l = calcStoreMonth(row({ hq: hq({ days: 20 }), sup: sup(base) }), 'sup', ctx)!;
    expect(l.gp).toBe(775000);
    expect(l.revenue).toBe(3003125);
    const m = calcStoreMonth(row({ hq: hq({ days: 20 }), sup: sup(base), manual: { daily_gp: 30000 } }), 'sup', ctx)!;
    expect(m.gp).toBe(30000 * 20);
  });

  it('有日均來源：D ≠ 檔內天數時仍照舊縮放', () => {
    const l = calcStoreMonth(row({ hq: hq({ days: 20 }), sup: sup({ file_days: 31 }) }), 'sup', ctx)!;
    expect(l.gp).toBe(31000 * 20);
    expect(l.revenue).toBeCloseTo((3003125 * 20) / 31, 6);
  });

  it('manual 覆蓋同名鍵', () => {
    const l = calcStoreMonth(row({ manual: { daily_gp: 40000, rent_house: 100000 } }), 'sup', ctx)!;
    expect(l.gp).toBe(40000 * 31);
    expect(l.rentHouse).toBe(100000);
  });

  it('沒有督導資料：標 noSup，費用不算', () => {
    const l = calcStoreMonth(row({ sup: null }), 'sup', ctx)!;
    expect(l.marks.noSup).toBe(1);
    expect(l.expenses).toBe(0);
  });
});

describe('毛利率、稅、人事、其他費用', () => {
  const l = calcStoreMonth(row(), 'sup', ctx)!;

  it('營收毛利率 = 營收毛利額 ÷ 營收營業額', () => {
    expect(l.gpMargin).toBeCloseTo(l.gp / l.revenue, 12);
  });

  it('營業毛利率 = (毛利 + 一般×70 + 慢×120) ÷ (營業額 + 一般×150 + 慢×850)', () => {
    const gp = 31000 * 31;
    const num = gp + 190 * 70 + 1200 * 120;
    const den = 3003125 + 190 * 150 + 1200 * 850;
    expect(l.nhPoints).toBe(190 * 150 + 1200 * 850);
    expect(l.nhGp).toBe(190 * 70 + 1200 * 120);
    expect(l.opRevenue).toBeCloseTo(den, 6);
    expect(l.opGp).toBeCloseTo(num, 6);
    expect(l.opGpMargin).toBeCloseTo(num / den, 12);
  });

  it('處方箋張數先四捨五入成整數再算點值與健保毛利（新店 1 月實例）', () => {
    const r = calcStoreMonth(row({ sup: sup({ rx_general: 789.8181818181819, rx_chronic: 1183.249062899902 }) }), 'sup', ctx)!;
    expect(r.rxGeneral).toBe(790);
    expect(r.rxChronic).toBe(1183);
    expect(r.nhPoints).toBe(1124050);
    expect(r.nhGp).toBe(790 * 70 + 1183 * 120);
  });

  it('人事費用系統重算：人數×單價 + 加班費 + 獎金', () => {
    expect(l.payPharmacist).toBe(2 * 110000);
    expect(l.payStaff).toBe(4 * 55000);
    expect(l.payAdmin).toBe(48500);
    expect(l.payParttime).toBe(21000);
    expect(l.labor).toBe(220000 + 220000 + 48500 + 21000 + 10000 + 5000);
  });

  it('單價可在範本改', () => {
    const t = normalizeTemplate({ unit_pharmacist: 120000 });
    const l2 = calcStoreMonth(row(), 'sup', { year: 2027, template: t })!;
    expect(l2.payPharmacist).toBe(240000);
  });

  it('租金 = 房屋 + 管理費；其他費用 = 範本；修繕等空白算 0', () => {
    expect(l.rent).toBe(82000);
    expect(l.amortization).toBe(98000);
    expect(l.utilities).toBe(20000);
    expect(l.telecom).toBe(3500);
    expect(l.misc).toBe(4000);
    expect(l.repair).toBe(0);
    expect(l.otherTotal).toBe(98000 + 20000 + 3500 + 4000);
    expect(l.expenses).toBe(l.labor + l.rent + l.otherTotal);
  });

  it('營業淨利、費用率、淨利率、稅（營收毛利額×稅率）、稅後', () => {
    expect(l.tax).toBeCloseTo(31000 * 31 * 0.05, 6);
    expect(l.net).toBeCloseTo(l.opGp - l.expenses, 6);
    expect(l.after).toBeCloseTo(l.net - l.tax, 6);
    expect(l.expenseRate).toBeCloseTo(l.expenses / l.opRevenue, 12);
    expect(l.netRate).toBeCloseTo(l.net / l.opRevenue, 12);
  });

  it('稅率改範本會跟著變', () => {
    const l2 = calcStoreMonth(row(), 'sup', { year: 2027, template: normalizeTemplate({ tax_rate: 10 }) })!;
    expect(l2.tax).toBeCloseTo(31000 * 31 * 0.1, 6);
  });

  it('門市例外覆蓋範本並標例外；督導填的修繕費照算', () => {
    const l2 = calcStoreMonth(
      row({ fixed_override: { amortization: 50000 }, sup: sup({ repair: 1234 }) }),
      'sup',
      ctx,
    )!;
    expect(l2.amortization).toBe(50000);
    expect(l2.repair).toBe(1234);
    expect(l2.marks.exception).toBe(1);
    expect(l.marks.exception).toBe(0);
  });

  it('範本的修繕費有填時，所有門市都算', () => {
    const l2 = calcStoreMonth(row(), 'sup', { year: 2027, template: normalizeTemplate({ repair: 3000 }) })!;
    expect(l2.repair).toBe(3000);
  });

  it('租金沿用／缺漏標記', () => {
    expect(calcStoreMonth(row({ sup: sup({ rent_source: 'carried' }) }), 'sup', ctx)!.marks.rentCarried).toBe(1);
    expect(calcStoreMonth(row({ sup: sup({ rent_source: 'missing', rent_house: null }) }), 'sup', ctx)!.marks.rentMissing).toBe(1);
  });
});

describe('定案欄與點選', () => {
  it('未點選 = 督導值並標未定；點總部則該項換成總部值', () => {
    const none = calcStoreMonth(row(), 'final', ctx)!;
    const sp = calcStoreMonth(row(), 'sup', ctx)!;
    // 未點選：毛利額與毛利率都用督導，營業額 = 毛利額 ÷ 督導毛利率（等於督導營業額，四捨五入到元）
    expect(none.revenue).toBeCloseTo(sp.revenue, 0);
    expect(none.gp).toBe(sp.gp);
    expect(none.marks.undecidedMargin).toBe(1);
    expect(none.marks.undecidedGp).toBe(1);
    expect(none.marks.finalReverse).toBe(1);

    // 毛利額採督導、毛利率採總部（32%）：961000 ÷ 0.32
    const r = calcStoreMonth(row({ pick_revenue: 'hq', pick_gp: 'sup' }), 'final', ctx)!;
    expect(r.revenue).toBe(Math.round((31000 * 31) / 0.32));
    expect(r.gp).toBe(31000 * 31);
    expect(r.marks.undecidedMargin).toBe(0);
    expect(r.marks.undecidedGp).toBe(0);
    expect(r.expenses).toBe(sp.expenses); // 其餘同督導
    expect(r.tax).toBeCloseTo(r.gp * 0.05, 6);
  });

  it('毛利額採總部時，一次性加項不計入', () => {
    const r = row({ sup: sup({ one_off: 250000 }), pick_gp: 'hq' });
    const l = calcStoreMonth(r, 'final', ctx)!;
    expect(l.gp).toBe(35000 * 31);
    expect(l.oneOff).toBe(0);
  });

  it('督導數字已變更標記（被點選為 sup 且 sup_changed_after_pick）', () => {
    const l = calcStoreMonth(row({ pick_gp: 'sup', sup_changed_after_pick: true }), 'final', ctx)!;
    expect(l.marks.supChanged).toBe(1);
    expect(calcStoreMonth(row({ pick_gp: 'hq', sup_changed_after_pick: true }), 'final', ctx)!.marks.supChanged).toBe(0);
  });

  it('沒有督導資料的店，定案用總部值', () => {
    const l = calcStoreMonth(row({ sup: null }), 'final', ctx)!;
    expect(l.gp).toBe(35000 * 31);
    expect(l.revenue).toBeCloseTo(3390000, 6);
    expect(l.marks.noSup).toBe(1);
  });
});

describe('季、年、區彙總', () => {
  const rows: StoreMonthRow[] = [];
  for (const sid of ['a', 'b']) {
    for (let m = 1; m <= 12; m++) {
      rows.push(
        row({
          store_id: sid,
          month: m,
          hq: hq({ days: 30, daily_gp: sid === 'a' ? 30000 : 20000, revenue_json: sid === 'a' ? 2900000 : 1900000 }),
          sup: sup({ daily_gp: sid === 'a' ? 31000 : 19000, revenue_file: sid === 'a' ? 3000000 : 1800000, file_days: 30 }),
        }),
      );
    }
  }

  it('金額相加、比率重算、天數相加、日均 = 毛利額 ÷ 天數', () => {
    const q1 = calcSelection(rows, 'sup', ctx, { months: quarterMonths(1) });
    const parts = rows.filter((r) => r.month <= 3).map((r) => calcStoreMonth(r, 'sup', ctx)!);
    const sum = (k: 'revenue' | 'gp' | 'days' | 'expenses') => parts.reduce((a, p) => a + p[k], 0);
    expect(q1.revenue).toBeCloseTo(sum('revenue'), 6);
    expect(q1.gp).toBeCloseTo(sum('gp'), 6);
    expect(q1.days).toBe(30 * 6);
    expect(q1.daily).toBeCloseTo(q1.gp / q1.days, 9);
    expect(q1.gpMargin).toBeCloseTo(q1.gp / q1.revenue, 12);
    expect(q1.expenseRate).toBeCloseTo(q1.expenses / q1.opRevenue, 12);
    expect(q1.storeCount).toBe(2);
    expect(q1.monthCount).toBe(3);
  });

  it('全年 = 十二個月加總；區小計 = 該區店加總', () => {
    const y = calcPeriod(rows, 'sup', ctx);
    const a = calcSelection(rows, 'sup', ctx, { storeIds: ['a'] });
    const b = calcSelection(rows, 'sup', ctx, { storeIds: ['b'] });
    expect(y.gp).toBeCloseTo(a.gp + b.gp, 6);
    expect(sumLines([a, b]).revenue).toBeCloseTo(y.revenue, 6);
    expect(y.n).toBe(24);
    expect(calcSelection(rows, 'sup', ctx, { months: ALL_MONTHS }).gp).toBeCloseTo(y.gp, 6);
  });

  it('總部欄加總', () => {
    const y = calcPeriod(rows, 'hq', ctx);
    expect(y.gp).toBeCloseTo(12 * 30 * (30000 + 20000), 6);
    expect(y.revenue).toBeCloseTo(12 * (2900000 + 1900000), 6);
  });

  it('範圍內有未點選格時，彙總的未定計數 > 0', () => {
    const y = calcPeriod(rows, 'final', ctx);
    expect(y.marks.undecidedMargin).toBe(24);
    const picked = rows.map((r) => ({ ...r, pick_revenue: 'hq' as const, pick_gp: 'hq' as const }));
    const y2 = calcPeriod(picked, 'final', ctx);
    expect(y2.marks.undecidedMargin).toBe(0);
    expect(y2.marks.finalHqTarget).toBe(24);
    expect(y2.revenue).toBeCloseTo(12 * (2900000 + 1900000), 6);
  });

  it('PNL_ROWS 取值：天數為每店、可點選列與總部列正確', () => {
    const y = calcPeriod(rows, 'sup', ctx);
    const daysRow = PNL_ROWS.find((r) => r.id === 'days')!;
    expect(rowValue(daysRow, y)).toBe(12 * 30);
    const pickIds = PNL_ROWS.filter((r) => r.pick).map((r) => r.pick);
    expect(pickIds).toEqual(['gp', 'margin']);
    // 營業額列不可點
    expect(PNL_ROWS.find((r) => r.id === 'revenue')!.pick).toBeUndefined();
    const ids = PNL_ROWS.map((r) => r.id);
    expect(ids.indexOf('oneOff')).toBe(ids.indexOf('gp') + 1);
    expect(rowValue(PNL_ROWS.find((r) => r.id === 'repair')!, y)).toBeNull();
  });
});

describe('定案進度、批次點選、鎖定快照', () => {
  const rows: StoreMonthRow[] = [];
  for (const sid of ['a', 'b']) for (let m = 1; m <= 12; m++) rows.push(row({ store_id: sid, month: m }));
  // 另一家 5 月才開幕：1～4 月不算
  for (let m = 1; m <= 12; m++) rows.push(row({ store_id: 'c', month: m, hq: hq({ opening_date: '2027-05-17' }) }));

  it('進度統計：每個可見店月 2 格（毛利額、營收毛利率）', () => {
    const all = progressStats(rows, 2027);
    expect(all.total).toBe((12 + 12 + 8) * 2);
    expect(all.done).toBe(0);
    const q1 = progressStats(rows, 2027, { months: [1, 2, 3] });
    expect(q1.total).toBe(2 * 3 * 2);
  });

  it('點選：整批已是同一側就取消，否則全設；已移除批次點選', () => {
    const ops = planPickToggle(rows, 2027, { storeIds: ['a'], months: [1, 2, 3] }, 'margin', 'hq');
    expect(ops).toHaveLength(3);
    expect(ops.every((o) => o.key === 'pick_revenue' && o.value === 'hq')).toBe(true);
    const picked = rows.map((r) => (r.store_id === 'a' && r.month <= 3 ? { ...r, pick_revenue: 'hq' as const } : r));
    const off = planPickToggle(picked, 2027, { storeIds: ['a'], months: [1, 2, 3] }, 'margin', 'hq');
    expect(off.every((o) => o.value === null)).toBe(true);
    expect(planPickToggle(rows, 2027, { storeIds: ['a'], months: [1] }, 'gp', 'sup')[0].key).toBe('pick_gp');
    // 整批點選已移除
    expect((calcModule as Record<string, unknown>).planBulkPick).toBeUndefined();
  });

  it('列出未點選格；鎖定快照用定案值並含督導名稱與範本', () => {
    const picked = rows.map((r) => (r.store_id === 'a' ? { ...r, pick_revenue: 'hq' as const, pick_gp: 'hq' as const } : r));
    expect(listUndecided(picked, 2027)).toHaveLength((12 + 8) * 2);
    expect(listUndecided(picked, 2027).every((c) => c.item === 'margin' || c.item === 'gp')).toBe(true);
    const snap = buildLockSnapshot({
      year: 2027,
      template: ctx.template,
      stores: [
        { id: 'a', code: '0001', shortName: '甲店', supervisorName: '王甲' },
        { id: 'c', code: '0003', shortName: '丙店', supervisorName: null },
      ],
      rows: picked,
    });
    expect(snap.undecided_count).toBe((12 + 8) * 2);
    expect(snap.stores).toHaveLength(2);
    expect(snap.stores[0].supervisor_name).toBe('王甲');
    expect(snap.stores[0].months[1].pick_gp).toBe('hq');
    // 快照記錄 pick_margin（值取自 pick_revenue）與定案營業額；不再有 pick_revenue 鍵
    expect(snap.stores[0].months[1].pick_margin).toBe('hq');
    expect('pick_revenue' in snap.stores[0].months[1]).toBe(false);
    expect(snap.stores[0].months[1].final.revenue).toBe(Math.round(hqRevenue(hq(), 31)));
    expect(snap.stores[1].months[5].pick_margin).toBeNull();
    expect(snap.stores[0].months[1].final.gp).toBe(35000 * 31);
    expect(Object.keys(snap.stores[1].months)).toHaveLength(8); // 5～12 月
    expect(snap.template.tax_rate).toBe(5);
    expect(snap.stores[0].months[1].final.gpMargin).toBeCloseTo((35000 * 31) / 3390000, 4);
  });
});

/* ------------------------------------------------------------------ */
/* 規格第 9 節：毛利率點選與營業額反推                                    */
/* ------------------------------------------------------------------ */

// 惠國店 4 月（活動月）與 1 月（非活動月）
const hgApr = (): HqMonth => hq({ daily_gp: 21500, days: 30, revenue_json: 2280000, gross_margin_pct: 34, event_revenue: 450000 });
const hgJan = (): HqMonth => hq({ daily_gp: 20000, days: 31, revenue_json: 1820000, gross_margin_pct: 34, event_revenue: 0 });
const supApr = (): SupMonth => sup({ daily_gp: null, gp_file: 660000, file_days: 30, revenue_file: 2000000, revenue_source: 'file', implied_margin: null, issues: ['GP_ONLY'] });
const supJan = (): SupMonth => sup({ daily_gp: null, gp_file: 635500, file_days: 31, revenue_file: 1925758, revenue_source: 'derived', implied_margin: 0.33, issues: ['GP_ONLY'] });
const hgRow = (month: number, over: Partial<StoreMonthRow> = {}): StoreMonthRow =>
  row({ month, hq: month === 4 ? hgApr() : hgJan(), sup: month === 4 ? supApr() : supJan(), ...over });
const finalRev = (r: StoreMonthRow) => calcStoreMonth(r, 'final', ctx)!;

describe('毛利率與活動加成 E', () => {
  it('總部毛利率 = JSON 毛利率 ÷ 100；≤ 0 為 null', () => {
    expect(hqMargin(hgApr())).toBeCloseTo(0.34, 12);
    expect(hqMargin(hq({ gross_margin_pct: 0 }))).toBeNull();
    expect(hqMargin(null)).toBeNull();
  });

  it('督導毛利率 = 督導毛利額 ÷ 督導營業額；營業額 ≤ 0 或無資料為 null', () => {
    expect(supMargin({ revenue: 2000000, gp: 660000 })).toBeCloseTo(0.33, 12);
    expect(supMargin({ revenue: 0, gp: 660000 })).toBeNull();
    expect(supMargin(null)).toBeNull();
    const l = calcStoreMonth(hgRow(4), 'sup', ctx)!;
    expect(l.pickMargin).toBeCloseTo(0.33, 12);
    expect(calcStoreMonth(hgRow(4), 'hq', ctx)!.pickMargin).toBeCloseTo(0.34, 12);
  });

  it('E 只在活動月：惠國 4 月 382,941；1 月 0；毛利率 ≤ 0 為 0；不依營業天數縮放', () => {
    expect(eventBonus(hgApr())).toBeCloseTo(382941.18, 2);
    expect(eventBonus(hgJan())).toBe(0);
    expect(eventBonus(hq({ ...hgApr(), gross_margin_pct: 0 }))).toBe(0);
    expect(eventBonus(null)).toBe(0);
  });

  it('彙總的可點選毛利率 = Σ毛利額 ÷ Σ(毛利額 ÷ 各自毛利率)', () => {
    const rs = [hgRow(4), hgRow(1)];
    const y = calcPeriod(rs, 'hq', ctx);
    const g4 = 21500 * 30;
    const g1 = 20000 * 31;
    expect(y.pickMargin).toBeCloseTo((g4 + g1) / (g4 / 0.34 + g1 / 0.34), 12);
    const s = calcPeriod(rs, 'sup', ctx);
    expect(s.pickMargin).toBeCloseTo(s.gp / s.revenue, 12);
    // 兩店不同毛利率：加權
    const mixed = calcPeriod([hgRow(4), hgRow(4, { store_id: 'x', hq: hq({ ...hgApr(), gross_margin_pct: 30 }) })], 'hq', ctx);
    expect(mixed.pickMargin).toBeCloseTo((2 * 645000) / (645000 / 0.34 + 645000 / 0.3), 12);
  });
});

describe('定案營業額反推（規格 9.4 驗收數字，惠國店）', () => {
  it('4 月：毛利額督導 660,000 ＋ 毛利率總部 34% = 2,324,118', () => {
    const l = finalRev(hgRow(4, { pick_gp: 'sup', pick_revenue: 'hq' }));
    expect(l.revenue).toBe(2324118);
    expect(l.eventBonus).toBeCloseTo(382941.18, 2);
    expect(l.marks.finalReverse).toBe(1);
    expect(l.marks.undecidedMargin).toBe(0);
    expect(l.gp).toBe(660000);
  });
  it('4 月：兩項都採總部 = 2,280,000（總部目標）', () => {
    const l = finalRev(hgRow(4, { pick_gp: 'hq', pick_revenue: 'hq' }));
    expect(l.revenue).toBeCloseTo(2280000, 6);
    expect(l.marks.finalHqTarget).toBe(1);
    expect(l.eventBonus).toBe(0);
  });
  it('4 月：毛利額總部 645,000 ＋ 毛利率督導 33% = 2,337,487', () => {
    const l = finalRev(hgRow(4, { pick_gp: 'hq', pick_revenue: 'sup' }));
    expect(l.revenue).toBe(2337487);
  });
  it('4 月：兩項都採督導 = 2,000,000 ＋ E = 2,382,941', () => {
    const l = finalRev(hgRow(4, { pick_gp: 'sup', pick_revenue: 'sup' }));
    expect(l.revenue).toBe(2382941);
  });
  it('1 月：兩項都採總部 = 1,820,000（不是 1,823,529）', () => {
    const l = finalRev(hgRow(1, { pick_gp: 'hq', pick_revenue: 'hq' }));
    expect(l.revenue).toBeCloseTo(1820000, 6);
    expect(l.revenue).not.toBeCloseTo(1823529, 0);
  });
  it('1 月：毛利額督導 635,500 ＋ 毛利率總部 34% = 1,869,118（非活動月無 E）', () => {
    const l = finalRev(hgRow(1, { pick_gp: 'sup', pick_revenue: 'hq' }));
    expect(l.revenue).toBe(1869118);
    expect(l.eventBonus).toBe(0);
  });

  it('稅與營業毛利率用反推後的營業額與採用的毛利額', () => {
    const l = finalRev(hgRow(4, { pick_gp: 'sup', pick_revenue: 'hq' }));
    expect(l.tax).toBeCloseTo(660000 * 0.05, 6);
    expect(l.opRevenue).toBe(l.revenue + l.nhPoints);
    expect(l.gpMargin).toBeCloseTo(660000 / 2324118, 9);
  });

  it('未點選：毛利額、毛利率都用督導（督導有可用毛利率），標未定', () => {
    const l = finalRev(hgRow(4));
    expect(l.marks.undecidedMargin).toBe(1);
    expect(l.marks.undecidedGp).toBe(1);
    expect(l.revenue).toBe(2382941);
  });

  it('點選那邊毛利率失效（督導營業額 0）：改用另一邊並視為未定案', () => {
    // 督導重交後營業額變 0：督導毛利率不可用，點選督導的格子改用總部毛利率並標未定案
    const dec = calcModule.decideFinal(
      { pick_revenue: 'sup', pick_gp: 'sup' },
      hgApr(),
      { revenue: 0, gp: 660000, oneOff: 0, estimated: false, derived: false, missingGp: false },
      30,
    );
    expect(dec.marginSide).toBe('hq');
    expect(dec.undecidedMargin).toBe(true);
    expect(dec.revenue).toBe(2324118);
  });

  it('兩邊都沒有可用毛利率：營業額 0', () => {
    const l = finalRev(row({ hq: hq({ gross_margin_pct: 0 }), sup: null, pick_gp: 'hq', pick_revenue: 'hq' }));
    expect(l.revenue).toBe(0);
  });

  it('沒有督導資料：毛利額、毛利率都落到總部，營業額 = 總部營業額目標', () => {
    const l = finalRev(hgRow(4, { sup: null }));
    expect(l.revenue).toBeCloseTo(2280000, 6);
    expect(l.marks.finalHqTarget).toBe(1);
  });

  it('區彙總：定案營業額相加，活動加成 E 彙總', () => {
    const rs = [hgRow(4, { pick_gp: 'sup', pick_revenue: 'hq' }), hgRow(1, { pick_gp: 'sup', pick_revenue: 'hq' })];
    const y = calcPeriod(rs, 'final', ctx);
    expect(y.revenue).toBe(2324118 + 1869118);
    expect(y.eventBonus).toBeCloseTo(382941.18, 2);
  });
});

describe('點選格：營收毛利率與毛利額', () => {
  it('每個店月兩格：gp 與 margin（不再有 revenue）', () => {
    const cells = pickableCells([hgRow(4)], 2027);
    expect(cells.map((c) => c.item).sort()).toEqual(['gp', 'margin']);
  });

  it('某邊沒有可用毛利率：該邊不可點（hasHq / hasSup 為 false）', () => {
    const noSupMargin = hgRow(4, { sup: sup({ ...supApr(), revenue_file: null, revenue_source: 'file', implied_margin: null, gp_file: null, daily_gp: null, issues: [] }) });
    const m1 = pickableCells([noSupMargin], 2027).find((c) => c.item === 'margin')!;
    expect(m1.hasSup).toBe(false);
    expect(m1.hasHq).toBe(true);
    const badHq = hgRow(4, { hq: hq({ ...hgApr(), gross_margin_pct: 0 }) });
    const m2 = pickableCells([badHq], 2027).find((c) => c.item === 'margin')!;
    expect(m2.hasHq).toBe(false);
    expect(m2.hasSup).toBe(true);
    // 點不可用的那邊：不產生操作
    expect(planPickToggle([badHq], 2027, { storeIds: ['s1'], months: [4] }, 'margin', 'hq')).toEqual([]);
    expect(planPickToggle([badHq], 2027, { storeIds: ['s1'], months: [4] }, 'margin', 'sup')).toHaveLength(1);
  });

  it('點選的那邊後來失效：該格視為未點選', () => {
    const r = hgRow(4, { hq: hq({ ...hgApr(), gross_margin_pct: 0 }), pick_revenue: 'hq' });
    expect(pickableCells([r], 2027).find((c) => c.item === 'margin')!.picked).toBeNull();
    expect(progressStats([r], 2027).done).toBe(0);
    const l = calcStoreMonth(r, 'final', ctx)!;
    expect(l.marks.undecidedMargin).toBe(1);
  });

  it('兩邊都沒有可用毛利率的店月不列入點選格', () => {
    const r = row({ hq: hq({ gross_margin_pct: 0 }), sup: null });
    expect(pickableCells([r], 2027).map((c) => c.item)).toEqual(['gp']);
  });
});
