import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { adminDb, adminUserId, runIdOrThrow } from './w05-fixtures';
import { assertDevCli, queryRows, runSqlFile, runSqlText, sqlFile, SQL_DIR, ROOT } from './w21-fixtures';
import { markInitialized, unmarkInitialized } from './init-mark';

// W22（補丁 168：升職更新主檔的時點改為「最後初始化月份月底」，使用者決定 U2：所有營業門市都建了才算）測試共用工具。
// 其他補丁（166 健檢、167 調店）的測試需要「已初始化月份」時，直接 import 這裡的 seedInitializedMonth。
//
// 重點觀念：
//   * 基準日 D 是「全域」狀態（取決於 DEV 的 monthly_staff_status），不是測試能自己決定的。DEV 現況 M＝2026-09（只有 3 家門市有 2026-10 以前的名單），
//     所以 D 的邊界測試一律以「目前的 D」為基準算日期（D 當天、D 後一天），不寫死日期。
//   * 要讓 D 前進（初始化下一個月後主檔才更新）時，用 seedInitializedMonth：替「上個月有名單的每一家營業門市」各補一列佔位名單，
//     M 就前進一個月；部分門市版本（exceptStoreCodes）用來驗證 U2：只有部分門市建了，M 不會前進。
//   * 佔位名單用保留員編 FKF3xxxx，建立後登錄到 registry（sweeper 後備清除），測試結束一定要呼叫 handle.cleanup() 或 purgeW22。
//   * 員編只用保留範圍 FK3xxx／FKF3xxxx／FKPT3xx（DEV 真實員編沒有；W21 用 FK4／FKF4／FKPT4、W05 用 FK8／FK9、W06 用 FK7、P02 用 FK6、EH 用 FKF5、W01a 用 FKF9）；
//     門市只用 ZT01～ZT04 測試門市；2099 年是保留年份（不會影響 M，因為 M 只看台北本月以前）。
//   * D 是全域狀態，會改變 D 的測試必須 serial（test.describe.configure({ mode: 'serial' })），且結束一定還原。

const nodeRequire = createRequire(__filename);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRegistry } = nodeRequire('./registry.cjs') as {
  createRegistry: (o: { runId: string }) => { record: (e: { table: string; column?: string; values: string[]; note?: string }) => void };
};

export { adminDb, adminUserId, runIdOrThrow, assertDevCli, queryRows, runSqlFile, runSqlText, sqlFile, SQL_DIR, ROOT };
export const W22_CODE_RANGE = /^(FK3\d{3}|FKF3\d{4}|FKPT3\d{2})$/;
/** 佔位名單（讓月份看起來「這家門市已初始化」）專用員編。 */
export const W22_SEED_CODE_RANGE = /^FKF39\d{3}$/;

function runHash(): number {
  let h = 0;
  for (const ch of runIdOrThrow().split('')) h = (h * 31 + ch.charCodeAt(0)) % 100;
  return h;
}

/** 測試員編。n 為同一個 run 內的流水（FK 0-9、FKF 0-99、FKPT 0-9），桌機與手機 project 用不同 n 區間。 */
export function w22Code(kind: 'FK' | 'FKF' | 'FKPT', n: number): string {
  const h = runHash();
  if (kind === 'FK') return `FK3${String(h).padStart(2, '0')}${n % 10}`;
  if (kind === 'FKF') return `FKF3${String(h).padStart(2, '0')}${String(n % 100).padStart(2, '0')}`;
  return `FKPT3${String((h + n * 7) % 100).padStart(2, '0')}`.slice(0, 7);
}
function assertTestCode(code: string) {
  if (!W22_CODE_RANGE.test(code) && !W22_SEED_CODE_RANGE.test(code)) throw new Error(`拒絕操作測試範圍外的員編：${code}`);
}

// ---------- 日期工具（全部以 YYYY-MM／YYYY-MM-DD 字串運算，不受時區影響）----------
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function taipeiToday(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
}
export function taipeiMonth(): string {
  return taipeiToday().slice(0, 7);
}

