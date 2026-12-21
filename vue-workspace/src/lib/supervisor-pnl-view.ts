// 各督導損益表：頁面用的前端純邏輯（不含 Vue、不碰網路，Vitest 直接測）。
// 計算本身在 lib/workspace/supervisor-pnl/（前後端共用），這裡只負責：期間展開、門市分組、欄位組裝、
// 點選範圍展開、樂觀更新、格式化、標示、匯出資料組裝、督導重交前後差。
import {
  ALL_MONTHS,
  calcPeriod,
  isMonthVisible,
  cellHasSide,
  pickableCells,
  quarterMonths,
  type CalcContext,
  type PickOp,
  type PnlLine,
} from "../../../lib/workspace/supervisor-pnl/calc";
import { PNL_ROWS, headcountParts, rowValue, type PnlRowDef } from "../../../lib/workspace/supervisor-pnl/rows";
import type {
  FixedOverride,
  PickSide,
  PnlSide,
  StoreMonthRow,
  SupMonth,
  TemplateValues,
} from "../../../lib/workspace/supervisor-pnl/types";

export const UNASSIGNED_LABEL = "未指派";
export type PeriodKind = "m" | "q" | "y";
export type PickItem = "margin" | "gp";

/** API 回傳的門市（規格第 6 節 GET） */
export interface PnlStoreInfo {
  id: string;
  code: string | null;
  shortName: string;
  name?: string | null;
  supervisorId?: string | null;
  supervisorName: string | null;
  openingDate?: string | null;
}

/* ------------------------------------------------------------------ */
/* 期間                                                                 */
/* ------------------------------------------------------------------ */

/** 期間包含的月份（1～12）。pick：月為 0～11，季為 0～3，年忽略。 */
export function periodMonths(per: PeriodKind, pick: number): number[] {
  if (per === "m") return [Math.min(12, Math.max(1, Math.trunc(pick) + 1))];
  if (per === "q") return quarterMonths(Math.min(4, Math.max(1, Math.trunc(pick) + 1)));
  return [...ALL_MONTHS];
}
export function periodLabel(per: PeriodKind, pick: number): string {
  if (per === "m") return `${pick + 1} 月`;
  if (per === "q") return `Q${pick + 1}`;
  return "全年";
}

/* ------------------------------------------------------------------ */
/* 門市分組與欄位                                                       */
/* ------------------------------------------------------------------ */

/** 只顯示「總部或督導資料至少有一邊」的門市（規格第 2 節 #18）。 */
export function visibleStores(stores: PnlStoreInfo[], rows: StoreMonthRow[]): PnlStoreInfo[] {
  const has = new Set<string>();
  for (const r of rows) if (r.hq || r.sup) has.add(r.store_id);
  return stores.filter((s) => has.has(s.id));
}

export interface SupGroup {
  /** 範圍選單的值；未指派為空字串 */
  key: string;
  name: string;
  stores: PnlStoreInfo[];
}

const byZh = (a: string, b: string) => a.localeCompare(b, "zh-Hant-TW");

/** 依督導名稱分組；督導依名稱排序，「未指派」排最後；組內依門市代號、簡稱排序。 */
export function groupBySupervisor(stores: PnlStoreInfo[]): SupGroup[] {
  const map = new Map<string, PnlStoreInfo[]>();
  for (const s of stores) {
    const key = s.supervisorName?.trim() || "";
    const list = map.get(key) ?? [];
    list.push(s);
    map.set(key, list);
  }
  const groups: SupGroup[] = [];
  for (const [key, list] of map) {
    list.sort((a, b) => byZh(a.code ?? "", b.code ?? "") || byZh(a.shortName, b.shortName));
    groups.push({ key, name: key || UNASSIGNED_LABEL, stores: list });
  }
  groups.sort((a, b) => (a.key === "" ? 1 : b.key === "" ? -1 : byZh(a.name, b.name)));
  return groups;
}

/** 範圍（all 或督導 key）內的門市 */
export function scopeStores(groups: SupGroup[], scope: string): PnlStoreInfo[] {
  if (scope === "all") return groups.flatMap((g) => g.stores);
  return groups.find((g) => g.key === scope)?.stores ?? [];
}

export type ColKind = "store" | "sub" | "total";
export interface PnlColumnDef {
  key: string;
  label: string;
  kind: ColKind;
  storeIds: string[];
  /** 單店欄才有 */
  store: PnlStoreInfo | null;
}

