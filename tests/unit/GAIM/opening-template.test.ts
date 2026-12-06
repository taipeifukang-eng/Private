import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import * as XLSX from 'xlsx';
import { assertSafeZip } from '@/lib/workspace/general-affairs/import-columns';
import {
  ImportFileError, isOpeningExampleName, mapOpeningRows, normalizeOpeningHeader, OPENING_COLUMNS, OPENING_EXAMPLE_MARK, OPENING_SHEET_NAME, openingHeaderLabel, parseOpeningWorkbook,
} from '@/lib/workspace/general-affairs/property-import-columns';
import { buildOpeningTemplate, openingExampleRows, openingGuideSections, renderOpeningGuideHtml, type OpeningTemplateReference } from '@/lib/workspace/general-affairs/property-opening-template';
import { crc32, zipFiles } from '@/lib/workspace/general-affairs/xlsx-writer';

const ref: OpeningTemplateReference = {
  stores: [{ store_code: 'ZT01', store_name: '中正店', short_name: '中正' }, { store_code: 'ZT02', store_name: '大安店' }],
  equipmentCategories: [{ code: 'IC01', name: '電腦設備' }, { code: 'IC0501', name: '螢幕' }, { code: 'ZZ', name: '第一層' }],
  itemCategories: [
    { code: 'MONI', name: '螢幕', mgmt_code: '01', default_asset_class_code: '71', default_useful_life_years: 5, is_info_storage: false, label_spec: 'BIG' },
    { code: 'COMP', name: '電腦主機', mgmt_code: '01', default_asset_class_code: '71', default_useful_life_years: 5, is_info_storage: true, label_spec: 'BIG' },
    { code: 'BAGS', name: '袋子', mgmt_code: '03', default_asset_class_code: null, default_useful_life_years: null, is_info_storage: false, label_spec: 'NONE' },
  ],
  locations: [{ code: 'WH01', name: '總倉' }, { code: null, name: '二倉' }],
  departments: [{ code: 'FIN', name: '財務部' }, { code: null, name: '資訊部' }],
  assetClasses: [{ code: '71', name: '資訊設備' }, { code: '61', name: '辦公設備' }],
  mgmtCategories: [{ code: '01', name: '電腦與週邊' }, { code: '03', name: '耗材' }],
  partCategories: [{ code: 'OPENING-EQUIP', name: '期初建檔設備' }],
};

/** 解開 zip 裡的一個檔案文字（測試用，只支援我們自己的 zip：中央目錄 + deflate）。 */
function unzipText(buf: Buffer, name: string): string {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const entries = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < entries; i++) {
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const xlen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const n = buf.subarray(off + 46, off + 46 + nlen).toString('utf8');
    if (n === name) {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const data = buf.subarray(start, start + csize);
      return (method === 8 ? inflateRawSync(data) : data).toString('utf8');
    }
    off += 46 + nlen + xlen + clen;
  }
  throw new Error(`zip 裡找不到 ${name}`);
}

