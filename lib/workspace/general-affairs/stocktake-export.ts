// 盤點差異報告匯出（純函式）：把計畫、單位、項目、報廢單草稿、補建卡待辦組成三個分頁的資料列（摘要／差異明細／全部盤點明細）。
// 不依賴資料庫與 xlsx，方便單元測試；寫入 Excel 在 stocktakes.ts。
import { STOCKTAKE_CONDITION_LABEL, STOCKTAKE_DISPOSITION_LABEL, STOCKTAKE_ITEM_KIND_LABEL, STOCKTAKE_STATUS_LABEL, STOCKTAKE_TYPE_LABEL, STOCKTAKE_UNIT_KIND_LABEL, DIFF_TAG_LABEL, classifyItem, effectiveDisposition, finalQty, quantityDiff, summarizeItems, type DiffTag, type StocktakeItemKind } from "./stocktake-rules";
import { SCRAP_STATUS_LABEL } from "./scrap-rules";
import { EQUIPMENT_STATUS_LABELS } from "./property-register-rules";

type Row = Record<string, any>;

export const SUMMARY_SHEET = "摘要";
export const DIFF_SHEET = "差異明細";
export const ALL_SHEET = "全部盤點明細";

/** 與「差異報告」讀取相同的權限：盤點管理、核准或查看任一項（只有初盤權限的店長不能匯出）。 */
export const canExportReport = (acc: { manage: boolean; approve: boolean; view: boolean }) => !!(acc.manage || acc.approve || acc.view);

const TZ = "Asia/Taipei";
const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
/** ISO 時間 -> 台北時區 "YYYY-MM-DD HH:mm:ss"；空值或無法解析回空字串。 */
export function taipeiTime(v: unknown): string {
  if (!v) return "";
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? "" : fmt.format(d).replace("T", " ");
}

const PLAN_STATUS_NOTE = (s: string) => (STOCKTAKE_STATUS_LABEL as Record<string, string>)[s] || s;
const RESULT_LABEL = { PRESENT: "在", ABSENT: "不在" } as const;

/** 盤盈／盤虧／狀態不符…的白話分類（一筆可同時有多個，以「、」分隔）。 */
export const tagsText = (tags: DiffTag[]) => tags.map((t) => DIFF_TAG_LABEL[t]).join("、");

export type ExportItem = Row & { tags: DiffTag[] };

export function normalizeForExport(r: Row): ExportItem {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const x = { ...r, system_qty: n(r.system_qty), counted_qty: n(r.counted_qty), recount_qty: n(r.recount_qty) };
  return { ...x, tags: classifyItem(x as any) };
}

function resultOf(i: Row, which: "first" | "re"): string {
  if (i.item_kind === "SURPLUS") return which === "first" ? "在（清冊外）" : "";
  if (i.item_kind === "QUANTITY") {
    const q = which === "first" ? i.counted_qty : i.recount_qty;
    return q === null || q === undefined ? "" : `${q}${i.base_unit ? " " + i.base_unit : ""}`;
  }
  const r = which === "first" ? i.count_result : i.recount_result;
  return r ? RESULT_LABEL[r as keyof typeof RESULT_LABEL] || r : "";
}

function stateMismatchText(i: Row): string {
  const out: string[] = [];
  if (i.custodian_mismatch) out.push(`保管人不符${i.actual_custodian_text ? "（實際：" + i.actual_custodian_text + "）" : ""}`);
  if (i.location_mismatch) out.push(`位置不符${i.actual_location_text ? "（實際：" + i.actual_location_text + "）" : ""}`);
  if (i.label_missing) out.push("標籤脫落");
  return out.join("、");
}

/** 處理結果：盤虧 -> 報廢單草稿單號與狀態；盤盈（清冊外）-> 補建卡待辦狀態；其餘寫已套用的處理方式。 */
export function followUpText(i: ExportItem, scraps: Row[], todos: Row[], planStatus: string): string {
  const parts: string[] = [];
  const scrap = i.equipment_id ? scraps.find((s) => s.equipment_id === i.equipment_id) : undefined;
  if (scrap) parts.push(`報廢單 ${scrap.scrap_no}（${(SCRAP_STATUS_LABEL as Record<string, string>)[scrap.status] || scrap.status}）`);
  const todo = todos.find((t) => t.item_id === i.id);
  if (todo) {
    const st = todo.status === "OPEN" ? "待處理" : todo.status === "DONE" ? "已完成" : todo.status === "CANCELLED" ? "已取消" : todo.status;
    parts.push(`補建卡待辦（${st}${todo.status === "CANCELLED" ? (todo.canceled_reason ? "：" + todo.canceled_reason : "") : ""}）`);
  }
  if (!parts.length && planStatus === "CLOSED" && i.applied_at && i.tags.length) {
    const d = (STOCKTAKE_DISPOSITION_LABEL as Record<string, string>)[(i.apply_result?.disposition as string) || ""];
    if (d) parts.push(`已套用：${d}`);
  }
  return parts.join("；");
}