/** 欄位定義：單一督導區＝各店＋區合計；全區＝每個督導區（各店＋小計）＋全區合計。 */
export function buildColumnDefs(groups: SupGroup[], scope: string): PnlColumnDef[] {
  const cols: PnlColumnDef[] = [];
  const storeCol = (s: PnlStoreInfo): PnlColumnDef => ({ key: s.id, label: s.shortName, kind: "store", storeIds: [s.id], store: s });
  if (scope === "all") {
    for (const g of groups) {
      g.stores.forEach((s) => cols.push(storeCol(s)));
      cols.push({ key: `sub:${g.key}`, label: `${g.name} 小計`, kind: "sub", storeIds: g.stores.map((s) => s.id), store: null });
    }
    const all = groups.flatMap((g) => g.stores);
    cols.push({ key: "total", label: "全區合計", kind: "total", storeIds: all.map((s) => s.id), store: null });
  } else {
    const g = groups.find((x) => x.key === scope);
    const list = g?.stores ?? [];
    list.forEach((s) => cols.push(storeCol(s)));
    cols.push({ key: "total", label: `${g?.name ?? ""} 區合計`, kind: "total", storeIds: list.map((s) => s.id), store: null });
  }
  return cols;
}

export interface PnlColumn extends PnlColumnDef {
  hq: PnlLine;
  sup: PnlLine;
  final: PnlLine;
}

export function indexRowsByStore(rows: StoreMonthRow[]): Map<string, StoreMonthRow[]> {
  const map = new Map<string, StoreMonthRow[]>();
  for (const r of rows) {
    const list = map.get(r.store_id);
    if (list) list.push(r);
    else map.set(r.store_id, [r]);
  }
  return map;
}

/** 一欄在某期間的三種損益（總部、督導、定案）。 */
export function computeColumn(
  def: PnlColumnDef,
  byStore: Map<string, StoreMonthRow[]>,
  months: number[],
  ctx: CalcContext,
  sides: PnlSide[] = ["hq", "sup", "final"],
): PnlColumn {
  const ms = new Set(months);
  const rows: StoreMonthRow[] = [];
  for (const id of def.storeIds) for (const r of byStore.get(id) ?? []) if (ms.has(r.month)) rows.push(r);
  const need = new Set(sides);
  const line = (side: PnlSide) => calcPeriod(need.has(side) ? rows : [], side, ctx);
  return { ...def, hq: line("hq"), sup: line("sup"), final: line("final") };
}

export function computeColumns(
  defs: PnlColumnDef[],
  rows: StoreMonthRow[],
  months: number[],
  ctx: CalcContext,
  sides?: PnlSide[],
): PnlColumn[] {
  const byStore = indexRowsByStore(rows);
  return defs.map((d) => computeColumn(d, byStore, months, ctx, sides));
}

/* ------------------------------------------------------------------ */
/* 點選                                                                 */
/* ------------------------------------------------------------------ */

export type SelState = "" | "sel" | "part";

/** 一欄某科目（營收毛利率／毛利額）已選哪一側：全部＝sel、部分＝part、沒有＝空字串。 */
export function pickState(
  rows: StoreMonthRow[],
  year: number,
  storeIds: string[],
  months: number[],
  item: PickItem,
  side: PickSide,
): SelState {
  const cells = pickableCells(rows, year, { storeIds, months }).filter((c) => c.item === item && cellHasSide(c, side));
  if (cells.length === 0) return "";
  const on = cells.filter((c) => c.picked === side).length;
  return on === 0 ? "" : on === cells.length ? "sel" : "part";
}

/** 點選操作在 API 傳輸時的 key：API 要 margin／gp（margin＝營收毛利率，資料庫欄位 pick_revenue），前端計算庫用 pick_revenue／pick_gp。 */
export interface WireOp {
  type: "pick" | "manual" | "fixed_override";
  store_id: string;
  month: number;
  key: string;
  value: string | number | null;
}
export type AnyOp = PickOp | WireOp;

export function toWireOps(ops: AnyOp[]): WireOp[] {
  return ops.map((o) => ({
    type: o.type,
    store_id: o.store_id,
    month: o.month,
    key: o.type === "pick" ? (String(o.key) === "pick_revenue" ? "margin" : String(o.key).replace(/^pick_/, "")) : o.key,
    value: o.value,
  }));
}

