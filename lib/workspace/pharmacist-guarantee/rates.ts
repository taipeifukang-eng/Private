/** 縣市、金額表版本、起算月與簽約試算。 */
import { addMonths, firstDay, monthOf } from './months';
import type { Approval, Quote, RateRow, RegionRate, StoreRow, TermYears } from './types';

export const HQ_STORE_CODE = '0000';
const COUNTIES = [
  '台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '台中市', '彰化縣', '南投縣', '雲林縣',
  '嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣',
];

export const normalizeCounty = (s: string): string => String(s ?? '').trim().replace(/臺/g, '台');

/** 地址中最先出現的縣市；認不出回 null。 */
export function countyOf(address: string | null | undefined): string | null {
  const text = normalizeCounty(address ?? '');
  let best: string | null = null;
  let at = Infinity;
  for (const c of COUNTIES) {
    const i = text.indexOf(c);
    if (i >= 0 && i < at) {
      best = c;
      at = i;
    }
  }
  return best;
}

/** 生效日 ≤ date 的最新版本。 */
export function rateAt(rates: RateRow[], date: string): RateRow | null {
  let best: RateRow | null = null;
  for (const r of rates) if (r.effective_from <= date && (!best || r.effective_from > best.effective_from)) best = r;
  return best;
}

export function regionAmount(region: RegionRate, termYears: TermYears): number {
  return termYears === 2 ? region.y2 : region.y1;
}

export interface StoreRegion {
  county: string | null;
  region_key: string | null;
  reason: string | null;
}

/** 門市屬於哪一區；總部（0000）算北區。 */
export function regionOfStore(store: StoreRow | null | undefined, rate: RateRow | null): StoreRegion {
  if (!store) return { county: null, region_key: null, reason: '找不到門市資料' };
  if (!rate) return { county: null, region_key: null, reason: '沒有已生效的金額表' };
  if (store.store_code === HQ_STORE_CODE) {
    const north = rate.regions.find((r) => r.key === 'north');
    return north
      ? { county: countyOf(store.address), region_key: north.key, reason: null }
      : { county: null, region_key: null, reason: '金額表沒有北區' };
  }
  const county = countyOf(store.address);
  if (!county) return { county: null, region_key: null, reason: `門市「${store.store_name}」的地址認不出縣市，請先補門市地址` };
  const region = rate.regions.find((r) => r.counties.some((c) => normalizeCounty(c) === county));
  return region
    ? { county, region_key: region.key, reason: null }
    : { county, region_key: null, reason: `${county}不在金額表內，請先在金額表加縣市` };
}

/** 1 號簽約當月起算，其他次月；破例從簽約當月起算。 */
export function startMonthFor(signDate: string, fromSignMonth = false): string {
  const month = monthOf(signDate);
  return fromSignMonth || signDate.slice(8, 10) === '01' ? month : addMonths(month, 1);
}

export function approvalError(a: Partial<Approval> | null | undefined): string | null {
  if (!a?.approver?.trim()) return '請填寫同意經理';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.approved_on ?? '')) return '請填寫同意日期';
  if (!a.reason?.trim()) return '請填寫原因';
  return null;
}

export interface QuoteInput {
  signDate: string;
  termYears: TermYears;
  store: StoreRow | null;
  rates: RateRow[];
  /** 有值代表破例從簽約當月起算 */
  exception?: Partial<Approval> | null;
}

export function quoteContract({ signDate, termYears, store, rates, exception }: QuoteInput): Quote {
  const errors: string[] = [];
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(signDate)) errors.push('請填寫簽約日');
  if (termYears !== 1 && termYears !== 2) errors.push('年限只能是 1 年或 2 年');
  if (exception) {
    const e = approvalError(exception);
    if (e) errors.push(`破例起算：${e}`);
  }
  const rate = errors.length ? null : rateAt(rates, signDate);
  const region = errors.length ? null : regionOfStore(store, rate);
  if (region?.reason) errors.push(region.reason);
  const found = rate?.regions.find((r) => r.key === region?.region_key);
  const start = errors.length ? null : startMonthFor(signDate, !!exception);
  const monthly = found && !errors.length ? regionAmount(found, termYears) : 0;
  return {
    ok: errors.length === 0,
    errors,
    county: region?.county ?? null,
    region_key: region?.region_key ?? null,
    rate_id: errors.length ? null : (rate?.id ?? null),
    start_month: start,
    end_month: start ? addMonths(start, termYears * 12 - 1) : null,
    monthly_amount: monthly,
    total: monthly * termYears * 12,
  };
}

/** 續約金額：生效日落在（上一期起始日, 新一期起始日] 的最新版本，開關開才換新金額。 */
export function renewalAmount(
  rates: RateRow[],
  regionKey: string,
  termYears: TermYears,
  prevStartMonth: string,
  nextStartMonth: string,
  previous: number,
): number {
  const rate = rateAt(rates, firstDay(nextStartMonth));
  if (!rate || rate.effective_from <= firstDay(prevStartMonth) || !rate.renewal_use_new) return previous;
  const region = rate.regions.find((r) => r.key === regionKey);
  return region ? regionAmount(region, termYears) : previous;
}

/** 金額表版本內容檢查；回傳第一個錯誤。 */
export function validateRegions(regions: RegionRate[]): string | null {
  if (!Array.isArray(regions) || !regions.length) return '至少要有一個區';
  const keys = new Set<string>();
  const counties = new Set<string>();
  for (const r of regions) {
    if (!r.key?.trim() || !r.name?.trim()) return '每一區都要有代碼與名稱';
    if (keys.has(r.key)) return `區代碼「${r.key}」重複`;
    keys.add(r.key);
    if (!Array.isArray(r.counties) || !r.counties.length) return `「${r.name}」沒有縣市`;
    for (const c of r.counties) {
      const n = normalizeCounty(c);
      if (!COUNTIES.includes(n)) return `「${c}」不是有效的縣市名稱`;
      if (counties.has(n)) return `${n}重複出現`;
      counties.add(n);
    }
    if (![r.y1, r.y2].every((v) => Number.isInteger(v) && v > 0)) return `「${r.name}」的金額要是正整數`;
  }
  return null;
}
