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
export const CLASS_LABELS: Record<string, string> = { create: '新建', fill: '補人', skip_locked: '已送審跳過', manual: '需人工', error: '錯誤', failed: '失敗' };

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

/** 經組織單位入職總部：異動的 store_id 是空的，備註帶「任職組織:」（與資料庫設定員工類別的觸發器同一判斷）。 */
export const isOrgOnboarding = (m: Movement) => m.movement_type === 'onboarding' && !m.store_id && /任職組織[:：]/.test(String(m.notes || ''));

function hqEventOf(m: Movement, hqStoreId: string, hqStoreName: string): HqEvent | null {
  const date = m.movement_date || '';
  if (!date) return null;
  const key = moveKey(m);
  const toHq = m.store_id === hqStoreId || isOrgOnboarding(m);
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

// ---------------------------------------------------------------- 分批執行（門市預覽）
// 正式區資料庫一次查詢最多 8 秒（statement_timeout），全門市一次做會逾時；改成前端依序呼叫、每次只做一小批門市，再合併。
// 2026-12-17 正式區逐店量測（BEGIN→ROLLBACK，2026-12 單月、61 家）：每店約 0.15～0.45 秒（中位數 0.28、第 90 百分位 0.38），
//   暖機後最慢幾家為 0002、0009、0044B 約 0.2～0.6 秒；第一次呼叫曾量到 1.1 秒、單次雜訊 3.2 秒（重量為 0.3 秒）。
//   每次量測包含初始化前置（升遷生效）與預覽函式自己的固定開銷，所以「一批耗時 ≈ 各店耗時相加」是保守估計。
//   一批 6 家：依實際切批順序，最壞一批（0002～0008，含第一次呼叫的 1.1 秒）相加約 2.8 秒、一般約 1.7 秒；
//   兩個月模式第二階段多一次「種子列」插入：種子列包含這批門市、來源門市、員編重疊與跨店員編的列，實際約 100 列以上（全部門市約 400 列），
//   插入與觸發器成本沒有在正式區直接量測，預留 1 秒；另外等鎖（異動存檔、別人初始化）的時間也算在同一個 8 秒內，預留 2 秒。
//   合計最壞約 2.8 + 1 + 2 ＝ 5.8 秒，仍低於 8 秒；萬一仍逾時或鎖空間不足，前端會把那一批對半拆開再各送一次（拆到 1 家才標失敗），
//   「重試失敗的門市」也從一半的批次大小開始送。批次大小 8 時最壞一批相加 4.2 秒，加預留已逼近上限，所以取 6。
export const ROSTER_PREVIEW_BATCH_SIZE = 6;
/** 資料庫函式（補丁 165）與 API 一批最多幾家門市。 */
export const ROSTER_PREVIEW_MAX_STORES = 12;
/** 種子列上限（API 防護）：全部門市約 400 列，留足餘裕。 */
export const ROSTER_PREVIEW_MAX_SEED_ROWS = 4000;

export type StoreRef = { id: string; store_code: string; store_name: string };

/** 依傳入順序（呼叫端已依門市代號排好）切成每批 size 家。 */
export function splitBatches<T>(list: T[], size: number = ROSTER_PREVIEW_BATCH_SIZE): T[][] {
  const n = Math.max(1, Math.min(Math.floor(size) || 1, ROSTER_PREVIEW_MAX_STORES));
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

/**
 * 兩個月模式第二階段每批要帶的「上個月（L+1）模擬名單列」：
 * 這批門市與它們的搬遷來源門市的列，加上員編與這些列重疊的列（跨店支援、調店要比對別店上月的列），
 * 再加上「上月在兩家以上門市有列」的人的所有列（剛調入的人也要看得到他在別店的上月列）。
 */
export function seedRowsForBatch(l1Rows: RosterRow[], batchStoreIds: string[], sourceOf: Record<string, string | null | undefined>): RosterRow[] {
  const want = new Set<string>();
  for (const id of batchStoreIds) {
    want.add(id);
    const src = sourceOf[id];
    if (src) want.add(src);
  }
  const codes = new Set<string>();
  const storesByCode = new Map<string, Set<string>>();
  for (const r of l1Rows || []) {
    const code = normCode(r.employee_code);
    if (!code) continue;
    if (r.store_id && want.has(String(r.store_id))) codes.add(code);
    const set = storesByCode.get(code);
    if (set) set.add(String(r.store_id));
    else storesByCode.set(code, new Set([String(r.store_id)]));
  }
  const multi = new Set<string>();
  for (const [code, set] of Array.from(storesByCode)) if (set.size > 1) multi.add(code);
  return (l1Rows || []).filter((r) => {
    const code = normCode(r.employee_code);
    return (r.store_id && want.has(String(r.store_id))) || (code && (codes.has(code) || multi.has(code)));
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 驗證 API 收到的種子列形狀：陣列、數量上限、每列是物件且 year_month 為上個月、store_id 是 uuid、員編是字串。回錯誤訊息或 null。 */
export function validateSeed(seed: unknown, month: string): string | null {
  if (seed == null) return null;
  if (!Array.isArray(seed)) return '種子列格式不正確';
  if (seed.length > ROSTER_PREVIEW_MAX_SEED_ROWS) return '種子列太多';
  const prev = addMonths(month, -1);
  const seen = new Set<string>();
  for (const r of seed) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return '種子列格式不正確';
    if ((r as any).year_month !== prev) return '種子列月份不正確';
    if (typeof (r as any).store_id !== 'string' || !UUID_RE.test((r as any).store_id)) return '種子列門市不正確';
    if (typeof (r as any).employee_code !== 'string' || !(r as any).employee_code.trim()) return '種子列員編不正確';
    const key = `${(r as any).store_id.toLowerCase()}|${normCode((r as any).employee_code)}`;
    if (seen.has(key)) return '種子列有同一家門市同一員編的重複列';
    seen.add(key);
  }
  return null;
}

/** 一批的結果（API 已把差異算好；rows 與 pre_existing、xs_prev 給跨批提醒補算用）。 */
export type BatchPayload = {
  month: string;
  prev_month: string;
  generated_at: string;
  init: { stores: any[] };
  rows: RosterRow[];
  diffs: Record<string, DiffRow[]>;
  summary?: StoreSummary[];
  /** 這批門市在初始化前本月就已經有的列：[store_id, employee_code]。 */
  pre_existing: [string, string][];
  /** 這批員編上月在兩家以上門市是「跨店支援」的家數（只列大於 1 的）。 */
  xs_prev: Record<string, number>;
  stores?: { id: string; store_code: string; store_name: string; source_store_id?: string | null }[];
  /** 要求 full_rows 時，這批門市本月完整列（給下一階段當種子）。 */
  full_rows?: RosterRow[];
};

/** 把資料庫分批函式的回傳整理成 API 的一批結果（純函式，API 與整合測試共用）。 */
export function shapeBatchPayload(data: any, month: string, generatedAtIso: string, withFullRows: boolean): BatchPayload {
  const initStores = (data?.init?.stores || []) as any[];
  const diffs = buildDiffsByStore({ month, rows: data?.rows || [], prev_rows: data?.prev_rows || [], movements: data?.movements || [] }, initStores);
  const out: BatchPayload = {
    month: data?.month || month,
    prev_month: data?.prev_month || addMonths(month, -1),
    generated_at: generatedAtIso,
    init: { stores: initStores },
    rows: data?.rows || [],
    diffs,
    summary: summarizeStores(initStores, diffs),
    pre_existing: (data?.pre_existing || []) as [string, string][],
    xs_prev: (data?.xs_prev || {}) as Record<string, number>,
    stores: data?.stores || [],
  };
  if (withFullRows) out.full_rows = data?.full_rows || [];
  return out;
}

export type FailedBatch = { store_ids: string[]; error: string };

const dualNote = (row: RosterRow, xsCount: number) =>
  row.monthly_status === 'dual_store_manager' ? '擔任雙店長' : xsCount > 1 ? '跨店支援兩店天數相同，請總部確認主店' : '同月在多家門市有列（卡班）';

/**
 * 合併各批結果成總表（純函式）。
 * 跨批提醒：資料庫的「同月在多家門市有列」只看得到同一批與原本就有的列。整批一次做時，門市是依代號順序處理，
 * 後處理的門市看得到先處理門市「這次新建」的列；所以這裡補上：同一個員編在「代號較前、不同批、這次新建」的門市也有列，就補（或換成正確說明的）那一筆提醒。
 * 失敗的批次：那幾家門市標成 class='failed'、帶錯誤訊息、沒有差異（不會被當成全員移除）。
 */
export function mergeBatches(opts: { order: StoreRef[]; batches: BatchPayload[]; failed?: FailedBatch[] }): {
  init_stores: any[];
  diffs: Record<string, DiffRow[]>;
  summary: StoreSummary[];
  generated_at: string | null;
  failed_store_ids: string[];
} {
  const idx = new Map<string, number>();
  opts.order.forEach((s, i) => idx.set(s.id, i));
  const batchOf = new Map<string, number>();
  const pre = new Set<string>();
  const rowsByStore = new Map<string, RosterRow[]>();
  const initById = new Map<string, any>();
  const diffs: Record<string, DiffRow[]> = {};
  let generated: string | null = null;
  opts.batches.forEach((b, bi) => {
    for (const p of b.pre_existing || []) pre.add(`${p[0]}|${p[1]}`);
    for (const s of b.init?.stores || []) {
      batchOf.set(s.store_id, bi);
      initById.set(s.store_id, { ...s, reminders: { ...(s.reminders || {}) } });
      diffs[s.store_id] = b.diffs?.[s.store_id] || [];
    }
    for (const r of b.rows || []) {
      const arr = rowsByStore.get(String(r.store_id));
      if (arr) arr.push(r);
      else rowsByStore.set(String(r.store_id), [r]);
    }
    if (b.generated_at && (!generated || b.generated_at > generated)) generated = b.generated_at;
  });
  // 員編（原樣）→ 本月有列的門市
  const storesByCode = new Map<string, string[]>();
  for (const [sid, list] of Array.from(rowsByStore)) {
    if (initById.get(sid)?.class === 'error') continue;
    for (const r of list) {
      const code = String(r.employee_code ?? '');
      if (!code) continue;
      const arr = storesByCode.get(code);
      if (arr && !arr.includes(sid)) arr.push(sid);
      else if (!arr) storesByCode.set(code, [sid]);
    }
  }
  opts.batches.forEach((b, bi) => {
    for (const s of b.init?.stores || []) {
      const cur = initById.get(s.store_id);
      if (!cur || cur.class === 'error') continue;
      const myIdx = idx.get(s.store_id);
      if (myIdx == null) continue;
      const mine = rowsByStore.get(s.store_id) || [];
      const list: any[] = Array.isArray(cur.reminders?.dual_conflict) ? cur.reminders.dual_conflict.slice() : [];
      let changed = false;
      for (const r of mine) {
        const code = String(r.employee_code ?? '');
        if (!code) continue;
        const extra = (storesByCode.get(code) || []).filter((t) => {
          const ti = idx.get(t);
          return t !== s.store_id && ti != null && ti < myIdx && batchOf.get(t) !== bi && !pre.has(`${t}|${code}`);
        }).length;
        if (!extra) continue;
        const entry = { code: r.employee_code, name: r.employee_name, note: dualNote(r, Number(b.xs_prev?.[code] || 0)) };
        const at = list.findIndex((x) => x?.code === r.employee_code);
        if (at >= 0) list[at] = entry;
        else list.push(entry);
        changed = true;
      }
      if (changed) cur.reminders = { ...cur.reminders, dual_conflict: list };
    }
  });
  const failedIds: string[] = [];
  for (const f of opts.failed || [])
    for (const id of f.store_ids) {
      if (initById.has(id)) continue;
      const ref = opts.order.find((s) => s.id === id);
      initById.set(id, { store_id: id, store_code: ref?.store_code || '', store_name: ref?.store_name || '', class: 'failed', error: f.error, reminders: {}, missing: [], manual: [] });
      diffs[id] = [];
      failedIds.push(id);
    }
  const init_stores = opts.order.map((s) => initById.get(s.id)).filter(Boolean);
  return { init_stores, diffs, summary: summarizeStores(init_stores, diffs), generated_at: generated, failed_store_ids: failedIds };
}

// ---------------------------------------------------------------- 分批流程（可重試）

export type RunPhase = 'stage1' | 'main' | 'done';
export type RunState = {
  month: string;
  chain: boolean;
  /** 第一階段模擬的月份（連鎖時是 month 的上一個月）。 */
  stage1_month: string | null;
  all: StoreRef[];
  selected: StoreRef[];
  stage1_batches: BatchPayload[];
  stage1_failed: FailedBatch[];
  main_batches: BatchPayload[];
  main_failed: FailedBatch[];
  phase: RunPhase;
};
/** base：基準月 L（API 用它判斷月份是 L+1 還是 L+2，不必每批重算基準月，也不怕跑到一半基準月移動）。 */
export type BatchRequest = { month: string; base: string; stores: string[]; seed?: RosterRow[]; full_rows?: boolean };
export type RunProgress = { phase: 1 | 2; phases: 1 | 2; month: string; batch: number; total: number; codes: string[] };
export type RunDeps = {
  call: (req: BatchRequest) => Promise<BatchPayload>;
  onProgress?: (p: RunProgress) => void;
  /** 回傳 true 就在批次之間停下（畫面離開、換條件）。 */
  shouldStop?: () => boolean;
  /** 一批幾家（預設 ROSTER_PREVIEW_BATCH_SIZE；測試用來逼出跨批情境）。 */
  batchSize?: number;
};

export function newRun(opts: { month: string; chain: boolean; all: StoreRef[]; selected: StoreRef[] }): RunState {
  return {
    month: opts.month,
    chain: opts.chain,
    stage1_month: opts.chain ? addMonths(opts.month, -1) : null,
    all: opts.all,
    selected: opts.selected,
    stage1_batches: [],
    stage1_failed: [],
    main_batches: [],
    main_failed: [],
    phase: opts.chain ? 'stage1' : 'main',
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e || '未知錯誤'));
/** 逾時、鎖空間或資源不足、暫時無法使用（503）、連線中斷：值得把批次縮小再試。 */
export function isRetriableBatchError(e: unknown): boolean {
  const status = (e as any)?.status;
  return status === 503 || status === 0 || /逾時|資源不足|鎖空間|暫時無法使用|連線中斷|timeout|shared memory|503/i.test(errText(e));
}
// 初始化回 class='error' 的門市沒有可信的名單，不算已完成
const goodCovered = (batches: BatchPayload[]) => new Set(batches.flatMap((b) => (b.init?.stores || []).filter((s: any) => s.class !== 'error').map((s: any) => s.store_id as string)));
const errorStores = (batches: BatchPayload[]) => {
  const good = goodCovered(batches);
  const out = new Map<string, string>();
  for (const b of batches) for (const s of b.init?.stores || []) if ((s as any).class === 'error' && !good.has((s as any).store_id)) out.set((s as any).store_id, String((s as any).error || '初始化失敗'));
  return out;
};
/** 上一輪還沒補完的失敗門市（這一輪被中途停下時保留）。 */
function carryFailed(old: FailedBatch[], fresh: FailedBatch[], done: Set<string>): FailedBatch[] {
  const taken = new Set(fresh.flatMap((f) => f.store_ids));
  return old.map((f) => ({ store_ids: f.store_ids.filter((id) => !done.has(id) && !taken.has(id)), error: f.error })).filter((f) => f.store_ids.length);
}

/**
 * 往下跑：依序（不並行，同月份有鎖會回忙碌）把還沒成功的門市分批送出。
 * 一批失敗、錯誤屬於逾時／資源不足／503 且超過 1 家時，對半拆開各送一次；拆到 1 家還失敗才標失敗。
 * 兩個月模式先把「全部門市」的上一個月跑完（要完整，下一階段才有種子），第一階段有批次失敗或單店 class='error' 就停在那裡，等重試。
 * 再呼叫一次就是「重試失敗的門市」：只補還沒成功的門市，已成功的批次保留，且從較小的批次大小開始送。
 */
export async function advanceRun(state: RunState, deps: RunDeps): Promise<RunState> {
  const st: RunState = { ...state, stage1_batches: state.stage1_batches.slice(), main_batches: state.main_batches.slice(), stage1_failed: [], main_failed: [] };
  const phases: 1 | 2 = st.chain ? 2 : 1;
  const base = st.chain ? addMonths(st.month, -2) : addMonths(st.month, -1);
  const retrying = state.stage1_failed.length > 0 || state.main_failed.length > 0;
  const size = retrying ? Math.max(1, Math.floor((deps.batchSize ?? ROSTER_PREVIEW_BATCH_SIZE) / 2)) : deps.batchSize;
  const sourceOf: Record<string, string | null> = {};
  const learn = (b: BatchPayload) => { for (const s of b.stores || []) sourceOf[s.id] = s.source_store_id || null; };

  async function send(chunk: StoreRef[], make: (ids: string[]) => BatchRequest, onOk: (p: BatchPayload) => void, onFail: (f: FailedBatch) => void, report: (codes: string[]) => void): Promise<void> {
    const ids = chunk.map((s) => s.id);
    report(chunk.map((s) => s.store_code));
    try {
      onOk(await deps.call(make(ids)));
    } catch (e) {
      if (chunk.length > 1 && isRetriableBatchError(e) && !deps.shouldStop?.()) {
        const mid = Math.ceil(chunk.length / 2);
        await send(chunk.slice(0, mid), make, onOk, onFail, report);
        await send(chunk.slice(mid), make, onOk, onFail, report);
      } else onFail({ store_ids: ids, error: errText(e) });
    }
  }
  const stopped = (phase: RunPhase): RunState => {
    const done1 = goodCovered(st.stage1_batches);
    const done2 = goodCovered(st.main_batches);
    return { ...st, phase, stage1_failed: [...st.stage1_failed, ...carryFailed(state.stage1_failed, st.stage1_failed, done1)], main_failed: [...st.main_failed, ...carryFailed(state.main_failed, st.main_failed, done2)] };
  };

  if (st.chain) {
    const done = goodCovered(st.stage1_batches);
    const chunks = splitBatches(st.all.filter((s) => !done.has(s.id)), size);
    for (let i = 0; i < chunks.length; i++) {
      if (deps.shouldStop?.()) return stopped('stage1');
      await send(
        chunks[i],
        (ids) => ({ month: st.stage1_month!, base, stores: ids, full_rows: true }),
        (p) => st.stage1_batches.push(p),
        (f) => st.stage1_failed.push(f),
        (codes) => deps.onProgress?.({ phase: 1, phases, month: st.stage1_month!, batch: i + 1, total: chunks.length, codes }),
      );
    }
    // 第一階段單店初始化錯誤（class='error'）：上月資料不可信，不能帶著空的上月進第二階段
    for (const [id, msg] of Array.from(errorStores(st.stage1_batches))) st.stage1_failed.push({ store_ids: [id], error: `初始化錯誤：${msg}` });
    if (st.stage1_failed.length) return { ...st, phase: 'stage1' };
  }
  for (const b of st.stage1_batches) learn(b);
  const l1Rows = st.stage1_batches.flatMap((b) => b.full_rows || []);

  const chunks = splitBatches(st.selected.filter((s) => !goodCovered(st.main_batches).has(s.id)), size);
  for (let i = 0; i < chunks.length; i++) {
    if (deps.shouldStop?.()) return stopped('main');
    await send(
      chunks[i],
      (ids) => {
        const req: BatchRequest = { month: st.month, base, stores: ids };
        if (st.chain) req.seed = seedRowsForBatch(l1Rows, ids, sourceOf);
        return req;
      },
      (p) => st.main_batches.push(p),
      (f) => st.main_failed.push(f),
      (codes) => deps.onProgress?.({ phase: phases, phases, month: st.month, batch: i + 1, total: chunks.length, codes }),
    );
  }
  return { ...st, phase: st.main_failed.length ? 'main' : 'done' };
}

/** 目前還沒成功、需要重試的門市代號（顯示用）。 */
export function failedStoreIds(state: RunState): string[] {
  return [...state.stage1_failed, ...state.main_failed].flatMap((f) => f.store_ids);
}

/** 把進行中或完成的分批狀態合併成畫面用的結果（失敗門市標成失敗，不算移除）。第一階段沒跑完就沒有總表。 */
export function assembleRun(state: RunState) {
  if (state.chain && state.phase === 'stage1') return null;
  const merged = mergeBatches({ order: state.selected, batches: state.main_batches, failed: state.main_failed });
  const generated = merged.generated_at || new Date().toISOString();
  return {
    scope: 'store' as const,
    month: state.month,
    prev_month: addMonths(state.month, -1),
    chained: state.chain,
    generated_at: generated,
    init: { summary: null, stores: merged.init_stores, inactive_stores: [] as any[] },
    chain_summary: null,
    summary: merged.summary,
    diffs: merged.diffs,
    failed_store_ids: merged.failed_store_ids,
    complete: state.phase === 'done',
  };
}
