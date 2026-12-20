// 各督導損益表 API 的純函式：請求驗證、錯誤轉換、督導分組、範本單位換算。沒有 I/O，Vitest 可直接測。
// 規格：docs/vue-workspace/parity-plan/supervisor-pnl-spec.md 第 6 節。
import type { TemplateValues } from "./types";

export class PnlHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const bad = (msg: string) => new PnlHttpError(400, msg);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const MAX_HQ_ROWS = 1000;
export const MAX_SUP_ROWS = 1000;
export const MAX_OPS = 5000;

export function parseYear(v: unknown): number {
  const n = typeof v === "string" && /^\d{4}$/.test(v.trim()) ? Number(v.trim()) : v;
  if (!Number.isInteger(n) || (n as number) < 2000 || (n as number) > 2100) throw bad("年度格式不正確（需為 2000～2100 的整數）");
  return n as number;
}
export function parseVersion(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) < 1) throw bad("缺少資料版本，請重新整理後再試");
  return v as number;
}

function parseFile(v: unknown): Record<string, any> {
  if (!isObj(v)) throw bad("缺少檔案資訊（file）");
  if (typeof v.file_name !== "string" || !v.file_name.trim()) throw bad("缺少檔名（file.file_name）");
  if (v.file_name.length > 255) throw bad("檔名太長");
  return v;
}
const HQ_NUM = ["daily_gp", "revenue_json", "days", "gross_margin_pct", "event_revenue"];
const SUP_NUM = [
  "daily_gp", "gp_file", "file_days", "one_off", "revenue_file", "implied_margin", "rx_general", "rx_chronic",
  "hc_pharmacist", "hc_staff", "hc_admin", "hc_parttime", "overtime", "bonus", "rent_house", "rent_other",
  "repair", "marketing", "entertainment", "stationery",
];
const SUP_ENUM: Record<string, string[]> = {
  revenue_source: ["file", "derived", "estimated"],
  rent_source: ["file", "carried", "missing"],
};
const MAX_ROW_JSON = 8000;
/** 已知欄位的型別檢查：數字欄位限有限數字或 null、列舉限指定值、issues 限字串陣列；未知欄位不處理 */
function checkRowFields(o: Record<string, any>, kind: "hq" | "sup"): void {
  for (const k of kind === "hq" ? HQ_NUM : SUP_NUM) {
    const v = o[k];
    if (v !== undefined && v !== null && !isFiniteNum(v)) throw bad(`資料列的欄位 ${k} 必須是數字`);
  }
  if (kind === "hq") {
    if (o.opening_date != null && (typeof o.opening_date !== "string" || o.opening_date.length > 10)) throw bad("資料列的欄位 opening_date 格式不正確");
    if (o.is_new != null && typeof o.is_new !== "boolean") throw bad("資料列的欄位 is_new 必須是布林值");
    return;
  }
  for (const [k, allow] of Object.entries(SUP_ENUM)) {
    if (o[k] != null && !allow.includes(o[k])) throw bad(`資料列的欄位 ${k} 值不正確`);
  }
  if (o.supervisor_label != null && (typeof o.supervisor_label !== "string" || o.supervisor_label.length > 50)) throw bad("資料列的督導名稱格式不正確");
  if (o.issues != null) {
    if (!Array.isArray(o.issues) || o.issues.length > 50 || o.issues.some((x: unknown) => typeof x !== "string" || x.length > 60))
      throw bad("資料列的問題代碼（issues）必須是字串陣列");
  }
}
function parseRows(v: unknown, max: number, kind: "hq" | "sup"): any[] {
  if (!Array.isArray(v) || v.length < 1) throw bad("沒有可匯入的資料列");
  if (v.length > max) throw bad(`一次最多匯入 ${max} 列`);
  const seen = new Set<string>();
  for (const r of v) {
    if (!isObj(r) || !isUuid(r.store_id)) throw bad("資料列的門市編號格式不正確");
    if (!Number.isInteger(r.month) || r.month < 1 || r.month > 12) throw bad("資料列的月份必須是 1～12");
    if (!isObj(r[kind])) throw bad(kind === "hq" ? "資料列缺少總部資料（hq）" : "資料列缺少督導資料（sup）");
    checkRowFields(r[kind], kind);
    if (JSON.stringify(r[kind]).length > MAX_ROW_JSON) throw bad("單列資料過大");
    const key = `${r.store_id}|${r.month}`;
    if (seen.has(key)) throw bad("同一門市同一月份不可重複");
    seen.add(key);
  }
  return v;
}

