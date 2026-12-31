/** 月份與日期運算：月份用整數（年×12＋月），不用 Date 的時區推算。 */
export function ymIndex(month: string): number {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}
export function ymFromIndex(index: number): string {
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}
export function addMonths(month: string, n: number): string {
  return ymFromIndex(ymIndex(month) + n);
}
export function monthOf(date: string): string {
  return date.slice(0, 7);
}
export function firstDay(month: string): string {
  return `${month}-01`;
}
export function lastDay(month: string): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return `${month}-${[31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]}`;
}
/** 台灣今天（UTC+8，無日光節約）。 */
export function taiwanToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}
/** 員編 FKF 開頭（不分大小寫、去頭尾空白）是加盟店藥師：不列入匯出，畫面另開分頁（前後端共用）。 */
export function isFranchisePharmacist(code: string | null | undefined): boolean {
  return String(code ?? '').trim().toUpperCase().startsWith('FKF');
}
/** M 月服務，M+1 月 15 日發放。 */
export function payDate(month: string): string {
  return `${addMonths(month, 1)}-15`;
}
/** 不續約／改年限的通知期限：期滿月前一個月的月底。 */
export function noticeDeadline(endMonth: string): string {
  return lastDay(addMonths(endMonth, -1));
}
/** 匯入的預設「已發放到」：今天已過 15 號 → 上個月，否則上上個月。 */
export function defaultImportThrough(today: string): string {
  return addMonths(monthOf(today), Number(today.slice(8, 10)) > 15 ? -1 : -2);
}
