// 第二批 G 組（採購直送門市／部門確認收貨）測試共用工具。
// 帳號：email 一律 gap1g-test-*@example.test，角色代碼 gap1g_*（臨時角色，teardown 刪除；不撞角色矩陣的 vue_workspace_ 前綴）；不呼叫 cleanupM7Users，只清自己的。
// 資料：採購單備註、品號、廠商、庫存位置名稱帶 GAP1G-<runId>- 標記，由 DEV 專用函式 ga_dev_cleanup_gap1g 只清自己的。
// 權限語意與正式區一致：profiles.role 不繞過資料庫權限；店長身分來自 store_managers 名單，部門確認人來自組織主管指派或 ga_dept_receivers。
import crypto from 'node:crypto';
import { adminDb, callFn, stores } from './m7m8-fixtures';
import { clientForCredentials, PERM, uniqueTaxId } from './m7m8-po-fixtures';
import { runIdOrThrow } from './m5-fixtures';


export const GAP1G_EMAIL_PREFIX = 'gap1g-test-';
export const GAP1G_ROLE_PREFIX = 'gap1g_';
export const gap1gName = (suffix: string) => `GAP1G-${runIdOrThrow()}-${suffix}`;
export const taipeiDate = (offsetDays = 0): string => {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const g = (k: string) => parts.find((p) => p.type === k)?.value || '';
  return `${g('year')}-${g('month')}-${g('day')}`;
};

const THREE = [PERM.reviewManage, PERM.txnManage, PERM.partView];
/** 帳號 → 權限（臨時角色）。身分（店長、督導、區經理、部門主管、收貨人）另外用名單與指派建立。 */
export const GAP1G_ACCOUNTS = {
  /** 總務：採購三權限（採購評估管理＋庫存交易管理＋料件查看）＋入口開關＋設備管理與查看＋請款檢視；用來建單、到貨、代確認、放行異常。 */
  ga: [...THREE, PERM.reviewView, PERM.serviceAccess, PERM.equipmentManage, PERM.equipmentView, PERM.payView, PERM.payManage, 'general_affairs.handover.manage'],
  /** 只能看採購評估（不能代確認、放行）。 */
  viewer: [PERM.reviewView, PERM.serviceAccess],
  /** 店長（VW001）。 */
  store_a: [PERM.serviceAccess, 'general_affairs.handover.sign'],
  /** 另一間門市（VW002）的店長。 */
  store_b: [PERM.serviceAccess],
  /** 店長但沒勾入口開關（正式區預設狀態）。 */
  store_noswitch: ['general_affairs.handover.sign'],
  /** 督導與區經理（VW001 名單內，但不是店長）。 */
  sup: [PERM.serviceAccess],
  area: [PERM.serviceAccess],
  /** 部門主管、部門收貨人、與部門無關的人。 */
  dept_mgr: [PERM.serviceAccess],
  dept_recv: [PERM.serviceAccess],
  dept_none: [PERM.serviceAccess],
  /** 只用來匯入並發布測試年曆（工作天函式比對）。 */
  cal: ['organization.calendar.holiday.manage'],
} satisfies Record<string, string[]>;
export type Gap1gKey = keyof typeof GAP1G_ACCOUNTS;
export type Gap1gUser = { key: Gap1gKey; id: string; email: string; password: string; client: any };

