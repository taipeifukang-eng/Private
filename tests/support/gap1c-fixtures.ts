// 第一期 C 組（請款六狀態＋使用單位＋費用類別）測試共用小工具：
// 送簽與補完送回時每列請款明細都要有使用單位與費用類別。採購明細預設只帶「設備採購」類別，使用單位要手選（沒有直送門市時）；
// 這裡提供「取任一門市」與「替採購明細補上使用單位」，讓既有請款測試在不改測試意圖下通過新規則。測試資料不新增、不刪除任何門市。
import { adminDb } from './m7m8-fixtures';

let cachedStore: { id: string; code: string } | null = null;
/** DEV 任一間門市（含已閉店者也可；優先營業中）。只讀，不建立。 */
export async function anyStore(): Promise<{ id: string; code: string }> {
  if (cachedStore) return cachedStore;
  const { data, error } = await (adminDb() as any).from('stores').select('id,store_code,is_active').order('is_active', { ascending: false }).order('store_code').limit(1);
  if (error || !data?.length) throw new Error(`找不到可用的門市：${error?.message ?? '空'}`);
  cachedStore = { id: data[0].id, code: data[0].store_code };
  return cachedStore;
}
export async function anyStoreId() {
  return (await anyStore()).id;
}
/** DEV 任一個啟用中的總部部門（organization_units）；DEV 沒有任何啟用中部門時（組織測試清掉了）自建一個 GAP1C-TMP-DEPT，由 removeTmpDepartment 清除。 */
export const TMP_DEPT_CODE = 'GAP1C-TMP-DEPT';
export async function anyDepartmentId(): Promise<string> {
  const db = adminDb() as any;
  const { data, error } = await db.from('organization_units').select('id').eq('status', 'active').order('sort_order').limit(1);
  if (error) throw new Error(`讀取部門失敗：${error.message}`);
  if (data?.length) return data[0].id as string;
  const ins = await db.from('organization_units').upsert({ code: TMP_DEPT_CODE, name: 'GAP1C 測試部門', type: 'department', status: 'active', sort_order: 9999 }, { onConflict: 'code' }).select('id').single();
  if (ins.error) throw new Error(`找不到可用的部門，自建測試部門也失敗：${ins.error.message}`);
  return ins.data.id as string;
}
export async function removeTmpDepartment(): Promise<void> {
  await (adminDb() as any).from('organization_units').delete().eq('code', TMP_DEPT_CODE);
}
/** 費用類別 id（依代碼）。 */
export async function categoryId(code: string): Promise<string> {
  const { data, error } = await (adminDb() as any).from('ga_expense_categories').select('id').eq('code', code).single();
  if (error || !data) throw new Error(`找不到費用類別 ${code}：${error?.message ?? '空'}`);
  return data.id as string;
}
/** 替採購請款明細補上使用單位（門市）；已經有 usage_unit_id 的不動。 */
export async function withDims<T extends Record<string, unknown>>(lines: T[], storeId?: string): Promise<Array<T & { usage_unit_type: string; usage_unit_id: string }>> {
  const id = storeId ?? (await anyStoreId());
  return lines.map((l) => ('usage_unit_id' in l ? (l as any) : { ...l, usage_unit_type: 'STORE', usage_unit_id: id }));
}

// ------------------------------------------------------------------ 測試帳號（全部用 DEV 真實角色，不建立也不刪除角色）
// 不呼叫 cleanupM7Users：那會一次清掉所有 m7m8-test-* 帳號，會害同時在跑的其他測試失敗。本組帳號 email 一律是 gap1c-test-*@example.test，只清自己的。
import crypto from 'node:crypto';
import { clientForCredentials } from './m7m8-po-fixtures';

export const GAP1C_EMAIL_PREFIX = 'gap1c-test-';
export const GAP1C_ROLES = {
  /** 請款管理＋水電管理（可建立、送出水電請款單）。 */
  clerk: 'vue_workspace_gaup_clerk',
  /** 請款管理＋水電檢視（沒有水電管理）：能送財會、退回、標已付款，不能送簽水電單。 */
  accountant: 'vue_workspace_gaup_accountant',
  /** 採購端總務：請款管理＋採購評估管理＋進貨（建立採購單、進貨、採購請款）。 */
  ga45_clerk: 'vue_workspace_ga45_clerk',
  /** 只有請款檢視。 */
  viewer: 'vue_workspace_ga45_viewer',
} as const;
export type Gap1cKey = keyof typeof GAP1C_ROLES;
export type Gap1cUser = { key: Gap1cKey; id: string; email: string; client: any };