export function parseHqBody(b: any) {
  if (!isObj(b)) throw bad("資料格式不正確");
  return { year: parseYear(b.year), file: parseFile(b.file), rows: parseRows(b.rows, MAX_HQ_ROWS, "hq") };
}
export function parseSupBody(b: any) {
  if (!isObj(b)) throw bad("資料格式不正確");
  const label = typeof b.label === "string" ? b.label.trim() : "";
  if (!label) throw bad("缺少督導名稱（label）");
  if (label.length > 50) throw bad("督導名稱太長");
  return { year: parseYear(b.year), label, file: parseFile(b.file), rows: parseRows(b.rows, MAX_SUP_ROWS, "sup") };
}

// 點選項目：margin（營收毛利率，資料庫欄位 pick_revenue，RPC 鍵名 revenue）、gp、rx。營業額不可點，不再接受 revenue／pick_revenue。
const PICK_ITEMS: Record<string, string> = { margin: "revenue", pick_margin: "revenue", gp: "gp", rx: "rx", pick_gp: "gp", pick_rx: "rx" };
export function parseSaveBody(b: any) {
  if (!isObj(b)) throw bad("資料格式不正確");
  const year = parseYear(b.year);
  const version = parseVersion(b.version);
  if (!Array.isArray(b.ops) || b.ops.length < 1) throw bad("沒有要儲存的變更");
  if (b.ops.length > MAX_OPS) throw bad(`一次最多儲存 ${MAX_OPS} 筆變更`);
  const seen = new Set<string>();
  const ops = b.ops.map((o: any) => {
    if (!isObj(o) || !["pick", "manual", "fixed_override"].includes(o.type)) throw bad("變更類型不正確");
    if (!isUuid(o.store_id)) throw bad("變更的門市編號格式不正確");
    if (!Number.isInteger(o.month) || o.month < 1 || o.month > 12) throw bad("變更的月份必須是 1～12");
    if (typeof o.key !== "string" || !o.key) throw bad("變更缺少欄位名稱");
    let key = o.key as string;
    let value = o.value === undefined ? null : o.value;
    if (o.type === "pick") {
      key = Object.prototype.hasOwnProperty.call(PICK_ITEMS, key) ? PICK_ITEMS[key] : "";
      if (!key) throw bad("點選的項目只能是毛利率、毛利額或處方箋");
      if (value !== null && value !== "hq" && value !== "sup") throw bad("點選的值只能是總部、督導或清除");
    } else if (value !== null && !isFiniteNum(value)) throw bad("數值格式不正確");
    const dupe = `${o.type}|${o.store_id}|${o.month}|${key}`;
    if (seen.has(dupe)) throw bad("同一格同一欄位的變更不可重複");
    seen.add(dupe);
    return { type: o.type, store_id: o.store_id, month: o.month, key, value };
  });
  return { year, version, ops };
}

const TEMPLATE_NUM = ["amortization", "utilities", "telecom", "misc", "unit_pharmacist", "unit_staff", "unit_admin", "unit_parttime"];
const TEMPLATE_BLANK = ["repair", "marketing", "entertainment", "stationery"];
/** 資料庫範本（tax_rate 小數）→ 計算函式用範本（tax_rate 百分比）。 */
export function templateFromDb(v: Record<string, any> | null | undefined): Partial<TemplateValues> {
  const out: Record<string, any> = { ...(v || {}) };
  if (isFiniteNum(out.tax_rate)) out.tax_rate = Math.round(out.tax_rate * 1e6) / 1e4;
  return out as Partial<TemplateValues>;
}
export function parseTemplateBody(b: any) {
  if (!isObj(b)) throw bad("資料格式不正確");
  const year = parseYear(b.year);
  const version = parseVersion(b.version);
  if (!isObj(b.values) || !Object.keys(b.values).length) throw bad("沒有要儲存的範本值");
  const values: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(b.values)) {
    if (TEMPLATE_NUM.includes(k)) {
      if (!isFiniteNum(v) || v < 0) throw bad("範本金額必須是 0 以上的數字");
      values[k] = v;
    } else if (TEMPLATE_BLANK.includes(k)) {
      if (v !== null && (!isFiniteNum(v) || v < 0)) throw bad("範本金額必須是 0 以上的數字，或留空");
      values[k] = v as number | null;
    } else if (k === "tax_rate") {
      if (!isFiniteNum(v) || v < 0 || v > 100) throw bad("稅率必須是 0～100 的百分比");
      values[k] = Math.round(v * 1e4) / 1e6; // 百分比轉小數（5 → 0.05）
    } else throw bad(`不支援的範本欄位：${k}`);
  }
  return { year, version, values };
}
export function parseLockBody(b: any) {
  if (!isObj(b)) throw bad("資料格式不正確");
  return { year: parseYear(b.year), version: parseVersion(b.version) };
}
export function parseUnlockBody(b: any) {
  if (!isObj(b)) throw bad("資料格式不正確");
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (!reason) throw bad("解鎖必須填寫原因");
  if (reason.length > 500) throw bad("解鎖原因太長（最多 500 字）");
  return { year: parseYear(b.year), reason };
}
export function parseAliasBody(b: any) {
  if (!isObj(b)) throw bad("資料格式不正確");
  const alias = typeof b.alias === "string" ? b.alias.trim() : "";
  if (!alias || alias.length > 50) throw bad("別名必須是 1～50 個字");
  const storeId = b.storeId ?? b.store_id ?? null;
  if (storeId !== null && !isUuid(storeId)) throw bad("門市編號格式不正確");
  return { alias, storeId: storeId as string | null };
}

