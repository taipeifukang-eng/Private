import crypto from 'node:crypto';
import { adminDb, stores } from './m7m8-fixtures';
import { apiForUser } from './cv01-fixtures';
import { clientForCredentials, uniqueTaxId } from './m7m8-po-fixtures';
import type { Persona } from './gaj-fixtures';
import { addDays, taipeiToday } from '../../lib/workspace/general-affairs/asset-fields';

// 總務第二批 E 組（到期提醒看板與耐用年限）專用的測試身分與資料工具。
// 為什麼不用 gaj／gap1a 的 mkPersona：DEV 同時有別組在跑整合測試，他們的 cleanup 會掃掉自己前綴的帳號與角色；這裡的帳號、角色改用 gap1e-test-／gap1e_ 前綴，只由本組自己清除。
// 角色代碼 gap1e_<用途>：新增前已查過 tests/fixtures/role-matrix.json（角色前綴是 vue_workspace_）與 DEV roles 表，沒有 gap1e_ 開頭的角色。
export const GAP1E_EMAIL_PREFIX = 'gap1e-test-';
export const GAP1E_ROLE_PREFIX = 'gap1e_';
export const GAP1E_MARK = 'GAP1E-';

const must = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
};

export async function mkPersonaE(key: string, perms: string[], opts: { storeCode?: string; fullName?: string; noClient?: boolean } = {}): Promise<Persona> {
  const db = adminDb();
  const rows = must(await db.from('permissions').select('id,code').in('code', perms), `讀取權限碼 ${key}`) as { id: string; code: string }[];
  const have = new Set(rows.map((r) => r.code));
  const missing = perms.filter((c) => !have.has(c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);
  const email = `${GAP1E_EMAIL_PREFIX}${key.replace(/_/g, '-')}@example.test`;
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: opts.fullName || `GAP1E ${key}` } });
  if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
  const uid = created.data.user.id as string;
  must(await db.from('profiles').update({ role: 'member', job_title: '測試', department: null, full_name: opts.fullName || `GAP1E ${key}` }).eq('id', uid), `profile ${key}`);
  const role = must(await db.from('roles').insert({ code: `${GAP1E_ROLE_PREFIX}${key}`, name: `GAP1E 測試 ${key}`, description: '到期提醒測試臨時角色', is_active: true, is_system: false }).select('id').single(), `角色 ${key}`) as { id: string };
  if (rows.length) must(await db.from('role_permissions').insert(rows.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
  must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
  if (opts.storeCode) {
    const st = await stores();
    must(await db.from('store_managers').insert({ user_id: uid, store_id: st[opts.storeCode].id, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  const api = await apiForUser({ key, id: uid, email, password, client: null } as any);
  return { key, id: uid, email, password, client: opts.noClient ? null : await clientForCredentials(email, password), api, state: await api.storageState() };
}

/** 只清本組建立的帳號與臨時角色（前綴 gap1e-test-／gap1e_），不碰別組的測試身分。 */
export async function cleanupPersonasE(list: Persona[] = []): Promise<string[]> {
  for (const p of list) await p.api.dispose().catch(() => undefined);
  const db = adminDb();
  const log: string[] = [];
  const { data: profs } = await db.from('profiles').select('id').like('email', `${GAP1E_EMAIL_PREFIX}%@example.test`);
  const uids = (profs || []).map((p: { id: string }) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  const tmp = await db.from('roles').select('id').like('code', `${GAP1E_ROLE_PREFIX}%`);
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
      if (u.email && u.email.startsWith(GAP1E_EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        const d = await db.auth.admin.deleteUser(u.id);
        if (d.error) log.push(`deleteUser: ${d.error.message}`);
      }
    }
    if (users.length < 200) break;
  }
  return log;
}

/** 台北今天加減 n 天（YYYY-MM-DD）。 */
export const dayOffset = (n: number) => addDays(taipeiToday(), n);

/** 測試廠商（合約）：名稱以 GAP1E- 開頭。 */
export async function seedDueVendor(suffix: string, over: Record<string, unknown> = {}) {
  return must(
    await adminDb().from('ga_vendors').insert({ name: `${GAP1E_MARK}V-${suffix}`, vendor_type: 'company', status: 'active', tax_id: uniqueTaxId(), contract_required: true, contract_end_date: dayOffset(20), ...over }).select('*').single(),
    `建立廠商 ${suffix}`,
  ) as any;
}

/** 測試品號：掛在某個既有品類（預設 MONI 螢幕）。 */
export async function seedDuePart(categoryCode: string, suffix: string, over: Record<string, unknown> = {}) {
  const db = adminDb();
  const cat = must(await db.from('ga_item_categories').select('id').eq('code', categoryCode).single(), `品類 ${categoryCode}`) as { id: string };
  const code = must(await db.rpc('ga_next_part_code', { p_item_category_id: cat.id }), `品號 ${suffix}`) as string;
  return must(
    await db.from('ga_parts').insert({ item_category_id: cat.id, part_code: code, name: `${GAP1E_MARK}P-${suffix}`, base_unit: '個', specs: {}, tags: [], is_active: true, ...over }).select('*').single(),
    `建立品號 ${suffix}`,
  ) as any;
}

/** 測試設備卡：名稱以 GAP1E- 開頭，掛在指定品號。 */
export async function seedDueEquipment(storeCode: string | null, partId: string, suffix: string, over: Record<string, unknown> = {}) {
  const s = storeCode ? await stores() : null;
  return must(
    await adminDb().from('ga_equipment').insert({ store_id: s && storeCode ? s[storeCode].id : null, part_id: partId, name: `${GAP1E_MARK}${suffix}`, status: 'ACTIVE', ...over }).select('*').single(),
    `建立設備 ${suffix}`,
  ) as any;
}

/** 只清本組建立的資料（名稱以 GAP1E- 開頭）：提醒狀態與備註（含只增不改觸發器）、設備卡（含財產事件）、品號、廠商；借用的 02 釘書機品類預設年數還原。 */
export async function cleanupDataE(): Promise<string[]> {
  const db = adminDb();
  const log: string[] = [];
  const like = `${GAP1E_MARK}%`;
  // PostgREST 預設一次最多回 1000 列，效能測試會建 5000 張設備卡，所以逐頁讀完
  const pageAll = async (build: (from: number, to: number) => PromiseLike<{ data: { id: string }[] | null }>) => {
    const out: string[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = (await build(from, from + 999)).data || [];
      out.push(...rows.map((r) => r.id));
      if (rows.length < 1000) break;
    }
    return out;
  };
  const ids = (table: string, col: string) => pageAll((from, to) => db.from(table).select('id').like(col, like).order('id').range(from, to));
  const cl = await db.rpc('ga_dev_cleanup_gap1e', { p_marker: like });
  if (cl.error) log.push(`ga_dev_cleanup_gap1e: ${cl.error.message}`);
  const partIds = await ids('ga_parts', 'name');
  // 設備卡：名稱以 GAP1E- 開頭，或掛在 GAP1E- 品號底下（測試會故意用 = 開頭的名稱驗證公式防護）
  const eqSet = new Set<string>(await ids('ga_equipment', 'name'));
  if (partIds.length) for (const id of await pageAll((from, to) => db.from('ga_equipment').select('id').in('part_id', partIds).order('id').range(from, to))) eqSet.add(id);
  const eqIds = [...eqSet];
  const venIds = await ids('ga_vendors', 'name');
  for (let i = 0; i < eqIds.length; i += 400) {
    const chunk = eqIds.slice(i, i + 400);
    const ev = await db.rpc('ga_dev_cleanup_property_events', { p_equipment_ids: chunk });
    if (ev.error && ev.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_property_events: ${ev.error.message}`);
    await db.from('ga_asset_events').delete().in('asset_id', chunk);
    const d = await db.from('ga_equipment').delete().in('id', chunk);
    if (d.error) log.push(`ga_equipment: ${d.error.message}`);
  }
  const del = async (table: string, list: string[]) => {
    for (let i = 0; i < list.length; i += 400) {
      const r = await db.from(table).delete().in('id', list.slice(i, i + 400));
      if (r.error && r.error.code !== '42P01' && r.error.code !== 'PGRST205') log.push(`${table}: ${r.error.message}`);
    }
  };
  // 借用既有品類（02 釘書機 STAP）測「批次填預設年數」後，把預設年數還原成套用前的值並清掉套用紀錄
  const stap = (await db.from('ga_item_categories').select('id').eq('mgmt_code', '02').eq('code', 'STAP').maybeSingle()).data as { id: string } | null;
  if (stap) {
    const first = (await db.from('ga_due_life_default_log').select('old_value').eq('category_id', stap.id).order('applied_at', { ascending: true }).limit(1)).data as { old_value: number | null }[] | null;
    if (first && first.length) {
      const u = await db.from('ga_item_categories').update({ default_useful_life_years: first[0].old_value }).eq('id', stap.id);
      if (u.error) log.push(`restore STAP: ${u.error.message}`);
      await db.from('ga_due_life_default_log').delete().eq('category_id', stap.id);
    }
  }
  await del('ga_parts', partIds);
  await del('ga_vendors', venIds);
  // 品號流水（ga_next_part_code）只增不減；測試反覆取號會把品類（例如 MONI）用到 999 上限而讓之後的測試取不到號。
  // 把流水退回「該品類現存品號的最大流水」；取號函式本身以現存最大值為下限，所以退回不會撞號。
  const seqs = (await db.from('ga_item_part_seq').select('item_category_id,last_value').gte('last_value', 200)).data as { item_category_id: string; last_value: number }[] | null;
  for (const s of seqs || []) {
    const cat = (await db.from('ga_item_categories').select('mgmt_code,code').eq('id', s.item_category_id).maybeSingle()).data as { mgmt_code: string; code: string } | null;
    if (!cat) continue;
    const prefix = `${cat.mgmt_code}${cat.code}`;
    const codes = ((await db.from('ga_parts').select('part_code').like('part_code', `${prefix}%`).limit(1000)).data || []) as { part_code: string }[];
    const max = codes.reduce((m, r) => (new RegExp(`^${prefix}[0-9]{3}$`).test(r.part_code) ? Math.max(m, Number(r.part_code.slice(prefix.length))) : m), 0);
    if (max < s.last_value) await db.from('ga_item_part_seq').update({ last_value: max }).eq('item_category_id', s.item_category_id).eq('last_value', s.last_value);
  }
  return log;
}
