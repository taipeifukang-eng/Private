// F1 日期補登的純規則（無相依；伺服端、Vue 頁面與單元測試共用）。
// 需求單「實際提出日」與採購單「實際下訂日」：選填，沒填＝今天（台北）；不可晚於今天、不可早於今天 − 60 天。
// 資料庫函式（ga_ws_req_create、ga_ws_po_place_order）是最後把關者，規則與這裡相同；錯誤訊息也逐字相同。

export const BACKDATE_MAX_DAYS = 60;

const pad = (n: number) => String(n).padStart(2, "0");
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 台北日期 YYYY-MM-DD（不受執行環境時區影響）。 */
export function taipeiToday(now: Date | string | number = new Date()): string {
  const t = new Date(now);
  if (Number.isNaN(t.getTime())) throw new Error("日期格式錯誤");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(t);
  const g = (k: string) => parts.find((p) => p.type === k)?.value || "";
  return `${g("year")}-${g("month")}-${g("day")}`;
}

/** 日期字串加減天數（純日曆運算，用 UTC 避免夏令時間與時區影響）。 */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 是真的存在的日期（2026-02-30 不算）。 */
export function isRealDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** 補登日期可選的範圍（含頭尾）：[今天 − 60 天, 今天]（台北）。給日期欄位的 min／max。 */
export function backdateRange(now: Date | string | number = new Date()): { min: string; max: string } {
  const today = taipeiToday(now);
  return { min: addDays(today, -BACKDATE_MAX_DAYS), max: today };
}

type Labels = { name: string };
function validate(v: unknown, now: Date | string | number, l: Labels): string | null {
  const raw = v === undefined || v === null ? "" : String(v).trim();
  if (!raw) return null; // 沒填＝不補登（今天）
  if (!DATE_RE.test(raw)) throw new Error(`${l.name}格式錯誤（YYYY-MM-DD）`);
  if (!isRealDate(raw)) throw new Error(`${l.name}不存在`);
  const { min, max } = backdateRange(now);
  if (raw > max) throw new Error(`${l.name}不可晚於今天`);
  if (raw < min) throw new Error(`${l.name}不可早於 ${BACKDATE_MAX_DAYS} 天前（${min} 以後才可補登）`);
  return raw;
}

/** 需求單實際提出日：空值回 null（＝建單當天）；不合規則丟白話錯誤。 */
export function validateReportedOn(v: unknown, now: Date | string | number = new Date()): string | null {
  return validate(v, now, { name: "實際提出日" });
}
/** 採購單實際下訂日：空值回 null（＝今天）；不合規則丟白話錯誤。不檢查採購單建立日（可先買後登）。 */
export function validateOrderedOn(v: unknown, now: Date | string | number = new Date()): string | null {
  return validate(v, now, { name: "實際下訂日" });
}

/** 一個時間點（ISO）的台北日期 YYYY-MM-DD。 */
export function taipeiDateOf(iso: string | Date | null | undefined): string | null {
  if (!iso) return null;
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? null : taipeiToday(t);
}

/** 是否「補登」：實際日期（YYYY-MM-DD）與事件發生的台北日期不同。沒有實際日期或沒有事件時間都不算補登。 */
export function isBackfilled(dateText: string | null | undefined, eventIso: string | Date | null | undefined): boolean {
  const d = (dateText || "").slice(0, 10);
  const e = taipeiDateOf(eventIso);
  return !!d && !!e && d !== e;
}
