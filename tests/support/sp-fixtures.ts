import { adminDb, adminUserId } from './w05-fixtures';

// 各督導損益表（SP01）測試共用工具。資料原則：年度只用保留年份 2099；門市只用 DEV 測試門市 ZT01～ZT03；
// 上傳檔名與別名帶 ZTT-SP 標記；測前測後都清除。表與函式見 supabase/workspace-dev/20261219110000_supervisor_pnl_tables.sql。
export { adminDb, adminUserId };
export const SP_YEAR = 2099;
export const SP_ALIAS = 'ZTT-SP01-別名';
export const SP_FILE = 'ZTT-SP01-檔案';

export type SpStore = { id: string; code: string };
export async function spStores(): Promise<{ a: SpStore; b: SpStore; c: SpStore }> {
  const { data, error } = await adminDb().from('stores').select('id,store_code').in('store_code', ['ZT01', 'ZT02', 'ZT03']);
  if (error) throw new Error(`讀取測試門市失敗：${error.message}`);
  const m = Object.fromEntries((data || []).map((s: any) => [s.store_code, { id: s.id, code: s.store_code }]));
  for (const k of ['ZT01', 'ZT02', 'ZT03']) if (!m[k]) throw new Error(`DEV 缺少測試門市 ${k}`);
  return { a: m.ZT01, b: m.ZT02, c: m.ZT03 };
}

/** 清掉保留年份 2099 的所有資料（年度列刪除會連帶刪範本與每店每月），以及測試別名。 */
export async function spPurge() {
  const db = adminDb();
  for (const [table, col, val] of [['supervisor_pnl_uploads', 'year', SP_YEAR], ['supervisor_pnl_locks', 'year', SP_YEAR], ['supervisor_pnl_years', 'year', SP_YEAR], ['supervisor_pnl_store_aliases', 'alias', SP_ALIAS]] as const) {
    const r = await db.from(table).delete().eq(col, val);
    if (r.error) throw new Error(`清除 ${table} 失敗：${r.error.message}`);
  }
}

export const rpc = (fn: string, args: Record<string, unknown>) => adminDb().rpc(fn, args);
export const hqRow = (storeId: string, month: number, daily: number, rev = 1_000_000) => ({
  store_id: storeId, month, hq: { daily_gp: daily, revenue_json: rev, days: 26, gross_margin_pct: 22.5, event_revenue: 0, opening_date: null, is_new: false },
});
export const supRow = (storeId: string, month: number, o: Record<string, unknown> = {}) => ({
  store_id: storeId, month, sup: { daily_gp: 10000, gp_file: 260000, file_days: 26, revenue_file: 1_100_000, revenue_source: 'file', rx_general: 100, rx_chronic: 20, ...o },
});
export async function monthRow(storeId: string, month: number) {
  const { data, error } = await adminDb().from('supervisor_pnl_store_months').select('*').eq('year', SP_YEAR).eq('store_id', storeId).eq('month', month).maybeSingle();
  if (error) throw new Error(error.message);
  return data as any;
}
export async function yearRow() {
  const { data, error } = await adminDb().from('supervisor_pnl_years').select('*').eq('year', SP_YEAR).maybeSingle();
  if (error) throw new Error(error.message);
  return data as any;
}
