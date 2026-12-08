import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  mapOpeningRow, mapOpeningRows, mapSingleOpening, OPENING_COLUMNS, OPENING_SHEET_NAME, openingHeaderLabel, parseOpeningWorkbook,
} from '@/lib/workspace/general-affairs/property-import-columns';
import { buildOpeningTemplate, openingExampleRows, openingGuideSections, type OpeningTemplateReference } from '@/lib/workspace/general-affairs/property-opening-template';
import { mergeOpeningResult } from '@/lib/workspace/general-affairs/property-register-rules';

// 第一期 B 組：期初建檔匯入範本新增選填欄「DPOS 貨號」（放在品號之後；以欄名辨識；舊範本仍可用）

const ref: OpeningTemplateReference = {
  stores: [{ store_code: 'ZT01', store_name: '中正店', short_name: '中正' }],
  itemCategories: [{ code: 'MONI', name: '螢幕', mgmt_code: '01', default_asset_class_code: '71', default_useful_life_years: 5, is_info_storage: false, label_spec: 'BIG' }],
  locations: [{ code: 'WH01', name: '總倉' }], departments: [{ code: 'FIN', name: '財務部' }],
  assetClasses: [{ code: '71', name: '資訊設備' }], mgmtCategories: [{ code: '01', name: '電腦與週邊' }],
};

function workbook(headers: string[], rows: (string | number)[][]) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([headers, ...rows]), OPENING_SHEET_NAME);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
const NEW_HEADERS = OPENING_COLUMNS.map((c) => openingHeaderLabel(c));

describe('欄位定義', () => {
  it('新增「DPOS 貨號」欄：選填、放在品號之後、文字格式', () => {
    const keys = OPENING_COLUMNS.map((c) => c.key);
    expect(keys.indexOf('dpos_code')).toBe(keys.indexOf('part_code') + 1);
    const col = OPENING_COLUMNS.find((c) => c.key === 'dpos_code')!;
    expect(col.header).toBe('DPOS 貨號');
    expect(col.required).toBeFalsy();
    expect(col.text).toBe(true);
    expect(openingHeaderLabel(col)).toBe('DPOS 貨號');
  });
});

describe('以欄名辨識：新舊範本都能讀', () => {
  const row = (extra: Record<string, string>) => OPENING_COLUMNS.map((c) => (c.key === 'name' ? '27 吋螢幕' : c.key === 'item_category_code' ? 'MONI' : c.key === 'acquired_at' ? '2025-03-15' : c.key === 'store_code' ? 'ZT01' : extra[c.key] ?? ''));
  it('新範本：讀到 DPOS 貨號，轉成資料庫列的 dpos_code', () => {
    const rows = parseOpeningWorkbook(workbook(NEW_HEADERS, [row({ dpos_code: ' DP-100234 ' })]));
    expect(rows[0].cells.dpos_code).toBe('DP-100234');
    const m = mapOpeningRows(rows)[0];
    expect(m.errors).toEqual([]);
    expect(m.row?.dpos_code).toBe('DP-100234');
  });
  it('舊範本（沒有 DPOS 貨號欄）：照常可匯入，dpos_code 是 null', () => {
    const oldCols = OPENING_COLUMNS.filter((c) => c.key !== 'dpos_code');
    const headers = oldCols.map((c) => openingHeaderLabel(c));
    const data = oldCols.map((c) => (c.key === 'name' ? '舊範本螢幕' : c.key === 'item_category_code' ? 'MONI' : c.key === 'acquired_at' ? '2025-03-15' : c.key === 'store_code' ? 'ZT01' : ''));
    const rows = parseOpeningWorkbook(workbook(headers, [data]));
    const m = mapOpeningRows(rows)[0];
    expect(m.errors).toEqual([]);
    expect(m.row?.dpos_code).toBeNull();
    expect(m.row?.name).toBe('舊範本螢幕');
  });
  it('欄位順序不同也能讀（不依欄位位置）：把 DPOS 貨號搬到最後一欄', () => {
    const cols = [...OPENING_COLUMNS.filter((c) => c.key !== 'dpos_code'), OPENING_COLUMNS.find((c) => c.key === 'dpos_code')!];
    const headers = cols.map((c) => openingHeaderLabel(c));
    const data = cols.map((c) => (c.key === 'name' ? '螢幕' : c.key === 'item_category_code' ? 'MONI' : c.key === 'acquired_at' ? '2025-03-15' : c.key === 'store_code' ? 'ZT01' : c.key === 'dpos_code' ? 'DP-7' : ''));
    const m = mapOpeningRows(parseOpeningWorkbook(workbook(headers, [data])))[0];
    expect(m.row?.dpos_code).toBe('DP-7');
    expect(m.row?.item_category_code).toBe('MONI');
  });
  it('DPOS 貨號空白：存 null（選填）', () => {
    const m = mapOpeningRows(parseOpeningWorkbook(workbook(NEW_HEADERS, [row({ dpos_code: '   ' })])))[0];
    expect(m.row?.dpos_code).toBeNull();
  });
});

