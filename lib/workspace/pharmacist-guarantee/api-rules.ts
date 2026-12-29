// 藥師服務保證金 API 的純函式：請求驗證、資料庫錯誤轉換、檔案與匯入整理。沒有 I/O，Vitest 可直接測。
// 規格：docs/vue-workspace/parity-plan/pharmacist-guarantee-spec.md 第 6 節。金額規則在 calc.ts／rates.ts，這裡不重寫。
import { approvalError, validateRegions } from "./rates";
import type { ImportDecision, ImportResult } from "./import-parse";
import type { AdjustmentKind, Approval, RefundStatus, RegionRate, TermYears } from "./types";

export class PgHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const bad = (msg: string) => new PgHttpError(400, msg);
export const STALE = "資料已被其他人更新，請重新整理後再試";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

export function body(v: unknown): Record<string, any> {
  if (!isObj(v)) throw bad("資料格式不正確");
  return v;
}
export function parseVersion(v: unknown): number {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  if (!Number.isInteger(n) || (n as number) < 1) throw bad("缺少資料版本，請重新整理後再試");
  return n as number;
}
export function parseId(v: unknown, what = "資料"): string {
  if (!isUuid(v)) throw new PgHttpError(404, `找不到這筆${what}`);
  return v;
}
export function parseMonth(v: unknown): string {
  if (typeof v !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(v)) throw bad("月份格式不正確（YYYY-MM）");
  return v;
}
export function parseDate(v: unknown, what: string): string {
  const ok = typeof v === "string" && /^20\d{2}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  if (!ok) throw bad(`請填寫正確的${what}`);
  return v as string;
}
function text(v: unknown, what: string, max: number): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") throw bad(`${what}格式不正確`);
  if (v.length > max) throw bad(`${what}太長（最多 ${max} 字）`);
  return v.trim() || null;
}
export function parseReason(v: unknown): string {
  const s = text(v, "原因", 500);
  if (!s) throw bad("請填寫原因");
  return s;
}
/** 經理同意：沒給回 null；給了就要三項齊全。 */
export function parseApproval(v: unknown, what: string): Approval | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw bad(`${what}格式不正確`);
  const a = { approver: String(v.approver ?? "").trim(), approved_on: String(v.approved_on ?? ""), reason: String(v.reason ?? "").trim() };
  const e = approvalError(a);
  if (e) throw bad(`${what}：${e}`);
  parseDate(a.approved_on, `${what}日期`);
  if (a.approver.length > 50 || a.reason.length > 500) throw bad(`${what}內容太長`);
  return a;
}

export function parseContractBody(v: unknown, needSignDate = true) {
  const b = body(v);
  const code = typeof b.employee_code === "string" ? b.employee_code.trim().toUpperCase() : "";
  if (needSignDate && !code) throw bad("請選擇藥師");
  if (b.term_years !== 1 && b.term_years !== 2) throw bad("年限只能是 1 年或 2 年");
  const signDate = needSignDate || b.sign_date ? parseDate(b.sign_date, "簽約日") : null;
  if (b.store_id != null && b.store_id !== "" && !isUuid(b.store_id)) throw bad("門市編號格式不正確");
  return {
    employee_code: code,
    store_id: (b.store_id || null) as string | null,
    term_years: b.term_years as TermYears,
    sign_date: signDate as string,
    exception: parseApproval(b.exception, "破例起算"),
    file_path: text(b.file_path, "檔案路徑", 300),
    note: text(b.note, "備註", 1000),
  };
}

export function parsePatchBody(v: unknown) {
  const b = body(v);
  const patch: { file_path?: string; note?: string; end_date?: string } = {};
  if ("file_path" in b) patch.file_path = text(b.file_path, "檔案路徑", 300) ?? "";
  if ("note" in b) patch.note = text(b.note, "備註", 1000) ?? "";
  if ("end_date" in b) patch.end_date = parseDate(b.end_date, "離職日");
  if (!Object.keys(patch).length) throw bad("沒有要修改的內容");
  return { version: parseVersion(b.version), patch };
}

export function parseEndBody(v: unknown) {
  const b = body(v);
  if (!["resigned", "breach", "converted", "expired"].includes(b.type)) throw bad("請選擇終止原因");
  const type = b.type as "resigned" | "breach" | "converted" | "expired";
  if (b.newContract != null && (type === "resigned" || type === "breach")) throw bad("離職或違約不可同時建立新約");
  const waive = parseApproval(b.waive, "免退");
  if (waive && type !== "resigned" && type !== "breach") throw bad("只有離職或違約需要免退");
  if (type === "converted" && !b.newContract) throw bad("改約要一併填寫新約內容");
  const approval = parseApproval(b.approval, "經理同意");
  if (type === "converted" && !approval) throw bad("改約要填同意經理、日期與原因");
  return {
    type,
    endDate: parseDate(b.endDate, "終止日"),
    noticeDate: type === "expired" ? parseDate(b.noticeDate, "通知日") : null,
    approval,
    waive,
    newContract: b.newContract ? parseContractBody(b.newContract, false) : null,
    note: text(b.note, "說明", 1000),
  };
}

