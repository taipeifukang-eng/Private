import { markInitialized } from './init-mark';
import { randomBytes } from 'node:crypto';
import { adminDb, adminUserId } from './w05-fixtures';

// 員工管理「名單預覽」劇本（RP01）共用工具。
// 資料原則：員編只用 FKF63### 範圍（FKF+5 碼，符合員編規則）；門市只用測試門市 ZT01／ZT02；月份用 DEV 真實資料推出的「基準月 L」「L+1」「L+2」，
// 只寫入「真實月份 × 測試門市 × 測試員編」，開始前確認這些組合原本是空的（不是就中止），結束後全部清除。
// 臨時帳號與角色帶 rpc-test- ／ rpc_test_ 前綴（DEV 沒有人用，與 role-matrix 不撞名；開始前再檢查一次）。

export { adminDb, adminUserId };
export const RP_CODE_RE = /^FKF6[34]\d{3}$/; // FKF63### 門市劇本；FKF64### 總部劇本
export const rpCode = (n: number) => `FKF63${String(n).padStart(3, '0')}`;
export const rpAssert = (code: string) => {
  if (!RP_CODE_RE.test(code)) throw new Error(`拒絕操作測試範圍外的員編：${code}`);
};

export type ZtStores = Record<'ZT01' | 'ZT02', { id: string; code: string; name: string }>;
export async function rpStores(): Promise<ZtStores> {
  const { data, error } = await adminDb().from('stores').select('id,store_code,store_name').in('store_code', ['ZT01', 'ZT02']);
  if (error) throw new Error(`讀取測試門市失敗：${error.message}`);
  const m: Record<string, any> = {};
  for (const s of data as any[]) m[s.store_code] = { id: s.id, code: s.store_code, name: s.store_name };
  for (const k of ['ZT01', 'ZT02']) if (!m[k]) throw new Error(`DEV 缺少測試門市 ${k}`);
  return m as ZtStores;
}

export const dimOf = (month: string) => new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
export const addMonth = (month: string, n: number) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

export async function rpMaster(code: string, name: string, storeId: string, o: { position?: string; pharmacist?: boolean; start_date?: string | null } = {}): Promise<string> {
  rpAssert(code);
  const position = o.position ?? '專員';
  const { data, error } = await adminDb().from('store_employees').insert({
    employee_code: code, employee_name: name, store_id: storeId, position, current_position: position, employment_type: 'full_time',
    is_pharmacist: o.pharmacist ?? false, employment_status: 'active', is_active: true, start_date: o.start_date === undefined ? '2020-01-01' : o.start_date, staff_type: 'store',
  }).select('id').single();
  if (error) throw new Error(`建立員工主檔 ${code} 失敗：${error.message}`);
  return String(data.id);
}

export async function rpRoster(storeId: string, month: string, code: string, name: string, o: { position?: string; pharmacist?: boolean } = {}) {
  rpAssert(code);
  const dim = dimOf(month);
  await markInitialized(adminDb(), storeId, month);
  const { error } = await adminDb().from('monthly_staff_status').insert({
    year_month: month, store_id: storeId, employee_code: code, employee_name: name, position: o.position ?? '專員', employment_type: 'full_time',
    is_pharmacist: o.pharmacist ?? false, monthly_status: 'full_month', work_days: dim, total_days_in_month: dim, work_hours: 0, status: 'confirmed', start_date: '2020-01-01',
  });
  if (error) throw new Error(`建立名單列 ${code} 失敗：${error.message}`);
}

export async function rpSummary(storeId: string, month: string, total: number) {
  await markInitialized(adminDb(), storeId, month);
  const { error } = await adminDb().from('monthly_store_summary').insert({ year_month: month, store_id: storeId, total_employees: total, confirmed_count: total, store_status: 'confirmed' });
  if (error) throw new Error(`建立門市月摘要失敗：${error.message}`);
}

