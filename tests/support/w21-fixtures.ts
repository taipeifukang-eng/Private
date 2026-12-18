import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { adminDb, adminUserId, runIdOrThrow } from './w05-fixtures';

// W21（補丁 167：調店新建員工主檔帶到職日等欄位）測試共用工具。
// 資料原則：員編只用保留範圍 FK4xxx／FKF4xxxx／FKPT4xx（DEV 真實員編沒有；W05 用 FK8／FK9、W06 用 FK7、P02 用 FK6、W01a 用 FKF9、EH 用 FKF5）；
// 門市只用 ZT01～ZT04 測試門市；調店生效日用保留年份 2099。建立的主檔、異動、調店申請都登錄到 registry（sweeper 後備清除），
// 測試結束再以員編範圍清除。補回腳本（167b）在 DEV 實跑時，只把候選範圍限縮在本範圍的測試員編，不碰 DEV 真實資料。

const nodeRequire = createRequire(__filename);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRegistry } = nodeRequire('./registry.cjs') as {
  createRegistry: (o: { runId: string }) => { record: (e: { table: string; column?: string; values: string[]; note?: string }) => void };
};

export { adminDb, adminUserId, runIdOrThrow };
export const W21_CODE_RANGE = /^(FK4\d{3}|FKF4\d{4}|FKPT4\d{2})$/;
export const ROOT = path.resolve(__dirname, '..', '..');
export const SQL_DIR = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'm9-sql');

function runHash(): number {
  let h = 0;
  for (const ch of runIdOrThrow().split('')) h = (h * 31 + ch.charCodeAt(0)) % 100;
  return h;
}

/** 測試員編。n 為同一個 run 內的流水（FK 0-9、FKF 0-99、FKPT 0-9），桌機與手機 project 用不同 n 區間。 */
export function w21Code(kind: 'FK' | 'FKF' | 'FKPT', n: number): string {
  const h = runHash();
  if (kind === 'FK') return `FK4${String(h).padStart(2, '0')}${n % 10}`;
  if (kind === 'FKF') return `FKF4${String(h).padStart(2, '0')}${String(n % 100).padStart(2, '0')}`;
  return `FKPT4${String((h + n * 7) % 100).padStart(2, '0')}`.slice(0, 7);
}

function assertTestCode(code: string) {
  if (!W21_CODE_RANGE.test(code)) throw new Error(`拒絕操作測試範圍外的員編：${code}`);
}

export async function w21Stores(): Promise<Record<string, string>> {
  const { data, error } = await adminDb().from('stores').select('id,store_code,store_name').in('store_code', ['ZT01', 'ZT02', 'ZT03', 'ZT04']);
  if (error) throw new Error(`讀取測試門市失敗：${error.message}`);
  const map: Record<string, string> = {};
  for (const s of data as { id: string; store_code: string }[]) map[s.store_code] = s.id;
  for (const code of ['ZT01', 'ZT02', 'ZT03', 'ZT04']) if (!map[code]) throw new Error(`DEV 缺少測試門市 ${code}`);
  return map;
}
export async function storeNameOf(storeId: string): Promise<string> {
  const { data } = await adminDb().from('stores').select('store_name').eq('id', storeId).single();
  return data.store_name as string;
}

export type SeedOpts = {
  position?: string;
  type?: 'full_time' | 'part_time';
  active?: boolean;
  status?: string;
  startDate?: string | null;
  birthday?: string | null;
  newbie?: string | null;
  lastPromo?: string | null;
  userId?: string | null;
  lastMovement?: string | null;
};
/** 建立員工主檔列（測試員編範圍）。到職日預設 2090-01-01；要空值請傳 null。 */
export async function seedMaster(code: string, name: string, storeId: string, o: SeedOpts = {}) {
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
      birthday: o.birthday === undefined ? null : o.birthday,
      newbie_level: o.newbie === undefined ? null : o.newbie,
      last_promotion_date: o.lastPromo === undefined ? null : o.lastPromo,
      user_id: o.userId === undefined ? null : o.userId,
      last_movement_date: o.lastMovement === undefined ? null : o.lastMovement,
    })
    .select('id')
    .single();
  if (error) throw new Error(`建立員工主檔失敗：${error.message}`);
  return String(data.id);
}

export async function masterOf(code: string): Promise<Record<string, any>[]> {
  const { data } = await adminDb().from('store_employees').select('*').eq('employee_code', code).order('created_at');
  return data || [];
}
export async function activeRows(code: string): Promise<Record<string, any>[]> {
  return (await masterOf(code)).filter((r) => r.is_active);
}
export async function rowAt(code: string, storeId: string): Promise<Record<string, any>[]> {
  return (await masterOf(code)).filter((r) => r.store_id === storeId);
}
export async function historyOf(code: string): Promise<Record<string, any>[]> {
  const { data } = await adminDb().from('employee_movement_history').select('*').eq('employee_code', code).order('movement_date').order('created_at');
  return data || [];
}

