// 每月初始化「從上個月複製名單」時，狀態與非整月欄位怎麼帶到新月份。
// 到職、調入、留停復職、升職只代表「那個月發生的事」，帶到下個月一律改成整月在職，
// 並清掉抄來的非整月原因／天數／說明（例如兼職到職月的「入職」）。
// 2026-12-11 修正：舊版只在區塊 3（月中異動、天數不滿）才重設，兼職（區塊 5／6）的「到職」因此一路被抄到後面月份。

export const ONE_TIME_MONTHLY_STATUSES = ['new_hire', 'transferred_in', 'leave_return', 'promoted'] as const;

export type CarryForwardSource = {
  monthly_status: string | null;
  calculated_block?: number | null;
  partial_month_reason?: string | null;
  partial_month_days?: number | null;
  partial_month_notes?: string | null;
};

export type CarryForwardResult = {
  monthly_status: string;
  partial_month_reason: string | null;
  partial_month_days: number | null;
  partial_month_notes: string | null;
};

export function isOneTimeMonthlyStatus(status: string | null | undefined): boolean {
  return (ONE_TIME_MONTHLY_STATUSES as readonly string[]).includes(String(status ?? ''));
}

export function carryForwardMonthlyStatus(prev: CarryForwardSource): CarryForwardResult {
  const reset = prev.calculated_block === 3 || isOneTimeMonthlyStatus(prev.monthly_status);
  return {
    monthly_status: reset || !prev.monthly_status ? 'full_month' : prev.monthly_status,
    partial_month_reason: reset ? null : prev.partial_month_reason ?? null,
    partial_month_days: reset ? null : prev.partial_month_days ?? null,
    partial_month_notes: reset ? null : prev.partial_month_notes ?? null,
  };
}
