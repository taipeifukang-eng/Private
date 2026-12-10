// 期初建檔 Excel 匯入（規格第 5 節）：欄位定義、Excel 讀取（伺服端用 xlsx）、中文值轉資料庫值。純函式，不碰資料庫。
// 品號／品類／門市／單位／位置是否存在、金額與判斷規則、重複的舊財產編號等，由 ga_ws_property_opening_import 在預檢與正式寫入時一起檢查；這裡只做格式與對照。
import * as XLSX from "xlsx";
import { assertSafeZip, ImportFileError, importDate } from "./import-columns";

export { ImportFileError };
/** 範本裡給人填資料的工作表；舊檔案的「期初建檔」工作表名稱也收。 */
export const OPENING_SHEET_NAME = "填寫";
export const OPENING_LEGACY_SHEET_NAMES = ["期初建檔"];
/** 範本第一頁（填寫說明），匯入時略過。 */
export const OPENING_GUIDE_SHEET_NAME = "說明";
/** 範例列：名稱以這個標記開頭的列，匯入時自動略過（可保留也可刪除）。 */
export const OPENING_EXAMPLE_MARK = "【範例】";
// 一次匯入的上限：資料庫函式（ga_ws_property_opening_import 107 版，整批集合運算）在使用者身分的 8 秒語句逾時內，
// DEV 實測 2,000 件預檢與寫入約 3～5 秒。列數、全檔數量合計各 2,000；單列數量最多 999（財產子編碼只有 3 碼）。
export const MAX_OPENING_ROWS = 2000;
export const MAX_OPENING_QUANTITY = 2000;
export const MAX_OPENING_ROW_QUANTITY = 999;
// 檔案大小：2,000 列 × 24 欄的 .xlsx 約 0.2～0.5MB，上限抓 4MB（Vercel 函式請求本體上限 4.5MB，再大也送不上來）。
export const MAX_OPENING_BYTES = 4 * 1024 * 1024;

export type OpeningColumn = { key: string; header: string; required?: boolean; hint: string; text?: boolean; date?: boolean };

/** 欄位順序即範本順序；第一列表頭必須與 header 完全相同（缺少必填欄位標題時整個檔案拒收，選填欄位標題可以不放）。匯入端以欄名辨識、不依欄位順序，所以舊範本（沒有「DPOS 貨號」欄）照常可用。 */
export const OPENING_COLUMNS: OpeningColumn[] = [
  { key: "part_code", header: "品號", hint: "已有的品號（例如 01MONI001），舊料號也可以；沒有品號請留空並填「品類代碼」，系統會建立新品號", text: true },
  { key: "dpos_code", header: "DPOS 貨號", hint: "選填：DPOS 系統的貨號，最長 60 字。新品號會一併記下；品號主檔還沒有貨號時補上，已有不同貨號時維持原值並在預檢提示。舊範本沒有這一欄也可以匯入", text: true },
  { key: "item_category_code", header: "品類代碼", hint: "4 碼英文（例如 MONI 螢幕、設施用 SIGN／AIRC／CNTR／RENO，見「代碼對照」分頁）。沒填品號時必填；同品類、同名稱、同規格、同品牌型號會共用同一個品號。設備卡號由品類 4 碼＋取得日期＋流水 3 碼組成", text: true },
  { key: "name", header: "名稱", required: true, hint: "最長 200 字" },
  { key: "spec", header: "規格", hint: "例如 27 吋、i5/16G/512G；最長 200 字" },
  { key: "brand", header: "廠牌", hint: "最長 100 字" },
  { key: "model", header: "型號", hint: "最長 100 字" },
  { key: "serial_number", header: "序號", hint: "每件不同；數量大於 1 時請留空並分列填寫", text: true },
  { key: "acquired_at", header: "取得日期", required: true, hint: "YYYY-MM-DD 或 Excel 日期；系統用它產生設備卡號（品類 4 碼＋取得日期 8 碼＋流水 3 碼）", date: true },
  { key: "amount_gross", header: "含稅金額", hint: "單件的含稅取得金額（列帳、列管判斷用），不是整列合計；數字，不可為負" },
  { key: "amount_net", header: "未稅金額", hint: "單件的未稅取得金額，可空；不可大於含稅金額" },
  { key: "quantity", header: "數量", hint: `整數 1 到 ${MAX_OPENING_ROW_QUANTITY}，留空視為 1。同一列的數量視為同一批：數量 2 以上時財產編號共用流水、加 3 碼子編碼；全檔數量合計最多 ${MAX_OPENING_QUANTITY.toLocaleString("en-US")} 件` },
  { key: "asset_class_code", header: "資產分類碼", hint: "11 土地、21 房屋及建物、31 機器設備、41 運輸設備、51 生財器具、61 辦公設備、71 資訊設備、81 租賃資產、91 軟體及資訊系統；可空，預設帶品類的預設分類碼", text: true },
  { key: "useful_life_years", header: "耐用年數", hint: "數字（年），可空，預設帶品類的預設耐用年數；耐用年數不到 2 年的高價品只列管" },
  { key: "store_code", header: "門市代碼", hint: "門市設備填這欄（保管人由系統即時帶現任店長，不用填）；與「使用單位」「庫存位置」三選一", text: true },
  { key: "department", header: "使用單位", hint: "總部設備填組織單位的代碼或名稱；與「門市代碼」「庫存位置」三選一" },
  { key: "custodian", header: "保管人", hint: "總部設備可填保管人的員工編號或姓名，要搭配「使用單位」" },
  { key: "location", header: "庫存位置", hint: "尚未配發、放在倉庫的設備填庫存位置的代碼或名稱（保管人顯示為總務）", text: true },
  { key: "location_detail", header: "位置說明", hint: "例如 3 樓財務部靠窗座位；最長 200 字" },
  { key: "legacy_property_no", header: "舊財產編號", hint: "舊紙本編號；只屬於一件設備（數量大於 1 時請分列）；全公司不可重複", text: true },
  { key: "status", header: "狀態", hint: "使用中、暫停使用、備品、退役、庫存中。留空：放庫存位置的卡視為「庫存中」，放門市或使用單位的視為「使用中」；「庫存中」只能放在庫存位置" },
  { key: "notes", header: "備註", hint: "最長 1000 字" },
];

