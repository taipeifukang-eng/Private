import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { adminDb, apiForUser, runIdOrThrow, stores } from './m5-fixtures';
import { sweepGajPost, sweepGajPre } from './gaj-sweep';

/**
 * M7/M8 第 1 批（G01-G05）測試共用工具。
 * 規則：只用 DEV、只用 VW/ZT 測試門市；所有資料名稱帶「[自動測試]M7M8 <runId>」、分類與架型代碼帶 M7M8<RUNID> 前綴，
 * 測試只刪「自己建立（帶標記）」的資料；sweeper 以同一標記回報孤兒（sweep-targets.cjs）。
 * 帳號以 m7m8-test-* 建立（店長角色用 DEV 既有的真正 store_manager 角色），teardown 與下次 setup 開頭依標記清除。
 */
export { adminDb, apiForUser, stores };
export const M7_EMAIL_PREFIX = 'm7m8-test-';
export const M7_FILE_PREFIX = 'm7m8t-';
export const M7_ROLE_PREFIX = 'm7m8_test_';

export const m7Tag = () => `[自動測試]M7M8 ${runIdOrThrow()}`;
export const m7Name = (tag: string) => `${m7Tag()} ${tag}`;
/** 分類／架型代碼：M7M8 + runId（去掉連字號、大寫）+ 後綴，全公司唯一。 */
export const m7Code = (suffix: string) => `M7M8${runIdOrThrow().replace('-', '').toUpperCase()}${suffix}`.toUpperCase();
export const MARK_LIKE = '[自動測試]M7M8 T%';
/** 第 6 批（G20 至 G24）測試資料標記：廠商、分類、區域名稱與代碼以 QA-GA6- 開頭（名稱再帶 runId），cleanupM7M8 只清這些。 */
export const GA6_PREFIX = 'QA-GA6-';
/** 第 4.5 批（G45）測試資料標記：廠商名稱以 QA-GA45- 開頭（再帶 runId）；請款單、發票、附件、設定變更由 DEV 專用函式 ga_dev_cleanup_m7m8_b45 依此清除。 */
export const GA45_PREFIX = 'QA-GA45-';
export const ga45Name = (suffix: string) => `${GA45_PREFIX}${runIdOrThrow()}-${suffix}`;
export const ga6Name = (suffix: string) => `${GA6_PREFIX}${runIdOrThrow()}-${suffix}`;
export const CODE_LIKE = 'M7M8T%';

function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
}

export type Cat = { id: string; code: string; name: string };
type CatKind = 'equipment' | 'facility' | 'part';

/**
 * 第二批整併（補丁 112～118）後的分類模型：只有「品類」（ga_item_categories，44 筆既有 + 管理分類 7 筆）。
 * 設備分類、料件分類、設施分類、型號範本都已退役，夾具不再建立這些資料。
 * 建卡一律走「品號（ga_parts.part_id）→ 設備卡」；卡號由資料庫依品類 4 碼 + 取得日期 + 流水 3 碼自動產生。
 */
/** 舊 helper 名稱（seedCategory）對應到的既有品類：設備→MONI（01 螢幕）、料件→PAPR（03 紙）、設施→SIGN（07 招牌）。 */
export const LEGACY_KIND_CATEGORY_CODE: Record<CatKind, string> = { equipment: 'MONI', part: 'PAPR', facility: 'SIGN' };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const catCache = new Map<string, Cat>();

/** 以品類英文碼（例如 MONI、PAPR、SIGN）取得既有品類。找不到會丟錯（DEV 基準異常）。 */
export async function getItemCategory(code: string): Promise<Cat> {
  const key = code.toUpperCase();
  const hit = catCache.get(key);
  if (hit) return hit;
  const row = must(await adminDb().from('ga_item_categories').select('id,code,name').eq('code', key).maybeSingle(), `讀取品類 ${key}`) as Cat | null;
  if (!row) throw new Error(`DEV 找不到品類 ${key}（先套補丁 112，並確認 44 筆品類種子資料）`);
  catCache.set(key, row);
  return row;
}

/** 品類參照：uuid 或 4 碼英文碼，皆可；回傳品類 id。 */
async function resolveItemCategoryId(ref: string): Promise<string> {
  return UUID_RE.test(ref) ? ref : (await getItemCategory(ref)).id;
}

/**
 * 【相容舊名稱】不再建立分類；依 kind 回傳一個既有品類（見 LEGACY_KIND_CATEGORY_CODE）。suffix 與 over 被忽略。
 * 需要「自己專屬的品類」（例如測試必填旗標）請改用 seedItemCategory。
 */
export async function seedCategory(kind: CatKind, _suffix?: string, _over: Record<string, unknown> = {}): Promise<Cat> {
  return getItemCategory(LEGACY_KIND_CATEGORY_CODE[kind]);
}

let itemCatSeq = 0;
/** 4 碼大寫英文碼：由 runId + suffix + 序號雜湊而來，避開既有品類。 */
async function uniqueItemCategoryCode(suffix: string): Promise<string> {
  for (let n = 0; n < 50; n += 1) {
    const h = crypto.createHash('sha1').update(`${runIdOrThrow()}|${suffix}|${itemCatSeq += 1}`).digest();
    const code = Array.from({ length: 4 }, (_, i) => String.fromCharCode(65 + (h[i] % 26))).join('');
    const exist = must(await adminDb().from('ga_item_categories').select('id').eq('code', code).maybeSingle(), `檢查品類碼 ${code}`);
    if (!exist) return code;
  }
  throw new Error('找不到可用的測試品類英文碼');
}

/**
 * 建立「自己專屬」的測試品類（名稱帶 [自動測試]M7M8 標記，cleanupM7M8 依名稱清除；英文碼為隨機 4 碼）。
 * over 可指定 mgmt_code（預設 '01'）、requires_brand／requires_model／requires_serial_number／requires_warranty、label_spec、default_asset_class_code、
 * default_useful_life_years、is_info_storage 等。注意：設施（07）請用既有的 SIGN／AIRC／CNTR／RENO，不要自建。
 */
