import { randomBytes } from 'node:crypto';
import { adminDb, adminUserId } from './w05-fixtures';

// 員工主檔健檢（docs/vue-workspace/parity-plan/employee-health-spec.md）測試共用工具。
// 資料原則：員編只用測試專屬範圍 FKF50001～FKF59999（格式正確，符合 FKF+5 碼的員編規則，新增到職異動才不會被擋）與 ZHBAD001～ZHBAD999（故意格式異常，給 O 項）；門市只用 DEV 測試門市 ZT01～ZT05（與 0000 總部門市）；
// DB 整合測試用保留月份 2099-10（M）與 2098-09（M 往前 13 個月，超出 A 的 12 個月窗口）；劇本用 DEV 沒有名單資料的真實過去月份 2026-05（測後整月清除）。
// 臨時帳號與角色帶 ehc-test- ／ ehc_test_ 前綴。sweeper 的標記掃描見 tests/support/sweep-targets.cjs（employee_health_acks 等表）。

export { adminDb, adminUserId };
export const EH = { month: '2099-10', old: '2098-09', realMonth: '2026-05' } as const;
export const EH_CODE_RE = /^(FKF5\d{4}|ZHBAD\d{3})$/;
/** 測試員編（格式正確）。 */
export const ehc = (n: number) => `FKF5${String(n).padStart(4, '0')}`;
/** 測試員編（格式異常，給 O 項）。 */
export const ehBad = (n: number) => `ZHBAD${String(n).padStart(3, '0')}`;
export const HEALTH_ITEMS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'N', 'J', 'K', 'M', 'Q', 'O', 'R'] as const;
export type HItem = (typeof HEALTH_ITEMS)[number];

export type EhStores = Record<'ZT01' | 'ZT02' | 'ZT03' | 'ZT04' | 'ZT05' | 'HQ', { id: string; code: string; name: string; is_active: boolean }>;
export async function ehStores(): Promise<EhStores> {
  const { data, error } = await adminDb().from('stores').select('id,store_code,store_name,is_active').in('store_code', ['0000', 'ZT01', 'ZT02', 'ZT03', 'ZT04', 'ZT05']);
  if (error) throw new Error(`讀取測試門市失敗：${error.message}`);
  const m: Record<string, any> = {};
  for (const s of data as any[]) m[s.store_code === '0000' ? 'HQ' : s.store_code] = { id: s.id, code: s.store_code, name: s.store_name, is_active: s.is_active };
  for (const k of ['HQ', 'ZT01', 'ZT02', 'ZT03', 'ZT04', 'ZT05']) if (!m[k]) throw new Error(`DEV 缺少門市 ${k}`);
  return m as EhStores;
}

function assertCode(code: string) {
  if (!EH_CODE_RE.test(code)) throw new Error(`拒絕操作測試範圍外的員編：${code}`);
}

export type MasterOpt = {
  position?: string | null; current_position?: string | null; type?: 'full_time' | 'part_time'; pharmacist?: boolean; active?: boolean;
  status?: string; start_date?: string | null; staff_type?: 'store' | 'hq';
};
/** 建立員工主檔（測試員編範圍），回傳主檔 id。 */
export async function ehMaster(code: string, name: string, storeId: string | null, o: MasterOpt = {}): Promise<string> {
  assertCode(code);
  const position = o.position === undefined ? '專員' : o.position;
  const { data, error } = await adminDb().from('store_employees').insert({
    employee_code: code, employee_name: name, store_id: storeId, position,
    current_position: o.current_position === undefined ? position : o.current_position,
    employment_type: o.type ?? 'full_time', is_pharmacist: o.pharmacist ?? false, employment_status: o.status ?? 'active', is_active: o.active ?? true,
    start_date: o.start_date === undefined ? '2090-01-01' : o.start_date, staff_type: o.staff_type ?? 'store',
  }).select('id').single();
  if (error) throw new Error(`建立員工主檔 ${code} 失敗：${error.message}`);
  // 資料庫觸發器 workspace_employee_staff_type_sync：新增時有門市就依門市重設 staff_type（0000 才是 hq）。要模擬「門市欄位有值、但被標成總部人員」要在新增後再改。
  if (o.staff_type === 'hq' && storeId) {
    const up = await adminDb().from('store_employees').update({ staff_type: 'hq' }).eq('id', data.id);
    if (up.error) throw new Error(`標記總部人員 ${code} 失敗：${up.error.message}`);
  }
  return String(data.id);
}

