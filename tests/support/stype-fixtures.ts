import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import * as XLSX from 'xlsx';
import { TEST_CODE_RANGE, adminDb, adminUserId, runIdOrThrow, w05Code } from './w05-fixtures';

// 員工管理「門市人員／總部人員」（employee-staff-type-spec.md 第 6 節）測試共用工具。
// 資料原則：員編沿用 W05 保留範圍 FKF8xxxx，流水號固定用 50～59（W05 自己用 1～21，不撞）；
// 門市只用 ZT01／ZT02 與 DEV 的總部門市 0000；組織單位代碼帶 STT-<runId>- 前綴；
// 建立的主檔、異動、調店申請、單位都在測試結束時清除，並登錄到 registry 讓 sweeper 做後備清除。

const nodeRequire = createRequire(__filename);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createRegistry } = nodeRequire('./registry.cjs') as {
  createRegistry: (o: { runId: string }) => { record: (e: { table: string; column?: string; values: string[]; note?: string }) => void };
};

export { adminDb, adminUserId, randomUUID };

/** 測試員編：FKF8hhNN，NN = 50 + n（n 0～9）。 */
export function stCode(n: number): string {
  if (n < 0 || n > 9) throw new Error('stCode 只支援 0～9');
  return w05Code('FKF', 50 + n);
}

export const STT_UNIT_PREFIX = 'STT-';
export function unitCode(tag: string): string {
  return `${STT_UNIT_PREFIX}${runIdOrThrow()}-${tag}`;
}

export type StIds = { hq: string; zt01: string; zt02: string };
export async function stIds(): Promise<StIds> {
  const { data, error } = await adminDb().from('stores').select('id,store_code').in('store_code', ['0000', 'ZT01', 'ZT02']);
  if (error) throw new Error(`讀取門市失敗：${error.message}`);
  const m: Record<string, string> = {};
  for (const s of data as { id: string; store_code: string }[]) m[s.store_code] = s.id;
  for (const c of ['0000', 'ZT01', 'ZT02']) if (!m[c]) throw new Error(`DEV 缺少門市 ${c}（0000 由 20261210100500_employee_staff_type_dev_seed.sql 補上）`);
  return { hq: m['0000'], zt01: m.ZT01, zt02: m.ZT02 };
}

/** DEV 既有的有效非公司層單位（GAP1G-DEPT）；沒有就丟錯。 */
export async function realUnit(): Promise<{ id: string; code: string; name: string }> {
  const { data, error } = await adminDb().from('organization_units').select('id,code,name').eq('status', 'active').neq('type', 'company').not('code', 'like', `${STT_UNIT_PREFIX}%`).order('code').limit(1);
  if (error || !data?.length) throw new Error(`DEV 沒有可用的有效單位：${error?.message || ''}`);
  return data[0];
}

export type TempUnits = { active: { id: string; code: string; name: string }; inactive: { id: string; code: string }; company: { id: string; code: string } };
/** 建立三個測試單位：有效部門、停用部門、公司層。 */
export async function createTempUnits(): Promise<TempUnits> {
  const db = adminDb();
  const mk = async (tag: string, type: string, status: string) => {
    const code = unitCode(tag), name = `STT 測試單位 ${tag}`;
    const { data, error } = await db.from('organization_units').insert({ code, name, short_name: tag, type, status, sort_order: 9 }).select('id,code,name').single();
    if (error) throw new Error(`建立測試單位 ${tag} 失敗：${error.message}`);
    return data as { id: string; code: string; name: string };
  };
  return { active: await mk('A', 'department', 'active'), inactive: await mk('X', 'department', 'inactive'), company: await mk('C', 'company', 'active') };
}
export async function purgeTempUnits() {
  const { error } = await adminDb().from('organization_units').delete().like('code', `${STT_UNIT_PREFIX}${runIdOrThrow()}-%`);
  if (error) throw new Error(`清除測試單位失敗：${error.message}`);
}

