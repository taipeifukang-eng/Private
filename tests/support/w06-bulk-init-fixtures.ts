import { markInitialized } from './init-mark';
import { adminDb, adminUserId, historyOf, insertHistory, masterOf, purgeW06, registerW06, seedMaster, w06Code } from './w06-fixtures';

// 全門市一鍵初始化（monthly-bulk-init-spec.md 第 6 節）測試共用工具。
// 資料原則：員編只用 W06 保留範圍 FKF7xxxx（流水 40～99，與其他 W06 測試不撞）；月份只用保留月份 2099-07（上月）、2099-08（初始化月）、2099-09（下個月）；
// 門市只用 DEV 測試門市 ZT01～ZT05。真實時間檢查用 p_now 注入（2099-08 月份要到 2099-09-01 台北時間才開放）。
// 全門市 API（沒有 p_store、沒有 p_now）只能用真實月份，劇本測試改用「DEV 沒有任何名單資料的過去月份」並在測後整月清除（見 guardEmptyMonths）。

export const BI = { prev: '2099-07', cur: '2099-08', next: '2099-09' } as const;
/** 2099-08 月份名單開放的第一刻（台北時間 2099-09-01 00:00）。 */
export const NOW_CUR = '2099-09-01T00:00:00+08:00';
/** 2099-09 月份名單開放的第一刻。 */
export const NOW_NEXT = '2099-10-01T00:00:00+08:00';
export const DAYS = { prev: 31, cur: 31, next: 30 } as const;

/** 測試員編（FKF7hhnn）：n 從 40 起，避開 W06 其他測試用的 1～3。 */
export const bc = (n: number) => w06Code('FKF', 40 + n);

export type ZtStore = { id: string; code: string; name: string; is_active: boolean; source_store_id: string | null };
export async function ztStores(): Promise<Record<'ZT01' | 'ZT02' | 'ZT03' | 'ZT04' | 'ZT05', ZtStore>> {
  const { data, error } = await adminDb().from('stores').select('id,store_code,store_name,is_active,source_store_id').in('store_code', ['ZT01', 'ZT02', 'ZT03', 'ZT04', 'ZT05']);
  if (error) throw new Error(`讀取測試門市失敗：${error.message}`);
  const m: Record<string, ZtStore> = {};
  for (const s of data as any[]) m[s.store_code] = { id: s.id, code: s.store_code, name: s.store_name, is_active: s.is_active, source_store_id: s.source_store_id };
  for (const c of ['ZT01', 'ZT02', 'ZT03', 'ZT04', 'ZT05']) if (!m[c]) throw new Error(`DEV 缺少測試門市 ${c}`);
  return m as any;
}

export type RpcResult<T = any> = { data: T | null; error: { message: string } | null };

/** 呼叫 workspace_roster_init_month（service role）。 */
export async function initRpc(o: { month: string; store?: string | null; dryRun?: boolean; now?: string; trigger?: string; actor?: string | null }): Promise<RpcResult> {
  const args: Record<string, unknown> = { p_actor: o.actor === undefined ? adminUserId() : o.actor, p_month: o.month, p_store: o.store ?? null, p_dry_run: o.dryRun ?? false, p_trigger: o.trigger ?? 'manual' };
  if (o.now) args.p_now = o.now;
  const r = await adminDb().rpc('workspace_roster_init_month', args);
  return { data: r.data, error: r.error };
}
/** 呼叫並要求成功；回傳指定門市在結果裡的那一筆（沒指定門市就回傳整份）。 */
export async function initOk(o: Parameters<typeof initRpc>[0]): Promise<{ result: any; store: any }> {
  const r = await initRpc(o);
  if (r.error) throw new Error(`workspace_roster_init_month 失敗：${r.error.message}`);
  const store = o.store ? (r.data.stores as any[]).find((s) => s.store_id === o.store) : null;
  return { result: r.data, store };
}

export async function recomputeAllRpc(o: { month: string; dryRun?: boolean; actor?: string | null }): Promise<RpcResult> {
  const r = await adminDb().rpc('workspace_roster_recompute_month_all', { p_actor: o.actor === undefined ? adminUserId() : o.actor, p_month: o.month, p_dry_run: o.dryRun ?? true });
  return { data: r.data, error: r.error };
}

const dimOf = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};

/** 直接建立名冊列（可帶任何欄位覆寫，模擬上月名單或已被提早建立的本月名單）。 */
export async function seedRows(storeId: string, month: string, rows: ({ code: string } & Record<string, any>)[]) {
  const dim = dimOf(month);
  const payload = rows.map(({ code, ...o }) => {
    const type = o.employment_type ?? 'full_time';
    return {
      year_month: month, store_id: storeId, employee_code: code, employee_name: o.employee_name ?? `BI ${code.slice(-4)}`,
      position: '專員', employment_type: type, is_pharmacist: false, monthly_status: 'full_month',
      work_days: type === 'full_time' ? dim : null, total_days_in_month: dim, work_hours: 0, status: 'draft', ...o,
    };
  });
  await markInitialized(adminDb(), storeId, month);
  const { error } = await adminDb().from('monthly_staff_status').insert(payload);
  if (error) throw new Error(`建立名冊列失敗：${error.message}`);
}

