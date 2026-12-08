import crypto from 'node:crypto';
import { adminDb, stores } from './m7m8-fixtures';
import { apiForUser } from './cv01-fixtures';
import { clientForCredentials } from './m7m8-po-fixtures';
import type { Persona } from './gaj-fixtures';

// 總務第一期 A 組（成本遮罩）專用的測試身分工具。
// 為什麼不用 gaj-fixtures 的 mkPersona：DEV 同時有別組在跑整合測試，他們的 cleanupM7M8／cleanupM7Users 會掃掉所有 m7m8-test- 開頭的帳號與 m7m8_test_ 開頭的角色，
// 把我這組跑到一半的身分刪掉（user_roles 外鍵錯誤）。這裡的帳號、角色改用 gap1a- 與 gap1a_test_ 前綴，只由本組自己清除。
export const GAP1A_EMAIL_PREFIX = 'gap1a-test-';
export const GAP1A_ROLE_PREFIX = 'gap1a_test_';

const must = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
};

export async function mkPersonaA(key: string, perms: string[], opts: { storeCode?: string; fullName?: string; noClient?: boolean } = {}): Promise<Persona> {
  const db = adminDb();
  const rows = must(await db.from('permissions').select('id,code').in('code', perms), `讀取權限碼 ${key}`) as { id: string; code: string }[];
  const have = new Set(rows.map((r) => r.code));
  const missing = perms.filter((c) => !have.has(c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);
  const email = `${GAP1A_EMAIL_PREFIX}${key.replace(/_/g, '-')}@example.test`;
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: opts.fullName || `GAP1A ${key}` } });
  if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
  const uid = created.data.user.id as string;
  must(await db.from('profiles').update({ role: 'member', job_title: '測試', department: null, full_name: opts.fullName || `GAP1A ${key}` }).eq('id', uid), `profile ${key}`);
  const role = must(await db.from('roles').insert({ code: `${GAP1A_ROLE_PREFIX}${key}`, name: `GAP1A 測試 ${key}`, description: '成本遮罩測試臨時角色', is_active: true, is_system: false }).select('id').single(), `角色 ${key}`) as { id: string };
  if (rows.length) must(await db.from('role_permissions').insert(rows.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
  must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
  if (opts.storeCode) {
    const st = await stores();
    must(await db.from('store_managers').insert({ user_id: uid, store_id: st[opts.storeCode].id, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  const api = await apiForUser({ key, id: uid, email, password, client: null } as any);
  return { key, id: uid, email, password, client: opts.noClient ? null : await clientForCredentials(email, password), api, state: await api.storageState() };
}

/** 只清本組建立的帳號與臨時角色（前綴 gap1a-test-／gap1a_test_），不碰別組的測試身分。 */
export async function cleanupPersonasA(list: Persona[] = []): Promise<string[]> {
  for (const p of list) await p.api.dispose().catch(() => undefined);
  const db = adminDb();
  const log: string[] = [];
  const { data: profs } = await db.from('profiles').select('id').like('email', `${GAP1A_EMAIL_PREFIX}%@example.test`);
  const uids = (profs || []).map((p: { id: string }) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  const tmp = await db.from('roles').select('id').like('code', `${GAP1A_ROLE_PREFIX}%`);
  const roleIds = (tmp.data || []).map((r: { id: string }) => r.id);
  if (roleIds.length) {
    await db.from('user_roles').delete().in('role_id', roleIds);
    await db.from('role_permissions').delete().in('role_id', roleIds);
    const dr = await db.from('roles').delete().in('id', roleIds);
    if (dr.error) log.push(`roles: ${dr.error.message}`);
  }
  for (let page = 1; ; page += 1) {
    const r = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) { log.push(`listUsers: ${r.error.message}`); break; }
    const users = r.data.users || [];
    for (const u of users) {
      if (u.email && u.email.startsWith(GAP1A_EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        const d = await db.auth.admin.deleteUser(u.id);
        if (d.error) log.push(`deleteUser: ${d.error.message}`);
      }
    }
    if (users.length < 200) break;
  }
  return log;
}

/** 本組測試資料的名稱標記（刻意不用 [自動測試]M7M8，避免別組同時執行的 cleanupM7M8 把我這組跑到一半的資料掃掉）。 */
export const GAP1A_MARK = 'GAP1A-';

/** 只清本組建立的資料（名稱或標題以 GAP1A- 開頭）：需求單、設備卡（含財產事件、異動紀錄）、庫存位置、品號。 */
export async function cleanupDataA(): Promise<string[]> {
  const db = adminDb();
  const log: string[] = [];
  const like = `${GAP1A_MARK}%`;
  const ids = async (table: string, col: string) => ((await db.from(table).select('id').like(col, like)).data || []).map((r: { id: string }) => r.id);
  const eqIds = await ids('ga_equipment', 'name');
  const reqIds = await ids('ga_service_requests', 'title');
  const locIds = await ids('ga_inventory_locations', 'name');
  const partIds = await ids('ga_parts', 'name');
  const del = async (table: string, col: string, list: string[]) => {
    if (!list.length) return;
    const r = await db.from(table).delete().in(col, list);
    if (r.error && r.error.code !== '42P01' && r.error.code !== 'PGRST205') log.push(`${table}: ${r.error.message}`);
  };
  if (eqIds.length) {
    const ev = await db.rpc('ga_dev_cleanup_property_events', { p_equipment_ids: eqIds });
    if (ev.error && ev.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_property_events: ${ev.error.message}`);
    await del('ga_asset_events', 'asset_id', eqIds);
  }
  await del('ga_service_requests', 'id', reqIds);
  await del('ga_equipment', 'id', eqIds);
  await del('ga_inventory_locations', 'id', locIds);
  await del('ga_parts', 'id', partIds);
  return log;
}
