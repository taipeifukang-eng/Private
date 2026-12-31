import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { parseImportSheet, REQUIRED_COLUMNS } from '@/lib/workspace/inventory-rotation/import-parse';

// 合成資料（格式同 DPOS 匯出：第 1 列 GridBand、第 2 列欄名、最後一列合計）。
type Row = Partial<Record<(typeof REQUIRED_COLUMNS)[number], unknown>>;
const line = (品號: string, over: Row = {}): Row => ({
  店號: 'ZT01', 店名: '測試店', '結案?': '未結案!', 品號, 品名: `品${品號}`, 單位: '個', 儲位1: '1001', 盤差量: 0, '盤差額(會員)': 0, 成本: 0, 單位成本: 10, 庫存量: 5, 庫存額: 50, ...over,
});
const sheet = (rows: Row[], summary: Row | null = null) =>
  XLSX.utils.aoa_to_sheet([['GridBand2'], [...REQUIRED_COLUMNS], ...[...rows, ...(summary ? [summary] : [])].map((r) => REQUIRED_COLUMNS.map((c) => r[c] ?? null))]);
const rows = [
  line('3000001', { 盤差量: -2, '盤差額(會員)': -30, 成本: -20.5, 庫存額: 100.25 }),
  line('05000002', { 盤差量: 1, '盤差額(會員)': 40, 成本: 30, 儲位1: '2027/05/01' }),
  line('99000003', { 盤差量: 3, '盤差額(會員)': 9, 成本: 7, 庫存額: 999 }),
];
const total: Row = { '盤差額(會員)': 19, 成本: 16.5 };
const fail = (list: Row[]) => () => parseImportSheet(sheet(list, total));

describe('IR01 匯入解析', () => {
  it('合計列略過；金額只算非排除品項；品號補 8 碼；日期樣儲位視為未設', () => {
    const r = parseImportSheet(sheet(rows, total));
    expect(r).toMatchObject({
      storeCode: 'ZT01', orderNo: null, settled: false, rowCount: 3, itemCount: 2, excludedCount: 1, diffCount: 2,
      netAmount: 9.5, grossAmount: 50.5, stockAmount: 150.25,
    });
    expect(r.items.map((i) => [i.code, i.locationKey])).toEqual([['03000001', '1001'], ['05000002', ''], ['99000003', '1001']]);
    expect(r.items[0]).toMatchObject({ name: '品3000001', unit: '個', location1: '1001', diffQty: -2, diffCost: -20.5, unitCost: 10, stockQty: 5 });
    expect(r.warnings).toHaveLength(2); // 未結案、沒有單號
  });
  it('已結案有單號沒有提醒；合計差 1 元以上、沒有合計列要提醒', () => {
    const done = rows.map((r) => ({ ...r, '結案?': '已結案', 盤點單號: 'A1' }));
    expect(parseImportSheet(sheet(done, total))).toMatchObject({ orderNo: 'A1', settled: true, warnings: [] });
    expect(parseImportSheet(sheet(done, { ...total, 成本: 17.4 })).warnings).toEqual([]);
    expect(parseImportSheet(sheet(done, { ...total, 成本: 17.5 })).warnings[0]).toContain('不一致');
    expect(parseImportSheet(sheet(done)).warnings[0]).toContain('合計列');
  });
  it('缺欄位、多門市、多單號、品號重複、缺品號、數字錯誤、空檔：拒收並指出列號', () => {
    expect(() => parseImportSheet(XLSX.utils.aoa_to_sheet([['店號', '品號']]))).toThrow(/缺少欄位.*店名/);
    expect(fail([rows[0], line('03000009', { 店號: 'ZT02' })])).toThrow(/第 4 列.*一間門市/);
    expect(fail([line('1', { 盤點單號: 'A' }), line('2', { 盤點單號: 'B' })])).toThrow(/第 4 列.*單號/);
    expect(fail([rows[0], line('03000001')])).toThrow(/第 4 列的品號 03000001 和第 3 列重複/);
    expect(fail([line('')])).toThrow(/第 3 列缺少品號/);
    expect(fail([line('1', { 庫存量: 'abc' })])).toThrow(/第 3 列的「庫存量」不是數字/);
    expect(() => parseImportSheet(sheet([], total))).toThrow(/沒有任何商品/);
    expect(() => parseImportSheet(sheet(Array.from({ length: 5001 }, (_, i) => line(String(i + 1)))))).toThrow(/超過 5000/);
  });
});