export async function seedSummary(storeId: string, month: string, status: 'pending' | 'submitted' | 'confirmed', total = 0, confirmedCount = 0) {
  await markInitialized(adminDb(), storeId, month);
  const { error } = await adminDb().from('monthly_store_summary').insert({ year_month: month, store_id: storeId, total_employees: total, confirmed_count: confirmedCount, store_status: status });
  if (error) throw new Error(`建立門市月摘要失敗：${error.message}`);
}

export async function rowsOfStore(storeId: string, month: string): Promise<Record<string, any>[]> {
  const { data, error } = await adminDb().from('monthly_staff_status').select('*').eq('store_id', storeId).eq('year_month', month).order('employee_code');
  if (error) throw new Error(`讀取名冊失敗：${error.message}`);
  return data || [];
}
export async function rowOf(storeId: string, month: string, code: string): Promise<Record<string, any> | undefined> {
  return (await rowsOfStore(storeId, month)).find((r) => r.employee_code === code);
}
export async function summaryOf(storeId: string, month: string): Promise<Record<string, any> | null> {
  const { data } = await adminDb().from('monthly_store_summary').select('*').eq('store_id', storeId).eq('year_month', month).maybeSingle();
  return data ?? null;
}
export async function logCount(storeId: string, month: string, filter: { field?: string } = {}): Promise<number> {
  let q = adminDb().from('monthly_staff_adjustment_log').select('id', { count: 'exact', head: true }).eq('store_id', storeId).eq('year_month', month);
  if (filter.field) q = q.eq('field', filter.field);
  const { count, error } = await q;
  if (error) throw new Error(`讀取調整紀錄失敗：${error.message}`);
  return count || 0;
}
export async function runsOf(month: string, mode?: string): Promise<Record<string, any>[]> {
  let q = adminDb().from('monthly_init_runs').select('*').eq('year_month', month).order('started_at');
  if (mode) q = q.eq('mode', mode);
  const { data, error } = await q;
  if (error) throw new Error(`讀取執行紀錄失敗：${error.message}`);
  return data || [];
}
export async function recheckRows(storeId: string, month: string): Promise<Record<string, any>[]> {
  const { data } = await adminDb().from('monthly_staff_recheck').select('*').eq('store_id', storeId).eq('year_month', month).eq('status', 'pending');
  return data || [];
}

export { adminDb, adminUserId, historyOf, insertHistory, masterOf, seedMaster };

/** 清除 2099 保留月份的執行紀錄（測試員編與名冊由 purgeW06 清）。 */
export async function purgeBulk(codes: string[], storeIds: string[]) {
  await registerW06(codes).catch(() => undefined);
  await purgeW06(codes, storeIds);
  const db = adminDb();
  for (const m of [BI.prev, BI.cur, BI.next]) {
    const { error } = await db.from('monthly_staff_adjustment_log').delete().in('store_id', storeIds).eq('year_month', m);
    if (error) throw new Error(`清除調整紀錄失敗：${error.message}`);
    const r = await db.from('monthly_staff_recheck').delete().in('store_id', storeIds).eq('year_month', m);
    if (r.error) throw new Error(`清除需重新確認失敗：${r.error.message}`);
  }
  const { error } = await db.from('monthly_init_runs').delete().like('year_month', '2099-%');
  if (error) throw new Error(`清除執行紀錄失敗：${error.message}`);
}

// ---------------------------------------------------------------- 劇本用：真實月份、測後整月清除
/**
 * 劇本（API／畫面）只能用真實月份（API 沒有 p_now），所以挑「DEV 沒有任何名單資料」的過去月份：
 * 開始前確認 prev 與 cur 兩個月份在所有門市都沒有名冊、月摘要、調整紀錄與初始化紀錄（測試門市 ZT 的殘留會先清掉），否則丟錯，避免誤刪真實資料。
 */
export async function guardEmptyMonths(months: string[], testStoreIds: string[]) {
  const db = adminDb();
  for (const m of months) {
    for (const table of ['monthly_staff_status', 'monthly_store_summary', 'monthly_staff_adjustment_log', 'monthly_staff_recheck']) {
      const del = await db.from(table).delete().in('store_id', testStoreIds).eq('year_month', m);
      if (del.error) throw new Error(`清除 ${table} ${m} 失敗：${del.error.message}`);
      const { count, error } = await db.from(table).select('id', { count: 'exact', head: true }).eq('year_month', m);
      if (error) throw new Error(`檢查 ${table} ${m} 失敗：${error.message}`);
      if (count) throw new Error(`${table} 的 ${m} 月份有 ${count} 筆非測試門市的資料，劇本不能使用這個月份（會誤刪真實資料）`);
    }
    const runs = await db.from('monthly_init_runs').delete().eq('year_month', m);
    if (runs.error) throw new Error(`清除初始化紀錄 ${m} 失敗：${runs.error.message}`);
  }
}
/** 劇本結束：整月清除（所有門市）。只在 guardEmptyMonths 通過後才可呼叫。 */
export async function purgeWholeMonths(months: string[]) {
  const db = adminDb();
  for (const m of months) {
    for (const table of ['monthly_staff_adjustment_log', 'monthly_staff_recheck', 'monthly_staff_status', 'monthly_store_summary', 'monthly_init_runs']) {
      const { error } = await db.from(table).delete().eq('year_month', m);
      if (error) throw new Error(`整月清除 ${table} ${m} 失敗：${error.message}`);
    }
  }
}