export function parseAdjustBody(v: unknown) {
  const b = body(v);
  if (!["makeup", "clawback", "leave_clawback"].includes(b.kind)) throw bad("類型不正確");
  if (!Number.isInteger(b.amount) || b.amount === 0 || Math.abs(b.amount) > 1_000_000) throw bad("金額要是不為 0 的整數");
  const kind = b.kind as AdjustmentKind;
  if ((kind === "makeup") !== (b.amount > 0)) throw bad("補發要填正數、扣回要填負數");
  return {
    version: parseVersion(b.version),
    adjust: {
      ...(b.id ? { id: parseId(b.id, "補發扣回紀錄") } : {}),
      contract_id: parseId(b.contract_id, "合約"),
      pay_month: parseMonth(b.pay_month),
      target_month: parseMonth(b.target_month),
      amount: b.amount as number,
      kind,
      reason: parseReason(b.reason),
    },
  };
}

export function parseConfirmBody(v: unknown) {
  const b = body(v);
  if (!Number.isInteger(b.expectedTotal) || !Number.isInteger(b.expectedPeople)) throw bad("缺少畫面上的人數與總額，請重新整理後再試");
  return { version: parseVersion(b.version), expectedTotal: b.expectedTotal as number, expectedPeople: b.expectedPeople as number };
}

export function parseStepBody(v: unknown) {
  const b = body(v);
  if (!["pending", "confirmed", "collected", "waived"].includes(b.to)) throw bad("退款狀態不正確");
  return {
    version: parseVersion(b.version),
    step: {
      to: b.to as RefundStatus,
      date: b.date ? parseDate(b.date, "日期") : null,
      reason: text(b.reason, "原因", 500),
      waiver: parseApproval(b.waiver, "免退"),
    },
  };
}

export function parseRateBody(v: unknown) {
  const b = body(v);
  if (!Array.isArray(b.regions) || b.regions.length > 20 || !b.regions.every(isObj)) throw bad("區域格式不正確");
  const regions: RegionRate[] = b.regions.map((r: any) => ({
    key: String(r.key ?? "").trim(),
    name: String(r.name ?? "").trim(),
    counties: Array.isArray(r.counties) ? r.counties.map((c: unknown) => String(c).trim()) : [],
    y1: r.y1,
    y2: r.y2,
  }));
  const e = validateRegions(regions);
  if (e) throw bad(e);
  return {
    version: parseVersion(b.version),
    rate: {
      ...(b.id ? { id: parseId(b.id, "金額表") } : {}),
      effective_from: parseDate(b.effective_from, "生效日"),
      renewal_use_new: b.renewal_use_new === true,
      regions,
      note: text(b.note, "公告說明", 2000),
    },
  };
}

/** 匯入選項（multipart 的 options 欄位，JSON 字串）。 */
export function parseImportOptions(raw: unknown): { through?: string; decisions: Record<string, ImportDecision> } {
  if (raw === null || raw === undefined || raw === "") return { decisions: {} };
  let v: unknown;
  try {
    v = JSON.parse(String(raw));
  } catch {
    throw bad("匯入選項格式不正確");
  }
  const o = body(v);
  const decisions: Record<string, ImportDecision> = {};
  for (const [code, d] of Object.entries(isObj(o.decisions) ? o.decisions : {})) {
    if (!isObj(d)) throw bad("匯入決定格式不正確");
    const out: ImportDecision = {};
    if (d.end_date) out.end_date = parseDate(d.end_date, `${code} 的離職日`);
    if (d.refund_status) {
      if (!["pending", "confirmed", "collected", "waived"].includes(d.refund_status)) throw bad(`${code} 的退款狀態不正確`);
      out.refund_status = d.refund_status;
    }
    if (out.refund_status === "waived") {
      out.waiver = parseApproval(d.waiver, `${code} 免退`);
      if (!out.waiver) throw bad(`${code} 免退要填同意經理、日期與原因`);
    }
    decisions[code.trim().toUpperCase()] = out;
  }
  return { through: o.through ? parseMonth(o.through) : undefined, decisions };
}

/**
 * 需要使用者決定、而離職日還沒填的合約：離職日留空（解析器暫放最後服務月月底），之後由合約明細補填（規格第 7 節）。
 * 就地修改並回傳同一個物件。
 */