export async function seedItemCategory(suffix: string, over: Record<string, unknown> = {}): Promise<Cat> {
  const code = (typeof over.code === 'string' ? over.code : await uniqueItemCategoryCode(suffix)).toUpperCase();
  const { code: _c, ...rest } = over;
  return must(
    await adminDb().from('ga_item_categories').insert({ mgmt_code: '01', name: m7Name(suffix), sort_order: 900, is_active: true, label_spec: 'NONE', ...rest, code }).select('id,code,name').single(),
    `建立品類 ${suffix}`,
  ) as Cat;
}

/**
 * 建立品號（ga_parts，掛在既有或自建品類下；part_code 由資料庫函式 ga_next_part_code 取號）。
 * category 可傳品類 id 或 4 碼英文碼（例如 'MONI'）。預設有品牌與型號，所以要求品牌／型號的品類也能直接建卡。
 * over 可覆寫任何欄位（base_unit、brand、model、default_warranty_months、label_position_note、notes…）。
 */
export async function seedPartWithCategory(category: string, suffix: string, over: Record<string, unknown> = {}) {
  const catId = await resolveItemCategoryId(category);
  const code = must(await adminDb().rpc('ga_next_part_code', { p_item_category_id: catId }), `取得品號 ${suffix}`) as string;
  const { category_id: _legacy, equipment_template_id: _tpl, ...rest } = over; // m8-ok：只是把舊欄位從 over 剔除，不寫入資料庫
  return must(
    await adminDb().from('ga_parts').insert({
      item_category_id: catId, part_code: code, name: m7Name(suffix), base_unit: '個', specs: {}, tags: [], is_active: true, notes: `內部備註-${suffix}`,
      brand: `EB-${suffix}`, model: `EM-${suffix}`, ...rest,
    }).select('*').single(),
    `建立品號 ${suffix}`,
  ) as any;
}

/** 【相容舊名稱】seedPart(categoryId, …)：等同 seedPartWithCategory（categoryId 現在是品類 id）。 */
export async function seedPart(categoryId: string, suffix: string, over: Record<string, unknown> = {}) {
  return seedPartWithCategory(categoryId, suffix, over);
}

/** 【相容舊名稱】型號範本已退役：改建一個品號（含品牌型號）回傳，讓只用到 id／name／brand／model 的舊測試可以先跑。 */
export async function seedEquipmentTemplate(categoryId: string, suffix: string, over: Record<string, unknown> = {}) {
  return seedPartWithCategory(categoryId, suffix, over);
}

/** 【已退役】設施架型表已停用（補丁 116），請改用 seedFacilityCard（07 設備卡）。 */
export async function seedFacilityTemplate(_suffix: string, _over: Record<string, unknown> = {}): Promise<never> {
  throw new Error('seedFacilityTemplate 已退役：設施架型表已停用，請改用 seedPartWithCategory(\'SIGN\', …) 建品號與 seedFacilityCard 建 07 設備卡');
}

/**
 * 以品號建設備卡。storeCode 可為 null（建倉庫卡時搭配 over.inventory_location_id 與 over.status='IN_STOCK'）。
 * categoryOrPart：品類 id、4 碼英文碼，或 { partId }（用既有品號，不再建新品號）。
 * 卡號、品牌、型號由資料庫依品號帶出；over.part_id 也可直接指定品號。over 裡舊的 category_id／template_id 會被忽略。
 */
export async function seedEquipment(storeCode: string | null, categoryOrPart: string | { partId: string }, suffix: string, over: Record<string, unknown> = {}) {
  const s = storeCode ? await stores() : null;
  const { category_id: _c, template_id: _t, part_id: overPart, ...rest } = over;
  const partId = (overPart as string | undefined) ?? (typeof categoryOrPart === 'object' ? categoryOrPart.partId : (await seedPartWithCategory(categoryOrPart, `${suffix}-part`)).id);
  return must(
    await adminDb().from('ga_equipment').insert({ store_id: s && storeCode ? s[storeCode].id : null, part_id: partId, name: m7Name(suffix), brand: `EB-${suffix}`, model: `EM-${suffix}`, ...rest }).select('*').single(),
    `建立設備 ${suffix}`,
  ) as any;
}

/** 倉庫卡（IN_STOCK、掛庫存位置、不屬於任何門市）。part 傳品號 id；locationId 為庫存位置 id。 */
export async function seedStockCard(locationId: string, partId: string, suffix: string, over: Record<string, unknown> = {}) {
  return seedEquipment(null, { partId }, suffix, { status: 'IN_STOCK', inventory_location_id: locationId, ...over });
}

/** 設施卡（管理分類 07：SIGN 招牌／AIRC 空調／CNTR 櫃台／RENO 裝修）。code 預設 SIGN；每次呼叫會建立一個品號與一張卡。 */
export async function seedFacilityCard(storeCode: string, suffix: string, over: Record<string, unknown> = {}, code: 'SIGN' | 'AIRC' | 'CNTR' | 'RENO' = 'SIGN') {
  return seedEquipment(storeCode, code, suffix, over);
}

/** 【相容舊名稱】seedFacility(storeCode, categoryId, suffix, over)：設施併入設備卡（07），回傳設備卡列。categoryId 請傳 07 品類（seedCategory('facility') 即 SIGN）。 */
export async function seedFacility(storeCode: string, categoryId: string, suffix: string, over: Record<string, unknown> = {}) {
  return seedEquipment(storeCode, categoryId, suffix, over);
}

/** 報修單（REPAIR）：指向設備卡（舊的 facilityId 現在也是設備卡 id，設施已併入設備），狀態可指定（未結案／已結案測試用）。 */
export async function seedRepairRequest(storeCode: string, target: { equipmentId?: string; facilityId?: string }, suffix: string, status: string, userId: string, over: Record<string, unknown> = {}) {
  const s = await stores();
  const equipmentId = target.equipmentId ?? target.facilityId ?? null;
  return must(
    await adminDb().from('ga_service_requests').insert({
      store_id: s[storeCode].id, created_by: userId, request_type: 'REPAIR', title: m7Name(suffix), description: 'm7m8 測試',
      resource_type: 'EQUIPMENT', equipment_id: equipmentId, main_status: status, ...over,
    }).select('*').single(),
    `建立報修單 ${suffix}`,
  ) as any;
}