/** 一次 save 最多 5000 筆（RPC 上限），超過就拆批。 */
export function chunkOps<T>(ops: T[], size = 5000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ops.length; i += size) out.push(ops.slice(i, i + size));
  return out;
}

function blankRow(year: number, store_id: string, month: number): StoreMonthRow {
  return {
    year,
    store_id,
    month,
    hq: null,
    sup: null,
    manual: null,
    fixed_override: null,
    pick_revenue: null,
    pick_gp: null,
    pick_rx: null,
    sup_changed_after_pick: false,
  };
}

/** 樂觀更新：把操作套到本機列（不改原陣列）。列不存在時建立（伺服器端也會自動建立）。 */
export function applyOpsToRows(rows: StoreMonthRow[], ops: AnyOp[], year: number): StoreMonthRow[] {
  const map = new Map<string, StoreMonthRow>();
  for (const r of rows) map.set(`${r.store_id}|${r.month}`, { ...r });
  for (const op of ops) {
    const k = `${op.store_id}|${op.month}`;
    const row = map.get(k) ?? blankRow(year, op.store_id, op.month);
    if (op.type === "pick") {
      const k = String(op.key);
      // margin（API 鍵名）與 revenue 都對應資料庫欄位 pick_revenue
      const field = k === "margin" || k === "pick_margin" ? "pick_revenue" : k.startsWith("pick_") ? k : `pick_${k}`;
      (row as unknown as Record<string, unknown>)[field] = op.value ?? null;
      row.sup_changed_after_pick = false;
    } else {
      const field = op.type === "manual" ? "manual" : "fixed_override";
      const cur = { ...((row as unknown as Record<string, Record<string, unknown> | null>)[field] ?? {}) };
      if (op.value == null) delete cur[op.key];
      else cur[op.key] = op.value;
      (row as unknown as Record<string, unknown>)[field] = Object.keys(cur).length ? cur : null;
    }
    map.set(k, row);
  }
  return [...map.values()];
}

/** 全部設定了例外的店月（範本頁清單） */
export function listExceptions(rows: StoreMonthRow[]): Array<{ store_id: string; month: number; keys: string[] }> {
  const out: Array<{ store_id: string; month: number; keys: string[] }> = [];
  for (const r of rows) {
    const keys = Object.keys(r.fixed_override ?? {}).filter((k) => (r.fixed_override as Record<string, unknown>)[k] != null);
    if (keys.length) out.push({ store_id: r.store_id, month: r.month, keys });
  }
  return out.sort((a, b) => a.month - b.month);
}

/** 範圍內哪些範本科目有門市例外（用來在欄位標「例外」） */
export function exceptionKeys(byStore: Map<string, StoreMonthRow[]>, storeIds: string[], months: number[]): Set<string> {
  const ms = new Set(months);
  const out = new Set<string>();
  for (const id of storeIds)
    for (const r of byStore.get(id) ?? []) {
      if (!ms.has(r.month) || !r.fixed_override) continue;
      for (const [k, v] of Object.entries(r.fixed_override)) if (v != null) out.add(k);
    }
  return out;
}

/* ------------------------------------------------------------------ */
/* 格式化                                                               */
/* ------------------------------------------------------------------ */

export const fmtInt = (v: number | null | undefined): string =>
  v == null || !Number.isFinite(v) ? "—" : Math.round(v).toLocaleString("zh-TW");
