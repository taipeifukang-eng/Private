// 門市統計匯入防呆的純函式（規格：docs/vue-workspace/parity-plan/store-stats-import-guard-spec.md）。
import { describe, expect, it } from 'vitest';
import { checkImportMonth, compareWithPrevious, isMonthEnded, parseFileMonth, previousMonth, type PreviousFigure, type StatsFigure } from '@/lib/monthly-stats/import-guard';

const NOW = new Date('2027-03-15T04:00:00Z');

describe('檔名月份', () => {
  it.each([
    ['115.11月匯入業務營業資訊.xlsx', '2026-11'],
    ['115.1月匯入業務營業資訊.xlsx', '2026-01'],
    ['115.01月匯入業務營業資訊.xlsx', '2026-01'],
    ['115.12月匯入業務營業資訊(1).xlsx', '2026-12'],
    ['116.1月.xlsx', '2027-01'],
    ['90.4月stats.xlsx', '2001-04'],
  ])('%s → %s', (name, month) => expect(parseFileMonth(name)).toBe(month));

  it.each(['stats.xlsx', '匯入115.11月.xlsx', '115.13月.xlsx', '115.0月.xlsx', '115.11.xlsx', '115-11月.xlsx', '2026.11月.xlsx', '115.111月.xlsx', ''])(
    '%s 解析不到', (name) => expect(parseFileMonth(name)).toBeNull());

  it('解析不到：訊息寫出檔名與所選月份', () => {
    const r = checkImportMonth('stats.xlsx', '2026-12', NOW);
    expect(r.message).toContain('stats.xlsx');
    expect(r.message).toContain('2026-12');
  });
  it('月份不同：訊息同時寫出檔名月份與所選月份', () => {
    const r = checkImportMonth('115.11月匯入業務營業資訊.xlsx', '2026-12', NOW);
    expect(r.message).toContain('115 年 11 月（2026-11）');
    expect(r.message).toContain('115 年 12 月（2026-12）');
  });
  it('相同且已結束：通過', () => expect(checkImportMonth('115.12月.xlsx', '2026-12', NOW).message).toBeNull());
});

describe('月份已結束（台北時間）', () => {
  it('台北月底 23:59 仍未結束，次月 1 號 00:00 起可匯入', () => {
    expect(isMonthEnded('2026-12', new Date('2026-12-31T15:59:59Z'))).toBe(false);
    expect(isMonthEnded('2026-12', new Date('2026-12-31T16:00:00Z'))).toBe(true);
    expect(checkImportMonth('115.12月.xlsx', '2026-12', new Date('2026-12-31T15:59:59Z')).message).toContain('尚未結束');
  });
  it('跨年：116.1月 要到 2027-02-01（台北）', () => {
    expect(checkImportMonth('116.1月.xlsx', '2027-01', new Date('2027-01-31T15:59:59Z')).message).toContain('尚未結束');
    expect(checkImportMonth('116.1月.xlsx', '2027-01', new Date('2027-01-31T16:00:00Z')).message).toBeNull();
  });
  it('上個月：1 月比上年 12 月', () => {
    expect(previousMonth('2027-01')).toBe('2026-12');
    expect(previousMonth('2026-12')).toBe('2026-11');
  });
});

describe('與上個月比對門檻', () => {
  const figure = (i: number, gross = 1000 + i, customers = 100 + i): StatsFigure => ({ storeCode: `S${i}`, storeName: '', gross, customers });
  const run = (total: number, sameCount: number) => {
    const rows = Array.from({ length: total }, (_, i) => figure(i));
    const previous = new Map<string, PreviousFigure>(rows.map((r, i) => [r.storeCode, { gross: r.gross + (i < sameCount ? 0 : 1), customers: r.customers }]));
    return compareWithPrevious(rows, previous);
  };
  it.each([
    [2, 2, false], // 不足 3 家
    [3, 3, true],
    [6, 3, true], // 剛好一半
    [7, 3, false], // 不到一半
    [60, 29, false],
    [60, 30, true],
  ])('可比對 %i 家、相同 %i 家 → 需確認 %s', (total, same, expected) => {
    const r = run(total, same);
    expect([r.comparable, r.same.length, r.needsConfirm]).toEqual([total, same, expected]);
  });
  it('檔案毛利 0、上月沒資料或上月毛利 0 的門市不算可比對', () => {
    const rows = [figure(1, 0, 0), figure(2), figure(3)];
    const r = compareWithPrevious(rows, new Map([['S1', { gross: 0, customers: 0 }], ['S3', { gross: 0, customers: 103 }]]));
    expect(r.comparable).toBe(0);
    expect(r.needsConfirm).toBe(false);
  });
  it('只有毛利相同、來客數不同不算相同', () => {
    const rows = [figure(1), figure(2), figure(3)];
    const r = compareWithPrevious(rows, new Map(rows.map((x) => [x.storeCode, { gross: x.gross, customers: x.customers + 1 }])));
    expect(r.same).toHaveLength(0);
  });
});