export async function rpHistory(code: string, name: string, storeId: string, type: string, date: string, extra: { old?: string; new?: string } = {}): Promise<string> {
  rpAssert(code);
  const { data, error } = await adminDb().from('employee_movement_history').insert({
    employee_code: code, employee_name: name, store_id: storeId, movement_type: type, movement_date: date, old_value: extra.old ?? null, new_value: extra.new ?? null, created_by: adminUserId(),
  }).select('id').single();
  if (error) throw new Error(`寫入異動 ${code} 失敗：${error.message}`);
  return String(data.id);
}

const MONTH_TABLES = ['monthly_staff_adjustment_log', 'monthly_staff_recheck', 'monthly_staff_status', 'monthly_store_summary'] as const;

/** 開始前守衛：測試門市在這些月份必須完全沒有名單相關資料，我們的員編也必須完全不存在。不空就丟錯（不刪任何東西）。 */
export async function rpGuard(storeIds: string[], months: string[]) {
  const db = adminDb();
  for (const t of MONTH_TABLES) {
    const { count, error } = await db.from(t).select('id', { count: 'exact', head: true }).in('store_id', storeIds).in('year_month', months);
    if (error) throw new Error(`檢查 ${t} 失敗：${error.message}`);
    if (count) throw new Error(`${t} 在測試門市 × ${months.join('、')} 已有 ${count} 筆資料，劇本中止（不可覆蓋）`);
  }
  for (const t of ['store_employees', 'employee_movement_history']) {
    const { count, error } = await db.from(t).select('id', { count: 'exact', head: true }).like('employee_code', 'FKF63%');
    if (error) throw new Error(`檢查 ${t} 失敗：${error.message}`);
    if (count) throw new Error(`${t} 已有 ${count} 筆 FKF63 員編資料，劇本中止（先確認是誰留下的）`);
  }
  const runs = await db.from('monthly_init_runs').select('id', { count: 'exact', head: true }).in('year_month', months);
  if (runs.error) throw new Error(`檢查 monthly_init_runs 失敗：${runs.error.message}`);
  if (runs.count) throw new Error(`monthly_init_runs 在 ${months.join('、')} 已有 ${runs.count} 筆，劇本中止`);
}

/** 清除：只刪測試門市 × 測試月份、FKF63 員編與我們留下的初始化紀錄。 */
export async function rpPurge(storeIds: string[], months: string[]) {
  const db = adminDb();
  const err: string[] = [];
  const hist = await db.from('employee_movement_history').select('id').like('employee_code', 'FKF63%');
  const hid = (hist.data || []).map((r: any) => r.id);
  if (hid.length) {
    const a = await db.from('workspace_promotion_activation').delete().in('history_id', hid);
    if (a.error) err.push(`workspace_promotion_activation: ${a.error.message}`);
  }
  for (const t of ['monthly_staff_adjustment_log', 'monthly_staff_recheck']) {
    const a = await db.from(t).delete().like('employee_code', 'FKF63%');
    if (a.error) err.push(`${t}: ${a.error.message}`);
  }
  for (const t of MONTH_TABLES) {
    const a = await db.from(t).delete().in('store_id', storeIds).in('year_month', months);
    if (a.error) err.push(`${t}: ${a.error.message}`);
  }
  for (const t of ['store_transfer_requests', 'employee_movement_history', 'store_employees']) {
    const a = await db.from(t).delete().like('employee_code', 'FKF63%');
    if (a.error) err.push(`${t}: ${a.error.message}`);
  }
  const runs = await db.from('monthly_init_runs').delete().in('year_month', months);
  if (runs.error) err.push(`monthly_init_runs: ${runs.error.message}`);
  if (err.length) throw new Error(`清除失敗：${err.join('；')}`);
}