export const fmtPct = (v: number | null | undefined, digits = 1): string =>
  v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`;
const fmtDec1 = (v: number): string => (Math.round(v * 10) / 10).toLocaleString("zh-TW", { maximumFractionDigits: 1 });

/** 一格顯示文字（總部欄、督導欄、定案欄共用）；空白回 "—"，範本空白科目回 "空白"。 */
export function fmtCell(row: PnlRowDef, line: PnlLine, side?: PnlSide): string {
  if (row.composite === "headcount") {
    const [a, b, c, d] = headcountParts(line);
    return [a, b, c, d].map(fmtDec1).join("／");
  }
  const v = rowValue(row, line, side);
  if (v == null) return row.blankWhenZero ? "空白" : "—";
  if (row.fmt === "ratio") return fmtPct(v, row.digits ?? 1);
  if (row.fmt === "days") return fmtDec1(v);
  return fmtInt(v);
}

/** 差異（督導 − 總部）。ratio 以百分點，其他為差額。 */
export function diffValue(row: PnlRowDef, sup: PnlLine, hq: PnlLine): number | null {
  if (!row.diff) return null;
  const a = rowValue(row, sup, "sup");
  const b = rowValue(row, hq, "hq");
  if (a == null || b == null) return null;
  return row.fmt === "ratio" ? (a - b) * 100 : a - b;
}
export function fmtDiff(row: PnlRowDef, v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : "";
  if (row.fmt === "ratio") return `${sign}${v.toFixed(row.digits ?? 1)}pt`;
  if (row.fmt === "days") return `${sign}${fmtDec1(v)}`;
  return `${sign}${fmtInt(v)}`;
}

/** 某側這一欄是不是完全沒資料（顯示成「—」） */
export function sideEmpty(line: PnlLine, side: PnlSide): boolean {
  if (line.n === 0) return true;
  return side === "sup" && line.marks.noSup >= line.n;
}

/* ------------------------------------------------------------------ */
/* 標示                                                                 */
/* ------------------------------------------------------------------ */

export interface CellTag {
  text: string;
  cls: "warn" | "info" | "alert";
}
const cnt = (text: string, n: number, total: number): string => (total > 1 ? `${text}${n}` : text);

/** 某科目列在某側的標示（推算、暫估、沿用、含活動、督導數字已變更、缺漏）。 */
export function cellTags(rowId: string, line: PnlLine, side: PnlSide): CellTag[] {
  const m = line.marks;
  const tags: CellTag[] = [];
  if (rowId === "revenue") {
    if (side === "hq" && m.event > 0) tags.push({ text: cnt("含活動", m.event, line.n), cls: "info" });
    if (side === "sup") {
      if (m.estimated > 0) tags.push({ text: cnt("暫估", m.estimated, line.n), cls: "warn" });
      if (m.derived > 0) tags.push({ text: cnt("推算", m.derived, line.n), cls: "info" });
    }
    // 定案版營業額：兩項都採總部＝總部目標，其餘由毛利額與毛利率反推
    if (side === "final" && line.n > 0) {
      if (m.finalHqTarget >= line.n) tags.push({ text: "總部目標", cls: "info" });
      else tags.push({ text: "反推", cls: "info" });
    }
  }
  // 督導毛利率格：營業額是推算或暫估的，毛利率同樣加註
  if (rowId === "gpMargin" && side === "sup") {
    if (m.estimated > 0) tags.push({ text: cnt("暫估", m.estimated, line.n), cls: "warn" });
    if (m.derived > 0) tags.push({ text: cnt("推算", m.derived, line.n), cls: "info" });
  }
  // 採用後營業額（反推）：活動月且不是兩項都採總部時，加註含活動 +E
  if (rowId === "adopted" && line.eventBonus > 0) tags.push({ text: `含活動 +${fmtInt(line.eventBonus)}`, cls: "info" });
  if (rowId === "net" && side === "final" && m.noSup > 0)
    tags.push({ text: m.noSup >= line.n ? "無督導資料，淨利僅為總部毛利" : `含無督導資料${m.noSup}`, cls: "warn" });
  if (rowId === "gp" && side !== "hq" && m.missingGp > 0) tags.push({ text: cnt("缺漏", m.missingGp, line.n), cls: "alert" });
  if ((rowId === "gpMargin" || rowId === "gp") && side !== "hq" && m.supChanged > 0)
    tags.push({ text: cnt("督導數字已變更", m.supChanged, line.n), cls: "alert" });
  if (rowId === "rentHouse" && side !== "hq") {
    if (m.rentCarried > 0) tags.push({ text: cnt("沿用", m.rentCarried, line.n), cls: "info" });
    if (m.rentMissing > 0) tags.push({ text: cnt("缺漏", m.rentMissing, line.n), cls: "alert" });
  }
  return tags;
}

/** 定案版某格是否為「未定案」（灰斜體） */
export function isUndecided(rowId: string, line: PnlLine): boolean {
  // 營業額由毛利額與毛利率反推：任一項未點選就是未定案
  if (rowId === "revenue" || rowId.startsWith("adopted")) return line.marks.undecidedMargin > 0 || line.marks.undecidedGp > 0;
  if (rowId === "gpMargin") return line.marks.undecidedMargin > 0;
  if (rowId === "gp") return line.marks.undecidedGp > 0;
  return false;
}

export const ISSUE_LABELS: Record<string, string> = {
  GP_ONLY: "只有毛利額沒有日均",
  GP_ONE_OFF: "毛利額含一次性加項",
  GP_MISSING: "毛利額與日均都沒有",
  GP_TEXT: "日均寫成文字",
  GP_NOT_DAILY_TIMES_DAYS: "毛利額不等於日均×天數",
  REVENUE_DERIVED: "營業額推算",
  REVENUE_MISSING: "營業額空白（暫估）",
  RX_MISSING: "處方箋張數空白",
  HEADCOUNT_MISSING: "人數空白",
  NO_PHARMACIST: "藥師人數 0",
  RENT_CARRIED: "租金沿用前月",
  RENT_MISSING: "租金缺漏",
  RENT_JUMP: "租金跳變 3 倍以上",
  ERROR_CELL: "錯誤儲存格",
  FORMULA_NO_CACHE: "公式沒有計算結果",
  EXTERNAL_LINK: "引用外部檔案",
  TEXT_IN_NUMBER: "數字欄有文字",
  STORE_UNMAPPED: "門市對不到",
  STORE_DUPLICATE: "門市重複出現",
  STORE_MISSING_IN_FILE: "檔內缺少門市",
  SHEET_YEAR_MISMATCH: "工作表年度不符",
  SHEET_MISSING: "缺少工作表",
  LABEL_MISMATCH: "找不到對應的列",
  ROW_SHIFTED: "列位置與範本不同",
  COLUMN_SHIFT: "欄位位移",
  HIDDEN_COLUMN: "隱藏欄",
  FILE_SUPERVISOR_MISMATCH: "檔名督導與登記不同",
};
export const issueLabel = (code: string): string => ISSUE_LABELS[code] ?? code;

/* ------------------------------------------------------------------ */
/* 補改（manual／fixed_override）                                        */
/* ------------------------------------------------------------------ */

export const MANUAL_FIELDS: Array<{ key: keyof SupMonth; label: string; hint?: string }> = [
  { key: "daily_gp", label: "日均毛利" },
  { key: "gp_file", label: "檔內毛利額" },
  { key: "file_days", label: "檔內天數" },
  { key: "one_off", label: "一次性加項" },
  { key: "revenue_file", label: "檔內營業額" },
  { key: "implied_margin", label: "隱含毛利率", hint: "小數，0.33 = 33%" },
  { key: "rx_general", label: "處方箋－一般（張）" },
  { key: "rx_chronic", label: "處方箋－慢箋（張）" },
  { key: "hc_pharmacist", label: "人數：藥師" },
  { key: "hc_staff", label: "人數：非藥師" },
  { key: "hc_admin", label: "人數：行政" },
  { key: "hc_parttime", label: "人數：工讀" },
  { key: "overtime", label: "加班費" },
  { key: "bonus", label: "獎金" },
  { key: "rent_house", label: "房屋租金" },
  { key: "rent_other", label: "管理費" },
  { key: "repair", label: "修繕費" },
  { key: "marketing", label: "行銷費" },
  { key: "entertainment", label: "交際費" },
  { key: "stationery", label: "文具用品" },
];

export const OVERRIDE_FIELDS: Array<{ key: keyof FixedOverride; label: string }> = [
  { key: "amortization", label: "各項攤提" },
  { key: "utilities", label: "水電費用" },
  { key: "telecom", label: "電信網路" },
  { key: "repair", label: "修繕費" },
  { key: "marketing", label: "行銷費" },
  { key: "entertainment", label: "交際費" },
  { key: "stationery", label: "文具用品" },
  { key: "misc", label: "雜項費用" },
];

/** 把輸入框文字轉成數字；空白回 null，不是數字回 undefined（呼叫端擋下）。 */
export function parseNumberInput(text: string): number | null | undefined {
  const t = String(text ?? "").replace(/[,，\s]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** 比較表單與現況，只產生有變動的 manual／fixed_override 操作。 */
export function planEditOps(
  store_id: string,
  month: number,
  type: "manual" | "fixed_override",
  current: Record<string, unknown> | null | undefined,
  form: Record<string, number | null>,
): WireOp[] {
  const ops: WireOp[] = [];
  for (const [key, value] of Object.entries(form)) {
    const before = (current?.[key] ?? null) as number | null;
    if (before === value) continue;
    ops.push({ type, store_id, month, key, value });
  }
  return ops;
}

/* ------------------------------------------------------------------ */
/* 匯出 Excel                                                           */
/* ------------------------------------------------------------------ */

export type AoaSheet = { name: string; aoa: Array<Array<string | number>> };
export type ExportView = "cmp" | "final";

/** Excel 儲存格值：金額與數量給數字，比率給百分比文字，空白給空字串。 */
export function exportCell(row: PnlRowDef, line: PnlLine, empty = false, side?: PnlSide): string | number {
  if (empty) return "";
  if (row.composite === "headcount") return fmtCell(row, line);
  if (row.special === "adopted" && !row.key) return line.n > 0 ? Math.round(line.revenue) : "";
  if (row.special === "adopted" && line.n === 0) return "";
  const v = rowValue(row, line, side);
  if (v == null) return "";
  if (row.fmt === "ratio") return fmtPct(v, row.digits ?? 1);
  if (row.fmt === "days") return Math.round(v * 10) / 10;
  return Math.round(v);
}

/** 單一期間一張工作表：每店（對照版為督導＋總部兩欄）、各督導小計、全區合計。 */
export function buildPeriodSheet(args: {
  name: string;
  view: ExportView;
  defs: PnlColumnDef[];
  rows: StoreMonthRow[];
  months: number[];
  ctx: CalcContext;
  periodTitle: string;
}): AoaSheet {
  const { view } = args;
  const cols = computeColumns(args.defs, args.rows, args.months, args.ctx, view === "cmp" ? ["hq", "sup", "final"] : ["final"]);
  const header: Array<string | number> = [`科目（${args.periodTitle}）`];
  for (const c of cols) {
    if (view === "cmp") header.push(`${c.label}（督導）`, `${c.label}（總部）`);
    else header.push(c.label);
  }
  const aoa: AoaSheet["aoa"] = [header];
  for (const row of PNL_ROWS) {
    if (row.kind === "sec") {
      aoa.push([row.label]);
      continue;
    }
    // 採用後營業額（反推）只在對照版：數字放督導欄（畫面上是兩欄合併），總部欄留白
    if (row.special === "adopted" && view !== "cmp") continue;
    const line: Array<string | number> = [row.label];
    for (const c of cols) {
      if (view === "cmp") {
        if (row.special === "adopted") {
          line.push(exportCell(row, c.final, c.final.n === 0));
          line.push("");
          continue;
        }
        line.push(exportCell(row, c.sup, sideEmpty(c.sup, "sup"), "sup"));
        line.push(row.hq ? exportCell(row, c.hq, sideEmpty(c.hq, "hq"), "hq") : "");
      } else {
        line.push(exportCell(row, c.final, sideEmpty(c.final, "final"), "final"));
      }
    }
    aoa.push(line);
  }
  // 標示說明：把畫面上的推算、暫估、沿用、含活動、督導數字已變更、例外等標示帶到匯出檔（沒有任何標示就不加這一區）
  const tagRows: Array<Array<string | number>> = [];
  for (const row of PNL_ROWS) {
    if (row.kind === "sec") continue;
    if (row.special === "adopted" && view !== "cmp") continue;
    const cells: string[] = [];
    let any = false;
    for (const c of cols) {
      const sides: PnlSide[] = row.special === "adopted" ? ["final"] : view === "cmp" ? ["sup", "hq"] : ["final"];
      for (const sd of sides) {
        const t = sideEmpty(c[sd], sd) ? [] : cellTags(row.id, c[sd], sd).map((x) => x.text);
        if (t.length) any = true;
        cells.push(t.join("、"));
        if (row.special === "adopted") cells.push("");
      }
    }
    if (any) tagRows.push([`標示：${row.label}`, ...cells]);
  }
  if (tagRows.length) {
    aoa.push([]);
    aoa.push(["標示說明（暫估＝營業額用總部毛利率推算；推算＝依檔內公式推得；沿用＝租金沿用前月；反推＝營業額由毛利額÷營收毛利率反推；總部目標＝毛利額、毛利率都採總部）"]);
    aoa.push(...tagRows);
  }
  if (view === "final") {
    const und = cols.map((c) => c.final.marks.undecidedMargin + c.final.marks.undecidedGp);
    aoa.push([]);
    aoa.push(["未點選格數（營收毛利率採用＋毛利額，未點選暫用督導數字）", ...und]);
  }
  return { name: args.name, aoa };
}

/** 整本活頁簿：每月一張＋（可選）各季＋年度彙總。 */
export function buildExportSheets(args: {
  year: number;
  view: ExportView;
  groups: SupGroup[];
  rows: StoreMonthRow[];
  template: TemplateValues;
  withQuarters?: boolean;
}): AoaSheet[] {
  const defs = buildColumnDefs(args.groups, "all");
  const ctx: CalcContext = { year: args.year, template: args.template };
  const sheets: AoaSheet[] = [];
  const add = (name: string, months: number[], periodTitle: string) =>
    sheets.push(buildPeriodSheet({ name, view: args.view, defs, rows: args.rows, months, ctx, periodTitle }));
  for (let m = 1; m <= 12; m++) add(`${m}月`, [m], `${args.year} 年 ${m} 月`);
  if (args.withQuarters) for (let q = 1; q <= 4; q++) add(`Q${q}`, quarterMonths(q), `${args.year} 年 Q${q}`);
  add("年度彙總", [...ALL_MONTHS], `${args.year} 年全年`);
  return sheets;
}

export function exportFileName(year: number, view: ExportView): string {
  return `各督導損益表_${year}_${view === "cmp" ? "對照版" : "定案版"}.xlsx`;
}

/* ------------------------------------------------------------------ */
/* 督導重交：前後差                                                      */
/* ------------------------------------------------------------------ */

export interface UploadDiffItem {
  store_id: string;
  month: number;
  field: string;
  before: unknown;
  after: unknown;
}

const DIFF_FIELDS = [
  "daily_gp",
  "gp_file",
  "file_days",
  "one_off",
  "revenue_file",
  "implied_margin",
  "rx_general",
  "rx_chronic",
  "hc_pharmacist",
  "hc_staff",
  "hc_admin",
  "hc_parttime",
  "overtime",
  "bonus",
  "rent_house",
  "rent_other",
  "repair",
  "marketing",
  "entertainment",
  "stationery",
] as const;

/** 兩次督導上傳解析結果（parsed = p_rows 陣列）逐店逐月逐欄比較。 */
export function diffSupUploads(
  before: Array<{ store_id: string; month: number; sup: Partial<SupMonth> | null }> | null | undefined,
  after: Array<{ store_id: string; month: number; sup: Partial<SupMonth> | null }> | null | undefined,
): UploadDiffItem[] {
  const key = (r: { store_id: string; month: number }) => `${r.store_id}|${r.month}`;
  const b = new Map((before ?? []).map((r) => [key(r), r.sup ?? null]));
  const out: UploadDiffItem[] = [];
  for (const r of after ?? []) {
    if (!b.has(key(r))) continue;
    const prev = b.get(key(r)) as Partial<SupMonth> | null;
    const next = r.sup ?? null;
    for (const f of DIFF_FIELDS) {
      const x = (prev as Record<string, unknown> | null)?.[f] ?? null;
      const y = (next as Record<string, unknown> | null)?.[f] ?? null;
      if (x !== y) out.push({ store_id: r.store_id, month: r.month, field: f, before: x, after: y });
    }
  }
  return out;
}

export const FIELD_LABELS: Record<string, string> = Object.fromEntries(MANUAL_FIELDS.map((f) => [f.key as string, f.label]));

/** 鎖定前提醒：未點選格依門市彙整（店名 → 格數） */
export function undecidedByStore(
  cells: Array<{ store_id: string }>,
  stores: PnlStoreInfo[],
): Array<{ name: string; count: number }> {
  const names = new Map(stores.map((s) => [s.id, s.shortName]));
  const count = new Map<string, number>();
  for (const c of cells) count.set(c.store_id, (count.get(c.store_id) ?? 0) + 1);
  return [...count.entries()].map(([id, n]) => ({ name: names.get(id) ?? id, count: n })).sort((a, b) => b.count - a.count);
}

/** 月份是否在該店可見（開幕前不顯示）；畫面補改按鈕用 */
export function storeMonthVisible(rows: StoreMonthRow[], year: number, store_id: string, month: number): boolean {
  const r = rows.find((x) => x.store_id === store_id && x.month === month);
  return r ? isMonthVisible(r.hq ?? null, year, month) : false;
}
