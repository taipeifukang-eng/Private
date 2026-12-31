// 盤點輪盤 API 的純函式：請求解析與錯誤轉換。沒有 I/O。
// 規格：inventory-rotation-1a-plan.md 第 2、4 節。日期是否為工作天、是否已過今天等需要資料的規則由 API／資料庫檢查。
import { isDate, isMonth } from "./dates";

export class RotationHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const bad = (msg: string) => new RotationHttpError(400, msg);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const SUPPORT_REASON_TYPES = ["work", "activity", "leave", "disaster", "other"] as const;
export type SupportReasonType = (typeof SUPPORT_REASON_TYPES)[number];
export const MAX_TEXT = 500;
export const MAX_ORDER_NO = 50;
export const MAX_ASSIGN_STORES = 200;

function body(v: unknown): Record<string, unknown> {
  if (!isObj(v)) throw bad("資料格式不正確");
  return v;
}
function uuid(v: unknown, label: string): string {
  if (!isUuid(v)) throw bad(`${label}格式不正確`);
  return v;
}
const optionalUserId = (v: unknown) => (v === undefined || v === null || v === "" ? null : uuid(v, "人員編號"));
function date(v: unknown, label: string): string {
  if (!isDate(v)) throw bad(`${label}格式不正確（YYYY-MM-DD）`);
  return v;
}
function int(v: unknown, label: string, min: number, max: number): number {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw bad(`${label}必須是 ${min}～${max} 的整數`);
  return v as number;
}
function bool(v: unknown, label: string): boolean {
  if (typeof v !== "boolean") throw bad(`${label}必須是是或否`);
  return v;
}
/** 選填文字：去頭尾空白，空字串視為 null。 */
function text(v: unknown, label: string, max = MAX_TEXT): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw bad(`${label}格式不正確`);
  const t = v.trim();
  if (t.length > max) throw bad(`${label}最多 ${max} 字`);
  return t || null;
}
function requiredText(v: unknown, label: string, max = MAX_TEXT): string {
  const t = text(v, label, max);
  if (!t) throw bad(`請填寫${label}`);
  return t;
}
export function parseVersion(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) < 1) throw bad("缺少資料版本，請重新整理後再試");
  return v as number;
}
/** 新增時傳 null（或不傳），修改時傳目前版本。 */
const nullableVersion = (v: unknown) => (v === undefined || v === null ? null : parseVersion(v));

export function parseMonth(v: unknown): string {
  if (!isMonth(v)) throw bad("月份格式不正確（YYYY-MM）");
  return v;
}
export function parseCandidateQuery(v: unknown): string {
  return text(v, "搜尋文字", 50) ?? "";
}

export function parseMemberBody(v: unknown) {
  const b = body(v);
  const startedOn = date(b.startedOn, "起始日");
  const endedOn = b.endedOn === undefined || b.endedOn === null || b.endedOn === "" ? null : date(b.endedOn, "結束日");
  if (endedOn && endedOn < startedOn) throw bad("結束日不可早於起始日");
  return { userId: uuid(b.userId, "人員編號"), isActive: bool(b.isActive, "啟用狀態"), startedOn, endedOn, version: nullableVersion(b.version) };
}

export function parseAssignmentsBody(v: unknown) {
  const b = body(v);
  if (!Array.isArray(b.storeIds)) throw bad("缺少門市清單");
  if (b.storeIds.length > MAX_ASSIGN_STORES) throw bad(`一次最多指派 ${MAX_ASSIGN_STORES} 間門市`);
  const storeIds = b.storeIds.map((s) => uuid(s, "門市編號"));
  if (new Set(storeIds).size !== storeIds.length) throw bad("門市清單不可重複");
  return { userId: uuid(b.userId, "人員編號"), storeIds, effectiveFrom: date(b.effectiveFrom, "生效日"), confirm: b.confirm === true };
}

