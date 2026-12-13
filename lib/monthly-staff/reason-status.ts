/**
 * 月結「非整月原因」與「本月狀態」對應規則（2026-12-11 使用者定案，規格見
 * docs/vue-workspace/parity-plan/monthly-status-rules-spec.md 第 1 節與 X8）。
 * 純函式：Vue 畫面、API 儲存、送審前檢查、舊版頁面共用同一份，不得各自重寫。
 *
 * 規則摘要：
 * - 天數不滿月：有（對照表內的）原因時，狀態必須等於對應狀態。
 * - 天數滿月：允許 full_month＋原因（原因當註記，例如 1 號調入、月底最後一天離職），也允許對應狀態。
 * - 狀態不是整月在職、原因空白：允許（例如依異動自動產生的到職）。
 * - 跨店支援（2026-12-13 C1～C3）：不論天數，狀態必須是 cross_store_support；不要求異動日期；選了該狀態而原因空白時畫面自動帶原因。
 * - 不在對照表內的原因（例如系統內部的「跨月更正保留」）不檢查。
 * - 兼職與手動新增人員沒有可靠的天數，改用「異動日期」（partial_month_event_date）判斷是否 1 號／月底；
 *   連異動日期都沒有時無法判斷，以使用者選的為準（只放行整月在職或對應狀態）。
 */
import { MONTHLY_STATUS_OPTIONS } from '../../types/workflow';

/** 非整月原因 → 對應狀態（R2、R3）。 */
export const REASON_STATUS_MAP: Readonly<Record<string, string>> = {
  入職: 'new_hire',
  復職: 'leave_return',
  調入店: 'transferred_in',
  調出店: 'transferred_out',
  離職: 'resigned',
  留職停薪: 'leave_of_absence',
  '店長-雙': 'dual_store_manager',
  '代理店長-雙': 'dual_store_manager',
  跨店支援: 'cross_store_support',
};

/** 畫面下拉選單用的九個原因（順序固定）。 */
export const PARTIAL_MONTH_REASON_OPTIONS: readonly string[] = Object.keys(REASON_STATUS_MAP);

/** 事件落在月初的原因：事件日是 1 號就等於整月都在這間店（入職、復職、調入、雙店長都是「從這天起」）。 */
const START_TYPE_REASONS: readonly string[] = ['入職', '復職', '調入店', '店長-雙', '代理店長-雙'];
/** 事件落在月底的原因：事件日是月底最後一天才算整月（調出、離職都是「到這天為止」）。 */
const END_TYPE_REASONS: readonly string[] = ['調出店', '離職'];
// 留職停薪：從事件日起不在職，永遠不算整月。

/** C1：這些原因不適用「滿月可整月在職」例外，狀態一律必須等於對應狀態。 */
const NO_FULL_MONTH_EXCEPTION_REASONS: readonly string[] = ['跨店支援'];
/** C2：這些原因不要求異動日期。 */
const NO_EVENT_DATE_REASONS: readonly string[] = ['跨店支援'];
/** C3：選了這個狀態且原因空白時，自動帶出的原因。 */
const STATUS_DEFAULT_REASON: Readonly<Record<string, string>> = { cross_store_support: '跨店支援' };

/** C2：說明欄 placeholder（選跨店支援時提示寫支援門市與天數）。 */
export const CROSS_STORE_NOTES_PLACEHOLDER = '例如：支援 0019 華興 6 天';

export type FullMonthJudgement = boolean | 'unknown';

export interface ReasonStatusRow {
  id?: string | null;
  employee_code?: string | null;
  employee_name?: string | null;
  year_month?: string | null;
  employment_type?: string | null;
  monthly_status?: string | null;
  partial_month_reason?: string | null;
  partial_month_notes?: string | null;
  /** X8：非整月原因的異動日期（YYYY-MM-DD）。 */
  partial_month_event_date?: string | null;
  start_date?: string | null;
  work_days?: number | string | null;
  total_days_in_month?: number | string | null;
}

export interface ReasonStatusIssue {
  ok: boolean;
  /** 原因對應的狀態（原因不在對照表內為 null）。 */
  expected: string | null;
  message: string;
}

