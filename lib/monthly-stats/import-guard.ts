// 門市統計匯入防呆：純函式，無任何 I/O，前端（舊版視窗、新工作台）與匯入 API 共用。
// 規格：docs/vue-workspace/parity-plan/store-stats-import-guard-spec.md。

export const SAME_AS_PREVIOUS_CODE = 'SAME_AS_PREVIOUS';
export const SAME_AS_PREVIOUS_MIN_STORES = 3;

export const monthLabel = (ym: string) => `${Number(ym.slice(0, 4)) - 1911} 年 ${Number(ym.slice(5, 7))} 月（${ym}）`;

/** 檔名開頭的「民國年.月」（例：115.11月匯入業務營業資訊.xlsx）→ 'YYYY-MM'；解析不到回 null。 */
export function parseFileMonth(fileName: unknown): string | null {
  const match = /^(\d{2,3})\.(\d{1,2})月/.exec(String(fileName ?? ''));
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return `${Number(match[1]) + 1911}-${String(month).padStart(2, '0')}`;
}

export const taipeiMonthOf = (now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);

/** 以台北時間判斷：次月 1 號起，該月才算結束。 */
export const isMonthEnded = (ym: string, now: Date) => ym < taipeiMonthOf(now);

export function previousMonth(ym: string): string {
  const year = Number(ym.slice(0, 4)), month = Number(ym.slice(5, 7));
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

export type FileMonthCheck = { fileMonth: string | null; message: string | null };

/** 檔名月份與月份是否結束；message 為 null 表示通過。兩者都完全擋住，沒有略過的參數。 */
export function checkImportMonth(fileName: unknown, targetMonth: string, now: Date): FileMonthCheck {
  const fileMonth = parseFileMonth(fileName);
  const target = /^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth) ? monthLabel(targetMonth) : targetMonth;
  if (!fileMonth) {
    return { fileMonth, message: `檔名「${String(fileName ?? '')}」看不出月份，整批未匯入。檔名開頭須為「民國年.月」，例如「115.11月匯入業務營業資訊.xlsx」；您選的匯入月份是 ${target}。` };
  }
  if (fileMonth !== targetMonth) {
    return { fileMonth, message: `檔名月份是 ${monthLabel(fileMonth)}，您選的匯入月份是 ${target}，兩者不同，整批未匯入。` };
  }
  if (!isMonthEnded(targetMonth, now)) {
    return { fileMonth, message: `${target}尚未結束，次月 1 號起才可匯入，整批未匯入。` };
  }
  return { fileMonth, message: null };
}

export type StatsFigure = { storeCode: string; storeName: string; gross: number; customers: number };
export type PreviousFigure = { gross: number; customers: number };
export type SameAsPrevious = { comparable: number; same: StatsFigure[]; needsConfirm: boolean };

/**
 * 與上個月比對。可比對＝檔案內毛利非 0 且上月有資料（上月毛利非 0）的門市；
 * 毛利與總來客數皆相同者達 3 家以上且達可比對門市一半以上，需使用者確認。
 */
export function compareWithPrevious(rows: StatsFigure[], previous: Map<string, PreviousFigure>): SameAsPrevious {
  let comparable = 0;
  const same: StatsFigure[] = [];
  for (const row of rows) {
    const before = previous.get(row.storeCode);
    if (!row.gross || !before || !before.gross) continue;
    comparable++;
    // 金額以分為單位比較，避免浮點誤差。
    if (Math.round(row.gross * 100) === Math.round(before.gross * 100) && row.customers === before.customers) same.push(row);
  }
  return { comparable, same, needsConfirm: same.length >= SAME_AS_PREVIOUS_MIN_STORES && same.length * 2 >= comparable };
}
