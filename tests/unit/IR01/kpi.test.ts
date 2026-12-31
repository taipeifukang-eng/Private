import { describe, expect, it } from 'vitest';
import type { WorkCalendar } from '@/lib/workspace/general-affairs/workdays-rules';
import { computeMemberKpi, computeWeekKpi, coverageKpi, mergeSessions, pickTarget, type MemberKpiInput } from '@/lib/workspace/inventory-rotation/kpi';
import { isDate, monthEnd, monthWorkdays, taipeiToday } from '@/lib/workspace/inventory-rotation/dates';
import { monthWeeks, weekStart } from '@/lib/workspace/inventory-rotation/week';
import type { KpiItem, RotationSession, RotationSupportDay, RotationTarget, WeekKpi } from '@/lib/workspace/inventory-rotation/types';

// 主要測試週是 2027-03-01（一）～03-07（日），沒有假日時 5 個工作天。
const CAL: WorkCalendar = { publishedYears: [2027], days: { '2027-03-30': 'national_holiday', '2027-03-31': 'national_holiday' } };
const TARGET: RotationTarget = { month: '2027-01', outingDaysPerWeek: 4, storesPerDay: 2, minItems: 200, dailyMinItems: 600, dailyGoalItems: 700, closeWorkdays: 5, version: 1 };

let seq = 0;
const ses = (planDate: string, storeId: string, over: Partial<RotationSession> = {}): RotationSession => ({
  id: `s${++seq}`, storeId, planDate, userId: 'u1', status: 'counted', sameDayAdded: false, orderNo: `o${seq}`, totalItems: 400, validItems: 300,
  isClosing: false, source: 'manual', startedAt: null, endedAt: null, note: null, reason: null, movedTo: null, version: 1,
  cycleId: null, slots: [], slotCount: 0, plannedItems: null, importVersion: null, ...over,
});
const sup = (day: string, fraction: 0.5 | 1, over: Partial<RotationSupportDay> = {}): RotationSupportDay => ({
  id: `d${++seq}`, userId: 'u1', day, fraction, reasonType: 'work', note: null, status: 'approved', decideNote: null, version: 1, ...over,
});
type Over = Partial<Omit<MemberKpiInput, 'month'>> & { week?: string };
const run = ({ week = '2027-03-01', ...over }: Over = {}) => {
  const range = monthWeeks(week.slice(0, 7)).find((w) => w.start === weekStart(week))!;
  return computeWeekKpi({ userId: 'u1', today: '2027-04-10', calendar: CAL, targets: [TARGET], sessions: [], supportDays: [], dayNotes: [], ...over }, range);
};
const item = (k: WeekKpi, key: KpiItem['key']) => k.items.find((i) => i.key === key)!;
/** 一天兩間。 */
const day = (d: string, a = 350, b = 350) => [ses(d, `A${d}`, { validItems: a }), ses(d, `B${d}`, { validItems: b })];

describe('IR01 日期工具', () => {
  it('台北日期跨日、月底、不存在的日期', () => {
    expect(taipeiToday(new Date('2027-02-28T16:00:00Z'))).toBe('2027-03-01');
    expect(taipeiToday(new Date('2027-02-28T15:59:59Z'))).toBe('2027-02-28');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthEnd('2027-12')).toBe('2027-12-31');
    expect(isDate('2027-02-29')).toBe(false);
    expect(isDate('2027-03-01')).toBe(true);
    expect(monthWorkdays(CAL, '2027-03')).toHaveLength(21);
  });
});

describe('IR01 週', () => {
  it('週一起算；月檢視含頭尾跨月的週', () => {
    expect(weekStart('2027-03-07')).toBe('2027-03-01');
    expect(weekStart('2027-03-08')).toBe('2027-03-08');
    expect(monthWeeks('2027-03').map((w) => w.start)).toEqual(['2027-03-01', '2027-03-08', '2027-03-15', '2027-03-22', '2027-03-29']);
    expect(monthWeeks('2027-03').at(-1)!.end).toBe('2027-04-04');
    expect(monthWeeks('2027-01')[0]).toEqual({ start: '2026-12-28', end: '2027-01-03' });
  });
  it('跨月的週在兩個月看到同一份結果', () => {
    const sessions = [...day('2027-03-31'), ...day('2027-04-01')];
    const input = { userId: 'u1', today: '2027-04-10', calendar: CAL, targets: [TARGET], sessions, supportDays: [], dayNotes: [] };
    const cov = coverageKpi([], null);
    const march = computeMemberKpi({ ...input, month: '2027-03' }, cov).weeks.at(-1)!;
    const april = computeMemberKpi({ ...input, month: '2027-04' }, cov).weeks[0];
    expect(march).toEqual(april);
    expect(item(march, 'sessions').actual).toBe(4);
    expect(march.workdays).toBe(3); // 3/30、3/31 放假
  });
});