describe('格式檢查', () => {
  const ok = { name: '螢幕', item_category_code: 'MONI', acquired_at: '2025-03-15', store_code: 'ZT01' };
  it('超過 60 字：該列報錯，白話指出欄位', () => {
    const m = mapSingleOpening({ ...ok, dpos_code: 'X'.repeat(61) });
    expect(m.row).toBeNull();
    expect(m.errors.join('')).toContain('DPOS 貨號');
    expect(m.errors.join('')).toContain('60');
  });
  it('單筆新增也收 dpos_code', () => {
    expect(mapSingleOpening({ ...ok, dpos_code: 'DP-1' }).row?.dpos_code).toBe('DP-1');
    expect(mapOpeningRow({ row_no: 5, cells: { ...ok, dpos_code: '' } }).row?.dpos_code).toBeNull();
  });
});

describe('預檢結果合併：DPOS 警告不擋匯入', () => {
  it('資料庫回 dpos_warning：預檢列有 dposWarning，但該列仍是通過', () => {
    const mapped = mapOpeningRows([{ row_no: 2, cells: { name: '螢幕', item_category_code: 'MONI', acquired_at: '2025-03-15', store_code: 'ZT01', dpos_code: 'DP-2' } }]);
    const merged = mergeOpeningResult(mapped, {
      committed: false, errors: [],
      rows: [{ row_no: 2, name: '螢幕', quantity: 1, part_code: '01MONI001', part_created: false, part_changed: false, property_type: 'NONE', first_property_no: null, last_property_no: null, first_asset_code: null, last_asset_code: null, holder_kind: 'STORE', dpos_warning: '品號 01MONI001 已有 DPOS 貨號「DP-1」，與本列的「DP-2」不同，維持原值' }],
    });
    expect(merged.rows[0].ok).toBe(true);
    expect(merged.rows[0].dposWarning).toContain('維持原值');
    expect(merged.summary.errorCount).toBe(0);
  });
  it('沒有警告就是 null', () => {
    const mapped = mapOpeningRows([{ row_no: 2, cells: { name: '螢幕', item_category_code: 'MONI', acquired_at: '2025-03-15', store_code: 'ZT01' } }]);
    expect(mergeOpeningResult(mapped, { committed: false, errors: [], rows: [] }).rows[0].dposWarning).toBeNull();
  });
});

describe('下載範本、填寫說明、示範資料同步', () => {
  it('範本「填寫」分頁表頭含 DPOS 貨號（在品號之後），範例列有貨號', () => {
    const buf = buildOpeningTemplate(ref);
    const wb = XLSX.read(buf, { type: 'buffer' });
    const sheet = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[OPENING_SHEET_NAME], { header: 1, defval: '' });
    const header = (sheet[0] as string[]).map((h) => String(h).replace(/[*△]+$/, ''));
    expect(header.indexOf('DPOS 貨號')).toBe(header.indexOf('品號') + 1);
    expect(openingExampleRows(ref)[0].dpos_code).toBe('DP-100234');
  });
  it('填寫說明有 DPOS 貨號的欄位說明、不覆蓋規則與「以欄名辨識、舊範本可用」', () => {
    const text = JSON.stringify(openingGuideSections());
    expect(text).toContain('DPOS 貨號');
    expect(text).toContain('維持原值');
    expect(text).toContain('舊版範本');
    expect(text).toContain('不做 DPOS 系統自動對帳');
    expect(text).not.toContain('換欄位順序');
  });
});
