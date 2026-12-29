import { createRequire } from 'node:module';
import path from 'node:path';
import { adminDb, adminUserId } from './w05-fixtures';

// 藥師服務保證金（PG）測試共用工具。本模組在 DEV 沒有真資料，pgPurge() 整組清空本模組的表與儲存桶；
// 共用表只讀 ZT 測試門市，員編一律 ZTT 開頭的假資料。表與函式見 supabase/workspace-dev/20261228140000_pharmacist_guarantee_core.sql。
export { adminDb, adminUserId };

const nodeRequire = createRequire(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
export const PG_BUCKET = 'pharmacist-guarantee-files';
export const PG_SEED_FROM = '2025-05-01';
export const PG_REGIONS = [
  { key: 'north', name: '北北基桃竹', counties: ['臺北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣'], y1: 5000, y2: 7000 },
  { key: 'south', name: '台南高雄屏東', counties: ['臺南市', '高雄市', '屏東縣'], y1: 2000, y2: 4000 },
];
export const pgCode = (n: number) => `ZTTPG${String(n).padStart(3, '0')}`;
export const pgApproval = (reason = '測試同意') => ({ approver: '測試經理', approved_on: '2026-01-05', reason });

export type PgStore = { id: string; code: string; name: string };
export async function pgStores(): Promise<{ a: PgStore; b: PgStore; c: PgStore }> {
  const { data, error } = await adminDb().from('stores').select('id,store_code,store_name').in('store_code', ['ZT01', 'ZT02', 'ZT03']);
  if (error) throw new Error(`讀取測試門市失敗：${error.message}`);
  const m: Record<string, PgStore> = Object.fromEntries((data || []).map((s: any) => [s.store_code, { id: s.id, code: s.store_code, name: s.store_name }]));
  for (const k of ['ZT01', 'ZT02', 'ZT03']) if (!m[k]) throw new Error(`DEV 缺少測試門市 ${k}`);
  return { a: m.ZT01, b: m.ZT02, c: m.ZT03 };
}

function ok<T>(r: { data: T; error: any }, what: string): T {
  if (r.error) throw new Error(`${what}失敗：${r.error.message}`);
  return r.data;
}

/** 清空本模組所有資料（含儲存桶檔案），金額表還原成種子、版本歸 1。 */
export async function pgPurge() {
  const db = adminDb();
  const wipe = async (table: string, col: string) => ok(await db.from(`pharmacist_guarantee_${table}`).delete().not(col, 'is', null), `清除 ${table} `);
  await wipe('refunds', 'id');
  await wipe('adjustments', 'id');
  await wipe('lines', 'month');
  await wipe('runs', 'month');
  await wipe('contracts', 'id');
  await wipe('events', 'id');
  await wipe('rates', 'id');
  ok(await db.from('pharmacist_guarantee_rates').insert({ effective_from: PG_SEED_FROM, renewal_use_new: false, regions: PG_REGIONS }), '還原金額表');
  ok(await db.from('pharmacist_guarantee_state').update({ row_version: 1, imported_through: null, updated_by: null }).eq('id', 1), '重設版本');
  await removeFiles('');
}
async function removeFiles(prefix: string) {
  const bucket = adminDb().storage.from(PG_BUCKET);
  const list = ok<any[]>(await bucket.list(prefix, { limit: 1000 }), '列出儲存桶');
  const files: string[] = [];
  for (const item of list) {
    const p = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.id) files.push(p);
    else await removeFiles(p);
  }
  if (files.length) ok(await bucket.remove(files), '刪除儲存桶檔案');
}

export async function pgVersion(): Promise<number> {
  return ok<any>(await adminDb().from('pharmacist_guarantee_state').select('row_version').eq('id', 1).single(), '讀取版本').row_version;
}
/** 以目前版本呼叫寫入函式（version 可指定以測衝突）。回傳 supabase 的 { data, error }。 */
export async function pgRpc(fn: string, args: Record<string, unknown> = {}, version?: number): Promise<{ data: any; error: any }> {
  return adminDb().rpc(`workspace_pg_${fn}`, { p_actor: adminUserId(), p_expected_version: version ?? (await pgVersion()), ...args });
}
export async function pgRows(table: string, filter: Record<string, unknown> = {}): Promise<any[]> {
  let q = adminDb().from(`pharmacist_guarantee_${table}`).select('*');
  for (const [k, v] of Object.entries(filter)) q = q.eq(k, v);
  return ok<any[]>(await q.limit(1000), `讀取 ${table} `);
}
export async function pgSeedRateId(): Promise<string> {
  return (await pgRows('rates', { effective_from: PG_SEED_FROM }))[0].id;
}

/** p_contract 樣本：北區 2 年 7,000，2025-05-01 簽約。 */
export async function pgContractInput(n: number, store: PgStore, over: Record<string, unknown> = {}) {
  return {
    employee_code: pgCode(n), employee_name: `測試藥師${n}`, store_id: store.id, store_code: store.code, store_name: store.name,
    region_key: 'north', term_years: 2, sign_date: '2025-05-01', start_month: '2025-05', monthly_amount: 7000, rate_id: await pgSeedRateId(), ...over,
  } as Record<string, any>;
}
export async function pgCreateContract(n: number, store: PgStore, over: Record<string, unknown> = {}) {
  const input = await pgContractInput(n, store, over);
  const r = await pgRpc('contract_create', { p_contract: input });
  return { ...input, id: ok<any>(r, '建立合約').id as string } as Record<string, any> & { id: string };
}
/** 名單明細樣本（預設照合約月額發放）。 */
export function pgLine(c: Record<string, any>, over: Record<string, unknown> = {}) {
  const l = {
    contract_id: c.id, employee_code: c.employee_code, employee_name: c.employee_name, store_id: c.store_id, store_code: c.store_code, store_name: c.store_name,
    base: c.monthly_amount, adjust: 0, status: 'pay', term_no: 1, auto_renewed: false, note: null, ...over,
  } as Record<string, any>;
  if (!('amount' in over)) l.amount = l.base + l.adjust;
  return l;
}
export const pgTotals = (lines: Record<string, any>[]) => ({
  p_total: lines.reduce((s, l) => s + l.amount, 0),
  p_people: new Set(lines.filter((l) => l.amount > 0).map((l) => l.employee_code)).size,
});
export async function pgConfirm(month: string, lines: Record<string, any>[], over: Record<string, unknown> = {}, version?: number) {
  return pgRpc('month_confirm', { p_month: month, p_lines: lines, ...pgTotals(lines), ...over }, version);
}

/** 一般角色（anon 或登入的 admin 測試帳號）連線，用來驗證讀不到、不能執行。 */
export async function pgPublicClient(signedIn: boolean): Promise<any> {
  const { env } = nodeRequire('./env-guard.cjs').assertDevEnvironment({ root: ROOT });
  const { createClient } = nodeRequire('@supabase/supabase-js');
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  if (signedIn) {
    const { email, password } = nodeRequire('./credentials.cjs').getAccount('admin');
    ok(await client.auth.signInWithPassword({ email, password }), '測試帳號登入');
  }
  return client;
}