/**
 * 以 role-matrix 帳號登入的 Supabase 客戶端（anon key + 該帳號 JWT），用來直接呼叫 ga_ws_* 資料庫函式，驗證資料庫端權限語意。
 * 密碼來自 .tmp-check/test-credentials.json（gitignored），不輸出。
 */
export async function rpcClientFor(accountKey: string): Promise<any> {
  const nodeRequire = createRequire(path.join(__dirname, 'm7m8-fixtures.ts'));
  const guard = nodeRequire('./env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
  const { env } = guard.assertDevEnvironment({ root: path.resolve(__dirname, '..', '..') });
  const { getAccount } = nodeRequire('./credentials.cjs') as { getAccount: (k: string) => { email: string; password: string } };
  const { createClient } = nodeRequire('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };
  const acct = getAccount(accountKey);
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email: acct.email, password: acct.password });
  if (login.error) throw new Error(`帳號 ${accountKey} 登入失敗（${login.error.message}）`);
  return client;
}

// 第一期 C 組：請款單送簽時每列都要選使用單位（費用類別採購預設「設備採購」）。既有的採購請款測試與使用單位無關，建立請款單時自動替沒選的明細補上測試門市 VW001；
// 要測「沒選使用單位被擋」的測試（GAP1C）呼叫 setAutoUsageUnit(false) 關閉。只影響 ga_ws_pay_request_create 的採購明細（預付款沒有明細，不動）。
let autoUsageUnit = true;
export function setAutoUsageUnit(on: boolean) { autoUsageUnit = on; }
let defaultUnitStoreId: string | null = null;
async function withDefaultUsageUnit(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const payload = args.p_payload as Record<string, unknown> | undefined;
  const lines = payload?.lines;
  if (!payload || !Array.isArray(lines) || !lines.length) return args;
  if (!defaultUnitStoreId) {
    const r = await adminDb().from('stores').select('id').eq('store_code', 'VW001').maybeSingle();
    if (r.error || !r.data) return args;
    defaultUnitStoreId = (r.data as { id: string }).id;
  }
  const unitId = defaultUnitStoreId;
  return { ...args, p_payload: { ...payload, lines: lines.map((l: any) => (l && typeof l === 'object' && !('usage_unit_id' in l) ? { ...l, usage_unit_type: 'STORE', usage_unit_id: unitId } : l)) } };
}

/** 呼叫 ga_ws_* 函式（回傳 {ok,status,data,error,...} 的 jsonb）；網路層錯誤直接丟出。 */
export async function callFn(client: any, name: string, args: Record<string, unknown>): Promise<any> {
  if (autoUsageUnit && name === 'ga_ws_pay_request_create') args = await withDefaultUsageUnit(args);
  const r = await client.rpc(name, args);
  if (r.error) return { ok: false, status: 0, error: r.error.message, code: r.error.code };
  return r.data;
}

export async function seedLocation(storeCode: string | null, suffix: string, over: Record<string, unknown> = {}) {
  const s = storeCode ? await stores() : null;
  return must(
    await adminDb().from('ga_inventory_locations').insert({ code: m7Code(suffix), name: m7Name(suffix), location_type: storeCode ? 'STORE' : 'CENTRAL_WAREHOUSE', ...(s ? { store_id: s[storeCode!].id } : {}), ...over }).select('*').single(),
    `建立庫存位置 ${suffix}`,
  ) as any;
}

/** 位置料件設定（直接寫入，測試前置資料；API 的新增另有專門測試）。 */
export async function seedLocationPart(locationId: string, partId: string, over: Record<string, unknown> = {}) {
  return must(await adminDb().from('ga_inventory_location_parts').insert({ location_id: locationId, part_id: partId, ...over }).select('*').single(), '建立位置料件設定') as any;
}

export async function seedBalance(locationId: string, partId: string, qty: number) {
  return must(await adminDb().from('ga_inventory_balances').insert({ location_id: locationId, part_id: partId, quantity_base: qty }).select('*').single(), '建立庫存餘額') as any;
}

export async function seedServiceRequest(storeCode: string, partId: string, suffix: string, status: string, userId: string) {
  const s = await stores();
  return must(
    await adminDb().from('ga_service_requests').insert({
      store_id: s[storeCode].id, created_by: userId, request_type: 'PURCHASE_SUPPLEMENT', title: m7Name(suffix), description: 'm7m8 測試', resource_type: 'PART', part_id: partId, desired_quantity: 1, main_status: status,
    }).select('*').single(),
    `建立需求單 ${suffix}`,
  ) as any;
}

export async function seedTransfer(sourceId: string, destId: string, partId: string, suffix: string, status = 'REQUESTED') {
  const t = must(await adminDb().from('ga_inventory_transfers').insert({ source_location_id: sourceId, destination_location_id: destId, status, reason: m7Name(suffix) }).select('*').single(), '建立調撥單') as any;
  must(await adminDb().from('ga_inventory_transfer_items').insert({ transfer_id: t.id, part_id: partId, quantity_input: 1 }), '建立調撥明細');
  return t;
}

// ------------------------------------------------------------------ 帳號
export type M7User = { key: string; id: string; email: string; password: string };

