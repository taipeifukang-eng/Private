'use strict';
/**
 * 產生「期初建檔示範資料.xlsx」（填好版）與「故意有錯的版本」（供預檢錯誤截圖，不交付）。只讀 DEV 參考資料。
 *
 * 用法：node scripts/manuals/ga-stocktake/make-demo-xlsx.cjs [--good=路徑] [--bad=路徑]
 * 前置：先跑 node scripts/seed-ga-stocktake-demo-dev.cjs（示範門市 DEMO1、使用單位、庫存位置 DEMOWH、員工 DEMO001~003 要先存在，範本的代碼對照才會有它們）。
 * 做法：用產品的 buildOpeningTemplate 產生範本，再把資料列寫進「填寫」分頁第 4 列起（保留前 2 列範例列、下拉選單與格式）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { unzipSync, zipSync, strToU8, strFromU8 } = require('fflate');
const root = path.resolve(__dirname, '..', '..', '..');
const { OPENING_COLUMNS } = require('jiti')(__filename)('../../../lib/workspace/general-affairs/property-import-columns.ts');
const MARK = '[示範]';
const serial = (y, m, d) => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
const net = (g) => Math.round(g / 1.05);

// 欄位：name spec brand model serial acquired amount qty class life eqcat | where | extra
const R = (o) => ({ notes: MARK, ...o });
const STORE = 'DEMO1';
const rows = [
  // ---- 示範中山店（門市設備）
  R({ name: '收銀機', item_category_code: 'POSM', spec: '15 吋觸控', brand: '研華', model: 'POS-715', serial_number: 'POS715-0318', acquired_at: serial(2024, 3, 15), amount_gross: 68000, quantity: 1, equipment_category_code: 'SO0101', store_code: STORE, location_detail: '收銀台', legacy_property_no: 'A-0118' }),
  R({ name: 'POS 觸控螢幕', item_category_code: 'MONI', spec: '21.5 吋', brand: '華碩', model: 'VT229H', acquired_at: serial(2024, 3, 15), amount_gross: 22500, quantity: 2, equipment_category_code: 'IC0501', store_code: STORE, location_detail: '收銀台旁' }),
  R({ name: '藥品冷藏櫃', item_category_code: 'REFR', spec: '大型單門 450L', brand: '聲寶', model: 'SR-C95', serial_number: 'C95-23081', acquired_at: serial(2023, 8, 20), amount_gross: 95000, quantity: 1, useful_life_years: 5, equipment_category_code: 'PM0101', store_code: STORE, location_detail: '調劑台後方', legacy_property_no: 'A-0231' }),
  R({ name: '監視錄影主機', item_category_code: 'NASS', spec: '8 路 4TB', brand: '群暉', model: 'DS-423', serial_number: 'DS423-6641', acquired_at: serial(2024, 6, 1), amount_gross: 78000, quantity: 1, equipment_category_code: 'SM0102', store_code: STORE, location_detail: '後場辦公室' }),
  R({ name: '門市電腦', item_category_code: 'COMP', spec: 'i5/16G/512G', brand: '華碩', model: 'D500', serial_number: 'D500-90312', acquired_at: serial(2024, 3, 15), amount_gross: 36500, quantity: 1, equipment_category_code: 'IC0101', store_code: STORE, location_detail: '調劑區' }),
  R({ name: '感熱出單機', item_category_code: 'PRNT', spec: '80mm 感熱', brand: 'EPSON', model: 'TM-T82', serial_number: 'T82-77120', acquired_at: serial(2024, 3, 15), amount_gross: 8900, quantity: 1, equipment_category_code: 'IC0205', store_code: STORE, location_detail: '收銀台' }),
  R({ name: '公務手機', item_category_code: 'PHON', spec: '6.1 吋', brand: '三星', model: 'A55', acquired_at: serial(2025, 1, 10), amount_gross: 13900, quantity: 2, equipment_category_code: 'IC0402', store_code: STORE, location_detail: '店長與副店長使用' }),
  R({ name: '無線鍵盤滑鼠組', item_category_code: 'KMSE', spec: '無線', brand: '羅技', model: 'MK295', acquired_at: serial(2024, 3, 15), amount_gross: 1290, quantity: 3, equipment_category_code: 'IC0101', store_code: STORE }),
  R({ name: '外接硬碟', item_category_code: 'HDDX', spec: '2TB', brand: 'WD', model: 'Elements', serial_number: 'WDE-55021', acquired_at: serial(2025, 2, 20), amount_gross: 2990, quantity: 1, equipment_category_code: 'IC0101', store_code: STORE, location_detail: '後場辦公室' }),
  // ---- 總部（使用單位＋保管人）
  R({ name: '筆記型電腦', item_category_code: 'COMP', spec: 'i5/16G/512G 14 吋', brand: 'Lenovo', model: 'T14', serial_number: 'T14-PF3A21', acquired_at: serial(2023, 5, 8), amount_gross: 42000, quantity: 1, equipment_category_code: 'IC0102', department: '行政部', custodian: 'DEMO001', location_detail: '3 樓行政部靠窗座位', legacy_property_no: 'A-0412' }),
  R({ name: '外接螢幕', item_category_code: 'MONI', spec: '24 吋', brand: '華碩', model: 'VA24', serial_number: 'VA24-2305', acquired_at: serial(2023, 5, 8), amount_gross: 6900, quantity: 1, equipment_category_code: 'IC0501', department: '行政部', custodian: 'DEMO001', location_detail: '3 樓行政部靠窗座位' }),
  R({ name: '雷射印表機', item_category_code: 'PRNT', spec: 'A4 黑白', brand: 'Brother', model: 'HL-L5100', serial_number: 'L5100-8841', acquired_at: serial(2022, 11, 18), amount_gross: 24800, quantity: 1, equipment_category_code: 'IC0201', department: '行政部', custodian: 'DEMO001', location_detail: '3 樓影印區' }),
  R({ name: '筆記型電腦', item_category_code: 'COMP', spec: 'i7/16G/1TB 14 吋', brand: 'Lenovo', model: 'T14s', serial_number: 'T14S-PF4B77', acquired_at: serial(2024, 9, 2), amount_gross: 48500, quantity: 1, equipment_category_code: 'IC0102', department: '財務部', custodian: 'DEMO002', location_detail: '4 樓財務部' }),
  R({ name: 'NAS 儲存設備', item_category_code: 'NASS', spec: '4-Bay 16TB', brand: '群暉', model: 'DS923+', serial_number: 'DS923-3320', acquired_at: serial(2023, 10, 10), amount_gross: 96000, quantity: 1, useful_life_years: 5, equipment_category_code: 'IC0101', department: '資訊部', custodian: 'DEMO003', location_detail: '5 樓機房' }),
  R({ name: '應用伺服器', item_category_code: 'COMP', spec: '2U 機架式', brand: 'Dell', model: 'R750', serial_number: 'R750-SVC0912', acquired_at: serial(2024, 11, 2), amount_gross: 128000, quantity: 1, useful_life_years: 5, equipment_category_code: 'IC0101', department: '資訊部', custodian: 'DEMO003', location_detail: '5 樓機房', legacy_property_no: 'A-0503' }),
  // ---- 倉庫（庫存位置）
  R({ name: '備品筆記型電腦', item_category_code: 'COMP', spec: 'i5/16G/512G 14 吋', brand: 'Lenovo', model: 'T14', acquired_at: serial(2025, 4, 1), amount_gross: 40500, quantity: 3, equipment_category_code: 'IC0102', location: 'DEMOWH', status: '備品', location_detail: 'A 區 2 號櫃' }),
  R({ name: '備品 POS 觸控螢幕', item_category_code: 'MONI', spec: '21.5 吋', brand: '華碩', model: 'VT229H', acquired_at: serial(2025, 4, 1), amount_gross: 22500, quantity: 2, equipment_category_code: 'IC0501', location: 'DEMOWH', status: '備品', location_detail: 'A 區 3 號櫃' }),
  R({ name: '備品收銀機', item_category_code: 'POSM', spec: '15 吋觸控', brand: '研華', model: 'POS-715', serial_number: 'POS715-0522', acquired_at: serial(2025, 4, 1), amount_gross: 68000, quantity: 1, equipment_category_code: 'SO0101', location: 'DEMOWH', status: '備品', location_detail: 'B 區 1 號櫃' }),
  R({ name: '備品雷射印表機', item_category_code: 'PRNT', spec: 'A4 黑白', brand: 'Brother', model: 'HL-L5100', acquired_at: serial(2025, 4, 1), amount_gross: 24800, quantity: 2, equipment_category_code: 'IC0201', location: 'DEMOWH', status: '備品', location_detail: 'B 區 2 號櫃' }),
  R({ name: '備品公務手機', item_category_code: 'PHON', spec: '6.1 吋', brand: '三星', model: 'A55', acquired_at: serial(2025, 4, 1), amount_gross: 13900, quantity: 5, equipment_category_code: 'IC0402', location: 'DEMOWH', status: '備品', location_detail: 'C 區抽屜' }),
  R({ name: '舊冷藏櫃（暫停使用）', item_category_code: 'REFR', spec: '單門 300L', brand: '聲寶', model: 'SR-C60', serial_number: 'C60-1907', acquired_at: serial(2019, 7, 12), amount_gross: 85000, quantity: 1, useful_life_years: 5, equipment_category_code: 'PM0101', location: 'DEMOWH', status: '暫停使用', location_detail: '倉庫後方', legacy_property_no: 'A-0077' }),
];
for (const r of rows) if (r.amount_gross !== undefined && r.amount_net === undefined) r.amount_net = net(r.amount_gross);

/** 故意有錯的版本（3 個錯）：品類代碼打錯、少了取得日期、門市代碼不存在。 */
function badRows() {
  const x = rows.map((r) => ({ ...r }));
  x[1].item_category_code = 'MNTR'; // POS 觸控螢幕：品類代碼打錯
  delete x[4].acquired_at; // 門市電腦：沒填取得日期
  x[7].store_code = 'DEMO9'; // 鍵盤滑鼠組：門市代碼不存在
  return x;
}