async function removeGap1gUsers(): Promise<string[]> {
  const db: any = adminDb();
  const left: string[] = [];
  const { data, error } = await db.from('profiles').select('id,email').like('email', `${GAP1G_EMAIL_PREFIX}%@example.test`);
  if (error) return [`讀取測試帳號失敗：${error.message}`];
  for (const p of data || []) {
    await db.from('ga_dept_receivers').delete().eq('user_id', p.id);
    await db.from('organization_manager_assignments').delete().eq('user_id', p.id);
    await db.from('store_managers').delete().eq('user_id', p.id);
    await db.from('user_roles').delete().eq('user_id', p.id);
    const r = await db.auth.admin.deleteUser(p.id);
    if (r.error) left.push(`刪除帳號 ${p.email} 失敗：${r.error.message}`);
  }
  const roles = await db.from('roles').select('id').like('code', `${GAP1G_ROLE_PREFIX}%`);
  for (const r of roles.data || []) {
    await db.from('role_permissions').delete().eq('role_id', r.id);
    const d = await db.from('roles').delete().eq('id', r.id);
    if (d.error) left.push(`刪除角色失敗：${d.error.message}`);
  }
  return left;
}

export const TEST_DEPT_CODE = 'GAP1G-DEPT';
export async function ensureTestDept(): Promise<string> {
  const db: any = adminDb();
  const ins = await db.from('organization_units').upsert({ code: TEST_DEPT_CODE, name: 'GAP1G 測試部門', type: 'department', status: 'active', sort_order: 9999 }, { onConflict: 'code' }).select('id').single();
  if (ins.error) throw new Error(`建立測試部門失敗：${ins.error.message}`);
  return ins.data.id as string;
}
export async function removeTestDept(): Promise<void> {
  await (adminDb() as any).from('organization_units').delete().eq('code', TEST_DEPT_CODE);
}