export function blankUnknownEndDates(result: ImportResult, decisions: Record<string, ImportDecision>): ImportResult {
  for (const d of result.decisions) {
    const c = result.contracts.find((x) => x.id === d.contract_id);
    // 解析器已從舊表得知離職日的（例如解約紀錄缺漏）不清掉
    if (!c || decisions[d.employee_code]?.end_date || d.end_date_known) continue;
    c.end_date = null;
    d.end_date = "";
  }
  return result;
}

/** 有退款金額、需要使用者決定，但還沒選退款狀態的人（寫入前要擋；預覽不擋）。 */
export function missingRefundChoices(result: Pick<ImportResult, "decisions">, decisions: Record<string, ImportDecision>): string[] {
  return result.decisions
    .filter((d) => d.refund_amount && !decisions[d.employee_code]?.refund_status)
    .map((d) => `${d.employee_code} ${d.employee_name}`);
}

/** 解析結果 → workspace_pg_import 的 p_payload（只挑資料表欄位）。 */
export function importPayload(r: ImportResult) {
  return {
    through: r.through,
    contracts: r.contracts,
    runs: r.runs.map((x) => ({ month: x.month, people: x.people, total: x.total })),
    lines: r.lines,
    adjustments: r.adjustments.map((a) => ({ contract_id: a.contract_id, pay_month: a.pay_month, target_month: a.target_month, amount: a.amount, kind: a.kind, reason: a.reason })),
    refunds: r.refunds.map((x) => ({
      contract_id: x.contract_id, term_no: x.term_no, amount: x.amount, detail: x.detail, status: x.status,
      confirmed_on: x.confirmed_on, collected_on: x.collected_on, waiver: x.waiver, note: x.note,
    })),
  };
}

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };
export const extensionOf = (type: string) => EXT[type];
/** 簽名上傳的請求：只收支援的型別與 10MB 以內（儲存桶本身也有同樣限制）。 */
export function parseUploadBody(v: unknown): { type: string; size: number } {
  const b = body(v);
  if (typeof b.type !== "string" || !Object.prototype.hasOwnProperty.call(EXT, b.type)) throw bad("只能上傳 PDF 或圖片（JPG、PNG、WEBP、HEIC）");
  if (!Number.isInteger(b.size) || b.size <= 0) throw bad("請選擇檔案");
  if (b.size > MAX_FILE_BYTES) throw bad("檔案超過 10MB，請壓縮後再上傳");
  return { type: b.type, size: b.size };
}
/** 依檔頭判斷型別（不信任瀏覽器給的 MIME 與副檔名）；不支援回 null。 */
export function sniffFile(b: Uint8Array): string | null {
  const at = (i: number, s: string) => Array.from(s).every((ch, k) => b[i + k] === ch.charCodeAt(0));
  if (at(0, "%PDF")) return "application/pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && at(1, "PNG")) return "image/png";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(4, "ftyp") && ["heic", "heix", "heif", "mif1"].some((s) => at(8, s))) return "image/heic";
  return null;
}
/** 本模組上傳的路徑一定是 uploads/<上傳者>/<uuid>.<副檔名>；其他一律不認（防路徑穿越與任意讀取）。 */
export function isUploadPath(path: string): boolean {
  const [root, owner, name, ...rest] = path.split("/");
  if (root !== "uploads" || rest.length || !isUuid(owner) || !name) return false;
  const [id, ext, ...more] = name.split(".");
  return !more.length && isUuid(id) && Object.values(EXT).includes(ext);
}
export const isOwnUpload = (path: string, userId: string) => isUploadPath(path) && path.startsWith(`uploads/${userId}/`);

/** 資料庫函式的例外訊息 → HTTP 錯誤。 */
export function rpcError(message: string | undefined): PgHttpError {
  const s = String(message || "");
  const reason = (tag: string) => s.match(new RegExp(`${tag}:\\s*([^\\n]*)`))?.[1]?.trim();
  if (s.includes("WORKSPACE_CONFLICT")) return new PgHttpError(409, STALE);
  if (s.includes("WORKSPACE_LOCKED")) return new PgHttpError(409, reason("WORKSPACE_LOCKED") || "資料已鎖定，不能修改");
  if (s.includes("WORKSPACE_INVALID")) return new PgHttpError(400, reason("WORKSPACE_INVALID") || "資料格式不正確");
  if (/statement timeout|canceling statement/i.test(s)) return new PgHttpError(503, "資料量較大，處理逾時，請稍後重試");
  return new PgHttpError(503, "服務保證金暫時無法使用，請稍後重試");
}
