import crypto from 'node:crypto';
import { adminDb, seedEquipment, seedPartWithCategory, stores } from './m7m8-fixtures';
import { apiForUser } from './cv01-fixtures';
import { clientForCredentials, uniqueTaxId } from './m7m8-po-fixtures';
import { runIdOrThrow } from './m5-fixtures';
import type { Persona } from './gaj-fixtures';

// 第二批 F 組（工單維修金額與轉請款）專用測試工具。
// 為什麼不用 gaj-fixtures／m7m8 的身分與資料：DEV 同時有別組在跑整合測試，他們的 cleanupM7M8／cleanupM7Users 會掃掉所有 m7m8-test- 帳號、[自動測試]M7M8 資料與 gap1a_test_ 以外的臨時角色。
// 這裡帳號、角色、資料一律用 gap1f- ／ gap1f_ ／ GAP1F- 前綴，只由本組自己清除（工單、需求單、廠商、請款單由 DEV 專用函式 ga_dev_cleanup_gap1f 清）。
export const GAP1F_EMAIL_PREFIX = 'gap1f-test-';
export const GAP1F_ROLE_PREFIX = 'gap1f_test_';
export const GAP1F_MARK = 'GAP1F-';

const must = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
};

export const SW = 'general_affairs.service_center.access';
const G = (c: string) => `general_affairs.${c}`;
/** 各身分的權限碼（全部是 DEV 臨時角色，資料庫語意，profiles.role 一律 member）。 */
export const GAP1F_PERMS = {
  /** 總務：工單管理＋看／填金額＋請款管理（轉請款需要）＋需求單管理（受理）。 */
  ga: [SW, G('work_order.manage'), G('work_order.update'), G('work_order.view_all'), G('request.manage'), G('request.view_all'), G('request.create'), G('work_order_cost.view'), G('work_order_cost.manage'),
    G('purchase_payment.manage'), G('purchase_payment.view'), G('vendor.view'), G('service_center.force_close'), G('equipment.view')],
  /** 請款承辦：請款管理＋看金額（沒有工單權限）。 */
  acct: [SW, G('purchase_payment.manage'), G('purchase_payment.view'), G('work_order_cost.view'), G('vendor.view')],
  /** 有看金額但沒有請款管理：不能轉請款。 */
  costv: [SW, G('work_order_cost.view'), G('work_order.view_all')],
  /** 只能看請款單（沒有金額權限）。 */
  payv: [SW, G('purchase_payment.view')],
  /** 店長：建需求單與看自己門市的工單。 */
  store: [SW, G('request.create'), G('request.view_own_store'), G('work_order.view_own_store'), G('maintenance_request.create'), G('request.confirm_own_store')],
  /** 督導：看全部工單與需求單，沒有金額權限。 */
  sup: [SW, G('work_order.view_all'), G('request.view_all'), G('equipment.view')],
  /** 只有工單更新（總務端但沒有金額權限）。 */
  wou: [SW, G('work_order.update'), G('work_order.view_all'), G('request.view_all'), G('equipment.view')],
} as const;
export type Gap1fKey = keyof typeof GAP1F_PERMS;