describe('IR01 目標', () => {
  it('取生效月份小於等於該月的最新一筆；之前的月份沒有目標', () => {
    const list = [{ ...TARGET, month: '2027-05', outingDaysPerWeek: 3 }, TARGET];
    expect(pickTarget(list, '2027-04')?.outingDaysPerWeek).toBe(4);
    expect(pickTarget(list, '2027-05')?.outingDaysPerWeek).toBe(3);
    expect(pickTarget(list, '2028-01')?.outingDaysPerWeek).toBe(3);
    expect(pickTarget(list, '2026-12')).toBeNull();
  });
  it('沒有適用目標：目標空白、不判達標，實績仍用預設門檻算', () => {
    const k = run({ targets: [], sessions: [ses('2027-03-01', 'A'), ses('2027-03-01', 'B', { validItems: 199 })] });
    expect(item(k, 'sessions')).toEqual({ key: 'sessions', target: null, actual: 1, status: 'none' });
    expect(item(k, 'daily_items')).toEqual({ key: 'daily_items', target: null, floor: null, actual: 499, status: 'none' });
    expect(k.invalidSessions).toBe(1);
  });
});

describe('IR01 每週目標、假日與支援日', () => {
  it('5 天：出盤 4、場次 8；項目順序固定', () => {
    const k = run();
    expect([k.workdays, k.deductedDays, item(k, 'outing_days').target, item(k, 'sessions').target]).toEqual([5, 0, 4, 8]);
    expect(k.items.map((i) => i.key)).toEqual(['outing_days', 'sessions', 'two_store_rate', 'daily_items', 'close_time']);
    expect(item(k, 'close_time')).toEqual({ key: 'close_time', target: 5, actual: null, status: 'none' });
  });
  it.each([[1, 1], [2, 2], [3, 2], [4, 3], [5, 4]])('可工作天 %i → 出盤日目標 %i', (workable, target) => {
    const days = Object.fromEntries(['01', '02', '03', '04', '05'].slice(workable).map((d) => [`2027-03-${d}`, 'national_holiday' as const]));
    const k = run({ calendar: { publishedYears: [2027], days } });
    expect([k.workdays, item(k, 'outing_days').target, item(k, 'sessions').target]).toEqual([workable, target, target * 2]);
  });
  it('補班六天也不超過 4 天', () => {
    const k = run({ calendar: { publishedYears: [2027], days: { '2027-03-06': 'makeup_workday' } } });
    expect([k.workdays, item(k, 'outing_days').target]).toEqual([6, 4]);
  });
  it('支援日扣除：待核、退回、取消、別人、別週、非工作天不扣；兩筆半天合計 1 天', () => {
    const k = run({
      supportDays: [
        sup('2027-03-01', 0.5), sup('2027-03-02', 1, { status: 'pending' }), sup('2027-03-03', 1, { status: 'rejected' }),
        sup('2027-03-04', 1, { status: 'cancelled' }), sup('2027-03-05', 1, { userId: 'u2' }), sup('2027-03-08', 1), sup('2027-03-06', 1),
        sup('2027-03-04', 0.5), sup('2027-03-04', 0.5),
      ],
    });
    expect([k.deductedDays, item(k, 'outing_days').target]).toEqual([1.5, 3]); // 4×3.5÷5=2.8
  });
  it('全天支援當天仍有有效場次不扣；只有無效場次照扣；半天不受影響', () => {
    const k = run({
      supportDays: [sup('2027-03-01', 1), sup('2027-03-02', 1), sup('2027-03-03', 0.5)],
      sessions: [ses('2027-03-01', 'A'), ses('2027-03-02', 'B', { validItems: 10 }), ses('2027-03-03', 'C')],
    });
    expect(k.deductedDays).toBe(1.5);
  });
  it('整週放假：可工作天 0，不計', () => {
    const days = Object.fromEntries(['01', '02', '03', '04', '05'].map((d) => [`2027-03-${d}`, 'national_holiday' as const]));
    const k = run({ calendar: { publishedYears: [2027], days }, sessions: day('2027-03-06') });
    expect(k.workdays).toBe(0);
    expect(k.items.every((i) => i.status === 'none' && i.target === null)).toBe(true);
    expect(item(k, 'sessions').actual).toBe(2);
  });
});