export type RosterOpt = { position?: string; type?: 'full_time' | 'part_time'; pharmacist?: boolean; status?: 'draft' | 'submitted' | 'confirmed'; start_date?: string | null };
/** 建立名單列（保留月份或劇本月份、測試員編範圍），回傳列 id。 */
export async function ehRoster(storeId: string, month: string, code: string, name: string, o: RosterOpt = {}): Promise<string> {
  assertCode(code);
  const [y, m] = month.split('-').map(Number);
  const dim = new Date(y, m, 0).getDate();
  const type = o.type ?? 'full_time';
  const { data, error } = await adminDb().from('monthly_staff_status').insert({
    year_month: month, store_id: storeId, employee_code: code, employee_name: name, position: o.position ?? '專員', employment_type: type,
    is_pharmacist: o.pharmacist ?? false, monthly_status: 'full_month', work_days: type === 'full_time' ? dim : null, total_days_in_month: dim,
    work_hours: 0, status: o.status ?? 'draft', start_date: o.start_date ?? null,
  }).select('id').single();
  if (error) throw new Error(`建立名單列 ${code} 失敗：${error.message}`);
  return String(data.id);
}

export async function ehMovement(code: string, name: string, storeId: string, type: string, date: string): Promise<string> {
  assertCode(code);
  const { data, error } = await adminDb().from('employee_movement_history').insert({
    employee_code: code, employee_name: name, store_id: storeId, movement_type: type, movement_date: date, created_by: adminUserId(),
  }).select('id').single();
  if (error) throw new Error(`寫入異動 ${code} 失敗：${error.message}`);
  return String(data.id);
}

export type HealthRow = {
  item: HItem; employee_code: string; employee_name: string; store_id: string | null; store_code: string | null; store_name: string | null; detail: string;
  data: Record<string, any>; fingerprint: string; fixable: boolean; master_id: string | null; acked: boolean; ack_changed: boolean;
  ack: null | { reason: string; created_by: string | null; created_by_name: string | null; created_at: string };
};
export type HealthResult = { month: string; default_month: string; months: string[]; counts: Record<HItem, { open: number; acked: number; changed: number }>; total_open: number; items: HealthRow[] };

export async function ehHealth(month: string | null = EH.month): Promise<HealthResult> {
  const r = await adminDb().rpc('workspace_employee_health', { p_month: month });
  if (r.error) throw new Error(`workspace_employee_health 失敗：${r.error.message}`);
  return r.data as HealthResult;
}
/** 只看測試員編的列（DEV 真實資料不干擾）。 */
export const mine = (res: HealthResult) => res.items.filter((x) => EH_CODE_RE.test(x.employee_code));
export const codesOf = (res: HealthResult, item: HItem) => mine(res).filter((x) => x.item === item).map((x) => x.employee_code).sort();

export async function ehFix(month: string, items: Record<string, unknown>[], actor: string | null = adminUserId()) {
  const r = await adminDb().rpc('workspace_employee_health_fix', { p_actor: actor, p_month: month, p_items: items });
  return { data: r.data as any, error: r.error as { message: string } | null };
}

export async function masterById(id: string) {
  const { data } = await adminDb().from('store_employees').select('*').eq('id', id).single();
  return data as Record<string, any>;
}

/** 清掉所有測試資料：標記、紀錄、員工主檔、異動、保留月份名單（只限測試員編與保留月份）。 */
export async function purgeEh(storeIds: string[] = []) {
  const db = adminDb();
  for (const table of ['employee_health_acks', 'employee_health_fix_log', 'employee_movement_history', 'store_employees', 'monthly_staff_status']) {
    for (const pattern of ['FKF5%', 'ZHBAD%']) {
      let q = db.from(table).delete().like('employee_code', pattern);
      if (table === 'monthly_staff_status') q = q.like('year_month', '2099-%');
      const { error } = await q;
      if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
    }
  }
  // 2098-09 屬 A 項窗口外的測試名單：只刪測試員編
  const old = await db.from('monthly_staff_status').delete().like('employee_code', 'FKF5%').eq('year_month', EH.old);
  if (old.error) throw new Error(`清除舊月份名單失敗：${old.error.message}`);
  const old2 = await db.from('monthly_staff_status').delete().like('employee_code', 'ZHBAD%').eq('year_month', EH.old);
  if (old2.error) throw new Error(`清除舊月份名單失敗：${old2.error.message}`);
  if (storeIds.length) {
    const s = await db.from('monthly_staff_status').delete().in('store_id', storeIds).like('year_month', '2099-%');
    if (s.error) throw new Error(`清除保留月份名單失敗：${s.error.message}`);
  }
}