async function removeGap1cUsers(): Promise<string[]> {
  const db: any = adminDb();
  const left: string[] = [];
  const { data, error } = await db.from('profiles').select('id,email').like('email', `${GAP1C_EMAIL_PREFIX}%@example.test`);
  if (error) return [`讀取測試帳號失敗：${error.message}`];
  for (const p of data || []) {
    await db.from('user_roles').delete().eq('user_id', p.id);
    const r = await db.auth.admin.deleteUser(p.id);
    if (r.error) left.push(`刪除帳號 ${p.email} 失敗：${r.error.message}`);
  }
  return left;
}
export async function setupGap1cUsers(keys: Gap1cKey[]): Promise<{ users: Record<string, Gap1cUser>; teardown: () => Promise<string[]> }> {
  const db: any = adminDb();
  const left = await removeGap1cUsers();
  if (left.length) throw new Error(left.join('; '));
  const users: Record<string, Gap1cUser> = {};
  for (const key of keys) {
    const email = `${GAP1C_EMAIL_PREFIX}${key.replace(/_/g, '-')}@example.test`;
    const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `GAP1C ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    const up = await db.from('profiles').update({ role: 'member', job_title: '測試', department: null }).eq('id', uid);
    if (up.error) throw new Error(`profile ${key}：${up.error.message}`);
    const role = await db.from('roles').select('id').eq('code', GAP1C_ROLES[key]).maybeSingle();
    if (role.error || !role.data) throw new Error(`DEV 沒有角色 ${GAP1C_ROLES[key]}`);
    const ur = await db.from('user_roles').insert({ user_id: uid, role_id: role.data.id, is_active: true });
    if (ur.error) throw new Error(`user_roles ${key}：${ur.error.message}`);
    users[key] = { key, id: uid, email, client: await clientForCredentials(email, password) };
  }
  return { users, teardown: removeGap1cUsers };
}

// ------------------------------------------------------------------ 水電測試資料（GAP1C- 標記）
// 繳費單位與帳單供應商名稱帶 GAP1C-<runId>-，由 DEV 專用函式 ga_dev_cleanup_gap1c 只清自己的；不用 QA-GAUP-，才不會被同時在跑的其他套件的全域清除刪掉。
import { runIdOrThrow } from './m5-fixtures';
import { mkBill, uniqueTaxId, utilityCategoryId } from './g46-fixtures';

export const gap1cName = (suffix: string) => `GAP1C-${runIdOrThrow()}-${suffix}`;
let pSeq = 0;
let bSeq = 0;
/** 公用事業繳費單位（以 service role 寫入；名稱帶 GAP1C- 標記、統編不重複、有銀行資料）。 */
export async function seedGap1cPayee(suffix: string) {
  const cat = await utilityCategoryId();
  const r = await (adminDb() as any).from('ga_vendors').insert({
    name: gap1cName(`P-${suffix}${(pSeq += 1)}`), vendor_type: 'company', status: 'active', tax_id: uniqueTaxId(), service_category_ids: [cat],
    bank_name: '測試銀行', bank_branch: '測試分行', bank_account: '123-456-789012', bank_account_name: '測試戶名',
  }).select('*').single();
  if (r.error) throw new Error(`建立繳費單位失敗：${r.error.message}`);
  return r.data as any;
}
/** 建立帳單（走 ga_ws_ub_save，以使用者身分）；供應商名稱與識別號碼帶 GAP1C- 標記。 */
export function mkGap1cBill(client: any, over: Record<string, unknown> = {}) {
  return mkBill(client, { provider_name: gap1cName('PRV'), service_identifier: gap1cName(`ID${String(Date.now()).slice(-6)}${String((bSeq += 1)).padStart(4, '0')}`), ...over });
}
export async function cleanupGap1c(): Promise<string[]> {
  const db: any = adminDb();
  const log: string[] = [];
  const r = await db.rpc('ga_dev_cleanup_gap1c', { p_marker: `GAP1C-${runIdOrThrow()}-%` });
  if (r.error) return [`ga_dev_cleanup_gap1c：${r.error.message}`];
  const paths: string[] = r.data?.storage_paths || [];
  if (paths.length) {
    const rm = await db.storage.from('general-affairs-attachments').remove(paths);
    if (rm.error) log.push(`gap1c storage：${rm.error.message}`);
  }
  const left = await db.from('ga_vendors').select('id', { count: 'exact', head: true }).like('name', `GAP1C-${runIdOrThrow()}-%`);
  if (left.count) log.push(`ga_vendors 殘留 ${left.count} 筆`);
  return log;
}