export async function setupGap1gUsers(keys: Gap1gKey[], opts: { unitId?: string } = {}): Promise<{ users: Record<string, Gap1gUser>; teardown: () => Promise<string[]> }> {
  const db: any = adminDb();
  const left = await removeGap1gUsers();
  if (left.length) throw new Error(left.join('; '));
  const st = await stores();
  const perm = await db.from('permissions').select('id,code').in('code', [...Object.values(PERM), 'organization.calendar.holiday.manage', 'general_affairs.handover.manage', 'general_affairs.handover.sign']);
  const permId = new Map<string, string>((perm.data || []).map((p: any) => [p.code, p.id]));
  const users: Record<string, Gap1gUser> = {};
  for (const key of keys) {
    const email = `${GAP1G_EMAIL_PREFIX}${key.replace(/_/g, '-')}@example.test`;
    const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `GAP1G ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    const up = await db.from('profiles').update({ role: 'member', job_title: '測試', department: null }).eq('id', uid);
    if (up.error) throw new Error(`profile ${key}：${up.error.message}`);
    const perms = GAP1G_ACCOUNTS[key];
    if (perms.length) {
      const role = await db.from('roles').insert({ code: `${GAP1G_ROLE_PREFIX}${key}`, name: `GAP1G 測試 ${key}`, description: 'GAP1G 第二批 G 組測試臨時角色', is_active: true, is_system: false }).select('id').single();
      if (role.error) throw new Error(`建立角色 ${key}：${role.error.message}`);
      const rp = await db.from('role_permissions').insert(perms.map((c) => ({ role_id: role.data.id, permission_id: permId.get(c), is_allowed: true })));
      if (rp.error) throw new Error(`角色權限 ${key}：${rp.error.message}`);
      const ur = await db.from('user_roles').insert({ user_id: uid, role_id: role.data.id, is_active: true });
      if (ur.error) throw new Error(`user_roles ${key}：${ur.error.message}`);
    }
    const roster = (storeCode: string, roleType: string) => db.from('store_managers').insert({ user_id: uid, store_id: st[storeCode].id, role_type: roleType, is_primary: roleType === 'store_manager' });
    if (key === 'store_a' || key === 'store_noswitch') { const r = await roster('VW001', 'store_manager'); if (r.error) throw new Error(r.error.message); }
    if (key === 'store_b') { const r = await roster('VW002', 'store_manager'); if (r.error) throw new Error(r.error.message); }
    if (key === 'sup') { const r = await roster('VW001', 'supervisor'); if (r.error) throw new Error(r.error.message); }
    if (key === 'area') { const r = await roster('VW001', 'area_manager'); if (r.error) throw new Error(r.error.message); }
    if (opts.unitId && key === 'dept_mgr') {
      const r = await db.from('organization_manager_assignments').insert({ organization_unit_id: opts.unitId, user_id: uid, manager_role: 'manager', is_primary: true, status: 'active', effective_from: taipeiDate(-30) });
      if (r.error) throw new Error(`部門主管指派：${r.error.message}`);
    }
    if (opts.unitId && key === 'dept_recv') {
      const r = await db.from('ga_dept_receivers').insert({ unit_id: opts.unitId, user_id: uid });
      if (r.error) throw new Error(`部門收貨人：${r.error.message}`);
    }
    users[key] = { key, id: uid, email, password, client: await clientForCredentials(email, password) };
  }
  return { users, teardown: removeGap1gUsers };
}

// ------------------------------------------------------------------ 採購資料
export async function seedGap1gVendor(suffix: string) {
  const r = await (adminDb() as any).from('ga_vendors').insert({ name: gap1gName(`V-${suffix}`), vendor_type: 'company', status: 'active', tax_id: uniqueTaxId(), payment_terms: '月結 30 天' }).select('*').single();
  if (r.error) throw new Error(`建立廠商失敗：${r.error.message}`);
  return r.data as any;
}
/** 要建設備卡的品號（01 品類 MONI，一律建卡、不要求序號）。 */
export async function seedGap1gPart(suffix: string, over: Record<string, unknown> = {}) {
  const db: any = adminDb();
  const cat = await db.from('ga_item_categories').select('id').eq('code', 'MONI').single();
  if (cat.error) throw new Error(`找不到品類 MONI：${cat.error.message}`);
  const code = await db.rpc('ga_next_part_code', { p_item_category_id: cat.data.id });
  if (code.error) throw new Error(`取得品號失敗：${code.error.message}`);
  const r = await db.from('ga_parts').insert({ item_category_id: cat.data.id, part_code: code.data, name: gap1gName(suffix), base_unit: '個', specs: {}, tags: [], is_active: true, brand: `GB-${suffix}`, model: `GM-${suffix}`, ...over }).select('*').single();
  if (r.error) throw new Error(`建立品號失敗：${r.error.message}`);
  return r.data as any;
}
export async function seedGap1gLocation(suffix: string) {
  const r = await (adminDb() as any).from('ga_inventory_locations').insert({ code: `GAP1G${crypto.randomBytes(3).toString('hex').toUpperCase()}`, name: gap1gName(suffix), location_type: 'CENTRAL_WAREHOUSE', is_active: true }).select('*').single();
  if (r.error) throw new Error(`建立庫存位置失敗：${r.error.message}`);
  return r.data as any;
}
export const newKey = () => crypto.randomUUID();
export { callFn };

export async function cleanupGap1g(): Promise<string[]> {
  const log: string[] = [];
  const r = await (adminDb() as any).rpc('ga_dev_cleanup_gap1g', { p_marker: `GAP1G-${runIdOrThrow()}-%` });
  if (r.error) return [`ga_dev_cleanup_gap1g：${r.error.message}`];
  const left = await (adminDb() as any).from('ga_purchase_orders').select('id', { count: 'exact', head: true }).like('notes', `GAP1G-${runIdOrThrow()}-%`);
  if (left.count) log.push(`ga_purchase_orders 殘留 ${left.count} 筆`);
  return log;
}
/** 把到貨日往前調（測試超過 5 個工作天用）：同時重算到期日（今天往前 offset 日的到貨日）。 */
export async function backdateConfirmation(id: string, arrivedOn: string, dueOn: string) {
  const r = await (adminDb() as any).from('ga_po_delivery_confirmations').update({ arrived_on: arrivedOn, due_on: dueOn }).eq('id', id);
  if (r.error) throw new Error(`調整到貨日失敗：${r.error.message}`);
}