/** 直接寫入一筆異動歷史（觸發器會跟著跑）；等同舊版路由／批次異動只寫歷史的行為。 */
export async function insertMovement(row: { code: string; name: string; store: string; type: string; date: string; old?: string | null; new?: string | null; pharmacist?: boolean | null }) {
  assertTestCode(row.code);
  const { data, error } = await adminDb()
    .from('employee_movement_history')
    .insert({ employee_code: row.code, employee_name: row.name, store_id: row.store, movement_type: row.type, movement_date: row.date, old_value: row.old ?? null, new_value: row.new ?? null, onboarding_is_pharmacist: row.pharmacist ?? null })
    .select('id')
    .single();
  if (error) throw new Error(`寫入異動歷史失敗：${error.message}`);
  return String(data.id);
}

/** 舊版路徑：只寫一筆 store_transfer 異動（不經 workspace_transfer_confirm），新店列由觸發器處理。 */
export async function legacyTransfer(code: string, name: string, fromStore: string, toStore: string, date: string) {
  return insertMovement({ code, name, store: toStore, type: 'store_transfer', date, old: await storeNameOf(fromStore), new: await storeNameOf(toStore) });
}

/** 新版路徑：建立調店申請並以系統管理員身分呼叫 workspace_transfer_confirm。 */
export async function confirmTransfer(code: string, name: string, fromStore: string, toStore: string, date: string) {
  assertTestCode(code);
  const db = adminDb();
  const id = randomUUID();
  const ins = await db.from('store_transfer_requests').insert({ id, employee_code: code, employee_name: name, from_store_id: fromStore, to_store_id: toStore, created_by: adminUserId() });
  if (ins.error) throw new Error(`建立調店申請失敗：${ins.error.message}`);
  const v = await db.rpc('workspace_transfer_snapshot', { p_id: id });
  if (v.error) throw new Error(`取得調店版本失敗：${v.error.message}`);
  const r = await db.rpc('workspace_transfer_confirm', { p_actor: adminUserId(), p_id: id, p_date: date, p_version: v.data });
  return { id, data: r.data, error: r.error as { message: string } | null };
}

/** 找一個目前沒有被任何主檔列使用的 profile id（user_id 測試用）。 */
export async function freeUserIds(n: number): Promise<string[]> {
  const db = adminDb();
  const used = new Set<string>();
  const se = await db.from('store_employees').select('user_id').not('user_id', 'is', null);
  for (const r of se.data || []) used.add(String(r.user_id));
  const pr = await db.from('profiles').select('id').limit(400);
  const out = (pr.data || []).map((r: any) => String(r.id)).filter((id: string) => !used.has(id)).slice(0, n);
  if (out.length < n) throw new Error('DEV 找不到足夠的未使用 profile 當 user_id 測試資料');
  return out;
}

export async function registerW21(codes: string[]) {
  const safe = Array.from(new Set(codes)).filter((c) => W21_CODE_RANGE.test(c));
  if (!safe.length) return;
  const db = adminDb();
  const reg = createRegistry({ runId: runIdOrThrow() });
  for (const table of ['employee_movement_history', 'store_employees', 'store_transfer_requests'] as const) {
    const { data } = await db.from(table).select('id').in('employee_code', safe);
    if (data?.length) reg.record({ table, column: 'id', values: data.map((r: any) => String(r.id)), note: `W21 ${table}` });
  }
}

/** 測試結束：只刪測試範圍內員編的資料（調店確認紀錄隨申請 cascade 清除）。 */
export async function purgeW21(codes: string[]) {
  const safe = Array.from(new Set(codes)).filter((c) => W21_CODE_RANGE.test(c));
  if (!safe.length) return;
  const db = adminDb();
  for (const table of ['store_transfer_requests', 'employee_movement_history', 'store_employees']) {
    const { error } = await db.from(table).delete().in('employee_code', safe);
    if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
  }
  const { error } = await db.from('monthly_staff_status').delete().in('employee_code', safe).like('year_month', '2099-%');
  if (error) throw new Error(`清除 monthly_staff_status 失敗：${error.message}`);
  await db.from('monthly_staff_recheck').delete().in('employee_code', safe);
}

// ---- 以 supabase CLI 在 DEV 實跑 SQL 檔（只連 DEV；守衛通過才執行）----
export function assertDevCli() {
  const guard = nodeRequire('./env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
  const { env } = guard.assertDevEnvironment({ root: ROOT });
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
  if (!ref.startsWith('mjpd')) throw new Error('連線目標不是 DEV，停止');
  const linked = fs.readFileSync(path.join(ROOT, 'supabase', '.temp', 'project-ref'), 'utf8').trim();
  if (linked !== ref) throw new Error('supabase CLI 連結的專案不是 DEV，停止');
}
export function runSqlFile(file: string): { status: number | null; out: string } {
  assertDevCli();
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `supabase db query --linked --file "${file}"`], { cwd: ROOT, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
export function runSqlText(sql: string): { status: number | null; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w21-'));
  const file = path.join(dir, 'q.sql');
  fs.writeFileSync(file, sql);
  try {
    return runSqlFile(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
/** 查詢結果（supabase db query 的 JSON rows）。 */
export function queryRows(sql: string): Record<string, any>[] {
  const r = runSqlText(sql);
  const a = r.out.indexOf('{');
  const b = r.out.lastIndexOf('}');
  if (r.status || a < 0 || b < a) throw new Error(`查詢失敗：${r.out.slice(0, 500)}`);
  return JSON.parse(r.out.slice(a, b + 1)).rows as Record<string, any>[];
}
export function sqlFile(name: string): string {
  return fs.readFileSync(path.join(SQL_DIR, name), 'utf8');
}