export function parseTargetBody(v: unknown) {
  const b = body(v);
  return {
    month: parseMonth(b.month),
    outingDaysPerWeek: int(b.outingDaysPerWeek, "每週出盤日", 0, 7),
    storesPerDay: int(b.storesPerDay, "每日門市數", 1, 10),
    minItems: int(b.minItems, "單場最少項數", 0, 100000),
    ...dailyItems(b),
    closeWorkdays: int(b.closeWorkdays, "結案工作天", 1, 60),
    version: nullableVersion(b.version),
  };
}

function dailyItems(b: Record<string, unknown>) {
  const dailyMinItems = int(b.dailyMinItems, "每日最低項數", 0, 100000);
  const dailyGoalItems = int(b.dailyGoalItems, "每日目標項數", 0, 100000);
  if (dailyGoalItems < dailyMinItems) throw bad("每日目標項數不可低於最低項數");
  return { dailyMinItems, dailyGoalItems };
}

export function parseScopeBody(v: unknown) {
  const b = body(v);
  return { inScope: bool(b.inScope, "是否列入輪盤"), note: text(b.note, "備註"), version: nullableVersion(b.version) };
}

export function parseRestartBody(v: unknown) {
  const b = body(v);
  return { cycleId: b.cycleId === undefined || b.cycleId === null ? null : uuid(b.cycleId, "輪次編號"), note: text(b.note, "備註") };
}

export function parseImportVoidBody(v: unknown) {
  const b = body(v);
  return { version: parseVersion(b.version), reason: requiredText(b.reason, "作廢原因") };
}

export function parseMilestoneBody(v: unknown) {
  const b = body(v);
  const pct = (x: unknown, label: string) => {
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 100) throw bad(`${label}必須是 0～100 的數字`);
    return x;
  };
  const minPct = pct(b.minPct, "最低標準");
  const goalPct = pct(b.goalPct, "目標");
  if (goalPct < minPct) throw bad("目標不可低於最低標準");
  return { month: parseMonth(b.month), minPct, goalPct, version: nullableVersion(b.version) };
}

/** 儲位代碼：'' ＝未設儲位。 */
export function parseLocationKey(v: unknown): string {
  if (typeof v !== "string" || v.length > 20) throw bad("儲位代碼不正確");
  return v;
}

export function parseSlotsBody(v: unknown) {
  const b = body(v);
  if (!Array.isArray(b.keys) || b.keys.length > 2000) throw bad("儲位清單不正確");
  return { keys: Array.from(new Set(b.keys.map(parseLocationKey))), version: parseVersion(b.version) };
}

/** 匯入確認時 multipart 附帶的欄位；時間是台北時間的 YYYY-MM-DDTHH:mm（可帶時區）。 */
export function parseImportFields(v: Record<string, unknown>) {
  const sha256 = typeof v.sha256 === "string" && /^[0-9a-f]{64}$/.test(v.sha256) ? v.sha256 : null;
  if (!sha256) throw bad("缺少預覽資訊，請重新預覽");
  const at = (x: unknown, label: string) => {
    const t = timestamp(x, label);
    if (!t) throw bad(`請填寫${label}`);
    return /(Z|[+-]\d{2}:?\d{2})$/i.test(t) ? t : `${t}+08:00`;
  };
  const startedAt = at(v.startedAt, "開始時間");
  const endedAt = at(v.endedAt, "結束時間");
  if (Date.parse(endedAt) < Date.parse(startedAt)) throw bad("結束時間不可早於開始時間");
  return { sha256, version: parseVersion(Number(v.version)), startedAt, endedAt };
}

export function parseSupportCreateBody(v: unknown) {
  const b = body(v);
  if (b.fraction !== 0.5 && b.fraction !== 1) throw bad("支援天數只能是半天或全天");
  if (!SUPPORT_REASON_TYPES.includes(b.reasonType as SupportReasonType)) throw bad("請選擇支援事由");
  return {
    day: date(b.day, "支援日期"),
    fraction: b.fraction as 0.5 | 1,
    reasonType: b.reasonType as SupportReasonType,
    note: text(b.note, "說明"),
    userId: optionalUserId(b.userId),
  };
}

export function parseSupportActionBody(v: unknown) {
  const b = body(v);
  if (b.action !== "approve" && b.action !== "reject" && b.action !== "cancel") throw bad("不支援的操作");
  return { action: b.action as "approve" | "reject" | "cancel", note: text(b.note, "說明"), version: parseVersion(b.version) };
}

