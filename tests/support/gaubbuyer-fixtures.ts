import { adminDb } from './m7m8-fixtures';
import { uniqueTaxId } from './m7m8-po-fixtures';
import { cleanupGaib1, gaib1Name } from './gaib1-fixtures';

/**
 * 水電請款依買受人拆單（ga-ub-buyer-split）測試共用工具。
 * 買受人公司一律自建（名稱帶 QA-GAIB1- 標記，由 cleanupGaib1 清除；統編用 uniqueTaxId，會過檢查碼），不依賴 DEV 既有公司；
 * 需要「公司預設」的案例在測試內自己指定預設公司，結束還原（DEV 目前可能沒有預設公司）。
 * 門市對應與加盟店旗標：只動 VW／ZT 測試門市，結束還原。帳單資料用 QA-GAUP- 標記（g46-fixtures）。
 */
let seq = 0;

/** 建立啟用中的測試買受人公司（以 service role 直接寫入）。 */
export async function seedBuyer(suffix: string, over: Record<string, unknown> = {}) {
  const r = await adminDb().from('ga_buyer_companies').insert({
    name: gaib1Name(`GABS-${suffix}${(seq += 1)}`), tax_id: uniqueTaxId(), is_active: true, is_default: false, sort_order: 500 + seq, ...over,
  }).select('*').single();
  if (r.error) throw new Error(`建立測試買受人公司 ${suffix} 失敗：${r.error.message}`);
  return r.data as { id: string; name: string; tax_id: string; is_default: boolean; is_active: boolean; sort_order: number };
}

/** 把某家公司設為預設，傳回還原函式（還原成原本的預設公司，沒有就全部取消預設）。 */
export async function setDefaultBuyer(id: string): Promise<() => Promise<void>> {
  const db = adminDb();
  const cur = await db.from('ga_buyer_companies').select('id').eq('is_default', true);
  if (cur.error) throw new Error(`讀取預設公司失敗：${cur.error.message}`);
  const prev = (cur.data || []).map((x: any) => x.id as string).filter((x: string) => x !== id);
  if (prev.length) {
    const u = await db.from('ga_buyer_companies').update({ is_default: false }).in('id', prev);
    if (u.error) throw new Error(`取消原預設公司失敗：${u.error.message}`);
  }
  const s = await db.from('ga_buyer_companies').update({ is_default: true }).eq('id', id);
  if (s.error) throw new Error(`設定預設公司失敗：${s.error.message}`);
  return async () => {
    await db.from('ga_buyer_companies').update({ is_default: false }).eq('id', id);
    if (prev.length) await db.from('ga_buyer_companies').update({ is_default: true }).in('id', prev);
  };
}

/** 暫時把測試門市標成加盟店，傳回還原函式。 */
export async function setFranchise(storeIds: string[], on = true): Promise<() => Promise<void>> {
  const db = adminDb();
  const cur = await db.from('stores').select('id,is_franchise').in('id', storeIds);
  if (cur.error) throw new Error(`讀取門市失敗：${cur.error.message}`);
  const u = await db.from('stores').update({ is_franchise: on }).in('id', storeIds);
  if (u.error) throw new Error(`設定加盟店旗標失敗：${u.error.message}`);
  const before = (cur.data || []) as Array<{ id: string; is_franchise: boolean }>;
  return async () => {
    for (const b of before) await db.from('stores').update({ is_franchise: b.is_franchise }).eq('id', b.id);
  };
}

/** 清掉這些門市的對應與（測試用）對應事件之外的殘留：只刪對應列（事件不可刪，由公司清除函式帶走）。 */
export async function clearStoreMap(storeIds: string[]) {
  const r = await adminDb().from('ga_buyer_company_stores').delete().in('store_id', storeIds);
  if (r.error) throw new Error(`清除門市對應失敗：${r.error.message}`);
}

/**
 * 在 DEV 執行一段 SQL（回填案例用：直接執行 migration 檔裡的「回填」段落）。環境守衛與套用腳本相同：只解析 .env.development.local，
 * 並確認 supabase CLI 連結的專案是 DEV（ref 以 mjpd 開頭）。SQL 先寫成暫存檔，執行完刪除。
 */
