// 最小的 .xlsx 寫檔工具（只給範本用）：直接組 OOXML 並用 Node 內建 zlib 打包成 zip，不新增任何套件。
// 為什麼不用 xlsx（SheetJS 社群版）寫檔：社群版不支援資料驗證（下拉選單）、儲存格樣式、凍結窗格；範本需要這些。
// 讀取仍然用 xlsx（parseOpeningWorkbook）；這裡寫出來的檔案用 xlsx 讀回、也用 Excel／LibreOffice／openpyxl 開得起來。
import { deflateRawSync } from "node:zlib";

// ---------------------------------------------------------------- zip（deflate，UTF-8 檔名）
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { name: string; data: Uint8Array };

export function zipFiles(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  // 固定的時間戳（2026-01-01 00:00），讓同樣內容產出同樣檔案
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const raw = Buffer.from(e.data);
    const packed = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, packed);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(packed.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + packed.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

// ---------------------------------------------------------------- XML 小工具
const BAD_XML_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
export function xmlEscape(text: string): string {
  return String(text).replace(BAD_XML_CHARS, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 0 起算的欄號 -> A、B、…、Z、AA。 */
export function colName(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export type Cell = { v: string | number | null; s?: number } | string | number | null;
export type Validation = {
  sqref: string;
  type: "list" | "whole" | "decimal";
  /** list：範圍參照，例如 '清單'!$A$2:$A$30；whole／decimal：數值 */
  formula1: string;
  formula2?: string;
  operator?: "between" | "greaterThanOrEqual" | "lessThanOrEqual";
  errorStyle?: "stop" | "warning" | "information";
  errorTitle?: string;
  error?: string;
  promptTitle?: string;
  prompt?: string;
};
export type ColumnDef = { width: number; style?: number; hidden?: boolean };
export type SheetDef = {
  name: string;
  rows: Cell[][];
  columns?: ColumnDef[];
  /** 列高（點），key 為 0 起算的列索引 */
  rowHeights?: Record<number, number>;
  /** 合併儲存格範圍，例如 A1:D1 */
  merges?: string[];
  /** 凍結前 N 列 */
  freezeRows?: number;
  validations?: Validation[];
  hidden?: boolean;
  tabColor?: string;
};

function cellXml(ref: string, cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  const c = typeof cell === "object" ? cell : { v: cell };
  const style = c.s ? ` s="${c.s}"` : "";
  if (c.v === null || c.v === undefined || c.v === "") return c.s ? `<c r="${ref}"${style}/>` : "";
  if (typeof c.v === "number") return `<c r="${ref}"${style}><v>${Number.isFinite(c.v) ? c.v : 0}</v></c>`;
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(c.v)}</t></is></c>`;
}

function sheetXml(sheet: SheetDef, selected: boolean): string {
  const rowsXml: string[] = [];
  let maxCol = 0;
  sheet.rows.forEach((row, r) => {
    const cells: string[] = [];
    row.forEach((cell, c) => {
      const x = cellXml(`${colName(c)}${r + 1}`, cell);
      if (x) {
        cells.push(x);
        if (c + 1 > maxCol) maxCol = c + 1;
      }
    });
    const ht = sheet.rowHeights?.[r];
    if (cells.length || ht) rowsXml.push(`<row r="${r + 1}"${ht ? ` ht="${ht}" customHeight="1"` : ""}>${cells.join("")}</row>`);
  });
  const lastRow = Math.max(1, sheet.rows.length);
  const dim = `A1:${colName(Math.max(0, maxCol - 1))}${lastRow}`;
  const pane = sheet.freezeRows
    ? `<pane ySplit="${sheet.freezeRows}" topLeftCell="A${sheet.freezeRows + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${sheet.freezeRows + 1}" sqref="A${sheet.freezeRows + 1}"/>`
    : "";
  const cols = sheet.columns?.length
    ? `<cols>${sheet.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"${c.style ? ` style="${c.style}"` : ""}${c.hidden ? ' hidden="1"' : ""}/>`).join("")}</cols>`
    : "";
  const merges = sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
  const dvs = sheet.validations?.length
    ? `<dataValidations count="${sheet.validations.length}">${sheet.validations
        .map((v) => {
          const attrs = [
            `type="${v.type}"`,
            v.operator ? `operator="${v.operator}"` : "",
            `errorStyle="${v.errorStyle || "stop"}"`,
            'allowBlank="1"',
            v.prompt ? 'showInputMessage="1"' : "",
            'showErrorMessage="1"',
            v.errorTitle ? `errorTitle="${xmlEscape(v.errorTitle.slice(0, 32))}"` : "",
            v.error ? `error="${xmlEscape(v.error.slice(0, 255))}"` : "",
            v.promptTitle ? `promptTitle="${xmlEscape(v.promptTitle.slice(0, 32))}"` : "",
            v.prompt ? `prompt="${xmlEscape(v.prompt.slice(0, 255))}"` : "",
            `sqref="${v.sqref}"`,
          ].filter(Boolean);
          return `<dataValidation ${attrs.join(" ")}><formula1>${xmlEscape(v.formula1)}</formula1>${v.formula2 !== undefined ? `<formula2>${xmlEscape(v.formula2)}</formula2>` : ""}</dataValidation>`;
        })
        .join("")}</dataValidations>`
    : "";
  const tab = sheet.tabColor ? `<sheetPr><tabColor rgb="${sheet.tabColor}"/></sheetPr>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${tab}<dimension ref="${dim}"/><sheetViews><sheetView${selected ? ' tabSelected="1"' : ""} workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rowsXml.join("")}</sheetData>${merges}${dvs}<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/></worksheet>`;
}

/** 組出整個 .xlsx。stylesXml 由呼叫端提供（樣式索引由呼叫端自己對應）。第一個非隱藏工作表為開啟時的作用中工作表。 */
export function buildXlsx(sheets: SheetDef[], stylesXml: string): Buffer {
  const enc = (s: string) => new TextEncoder().encode(s);
  const n = sheets.length;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const firstVisible = Math.max(0, sheets.findIndex((s) => !s.hidden));
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="0"/><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="16000" activeTab="${firstVisible}"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ""} r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: enc(contentTypes) },
    { name: "_rels/.rels", data: enc(rootRels) },
    { name: "xl/workbook.xml", data: enc(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: enc(wbRels) },
    { name: "xl/styles.xml", data: enc(stylesXml) },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: enc(sheetXml(s, i === firstVisible)) })),
  ];
  return zipFiles(entries);
}