/** 建立測試帳號：real_store_manager（DEV 既有的真正 store_manager 角色 + 指派 VW001）、admin_ungranted（舊式管理員，沒掛任何角色）。 */
export async function setupM7Users(keys: ('real_store_manager' | 'admin_ungranted' | 'plain_member' | 'roster_supervisor' | 'roster_area_manager' | 'bare_supervisor' | 'bare_area_manager' | 'switch_supervisor' | 'switch_area_manager' | 'monthly_store_manager')[]): Promise<{ users: Record<string, M7User>; teardown: () => Promise<string[]> }> {
  runIdOrThrow();
  const db = adminDb();
  const left = await cleanupM7Users(db);
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const s = await stores();
  const users: Record<string, M7User> = {};
  for (const key of keys) {
    const email = `${M7_EMAIL_PREFIX}${key.replace(/_/g, '-')}@example.test`;
    const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `M7M8 ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    users[key] = { key, id: uid, email, password };
    must(await db.from('profiles').update({ role: key === 'admin_ungranted' ? 'admin' : 'member', job_title: '測試', department: null }).eq('id', uid), `profile ${key}`);
    if (key === 'real_store_manager') {
      const role = must(await db.from('roles').select('id').eq('code', 'store_manager').maybeSingle(), '讀取 store_manager 角色') as { id: string } | null;
      if (!role) throw new Error('DEV 沒有 store_manager 角色');
      must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
      must(await db.from('store_managers').insert({ user_id: uid, store_id: s.VW001.id, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
    }
    // 決定 A：只有無權限的 member 角色、沒有任何總務權限，只在 ZT01 門市名單上的督導／區經理（總務中心入口只靠名單身分）。
    if (key === 'bare_supervisor' || key === 'bare_area_manager') {
      // 掛沒有任何權限的 member 角色：完全沒有角色的帳號會被擋在「帳號待管理員開通」說明頁，真實的督導與區經理一定有角色。
      const memberRole = must(await db.from('roles').select('id').eq('code', 'member').maybeSingle(), '讀取 member 角色') as { id: string } | null;
      if (!memberRole) throw new Error('DEV 沒有 member 角色');
      must(await db.from('user_roles').insert({ user_id: uid, role_id: memberRole.id, is_active: true }), `user_roles ${key}`);
      must(await db.from('store_managers').insert({ user_id: uid, store_id: s.ZT01.id, role_type: key === 'bare_supervisor' ? 'supervisor' : 'area_manager', is_primary: false }), `store_managers ${key}`);
    }
    // 2026-12-01 入口總開關：同樣只在 ZT01 名單上，另掛只有「進入總務服務中心」一個權限的臨時角色（m7m8_test_ga_switch，teardown 一併刪除）。
    if (key === 'switch_supervisor' || key === 'switch_area_manager') {
      const memberRole = must(await db.from('roles').select('id').eq('code', 'member').maybeSingle(), '讀取 member 角色') as { id: string } | null;
      if (!memberRole) throw new Error('DEV 沒有 member 角色');
      const code = `${M7_ROLE_PREFIX}ga_switch`;
      let sw = must(await db.from('roles').select('id').eq('code', code).maybeSingle(), '讀取總開關測試角色') as { id: string } | null;
      if (!sw) {
        sw = must(await db.from('roles').insert({ code, name: 'M7M8 測試 總務入口總開關', description: '只有 service_center.access 的測試臨時角色', is_active: true, is_system: false }).select('id').single(), '建立總開關測試角色') as { id: string };
        const perm = must(await db.from('permissions').select('id').eq('code', 'general_affairs.service_center.access').single(), '讀取 service_center.access') as { id: string };
        must(await db.from('role_permissions').insert({ role_id: sw.id, permission_id: perm.id }), '總開關測試角色權限');
      }
      for (const roleId of [memberRole.id, sw.id]) must(await db.from('user_roles').insert({ user_id: uid, role_id: roleId, is_active: true }), `user_roles ${key}`);
      must(await db.from('store_managers').insert({ user_id: uid, store_id: s.ZT01.id, role_type: key === 'switch_supervisor' ? 'supervisor' : 'area_manager', is_primary: false }), `store_managers ${key}`);
    }
    // 2026-12-01 每月人員狀態送審後補登劇本：DEV 沒有「被指派門市＋可編輯、送審、補登」的店長帳號，
    // 臨時角色 m7m8_test_monthly_sm 只給每月人員的查看、編輯、送審、新增、補登與支援時數權限，指派 ZT01 店長（teardown 一併刪除）。
    if (key === 'monthly_store_manager') {
      const code = `${M7_ROLE_PREFIX}monthly_sm`;
      let role = must(await db.from('roles').select('id').eq('code', code).maybeSingle(), '讀取月結店長測試角色') as { id: string } | null;
      if (!role) {
        role = must(await db.from('roles').insert({ code, name: 'M7M8 測試 月結店長', description: '每月人員狀態送審後補登劇本的測試臨時角色', is_active: true, is_system: false }).select('id').single(), '建立月結店長測試角色') as { id: string };
        // DEV 的 monthly_staff_status 寫入 RLS 要 confirm 或 view_all（正式區是看門市名單），所以多掛 view_all 讓店長本人的寫入在 DEV 生效。
        const wanted = ['monthly.status.view', 'monthly.status.view_all', 'monthly.status.view_own', 'monthly.status.edit', 'monthly.status.submit', 'monthly.status.add_employee', 'monthly.status.view_stats', 'monthly.allowance.edit_support_bonus', 'monthly.allowance.edit_support_hours'];
        const perms = (must(await db.from('permissions').select('id,code').in('code', wanted), '讀取每月人員權限') as { id: string; code: string }[]) || [];
        // DEV 沒有 monthly.status.add_employee（正式區有）：只掛 DEV 存在的碼，手動新增改由管理員操作。
        if (!perms.some((p) => p.code === 'monthly.allowance.edit_support_bonus')) throw new Error('DEV 缺少 monthly.allowance.edit_support_bonus');
        must(await db.from('role_permissions').insert(perms.map((p) => ({ role_id: role!.id, permission_id: p.id }))), '月結店長測試角色權限');
      }
      must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
      must(await db.from('store_managers').insert({ user_id: uid, store_id: s.ZT01.id, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
    }
    // 在門市名單上（督導、區經理），掛 store_manager 角色：用來驗證 C12「三種名單身分都能唯讀看自己門市」。
    if (key === 'roster_supervisor' || key === 'roster_area_manager') {
      // 掛 DEV 既有的 store_manager 角色只是為了有總務服務中心的入口（service_center.access）；名單身分仍是督導／區經理。
      const role = must(await db.from('roles').select('id').eq('code', 'store_manager').maybeSingle(), '讀取 store_manager 角色') as { id: string } | null;
      if (!role) throw new Error('DEV 沒有 store_manager 角色');
      must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
      must(await db.from('store_managers').insert({ user_id: uid, store_id: s.ZT01.id, role_type: key === 'roster_supervisor' ? 'supervisor' : 'area_manager', is_primary: false }), `store_managers ${key}`);
    }
  }
  return { users, teardown: () => cleanupM7Users(db) };
}

export async function cleanupM7Users(db: any = adminDb()): Promise<string[]> {
  const log: string[] = [];
  const { data: profs } = await db.from('profiles').select('id').like('email', `${M7_EMAIL_PREFIX}%@example.test`);
  const uids = (profs || []).map((p: { id: string }) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  // 第 4 批：測試用的臨時角色（m7m8_test_*，只有測試帳號掛用）
  const tmpRoles = await db.from('roles').select('id').like('code', `${M7_ROLE_PREFIX}%`);
  const roleIds = (tmpRoles.data || []).map((r: { id: string }) => r.id);
  if (roleIds.length) {
    await db.from('user_roles').delete().in('role_id', roleIds);
    await db.from('role_permissions').delete().in('role_id', roleIds);
    const dr = await db.from('roles').delete().in('id', roleIds);
    if (dr.error) log.push(`roles: ${dr.error.message}`);
  }
  for (let page = 1; ; page += 1) {
    const r = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) {
      log.push(`listUsers: ${r.error.message}`);
      break;
    }
    const list = r.data.users || [];
    for (const u of list) {
      if (u.email && u.email.startsWith(M7_EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        const d = await db.auth.admin.deleteUser(u.id);
        if (d.error) log.push(`deleteUser: ${d.error.message}`);
      }
    }
    if (list.length < 200) break;
  }
  return log;
}

// ------------------------------------------------------------------ 清除（只刪帶標記的資料）
async function ids(db: any, table: string, col: string, like: string): Promise<string[]> {
  const out: string[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await db.from(table).select('id').like(col, like).order('id').range(from, from + 999);
    if (r.error) throw new Error(`${table}: ${r.error.message}`);
    out.push(...(r.data || []).map((x: { id: string }) => x.id));
    if (!r.data || r.data.length < 1000) break;
  }
  return out;
}
async function del(db: any, table: string, col: string, values: string[], log: string[]) {
  for (let i = 0; i < values.length; i += 100) {
    const r = await db.from(table).delete().in(col, values.slice(i, i + 100));
    if (r.error) log.push(`${table}.${col}: ${r.error.message}`);
  }
}

/** G46 水電話費請款：清除請款單、明細、事件、帳單、附件紀錄與測試廠商（標記 QA-GAUP-），並刪除回傳的附件實體檔。函式還沒套用時略過。 */
async function sweepGaup(db: any, log: string[]) {
  const r = await db.rpc('ga_dev_cleanup_ga_utility_payment');
  if (r.error) {
    if (r.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_ga_utility_payment: ${r.error.message}`);
    return;
  }
  const paths: string[] = (r.data && r.data.storage_paths) || [];
  if (paths.length) {
    const rm = await db.storage.from('general-affairs-attachments').remove(paths);
    if (rm.error) log.push(`gaup storage: ${rm.error.message}`);
  }
}