const STATUS_LABELS: Record<string, string> = Object.fromEntries(MONTHLY_STATUS_OPTIONS.map((o) => [o.value, o.label]));
/** 舊別名（不在選項內，但資料裡可能出現）。 */
STATUS_LABELS.leave_without_pay = '留職停薪';

export function statusLabelZh(status: string | null | undefined): string {
  const s = String(status ?? '').trim();
  return s ? STATUS_LABELS[s] || s : '（未選）';
}

function cleanReason(reason: unknown): string {
  return String(reason ?? '').trim();
}

/** 原因對應的狀態；空白或不在表內（含系統內部原因）回 null＝不檢查。 */
export function expectedStatusForReason(reason: string | null | undefined): string | null {
  const r = cleanReason(reason);
  return Object.prototype.hasOwnProperty.call(REASON_STATUS_MAP, r) ? REASON_STATUS_MAP[r] : null;
}

/** 選原因時要自動帶出的狀態（同 expectedStatusForReason，給畫面用的名稱）。 */
export function suggestStatusForReason(reason: string | null | undefined): string | null {
  return expectedStatusForReason(reason);
}

/**
 * C3：本月狀態選了「跨店支援」而原因空白時，畫面自動帶出的原因；不需要帶（或原因已有值）回 null。
 * 原因空白不算錯誤，這只是方便。
 */
export function suggestReasonForStatus(status: string | null | undefined, currentReason?: string | null): string | null {
  if (cleanReason(currentReason)) return null;
  return STATUS_DEFAULT_REASON[String(status ?? '').trim()] ?? null;
}

/** X8：選了對照表內的原因就必須填異動日期（C2：跨店支援例外，不要求）。 */
export function reasonRequiresEventDate(reason: string | null | undefined): boolean {
  const r = cleanReason(reason);
  return expectedStatusForReason(r) !== null && !NO_EVENT_DATE_REASONS.includes(r);
}

/** 說明欄 placeholder：跨店支援提示支援門市與天數，其他沿用呼叫端預設。 */
export function notesPlaceholderForReason(reason: string | null | undefined, fallback: string): string {
  return cleanReason(reason) === '跨店支援' ? CROSS_STORE_NOTES_PLACEHOLDER : fallback;
}

function daysInMonth(yearMonth: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})$/.exec(String(yearMonth ?? ''));
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return new Date(Date.UTC(Number(m[1]), month, 0)).getUTCDate();
}

function validDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/**
 * 取出這列的異動日（YYYY-MM-DD）。優先順序：異動日期欄 → 說明開頭 MM/DD（月份須等於本月）→ 入職原因用到職日。
 * 日期必須落在本月，否則視為無法判斷（回 null）。
 */
export function reasonEventDay(row: ReasonStatusRow): string | null {
  const ym = String(row.year_month ?? '');
  const inMonth = (d: string) => validDate(d) && d.slice(0, 7) === ym;
  const direct = String(row.partial_month_event_date ?? '').slice(0, 10);
  if (direct && inMonth(direct)) return direct;
  const notes = /^\s*(\d{1,2})\/(\d{1,2})/.exec(String(row.partial_month_notes ?? ''));
  if (notes && /^\d{4}-\d{2}$/.test(ym)) {
    const d = `${ym}-${notes[2].padStart(2, '0')}`;
    if (Number(notes[1]) === Number(ym.slice(5, 7)) && inMonth(d)) return d;
  }
  if (cleanReason(row.partial_month_reason) === '入職') {
    const start = String(row.start_date ?? '').slice(0, 10);
    if (start && inMonth(start)) return start;
  }
  return null;
}

/**
 * 這列算不算整月：
 * - 正職：work_days >= 當月天數 → 整月；< → 不整月；沒有天數時退而用異動日。
 * - 兼職與手動新增：用異動日（起點類 1 號、終點類月底；留停一律不整月）。
 * - 都判斷不了回 'unknown'。
 */
