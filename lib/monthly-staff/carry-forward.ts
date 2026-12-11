// 每月初始化「從上個月複製名單」時，狀態與非整月欄位怎麼帶到新月份。
// 注意：營運實作在 SQL（workspace_roster_init_month）；本檔是 TS 對照版，供單元測試鎖住規則，兩邊必須一致。
//
// 規則（規格 monthly-status-rules-spec.md 第 2 節）：
// - 擔任雙店長（dual_store_manager）連同原因（店長-雙／代理店長-雙）沿用，直到取消雙店長；上月沒原因時依是否代理店長補。
// - 其餘一律改回整月在職（full_month）：到職、調入、留停復職、升職只代表「那個月發生的事」，
//   區塊 3 的非整月、支援卡班、跨店支援也不沿用；沿用成 full_month 的列一律清掉原因、天數、說明。
// - 跨店支援（X2）：次月只在主店（上月上班天數較多的那家）建一列 full_month，支援店不列；天數相同兩店都保留並提醒總部確認。

export const ONE_TIME_MONTHLY_STATUSES = ['new_hire', 'transferred_in', 'leave_return', 'promoted'] as const;

export const DUAL_REASON_MANAGER = '店長-雙';
export const DUAL_REASON_ACTING = '代理店長-雙';

export type CarryForwardSource = {
  monthly_status: string | null;
  calculated_block?: number | null;
  partial_month_reason?: string | null;
  partial_month_days?: number | null;
  partial_month_notes?: string | null;
  is_acting_manager?: boolean | null;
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
  if (prev.monthly_status === 'dual_store_manager') {
    const reason = String(prev.partial_month_reason ?? '').trim();
    return {
      monthly_status: 'dual_store_manager',
      partial_month_reason: reason || (prev.is_acting_manager ? DUAL_REASON_ACTING : DUAL_REASON_MANAGER),
      partial_month_days: null,
      partial_month_notes: null,
    };
  }
  return { monthly_status: 'full_month', partial_month_reason: null, partial_month_days: null, partial_month_notes: null };
}

export type CrossStoreRow = { store_id: string; work_days?: number | string | null };

export type CrossStoreCarry = {
  /** 次月要建列的門市。 */
  keepStoreIds: string[];
  /** 天數相同、兩店都保留時為 true，要寫提醒請總部確認。 */
  needsHqReview: boolean;
};

/** X2：同一人上月的跨店支援列（兩家店各一列）→ 次月要沿用到哪幾家。只有一列時照常保留。 */
export function crossStoreCarryStores(rows: readonly CrossStoreRow[]): CrossStoreCarry {
  if (rows.length <= 1) return { keepStoreIds: rows.map((r) => r.store_id), needsHqReview: false };
  const days = rows.map((r) => ({ id: r.store_id, d: Number(r.work_days) || 0 }));
  const max = Math.max(...days.map((x) => x.d));
  const top = days.filter((x) => x.d === max);
  if (top.length === 1) return { keepStoreIds: [top[0].id], needsHqReview: false };
  return { keepStoreIds: top.map((x) => x.id), needsHqReview: true };
}