/** 取得 Taipei 現在的「上個月」，格式 YYYY-MM。 */
export function taipeiPrevMonth(): string {
  const d = new Date(Date.now() + 8 * 3600000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

// ---------------------------------------------------------------- 劇本用臨時帳號與角色
export const BU_EMAIL_PREFIX = 'mbi-test-';
/** 角色代碼前綴：不可與 role-matrix.json 的 vue_workspace_ 前綴、DEV 既有角色撞名（m7m8_test_／cvp_test_ 也不同）。 */
export const BU_ROLE_PREFIX = 'mbi_test_';
export type BuKey = 'hq' | 'sm' | 'viewer' | 'hq_off';
export type BuUser = { key: BuKey; id: string; email: string; password: string };
const BU_ROLES: Record<BuKey, { active: boolean; perms: string[] }> = {
  // 總部人資：能全門市初始化，也能確認、退回
  hq: { active: true, perms: ['monthly.status.view', 'monthly.status.view_all', 'monthly.status.view_own', 'monthly.status.edit', 'monthly.status.submit', 'monthly.status.confirm', 'monthly.status.revert', 'monthly.status.init_all'] },
  // 店長：被指派 ZT01，可編輯、送審；沒有 init_all（DEV 寫入 RLS 要 view_all，與 W01c 的 m7m8_test_monthly_sm 相同）
  sm: { active: true, perms: ['monthly.status.view', 'monthly.status.view_all', 'monthly.status.view_own', 'monthly.status.edit', 'monthly.status.submit'] },
  // 只能看自己的人：沒有任何門市指派、沒有 init_all
  viewer: { active: true, perms: ['monthly.status.view_own'] },
  // 角色本身停用（roles.is_active=false）：正式區 has_permission 不檢查它，所以 init_all 仍然有效
  hq_off: { active: false, perms: ['monthly.status.view_own', 'monthly.status.init_all'] },
};

export async function cleanupBulkUsers(db: any = adminDb()): Promise<string[]> {
  const log: string[] = [];
  const profs = await db.from('profiles').select('id').like('email', `${BU_EMAIL_PREFIX}%@example.test`);
  const uids = (profs.data || []).map((p: { id: string }) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  const roles = await db.from('roles').select('id').like('code', `${BU_ROLE_PREFIX}%`);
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
      if (u.email && u.email.startsWith(BU_EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        const d = await db.auth.admin.deleteUser(u.id);
        if (d.error) log.push(`deleteUser: ${d.error.message}`);
      }
    }
    if ((r.data.users || []).length < 200) break;
  }
  return log;
}

export async function setupBulkUsers(keys: BuKey[], assignStore: string): Promise<{ users: Record<string, BuUser>; teardown: () => Promise<string[]> }> {
  const db = adminDb();
  const left = await cleanupBulkUsers(db);
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const must = (r: { error: { message: string } | null; data?: any }, what: string) => {
    if (r.error) throw new Error(`${what}：${r.error.message}`);
    return r.data;
  };
  const users: Record<string, BuUser> = {};
  for (const key of keys) {
    const email = `${BU_EMAIL_PREFIX}${key.replace(/_/g, '-')}@example.test`;
    const password = `${(await import('node:crypto')).randomBytes(18).toString('base64url')}aA1!`;
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `MBI ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    users[key] = { key, id: uid, email, password };
    must(await db.from('profiles').update({ role: 'member', job_title: '測試', department: null }).eq('id', uid), `profile ${key}`);
    const def = BU_ROLES[key];
    const role = must(await db.from('roles').insert({ code: `${BU_ROLE_PREFIX}${key}`, name: `MBI 測試 ${key}`, description: '全門市初始化劇本的測試臨時角色', is_active: def.active, is_system: false }).select('id').single(), `建立角色 ${key}`) as { id: string };
    const perms = (must(await db.from('permissions').select('id,code').in('code', def.perms), `讀取權限 ${key}`) as { id: string; code: string }[]) || [];
    const missing = def.perms.filter((p) => !perms.some((x) => x.code === p));
    if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join(', ')}`);
    must(await db.from('role_permissions').insert(perms.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
    must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
    if (key === 'sm') must(await db.from('store_managers').insert({ user_id: uid, store_id: assignStore, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  return { users, teardown: () => cleanupBulkUsers(db) };
}