export function isFullMonthByDays(row: ReasonStatusRow): FullMonthJudgement {
  const reason = cleanReason(row.partial_month_reason);
  const total = Number(row.total_days_in_month) || daysInMonth(row.year_month);
  const rawDays = row.work_days;
  const hasDays = rawDays !== null && rawDays !== undefined && String(rawDays).trim() !== '' && Number.isFinite(Number(rawDays));
  if (row.employment_type === 'full_time' && hasDays && total) return Number(rawDays) >= total;
  if (reason === '留職停薪') return false;
  const day = reasonEventDay(row);
  const last = daysInMonth(row.year_month);
  if (day && last) {
    const dd = Number(day.slice(8, 10));
    if (START_TYPE_REASONS.includes(reason)) return dd === 1;
    if (END_TYPE_REASONS.includes(reason)) return dd === last;
  }
  // 沒有事件日但正職有天數（employment_type 不明）時仍可用天數
  if (hasDays && total && row.employment_type !== 'part_time') return Number(rawDays) >= total;
  return 'unknown';
}

/** 單列檢查（存檔與送審共用）。 */
export function checkReasonStatus(row: ReasonStatusRow): ReasonStatusIssue {
  const reason = cleanReason(row.partial_month_reason);
  const expected = expectedStatusForReason(reason);
  if (!expected) return { ok: true, expected: null, message: '' };
  const status = String(row.monthly_status ?? '').trim();
  const bad: ReasonStatusIssue = {
    ok: false,
    expected,
    message: `原因「${reason}」應搭配狀態「${statusLabelZh(expected)}」（目前是「${statusLabelZh(status)}」）`,
  };
  if (status === expected) return { ok: true, expected, message: '' };
  const full = isFullMonthByDays(row);
  // 滿月、或無法判斷：整月在職加原因（原因當註記）也放行；明確不滿月：必須等於對應狀態
  if (!NO_FULL_MONTH_EXCEPTION_REASONS.includes(reason) && full !== false && status === 'full_month') return { ok: true, expected, message: '' };
  return bad;
}

/** X8：選了對照表內的原因卻沒有填異動日期（或日期不在本月）；跨店支援不檢查（C2）。 */
export function checkEventDate(row: ReasonStatusRow): ReasonStatusIssue {
  const reason = cleanReason(row.partial_month_reason);
  const expected = expectedStatusForReason(reason);
  if (!expected) return { ok: true, expected: null, message: '' };
  if (!reasonRequiresEventDate(reason)) return { ok: true, expected, message: '' };
  const raw = String(row.partial_month_event_date ?? '').slice(0, 10);
  if (!raw) return { ok: false, expected, message: `原因「${reason}」需要填寫異動日期` };
  const ym = String(row.year_month ?? '');
  if (!validDate(raw) || (/^\d{4}-\d{2}$/.test(ym) && raw.slice(0, 7) !== ym))
    return { ok: false, expected, message: `異動日期必須是 ${ym || '本月'} 內的日期` };
  return { ok: true, expected, message: '' };
}

/** 異動日期 → 說明開頭用的 MM/DD；格式不對回空字串。 */
export function eventDatePrefix(date: string | null | undefined): string {
  const d = String(date ?? '').slice(0, 10);
  return validDate(d) ? `${d.slice(5, 7)}/${d.slice(8, 10)}` : '';
}

/** 把「MM/DD」自動寫進說明開頭；說明原本已有開頭日期就換掉，沒有就加在最前面。 */
export function withEventDatePrefix(notes: string | null | undefined, date: string | null | undefined): string {
  const prefix = eventDatePrefix(date);
  const text = String(notes ?? '').trim();
  if (!prefix) return text;
  const rest = text.replace(/^\d{1,2}\/\d{1,2}\s*/, '');
  return rest ? `${prefix} ${rest}` : prefix;
}

export interface ReasonStatusMismatch {
  id: string;
  employee_code: string;
  employee_name: string;
  partial_month_reason: string;
  monthly_status: string;
  expected_status: string;
  message: string;
}

/** 送審前批次檢查：回傳所有「原因與狀態不符」的列。 */
export function reasonStatusMismatches(rows: readonly ReasonStatusRow[]): ReasonStatusMismatch[] {
  const out: ReasonStatusMismatch[] = [];
  for (const r of rows) {
    const c = checkReasonStatus(r);
    if (c.ok || !c.expected) continue;
    out.push({
      id: String(r.id ?? ''),
      employee_code: String(r.employee_code ?? ''),
      employee_name: String(r.employee_name ?? ''),
      partial_month_reason: cleanReason(r.partial_month_reason),
      monthly_status: String(r.monthly_status ?? ''),
      expected_status: c.expected,
      message: c.message,
    });
  }
  return out;
}