/** 劇本月份（真實過去月份）：開始前確認所有門市都沒有名單資料（測試門市殘留先清），測後整月清除。 */
export async function guardRealMonth(month: string, testStoreIds: string[]) {
  const db = adminDb();
  const del = await db.from('monthly_staff_status').delete().in('store_id', testStoreIds).eq('year_month', month);
  if (del.error) throw new Error(`清除 ${month} 名單失敗：${del.error.message}`);
  const { count, error } = await db.from('monthly_staff_status').select('id', { count: 'exact', head: true }).eq('year_month', month);
  if (error) throw new Error(`檢查 ${month} 失敗：${error.message}`);
  if (count) throw new Error(`monthly_staff_status 的 ${month} 有 ${count} 筆非測試門市資料，劇本不能使用這個月份`);
}
export async function purgeRealMonth(month: string) {
  const { error } = await adminDb().from('monthly_staff_status').delete().eq('year_month', month);
  if (error) throw new Error(`整月清除 ${month} 失敗：${error.message}`);
}

// ---------------------------------------------------------------- 臨時帳號與角色
export const EHC_EMAIL_PREFIX = 'ehc-test-';
export const EHC_ROLE_PREFIX = 'ehc_test_';
export type EhcKey = 'hq' | 'noperm' | 'sm' | 'initonly';
export type EhcUser = { key: EhcKey; id: string; email: string; password: string };
const EMP = ['employee.manage', 'employee.employee.view', 'employee.employee.create', 'employee.employee.edit'];
const ROLES: Record<EhcKey, { perms: string[]; job: string; dept: string }> = {
  // 總部人資：能管理員工，並有主檔健檢權限
  hq: { perms: [...EMP, 'employees.health_check'], job: '人資', dept: '營業部' },
  // 一般員工管理者：能進員工管理頁，但沒有健檢權限（看不到分頁、API 403）
  noperm: { perms: [...EMP], job: '人資', dept: '營業部' },
  // 有全門市初始化權限、但沒有健檢權限：初始化彈窗不顯示「員工主檔健檢還有 N 項」
  initonly: { perms: ['monthly.status.view_own', 'monthly.status.init_all'], job: '人資', dept: '營業部' },
  // 店長：被指派 ZT01，只看自己的月結；即使持有健檢權限碼也進不了員工管理頁（職務是店長），這裡不給權限碼
  sm: { perms: ['monthly.status.view', 'monthly.status.view_own', 'monthly.status.edit'], job: '店長', dept: '營業部' },
};

export async function cleanupEhcUsers(db: any = adminDb()): Promise<string[]> {
  const log: string[] = [];
  const profs = await db.from('profiles').select('id').like('email', `${EHC_EMAIL_PREFIX}%@example.test`);
  const uids = (profs.data || []).map((p: { id: string }) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  const roles = await db.from('roles').select('id').like('code', `${EHC_ROLE_PREFIX}%`);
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
      if (u.email && u.email.startsWith(EHC_EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        const d = await db.auth.admin.deleteUser(u.id);
        if (d.error) log.push(`deleteUser: ${d.error.message}`);
      }
    }
    if ((r.data.users || []).length < 200) break;
  }
  return log;
}

export async function setupEhcUsers(keys: EhcKey[], assignStore: string): Promise<{ users: Record<string, EhcUser>; teardown: () => Promise<string[]> }> {
  const db = adminDb();
  const left = await cleanupEhcUsers(db);
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const must = (r: { error: { message: string } | null; data?: any }, what: string) => {
    if (r.error) throw new Error(`${what}：${r.error.message}`);
    return r.data;
  };
  const users: Record<string, EhcUser> = {};
  for (const key of keys) {
    const email = `${EHC_EMAIL_PREFIX}${key}@example.test`;
    const password = `${randomBytes(18).toString('base64url')}aA1!`;
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `EHC ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    users[key] = { key, id: uid, email, password };
    const def = ROLES[key];
    must(await db.from('profiles').update({ role: 'member', job_title: def.job, department: def.dept }).eq('id', uid), `profile ${key}`);
    const role = must(await db.from('roles').insert({ code: `${EHC_ROLE_PREFIX}${key}`, name: `EHC 測試 ${key}`, description: '員工主檔健檢劇本的測試臨時角色', is_active: true, is_system: false }).select('id').single(), `建立角色 ${key}`) as { id: string };
    const perms = (must(await db.from('permissions').select('id,code').in('code', def.perms), `讀取權限 ${key}`) as { id: string; code: string }[]) || [];
    const missing = def.perms.filter((p) => !perms.some((x) => x.code === p));
    if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join(', ')}`);
    must(await db.from('role_permissions').insert(perms.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
    must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
    if (key === 'sm') must(await db.from('store_managers').insert({ user_id: uid, store_id: assignStore, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  return { users, teardown: () => cleanupEhcUsers(db) };
}
