// 員工管理「名單預覽」共用邏輯（純函式，沒有 I/O）。規格：docs/vue-workspace/parity-plan/roster-preview-spec.md
import { MONTHLY_STATUS_OPTIONS } from '../../types/workflow';
import { movementTypeLabel } from './monthly-status-rules';

// ---------------------------------------------------------------- 日期小工具

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (v: unknown): v is string => typeof v === 'string' && MONTH_RE.test(v);
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}
export const monthFirst = (month: string) => `${month}-01`;
export function monthLast(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}
/** 台北時間今天（YYYY-MM-DD）。 */
export function taipeiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
const normCode = (v: unknown) => String(v ?? '').trim().toUpperCase();

// ---------------------------------------------------------------- 可預覽月份

export type PreviewMonth = { month: string; chain: boolean; can_init: boolean };
export type PreviewMonths = { base: string | null; months: PreviewMonth[] };

/**
 * 基準月 L＝各門市最新名單月份的眾數（同票取較晚）；可預覽 L+1、L+2（L+2 要連鎖模擬 L+1）。
 * can_init：該月已到次月 1 號（台北），可以去全門市初始化了。
 */
export function previewMonths(latestMonthByStore: string[], todayTaipei: string): PreviewMonths {
  const counts = new Map<string, number>();
  for (const m of latestMonthByStore) if (isMonth(m)) counts.set(m, (counts.get(m) || 0) + 1);
  let base: string | null = null;
  let best = 0;
  for (const [m, n] of Array.from(counts)) if (n > best || (n === best && base !== null && m > base)) { base = m; best = n; }
  if (!base) return { base: null, months: [] };
  const mk = (month: string, chain: boolean): PreviewMonth => ({ month, chain, can_init: todayTaipei >= monthFirst(addMonths(month, 1)) });
  return { base, months: [mk(addMonths(base, 1), false), mk(addMonths(base, 2), true)] };
}

// ---------------------------------------------------------------- 差異

export type DiffKind = 'added' | 'removed' | 'status' | 'position' | 'none';
export const DIFF_LABELS: Record<DiffKind, string> = { added: '新增', removed: '移除', status: '狀態變更', position: '職位變更', none: '沒變化' };
export const RULE_CAUSE = '沿用規則';

export type Movement = {
  id?: string | null;
  employee_code?: string | null;
  employee_name?: string | null;
  movement_type?: string | null;
  movement_date?: string | null;
  store_id?: string | null;
  old_value?: string | null;
  new_value?: string | null;
  notes?: string | null;
  created_at?: string | null;
};
export type Cause = { kind: Exclude<DiffKind, 'none'>; label: string; date: string | null; type: string | null; rule: boolean };
export type RosterRow = Record<string, any> & { employee_code?: string | null; store_id?: string | null; position?: string | null; monthly_status?: string | null };
export type DiffRow = RosterRow & {
  employee_code: string;
  changes: DiffKind[];
  causes: Cause[];
  cause_text: string;
  removed: boolean;
  prev_status: string | null;
  prev_position: string | null;
};
export type DiffOptions = {
  month: string;
  /** 這份名單所屬門市（用來判斷調入本店、調出）。 */
  storeId?: string | null;
  /** 名單來自搬遷來源門市時，上月比對對象改用來源門市。 */
  sourceStoreId?: string | null;
  /** 總部名單：調店用詞改成「調入總部／調出總部」。 */
  hq?: boolean;
};

export const STATUS_LABELS: Record<string, string> = Object.fromEntries(MONTHLY_STATUS_OPTIONS.map((o) => [o.value, o.label]));
export const statusLabel = (s: string | null | undefined) => (s ? STATUS_LABELS[s] || s : '—');

const moveKey = (m: Movement) => `${m.movement_date || ''}|${m.created_at || ''}|${m.id || ''}`;
function latest(list: Movement[]): Movement | null {
  let best: Movement | null = null;
  for (const m of list) if (!best || moveKey(m) > moveKey(best)) best = m;
  return best;
}
function causeOf(kind: Exclude<DiffKind, 'none'>, label: string, m: Movement): Cause {
  return { kind, label: `${label}${m.movement_date ? ' ' + m.movement_date : ''}`, date: m.movement_date || null, type: m.movement_type || null, rule: false };
}
const ruleCause = (kind: Exclude<DiffKind, 'none'>): Cause => ({ kind, label: RULE_CAUSE, date: null, type: null, rule: true });