export async function rowsOf(code: string): Promise<Record<string, any>[]> {
  const { data, error } = await adminDb().from('store_employees').select('*').eq('employee_code', code).order('is_active', { ascending: false }).order('created_at');
  if (error) throw new Error(`讀取主檔失敗：${error.message}`);
  return data || [];
}
export async function activeRow(code: string): Promise<Record<string, any>> {
  const r = (await rowsOf(code)).filter((x) => x.is_active);
  if (r.length !== 1) throw new Error(`${code} 應剛好 1 筆在職列，實際 ${r.length}`);
  return r[0];
}

/** 直接插入主檔列（service role，只限測試員編）；回傳插入後的列（含觸發器結果）。 */
export async function insertMaster(code: string, o: { store_id: string | null; staff_type?: string; org_unit_id?: string | null; name?: string; is_active?: boolean }): Promise<Record<string, any>> {
  if (!TEST_CODE_RANGE.test(code)) throw new Error(`拒絕建立測試範圍外的員編：${code}`);
  const row: Record<string, unknown> = {
    employee_code: code, employee_name: o.name ?? `STT ${code}`, store_id: o.store_id, position: '專員', current_position: '專員', employment_type: 'full_time',
    employment_status: o.is_active === false ? 'resigned' : 'active', is_active: o.is_active !== false, start_date: '2090-01-01',
  };
  if (o.staff_type !== undefined) row.staff_type = o.staff_type;
  if (o.org_unit_id !== undefined) row.org_unit_id = o.org_unit_id;
  const { data, error } = await adminDb().from('store_employees').insert(row).select('*').single();
  if (error) throw new Error(`插入主檔失敗：${error.message}`);
  return data;
}

/** 登錄主檔、異動、調店申請的 id 到 registry（sweeper 後備）。 */
export async function registerStCodes(codes: string[]) {
  const safe = Array.from(new Set(codes)).filter((c) => TEST_CODE_RANGE.test(c));
  if (!safe.length) return;
  const reg = createRegistry({ runId: runIdOrThrow() });
  for (const table of ['employee_movement_history', 'store_employees', 'store_transfer_requests'] as const) {
    const { data } = await adminDb().from(table).select('id').in('employee_code', safe);
    if (data?.length) reg.record({ table, column: 'id', values: data.map((r: any) => String(r.id)), note: `STT ${table}` });
  }
}

/** 測試結束：只刪測試範圍內員編的資料，並清掉本次建立的匯入／新增收據。 */
export async function purgeStCodes(codes: string[], since?: string) {
  const safe = Array.from(new Set(codes)).filter((c) => TEST_CODE_RANGE.test(c));
  const db = adminDb();
  if (safe.length) {
    for (const table of ['store_transfer_requests', 'employee_movement_history', 'monthly_staff_recheck', 'store_employees']) {
      const { error } = await db.from(table).delete().in('employee_code', safe);
      if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
    }
    const { error } = await db.from('monthly_staff_status').delete().in('employee_code', safe).like('year_month', '2099-%');
    if (error) throw new Error(`清除 monthly_staff_status 失敗：${error.message}`);
  }
  if (safe.length) await db.from('workspace_employee_create_requests').delete().in('payload->>employee_code', safe);
  if (since) await db.from('workspace_employee_import_receipts').delete().eq('actor_id', adminUserId()).gte('created_at', since);
}

/** 呼叫資料庫函式，回傳 { data, error 訊息 }（不丟例外，方便斷言錯誤碼）。 */
export async function rpc(fn: string, args: Record<string, unknown>): Promise<{ data: any; error: string }> {
  const r = await adminDb().rpc(fn, args);
  return { data: r.data, error: r.error?.message || '' };
}
export const actor = () => adminUserId();

export function hqWorkbook(rows: unknown[][], header: string[] = ['員編', '姓名', '職位', '到職日期', '單位代碼']): Buffer {
  const sheet = XLSX.utils.aoa_to_sheet([header, ...rows]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '員工資料');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
