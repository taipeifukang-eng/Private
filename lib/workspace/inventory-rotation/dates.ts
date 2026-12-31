// 盤點輪盤的台北日期工具。除了 taipeiToday 的預設值外不讀系統時間。
import { addDays, isWorkday, type WorkCalendar } from "../general-affairs/workdays-rules";

export { addDays };

const TAIPEI = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" });

/** 台北時間的今天（YYYY-MM-DD）。 */
export function taipeiToday(now: Date = new Date()): string {
  return TAIPEI.format(now);
}

/** 是否為真的存在的日期（2027-02-30 回 false）。 */
export function isDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}
export function isMonth(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}
export const monthOf = (day: string) => day.slice(0, 7);
export const monthStart = (month: string) => `${month}-01`;
export function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
/** 該月每一天。 */
export function monthDays(month: string): string[] {
  const count = Number(monthEnd(month).slice(8));
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}
/** 該月的工作天清單（年曆未發布的年度只扣週六日）。 */
export function monthWorkdays(calendar: WorkCalendar, month: string): string[] {
  return monthDays(month).filter((d) => isWorkday(calendar, d));
}
