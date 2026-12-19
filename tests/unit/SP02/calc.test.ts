import { describe, expect, it } from 'vitest';
import {
  ALL_MONTHS,
  DEFAULT_TEMPLATE,
  buildLockSnapshot,
  calcPeriod,
  calcSelection,
  calcStoreMonth,
  effectiveDays,
  hqRevenue,
  isMonthVisible,
  listUndecided,
  normalizeTemplate,
  planBulkPick,
  planPickToggle,
  progressStats,
  quarterMonths,
  sumLines,
} from '@/lib/workspace/supervisor-pnl/calc';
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
    expect(none.revenue).toBeCloseTo(sp.revenue, 9);
    expect(none.gp).toBe(sp.gp);
    expect(none.marks.undecidedRevenue).toBe(1);
    expect(none.marks.undecidedGp).toBe(1);

    const r = calcStoreMonth(row({ pick_revenue: 'hq', pick_gp: 'sup' }), 'final', ctx)!;
    expect(r.revenue).toBeCloseTo(3390000, 6);
    expect(r.gp).toBe(31000 * 31);
    expect(r.marks.undecidedRevenue).toBe(0);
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
    expect(y.marks.undecidedRevenue).toBe(24);
    const picked = rows.map((r) => ({ ...r, pick_revenue: 'hq' as const, pick_gp: 'sup' as const }));
    const y2 = calcPeriod(picked, 'final', ctx);
    expect(y2.marks.undecidedRevenue).toBe(0);
    expect(y2.revenue).toBeCloseTo(12 * (2900000 + 1900000), 6);
  });

  it('PNL_ROWS 取值：天數為每店、可點選列與總部列正確', () => {
    const y = calcPeriod(rows, 'sup', ctx);
    const daysRow = PNL_ROWS.find((r) => r.id === 'days')!;
    expect(rowValue(daysRow, y)).toBe(12 * 30);
    const pickIds = PNL_ROWS.filter((r) => r.pick).map((r) => r.pick);
    expect(pickIds).toEqual(['revenue', 'gp']);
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

  it('進度統計：每個可見店月 2 格（營業額、毛利額）', () => {
    const all = progressStats(rows, 2027);
    expect(all.total).toBe((12 + 12 + 8) * 2);
    expect(all.done).toBe(0);
    const q1 = progressStats(rows, 2027, { months: [1, 2, 3] });
    expect(q1.total).toBe(2 * 3 * 2);
  });

  it('點選：整批已是同一側就取消，否則全設；批次可清除', () => {
    const ops = planPickToggle(rows, 2027, { storeIds: ['a'], months: [1, 2, 3] }, 'revenue', 'hq');
    expect(ops).toHaveLength(3);
    expect(ops.every((o) => o.key === 'pick_revenue' && o.value === 'hq')).toBe(true);
    const picked = rows.map((r) => (r.store_id === 'a' && r.month <= 3 ? { ...r, pick_revenue: 'hq' as const } : r));
    const off = planPickToggle(picked, 2027, { storeIds: ['a'], months: [1, 2, 3] }, 'revenue', 'hq');
    expect(off.every((o) => o.value === null)).toBe(true);
    const bulk = planBulkPick(picked, 2027, { storeIds: ['a'], months: [1] }, 'sup');
    expect(bulk).toHaveLength(2);
    expect(planBulkPick(picked, 2027, { storeIds: ['a'], months: [1] }, null)).toHaveLength(1);
  });

  it('列出未點選格；鎖定快照用定案值並含督導名稱與範本', () => {
    const picked = rows.map((r) => (r.store_id === 'a' ? { ...r, pick_revenue: 'hq' as const, pick_gp: 'hq' as const } : r));
    expect(listUndecided(picked, 2027)).toHaveLength((12 + 8) * 2);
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
    expect(snap.stores[0].months[1].final.gp).toBe(35000 * 31);
    expect(Object.keys(snap.stores[1].months)).toHaveLength(8); // 5～12 月
    expect(snap.template.tax_rate).toBe(5);
    expect(snap.stores[0].months[1].final.gpMargin).toBeCloseTo((35000 * 31) / 3390000, 4);
  });
});
