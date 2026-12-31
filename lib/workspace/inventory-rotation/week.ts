// 盤點輪盤的週：週一到週日。
import { addDays, monthEnd, monthStart } from "./dates";
import type { WeekRange } from "./types";

export function weekStart(day: string): string {
  return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}
export const weekEnd = (day: string) => addDays(weekStart(day), 6);
export const weekDays = (start: string) => Array.from({ length: 7 }, (_, i) => addDays(start, i));
/** 該月涵蓋的每一週（頭尾兩週可能跨到鄰月）。 */
export function monthWeeks(month: string): WeekRange[] {
  const out: WeekRange[] = [];
  const last = monthEnd(month);
  for (let start = weekStart(monthStart(month)); start <= last; start = addDays(start, 7)) out.push({ start, end: addDays(start, 6) });
  return out;
}