/** 清除後確認：全部 0 筆。回傳殘留說明（空陣列代表乾淨）。 */
export async function rpLeftovers(storeIds: string[], months: string[]): Promise<string[]> {
  const db = adminDb();
  const left: string[] = [];
  for (const t of MONTH_TABLES) {
    const { count } = await db.from(t).select('id', { count: 'exact', head: true }).in('store_id', storeIds).in('year_month', months);
    if (count) left.push(`${t}:${count}`);
  }
  for (const t of ['store_employees', 'employee_movement_history', 'monthly_staff_status', 'monthly_staff_adjustment_log', 'monthly_staff_recheck', 'store_transfer_requests']) {
    const { count } = await db.from(t).select('id', { count: 'exact', head: true }).like('employee_code', 'FKF63%');
    if (count) left.push(`${t}(員編):${count}`);
  }
  const runs = await db.from('monthly_init_runs').select('id', { count: 'exact', head: true }).in('year_month', months);
  if (runs.count) left.push(`monthly_init_runs:${runs.count}`);
  const profs = await db.from('profiles').select('id', { count: 'exact', head: true }).like('email', `${RPC_EMAIL_PREFIX}%`);
  if (profs.count) left.push(`profiles:${profs.count}`);
  const roles = await db.from('roles').select('id', { count: 'exact', head: true }).like('code', `${RPC_ROLE_PREFIX}%`);
  if (roles.count) left.push(`roles:${roles.count}`);
  return left;
}

// ---------------------------------------------------------------- 臨時帳號與角色
export const RPC_EMAIL_PREFIX = 'rpc-test-';
export const RPC_ROLE_PREFIX = 'rpc_test_';
export type RpcKey = 'hq' | 'hqh' | 'hqnm' | 'noperm' | 'sm' | 'mgr';
export type RpcUser = { key: RpcKey; id: string; email: string; password: string };
const EMP = ['employee.manage', 'employee.employee.view', 'employee.employee.create', 'employee.employee.edit'];
const MONTHLY = ['monthly.status.view', 'monthly.status.view_all', 'monthly.status.view_own']; // 「前往每月人員狀態」要開得起來
const ROLES: Record<RpcKey, { perms: string[]; job: string; dept: string }> = {
  // 總部人資：員工管理 ＋ 名單預覽（只勾這一個新權限）
  hq: { perms: [...EMP, 'employees.roster_preview', ...MONTHLY], job: '人資', dept: '營業部' },
  // 總部人資（另外有主檔健檢權限）：驗證預覽名單上的健檢記號
  hqh: { perms: [...EMP, 'employees.roster_preview', 'employees.health_check', ...MONTHLY], job: '人資', dept: '營業部' },
  // 總部人資但沒有每月人員狀態權限：預覽看得到，但看不到「前往每月人員狀態」與初始化提示
  hqnm: { perms: [...EMP, 'employees.roster_preview'], job: '人資', dept: '營業部' },
  // 員工管理者但沒有名單預覽權限
  noperm: { perms: [...EMP], job: '人資', dept: '營業部' },
  // 店長：被指派 ZT01
  sm: { perms: ['monthly.status.view', 'monthly.status.view_own', 'monthly.status.edit'], job: '店長', dept: '營業部' },
  // 總務（有異動登錄權限）：登錄人員異動
  mgr: { perms: ['employee.promotion.batch', 'employee.movement.manage', 'employee.employee.view', 'monthly.status.view_all', 'monthly.status.view_own', 'monthly.status.view'], job: '總務', dept: '行政部' },
};