const INVALID_REASONS: Record<string, string> = {
  year: "年度不正確",
  arguments: "缺少必要資料（版本或內容）",
  "duplicate op": "同一格同一欄位的變更重複",
  "duplicate store/month": "同一門市同一月份重複",
  "not locked": "這個年度目前沒有鎖定",
  "op content": "變更內容不正確",
  "op format": "變更格式不正確",
  "ops count": "變更筆數不正確",
  "reason required": "解鎖必須填寫原因",
  "row content": "資料列內容不正確",
  "row format": "資料列格式不正確",
  "rows count": "資料列筆數不正確",
  store: "門市不存在",
  "template values": "範本值不正確",
  alias: "別名不正確",
};
/** 資料庫函式的例外訊息 → HTTP 錯誤（WORKSPACE_LOCKED／CONFLICT 轉 409，INVALID 轉 400，其餘 503）。 */
export function rpcError(message: string | undefined): PnlHttpError {
  const text = String(message || "");
  if (text.includes("WORKSPACE_LOCKED")) return new PnlHttpError(409, "這個年度已鎖定，不能修改；需要先由管理者解鎖");
  if (text.includes("WORKSPACE_CONFLICT")) return new PnlHttpError(409, "資料已被其他人更新，請重新整理後再試");
  if (text.includes("WORKSPACE_INVALID")) {
    const m = text.match(/WORKSPACE_INVALID:\s*([^\n]*)/);
    const reason = m ? m[1].trim() : "";
    const zh = INVALID_REASONS[reason];
    return new PnlHttpError(400, zh ? `資料格式不正確：${zh}` : "資料格式不正確");
  }
  if (/statement timeout|canceling statement/i.test(text)) return new PnlHttpError(503, "資料量較大，處理逾時，請稍後重試");
  return new PnlHttpError(503, "各督導損益表暫時無法使用，請稍後重試");
}

export interface SupervisorAssign {
  store_id: string;
  user_id: string;
  is_primary: boolean | null;
  created_at: string | null;
  /** 職稱；只有含「督導」的才算督導區（與督導指派頁一致，經理等管理職不分組）。 */
  job_title: string | null;
}
/** 督導分組（規格第 2 節第 17 點）：只取職稱含「督導」者；同店多位取 is_primary 優先，再取最早 created_at，最後以 user_id 穩定排序。 */
export function pickSupervisors(rows: SupervisorAssign[]): Map<string, string> {
  const best = new Map<string, SupervisorAssign>();
  const rank = (r: SupervisorAssign) => [r.is_primary ? 0 : 1, r.created_at || "9999", r.user_id] as const;
  const less = (a: SupervisorAssign, b: SupervisorAssign) => {
    const x = rank(a), y = rank(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
    return false;
  };
  for (const r of rows) {
    if (!r.job_title?.includes("督導")) continue;
    const cur = best.get(r.store_id);
    if (!cur || less(r, cur)) best.set(r.store_id, r);
  }
  return new Map(Array.from(best, ([k, v]) => [k, v.user_id]));
}