export function parseSessionCreateBody(v: unknown) {
  const b = body(v);
  return { storeId: uuid(b.storeId, "門市編號"), planDate: date(b.planDate, "盤點日期"), userId: optionalUserId(b.userId), note: text(b.note, "備註") };
}

function timestamp(v: unknown, label: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) || !isDate(v.slice(0, 10)) || Number.isNaN(Date.parse(v))) {
    throw bad(`${label}格式不正確`);
  }
  return v;
}

export type SessionAction =
  | { action: "move"; version: number; planDate: string; reason: string | null }
  | { action: "cancel"; version: number; reason: string | null }
  | {
      action: "result";
      version: number;
      orderNo: string;
      totalItems: number;
      validItems: number;
      isClosing: boolean | null;
      startedAt: string | null;
      endedAt: string | null;
      note: string | null;
      reason: string | null;
    }
  | { action: "closing"; version: number; isClosing: boolean; reason: string | null };

/** PATCH /sessions/:id。原因是否必填要看原場次日期與登錄時間，由資料庫判斷。 */
export function parseSessionActionBody(v: unknown): SessionAction {
  const b = body(v);
  const version = parseVersion(b.version);
  const reason = text(b.reason, "原因");
  switch (b.action) {
    case "move":
      return { action: "move", version, planDate: date(b.planDate, "新的盤點日期"), reason };
    case "cancel":
      return { action: "cancel", version, reason };
    case "result": {
      const orderNo = requiredText(b.orderNo, "盤點單號", MAX_ORDER_NO);
      const totalItems = int(b.totalItems, "總項數", 0, 1000000);
      const validItems = int(b.validItems, "有效項數", 0, 1000000);
      if (validItems > totalItems) throw bad("有效項數不可大於總項數");
      const startedAt = timestamp(b.startedAt, "開始時間");
      const endedAt = timestamp(b.endedAt, "結束時間");
      if (startedAt && endedAt && Date.parse(endedAt) < Date.parse(startedAt)) throw bad("結束時間不可早於開始時間");
      const isClosing = b.isClosing === undefined || b.isClosing === null ? null : bool(b.isClosing, "收尾場");
      return { action: "result", version, orderNo, totalItems, validItems, isClosing, startedAt, endedAt, note: text(b.note, "備註"), reason };
    }
    case "closing":
      return { action: "closing", version, isClosing: bool(b.isClosing, "收尾場"), reason };
    default:
      throw bad("不支援的操作");
  }
}

export function parseDayNoteBody(v: unknown) {
  const b = body(v);
  return { day: date(b.day, "日期"), reason: requiredText(b.reason, "原因"), version: nullableVersion(b.version), userId: optionalUserId(b.userId) };
}

const DB_ERRORS: Record<string, [number, string]> = {
  forbidden: [403, "您沒有權限執行這個操作"],
  not_found: [404, "找不到這筆資料，請重新整理"],
  version_conflict: [409, "資料已被其他人更新，請重新整理後再試"],
  duplicate: [409, "資料重複，請重新整理確認"],
  invalid: [400, "資料內容不正確"],
};
/** 資料庫函式的例外訊息「代碼|中文訊息」→ HTTP 錯誤；沒有中文訊息時用預設句子，認不得的回 503。 */
export function rpcError(message: string | undefined): RotationHttpError {
  const raw = String(message ?? "");
  const m = raw.match(/(forbidden|not_found|version_conflict|duplicate|invalid)(?:\|([^\n]*))?\s*$/m);
  if (m) {
    const [status, fallback] = DB_ERRORS[m[1]];
    return new RotationHttpError(status, m[2]?.trim() || fallback);
  }
  // 沒被函式攔下、直接由唯一性約束擋掉的並行寫入
  if (/duplicate key value|violates exclusion constraint/i.test(raw)) return new RotationHttpError(409, DB_ERRORS.duplicate[1]);
  return new RotationHttpError(503, "輪盤功能暫時無法使用，請稍後重試");
}