export async function mkPersonaF(key: Gap1fKey, opts: { storeCode?: string; noClient?: boolean } = {}): Promise<Persona> {
  const db = adminDb();
  const perms = [...GAP1F_PERMS[key]];
  const rows = must(await db.from('permissions').select('id,code').in('code', perms), `讀取權限碼 ${key}`) as { id: string; code: string }[];
  const have = new Set(rows.map((r) => r.code));
  const missing = perms.filter((c) => !have.has(c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);
  const email = `${GAP1F_EMAIL_PREFIX}${key}@example.test`;
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `GAP1F ${key}` } });
  if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
  const uid = created.data.user.id as string;
  must(await db.from('profiles').update({ role: 'member', job_title: '測試', department: null, full_name: `GAP1F ${key}` }).eq('id', uid), `profile ${key}`);
  const role = must(await db.from('roles').insert({ code: `${GAP1F_ROLE_PREFIX}${key}`, name: `GAP1F 測試 ${key}`, description: '工單維修金額測試臨時角色', is_active: true, is_system: false }).select('id').single(), `角色 ${key}`) as { id: string };
  must(await db.from('role_permissions').insert(rows.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
  must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
  if (opts.storeCode) {
    const st = await stores();
    must(await db.from('store_managers').insert({ user_id: uid, store_id: st[opts.storeCode].id, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  const api = await apiForUser({ key, id: uid, email, password, client: null } as any);
  return { key, id: uid, email, password, client: opts.noClient ? null : await clientForCredentials(email, password), api, state: await api.storageState() };
}

/** 只清本組建立的帳號與臨時角色（前綴 gap1f-test-／gap1f_test_），不碰別組的測試身分。 */
export async function cleanupPersonasF(list: Persona[] = []): Promise<string[]> {
  for (const p of list) await p.api.dispose().catch(() => undefined);
  const db = adminDb();
  const log: string[] = [];
  const { data: profs } = await db.from('profiles').select('id').like('email', `${GAP1F_EMAIL_PREFIX}%@example.test`);
  const uids = (profs || []).map((p: { id: string }) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  const tmp = await db.from('roles').select('id').like('code', `${GAP1F_ROLE_PREFIX}%`);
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
      if (u.email && u.email.startsWith(GAP1F_EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        const d = await db.auth.admin.deleteUser(u.id);
        if (d.error) log.push(`deleteUser: ${d.error.message}`);
      }
    }
    if (users.length < 200) break;
  }
  return log;
}

export const gap1fName = (suffix: string) => `${GAP1F_MARK}${runIdOrThrow()}-${suffix}`;
let vSeq = 0;
/** 合作中的廠商（名稱帶 GAP1F- 標記、統編不重複、有銀行資料）。 */
export async function seedGap1fVendor(suffix: string) {
  const r = await (adminDb() as any).from('ga_vendors').insert({
    name: gap1fName(`V-${suffix}${(vSeq += 1)}`), vendor_type: 'company', status: 'active', tax_id: uniqueTaxId(),
    bank_name: '測試銀行', bank_branch: '測試分行', bank_account: '123-456-789012', bank_account_name: '測試戶名',
  }).select('*').single();
  if (r.error) throw new Error(`建立廠商失敗：${r.error.message}`);
  return r.data as any;
}

export type WoOpts = { storeId: string; reportedBy: string; suffix: string; status?: string; priority?: string; equipmentId?: string | null; completionMethod?: string | null; reportedAt?: string; claimLocked?: boolean; vendorId?: string | null };
let woSeq = 0;
/** 工單（含需求單連結；有 equipmentId 才建需求單，沒有的當舊式回報）。以服務身分直接寫入（可指定狀態與提出日）。 */
export async function seedGap1fWo(o: WoOpts) {
  const db: any = adminDb();
  const title = gap1fName(`${o.suffix}${(woSeq += 1)}`);
  let reqId: string | null = null;
  if (o.equipmentId) {
    const req = must(await db.from('ga_service_requests').insert({
      store_id: o.storeId, created_by: o.reportedBy, request_type: 'REPAIR', title, description: 'GAP1F 工單測試', resource_type: 'EQUIPMENT', equipment_id: o.equipmentId,
      main_status: 'ACCEPTED', ...(o.reportedAt ? { reported_on: o.reportedAt.slice(0, 10) } : {}),
    }).select('*').single(), `建立需求單 ${o.suffix}`) as any;
    reqId = req.id;
  }
  const status = o.status ?? 'ACCEPTED';
  const wo = must(await db.from('maintenance_requests').insert({
    store_id: o.storeId, title, description: 'GAP1F 工單測試', reported_by: o.reportedBy, reporter_name: 'GAP1F', status, priority: o.priority ?? 'normal',
    progress_stage: status === 'COMPLETED' ? 'WAITING_STORE_CONFIRMATION' : 'INITIAL_REVIEW', ga_service_request_id: reqId,
    ...(status === 'COMPLETED' ? { completed_at: new Date().toISOString(), completion_method: o.completionMethod ?? 'STORE_CONFIRMED' } : {}),
    ...(o.reportedAt ? { reported_at: o.reportedAt } : {}), ...(o.vendorId ? { vendor_id: o.vendorId } : {}),
  }).select('*').single(), `建立工單 ${o.suffix}`) as any;
  if (reqId) must(await db.from('ga_service_requests').update({ maintenance_request_id: wo.id }).eq('id', reqId), '連結需求單與工單');
  if (o.claimLocked) must(await db.from('maintenance_requests').update({ cost_claim_locked: true }).eq('id', wo.id), '設舊工單鎖定');
  return { ...wo, request_id: reqId } as any;
}

/** 帶保固到期日的設備卡（標記 GAP1F-，品號也帶標記）。 */
export async function seedGap1fEquipment(storeCode: string, suffix: string, warrantyEnd: string | null) {
  const part = await seedPartWithCategory('MONI', `GAP1F-${suffix}-part`, { name: gap1fName(`part-${suffix}`) });
  return seedEquipment(storeCode, { partId: part.id }, `GAP1F-${suffix}`, { name: gap1fName(`eq-${suffix}`), has_warranty: !!warrantyEnd, warranty_end_date: warrantyEnd, ...(warrantyEnd ? { warranty_start_date: '2020-01-01' } : {}) });
}

/** 買受人公司（名稱帶 GAP1F- 標記），並可把指定門市的預設買受人設成它（沿用水電做法：門市預設＞公司預設）。 */
export async function seedGap1fBuyer(storeId: string | null) {
  const db: any = adminDb();
  const c = must(await db.from('ga_buyer_companies').insert({ name: gap1fName('buyer'), tax_id: uniqueTaxId(), is_default: false, is_active: true, sort_order: 9000 }).select('*').single(), '建立買受人公司') as any;
  if (storeId) must(await db.from('ga_buyer_company_stores').upsert({ store_id: storeId, buyer_company_id: c.id }, { onConflict: 'store_id' }), '設定門市預設買受人');
  return c;
}

/** 已閉店的測試門市（代碼 GAP1F-CL；不動任何既有門市）。 */
export async function seedGap1fClosedStore() {
  const db: any = adminDb();
  const ex = await db.from('stores').select('id,store_code').eq('store_code', 'GAP1F-CL').maybeSingle();
  if (ex.data) return ex.data as { id: string; store_code: string };
  return must(await db.from('stores').insert({ store_code: 'GAP1F-CL', store_name: 'GAP1F 已閉店測試店', is_active: false }).select('id,store_code').single(), '建立閉店測試門市') as { id: string; store_code: string };
}

/** 只清本組資料：工單、需求單、費用、請款單、廠商（DEV 專用函式）＋標記 GAP1F- 的設備與品號。 */
export async function cleanupDataF(): Promise<string[]> {
  const db: any = adminDb();
  const log: string[] = [];
  const like = `${GAP1F_MARK}%`;
  const r = await db.rpc('ga_dev_cleanup_gap1f', { p_marker: like });
  if (r.error) log.push(`ga_dev_cleanup_gap1f：${r.error.message}`);
  const eq = ((await db.from('ga_equipment').select('id').like('name', like)).data || []).map((x: { id: string }) => x.id);
  if (eq.length) {
    const ev = await db.rpc('ga_dev_cleanup_property_events', { p_equipment_ids: eq });
    if (ev.error && ev.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_property_events: ${ev.error.message}`);
    await db.from('ga_asset_events').delete().in('asset_id', eq);
    const d = await db.from('ga_equipment').delete().in('id', eq);
    if (d.error) log.push(`ga_equipment: ${d.error.message}`);
  }
  const closed = await db.from('stores').delete().eq('store_code', 'GAP1F-CL');
  if (closed.error) log.push(`stores GAP1F-CL: ${closed.error.message}`);
  const buyers = ((await db.from('ga_buyer_companies').select('id').like('name', like)).data || []).map((x: { id: string }) => x.id);
  if (buyers.length) {
    await db.from('ga_buyer_company_stores').delete().in('buyer_company_id', buyers);
    const d = await db.from('ga_buyer_companies').delete().in('id', buyers);
    if (d.error) log.push(`ga_buyer_companies: ${d.error.message}`);
  }
  const parts = ((await db.from('ga_parts').select('id').like('name', like)).data || []).map((x: { id: string }) => x.id);
  if (parts.length) {
    const d = await db.from('ga_parts').delete().in('id', parts);
    if (d.error) log.push(`ga_parts: ${d.error.message}`);
  }
  return log;
}