// ---------- 基準日 ----------
export type CutoffInfo = { month: string | null; cutoff: string | null };
/** 讀 DEV 目前的 M 與基準日 D（透過 workspace_last_initialized_month／workspace_master_position_cutoff）。 */
export async function cutoffInfo(): Promise<CutoffInfo> {
  const db = adminDb();
  const m = await db.rpc('workspace_last_initialized_month');
  if (m.error) throw new Error(`workspace_last_initialized_month 失敗：${m.error.message}`);
  const d = await db.rpc('workspace_master_position_cutoff');
  if (d.error) throw new Error(`workspace_master_position_cutoff 失敗：${d.error.message}`);
  return { month: (m.data as string | null) ?? null, cutoff: (d.data as string | null) ?? null };
}

export async function w22Stores(): Promise<Record<string, string>> {
  const { data, error } = await adminDb().from('stores').select('id,store_code').in('store_code', ['ZT01', 'ZT02', 'ZT03', 'ZT04']);
  if (error) throw new Error(`讀取測試門市失敗：${error.message}`);
  const map: Record<string, string> = {};
  for (const s of data as { id: string; store_code: string }[]) map[s.store_code] = s.id;
  for (const code of ['ZT01', 'ZT02']) if (!map[code]) throw new Error(`DEV 缺少測試門市 ${code}`);
  return map;
}
export async function storeNameOf(storeId: string): Promise<string> {
  const { data } = await adminDb().from('stores').select('store_name').eq('id', storeId).single();
  return data.store_name as string;
}

// ---------- 已初始化月份（佔位名單）----------
export type InitializedMonth = {
  month: string;
  /** 這次替哪些門市補了佔位名單（store id） */
  seededStores: string[];
  /** 依 exceptStoreCodes 刻意沒補的門市（store id） */
  skippedStores: string[];
  /** 補上剩下的門市（用於「部分門市先建、之後補齊」的兩段式測試） */
  fill: (storeCodes?: string[]) => Promise<string[]>;
  /** 刪掉這個 handle 建立的所有佔位名單（D 回到原狀）。可重複呼叫。 */
  cleanup: () => Promise<void>;
};

let seq = 0;
function seedCode(): string {
  seq += 1;
  const n = (runHash() * 37 + seq) % 1000;
  return `FKF39${String(n).padStart(3, '0')}`;
}

/** 這個月份「應該有名單」的營業門市：上個月有名單列的營業門市（stores.is_active、store_code<>'0000'）。 */
export async function expectedStoresForMonth(month: string): Promise<{ id: string; store_code: string }[]> {
  const prev = addMonths(month, -1);
  const db = adminDb();
  const { data: prevRows, error } = await db.from('monthly_staff_status').select('store_id').eq('year_month', prev).limit(5000);
  if (error) throw new Error(`讀取 ${prev} 名單失敗：${error.message}`);
  const ids = Array.from(new Set((prevRows || []).map((r: any) => String(r.store_id))));
  if (!ids.length) return [];
  const st = await db.from('stores').select('id,store_code,is_active').in('id', ids);
  if (st.error) throw new Error(`讀取門市失敗：${st.error.message}`);
  return (st.data as { id: string; store_code: string; is_active: boolean }[]).filter((s) => s.is_active && s.store_code !== '0000').map((s) => ({ id: s.id, store_code: s.store_code }));
}

/** 這個月份「應該有名單、但目前還沒有」的營業門市（seedInitializedMonth 會替它們補佔位名單）。 */
export async function storesMissingMonth(month: string): Promise<{ id: string; store_code: string }[]> {
  const expected = await expectedStoresForMonth(month);
  if (!expected.length) return [];
  const existing = await adminDb().from('monthly_staff_status').select('store_id').eq('year_month', month).in('store_id', expected.map((s) => s.id));
  const has = new Set((existing.data || []).map((r: any) => String(r.store_id)));
  return expected.filter((s) => !has.has(s.id));
}