/** 條件必填（二擇一／三選一）的欄位：範本表頭加「△」。 */
export const OPENING_CONDITIONAL_KEYS = ["part_code", "item_category_code", "store_code", "department", "location"] as const;
/** 範本表頭上的標示：必填加「*」、條件必填加「△」。 */
export function openingHeaderLabel(col: OpeningColumn): string {
  if (col.required) return `${col.header}*`;
  if ((OPENING_CONDITIONAL_KEYS as readonly string[]).includes(col.key)) return `${col.header}△`;
  return col.header;
}
/** 讀檔時還原表頭：拿掉尾端的「*」「△」等標示與空白。 */
export function normalizeOpeningHeader(text: string): string {
  return text.replace(/[\s*＊△▲※]+$/, "").trim();
}
export function isOpeningExampleName(name: string): boolean {
  const t = name.trim();
  return t.startsWith(OPENING_EXAMPLE_MARK) || t.startsWith("[範例]") || t.startsWith("［範例］");
}

export const OPENING_STATUS_BY_LABEL: Record<string, string> = { 使用中: "ACTIVE", 暫停使用: "TEMPORARILY_STOPPED", 備品: "SPARE", 退役: "RETIRED", 庫存中: "IN_STOCK" };

const LABEL_OF = Object.fromEntries(OPENING_COLUMNS.map((c) => [c.key, c.header])) as Record<string, string>;
const MAX_LEN: Record<string, number> = {
  part_code: 60, dpos_code: 60, item_category_code: 10, name: 200, spec: 200, brand: 100, model: 100, serial_number: 100, asset_class_code: 4,
  store_code: 30, department: 100, custodian: 100, location: 60, location_detail: 200, legacy_property_no: 60, notes: 1000,
};

export type OpeningRawRow = { row_no: number; cells: Record<string, string> };
export type OpeningDbRow = Record<string, string | number | null>;
export type OpeningMapped = { row_no: number; row: OpeningDbRow | null; errors: string[]; name: string; quantity: number };

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