export function runDevSql(sql: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeRequire = require;
  const fs = nodeRequire('node:fs') as typeof import('node:fs');
  const os = nodeRequire('node:os') as typeof import('node:os');
  const path = nodeRequire('node:path') as typeof import('node:path');
  const { spawnSync } = nodeRequire('node:child_process') as typeof import('node:child_process');
  const root = path.resolve(__dirname, '..', '..');
  const guard = nodeRequire('./env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> }; applyDevEnv: (e: Record<string, string>) => void };
  const { env } = guard.assertDevEnvironment({ root });
  guard.applyDevEnv(env);
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
  if (!ref.startsWith('mjpd')) throw new Error('連線目標不是 DEV，停止');
  if (fs.readFileSync(path.join(root, 'supabase/.temp/project-ref'), 'utf8').trim() !== ref) throw new Error('supabase CLI 連結的專案不是 DEV，停止');
  const file = path.join(os.tmpdir(), `gabs-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`);
  fs.writeFileSync(file, sql);
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `supabase db query --linked --file '${file}'`], { cwd: root, encoding: 'utf8' });
    if (r.status) throw new Error(`執行 SQL 失敗：${(r.stderr || r.stdout || '').slice(0, 500)}`);
  } finally {
    try { fs.unlinkSync(file); } catch { /* 暫存檔清不掉不影響測試 */ }
  }
}

/** 取出 DEV migration 主檔裡「回填既有帳單買受人」那一段（可重複執行）。 */
export function backfillSql(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeRequire = require;
  const fs = nodeRequire('node:fs') as typeof import('node:fs');
  const path = nodeRequire('node:path') as typeof import('node:path');
  const text = fs.readFileSync(path.resolve(__dirname, '..', '..', 'supabase/workspace-dev/20261130160000_ga_ub_buyer_split.sql'), 'utf8').replace(/\r/g, '');
  const a = text.indexOf('-- ================================================================ 4. 回填');
  const b = text.indexOf('-- ================================================================ 5.');
  if (a < 0 || b < 0 || b < a) throw new Error('找不到 migration 的回填段落');
  // 只處理帶 QA-GAUP- 標記的測試帳單：真正的回填是全庫一次性的，測試不能動到 DEV 上其他人的帳單。
  return text.slice(a, b).split('b.buyer_company_id IS NULL').join("b.buyer_company_id IS NULL AND b.provider_name LIKE 'QA-GAUP-%'");
}

/**
 * 只在這段時間內把某家公司設為預設，結束立刻還原。DEV 有其他測試同時在建帳單：預設公司會被它們的新帳單帶入，
 * 所以不要整個測試檔都持有預設公司，只在需要「公司預設」語意的那幾個呼叫前後短暫設定。
 */
export async function withDefault<T>(id: string, run: () => Promise<T>): Promise<T> {
  const restore = await setDefaultBuyer(id);
  try {
    return await run();
  } finally {
    await restore();
  }
}

/**
 * 清除買受人測試資料（cleanupGaib1）並回報殘留。測試公司若被其他測試（不是本批的 QA-GAUP 帳單）的帳單參照，
 * 沒辦法刪除，那是對方測試結束後才會釋放的，不算本批的殘留，略過這一項。
 */
export async function cleanupGabs(): Promise<string[]> {
  const log = await cleanupGaib1();
  const rest = log.filter((x) => !x.startsWith('ga_buyer_companies 殘留'));
  if (rest.length === log.length) return log;
  const db = adminDb();
  const left = await db.from('ga_buyer_companies').select('id').like('name', 'QA-GAIB1-%');
  const mine: string[] = [];
  for (const c of (left.data || []) as Array<{ id: string }>) {
    const other = await db.from('ga_utility_bills').select('id', { count: 'exact', head: true }).eq('buyer_company_id', c.id).not('provider_name', 'like', 'QA-GAUP-%');
    const req = await db.from('ga_payment_requests').select('id', { count: 'exact', head: true }).eq('buyer_company_id', c.id);
    if (!(other.count || 0) && !(req.count || 0)) mine.push(c.id);
  }
  return mine.length ? [...rest, `ga_buyer_companies 殘留 ${mine.length} 筆`] : rest;
}
