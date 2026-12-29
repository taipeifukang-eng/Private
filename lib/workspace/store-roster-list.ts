// 員工管理「名單預覽」→「門市人員列表」共用邏輯（純函式，沒有 I/O）。規格：docs/vue-workspace/parity-plan/store-roster-list-spec.md
import { movementTypeLabel } from './monthly-status-rules';
import { ACTING_MANAGER_POSITION, positionRank } from './position-rank';
import { addMonths, assembleRun, isOrgOnboarding, monthFirst, monthLast, type Movement, type RunState } from './roster-preview';

export const HQ_STORE_CODE = '0000';
/** 往回看的已初始化月份數。 */
export const ROSTER_LIST_MONTHS = 12;

export type ListMonth = { month: string; initialized: boolean };
export type ListStore = { id: string; store_code: string; store_name: string; short_name?: string | null };
/** 名單列（monthly_staff_status、預覽結果或總部推算）。 */
export type ListSourceRow = {
  store_id?: string | null;
  employee_code?: string | null;
  employee_name?: string | null;
  position?: string | null;
  employment_type?: string | null;
  is_pharmacist?: boolean | null;
  newbie_level?: string | null;
  monthly_status?: string | null;
};
export type ListMaster = { id?: string | null; employee_code?: string | null; start_date?: string | null; is_active?: boolean | null; created_at?: string | null };
export type ListRow = {
  employee_code: string;
  employee_name: string;
  position: string;
  level: string;
  start_date: string;
  employment: string;
  pharmacist: string;
  movement_text: string;
  /** 當月離職或調出：整列淡灰。 */
  left: boolean;
};
export type ListSection = { store_id: string; store_code: string; name: string; hq: boolean; estimated: boolean; rows: ListRow[] };

const normCode = (v: unknown) => String(v ?? '').trim().toUpperCase();
export const displayName = (s: ListStore) => String(s.short_name || '').trim() || s.store_name;
export const employmentLabel = (t: string | null | undefined) => (t === 'full_time' ? '正職' : t === 'part_time' ? '兼職' : t || '');

/** 已初始化月份（基準月往回、有名單資料的最近 12 個）＋可預覽月份；新的排前面。 */
export function listMonths(withData: string[], base: string, preview: string[]): ListMonth[] {
  const done = Array.from(new Set(withData.filter((m) => m <= base))).sort().reverse().slice(0, ROSTER_LIST_MONTHS);
  return [...[...preview].sort().reverse().map((month) => ({ month, initialized: false })), ...done.map((month) => ({ month, initialized: true }))];
}
/** 要檢查有沒有資料的候選月份（基準月往回 12 個曆月；中間缺月不往更早補）。 */
export const candidateMonths = (base: string) => Array.from({ length: ROSTER_LIST_MONTHS }, (_, i) => addMonths(base, -i));

/** 入職日期：同員編多列取在職列，否則最新一列（多列在職時取最新）。 */
export function startDates(masters: ListMaster[]): Map<string, string> {
  const rank = (m: ListMaster) => `${m.is_active ? 1 : 0}|${m.created_at || ''}|${m.id || ''}`;
  const best = new Map<string, ListMaster>();
  for (const m of masters || []) {
    const code = normCode(m.employee_code);
    if (!code) continue;
    const cur = best.get(code);
    if (!cur || rank(m) > rank(cur)) best.set(code, m);
  }
  return new Map(Array.from(best).map(([code, m]) => [code, String(m.start_date || '').slice(0, 10)]));
}

// ---------------------------------------------------------------- 異動

const isTransferOut = (m: Movement, store: ListStore) => m.movement_type === 'store_transfer' && m.store_id !== store.id && m.old_value === store.store_name;

// 跟著人走的異動：不論登錄在哪家門市（跨店支援、舊版批次升遷掛到別店或空門市）都算此人的；入職與調店才看門市。
const PERSON_TYPES = new Set(['promotion', 'acting_manager', 'pass_probation', 'leave_without_pay', 'return_to_work', 'resignation']);
const isHere = (m: Movement, store: ListStore) => m.store_id === store.id || (store.store_code === HQ_STORE_CODE && isOrgOnboarding(m));

/**
 * 當月生效、與此人此店有關的異動，依生效日排序。
 * status 是該店名單列的當月狀態：名單寫調出、但用店名比不到（門市改過名）時，取最早一筆調往別店的調店當作從本店調出。
 */
