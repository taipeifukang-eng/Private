import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  hqStoreToMonths,
  isNewStore,
  openingDateToTaiwan,
  parseHqJson,
} from '@/lib/workspace/supervisor-pnl/hq-json-parse';
import { calcStoreMonth, DEFAULT_TEMPLATE } from '@/lib/workspace/supervisor-pnl/calc';

const JSON_PATH = 'f:/Desktop/富康程式開發/年度目標設定/富康藥局_2027年度目標設定115.12.3.json';
const has = fs.existsSync(JSON_PATH);

describe('openingDate', () => {
  it('UTC 字串 +8 小時換成台灣日期', () => {
    expect(openingDateToTaiwan('2008-10-26T16:00:00.000Z')).toBe('2008-10-27');
    expect(openingDateToTaiwan('2026-04-30T16:00:00.000Z')).toBe('2026-05-01');
    expect(openingDateToTaiwan(null)).toBeNull();
    expect(openingDateToTaiwan('壞掉')).toBeNull();
  });
  it('新店判斷用台灣開店年', () => {
    expect(isNewStore('2025-03-01', 2027)).toBe(true);
    expect(isNewStore('2024-12-31', 2027)).toBe(false);
    expect(isNewStore(null, 2027)).toBe(false);
  });
});

describe('parseHqJson（合成資料）', () => {
  const mk = (over: Record<string, unknown> = {}) => ({
    name: '測試',
    supervisor: '王某督導區',
    monthTargets: Array(12).fill(10000),
    monthRevenueTargets: Array(12).fill(1000000),
    monthDays: Array(12).fill(30),
    nextYearGrossMargin: 32,
    nextEventRevenueTarget: Array(12).fill(0),
    openingDate: '2016-12-13T16:00:00.000Z',
    nextProfit: 999,
    ...over,
  });
  it('adjustedMonthDays 優先，缺則用 monthDays；adjustedMonthRevenueTargets 優先', () => {
    const r = parseHqJson({
      nextYear: '2027',
      exportDate: '2026-12-03T05:58:33Z',
      stores: [mk({ adjustedMonthDays: Array(12).fill(29), adjustedMonthRevenueTargets: Array(12).fill(1100000) }), mk({ name: '乙' })],
    });
    expect(r.year).toBe(2027);
    expect(r.stores).toHaveLength(2);
    expect(r.stores[0].days[0]).toBe(29);
    expect(r.stores[0].revenue[0]).toBe(1100000);
    expect(r.stores[1].days[0]).toBe(30);
    expect(r.stores[0].supervisor).toBe('王某');
    expect(r.stores[0].openingDateTW).toBe('2016-12-14');
  });
  it('缺欄位的門市擋下；重複名稱略過；完全無效回 block', () => {
    const r = parseHqJson({ nextYear: '2027', stores: [mk({ monthTargets: [1, 2] }), mk({ name: 'A' }), mk({ name: 'A' })] });
    expect(r.stores.map((s) => s.name)).toEqual(['A']);
    expect(r.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['HQ_STORE_INCOMPLETE', 'HQ_STORE_DUPLICATE']));
    expect(parseHqJson(null).issues[0].level).toBe('block');
    expect(parseHqJson({ stores: [] }).issues.some((i) => i.code === 'HQ_JSON_NO_STORES')).toBe(true);
  });
});

describe.skipIf(!has)('parseHqJson（年度目標 JSON 實檔 115.12.3）', () => {
  const parsed = has ? parseHqJson(JSON.parse(fs.readFileSync(JSON_PATH, 'utf-8'))) : null!;
  const get = (n: string) => parsed.stores.find((s) => s.name === n)!;

  it('59 家門市、年度 2027、沒有問題', () => {
    expect(parsed.year).toBe(2027);
    expect(parsed.stores).toHaveLength(59);
    expect(parsed.issues.filter((i) => i.level === 'block')).toEqual([]);
  });

  it('七堵 1 月日均 35000、營業額 3390000，毛利率 32、督導王建貴', () => {
    const s = get('七堵');
    expect(s.daily[0]).toBe(35000);
    expect(s.revenue[0]).toBe(3390000);
    expect(s.gm).toBe(32);
    expect(s.supervisor).toBe('王建貴');
    expect(s.openingDateTW).toBe('2016-12-14');
  });

  it('東科 2 月天數 15、怡仁 1 月 26 天', () => {
    expect(get('東科').days[1]).toBe(15);
    expect(get('怡仁').days[0]).toBe(26);
  });

  it('七堵 1 月：總部毛利額 = 日均 × 天數，營業額 = JSON 值（D = md）', () => {
    const s = get('七堵');
    const months = hqStoreToMonths(s, 2027);
    expect(months).toHaveLength(12);
    const l = calcStoreMonth(
      { store_id: 'x', month: 1, hq: months[0], sup: null, manual: null, fixed_override: null, pick_revenue: null, pick_gp: null },
      'hq',
      { year: 2027, template: DEFAULT_TEMPLATE },
    )!;
    expect(l.gp).toBe(35000 * 31);
    expect(l.revenue).toBeCloseTo(3390000, 4);
  });

  it('全部 59 家、12 個月：總部營業額在 D = md 時都等於 JSON 營業額', () => {
    for (const s of parsed.stores) {
      const ms = hqStoreToMonths(s, 2027);
      ms.forEach((h, i) => {
        const l = calcStoreMonth(
          { store_id: s.name, month: i + 1, hq: { ...h, opening_date: null }, sup: null, manual: null, fixed_override: null, pick_revenue: null, pick_gp: null },
          'hq',
          { year: 2027, template: DEFAULT_TEMPLATE },
        )!;
        expect(l.revenue).toBeCloseTo(s.revenue[i], 3);
      });
    }
  });

  it('南港 4 月是活動月；新店標記（永華 2026-05-01）', () => {
    const ms = hqStoreToMonths(get('南港'), 2027);
    expect(ms[3].event_revenue).toBeGreaterThan(0);
    expect(hqStoreToMonths(get('永華'), 2027)[0].is_new).toBe(true);
    expect(hqStoreToMonths(get('七堵'), 2027)[0].is_new).toBe(false);
    expect(get('永華').openingDateTW).toBe('2026-05-01');
  });
});