export function parseDecimal(text: string): number | null {
  const t = text.replace(/,/g, "").trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

/** 讀取列數上限（含表頭）。資料列最多 MAX_OPENING_ROWS，其餘留給空白列與範例列；超過就明確拒收，不會無聲截斷。 */
export const OPENING_SHEET_READ_ROWS = MAX_OPENING_ROWS * 2 + 2;

/** 讀 Excel 第一個工作表：第一列為表頭，空白列略過。檔案層級的問題丟 ImportFileError。舊範本多出的「設備分類代碼」「料件分類代碼」欄不認得就直接略過（有填也忽略）。 */
export function parseOpeningWorkbook(buffer: Buffer): OpeningRawRow[] {
  return parseOpeningWorkbookDetailed(buffer).rows;
}

/** 同 parseOpeningWorkbook，另外回報略過了幾列範例（名稱開頭是「【範例】」的列），讓預檢摘要告訴使用者。 */
export function parseOpeningWorkbookDetailed(buffer: Buffer): { rows: OpeningRawRow[]; skippedExamples: number } {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw new ImportFileError("檔案不是 Excel（.xlsx）格式，請下載範本後填寫");
  assertSafeZip(buffer);
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(buffer, { type: "buffer", cellDates: false, sheetRows: OPENING_SHEET_READ_ROWS });
  } catch {
    throw new ImportFileError("無法讀取這個 Excel 檔，請確認檔案沒有損毀，或重新下載範本");
  }
  const sheetName = [OPENING_SHEET_NAME, ...OPENING_LEGACY_SHEET_NAMES].find((n) => book.SheetNames.includes(n))
    ?? book.SheetNames.find((n) => n !== OPENING_GUIDE_SHEET_NAME) ?? book.SheetNames[0];
  const sheet = sheetName ? book.Sheets[sheetName] : undefined;
  if (!sheet) throw new ImportFileError("檔案中沒有工作表");
  // sheetRows 會把超出的列直接丟掉；讀完要檢查工作表實際範圍（!fullref），超過讀取上限就拒收，免得後面的資料被無聲略過
  const fullRef = (sheet as XLSX.WorkSheet)["!fullref"];
  if (typeof fullRef === "string") {
    const actualRows = XLSX.utils.decode_range(fullRef).e.r + 1;
    if (actualRows > OPENING_SHEET_READ_ROWS) {
      throw new ImportFileError(`檔案的工作表有 ${actualRows} 列，超過可讀取的 ${OPENING_SHEET_READ_ROWS} 列（資料單次最多 ${MAX_OPENING_ROWS} 列）。請刪除多餘的空白列或分成多個檔案後再上傳`);
    }
  }
  const date1904 = !!book.Workbook?.WBProps?.date1904;
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", blankrows: true, raw: true });
  const headers = (matrix[0] || []).map((h) => normalizeOpeningHeader(cellText(h)));
  const missing = OPENING_COLUMNS.filter((c) => c.required).map((c) => c.header).filter((h) => !headers.includes(h));
  if (missing.length) throw new ImportFileError(`第一列必須是欄位標題，缺少：${missing.join("、")}。請使用下載的範本`);
  const dup = OPENING_COLUMNS.map((c) => c.header).filter((h) => headers.filter((x) => x === h).length > 1);
  if (dup.length) throw new ImportFileError(`欄位標題重複：${dup.join("、")}`);
  const index = new Map<string, number>();
  for (const c of OPENING_COLUMNS) {
    const i = headers.indexOf(c.header);
    if (i >= 0) index.set(c.key, i);
  }
  const out: OpeningRawRow[] = [];
  let skippedExamples = 0;
  for (let r = 1; r < matrix.length; r++) {
    const cells: Record<string, string> = {};
    let any = false;
    for (const c of OPENING_COLUMNS) {
      const i = index.get(c.key);
      const raw = i === undefined ? "" : (matrix[r] || [])[i];
      const text = c.date && typeof raw === "number" ? importDate(raw, date1904) ?? String(raw) : cellText(raw);
      cells[c.key] = text;
      if (text) any = true;
    }
    if (any && isOpeningExampleName(cells.name || "")) skippedExamples++;
    else if (any) out.push({ row_no: r + 1, cells });
  }
  if (!out.length) throw new ImportFileError(`檔案裡沒有任何資料列（「${OPENING_SHEET_NAME}」工作表第二列起填入設備；名稱開頭是「${OPENING_EXAMPLE_MARK}」的範例列會略過）`);
  if (out.length > MAX_OPENING_ROWS) throw new ImportFileError(`單次最多匯入 ${MAX_OPENING_ROWS} 列，這個檔案有 ${out.length} 列，請分成多個檔案（每個檔案最多 ${MAX_OPENING_ROWS} 列）`);
  return { rows: out, skippedExamples };
}

