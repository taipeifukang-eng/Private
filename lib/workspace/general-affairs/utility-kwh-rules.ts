// 水電帳單「電費用電度數」規則（純函式；伺服端 API、頁面、Excel 共用，單元測試直接引用）。
// 與資料庫 ga_ws_ub_save 對齊：電費帳單度數必填（KWH_REQUIRED）；沒有任何豁免（含已在請款單內鎖定的舊帳單）。
// 也提供報表顯示用的度數說明：只加總有填的度數，並標示未填筆數（ga_ws_ub_report、ga_ws_ub_year_matrix 回傳 electricity_kwh／electricity_bill_count／electricity_kwh_missing）。
// 注意：根目錄 tsconfig 的 target 較低，這裡不對 Set/Map 用展開或 for-of。
import type { MatrixData } from "./utility-report-matrix";

export const KWH_REQUIRED_TYPES: ReadonlyArray<string> = ["ELECTRICITY"];
export const isKwhRequired = (type: string | null | undefined) => KWH_REQUIRED_TYPES.indexOf(String(type ?? "")) >= 0;
/** 資料庫 ga_ub_num 的上限（含兩位小數）。 */
export const KWH_MAX = 9999999999.99;

export type KwhCheck = { ok: true } | { ok: false; code: "KWH_REQUIRED" | "KWH_INVALID"; message: string };
/**
 * 檢查電費度數（空字串、null、undefined 都算沒填）。非電費一律通過（度數不使用）。
 * isLegacyEdit：編輯一筆原本沒有度數的舊電費帳單，訊息改成「請補填」。
 */
export function checkKwh(type: string | null | undefined, kwh: unknown, opts: { isLegacyEdit?: boolean } = {}): KwhCheck {
  if (!isKwhRequired(type)) return { ok: true };
  const raw = kwh === null || kwh === undefined ? "" : String(kwh).trim();
  if (!raw) {
    return { ok: false, code: "KWH_REQUIRED", message: opts.isLegacyEdit ? "電費帳單請填寫用電度數；這筆舊帳單原本沒有填，請這次一併補上" : "電費帳單請填寫用電度數" };
  }
  if (!/^[0-9]+(\.[0-9]+)?$/.test(raw) || Number(raw) > KWH_MAX) return { ok: false, code: "KWH_INVALID", message: "請輸入正確的用電度數（不可為負數或含文字）" };
  return { ok: true };
}

/** 度數千分位顯示（最多兩位小數）：1234 -> 1,234；1234.5 -> 1,234.5。 */
export function formatKwh(n: number | string | null | undefined): string {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0";
  return (Math.round(v * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export type KwhStat = { electricity_kwh?: number | string | null; electricity_bill_count?: number | string | null; electricity_kwh_missing?: number | string | null };
export type KwhSummary = { kind: "none" | "ok" | "partial" | "all_missing"; kwh: number; billCount: number; missing: number; text: string };
/**
 * 報表「電費」旁的度數說明：
 * 沒有電費帳單 -> kind none、text 空字串（不顯示度數行）；全部未填 -> 「(未填度數)」；有未填 -> 「(1,234 度，1 筆未填)」（只加總有填的）；全填 -> 「(1,234 度)」。
 */
export function kwhSummary(stat: KwhStat | null | undefined): KwhSummary {
  const kwh = Math.round((Number(stat?.electricity_kwh) || 0) * 100) / 100;
  const billCount = Math.max(0, Math.floor(Number(stat?.electricity_bill_count) || 0));
  const missing = Math.min(billCount, Math.max(0, Math.floor(Number(stat?.electricity_kwh_missing) || 0)));
  if (billCount === 0) return { kind: "none", kwh: 0, billCount, missing: 0, text: "" };
  if (missing >= billCount) return { kind: "all_missing", kwh: 0, billCount, missing, text: "(未填度數)" };
  if (missing > 0) return { kind: "partial", kwh, billCount, missing, text: `(${formatKwh(kwh)} 度，${missing} 筆未填)` };
  return { kind: "ok", kwh, billCount, missing: 0, text: `(${formatKwh(kwh)} 度)` };
}

/** 把多個格子的度數統計加總（例如年度逐月一列的全年合計）。 */
export function sumKwhStats(list: Array<KwhStat | null | undefined>): { electricity_kwh: number; electricity_bill_count: number; electricity_kwh_missing: number } {
  let kwh = 0;
  let count = 0;
  let missing = 0;
  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    if (!s) continue;
    kwh += Number(s.electricity_kwh) || 0;
    count += Number(s.electricity_bill_count) || 0;
    missing += Number(s.electricity_kwh_missing) || 0;
  }
  return { electricity_kwh: Math.round(kwh * 100) / 100, electricity_bill_count: count, electricity_kwh_missing: missing };
}

export type MatrixKwhRow = { key: string; store_id: string | null; label: string; months: KwhSummary[]; sum: KwhSummary };
export type MatrixKwhTable = { rows: MatrixKwhRow[]; monthTotals: KwhSummary[]; grandTotal: KwhSummary };
/** 年度逐月「電費」每格（含合計列、全年合計）的度數說明；rows 順序與 matrixTable 相同。 */
export function matrixKwhTable(data: MatrixData): MatrixKwhTable {
  const rows: MatrixKwhRow[] = [];
  const monthStats: Array<Array<KwhStat>> = [];
  let i: number;
  for (i = 0; i < 12; i += 1) monthStats.push([]);
  const all: Array<KwhStat> = [];
  for (let r = 0; r < data.rows.length; r += 1) {
    const src = data.rows[r];
    const cells: KwhStat[] = [];
    const months: KwhSummary[] = [];
    for (i = 0; i < 12; i += 1) {
      const c = (src.months && src.months[i]) || null;
      cells.push(c as KwhStat);
      months.push(kwhSummary(c));
      if (c) monthStats[i].push(c);
    }
    const rowSum = sumKwhStats(cells);
    all.push(rowSum);
    rows.push({ key: (src.store_id || "") + "|" + src.location_name, store_id: src.store_id, label: src.location_name, months, sum: kwhSummary(rowSum) });
  }
  const monthTotals: KwhSummary[] = [];
  for (i = 0; i < 12; i += 1) monthTotals.push(kwhSummary(sumKwhStats(monthStats[i])));
  return { rows, monthTotals, grandTotal: kwhSummary(sumKwhStats(all)) };
}