export async function cleanupRpcUsers(db: any = adminDb()): Promise<string[]> {
  const log: string[] = [];
  const profs = await db.from('profiles').select('id').like('email', `${RPC_EMAIL_PREFIX}%@example.test`);
  const uids = (profs.data || []).map((p: { id: string }) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  const roles = await db.from('roles').select('id').like('code', `${RPC_ROLE_PREFIX}%`);
  const roleIds = (roles.data || []).map((r: { id: string }) => r.id);
  if (roleIds.length) {
    await db.from('user_roles').delete().in('role_id', roleIds);
    await db.from('role_permissions').delete().in('role_id', roleIds);
    const d = await db.from('roles').delete().in('id', roleIds);
    if (d.error) log.push(`roles: ${d.error.message}`);
  }
  for (let page = 1; ; page += 1) {
    const r = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) {
      log.push(`listUsers: ${r.error.message}`);
      break;
    }
    for (const u of r.data.users || []) {
      if (u.email && u.email.startsWith(RPC_EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        const d = await db.auth.admin.deleteUser(u.id);
        if (d.error) log.push(`deleteUser: ${d.error.message}`);
      }
    }
    if ((r.data.users || []).length < 200) break;
  }
  return log;
}

export async function setupRpcUsers(keys: RpcKey[], assignStore: string): Promise<{ users: Record<string, RpcUser>; teardown: () => Promise<string[]> }> {
  const db = adminDb();
  // 角色代碼不可與既有角色撞名（撞名會覆蓋權限，清除時還會刪掉成員）：清掉自己上次殘留後，前綴下仍有不是我們建的角色就中止。
  const left = await cleanupRpcUsers(db);
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const clash = await db.from('roles').select('code').in('code', keys.map((k) => `${RPC_ROLE_PREFIX}${k}`));
  if ((clash.data || []).length) throw new Error(`角色代碼與既有角色撞名：${(clash.data || []).map((r: any) => r.code).join(', ')}`);
  const must = (r: { error: { message: string } | null; data?: any }, what: string) => {
    if (r.error) throw new Error(`${what}：${r.error.message}`);
    return r.data;
  };
  const users: Record<string, RpcUser> = {};
  for (const key of keys) {
    const email = `${RPC_EMAIL_PREFIX}${key}@example.test`;
    const password = `${randomBytes(18).toString('base64url')}aA1!`;
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `RPC ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    users[key] = { key, id: uid, email, password };
    const def = ROLES[key];
    must(await db.from('profiles').update({ role: 'member', job_title: def.job, department: def.dept }).eq('id', uid), `profile ${key}`);
    const role = must(await db.from('roles').insert({ code: `${RPC_ROLE_PREFIX}${key}`, name: `RPC 測試 ${key}`, description: '員工管理名單預覽劇本的測試臨時角色', is_active: true, is_system: false }).select('id').single(), `建立角色 ${key}`) as { id: string };
    const perms = (must(await db.from('permissions').select('id,code').in('code', def.perms), `讀取權限 ${key}`) as { id: string; code: string }[]) || [];
    const missing = def.perms.filter((p) => !perms.some((x) => x.code === p));
    if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join(', ')}`);
    must(await db.from('role_permissions').insert(perms.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
    must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
    // 店長與登錄異動的人都指派 ZT01（門市查看範圍靠這個；否則異動查核會回「找不到可查看的門市」）
    if (key === 'sm' || key === 'mgr') must(await db.from('store_managers').insert({ user_id: uid, store_id: assignStore, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  return { users, teardown: () => cleanupRpcUsers(db) };
}

// ---------------------------------------------------------------- 總部預覽劇本（FKF64###、臨時組織單位 RP64-*）
export const rpHqCode = (n: number) => `FKF64${String(n).padStart(3, '0')}`;
export const RP_HQ_LIKE = 'FKF64%';
export const RP_ORG_PREFIX = 'RP64-';

export async function rpHqStore(): Promise<{ id: string; name: string }> {
  const { data, error } = await adminDb().from('stores').select('id,store_name').eq('store_code', '0000').single();
  if (error) throw new Error(`讀取總部門市 0000 失敗：${error.message}`);
  return { id: String(data.id), name: String(data.store_name) };
}

/** 開始前守衛：FKF64 員編與 RP64- 組織單位必須完全不存在，不空就中止。 */
export async function rpHqGuard() {
  const db = adminDb();
  for (const t of ['store_employees', 'employee_movement_history']) {
    const { count, error } = await db.from(t).select('id', { count: 'exact', head: true }).like('employee_code', RP_HQ_LIKE);
    if (error) throw new Error(`檢查 ${t} 失敗：${error.message}`);
    if (count) throw new Error(`${t} 已有 ${count} 筆 FKF64 員編資料，劇本中止`);
  }
  const u = await db.from('organization_units').select('id', { count: 'exact', head: true }).like('code', `${RP_ORG_PREFIX}%`);
  if (u.error) throw new Error(`檢查 organization_units 失敗：${u.error.message}`);
  if (u.count) throw new Error(`organization_units 已有 ${u.count} 筆 ${RP_ORG_PREFIX} 臨時單位，劇本中止`);
}

export async function rpOrgUnit(code: string, name: string): Promise<string> {
  if (!code.startsWith(RP_ORG_PREFIX)) throw new Error(`臨時組織單位代碼必須以 ${RP_ORG_PREFIX} 開頭`);
  const { data, error } = await adminDb().from('organization_units').insert({ code, name, type: 'department', status: 'active', sort_order: 9998 }).select('id').single();
  if (error) throw new Error(`建立臨時組織單位 ${code} 失敗：${error.message}`);
  return String(data.id);
}

export async function rpHqMaster(code: string, name: string, hqStoreId: string, o: { orgUnitId?: string | null; active?: boolean; start_date?: string | null; position?: string } = {}): Promise<string> {
  rpAssert(code);
  const position = o.position ?? '專員';
  const active = o.active ?? true;
  const { data, error } = await adminDb().from('store_employees').insert({
    employee_code: code, employee_name: name, store_id: hqStoreId, position, current_position: position, employment_type: 'full_time', is_pharmacist: false,
    employment_status: active ? 'active' : 'resigned', is_active: active, start_date: o.start_date === undefined ? '2020-01-01' : o.start_date, staff_type: 'hq', org_unit_id: o.orgUnitId ?? null,
  }).select('id').single();
  if (error) throw new Error(`建立總部員工主檔 ${code} 失敗：${error.message}`);
  return String(data.id);
}

/** 清除總部劇本：FKF64 的異動與主檔、RP64- 臨時組織單位。 */
export async function rpHqPurge() {
  const db = adminDb();
  const err: string[] = [];
  const hist = await db.from('employee_movement_history').select('id').like('employee_code', RP_HQ_LIKE);
  const hid = (hist.data || []).map((r: any) => r.id);
  if (hid.length) {
    const a = await db.from('workspace_promotion_activation').delete().in('history_id', hid);
    if (a.error) err.push(`workspace_promotion_activation: ${a.error.message}`);
  }
  for (const t of ['employee_movement_history', 'store_employees']) {
    const a = await db.from(t).delete().like('employee_code', RP_HQ_LIKE);
    if (a.error) err.push(`${t}: ${a.error.message}`);
  }
  const u = await db.from('organization_units').delete().like('code', `${RP_ORG_PREFIX}%`);
  if (u.error) err.push(`organization_units: ${u.error.message}`);
  if (err.length) throw new Error(`清除總部劇本失敗：${err.join('；')}`);
}

export async function rpHqLeftovers(): Promise<string[]> {
  const db = adminDb();
  const left: string[] = [];
  for (const t of ['store_employees', 'employee_movement_history', 'monthly_staff_status', 'store_transfer_requests']) {
    const { count } = await db.from(t).select('id', { count: 'exact', head: true }).like('employee_code', RP_HQ_LIKE);
    if (count) left.push(`${t}(FKF64):${count}`);
  }
  const u = await db.from('organization_units').select('id', { count: 'exact', head: true }).like('code', `${RP_ORG_PREFIX}%`);
  if (u.count) left.push(`organization_units:${u.count}`);
  return left;
}