export const DETAIL_HEADERS = [
  "差異類型", "項目種類", "單位", "設備卡號", "財產編號", "品號", "名稱", "品牌型號／序號", "帳上狀態", "實盤狀況", "帳上位置", "實盤位置說明", "帳上保管人", "實盤保管人說明",
  "帳面數量", "實盤數量", "差異數量", "初盤結果", "初盤人", "初盤時間", "複盤結果", "複盤人", "複盤時間", "處理方式", "處理結果", "初盤備註", "複盤備註", "核准備註",
] as const;

export function detailRow(i: ExportItem, unitLabel: string, scraps: Row[], todos: Row[], planStatus: string): Record<(typeof DETAIL_HEADERS)[number], string | number> {
  const qd = i.item_kind === "QUANTITY" ? quantityDiff(i as any) : null;
  const eff = effectiveDisposition(i as any);
  return {
    差異類型: i.tags.length ? tagsText(i.tags) : "相符",
    項目種類: STOCKTAKE_ITEM_KIND_LABEL[i.item_kind as StocktakeItemKind] || i.item_kind,
    單位: unitLabel,
    設備卡號: i.asset_code || "",
    財產編號: i.property_no || "",
    品號: i.part_code || "",
    名稱: i.item_name || "",
    "品牌型號／序號": [i.brand_model, i.serial_number].filter(Boolean).join(" / "),
    帳上狀態: (EQUIPMENT_STATUS_LABELS as Record<string, string>)[i.snap_status] || i.snap_status || "",
    實盤狀況: [i.condition ? (STOCKTAKE_CONDITION_LABEL as Record<string, string>)[i.condition] : "", stateMismatchText(i)].filter(Boolean).join("；"),
    帳上位置: i.snap_location || "",
    實盤位置說明: i.actual_location_text || "",
    帳上保管人: i.snap_custodian || "",
    實盤保管人說明: i.actual_custodian_text || "",
    帳面數量: i.system_qty ?? "",
    實盤數量: finalQty(i as any) ?? "",
    差異數量: qd === null ? "" : qd,
    初盤結果: resultOf(i, "first"),
    初盤人: i.counted_by_name || "",
    初盤時間: taipeiTime(i.counted_at),
    複盤結果: resultOf(i, "re"),
    複盤人: i.recounted_by_name || "",
    複盤時間: taipeiTime(i.recounted_at),
    處理方式: (STOCKTAKE_DISPOSITION_LABEL as Record<string, string>)[eff] || eff,
    處理結果: followUpText(i, scraps, todos, planStatus),
    初盤備註: i.count_note || "",
    複盤備註: i.recount_note || "",
    核准備註: i.review_note || "",
  };
}

