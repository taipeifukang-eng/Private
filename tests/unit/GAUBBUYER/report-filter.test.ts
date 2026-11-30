import { describe, expect, it } from 'vitest';
import { appendFilterNote, matrixWorkbookSheets, periodSheet, reportFileName, type MatrixData } from '../../../lib/workspace/general-affairs/utility-report-matrix';

// ga-ub-buyer-split：Excel 的篩選說明只在最後追加一列，不動既有列位置；檔名可帶篩選後綴。
const row = { store_id: null, store_code: null, location_name: '甲', WATER: 1, ELECTRICITY: 2, PHONE: 3, INTERNET: 4, total: 10, bill_count: 4 };
const totals = { WATER: 1, ELECTRICITY: 2, PHONE: 3, INTERNET: 4, total: 10, bill_count: 4 };
const cell = (n: number) => ({ WATER: n, ELECTRICITY: 0, PHONE: 0, INTERNET: 0, total: n, bill_count: 1 });
const data: MatrixData = { year: 2038, rows: [{ store_id: null, store_code: null, location_name: '甲', months: Array.from({ length: 12 }, (_, i) => cell(i)) }], month_totals: Array.from({ length: 12 }, (_, i) => cell(i)) };

describe('篩選說明列', () => {
  it('appendFilterNote：有說明才加；不動原本的列', () => {
    const s = { name: 'x', aoa: [['a'], ['b']] };
    expect(appendFilterNote(s, '')).toBe(s);
    expect(appendFilterNote(s, null)).toBe(s);
    expect(appendFilterNote(s, '篩選：已排除加盟店').aoa).toEqual([['a'], ['b'], ['篩選：已排除加盟店']]);
    expect(s.aoa).toHaveLength(2);
  });
  it('periodSheet：沒有說明與原本完全相同；有說明只多最後一列', () => {
    const plain = periodSheet([row], totals, '03月');
    const note = periodSheet([row], totals, '03月', '篩選：買受人＝甲');
    expect(note.aoa.slice(0, -1)).toEqual(plain.aoa);
    expect(note.aoa[note.aoa.length - 1]).toEqual(['篩選：買受人＝甲']);
  });
  it('matrixWorkbookSheets：每個分頁最後一列是說明；沒說明時與原本相同', () => {
    const plain = matrixWorkbookSheets(data);
    const note = matrixWorkbookSheets(data, '篩選：已排除加盟店');
    expect(note).toHaveLength(plain.length);
    note.forEach((s, i) => {
      expect(s.aoa.slice(0, -1)).toEqual(plain[i].aoa);
      expect(s.aoa[s.aoa.length - 1]).toEqual(['篩選：已排除加盟店']);
    });
  });
  it('檔名：沒有後綴不變；有後綴加在副檔名前', () => {
    expect(reportFileName('matrix', 2038)).toBe('水電話費總表_2038年度逐月.xlsx');
    expect(reportFileName('month', 2038, '2038-03')).toBe('水電話費報表_2038-03月報表.xlsx');
    expect(reportFileName('matrix', 2038, null, '-富康-排除加盟')).toBe('水電話費總表_2038年度逐月-富康-排除加盟.xlsx');
    expect(reportFileName('quarter', 2038, '2', '-排除加盟')).toBe('水電話費報表_2038年第2季-排除加盟.xlsx');
    expect(reportFileName('year', 2038, null, '-排除加盟')).toBe('水電話費報表_2038年報表-排除加盟.xlsx');
  });
});