// 事件的 store_id 是本店的優先挑；沒有再退回任何一筆。調店本身已依方向篩過，一律保留。
function preferHere(cands: (readonly [Movement, string])[], sid: string | null): Movement[] {
  const transfers = cands.filter((c) => c[0].movement_type === 'store_transfer').map((c) => c[0]);
  const others = cands.filter((c) => c[0].movement_type !== 'store_transfer').map((c) => c[0]);
  const here = sid ? others.filter((m) => m.store_id === sid) : [];
  return [...(here.length ? here : others), ...transfers];
}

/** 找出造成差異的異動：在上月 1 號～本月月底之間，依種類挑最相符（同種取最近一筆）。 */
export function pickCause(kind: Exclude<DiffKind, 'none'>, moves: Movement[], opts: DiffOptions): Cause {
  const from = monthFirst(addMonths(opts.month, -1));
  const to = monthLast(opts.month);
  const inWindow = moves.filter((m) => m.movement_date && m.movement_date >= from && m.movement_date <= to);
  const sid = opts.storeId ?? null;
  const intoHere = (m: Movement) => (sid ? m.store_id === sid : true);
  const inLabel = opts.hq ? '調入總部' : '調入本店';
  const outLabel = opts.hq ? '調出總部' : '調出';
  if (kind === 'added') {
    const cands = inWindow
      .map((m) =>
        m.movement_type === 'onboarding' ? ([m, '新進'] as const)
        : m.movement_type === 'return_to_work' ? ([m, '復職'] as const)
        : m.movement_type === 'store_transfer' && intoHere(m) ? ([m, inLabel] as const)
        : null)
      .filter(Boolean) as (readonly [Movement, string])[];
    const best = latest(preferHere(cands, sid));
    return best ? causeOf(kind, cands.find((c) => c[0] === best)![1], best) : ruleCause(kind);
  }
  if (kind === 'removed') {
    const cands = inWindow
      .map((m) =>
        m.movement_type === 'resignation' ? ([m, '離職'] as const)
        : m.movement_type === 'leave_without_pay' ? ([m, '留停'] as const)
        : m.movement_type === 'store_transfer' && !intoHere(m) ? ([m, outLabel] as const)
        : null)
      .filter(Boolean) as (readonly [Movement, string])[];
    const best = latest(preferHere(cands, sid));
    return best ? causeOf(kind, cands.find((c) => c[0] === best)![1], best) : ruleCause(kind);
  }
  if (kind === 'position') {
    const best = latest(inWindow.filter((m) => m.movement_type === 'promotion'));
    return best ? causeOf(kind, '升遷', best) : ruleCause(kind);
  }
  // 狀態變更：當月異動優先，其次上月以來的異動（例如上月就開始的留停）
  const statusTypes = new Set(['onboarding', 'resignation', 'leave_without_pay', 'return_to_work', 'store_transfer']);
  const pool = inWindow.filter((m) => statusTypes.has(String(m.movement_type)));
  const thisMonth = pool.filter((m) => m.movement_date! >= monthFirst(opts.month));
  const best = latest(thisMonth.length ? thisMonth : pool);
  if (!best) return ruleCause(kind);
  const label = best.movement_type === 'store_transfer' ? (intoHere(best) ? inLabel : outLabel) : movementTypeLabel(String(best.movement_type));
  return causeOf(kind, label, best);
}

/** 依員編（大寫去空白）比對上月與本月，每人一列；被移除的人用上月資料成列。 */
export function buildStoreDiff(prevRows: RosterRow[], rows: RosterRow[], movements: Movement[], opts: DiffOptions): DiffRow[] {
  const prevStore = opts.sourceStoreId || opts.storeId || null;
  const curStore = opts.storeId ?? null;
  const pick = (list: RosterRow[], sid: string | null) => {
    const map = new Map<string, RosterRow>();
    for (const r of list || []) {
      const code = normCode(r.employee_code);
      if (!code) continue;
      if (sid && r.store_id && r.store_id !== sid) continue;
      map.set(code, r);
    }
    return map;
  };
  const prev = pick(prevRows, prevStore);
  const cur = pick(rows, curStore);
  const movesByCode = new Map<string, Movement[]>();
  for (const m of movements || []) {
    const code = normCode(m.employee_code);
    if (!code) continue;
    const arr = movesByCode.get(code);
    if (arr) arr.push(m);
    else movesByCode.set(code, [m]);
  }
  const out: DiffRow[] = [];
  const build = (code: string, base: RosterRow, changes: DiffKind[], removed: boolean, p: RosterRow | undefined): DiffRow => {
    const moves = movesByCode.get(code) || [];
    const causes = changes.filter((c): c is Exclude<DiffKind, 'none'> => c !== 'none').map((k) => pickCause(k, moves, opts));
    return {
      ...base,
      employee_code: code,
      changes,
      causes,
      cause_text: causes.map((c) => c.label).join('；'),
      removed,
      prev_status: p ? p.monthly_status ?? null : null,
      prev_position: p ? p.position ?? null : null,
    };
  };
  for (const [code, r] of Array.from(cur)) {
    const p = prev.get(code);
    const changes: DiffKind[] = [];
    if (!p) changes.push('added');
    else {
      if ((p.monthly_status ?? null) !== (r.monthly_status ?? null)) changes.push('status');
      if ((p.position ?? null) !== (r.position ?? null)) changes.push('position');
    }
    out.push(build(code, r, changes.length ? changes : ['none'], false, p));
  }
  for (const [code, p] of Array.from(prev)) if (!cur.has(code)) out.push(build(code, p, ['removed'], true, p));
  out.sort((a, b) => Number(a.removed) - Number(b.removed) || a.employee_code.localeCompare(b.employee_code));
  return out;
}