/** 摘要分頁：兩欄（項目／內容）。 */
export function summaryRows(plan: Row, units: Row[], items: ExportItem[], scraps: Row[], todos: Row[]): Array<[string, string | number]> {
  const s = summarizeItems(items as any);
  const rejected = plan.last_reject_at ? `${plan.last_reject_by_name || ""}　${taipeiTime(plan.last_reject_at)}${plan.last_reject_reason ? "　原因：" + plan.last_reject_reason : ""}` : "";
  const todoCount = (st: string) => todos.filter((t) => t.status === st).length;
  return [
    ["計畫號", plan.plan_no || ""],
    ["名稱", plan.name || ""],
    ["盤點類型", (STOCKTAKE_TYPE_LABEL as Record<string, string>)[plan.stocktake_type] || plan.stocktake_type || ""],
    ["抽盤比例（%）", plan.sample_percent ?? ""],
    ["盤點基準日", plan.base_date || ""],
    ["範圍", units.map((u) => `${(STOCKTAKE_UNIT_KIND_LABEL as Record<string, string>)[u.unit_kind] || u.unit_kind}：${u.label}`).join("、")],
    ["狀態", PLAN_STATUS_NOTE(plan.status)],
    ["建立人", plan.created_by_name || ""],
    ["建立時間", taipeiTime(plan.created_at)],
    ["送核人", plan.submitted_by_name || ""],
    ["送核時間", taipeiTime(plan.submitted_at)],
    ["核准人", plan.approved_by_name || ""],
    ["核准時間", taipeiTime(plan.approved_at)],
    ["核准意見", plan.approved_note || ""],
    ["最近一次退回", rejected],
    ["取消人", plan.canceled_by_name || ""],
    ["取消時間", taipeiTime(plan.canceled_at)],
    ["取消原因", plan.canceled_reason || ""],
    ["應盤項目數", s.total],
    ["已盤項目數", s.counted],
    ["未盤項目數", s.uncounted],
    ["相符項目數", s.ok],
    ["有差異項目數", s.withDiff],
    ["盤盈", s.byTag.SURPLUS],
    ["盤虧", s.byTag.MISSING],
    ["資料不符（保管人／位置／標籤）", s.byTag.MISMATCH],
    ["閒置", s.byTag.IDLE],
    ["毀損", s.byTag.DAMAGED],
    ["未盤", s.byTag.UNCOUNTED],
    ["盤虧報廢單草稿數", scraps.length],
    ["補建卡待辦（待處理／已完成／已取消）", `${todoCount("OPEN")}／${todoCount("DONE")}／${todoCount("CANCELLED")}`],
    ["匯出時間", taipeiTime(new Date().toISOString())],
  ];
}

/** 分頁讀完（PostgREST 單次最多 1000 筆）。讀到 cap 筆仍滿頁時 truncated = true，呼叫端要在報告裡註明資料被截斷。 */
export async function readAllPages<T>(fetchPage: (from: number, to: number) => Promise<T[]>, pageSize = 1000, cap = 10000): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  for (let from = 0; from < cap; from += pageSize) {
    const page = (await fetchPage(from, from + pageSize - 1)) || [];
    rows.push(...page);
    if (page.length < pageSize) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

export const TRUNCATED_NOTE = "資料被截斷：項目、報廢單或補建卡待辦超過匯出上限，這份報告不是完整資料，請縮小範圍或分批處理後再匯出";

export type ExportSheets = { summary: Array<[string, string | number]>; diff: Row[]; all: Row[] };

/** 組出三個分頁。差異明細 = 有任何差異標籤的項目（含未盤）；全部盤點明細 = 全部項目（含相符）。 */
export function buildReportSheets(input: { plan: Row; units: Row[]; items: Row[]; scraps: Row[]; todos: Row[]; truncated?: boolean }): ExportSheets {
  const unitName = new Map(input.units.map((u) => [u.id as string, (u.label as string) || ""]));
  const items = input.items.map(normalizeForExport);
  const toRow = (i: ExportItem) => detailRow(i, unitName.get(i.unit_id) || "", input.scraps, input.todos, input.plan.status);
  return {
    summary: [...summaryRows(input.plan, input.units, items, input.scraps, input.todos), ...(input.truncated ? ([["資料被截斷", TRUNCATED_NOTE]] as Array<[string, string]>) : [])],
    diff: items.filter((i) => i.tags.length > 0).map(toRow),
    all: items.map(toRow),
  };
}

export const DETAIL_COL_WIDTHS: number[] = [14, 10, 18, 16, 18, 14, 26, 24, 10, 20, 20, 18, 12, 16, 8, 8, 8, 10, 10, 19, 10, 10, 19, 22, 34, 24, 24, 24];
export const EXPORT_FILE_PREFIX = "盤點差異報告_";

/** 設備項目的快照沒帶品號時，用「設備 → 品號主檔」對照補上（純函式；數量型項目與已有品號的不動）。 */
export function applyPartCodes<T extends Row>(rows: T[], equipmentPart: Map<string, string | null>, partCode: Map<string, string | null>): T[] {
  return rows.map((r) => {
    if (r.part_code || !r.equipment_id) return r;
    const partId = equipmentPart.get(r.equipment_id as string);
    const code = partId ? partCode.get(partId) : null;
    return code ? { ...r, part_code: code } : r;
  });
}
