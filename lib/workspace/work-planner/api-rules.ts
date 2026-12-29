// 工作安排 API 的錯誤代碼與寫入內容檢查（型別與長度）。身分與業務規則由資料庫函式檢查。
import { errorText, inDateRange } from "./rules";

export class PlannerError extends Error {
  status: number;
  constructor(public code: string) {
    super(errorText(code));
    this.status = code === "conflict" ? 409 : code === "not_found" ? 404 : code === "forbidden" ? 403 : 400;
  }
}
function need(ok: boolean, code = "invalid_input"): asserts ok {
  if (!ok) throw new PlannerError(code);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
// 字數以字元（code point）計，與資料庫 char_length 一致。
const length = (s: string) => Array.from(s).length;
function text(v: unknown, min: number, max: number, code: string): string {
  need(typeof v === "string", code);
  const s = v.trim();
  need(length(s) >= min && length(s) <= max, code);
  return s;
}
function date(v: unknown): string | null {
  if (v === null || v === "") return null;
  need(typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v), "invalid_dates");
  const ms = Date.parse(`${v}T00:00:00Z`);
  need(!Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === v && inDateRange(v), "invalid_dates");
  return v;
}
function checks(v: unknown) {
  need(Array.isArray(v) && v.length <= 30, "invalid_checks");
  return v.map((c) => {
    need(isObject(c) && typeof c.done === "boolean", "invalid_checks");
    return { t: text(c.t, 1, 100, "invalid_checks"), done: c.done as boolean };
  });
}

// 前端欄位（camelCase）→ 資料庫函式欄位
const TASK_FIELDS: Record<string, [string, (v: unknown) => unknown]> = {
  title: ["title", (v) => text(v, 1, 60, "invalid_title")],
  projectId: ["project_id", (v) => (v === null || v === "" ? null : (need(isId(v), "invalid_project"), v))],
  ownerId: ["owner_id", (v) => (need(isId(v), "invalid_owner"), v)],
  startDate: ["start_date", date],
  dueDate: ["due_date", date],
  description: ["description", (v) => text(v, 0, 2000, "invalid_input")],
  checks: ["checks", checks],
  isPrivate: ["is_private", (v) => (need(typeof v === "boolean"), v)],
};
/** 只轉換有出現的鍵；不認得的鍵視為格式錯誤。 */
function taskFields(input: unknown): Record<string, any> {
  need(isObject(input));
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(input)) {
    need(Object.prototype.hasOwnProperty.call(TASK_FIELDS, key));
    if (value === undefined) continue;
    const [column, parse] = TASK_FIELDS[key];
    out[column] = parse(value);
  }
  const { start_date, due_date } = out;
  need(!(start_date && due_date && start_date > due_date), "invalid_dates");
  return out;
}

export function parseCircleId(v: unknown): string {
  need(isId(v), "not_found");
  return v;
}
export function parseCreate(body: unknown, me: string) {
  need(isObject(body) && Array.isArray(body.tasks) && body.tasks.length >= 1 && body.tasks.length <= 20);
  const tasks = body.tasks.map((t: unknown) => {
    const row = taskFields(t);
    need(!!row.title, "invalid_title");
    need(!(row.start_date && !row.due_date), "invalid_dates");
    return { owner_id: me, project_id: null, start_date: null, due_date: null, description: "", checks: [], is_private: false, ...row };
  });
  return { circleId: parseCircleId(body.circleId), tasks };
}
export function parseVersion(body: unknown): number {
  need(isObject(body) && Number.isInteger(body.version) && body.version > 0);
  return body.version;
}
/** 原因：可省略；有給就要是 500 字以內的文字，空白視為沒填。 */
export function parseReason(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  return text(v, 0, 500, "invalid_input") || null;
}
export function parseUpdate(body: unknown) {
  const version = parseVersion(body);
  const b = body as Record<string, unknown>;
  return { version, patch: taskFields(b.patch), reason: parseReason(b.reason) };
}
export function parseStatus(body: unknown) {
  const version = parseVersion(body);
  const b = body as Record<string, unknown>;
  need(typeof b.status === "string" && ["todo", "doing", "done", "blocked"].includes(b.status), "invalid_status");
  return { version, status: b.status as string, reason: parseReason(b.reason) };
}
export function parseReturn(body: unknown) {
  const version = parseVersion(body);
  const reason = parseReason((body as Record<string, unknown>).reason);
  need(!!reason, "reason_required");
  return { version, reason };
}
export function parseName(body: unknown, max: 30 | 60): string {
  need(isObject(body), "invalid_name");
  return text(body.name, 1, max, "invalid_name");
}
export function parseProjectPatch(body: unknown): { name: string } | { archived: boolean } {
  need(isObject(body) && ("name" in body) !== ("archived" in body));
  if ("name" in body) return { name: parseName(body, 60) };
  need(typeof body.archived === "boolean");
  return { archived: body.archived };
}
export function parseMember(body: unknown): string {
  need(isObject(body) && isId(body.userId));
  return body.userId;
}
export function parseSuccessor(body: unknown): string | null {
  need(isObject(body));
  if (body.successorId === undefined || body.successorId === null || body.successorId === "") return null;
  need(isId(body.successorId), "invalid_successor");
  return body.successorId;
}
export function parseSort(body: unknown): string[] {
  need(isObject(body) && Array.isArray(body.userIds) && body.userIds.length <= 200 && body.userIds.every(isId));
  return body.userIds as string[];
}