// 補丁 188：佔位名單寫入前要有初始化標記；只記下本程序新增的標記，清佔位名單時一併刪掉（不動原本就有的）。
const seedMarks: { storeId: string; month: string }[] = [];
async function markSeedMonth(storeId: string, month: string): Promise<void> {
  const found = await adminDb().from('monthly_store_initializations').select('store_id').eq('store_id', storeId).eq('year_month', month);
  if (found.error) throw new Error(`讀取初始化標記失敗：${found.error.message}`);
  if (found.data?.length) return;
  await markInitialized(adminDb(), storeId, month);
  seedMarks.push({ storeId, month });
}

export async function insertSeedRow(storeId: string, month: string): Promise<string> {
  const [y, m] = month.split('-').map(Number);
  const dim = new Date(y, m, 0).getDate();
  const code = seedCode();
  assertTestCode(code);
  await markSeedMonth(storeId, month);
  const { data, error } = await adminDb()
    .from('monthly_staff_status')
    .insert({
      year_month: month,
      store_id: storeId,
      employee_code: code,
      employee_name: 'W22 佔位名單',
      position: '專員',
      employment_type: 'full_time',
      is_pharmacist: false,
      monthly_status: 'full_month',
      work_days: dim,
      total_days_in_month: dim,
      work_hours: null,
      status: 'draft',
    })
    .select('id')
    .single();
  if (error) throw new Error(`建立佔位名單失敗：${error.message}`);
  try {
    createRegistry({ runId: runIdOrThrow() }).record({ table: 'monthly_staff_status', column: 'id', values: [String(data.id)], note: 'W22 佔位名單' });
  } catch {
    /* registry 只是後備 */
  }
  return String(data.id);
}

/**
 * 讓某個月份成為「已初始化月份」：替「上個月有名單的每一家營業門市」各補一列佔位名單，M 因此前進到該月。
 * month 預設為「目前 M 的下一個月」，且不可晚於台北本月（M 只看台北本月以前，晚於本月的名單不算）。
 * 要驗證 U2 的「只有部分門市」情境：exceptStoreCodes 指定刻意不補的門市代碼，之後再呼叫 handle.fill() 補齊。
 * 沒有任何門市在上個月有名單（例如 DEV 完全沒資料）時，只補一家測試門市 ZT01，月份視為第一個有名單的月份。
 */
export async function seedInitializedMonth(opts: { month?: string; exceptStoreCodes?: string[] } = {}): Promise<InitializedMonth> {
  const base = await cutoffInfo();
  const month = opts.month ?? (base.month ? addMonths(base.month, 1) : addMonths(taipeiMonth(), -1));
  if (month > taipeiMonth()) throw new Error(`seedInitializedMonth：${month} 晚於台北本月 ${taipeiMonth()}，不會讓 M 前進`);
  const except = new Set(opts.exceptStoreCodes ?? []);
  let expected = await expectedStoresForMonth(month);
  if (!expected.length) {
    const zt = await w22Stores();
    expected = [{ id: zt.ZT01, store_code: 'ZT01' }];
  }
  const existing = await adminDb().from('monthly_staff_status').select('store_id').eq('year_month', month).in('store_id', expected.map((s) => s.id));
  const has = new Set((existing.data || []).map((r: any) => String(r.store_id)));
  const seededRows: { id: string; store: string }[] = [];
  const seededStores: string[] = [];
  const skippedStores: string[] = [];
  const fillTargets = expected.filter((s) => !has.has(s.id));
  for (const s of fillTargets) {
    if (except.has(s.store_code)) {
      skippedStores.push(s.id);
      continue;
    }
    seededRows.push({ id: await insertSeedRow(s.id, month), store: s.id });
    seededStores.push(s.id);
  }
  const handle: InitializedMonth = {
    month,
    seededStores,
    skippedStores,
    fill: async (codes) => {
      const filled: string[] = [];
      for (const s of fillTargets) {
        if (!skippedStores.includes(s.id)) continue;
        if (codes && !codes.includes(s.store_code)) continue;
        seededRows.push({ id: await insertSeedRow(s.id, month), store: s.id });
        seededStores.push(s.id);
        skippedStores.splice(skippedStores.indexOf(s.id), 1);
        filled.push(s.id);
      }
      return filled;
    },
    cleanup: async () => {
      const ids = seededRows.splice(0).map((r) => r.id);
      if (!ids.length) return;
      const { error } = await adminDb().from('monthly_staff_status').delete().in('id', ids);
      if (error) throw new Error(`清除佔位名單失敗：${error.message}`);
      await unmarkSeedMonths();
    },
  };
  return handle;
}

