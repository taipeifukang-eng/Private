/** 月曆工具：不依賴 Node API。 */
export function calendarDays(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 四捨五入到 0.5 */
export function roundHalf(x: number): number {
  return Math.round(x * 2) / 2;
}