describe('IR01 大盤月份（7～9 月）', () => {
  it('整週都在 7～9 月：不適用、不算實績', () => {
    const k = run({ week: '2027-07-05', today: '2027-10-05', sessions: day('2027-07-06') });
    expect(k.applicable).toBe(false);
    expect([k.workdays, item(k, 'sessions').actual, item(k, 'daily_items').actual]).toEqual([0, 0, null]);
    expect(k.items.every((i) => i.status === 'none')).toBe(true);
  });
  it('跨 7 月的週只算 6 月的日子；跨 10 月的週只算 10 月的日子', () => {
    const june = run({ week: '2027-07-01', today: '2027-10-05', sessions: [...day('2027-06-29'), ...day('2027-07-01')] });
    expect([june.applicable, june.workdays, item(june, 'outing_days').target, item(june, 'sessions').actual]).toEqual([true, 3, 2, 2]);
    const oct = run({ week: '2027-10-01', today: '2027-11-05', sessions: [...day('2027-09-30'), ...day('2027-10-01')] });
    expect([oct.workdays, item(oct, 'outing_days').target, item(oct, 'sessions').actual]).toEqual([1, 1, 2]);
  });
});

describe('IR01 有效場次與每日品項', () => {
  it('200 有效、199 無效；未滿 200 的項數仍計入當天合計', () => {
    const k = run({ sessions: [ses('2027-03-01', 'A', { validItems: 200 }), ses('2027-03-01', 'B', { validItems: 199 }), ses('2027-03-02', 'C', { validItems: 199 })] });
    expect([item(k, 'sessions').actual, item(k, 'outing_days').actual, k.invalidSessions]).toEqual([1, 1, 2]);
    expect(item(k, 'daily_items').actual).toBe(399);
  });
  it.each([[599, 'unmet'], [600, 'min'], [699, 'min'], [700, 'met']])('每日 %i 項 → %s', (total, status) => {
    const k = run({ sessions: day('2027-03-01', 300, total - 300) });
    expect(item(k, 'daily_items')).toEqual({ key: 'daily_items', target: 700, floor: 600, actual: total, status });
  });
  it('平均無條件捨去，699.5 不算達目標', () => {
    const k = run({ sessions: [...day('2027-03-01', 350, 350), ...day('2027-03-02', 350, 349)] });
    expect(item(k, 'daily_items')).toMatchObject({ actual: 699, status: 'min' });
  });
  it('收尾場算有效一場，但那天不進每日品項分母', () => {
    const k = run({ sessions: [...day('2027-03-01'), ses('2027-03-02', 'C', { validItems: 50, isClosing: true }), ses('2027-03-02', 'D', { validItems: 250 })] });
    expect([item(k, 'sessions').actual, item(k, 'outing_days').actual, item(k, 'daily_items').actual]).toEqual([4, 2, 700]);
    const only = run({ sessions: [ses('2027-03-03', 'C', { validItems: 50, isClosing: true })] });
    expect(item(only, 'daily_items')).toMatchObject({ actual: null, status: 'none' });
  });
  it('同店同日合併後再判門檻；只合併 counted；同一間店不算兩間', () => {
    const list = [ses('2027-03-01', 'A', { validItems: 120 }), ses('2027-03-01', 'A', { validItems: 90 }), ses('2027-03-01', 'A', { status: 'cancelled' })];
    expect(mergeSessions(list, 200)).toEqual([{ storeId: 'A', day: '2027-03-01', validItems: 210, isClosing: false, effective: true }]);
    const k = run({ sessions: list });
    expect([item(k, 'sessions').actual, item(k, 'two_store_rate').actual]).toEqual([1, 0]);
  });
  it('別週與別人的場次不計；出盤日、場次剛好達標為 met、少一為 unmet', () => {
    const full = ['01', '02', '03', '04'].flatMap((d) => day(`2027-03-${d}`));
    const ok = run({ sessions: [...full, ses('2027-02-28', 'X'), ses('2027-03-08', 'Y'), ses('2027-03-05', 'Z', { userId: 'u2' })] });
    expect([item(ok, 'sessions').actual, item(ok, 'sessions').status, item(ok, 'outing_days').status]).toEqual([8, 'met', 'met']);
    expect(item(run({ sessions: full.slice(1) }), 'sessions').status).toBe('unmet');
  });
});

