import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS } from '@/lib/workspace/general-affairs/import-columns';
import {
  ImportFileError, mapOpeningRow, mapOpeningRows, MAX_OPENING_BYTES, MAX_OPENING_QUANTITY, MAX_OPENING_ROW_QUANTITY, MAX_OPENING_ROWS, OPENING_COLUMNS, OPENING_SHEET_NAME, OPENING_SHEET_READ_ROWS, parseOpeningWorkbook, parseOpeningWorkbookDetailed,
} from '@/lib/workspace/general-affairs/property-import-columns';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const H = OPENING_COLUMNS.filter((c) => ['name', 'acquired_at', 'quantity', 'store_code', 'item_category_code'].includes(c.key)).map((c) => c.header);

function workbook(rows: unknown[][], sheetName = OPENING_SHEET_NAME): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([H, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
// 欄位順序同 OPENING_COLUMNS：品類代碼、名稱、取得日期、數量、門市代碼
const row = (i: number, qty: number | string = 1) => ['MONI', `設備${i}`, '2026-01-01', qty, 'ZT01'];

describe('期初建檔上限：2,000 列', () => {
  it('常數：列數 2,000、全檔數量 2,000、單列 999、檔案 4MB；舊設備匯入仍是 500 列 2MB', () => {
    expect(MAX_OPENING_ROWS).toBe(2000);
    expect(MAX_OPENING_QUANTITY).toBe(2000);
    expect(MAX_OPENING_ROW_QUANTITY).toBe(999);
    expect(MAX_OPENING_BYTES).toBe(4 * 1024 * 1024);
    expect(MAX_IMPORT_ROWS).toBe(500);
    expect(MAX_IMPORT_BYTES).toBe(2 * 1024 * 1024);
  });
  it('剛好 2,000 列可以讀完（sheetRows 沒有被舊的 500 列規則截斷）', () => {
    const rows = parseOpeningWorkbook(workbook(Array.from({ length: 2000 }, (_, i) => row(i + 1))));
    expect(rows).toHaveLength(2000);
    expect(rows[0].row_no).toBe(2);
    expect(rows[1999].row_no).toBe(2001);
    expect(rows[1999].cells.name).toBe('設備2000');
  });
  it('資料列中間夾很多空白列也不會被截斷（讀取範圍是 2 倍列數＋表頭）', () => {
    const data: unknown[][] = [];
    for (let i = 1; i <= 2000; i++) {
      data.push(row(i));
      if (i % 4 === 0) data.push(['', '', '', '', '']);
    }
    // 2,000 筆資料＋500 個空白列 ＝ 2,500 列，仍在讀取範圍內
    const rows = parseOpeningWorkbook(workbook(data));
    expect(rows).toHaveLength(2000);
    expect(rows[1999].cells.name).toBe('設備2000');
  });
  it('2,001 列拒收，訊息寫 2000', () => {
    expect(() => parseOpeningWorkbook(workbook(Array.from({ length: 2001 }, (_, i) => row(i + 1))))).toThrow(/最多匯入 2000 列.*2001 列/);
    expect(() => parseOpeningWorkbook(workbook(Array.from({ length: 2001 }, (_, i) => row(i + 1))))).toThrow(ImportFileError);
  });
  it('工作表實際列數超過讀取上限：拒收並說明，不會無聲截斷（資料在後面的列也一樣）', () => {
    const data: unknown[][] = Array.from({ length: OPENING_SHEET_READ_ROWS + 50 }, () => ['', '', '', '', '']);
    data[0] = row(1);
    data[OPENING_SHEET_READ_ROWS + 20] = row(2); // 讀取上限之外還有資料
    expect(() => parseOpeningWorkbook(workbook(data))).toThrow(ImportFileError);
    expect(() => parseOpeningWorkbook(workbook(data))).toThrow(/工作表有 \d+ 列，超過可讀取的 4002 列/);
  });
  it('工作表剛好在讀取上限內（表頭＋4001 列）仍可讀', () => {
    const data: unknown[][] = Array.from({ length: OPENING_SHEET_READ_ROWS - 1 }, () => ['', '', '', '', '']);
    data[0] = row(1);
    expect(parseOpeningWorkbook(workbook(data))).toHaveLength(1);
  });
  it('範例列略過時會回報略過幾列（預檢摘要用）', () => {
    const buf = workbook([['MONI', '【範例】27 吋螢幕', '2026-01-01', 1, 'ZT01'], ['MONI', '［範例］第二列', '2026-01-01', 1, 'ZT01'], row(1), row(2)]);
    const r = parseOpeningWorkbookDetailed(buf);
    expect(r.skippedExamples).toBe(2);
    expect(r.rows.map((x) => x.cells.name)).toEqual(['設備1', '設備2']);
    expect(parseOpeningWorkbookDetailed(workbook([row(1)])).skippedExamples).toBe(0);
    expect(parseOpeningWorkbook(buf)).toHaveLength(2);
  });
  it('單列數量 1～999；1000 不行', () => {
    expect(mapOpeningRow({ row_no: 2, cells: { name: 'a', acquired_at: '2026-01-01', item_category_code: 'MONI', store_code: 'ZT01', quantity: '999' } }).errors).toEqual([]);
    expect(mapOpeningRow({ row_no: 2, cells: { name: 'a', acquired_at: '2026-01-01', item_category_code: 'MONI', store_code: 'ZT01', quantity: '1000' } }).errors.join()).toContain('單一列的數量最多 999 件');
  });
  it('單列超過 999 的錯誤訊息白話：說明分成多列、合計仍可到 2,000；非數字才顯示「不是有效的數量」', () => {
    const msg = (q: string) => mapOpeningRow({ row_no: 2, cells: { name: 'a', acquired_at: '2026-01-01', item_category_code: 'MONI', store_code: 'ZT01', quantity: q } }).errors.join();
    expect(msg('1200')).toContain('分成多列');
    expect(msg('1200')).toContain('2,000');
    expect(msg('0')).toContain('不是有效的數量');
    expect(msg('abc')).toContain('不是有效的數量');
  });
  it('全檔數量合計 2,000：依列序累加，超過的那一列起不能匯入', () => {
    const mk = (n: number, q: number) => ({ row_no: n, cells: { name: `n${n}`, acquired_at: '2026-01-01', item_category_code: 'MONI', store_code: 'ZT01', quantity: String(q) } });
    const mapped = mapOpeningRows([mk(2, 999), mk(3, 999), mk(4, 3), mk(5, 1)]);
    expect(mapped.map((m) => m.row !== null)).toEqual([true, true, false, false]);
    expect(mapped[2].errors.join()).toContain('數量合計超過 2,000');
    // 剛好 2,000 件可以，再多 1 件就不行
    const ok = mapOpeningRows([mk(2, 999), mk(3, 999), mk(4, 2)]);
    expect(ok.every((m) => m.row !== null)).toBe(true);
    expect(mapOpeningRows([mk(2, 999), mk(3, 999), mk(4, 2), mk(5, 1)]).map((m) => m.row !== null)).toEqual([true, true, true, false]);
  });
});

describe('期初建檔 2,000 列版資料庫函式與檔案（DEV 遷移＋正式區補丁 107）', () => {
  const DEV = 'supabase/workspace-dev/20261205130000_ga_opening_import_2000';
  const PROD = 'docs/vue-workspace/parity-plan/m9-sql/107_ga_opening_import_2000';
  const fnBody = (t: string) => t.slice(t.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_property_opening_import('), t.indexOf('$fn$;', t.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_property_opening_import(')) + 5);
  it('檔案齊全、LF、無 NUL', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`]) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(200);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('函式本體：上限 2000、單列 999、仍要財產管理權限、仍是整段撤回的預檢、不用 service_role', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = fnBody(read(f));
      expect(t, f).toContain('c_max_rows CONSTANT integer := 2000');
      expect(t, f).toContain('c_max_qty CONSTANT integer := 999');
      expect(t, f).toContain("has_permission(v_uid, 'general_affairs.property.manage')");
      expect(t, f).toContain("ERRCODE = 'P0A01'");
      expect(t, f).toContain('單次最多匯入 2000 列，請分檔');
      expect(t, f).not.toMatch(/service_role/);
      expect(t, f).not.toContain('FOR r IN SELECT * FROM jsonb_array_elements'); // 不再逐列迴圈
      expect(t, f).not.toMatch(/ga_assign_equipment_property\(/); // 不再逐件呼叫給號函式
    }
  });
  it('正式區補丁 107 與 DEV 的函式本體完全一致', () => {
    expect(fnBody(read(`${PROD}.sql`))).toBe(fnBody(read(`${DEV}.sql`)));
  });
  it('正式區補丁有 md5 守衛：101 原版與 107 版，且 DEV 現行原版 md5 與 101 檔一致', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('ffba5a91305bd7ab906ae2e0e60194b1');
    expect(t).toMatch(/NOT IN \('ffba5a91305bd7ab906ae2e0e60194b1','[0-9a-f]{32}'\)/);
    expect(t).toContain("replace(prosrc,E'\\r','')");
    expect(t).toContain('已中止、未做任何修改');
    expect(read(`${DEV}.sql`)).toContain('ffba5a91305bd7ab906ae2e0e60194b1');
  });
  it('rollback 換回 300 列原版（逐列迴圈）；原版函式本文與 101 檔一致', () => {
    const rb = fnBody(read(`${PROD}.rollback.sql`));
    expect(rb).toContain('IF v_n > 300 THEN');
    expect(rb).toBe(fnBody(read('docs/vue-workspace/parity-plan/m9-sql/101_ga_property_register.sql')));
    expect(fnBody(read(`${DEV}.rollback.sql`))).toBe(rb);
  });
  it('不動被保護的函式與表', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_receive/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_dispatch/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_property_no/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_assign_equipment_property/i);
    }
  });
  it('DEV 套用腳本有環境守衛；README 有 107 段落', () => {
    const t = read('scripts/apply-workspace-ga-opening-import-2000-dev.cjs');
    expect(t).toContain('assertDevEnvironment');
    expect(t).toContain('startsWith("mjpd")');
    expect(t).toContain('20261205130000_ga_opening_import_2000');
    expect(read('docs/vue-workspace/parity-plan/m9-sql/README.md')).toContain('107_ga_opening_import_2000');
  });
});
