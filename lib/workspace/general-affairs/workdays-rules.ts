// 工作天規則（純函式；與資料庫函式 ga_is_workday／ga_add_workdays／ga_workdays_between／ga_calendar_missing 逐項對照，單元測試與資料庫比對）。
// 規則：週一至週五是工作天；扣除「已發布」年曆匯入的政府假日（national_holiday）與補假（substitute_holiday）；補班日（makeup_workday）算上班（含週六日）。
// 該年度沒有已發布的年曆時，退回只扣週六日，並回傳 calendarMissing 讓畫面提醒總務匯入。
// 日期一律是 YYYY-MM-DD 文字（台北日曆日），內部用 UTC 運算，避免時區位移。

export type CalendarDayType = "national_holiday" | "substitute_holiday" | "makeup_workday";
export type WorkCalendar = {
  /** 已發布年曆的年度。 */
  publishedYears: ReadonlySet<number> | readonly number[];
  /** 日期 -> 類型（已發布匯入內的假日與補班日）。 */
  days: Readonly<Record<string, CalendarDayType>>;
};

export const WORKDAY_LIMIT = 800;
export const CONFIRM_WORKDAYS = 5;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const toUtc = (d: string) => {
  if (!DATE.test(d)) throw new Error(`日期格式錯誤：${d}`);
  const t = Date.parse(`${d}T00:00:00Z`);
  if (Number.isNaN(t)) throw new Error(`日期不存在：${d}`);
  return t;
};
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);
const DAY = 86_400_000;

export function addDays(d: string, n: number): string {
  return fmt(toUtc(d) + n * DAY);
}

const yearsOf = (c: WorkCalendar) => (c.publishedYears instanceof Set ? c.publishedYears : new Set(c.publishedYears as readonly number[]));

/** 該年度是否已有已發布年曆。 */
export function calendarYearReady(cal: WorkCalendar, year: number): boolean {
  return yearsOf(cal).has(year);
}

export function isWorkday(cal: WorkCalendar, d: string): boolean {
  const type = cal.days[d];
  if (type === "makeup_workday") return true;
  if (type === "national_holiday" || type === "substitute_holiday") return false;
  const dow = new Date(toUtc(d)).getUTCDay(); // 0=日 … 6=六
  return dow >= 1 && dow <= 5;
}

/** 從 from 的「次一天」起算，第 n 個工作天（from 當天不算；n 小於等於 0 回 from）。 */
export function addWorkdays(cal: WorkCalendar, from: string, n: number): string {
  if (n <= 0) return from;
  let d = from;
  let c = 0;
  let guard = 0;
  while (c < n && guard < WORKDAY_LIMIT) {
    d = addDays(d, 1);
    guard += 1;
    if (isWorkday(cal, d)) c += 1;
  }
  return d;
}

/** 區間內的工作天數（不含 from、含 to）。 */
export function workdaysBetween(cal: WorkCalendar, from: string, to: string): number {
  if (to <= from) return 0;
  let d = from;
  let c = 0;
  let guard = 0;
  while (d < to && guard < WORKDAY_LIMIT) {
    d = addDays(d, 1);
    guard += 1;
    if (isWorkday(cal, d)) c += 1;
  }
  return c;
}

/** 剩餘工作天：今天（若是工作天）到到期日（含）還有幾個工作天；到期日已過回 0。 */
export function workdaysLeft(cal: WorkCalendar, today: string, due: string): number {
  if (today > due) return 0;
  return workdaysBetween(cal, addDays(today, -1), due);
}

/** 區間跨到的任何一年沒有已發布年曆就回 true。 */
export function calendarMissing(cal: WorkCalendar, from: string, to: string): boolean {
  const a = Number(from.slice(0, 4));
  const b = Number(to.slice(0, 4));
  for (let y = Math.min(a, b); y <= Math.max(a, b); y += 1) if (!calendarYearReady(cal, y)) return true;
  return false;
}

/** 確認到期日：到貨日次一個工作天起算的第 5 個工作天。 */
export function confirmDueOn(cal: WorkCalendar, arrivedOn: string): string {
  return addWorkdays(cal, arrivedOn, CONFIRM_WORKDAYS);
}

/** 可代確認：今天已經超過到期日（第 5 個工作天結束後）。 */
export function proxyDue(today: string, dueOn: string): boolean {
  return today > dueOn;
}