export function relatedMovements(movements: Movement[], code: string, store: ListStore, month: string, status?: string | null): Movement[] {
  const from = monthFirst(month);
  const to = monthLast(month);
  const want = normCode(code);
  const key = (m: Movement) => `${m.movement_date || ''}|${m.created_at || ''}|${m.id || ''}`;
  let mine = (movements || [])
    .filter((m) => normCode(m.employee_code) === want && !!m.movement_date && m.movement_date >= from && m.movement_date <= to)
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  if (status === 'transferred_out' && !mine.some((m) => isTransferOut(m, store))) {
    const renamed = mine.find((m) => m.movement_type === 'store_transfer' && m.store_id !== store.id);
    if (renamed) mine = mine.map((m) => (m === renamed ? { ...m, old_value: store.store_name } : m));
  }
  return mine.filter((m) => isHere(m, store) || PERSON_TYPES.has(String(m.movement_type)) || isTransferOut(m, store));
}

export function movementText(m: Movement, store: ListStore): string {
  const type = String(m.movement_type || '');
  const head = `${movementTypeLabel(type, m.new_value)} ${m.movement_date || ''}`.trim();
  if (type === 'store_transfer') {
    if (isTransferOut(m, store)) return `${head}（調出${m.new_value ? '至 ' + m.new_value : ''}）`;
    return `${head}（調入${m.old_value ? '，原 ' + m.old_value : ''}）`;
  }
  if ((type === 'promotion' || type === 'acting_manager') && m.new_value) return `${head}（${m.old_value ? m.old_value + ' → ' : '→ '}${m.new_value}）`;
  return head;
}

const LEFT_STATUS = new Set(['resigned', 'transferred_out']);
/** 離職或調出：名單狀態如此，或本月最後一筆進出異動是離職／從本店調出。 */
export function hasLeft(status: string | null | undefined, related: Movement[], store: ListStore): boolean {
  if (status && LEFT_STATUS.has(status)) return true;
  const moves = related.filter((m) => ['onboarding', 'return_to_work', 'store_transfer', 'resignation'].includes(String(m.movement_type)));
  const last = moves[moves.length - 1];
  return !!last && (last.movement_type === 'resignation' || isTransferOut(last, store));
}

// ---------------------------------------------------------------- 排序

// position-rank 只涵蓋門市與行政職等；表外職位（總部、兼職、助理）插在相對位置，數字越大越前面。
const EXTRA_RANK: Record<string, number> = {
  總經理: 130, 副總經理: 120, 資深經理: 110, 資深副理: 88, 副理: 86,
  [ACTING_MANAGER_POSITION]: 69, 資深專員: 36, 高級專員: 34, 出納專員: 28,
  助理: -30, 兼職藥師專員: -40, 兼職藥師: -41, 兼職專員: -42, 兼職助理: -43,
};
export function sortWeight(position: unknown, level?: unknown): number {
  const r = positionRank(position, level);
  if (r) return r.track === 'store' ? r.rank * 10 : -10 + r.rank; // 行政排在新人之後
  const name = typeof position === 'string' ? position.trim() : '';
  return EXTRA_RANK[name] ?? -100;
}
export function sortRows<T extends { position: string; level: string; employee_code: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => sortWeight(b.position, b.level) - sortWeight(a.position, a.level) || a.position.localeCompare(b.position) || a.employee_code.localeCompare(b.employee_code));
}

// ---------------------------------------------------------------- 預覽結果

export type PreviewFailure = { id: string; code: string; error: string };
/**
 * 分批預覽結果轉成列表要送的名單列，並列出沒算成功的門市（批次失敗，或單店初始化回 class='error'）。
 * rows 為 null：兩個月模式第一階段沒跑完，沒有任何可顯示的名單。
 */