describe('xlsx-writer：zip', () => {
  it('crc32 與標準測試向量一致', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('zipFiles 產生的檔案可被 xlsx 套件的 zip 讀取器與安全檢查接受', () => {
    const z = zipFiles([{ name: 'a.txt', data: new TextEncoder().encode('hello') }, { name: 'dir/b.txt', data: new TextEncoder().encode('世界'.repeat(100)) }]);
    expect(() => assertSafeZip(z)).not.toThrow();
    expect(unzipText(z, 'dir/b.txt')).toBe('世界'.repeat(100));
  });
});

describe('期初建檔範本（xlsx）', () => {
  const buf = buildOpeningTemplate(ref);
  const wb = XLSX.read(buf);

  it('是合法的 xlsx：通過安全檢查，xlsx 套件讀得回來', () => {
    expect(buf[0]).toBe(0x50);
    expect(() => assertSafeZip(buf)).not.toThrow();
    expect(buf.length).toBeLessThan(200 * 1024);
  });
  it('分頁順序：說明在第一頁、填寫第二頁、代碼對照、清單（隱藏）', () => {
    expect(wb.SheetNames).toEqual(['說明', '填寫', '代碼對照', '清單']);
    expect(wb.Workbook?.Sheets?.map((s) => s.Hidden || 0)).toEqual([0, 0, 0, 1]);
  });
  it('填寫分頁：表頭標示必填（*）與條件必填（△），欄位順序同 OPENING_COLUMNS，第 2、3 列是範例', () => {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['填寫'], { header: 1, defval: '' });
    expect(grid[0]).toEqual(OPENING_COLUMNS.map((c) => openingHeaderLabel(c)));
    expect(grid[0]).toContain('名稱*');
    expect(grid[0]).toContain('取得日期*');
    for (const h of ['品號△', '品類代碼△', '門市代碼△', '使用單位△', '庫存位置△']) expect(grid[0]).toContain(h);
    expect(grid[0]).toContain('保管人');
    expect(grid).toHaveLength(3);
    const nameIdx = OPENING_COLUMNS.findIndex((c) => c.key === 'name');
    expect(String(grid[1][nameIdx]).startsWith(OPENING_EXAMPLE_MARK)).toBe(true);
    expect(String(grid[2][nameIdx]).startsWith(OPENING_EXAMPLE_MARK)).toBe(true);
  });
  it('填寫分頁：凍結表頭、資料驗證（下拉選單來自隱藏的清單分頁、數量與金額檢查）', () => {
    const sheet = unzipText(buf, 'xl/worksheets/sheet2.xml');
    expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    const lists = [...sheet.matchAll(/type="list"[^>]*sqref="([A-Z]+)2:[A-Z]+2003"><formula1>'清單'!\$([A-Z])\$2:\$[A-Z]\$(\d+)<\/formula1>/g)];
    // 品類、資產分類、設備分類、門市、使用單位、庫存位置、狀態、料件分類 共 8 個下拉
    expect(lists).toHaveLength(8);
    const col = (key: string) => String.fromCharCode(65 + OPENING_COLUMNS.findIndex((c) => c.key === key));
    expect(lists.map((m) => m[1]).sort()).toEqual(['item_category_code', 'asset_class_code', 'equipment_category_code', 'store_code', 'department', 'location', 'status', 'part_category_code'].map(col).sort());
    // 品類 3 筆 -> 清單!A2:A4；門市 2 筆 -> D2:D3
    expect(sheet).toContain("'清單'!$A$2:$A$4");
    expect(sheet).toContain("'清單'!$D$2:$D$3");
    expect(sheet).toContain('type="whole" operator="between" errorStyle="stop"');
    expect(sheet).toContain('<formula2>999</formula2>');
    expect(sheet).toContain('type="decimal" operator="greaterThanOrEqual"');
    // 清單分頁有資料
    const list = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['清單'], { header: 1, defval: '' });
    expect(list[0]).toEqual(['品類代碼', '資產分類碼', '設備分類代碼', '門市代碼', '使用單位', '庫存位置', '狀態', '料件分類代碼']);
    expect(list.slice(1).map((r) => r[0]).filter(Boolean)).toEqual(['MONI', 'COMP', 'BAGS']);
    expect(list.slice(1).map((r) => r[4]).filter(Boolean)).toEqual(['FIN', '資訊部']);
    expect(list.slice(1).map((r) => r[6]).filter(Boolean)).toEqual(['使用中', '暫停使用', '備品', '退役']);
  });
  it('代碼對照分頁列出管理分類→品類對照', () => {
    const text = XLSX.utils.sheet_to_csv(wb.Sheets['代碼對照']);
    expect(text).toContain('管理分類 → 品類');
    expect(text).toContain('01,電腦與週邊,COMP,電腦主機');
    expect(text).toContain('03,耗材,BAGS,袋子');
    expect(text).toContain('ZT01,中正');
    expect(text).toContain('71,資訊設備');
  });
  it('說明分頁：白話說明涵蓋必填規則、二擇一／三選一、日期、數量限制、含稅／未稅、2,000 列上限、常見錯誤', () => {
    const text = XLSX.utils.sheet_to_csv(wb.Sheets['說明']);
    for (const w of ['二擇一', '三選一', 'YYYY-MM-DD', '數量大於 1', '含稅金額', '未稅金額', '2,000 列', '常見錯誤與處理', '範例', '999']) expect(text, w).toContain(w);
    for (const c of OPENING_COLUMNS) expect(text, c.header).toContain(c.header);
  });
  it('範本 → 填資料 → 匯入讀取成功：範例列自動略過、表頭的 * △ 標示可還原、列號對得上 Excel', () => {
    // 原封不動的範本：只有範例列 -> 「沒有任何資料列」（而不是欄位標題錯誤）
    expect(() => parseOpeningWorkbook(buf)).toThrow(/沒有任何資料列/);
    expect(() => parseOpeningWorkbook(buf)).toThrow(ImportFileError);
    // 填資料：在「填寫」分頁第 4 列起加兩列
    const book = XLSX.read(buf);
    const ws = book.Sheets[OPENING_SHEET_NAME];
    const idx = (key: string) => OPENING_COLUMNS.findIndex((c) => c.key === key);
    const mk = (o: Record<string, string | number>) => OPENING_COLUMNS.map((c) => (o[c.key] ?? ''));
    XLSX.utils.sheet_add_aoa(ws, [
      mk({ item_category_code: 'MONI', name: '會議室螢幕', acquired_at: '2026-03-01', amount_gross: 25000, quantity: 2, store_code: 'ZT01' }),
      mk({ item_category_code: 'COMP', name: '主機', acquired_at: '2026-03-02', amount_gross: 90000, store_code: '', location: 'WH01', serial_number: 'SN9' }),
    ], { origin: 'A4' });
    expect(ws['A4']).toBeDefined();
    void idx;
    const filled = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const rows = parseOpeningWorkbook(filled);
    expect(rows.map((r) => r.row_no)).toEqual([4, 5]);
    expect(rows[0].cells).toMatchObject({ name: '會議室螢幕', item_category_code: 'MONI', quantity: '2', store_code: 'ZT01', acquired_at: '2026-03-01' });
    expect(rows[1].cells).toMatchObject({ name: '主機', location: 'WH01', serial_number: 'SN9' });
    const mapped = mapOpeningRows(rows);
    expect(mapped.every((m) => m.errors.length === 0)).toBe(true);
    expect(mapped[0].row).toMatchObject({ name: '會議室螢幕', quantity: 2, amount_gross: 25000, store_code: 'ZT01' });
  });
  it('範例列即使填滿欄位、與資料混在一起，也只略過名稱有範例標記的列', () => {
    const book = XLSX.read(buf);
    const ws = book.Sheets[OPENING_SHEET_NAME];
    const mk = (o: Record<string, string | number>) => OPENING_COLUMNS.map((c) => (o[c.key] ?? ''));
    XLSX.utils.sheet_add_aoa(ws, [mk({ item_category_code: 'MONI', name: '【範例】另一列', acquired_at: '2026-03-01', store_code: 'ZT01' }), mk({ item_category_code: 'MONI', name: '真的設備', acquired_at: '2026-03-01', store_code: 'ZT01' })], { origin: 'A4' });
    const rows = parseOpeningWorkbook(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer);
    expect(rows.map((r) => r.cells.name)).toEqual(['真的設備']);
  });
  it('表頭標示還原與範例標記辨識', () => {
    expect(normalizeOpeningHeader('名稱*')).toBe('名稱');
    expect(normalizeOpeningHeader('品號△')).toBe('品號');
    expect(normalizeOpeningHeader(' 取得日期 ＊ ')).toBe('取得日期');
    expect(normalizeOpeningHeader('保管人')).toBe('保管人');
    expect(isOpeningExampleName('【範例】螢幕')).toBe(true);
    expect(isOpeningExampleName('[範例]螢幕')).toBe(true);
    expect(isOpeningExampleName('螢幕【範例】')).toBe(false);
    expect(isOpeningExampleName('')).toBe(false);
  });
  it('參考資料是空的也能產生（只剩固定的狀態下拉、沒有錯誤）', () => {
    const empty = buildOpeningTemplate({ stores: [], equipmentCategories: [], itemCategories: [], locations: [], departments: [], assetClasses: [], mgmtCategories: [] });
    const book = XLSX.read(empty);
    expect(book.SheetNames).toEqual(['說明', '填寫', '代碼對照', '清單']);
    const sheet = unzipText(empty, 'xl/worksheets/sheet2.xml');
    // 只剩「狀態」這個固定清單；其他來源清單是空的就不加下拉
    expect(sheet.match(/type="list"/g)).toHaveLength(1);
    expect(sheet).toContain('type="whole"');
  });
  it('範例資料：兩列，名稱都有範例標記，金額與數量可通過格式檢查', () => {
    const ex = openingExampleRows(ref);
    expect(ex).toHaveLength(2);
    for (const e of ex) expect(String(e.name).startsWith(OPENING_EXAMPLE_MARK)).toBe(true);
    expect(ex[0].quantity).toBe(2);
    expect(ex[1].serial_number).toBeTruthy();
  });
});

describe('填寫說明 HTML', () => {
  const html = renderOpeningGuideHtml(ref);
  it('完整頁面、可列印、手機可讀、含每個欄位', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('@media print');
    expect(html).toContain('@media (max-width: 640px)');
    expect(html).toContain('期初建檔 Excel 填寫說明');
    expect(html).toContain('2,000 列');
    for (const c of OPENING_COLUMNS) expect(html, c.header).toContain(openingHeaderLabel(c));
    for (const sec of openingGuideSections()) expect(html).toContain(sec.title);
    expect(html).toContain('範例 1');
    expect(html).toContain('2025-03-15');
  });
  it('跳脫特殊字元（不會把欄位說明裡的符號當成標籤）', () => {
    expect(html).not.toMatch(/<(script|iframe)/i);
  });
});
