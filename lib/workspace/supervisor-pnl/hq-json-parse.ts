import type { HqJsonStore, HqMonth, Issue, ParsedHqJson } from './types';

/** 台灣時區（UTC+8）日期字串；輸入 ISO UTC，無法解析回傳 null。 */
export function openingDateToTaiwan(iso: unknown): string | null {
  if (typeof iso !== 'string' || !iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** 取 12 個數字的陣列；不是陣列或長度不足回傳 null。缺值補 0。 */
function arr12(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length < 12) return null;
  return Array.from({ length: 12 }, (_, i) => num(v[i]) ?? 0);
}

function issue(code: string, level: Issue['level'], store: string | null, message: string): Issue {
  return { code, level, sheet: null, cell: null, store, month: null, message };
}

/**
 * 解析年度目標設定 JSON（已 JSON.parse 的物件）。
 * 只取 stores[] 的：name、supervisor、monthTargets、(adjusted)MonthRevenueTargets、
 * (adjusted)MonthDays/monthDays、nextYearGrossMargin、nextEventRevenueTarget、openingDate。
 * 不使用 nextProfit 等欄位。
 */
export function parseHqJson(input: unknown): ParsedHqJson {
  const issues: Issue[] = [];
  const out: ParsedHqJson = { exportDate: null, year: null, stores: [], issues };
  if (!input || typeof input !== 'object') {
    issues.push(issue('HQ_JSON_INVALID', 'block', null, '檔案內容不是有效的年度目標設定 JSON'));
    return out;
  }
  const root = input as Record<string, unknown>;
  out.exportDate = typeof root.exportDate === 'string' ? root.exportDate : null;
  const ny = num(root.nextYear);
  out.year = ny != null ? Math.trunc(ny) : null;
  if (out.year == null) issues.push(issue('HQ_JSON_NO_YEAR', 'warn', null, '找不到 nextYear（目標年度）'));

  const stores = root.stores;
  if (!Array.isArray(stores) || stores.length === 0) {
    issues.push(issue('HQ_JSON_NO_STORES', 'block', null, '檔案內沒有 stores 門市資料'));
    return out;
  }
  const seen = new Set<string>();
  for (const raw of stores) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Record<string, unknown>;
    const name = typeof s.name === 'string' ? s.name.trim() : '';
    if (!name) {
      issues.push(issue('HQ_STORE_NO_NAME', 'warn', null, 'stores 內有一筆沒有 name，已略過'));
      continue;
    }
    if (seen.has(name)) {
      issues.push(issue('HQ_STORE_DUPLICATE', 'warn', name, `門市「${name}」在 JSON 內重複，後面那筆已略過`));
      continue;
    }
    const daily = arr12(s.monthTargets);
    const revenue = arr12(s.adjustedMonthRevenueTargets) ?? arr12(s.monthRevenueTargets);
    const days = arr12(s.adjustedMonthDays) ?? arr12(s.monthDays);
    const gm = num(s.nextYearGrossMargin);
    if (!daily || !revenue || !days || gm == null) {
      issues.push(
        issue('HQ_STORE_INCOMPLETE', 'block', name, `門市「${name}」缺少日均毛利、月營業額、營業天數或毛利率，無法匯入`),
      );
      continue;
    }
    seen.add(name);
    const event = arr12(s.nextEventRevenueTarget) ?? new Array<number>(12).fill(0);
    const sup = typeof s.supervisor === 'string' ? s.supervisor.replace(/督導區\s*$/, '').trim() || null : null;
    out.stores.push({
      name,
      supervisor: sup,
      daily,
      revenue,
      days,
      gm,
      event,
      openingDateTW: openingDateToTaiwan(s.openingDate),
    });
  }
  return out;
}

/** 新店判斷：台灣開店年 >= 目標年度 - 2（2027 年度 → 2025 年起，與盤點的 15 家一致）。 */
export function isNewStore(openingDateTW: string | null, year: number): boolean {
  if (!openingDateTW) return false;
  const y = Number(openingDateTW.slice(0, 4));
  return Number.isFinite(y) && y >= year - 2;
}

/** 單店 JSON → 12 個月 HqMonth（索引 0 = 1 月）。 */
export function hqStoreToMonths(store: HqJsonStore, year: number): HqMonth[] {
  const isNew = isNewStore(store.openingDateTW, year);
  return Array.from({ length: 12 }, (_, i) => ({
    daily_gp: store.daily[i],
    revenue_json: store.revenue[i],
    days: store.days[i],
    gross_margin_pct: store.gm,
    event_revenue: store.event[i],
    opening_date: store.openingDateTW,
    is_new: isNew,
  }));
}