const col = (i) => { let s = ''; let n = i; do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; };
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 把資料列插進「填寫」分頁（第 4 列起）。範本由 buildOpeningTemplate 產生。 */
function fillTemplate(templateBuf, data) {
  const files = unzipSync(new Uint8Array(templateBuf));
  const wb = strFromU8(files['xl/workbook.xml']);
  const rels = strFromU8(files['xl/_rels/workbook.xml.rels']);
  const rid = new RegExp('<sheet [^>]*name="填寫"[^>]*r:id="([^"]+)"').exec(wb)?.[1];
  const target = new RegExp(`<Relationship [^>]*Id="${rid}"[^>]*Target="([^"]+)"|<Relationship [^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels);
  const t = (target[1] || target[2]).replace(/^\//, '').replace(/^xl\//, '');
  const sheetPath = `xl/${t}`;
  let xml = strFromU8(files[sheetPath]);
  const rowXml = data.map((r, i) => {
    const n = 4 + i;
    const cells = OPENING_COLUMNS.map((c, ci) => {
      const v = r[c.key];
      if (v === undefined || v === '') return '';
      const ref = `${col(ci)}${n}`;
      if (typeof v === 'number') return `<c r="${ref}"${c.date ? ' s="5"' : ''}><v>${v}</v></c>`;
      return `<c r="${ref}"${c.text ? ' s="4"' : ''} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    }).join('');
    return `<row r="${n}">${cells}</row>`;
  }).join('');
  xml = xml.replace('</sheetData>', `${rowXml}</sheetData>`);
  xml = xml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:${col(OPENING_COLUMNS.length - 1)}${3 + data.length}"/>`);
  files[sheetPath] = strToU8(xml);
  return Buffer.from(zipSync(files, { level: 6 }));
}

module.exports = { rows, badRows, fillTemplate };

if (require.main === module) {
  const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;
  const good = path.resolve(root, arg('good', 'docs/vue-workspace/manuals/ga-stocktake/ga/期初建檔示範資料.xlsx'));
  const bad = arg('bad', '');
  const jiti = require('jiti')(__filename, { interopDefault: true });
  const { buildOpeningTemplate } = jiti('../../../lib/workspace/general-affairs/property-opening-template.ts');
  const { loadDevReference } = require('../../generate-ga-opening-template-dev.cjs');
  const ref = loadDevReference();
  const tpl = buildOpeningTemplate(ref);
  fs.mkdirSync(path.dirname(good), { recursive: true });
  fs.writeFileSync(good, fillTemplate(tpl, rows));
  console.log(`已產生：${good}（${rows.length} 列，件數合計 ${rows.reduce((a, r) => a + (r.quantity || 1), 0)}）`);
  if (bad) { fs.writeFileSync(path.resolve(root, bad), fillTemplate(tpl, badRows())); console.log(`已產生有錯版：${path.resolve(root, bad)}`); }
}