/** 單列：中文值轉資料庫值並檢查格式。errors 為空才會有 row。 */
export function mapOpeningRow(raw: OpeningRawRow): OpeningMapped {
  const c: Record<string, string> = {};
  for (const col of OPENING_COLUMNS) c[col.key] = (raw.cells[col.key] ?? "").trim();
  const errors: string[] = [];
  const err = (field: string, message: string) => errors.push(`「${LABEL_OF[field]}」${message}`);
  for (const col of OPENING_COLUMNS) if (col.required && !c[col.key]) err(col.key, "必填");
  for (const [k, max] of Object.entries(MAX_LEN)) if (c[k] && c[k].length > max) err(k, `最長 ${max} 字`);

  let date = "";
  if (c.acquired_at) {
    const d = importDate(c.acquired_at);
    if (!d) err("acquired_at", `「${c.acquired_at}」不是有效日期（請用 YYYY-MM-DD）`);
    else date = d;
  }
  const num = (key: string, label: string, opts: { max?: number } = {}): number | null => {
    if (!c[key]) return null;
    const n = parseDecimal(c[key]);
    if (n === null || n < 0 || (opts.max !== undefined && n > opts.max)) {
      err(key, `「${c[key]}」不是有效的${label}（要是不小於 0${opts.max !== undefined ? `、不超過 ${opts.max}` : ""} 的數字）`);
      return null;
    }
    return n;
  };
  const gross = num("amount_gross", "金額");
  const net = num("amount_net", "金額");
  if (gross !== null && net !== null && net > gross) err("amount_net", "不可大於含稅金額");
  const life = num("useful_life_years", "年數", { max: 99 });
  let quantity = 1;
  if (c.quantity) {
    const q = parseDecimal(c.quantity);
    if (q !== null && Number.isInteger(q) && q > MAX_OPENING_ROW_QUANTITY) err("quantity", `單一列的數量最多 ${MAX_OPENING_ROW_QUANTITY} 件，「${c.quantity}」超過了；請把這一列分成多列（整份檔案合計仍可到 ${MAX_OPENING_QUANTITY.toLocaleString("en-US")} 件）`);
    else if (q === null || !Number.isInteger(q) || q < 1) err("quantity", `「${c.quantity}」不是有效的數量（整數 1 到 ${MAX_OPENING_ROW_QUANTITY}）`);
    else quantity = q;
  }
  if (quantity > 1 && c.serial_number) err("serial_number", "數量大於 1 時請留空（序號每件不同，請分列填寫）");
  if (quantity > 1 && c.legacy_property_no) err("legacy_property_no", "只屬於一件設備，數量大於 1 時請分列填寫");
  if (!c.part_code && !c.item_category_code) errors.push("「品號」與「品類代碼」至少要填一個");
  const where = [c.store_code, c.department, c.location].filter(Boolean).length;
  if (where === 0) errors.push("請填「門市代碼」、「使用單位」或「庫存位置」其中一種（設備放在哪裡）");
  else if (c.store_code && (c.department || c.custodian || c.location)) errors.push("填了「門市代碼」就不要再填「使用單位」、「保管人」或「庫存位置」");
  else if (c.department && c.location) errors.push("「使用單位」與「庫存位置」只能填一個");
  else if (c.custodian && !c.department) errors.push("「保管人」要搭配「使用單位」一起填");
  // 留空就不送狀態，由資料庫依放置處決定（庫存位置＝庫存中，門市或使用單位＝使用中）
  let status: string | null = null;
  if (c.status) {
    const hit = (Object.hasOwn(OPENING_STATUS_BY_LABEL, c.status) ? OPENING_STATUS_BY_LABEL[c.status] : "") || (Object.values(OPENING_STATUS_BY_LABEL).includes(c.status.toUpperCase()) ? c.status.toUpperCase() : "");
    if (!hit) err("status", `「${c.status}」不是有效的狀態（可填：${Object.keys(OPENING_STATUS_BY_LABEL).join("、")}）`);
    else status = hit;
  }
  if (status === "IN_STOCK" && where > 0 && (c.store_code || c.department)) errors.push("「狀態」庫存中的設備卡一定放在庫存位置，門市或使用單位的設備不能選庫存中");

  const base = { row_no: raw.row_no, name: c.name, quantity };
  if (errors.length) return { ...base, row: null, errors };
  const row: OpeningDbRow = {
    row_no: raw.row_no, part_code: c.part_code || null, dpos_code: c.dpos_code || null, item_category_code: c.item_category_code || null,
    name: c.name, spec: c.spec || null, brand: c.brand || null, model: c.model || null, serial_number: c.serial_number || null,
    acquired_at: date, amount_gross: gross, amount_net: net, quantity, asset_class_code: c.asset_class_code || null, useful_life_years: life,
    store_code: c.store_code || null, department: c.department || null, custodian: c.custodian || null,
    location: c.location || null, location_detail: c.location_detail || null, legacy_property_no: c.legacy_property_no || null, status, notes: c.notes || null,
  };
  return { ...base, row, errors: [] };
}

export function mapOpeningRows(rows: OpeningRawRow[]): OpeningMapped[] {
  const mapped = rows.map(mapOpeningRow);
  // 全檔數量合計上限：依列序累加，超過的那一列起不能匯入（資料庫函式會用同一條規則再檢查一次）
  let total = 0;
  for (const m of mapped) {
    if (!m.row) continue;
    total += m.quantity;
    if (total > MAX_OPENING_QUANTITY) {
      m.errors.push(`全部列的數量合計超過 ${MAX_OPENING_QUANTITY.toLocaleString("en-US")} 件，請分檔匯入`);
      m.row = null;
    }
  }
  return mapped;
}

/** 單筆新增表單：欄位就是 Excel 的同一組（key 同上），沿用同一套格式檢查。 */
export function mapSingleOpening(input: Record<string, unknown>): OpeningMapped {
  const cells: Record<string, string> = {};
  for (const col of OPENING_COLUMNS) {
    const v = input[col.key];
    cells[col.key] = v === null || v === undefined ? "" : String(v).trim();
  }
  return mapOpeningRow({ row_no: 1, cells });
}