export function previewOutcome(state: RunState): { rows: ListSourceRow[] | null; failed: PreviewFailure[] } {
  const result = assembleRun(state);
  const failed = new Map<string, string>();
  for (const f of [...state.stage1_failed, ...state.main_failed]) for (const id of f.store_ids) failed.set(id, f.error);
  for (const s of result?.init.stores || []) if (s.class === 'error') failed.set(s.store_id, `初始化錯誤：${s.error || '初始化失敗'}`);
  const codes = new Map(state.all.map((s) => [s.id, s.store_code]));
  const rows = result
    ? Object.entries(result.diffs)
        .filter(([sid]) => !failed.has(sid))
        .flatMap(([sid, list]) =>
          list.filter((r) => !r.removed).map((r) => ({
            store_id: sid, employee_code: r.employee_code, employee_name: r.employee_name, position: r.position, employment_type: r.employment_type,
            is_pharmacist: !!r.is_pharmacist, newbie_level: r.newbie_level, monthly_status: r.monthly_status,
          })),
        )
    : null;
  return { rows, failed: Array.from(failed, ([id, error]) => ({ id, code: codes.get(id) || id, error })) };
}

// ---------------------------------------------------------------- 組段落、搜尋、匯出

export function buildSection(
  store: ListStore,
  source: ListSourceRow[],
  ctx: { month: string; movements: Movement[]; starts: Map<string, string>; hq?: boolean; estimated?: boolean },
): ListSection {
  const rows: ListRow[] = source.map((r) => {
    const code = normCode(r.employee_code);
    const related = relatedMovements(ctx.movements, code, store, ctx.month, r.monthly_status);
    return {
      employee_code: code,
      employee_name: r.employee_name || '',
      position: r.position || '',
      level: r.newbie_level || '',
      start_date: ctx.starts.get(code) || '',
      employment: employmentLabel(r.employment_type),
      pharmacist: r.is_pharmacist ? '藥師' : '',
      movement_text: related.map((m) => movementText(m, store)).join('；'),
      left: hasLeft(r.monthly_status, related, store),
    };
  });
  return { store_id: store.id, store_code: store.store_code, name: displayName(store), hq: !!ctx.hq, estimated: !!ctx.estimated, rows: sortRows(rows) };
}

/** 依門市代號排序，總部固定最後。 */
export function sortSections(sections: ListSection[]): ListSection[] {
  return [...sections].sort((a, b) => Number(a.hq) - Number(b.hq) || a.store_code.localeCompare(b.store_code));
}

export type ShownSection = ListSection & { total: number };
/** 搜尋員編或姓名：只留下有符合人員的段落與符合的列；total 保留該店人數（不含淡灰的當月離職、調出，使用者 2026-12-29 決定）。 */
export function filterSections(sections: ListSection[], query: string): ShownSection[] {
  const q = query.trim().toLowerCase();
  const out: ShownSection[] = [];
  for (const s of sections) {
    const rows = q ? s.rows.filter((r) => r.employee_code.toLowerCase().includes(q) || r.employee_name.toLowerCase().includes(q)) : s.rows;
    if (q && !rows.length) continue;
    out.push({ ...s, rows, total: activeCount(s.rows) });
  }
  return out;
}

/** 標題人數不含淡灰列（當月離職、調出）。 */
export const activeCount = (rows: { left?: boolean }[]) => rows.filter((r) => !r.left).length;
export const sectionTitle = (s: { store_code: string; name: string; rows: { left?: boolean }[]; total?: number }) => `${s.store_code} ${s.name}（${s.total ?? activeCount(s.rows)} 人）`;
export const LIST_HEADERS = ['員編', '姓名', '當月職位', '入職日期', '正兼職', '藥師', '新人階段', '造成的異動'] as const;
export const HQ_ESTIMATE_NOTE = '總部名單是推算的：以員工主檔的總部人員套用異動，職位等資料是主檔目前值。';
export const listCells = (r: ListRow) => [r.employee_code, r.employee_name, r.position, r.start_date, r.employment, r.pharmacist, r.level, r.movement_text];

/** 匯出列：每段一列標題、一列欄名、人員列，段落間空一列。titleRows 是標題列的索引（合併儲存格用）。 */
export function exportRows(sections: ShownSection[]): { rows: string[][]; titleRows: number[] } {
  const rows: string[][] = [];
  const titleRows: number[] = [];
  for (const s of sections) {
    if (rows.length) rows.push([]);
    titleRows.push(rows.length);
    rows.push([sectionTitle(s) + (s.estimated ? '（推算）' : '')]);
    rows.push([...LIST_HEADERS]);
    for (const r of s.rows) rows.push(listCells(r));
  }
  return { rows, titleRows };
}