/** 把 API 回的 rows／prev_rows／movements 依門市拆開算差異。stores 是 init.stores（含 source_store_id）。 */
export function buildDiffsByStore(
  data: { month: string; rows: RosterRow[]; prev_rows: RosterRow[]; movements: Movement[] },
  stores: { store_id: string; source_store_id?: string | null; class?: string }[],
): Record<string, DiffRow[]> {
  const out: Record<string, DiffRow[]> = {};
  for (const s of stores) {
    // 初始化失敗的門市沒有可信的名單，不算差異（避免整家被當成移除）
    if ((s as any).class === 'error') { out[s.store_id] = []; continue; }
    out[s.store_id] = buildStoreDiff(data.prev_rows, data.rows, data.movements, { month: data.month, storeId: s.store_id, sourceStoreId: s.source_store_id || null });
  }
  return out;
}

// ---------------------------------------------------------------- 每店彙總

export const REMINDER_LABELS: Record<string, string> = {
  pending_transfers: '待審核調店（不算進名單）',
  dual_conflict: '雙店長或多店',
  acting_and_manager: '店長與代理店長並存',
  pharmacist_mismatch: '藥師標記不一致',
  manually_added: '手動加入的人',
  on_leave: '留停中的人',
};
export const CLASS_LABELS: Record<string, string> = { create: '新建', fill: '補人', skip_locked: '已送審跳過', manual: '需人工', error: '錯誤' };

export function reminderCount(store: any): number {
  let n = 0;
  const rem = store?.reminders || {};
  for (const v of Object.values(rem)) if (Array.isArray(v)) n += v.length;
  n += Array.isArray(store?.missing) ? store.missing.length : 0;
  n += Array.isArray(store?.manual) ? store.manual.length : 0;
  return n;
}

export type StoreSummary = {
  store_id: string;
  store_code: string;
  store_name: string;
  class: string;
  class_label: string;
  count: number;
  added: number;
  removed: number;
  status_changed: number;
  position_changed: number;
  reminders: number;
  error: string | null;
};
export function summarizeStores(initStores: any[], diffs: Record<string, DiffRow[]>): StoreSummary[] {
  return (initStores || []).map((s) => {
    const list = diffs[s.store_id] || [];
    const has = (r: DiffRow, k: DiffKind) => r.changes.includes(k);
    return {
      store_id: s.store_id,
      store_code: s.store_code || '',
      store_name: s.store_name || '',
      class: s.class || '',
      class_label: CLASS_LABELS[s.class] || s.class || '',
      count: list.filter((r) => !r.removed).length,
      added: list.filter((r) => has(r, 'added')).length,
      removed: list.filter((r) => has(r, 'removed')).length,
      status_changed: list.filter((r) => has(r, 'status')).length,
      position_changed: list.filter((r) => has(r, 'position')).length,
      reminders: reminderCount(s),
      error: s.error || null,
    };
  });
}

// ---------------------------------------------------------------- 總部簡易規則

export type HqMaster = {
  employee_code: string;
  employee_name?: string | null;
  current_position?: string | null;
  staff_type?: string | null;
  store_id?: string | null;
  start_date?: string | null;
  is_active?: boolean | null;
  /** 部門（員工主檔目前值，不追溯）。 */
  department?: string | null;
};
export type HqRow = RosterRow & {
  employee_code: string;
  employee_name: string;
  store_id: string;
  department: string;
  position: string;
  monthly_status: string;
  event_date: string | null;
};

type HqEvent = { dir: 'in' | 'out'; date: string; key: string; status: string; type: string };

