import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  ImportFileError, mapOpeningRow, mapOpeningRows, mapSingleOpening, OPENING_COLUMNS, parseOpeningWorkbook,
} from '@/lib/workspace/general-affairs/property-import-columns';
import { mergeOpeningResult } from '@/lib/workspace/general-affairs/property-register-rules';

const raw = (cells: Record<string, string>, row_no = 2) => ({ row_no, cells });
const ok = { name: '螢幕', item_category_code: 'MONI', acquired_at: '2026-11-01', amount_gross: '25000', store_code: 'ZT01' };

function workbook(headers: string[], rows: unknown[][]): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '期初建檔');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
const H = (keys: string[]) => keys.map((k) => OPENING_COLUMNS.find((c) => c.key === k)!.header);

describe('期初建檔 Excel 欄位與格式檢查', () => {
  it('欄位表頭不重複、必填只有名稱與取得日期', () => {
    const headers = OPENING_COLUMNS.map((c) => c.header);
    expect(new Set(headers).size).toBe(headers.length);
    expect(OPENING_COLUMNS.filter((c) => c.required).map((c) => c.key)).toEqual(['name', 'acquired_at']);
  });
  it('最簡單的一列轉成資料庫列：數量預設 1、狀態留空（由資料庫依放置處決定）', () => {
    const m = mapOpeningRow(raw(ok));
    expect(m.errors).toEqual([]);
    expect(m.row).toMatchObject({ name: '螢幕', item_category_code: 'MONI', acquired_at: '2026-11-01', amount_gross: 25000, quantity: 1, status: null, store_code: 'ZT01', part_code: null });
  });
  it('品號與品類至少填一個；放置處三選一', () => {
    expect(mapOpeningRow(raw({ ...ok, item_category_code: '' })).errors.join()).toContain('至少要填一個');
    expect(mapOpeningRow(raw({ ...ok, store_code: '' })).errors.join()).toContain('放在哪裡');
    expect(mapOpeningRow(raw({ ...ok, department: '財務部' })).errors.join()).toContain('不要再填');
    expect(mapOpeningRow(raw({ ...ok, store_code: '', department: '財務部', location: 'WH1' })).errors.join()).toContain('只能填一個');
    expect(mapOpeningRow(raw({ ...ok, store_code: '', custodian: '王小明', location: 'WH1' })).errors.join()).toContain('搭配');
    expect(mapOpeningRow(raw({ ...ok, store_code: '', department: '財務部', custodian: '王小明' })).errors).toEqual([]);
  });
  it('日期、金額、數量、耐用年數格式', () => {
    expect(mapOpeningRow(raw({ ...ok, acquired_at: '2026/13/40' })).errors.join()).toContain('不是有效日期');
    expect(mapOpeningRow(raw({ ...ok, acquired_at: '2026/1/5' })).row?.acquired_at).toBe('2026-01-05');
    expect(mapOpeningRow(raw({ ...ok, amount_gross: '-1' })).errors.join()).toContain('不是有效的金額');
    expect(mapOpeningRow(raw({ ...ok, amount_gross: '1,200.5' })).row?.amount_gross).toBe(1200.5);
    expect(mapOpeningRow(raw({ ...ok, amount_gross: '100', amount_net: '200' })).errors.join()).toContain('不可大於含稅金額');
    expect(mapOpeningRow(raw({ ...ok, quantity: '0' })).errors.join()).toContain('數量');
    expect(mapOpeningRow(raw({ ...ok, quantity: '1.5' })).errors.join()).toContain('數量');
    expect(mapOpeningRow(raw({ ...ok, quantity: '1000' })).errors.join()).toContain('數量');
    expect(mapOpeningRow(raw({ ...ok, quantity: '999' })).errors).toEqual([]);
    expect(mapOpeningRow(raw({ ...ok, useful_life_years: '100' })).errors.join()).toContain('年數');
  });
  it('數量大於 1 時序號與舊財產編號要分列填寫', () => {
    expect(mapOpeningRow(raw({ ...ok, quantity: '2', serial_number: 'SN1' })).errors.join()).toContain('序號');
    expect(mapOpeningRow(raw({ ...ok, quantity: '2', legacy_property_no: 'A-1' })).errors.join()).toContain('舊財產編號');
    expect(mapOpeningRow(raw({ ...ok, quantity: '1', serial_number: 'SN1', legacy_property_no: 'A-1' })).errors).toEqual([]);
    expect(mapOpeningRow(raw({ ...ok, quantity: '3' })).row?.quantity).toBe(3);
  });
  it('不再有設備分類與料件分類欄；舊欄位有填也忽略', () => {
    const keys = OPENING_COLUMNS.map((c) => c.key);
    expect(keys).not.toContain('equipment_category_code');
    expect(keys).not.toContain('part_category_code');
    const m = mapOpeningRow(raw({ ...ok, equipment_category_code: 'IC01', part_category_code: 'X' }));
    expect(m.errors).toEqual([]);
    expect(m.row).not.toHaveProperty('equipment_category_code');
    expect(m.row).not.toHaveProperty('part_category_code');
  });
  it('庫存中：只能放庫存位置，放門市或使用單位會擋', () => {
    expect(mapOpeningRow(raw({ ...ok, store_code: '', location: 'WH1', status: '庫存中' })).row?.status).toBe('IN_STOCK');
    expect(mapOpeningRow(raw({ ...ok, store_code: '', location: 'WH1', status: 'in_stock' })).row?.status).toBe('IN_STOCK');
    expect(mapOpeningRow(raw({ ...ok, status: '庫存中' })).errors.join()).toContain('庫存中');
    expect(mapOpeningRow(raw({ ...ok, store_code: '', department: '財務部', status: 'IN_STOCK' })).errors.join()).toContain('庫存位置');
  });
  it('狀態收五種中文或代碼，報廢不收', () => {
    expect(mapOpeningRow(raw({ ...ok, status: '備品' })).row?.status).toBe('SPARE');
    expect(mapOpeningRow(raw({ ...ok, status: 'RETIRED' })).row?.status).toBe('RETIRED');
    expect(mapOpeningRow(raw({ ...ok, status: '報廢' })).errors.join()).toContain('不是有效的狀態');
    for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(mapOpeningRow(raw({ ...ok, status: bad })).errors.join(), bad).toContain('不是有效的狀態');
  });
  it('長度限制與必填', () => {
    expect(mapOpeningRow(raw({ ...ok, name: '' })).errors.join()).toContain('「名稱」必填');
    expect(mapOpeningRow(raw({ ...ok, name: 'x'.repeat(201) })).errors.join()).toContain('最長 200');
  });
  it('單筆新增用同一套檢查（錯誤時 row 為 null）', () => {
    expect(mapSingleOpening({ ...ok, quantity: '2' }).row).not.toBeNull();
    const bad = mapSingleOpening({ ...ok, store_code: '' });
    expect(bad.row).toBeNull();
    expect(bad.errors.length).toBeGreaterThan(0);
  });
});