/** 後備清除：刪掉所有佔位員編（FKF39xxx）的名單列。 */
export async function purgeSeedRows() {
  const db = adminDb();
  const { data } = await db.from('monthly_staff_status').select('id,employee_code').like('employee_code', 'FKF39%').limit(2000);
  const ids = (data || []).filter((r: any) => W22_SEED_CODE_RANGE.test(String(r.employee_code))).map((r: any) => String(r.id));
  if (ids.length) {
    const { error } = await db.from('monthly_staff_status').delete().in('id', ids);
    if (error) throw new Error(`清除佔位名單失敗：${error.message}`);
  }
  await unmarkSeedMonths();
}

async function unmarkSeedMonths(): Promise<void> {
  for (const m of seedMarks.splice(0)) await unmarkInitialized(adminDb(), m.storeId, m.month);
}

// ---------- 員工主檔／異動／升職 ----------
export type SeedMasterOpts = {
  position?: string;
  type?: 'full_time' | 'part_time';
  active?: boolean;
  status?: string;
  startDate?: string | null;
  lastPromo?: string | null;
  newbie?: string | null;
};
export async function seedMaster(code: string, name: string, storeId: string, o: SeedMasterOpts = {}) {
  assertTestCode(code);
  const { data, error } = await adminDb()
    .from('store_employees')
    .insert({
      employee_code: code,
      employee_name: name,
      store_id: storeId,
      position: o.position ?? '專員',
      current_position: o.position ?? '專員',
      employment_type: o.type ?? 'full_time',
      employment_status: o.status ?? 'active',
      is_active: o.active ?? true,
      start_date: o.startDate === undefined ? '2090-01-01' : o.startDate,
      last_promotion_date: o.lastPromo === undefined ? null : o.lastPromo,
      newbie_level: o.newbie === undefined ? null : o.newbie,
    })
    .select('id')
    .single();
  if (error) throw new Error(`建立員工主檔失敗：${error.message}`);
  return String(data.id);
}
export async function masterOf(code: string): Promise<Record<string, any>[]> {
  const { data } = await adminDb().from('store_employees').select('*').eq('employee_code', code).order('is_active', { ascending: false }).order('created_at');
  return data || [];
}
export async function historyOf(code: string): Promise<Record<string, any>[]> {
  const { data } = await adminDb().from('employee_movement_history').select('*').eq('employee_code', code).order('movement_date').order('created_at');
  return data || [];
}

/** 直接寫入一筆異動歷史（舊觸發器會跟著跑）；等同舊版路由只寫歷史的行為。 */
export async function insertMovement(row: { code: string; name: string; store: string; type: string; date: string; old?: string | null; new?: string | null; notes?: string | null; pharmacist?: boolean | null }) {
  assertTestCode(row.code);
  const { data, error } = await adminDb()
    .from('employee_movement_history')
    .insert({ employee_code: row.code, employee_name: row.name, store_id: row.store, movement_type: row.type, movement_date: row.date, old_value: row.old ?? null, new_value: row.new ?? null, notes: row.notes ?? null, created_by: adminUserId(), onboarding_is_pharmacist: row.pharmacist ?? null })
    .select('id')
    .single();
  if (error) throw new Error(`寫入異動歷史失敗：${error.message}`);
  return String(data.id);
}