describe('IR01 兩間達成率', () => {
  it('兩間完成為達成；只排一間、未登錄、missed 為未達；取消與未來不進分母', () => {
    const k = run({
      today: '2027-03-05',
      sessions: [
        ses('2027-03-01', 'A'), ses('2027-03-01', 'B'),
        ses('2027-03-02', 'A'),
        ses('2027-03-03', 'A', { status: 'planned' }), ses('2027-03-03', 'B', { status: 'planned' }),
        ses('2027-03-04', 'A', { status: 'missed', reason: '門市停電' }),
        ses('2027-03-05', 'A', { status: 'cancelled' }),
        ses('2027-03-06', 'A', { status: 'planned' }),
      ],
    });
    expect(item(k, 'two_store_rate')).toEqual({ key: 'two_store_rate', target: 100, actual: 25, status: 'unmet' });
    expect(k.unmetDays).toEqual([
      { day: '2027-03-02', done: 1, required: 2, reason: null },
      { day: '2027-03-03', done: 0, required: 2, reason: null },
      { day: '2027-03-04', done: 0, required: 2, reason: '門市停電' },
    ]);
  });
  it('原因先取 day_notes，再取 missed 原因；別人的 note 不取', () => {
    const k = run({
      sessions: [ses('2027-03-04', 'A', { status: 'missed', reason: '場次原因' }), ses('2027-03-05', 'A')],
      dayNotes: [{ userId: 'u1', day: '2027-03-04', reason: '當日原因', version: 1 }, { userId: 'u2', day: '2027-03-05', reason: '別人', version: 1 }],
    });
    expect(k.unmetDays.map((d) => d.reason)).toEqual(['當日原因', null]);
  });
  it('今天還有 planned 就不列入；今天做完（含當天新增）才列入', () => {
    const base = [ses('2027-03-01', 'A'), ses('2027-03-01', 'B')];
    const pending = run({ today: '2027-03-02', sessions: [...base, ses('2027-03-02', 'A'), ses('2027-03-02', 'B', { status: 'planned' })] });
    expect(item(pending, 'two_store_rate').actual).toBe(100);
    expect(pending.unmetDays).toEqual([]);
    const done = run({ today: '2027-03-02', sessions: [...base, ses('2027-03-02', 'A', { sameDayAdded: true })] });
    expect(item(done, 'two_store_rate').actual).toBe(50);
  });
  it('半天支援只要一間；全天支援不進分母，有有效場次則進分母且要一間', () => {
    const half = run({ supportDays: [sup('2027-03-01', 0.5)], sessions: [ses('2027-03-01', 'A')] });
    expect(item(half, 'two_store_rate').actual).toBe(100);
    const out = run({ supportDays: [sup('2027-03-01', 1)], sessions: [ses('2027-03-01', 'A', { status: 'missed' })] });
    expect(item(out, 'two_store_rate')).toMatchObject({ actual: null, status: 'none' });
    const worked = run({ supportDays: [sup('2027-03-01', 1)], sessions: [ses('2027-03-01', 'A')] });
    expect(item(worked, 'two_store_rate').actual).toBe(100);
  });
  it('百分比無條件捨去', () => {
    const sessions = ['01', '02', '03'].flatMap((d) => [ses(`2027-03-${d}`, 'A'), ...(d === '03' ? [] : [ses(`2027-03-${d}`, 'B')])]);
    expect(item(run({ sessions }), 'two_store_rate').actual).toBe(66);
  });
});

describe('IR01 週狀態', () => {
  it('進行中、未開始、已結束', () => {
    expect(run({ today: '2027-03-01' }).inProgress).toBe(true);
    expect(run({ today: '2027-03-07' }).inProgress).toBe(true);
    expect(run({ today: '2027-03-08' }).inProgress).toBe(false);
    const future = run({ today: '2027-02-28' });
    expect(future.inProgress).toBe(false);
    expect(future.items.every((i) => i.status === 'none')).toBe(true);
  });
  it('年曆未發布：calendarReady=false，仍以週一到週五計', () => {
    const k = computeMemberKpi({ userId: 'u1', month: '2027-03', today: '2027-04-10', calendar: { publishedYears: [], days: {} }, targets: [TARGET], sessions: [], supportDays: [], dayNotes: [] }, coverageKpi([], null));
    expect([k.calendarReady, k.weeks[0].workdays, k.weeks.length]).toEqual([false, 5, 5]);
  });
});

describe('IR01 門市完成率', () => {
  const m = { minPct: 16, goalPct: 19 };
  it.each([[19, 'met'], [18, 'min'], [16, 'min'], [15, 'unmet']])('完成 %i%% → %s', (done, status) => {
    expect(coverageKpi([{ total: 60, done }, { total: 40, done: 0 }], m)).toEqual({ storeCount: 2, total: 100, done, pct: done, minPct: 16, goalPct: 19, status });
  });
  it('有門市從沒同步過庫存：不判斷是否達標', () => {
    const m = { minPct: 16, goalPct: 19 };
    expect(coverageKpi([{ total: 10, done: 10, syncedAt: '2027-01-01T00:00:00Z' }, { total: 0, done: 0, syncedAt: null }], m)).toMatchObject({ unsynced: 1, pct: 100, status: 'none' });
  });
  it('沒有同步資料或沒有里程碑：尚無資料', () => {
    expect(coverageKpi([{ total: 0, done: 0 }], m)).toMatchObject({ pct: null, status: 'none' });
    expect(coverageKpi([{ total: 3, done: 1 }], null)).toMatchObject({ pct: 33.3, status: 'none' });
  });
});