describe('期初建檔 Excel 檔案讀取', () => {
  const keys = ['name', 'item_category_code', 'acquired_at', 'amount_gross', 'quantity', 'store_code', 'serial_number'];
  it('讀第一個工作表、略過空白列、記錄 Excel 列號、日期序號轉成日期', () => {
    const buf = workbook(H(keys), [['螢幕', 'MONI', 46327, 25000, 2, 'ZT01', ''], ['', '', '', '', '', '', ''], ['主機', 'COMP', '2026-11-02', 90000, 1, 'ZT01', 'SN9']]);
    const rows = parseOpeningWorkbook(buf);
    expect(rows.map((r) => r.row_no)).toEqual([2, 4]);
    expect(rows[0].cells.acquired_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rows[1].cells.serial_number).toBe('SN9');
    expect(mapOpeningRows(rows)[0].row?.quantity).toBe(2);
  });
  it('缺少必填欄位標題整個檔案拒收；沒有資料列拒收；非 xlsx 拒收', () => {
    expect(() => parseOpeningWorkbook(workbook(H(['name']), [['a']]))).toThrow(/缺少/);
    expect(() => parseOpeningWorkbook(workbook(H(['name', 'acquired_at']), []))).toThrow(ImportFileError);
    expect(() => parseOpeningWorkbook(Buffer.from('hello world'))).toThrow(/不是 Excel/);
  });
  it('超過 2,000 列拒收（2026-12 由 300 列提高）', () => {
    const many = Array.from({ length: 2001 }, (_, i) => [`n${i}`, '2026-01-01']);
    expect(() => parseOpeningWorkbook(workbook(H(['name', 'acquired_at']), many))).toThrow(/最多匯入 2000/);
  });
});

describe('預檢結果合併', () => {
  it('格式錯誤列與資料庫錯誤列都標成有問題，通過列帶出編號', () => {
    const mapped = [
      mapOpeningRow(raw({ ...ok }, 2)),
      mapOpeningRow(raw({ ...ok, name: '' }, 3)),
      mapOpeningRow(raw({ ...ok, name: '主機', quantity: '2' }, 4)),
    ];
    const db = {
      committed: false,
      errors: [{ row_no: 4, error: '找不到門市代碼「ZT01」' }],
      rows: [{ row_no: 2, name: '螢幕', quantity: 1, part_code: '01MONI001', part_created: true, part_changed: false, property_type: 'CONTROL', first_property_no: 'FKR87100001', last_property_no: 'FKR87100001', first_asset_code: 'MONI20261101001', last_asset_code: 'MONI20261101001', holder_kind: 'STORE' }],
    };
    const m = mergeOpeningResult(mapped, db);
    expect(m.summary).toEqual({ total: 3, okCount: 1, errorCount: 2, equipmentCount: 1 });
    expect(m.rows[0]).toMatchObject({ ok: true, partCode: '01MONI001', partCreated: true, firstPropertyNo: 'FKR87100001' });
    expect(m.rows[1].errors.join()).toContain('必填');
    expect(m.rows[2].errors).toEqual(['找不到門市代碼「ZT01」']);
  });
});
