// 員工購物「離職前員購」的比對規則（純函式，API 與單元測試共用）。
// 1. 一筆離職＝一列；離職日當天算離職前。復職（到職／復職異動）前重複登錄的離職只取最後一筆。
// 2. 金額只認員工編號；只有姓名相同的購買列為「待確認」，不計入金額。
// 3. 親屬卡（卡號去掉 FP 等於員編）另外列，不計入本人金額；離職後親屬也不能再使用。
// 4. 期間不跨到上一段任職，也不跨過復職日。

import { cardKind, familyBase } from '@/lib/purchase-card';

export const LEAVERS_PERMISSION = 'employee_purchase.leavers';
export const LEAVER_WINDOWS = ['1', '3', '6', 'all'] as const;
export type LeaverWindow = (typeof LEAVER_WINDOWS)[number];
export const REHIRE_TYPES = ['onboarding', 'return_to_work'];

export interface LeaverMovement {
  id: string;
  employee_code: string;
  employee_name: string | null;
  store_id: string | null;
  movement_type: string;
  movement_date: string;
  created_at?: string | null;
}
export interface LeaverSale {
  id: string;
  year_month: string;
  sale_date: string | null;
  total_amount: number | string | null;
  gross_profit?: number | string | null;
  employee_code: string | null;
  employee_name: string | null;
  member_code: string | null;
  member_name: string | null;
  match_status: string | null;
}
export interface LeaverStint {
  id: string;
  code: string;
  name: string;
  storeId: string | null;
  resignedOn: string;
  /** 上一次離職日（不含），沒有就是空字串。 */
  previousEnd: string;
  /** 離職後再到職／復職的日期。 */
  returnedOn: string | null;
}
export type LeaverBucket = 'before' | 'after' | 'pending' | 'family_before' | 'family_after';

export const leaverCode = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '');
export const leaverName = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** 往前 n 個月的同一天；該月沒有那天就取月底。 */
export function monthsBefore(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

export function buildStints(movements: LeaverMovement[], from: string, to: string): LeaverStint[] {
  const byCode = new Map<string, LeaverMovement[]>();
  for (const m of movements) {
    const code = leaverCode(m.employee_code);
    if (!code || (m.movement_type !== 'resignation' && !REHIRE_TYPES.includes(m.movement_type))) continue;
    byCode.set(code, [...(byCode.get(code) || []), m]);
  }
  const out: LeaverStint[] = [];
  for (const [code, list] of Array.from(byCode)) {
    // 同一天同時有離職與到職時，先離職再到職。
    const order = (m: LeaverMovement) => `${m.movement_date}|${m.movement_type === 'resignation' ? 0 : 1}|${m.created_at || ''}`;
    list.sort((a, b) => order(a).localeCompare(order(b)));
    let previousEnd = '';
    for (let i = 0; i < list.length; i += 1) {
      const m = list[i];
      if (m.movement_type !== 'resignation' || list[i + 1]?.movement_type === 'resignation') continue;
      const month = m.movement_date.slice(0, 7);
      if (month >= from && month <= to)
        out.push({ id: m.id, code, name: m.employee_name || '', storeId: m.store_id, resignedOn: m.movement_date, previousEnd, returnedOn: list[i + 1]?.movement_date || null });
      previousEnd = m.movement_date;
    }
  }
  return out;
}

/** 這筆購買對這段離職算哪一類；不相關回 null。 */
export function classifySale(sale: LeaverSale, stint: LeaverStint, window: LeaverWindow): LeaverBucket | null {
  const kind = cardKind(sale.member_code);
  if (kind === 'relation') return null;
  const date = sale.sale_date;
  if (!date || date <= stint.previousEnd) return null;
  const after = date > stint.resignedOn;
  if (after && stint.returnedOn && date >= stint.returnedOn) return null;
  if (!after && window !== 'all' && date < monthsBefore(stint.resignedOn, Number(window))) return null;

  // 親屬卡另外列，不計入本人金額；離職後親屬也不能再用，所以分離職前後。
  if (kind === 'family') return familyBase(sale.member_code) === stint.code ? (after ? 'family_after' : 'family_before') : null;

  const assigned = leaverCode(sale.employee_code);
  const byCode = leaverCode(sale.member_code) === stint.code || (assigned === stint.code && sale.match_status === 'employee_code');
  if (byCode) return after ? 'after' : 'before';
  // 已用員編比對到別人的不算同名。
  const byName = assigned ? assigned === stint.code : !!stint.name && leaverName(sale.member_name) === leaverName(stint.name);
  return byName ? 'pending' : null;
}

export type LeaverTotals = Record<`${LeaverBucket}_count` | `${LeaverBucket}_amount` | `${LeaverBucket}_profit`, number>;
const emptyTotals = (): LeaverTotals => ({
  before_count: 0, before_amount: 0, before_profit: 0, after_count: 0, after_amount: 0, after_profit: 0, pending_count: 0, pending_amount: 0, pending_profit: 0,
  family_before_count: 0, family_before_amount: 0, family_before_profit: 0, family_after_count: 0, family_after_amount: 0, family_after_profit: 0,
});

export function summarizeStint(stint: LeaverStint, sales: LeaverSale[], window: LeaverWindow): LeaverTotals {
  const t = emptyTotals();
  for (const s of sales) {
    const bucket = classifySale(s, stint, window);
    if (!bucket) continue;
    t[`${bucket}_count`] += 1;
    t[`${bucket}_amount`] += num(s.total_amount);
    t[`${bucket}_profit`] += num(s.gross_profit);
  }
  return t;
}

export type LeaverDetailSale = LeaverSale & { product_code: string | null; product_name: string | null; quantity: number | string | null; store_label: string };

export function detailStint(stint: LeaverStint, sales: LeaverDetailSale[], window: LeaverWindow) {
  const months = new Map<string, LeaverTotals & { month: string }>();
  const items = new Map<string, { bucket: LeaverBucket; store: string; product_code: string; product_name: string; count: number; quantity: number; profit: number; amount: number }>();
  for (const s of sales) {
    const bucket = classifySale(s, stint, window);
    if (!bucket) continue;
    const month = String(s.sale_date).slice(0, 7);
    const m = months.get(month) || { month, ...emptyTotals() };
    m[`${bucket}_count`] += 1;
    m[`${bucket}_amount`] += num(s.total_amount);
    m[`${bucket}_profit`] += num(s.gross_profit);
    months.set(month, m);
    const key = JSON.stringify([bucket, s.store_label, s.product_code, s.product_name]);
    const item = items.get(key) || { bucket, store: s.store_label, product_code: s.product_code || '', product_name: s.product_name || '', count: 0, quantity: 0, profit: 0, amount: 0 };
    item.count += 1;
    item.quantity += num(s.quantity);
    item.profit += num(s.gross_profit);
    item.amount += num(s.total_amount);
    items.set(key, item);
  }
  const rank: LeaverBucket[] = ['before', 'after', 'family_before', 'family_after', 'pending'];
  return {
    months: Array.from(months.values()).sort((a, b) => a.month.localeCompare(b.month)),
    items: Array.from(items.values()).sort((a, b) => rank.indexOf(a.bucket) - rank.indexOf(b.bucket) || b.amount - a.amount),
  };
}

/** 起訖之間（含）的所有月份。 */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  while (out.length < 600) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > to) break;
    out.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}