/** 呼叫第 4.5 批清除函式，並把回傳的附件實體檔一併刪除。 */
async function sweepGa45(db: any, log: string[]) {
  const r = await db.rpc('ga_dev_cleanup_m7m8_b45');
  if (r.error) {
    if (r.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_m7m8_b45: ${r.error.message}`);
    return;
  }
  const paths: string[] = (r.data && r.data.storage_paths) || [];
  if (paths.length) {
    const rm = await db.storage.from('general-affairs-attachments').remove(paths);
    if (rm.error) log.push(`ga45 storage: ${rm.error.message}`);
  }
}

/** 清除本測試建立的全部總務資料（標記：名稱 [自動測試]M7M8 T…、代碼 M7M8T…）。回傳殘留說明（空陣列代表乾淨）。 */
export async function cleanupM7M8(): Promise<string[]> {
  const db = adminDb();
  const log: string[] = [];
  const partIds = await ids(db, 'ga_parts', 'name', MARK_LIKE);
  const eqIds = await ids(db, 'ga_equipment', 'name', MARK_LIKE);
  const locIds = await ids(db, 'ga_inventory_locations', 'name', MARK_LIKE);
  const reqIds = await ids(db, 'ga_service_requests', 'title', MARK_LIKE);
  const transferIds = await ids(db, 'ga_inventory_transfers', 'reason', MARK_LIKE);
  const woIds = await ids(db, 'maintenance_requests', 'title', MARK_LIKE);

  // 第 2 批：異動紀錄、轉移單（含照片檔）、匯入批次（先刪，資產之後才刪）
  const transferIds2 = await ids(db, 'ga_asset_transfers', 'asset_name', MARK_LIKE);
  const eventIds = await ids(db, 'ga_asset_events', 'asset_name', MARK_LIKE);
  await del(db, 'ga_asset_events', 'id', eventIds, log);
  if (transferIds2.length) {
    await del(db, 'ga_asset_events', 'transfer_id', transferIds2, log);
    const ph = await db.from('ga_asset_transfer_photos').select('storage_path').in('transfer_id', transferIds2);
    const phPaths = (ph.data || []).map((x: { storage_path: string }) => x.storage_path);
    if (phPaths.length) await db.storage.from('general-affairs-attachments').remove(phPaths);
    await del(db, 'ga_asset_transfers', 'id', transferIds2, log);
  }
  const batchIds = await ids(db, 'ga_asset_import_batches', 'file_name', MARK_LIKE);
  await del(db, 'ga_asset_import_batches', 'id', batchIds, log);

  // ga-s2 F4：設備報廢單（引用設備與需求單）：先刪照片實體檔與報廢單（照片、事件跟著 CASCADE；事件只有後台維護身分能刪，這裡用 service_role）
  {
    const orderIds = new Set<string>();
    for (const [col, list] of [['equipment_id', eqIds], ['replacement_equipment_id', eqIds], ['request_id', reqIds]] as const) {
      for (let i = 0; i < list.length; i += 100) {
        const r = await db.from('ga_equipment_scrap_orders').select('id').in(col, list.slice(i, i + 100));
        if (r.error) { if (r.error.code !== '42P01' && r.error.code !== 'PGRST205') log.push(`scrap orders: ${r.error.message}`); break; }
        for (const x of r.data || []) orderIds.add(x.id);
      }
    }
    const scrapIds = Array.from(orderIds);
    if (scrapIds.length) {
      const ph = await db.from('ga_equipment_scrap_photos').select('storage_path').in('order_id', scrapIds);
      const phPaths = (ph.data || []).map((x: { storage_path: string }) => x.storage_path);
      if (phPaths.length) {
        const rm = await db.storage.from('general-affairs-attachments').remove(phPaths);
        if (rm.error) log.push(`scrap photo storage: ${rm.error.message}`);
      }
      await del(db, 'ga_equipment_scrap_orders', 'id', scrapIds, log);
    }
  }
  // 附件（紀錄與實體檔；這些檔案是測試自己上傳的）
  const resourceIds = [...partIds, ...eqIds, ...reqIds];
  const paths: string[] = [];
  for (let i = 0; i < resourceIds.length; i += 100) {
    const r = await db.from('ga_resource_attachments').select('id,storage_path').in('resource_id', resourceIds.slice(i, i + 100));
    if (r.error) log.push(`attachments: ${r.error.message}`);
    else paths.push(...(r.data || []).map((x: { storage_path: string }) => x.storage_path));
  }
  await del(db, 'ga_resource_attachments', 'resource_id', resourceIds, log);
  if (paths.length) {
    const rm = await db.storage.from('general-affairs-attachments').remove(paths);
    if (rm.error) log.push(`storage: ${rm.error.message}`);
  }

  // 第 5 批（G18 工單）：工單附件（含刪除工單後只標記刪除、資源已不存在的，以檔名前綴 m7m8t- 辨識）、儲存檔、舊照片列與舊 bucket 檔
  {
    const attPaths: string[] = [];
    const attIds: string[] = [];
    const ar = await db.from('ga_resource_attachments').select('id,storage_path').in('resource_type', ['MAINTENANCE_REQUEST', 'MAINTENANCE_UPDATE']).like('file_name', `${M7_FILE_PREFIX}%`);
    if (ar.error) log.push(`wo attachments: ${ar.error.message}`);
    for (const x of ar.data || []) { attIds.push(x.id); attPaths.push(x.storage_path); }
    await del(db, 'ga_resource_attachments', 'id', attIds, log);
    if (attPaths.length) {
      const rm = await db.storage.from('general-affairs-attachments').remove(attPaths);
      if (rm.error) log.push(`wo storage: ${rm.error.message}`);
    }
    if (woIds.length) {
      const legacy: string[] = [];
      const p1 = await db.from('maintenance_photos').select('storage_path').in('request_id', woIds);
      for (const x of p1.data || []) legacy.push(x.storage_path);
      const ups = await db.from('maintenance_updates').select('id').in('request_id', woIds);
      const upIds = (ups.data || []).map((x: { id: string }) => x.id);
      if (upIds.length) {
        const p2 = await db.from('maintenance_update_photos').select('storage_path').in('update_id', upIds);
        for (const x of p2.data || []) legacy.push(x.storage_path);
      }
      if (legacy.length) {
        const rm = await db.storage.from('maintenance-photos').remove(legacy);
        if (rm.error) log.push(`legacy photo storage: ${rm.error.message}`);
      }
    }
  }
  await del(db, 'ga_part_target_compatibilities', 'part_id', partIds, log);
  await del(db, 'ga_part_target_compatibilities', 'target_id', [...partIds, ...eqIds], log);
  // 第二批：需求單選卡出庫單（引用需求單與設備卡）要在刪需求單、設備之前清掉（出庫單明細先刪）
  {
    const issueIds = new Set<string>();
    for (const [col, list] of [['request_id', reqIds]] as const) {
      for (let i = 0; i < list.length; i += 100) {
        const r = await db.from('ga_card_issues').select('id').in(col, list.slice(i, i + 100));
        if (r.error) { if (r.error.code !== '42P01' && r.error.code !== 'PGRST205') log.push(`ga_card_issues: ${r.error.message}`); break; }
        for (const x of r.data || []) issueIds.add(x.id);
      }
    }
    await del(db, 'ga_card_issue_items', 'equipment_id', eqIds, log);
    await del(db, 'ga_card_issue_items', 'issue_id', Array.from(issueIds), log);
    await del(db, 'ga_card_issues', 'id', Array.from(issueIds), log);
  }
  await del(db, 'ga_inventory_transfer_items', 'transfer_id', transferIds, log);
  await del(db, 'ga_inventory_transfers', 'id', transferIds, log);
  // 測試真的過帳（呼叫過帳函式）留下的流水有不可改刪觸發器：用 DEV 專用清除函式（只處理名稱帶標記的位置與料件）清掉，之後才能刪餘額、位置與料件。
  // 第 4 批：採購單、進貨、配發、測試供應商（事件表有不可改刪觸發器，用 DEV 專用函式；函式還沒套用時略過）
  // 第 4.5 批（G45）：請款單與事件、發票與連結、發票與進貨單附件紀錄（事件表有不可改刪觸發器，用 DEV 專用函式）。要在刪採購單、進貨之前執行；函式還沒套用時略過。
  await sweepGa45(db, log);
  await sweepGaup(db, log); // G46 水電請款單與帳單先清（它們引用的是水電廠商，與採購單無關）
  const sweptPo = await db.rpc('ga_dev_cleanup_m7m8_purchasing');
  if (sweptPo.error && sweptPo.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_m7m8_purchasing: ${sweptPo.error.message}`);
  await sweepGa45(db, log); // 採購單清掉後，再清沒有採購單參照的 QA-GA45- 測試廠商
  const swept = await db.rpc('ga_dev_cleanup_m7m8_inventory');
  if (swept.error && swept.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_m7m8_inventory: ${swept.error.message}`);
  await del(db, 'ga_inventory_balances', 'part_id', partIds, log);
  await del(db, 'ga_inventory_balances', 'location_id', locIds, log);
  await del(db, 'ga_inventory_location_parts', 'part_id', partIds, log);
  await del(db, 'ga_inventory_location_parts', 'location_id', locIds, log);
  await del(db, 'ga_service_requests', 'id', reqIds, log);
  await del(db, 'maintenance_requests', 'id', woIds, log);
  await del(db, 'maintenance_categories', 'id', await ids(db, 'maintenance_categories', 'name', MARK_LIKE), log);
  // 第一批（交接、盤點、期初建檔）：引用設備的交接單、暫管清單、盤點計畫與保管事件先清（事件表有不可改刪觸發器，service_role 可刪）。
  await sweepGajPre(db, log, eqIds, MARK_LIKE);
  // 商品主檔：財產事件表有不可改刪觸發器且指向設備，先用 DEV 專用函式清掉這些測試設備的財產事件（函式還沒套用時略過）。
  if (eqIds.length) {
    const sweptEv = await db.rpc('ga_dev_cleanup_property_events', { p_equipment_ids: eqIds });
    if (sweptEv.error && sweptEv.error.code !== 'PGRST202') log.push(`ga_dev_cleanup_property_events: ${sweptEv.error.message}`);
  }
  // 卡號流水：先記下測試卡的「品類碼 + 取得日期」（asset_code 前 12 碼），卡刪除後若沒有其他卡共用才刪流水列
  const cardPrefixes = new Set<string>();
  for (let i = 0; i < eqIds.length; i += 100) {
    const r = await db.from('ga_equipment').select('asset_code').in('id', eqIds.slice(i, i + 100));
    for (const x of r.data || []) if (x.asset_code && /^[A-Z]{4}[0-9]{8}/.test(x.asset_code)) cardPrefixes.add(x.asset_code.slice(0, 12));
  }
  await del(db, 'ga_equipment', 'id', eqIds, log);
  for (const prefix of cardPrefixes) {
    const others = await db.from('ga_equipment').select('id', { count: 'exact', head: true }).like('asset_code', `${prefix}%`);
    if (others.error || (others.count || 0) > 0) continue;
    const cat = await db.from('ga_item_categories').select('id').eq('code', prefix.slice(0, 4)).maybeSingle();
    if (!cat.data) continue;
    const d = `${prefix.slice(4, 8)}-${prefix.slice(8, 10)}-${prefix.slice(10, 12)}`;
    const r = await db.from('ga_card_no_seq').delete().eq('item_category_id', cat.data.id).eq('acquired_on', d);
    if (r.error && r.error.code !== '42P01' && r.error.code !== 'PGRST205') log.push(`ga_card_no_seq: ${r.error.message}`);
  }
  // 品號貼標位置範例圖（先刪圖紀錄與實體檔，品號才刪得掉；有圖的品號被軟刪除時紀錄仍在，一樣要刪）
  if (partIds.length) {
    const lbPaths: string[] = [];
    for (let i = 0; i < partIds.length; i += 100) {
      const lb = await db.from('ga_part_label_images').select('storage_path').in('part_id', partIds.slice(i, i + 100));
      if (lb.error) { if (lb.error.code !== '42P01' && lb.error.code !== 'PGRST205') log.push(`ga_part_label_images: ${lb.error.message}`); break; }
      lbPaths.push(...(lb.data || []).map((x: { storage_path: string }) => x.storage_path));
    }
    await del(db, 'ga_part_label_images', 'part_id', partIds, log);
    // 另外依路徑前置 parts/{id}/label-position/ 清檔（上傳了檔但紀錄沒寫成功的殘檔）
    for (const pid of partIds) {
      const ls = await db.storage.from('general-affairs-attachments').list(`parts/${pid}/label-position`, { limit: 100 });
      for (const f of ls.data || []) lbPaths.push(`parts/${pid}/label-position/${f.name}`);
    }
    if (lbPaths.length) {
      const rm = await db.storage.from('general-affairs-attachments').remove(lbPaths);
      if (rm.error) log.push(`label image storage: ${rm.error.message}`);
    }
  }
  await del(db, 'ga_parts', 'id', partIds, log);
  await del(db, 'ga_inventory_locations', 'id', locIds, log);

  // 測試自建品類（seedItemCategory；名稱帶標記）：先清品號序號與卡號流水列，再刪品類（品號與卡都已刪光才刪得掉）
  {
    const catIds = await ids(db, 'ga_item_categories', 'name', MARK_LIKE);
    await del(db, 'ga_item_part_seq', 'item_category_id', catIds, log);
    await del(db, 'ga_card_no_seq', 'item_category_id', catIds, log);
    await del(db, 'ga_item_categories', 'id', catIds, log);
    const left = await ids(db, 'ga_item_categories', 'name', MARK_LIKE);
    if (left.length) log.push(`ga_item_categories 殘留 ${left.length} 筆`);
  }
  // 第 6 批（G23）：水電帳單（供應商名稱 QA-GA6-）與其附件（紀錄與實體檔）。帳單寫入走資料庫函式，這裡用 service role 直接刪除（刪除不經觸發器）。
  {
    const billIds = await ids(db, 'ga_utility_bills', 'provider_name', `${GA6_PREFIX}%`);
    if (billIds.length) {
      const attPaths: string[] = [];
      for (let i = 0; i < billIds.length; i += 100) {
        const r = await db.from('ga_resource_attachments').select('storage_path').eq('resource_type', 'UTILITY_BILL').in('resource_id', billIds.slice(i, i + 100));
        if (r.error) log.push(`bill attachments: ${r.error.message}`);
        else attPaths.push(...(r.data || []).map((x: { storage_path: string }) => x.storage_path));
      }
      await del(db, 'ga_resource_attachments', 'resource_id', billIds, log);
      if (attPaths.length) {
        const rm = await db.storage.from('general-affairs-attachments').remove(attPaths);
        if (rm.error) log.push(`bill storage: ${rm.error.message}`);
      }
      await del(db, 'ga_utility_bills', 'id', billIds, log);
    }
  }
  // 第 6 批（G20／G21）：廠商（名稱 QA-GA6-）、服務分類與區域（代碼 QA-GA6-，先刪子層）。採購單或工單若還參照廠商，前面已先清掉。
  {
    await del(db, 'ga_vendors', 'id', await ids(db, 'ga_vendors', 'name', `${GA6_PREFIX}%`), log);
    for (const table of ['ga_service_categories', 'ga_service_regions']) {
      for (let round = 0; round < 8; round += 1) {
        const all = await ids(db, table, 'code', `${GA6_PREFIX}%`);
        if (!all.length) break;
        const parents = new Set<string>();
        const p = await db.from(table).select('parent_id').in('id', all);
        for (const r of p.data || []) if (r.parent_id) parents.add(r.parent_id);
        const leaves = all.filter((id) => !parents.has(id));
        const r = await db.from(table).delete().in('id', leaves);
        if (r.error) {
          log.push(`${table}: ${r.error.message}`);
          break;
        }
      }
    }
  }
  await sweepGajPost(db, log, MARK_LIKE);
  for (const [table, col, like] of [
    ['ga_utility_bills', 'provider_name', `${GA6_PREFIX}%`], ['ga_vendors', 'name', `${GA6_PREFIX}%`], ['ga_service_categories', 'code', `${GA6_PREFIX}%`], ['ga_service_regions', 'code', `${GA6_PREFIX}%`],
    ['ga_parts', 'name', MARK_LIKE],
    ['ga_equipment', 'name', MARK_LIKE], ['ga_inventory_locations', 'name', MARK_LIKE], ['ga_service_requests', 'title', MARK_LIKE],
    ['ga_asset_transfers', 'asset_name', MARK_LIKE], ['ga_asset_events', 'asset_name', MARK_LIKE], ['ga_asset_import_batches', 'file_name', MARK_LIKE],
    ['ga_vendors', 'name', MARK_LIKE], ['ga_purchase_orders', 'notes', MARK_LIKE],
  ] as const) {
    const left = await ids(db, table, col, like);
    if (left.length) log.push(`${table} 殘留 ${left.length} 筆`);
  }
  return log;
}

/**
 * 基準保護：測試前確認 DEV 的品類種子資料沒有被改動（只讀）。
 * 第二批整併後檢查：品類（ga_item_categories）至少 44 筆（40 筆原有 + 07 設施 4 筆）、管理分類至少 7 筆、設施品類 SIGN／AIRC／CNTR／RENO 都在 07，
 * 並確認補丁 112 的新表 ga_card_no_seq 存在。
 */
export async function assertGaBaseline() {
  const db = adminDb();
  const cats = await db.from('ga_item_categories').select('id', { count: 'exact', head: true }).not('name', 'like', MARK_LIKE);
  if (cats.error) throw new Error(`ga_item_categories: ${cats.error.message}`);
  if ((cats.count || 0) < 44) throw new Error(`ga_item_categories 種子資料只有 ${cats.count} 筆（預期至少 44），DEV 基準異常，停止測試`);
  const mg = await db.from('ga_item_mgmt_categories').select('code', { count: 'exact', head: true });
  if (mg.error) throw new Error(`ga_item_mgmt_categories: ${mg.error.message}`);
  if ((mg.count || 0) < 7) throw new Error(`ga_item_mgmt_categories 只有 ${mg.count} 筆（預期至少 7，含 07 設施），DEV 基準異常，停止測試`);
  const fac = await db.from('ga_item_categories').select('code').eq('mgmt_code', '07').in('code', ['SIGN', 'AIRC', 'CNTR', 'RENO']);
  if (fac.error) throw new Error(`ga_item_categories 07: ${fac.error.message}`);
  if ((fac.data || []).length < 4) throw new Error('管理分類 07 設施的品類 SIGN／AIRC／CNTR／RENO 不齊全，DEV 基準異常（先套補丁 112），停止測試');
  const seq = await db.from('ga_card_no_seq').select('item_category_id', { count: 'exact', head: true });
  if (seq.error) throw new Error(`ga_card_no_seq: ${seq.error.message}（先套補丁 112）`);
}

/** 讀庫回資料列（只讀，供寫入後回讀比對）。 */
export async function row(table: string, id: string): Promise<any | null> {
  return must(await adminDb().from(table).select('*').eq('id', id).maybeSingle(), `讀取 ${table}`);
}
export async function rowsWhere(table: string, col: string, value: string): Promise<any[]> {
  return (must(await adminDb().from(table).select('*').eq(col, value), `讀取 ${table}`) as any[]) || [];
}

// ------------------------------------------------------------------ 第 5 批（G18／G19）工單種子
/**
 * 維修工單種子（直接寫入，測試前置資料；工單函式另有專門測試）。標題帶 [自動測試]M7M8 標記，只用 VW／ZT 測試門市。
 * over 可指定 status、progress_stage、reported_by、ga_service_request_id、category_id 等欄位；預設回報人是 reporterId。
 */
export async function seedWorkOrder(storeCode: string, suffix: string, reporterId: string, over: Record<string, unknown> = {}) {
  const s = await stores();
  return must(
    await adminDb().from('maintenance_requests').insert({
      store_id: s[storeCode].id, title: m7Name(suffix), description: 'm7m8 工單測試', reported_by: reporterId, reporter_name: 'M7M8 回報人', status: 'UNACCEPTED', priority: 'normal', ...over,
    }).select('*').single(),
    `建立工單 ${suffix}`,
  ) as any;
}

/** 維修分類（DEV 專用種子之外，測試自己的；名稱帶標記，cleanupM7M8 清除）。 */
export async function seedMaintenanceCategory(suffix: string, over: Record<string, unknown> = {}) {
  return must(await adminDb().from('maintenance_categories').insert({ name: m7Name(suffix), sort_order: 900, ...over }).select('*').single(), `建立維修分類 ${suffix}`) as any;
}
