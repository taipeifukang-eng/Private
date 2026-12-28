/**
 * 補登過去的人員異動時，判斷可不可以改員工主檔（與資料庫補丁 180 的觸發器同一套規則）。
 *
 * 狀態類異動（入職、調店、留停、復職、離職）若同員編「已存在」日期更晚的狀態類異動，就是補登過去的紀錄，
 * 只留歷史，主檔狀態以最新一筆為準。同日不算較晚；同一批次的紀錄彼此不算（呼叫端要在寫入前查既有紀錄）。
 * 補登離職、留停、復職時，只看已到期（<= 台北今天）的較晚異動；補登入職時，未來日期也算較晚。
 */

export const STATUS_MOVEMENT_TYPES = [
  'onboarding',
  'store_transfer',
  'leave_without_pay',
  'return_to_work',
  'resignation',
] as const;

export interface StatusMovement {
  employee_code: string;
  movement_type: string;
  movement_date: string;
}

export function taipeiToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const codeOf = (value: string) => String(value || '').trim().toUpperCase();

/** 既有紀錄中已有較晚的狀態類異動 → 不可用這筆改主檔的在職狀態、最後異動、到職日、姓名與藥師身分。 */
export function isSupersededMovement(
  movement: StatusMovement,
  existing: StatusMovement[],
  today: string = taipeiToday(),
): boolean {
  const countsFuture = movement.movement_type === 'onboarding' || movement.movement_type === 'store_transfer';
  return existing.some((row) =>
    codeOf(row.employee_code) === codeOf(movement.employee_code) &&
    (STATUS_MOVEMENT_TYPES as readonly string[]).includes(row.movement_type) &&
    row.movement_date > movement.movement_date &&
    (countsFuture || row.movement_date <= today)
  );
}