function hqEventOf(m: Movement, hqStoreId: string, hqStoreName: string): HqEvent | null {
  const date = m.movement_date || '';
  if (!date) return null;
  const key = moveKey(m);
  const toHq = m.store_id === hqStoreId;
  switch (m.movement_type) {
    case 'onboarding': return toHq ? { dir: 'in', date, key, status: 'new_hire', type: 'onboarding' } : { dir: 'out', date, key, status: 'transferred_out', type: 'onboarding' };
    case 'return_to_work': return toHq ? { dir: 'in', date, key, status: 'leave_return', type: 'return_to_work' } : { dir: 'out', date, key, status: 'transferred_out', type: 'return_to_work' };
    case 'store_transfer': return toHq ? { dir: 'in', date, key, status: 'transferred_in', type: 'store_transfer' } : { dir: 'out', date, key, status: 'transferred_out', type: 'store_transfer' };
    case 'resignation': return { dir: 'out', date, key, status: 'resigned', type: 'resignation' };
    case 'leave_without_pay': return { dir: 'out', date, key, status: 'leave_of_absence', type: 'leave_without_pay' };
    default: return null;
  }
}

/**
 * 總部簡易名單（規格「總部簡易規則」）：以主檔總部人員為底，套用新進、離職、調入／調出 0000、留停、復職。
 * 月初是否在總部由最後一筆早於 1 號的事件決定；1 號留停視為月初不在。部門與職位取主檔目前值，不追溯。
 */
export function hqRosterForMonth(masters: HqMaster[], movements: Movement[], month: string, hqStoreId: string, hqStoreName: string): HqRow[] {
  const first = monthFirst(month);
  const last = monthLast(month);
  const byCode = new Map<string, HqMaster>();
  for (const m of masters || []) {
    const code = normCode(m.employee_code);
    if (code) byCode.set(code, m);
  }
  const eventsByCode = new Map<string, HqEvent[]>();
  for (const m of movements || []) {
    const code = normCode(m.employee_code);
    const ev = code ? hqEventOf(m, hqStoreId, hqStoreName) : null;
    if (!ev) continue;
    const arr = eventsByCode.get(code);
    if (arr) arr.push(ev);
    else eventsByCode.set(code, [ev]);
  }
  // 候選人：主檔總部或掛 0000，加上異動調入／新進／復職到 0000 的人
  const candidates = new Set<string>();
  for (const [code, m] of Array.from(byCode)) if (m.staff_type === 'hq' || m.store_id === hqStoreId) candidates.add(code);
  for (const [code, evs] of Array.from(eventsByCode)) if (evs.some((e) => e.dir === 'in')) candidates.add(code);

  const out: HqRow[] = [];
  for (const code of Array.from(candidates)) {
    const master = byCode.get(code);
    const evs = (eventsByCode.get(code) || []).slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    // 1 號留停視為月初不在：當作月初之前就發生
    const isBefore = (e: HqEvent) => e.date < first || (e.type === 'leave_without_pay' && e.date === first);
    const before = evs.filter((e) => e.date <= last && isBefore(e));
    const during = evs.filter((e) => e.date <= last && !isBefore(e));
    let inAtStart: boolean;
    if (before.length) inAtStart = before[before.length - 1].dir === 'in';
    // 沒有月初以前的事件：整條時間軸第一筆就是「進總部」（新進、復職、調入）代表在那之前還不在，不能拿主檔現況當月初狀態（否則調入者上月也被算在總部，差異變成狀態變更而不是新增）
    else if (evs[0]?.dir === 'in') inAtStart = false;
    else inAtStart = !!master && (master.staff_type === 'hq' || master.store_id === hqStoreId) && (master.is_active !== false || evs.length > 0) && (!master.start_date || master.start_date < first);
    let state = inAtStart;
    let entered = false;
    let lastEvent: HqEvent | null = null;
    for (const e of during) {
      if (e.dir === 'in') { state = true; entered = true; lastEvent = e; }
      else if (state) { state = false; lastEvent = e; }
      else if (entered) lastEvent = e;
    }
    if (!inAtStart && !entered) continue;
    out.push({
      employee_code: code,
      employee_name: master?.employee_name || '',
      store_id: hqStoreId,
      department: master?.department || '',
      position: master?.current_position || '',
      monthly_status: lastEvent ? lastEvent.status : 'full_month',
      event_date: lastEvent ? lastEvent.date : null,
    });
  }
  out.sort((a, b) => a.employee_code.localeCompare(b.employee_code));
  return out;
}

// 異動類型中文（給畫面用，重用既有判斷）
export const moveTypeLabel = (type: string | null | undefined) => (type ? movementTypeLabel(type) : '');