/** 走資料庫儲存升職（workspace_promotion_save）：與新版升職頁相同的函式。 */
export async function promotionSave(storeId: string, rows: { employee_code: string; employee_name: string; position: string; effective_date: string; newbie_level?: string; notes?: string }[]) {
  const db = adminDb();
  const payload = rows.map((r) => ({ newbie_level: '', notes: '', ...r }));
  const snap = await db.rpc('workspace_promotion_snapshot', { p_store: storeId, p_rows: payload });
  if (snap.error) throw new Error(`workspace_promotion_snapshot 失敗：${snap.error.message}`);
  const res = await db.rpc('workspace_promotion_save', { p_actor: adminUserId(), p_request: randomUUID(), p_store: storeId, p_rows: payload, p_expected: snap.data });
  return { data: res.data as Record<string, any> | null, error: res.error as { message: string } | null };
}
export async function movementUpdate(id: string, fields: Record<string, unknown>) {
  const r = await adminDb().rpc('workspace_movement_update', { p_actor: adminUserId(), p_id: id, p_fields: fields });
  return { data: r.data as Record<string, any> | null, error: r.error as { message: string } | null };
}
export async function movementDelete(id: string) {
  const r = await adminDb().rpc('workspace_movement_delete', { p_actor: adminUserId(), p_id: id });
  return { data: r.data as Record<string, any> | null, error: r.error as { message: string } | null };
}
export async function syncMaster(code: string): Promise<boolean> {
  const r = await adminDb().rpc('workspace_employee_master_position_sync', { p_code: code });
  if (r.error) throw new Error(`position_sync 失敗：${r.error.message}`);
  return r.data as boolean;
}
export async function syncAll(): Promise<number> {
  const r = await adminDb().rpc('workspace_employee_master_position_sync_all');
  if (r.error) throw new Error(`position_sync_all 失敗：${r.error.message}`);
  return r.data as number;
}
export async function candidates(): Promise<string[]> {
  const r = await adminDb().rpc('workspace_employee_master_position_candidates');
  if (r.error) throw new Error(`position_candidates 失敗：${r.error.message}`);
  return (r.data as string[]) || [];
}

// ---------- 登錄與清除 ----------
export async function registerW22(codes: string[]) {
  const safe = Array.from(new Set(codes)).filter((c) => W22_CODE_RANGE.test(c));
  if (!safe.length) return;
  const db = adminDb();
  const reg = createRegistry({ runId: runIdOrThrow() });
  for (const table of ['employee_movement_history', 'store_employees', 'monthly_staff_recheck', 'monthly_staff_adjustment_log', 'store_transfer_requests'] as const) {
    const { data } = await db.from(table).select('id').in('employee_code', safe);
    if (data?.length) reg.record({ table, column: 'id', values: data.map((r: any) => String(r.id)), note: `W22 ${table}` });
  }
}

/** 測試結束：只刪測試員編範圍的資料、佔位名單，與 2099 年保留月份的測試門市名單。 */
export async function purgeW22(codes: string[], stores: string[] = []) {
  const safe = Array.from(new Set(codes)).filter((c) => W22_CODE_RANGE.test(c));
  const db = adminDb();
  if (safe.length) {
    for (const table of ['store_transfer_requests', 'monthly_staff_adjustment_log', 'monthly_staff_recheck', 'employee_movement_history', 'store_employees']) {
      const { error } = await db.from(table).delete().in('employee_code', safe);
      if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
    }
    const { error } = await db.from('monthly_staff_status').delete().in('employee_code', safe).like('year_month', '2099-%');
    if (error) throw new Error(`清除 monthly_staff_status 失敗：${error.message}`);
  }
  if (stores.length) {
    for (const table of ['monthly_staff_status', 'monthly_store_summary']) {
      const { error } = await db.from(table).delete().in('store_id', stores).like('year_month', '2099-%');
      if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
    }
  }
  await purgeSeedRows();
}

export async function purgeReceipts(since: string, stores: string[]) {
  const db = adminDb();
  await db.from('workspace_movement_requests').delete().eq('actor_id', adminUserId()).gte('created_at', since);
  if (stores.length) await db.from('workspace_promotion_requests').delete().in('store_id', stores).gte('created_at', since);
}
