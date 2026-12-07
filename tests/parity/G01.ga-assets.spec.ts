import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs } from '../support/auth';
import { assertNoUnlistedDiffs, loadMap, ParityRecorder, type Diff } from '../support/parity';
import {
  adminDb, apiForUser, assertGaBaseline, cleanupM7M8, m7Code, m7Name, rowsWhere, seedBalance, seedLocation, seedPartWithCategory,
  setupM7Users, M7_FILE_PREFIX, type M7User,
} from '../support/m7m8-fixtures';
import { makePng } from '../support/png';
import { gaNavigation } from '../../lib/workspace/general-affairs/nav';
import { resolveAccess } from '../../lib/workspace/permission-semantics';
import { getVisibleGeneralAffairsNavGroups, flattenGeneralAffairsNavItems } from '../../components/general-affairs/navigation';

// M7/M8 G01-G05 對等層：舊版 /api/general-affairs/**（分類、料件、型號與架型、適用料件、附件）與新版 /api/workspace/general-affairs/** 同一個登入者、同一份輸入逐項比對；
// 寫入以 service role 回讀資料庫欄位比對。差異都列在 tests/parity/allowlist.json（page: ga-assets）：Q3 附件、Q4 分類、Q5 店長欄位、Q6 料件、Q7 型號與架型，以及搜尋輸入壞掉的修正。
const map = loadMap('ga-assets');
const rec = new ParityRecorder('ga-assets');
const record = (input: Parameters<typeof rec.record>[0]) => rec.record({ ...input, diffs: input.diffs.map((d) => ({ ...d, detail: d.detail ?? JSON.stringify({ legacy: d.legacy, native: d.native }).slice(0, 220) })) });
const entry = (id: string) => map.entries.find((e) => e.id === id)!;
const L = '/api/general-affairs';
const N = '/api/workspace/general-affairs';
const apis: Record<string, APIRequestContext> = {};
let users: Record<string, M7User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let ctx: { itemCat: any };
const dropItemCat = async () => {
  const cats = (await adminDb().from('ga_item_categories').select('id').eq('code', 'GPQA')).data || [];
  if (!cats.length) return;
  await adminDb().from('ga_item_part_seq').delete().in('item_category_id', cats.map((c: any) => c.id));
  await adminDb().from('ga_item_categories').delete().in('id', cats.map((c: any) => c.id));
};
const ROLES = ['ga_staff', 'ga_works', 'ga_part_view', 'ga_part_edit', 'ga_category_view', 'ga_category_edit', 'ga_template_view', 'ga_template_edit', 'ga_facility_view', 'ga_facility_edit', 'ga_store_manager_b', 'ga_vendor_manager', 'denied', 'ga_vendor_view', 'ga_vendor_edit', 'store_manager'];

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  for (const k of ROLES) apis[k] = await apiAs(k);
  const s = await setupM7Users(['real_store_manager']);
  users = s.users;
  teardownUsers = s.teardown;
  apis.real_store_manager = await apiForUser(users.real_store_manager);
  await dropItemCat();
  const itemCat = await adminDb().from('ga_item_categories').insert({ mgmt_code: '01', code: 'GPQA', name: '[自動測試]M7M8 GP 品類', default_asset_class_code: null, default_useful_life_years: 3, label_spec: 'BIG' }).select('*').single();
  if (itemCat.error) throw new Error(`建立測試品類失敗：${itemCat.error.message}`);
  ctx = { itemCat: itemCat.data };
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  await dropItemCat();
  expect(await teardownUsers(), '清除帳號').toEqual([]);
});

const body = async (r: any) => r.json().catch(() => ({}));
const sortById = (rows: any[]) => [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
const pickCols = (r: any, cols: string[]) => Object.fromEntries(cols.map((c) => [c, r?.[c] ?? null]));
/** 逐欄比對兩列，差異放進 diffs（key 為 <列鍵>#<欄位>）。 */
function diffRows(diffs: Diff[], label: string, legacy: any, native: any, cols: string[]) {
  for (const c of cols) {
    const a = legacy?.[c] ?? null, b = native?.[c] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) diffs.push({ kind: 'changed', key: `${label}#${c}`, legacy: a, native: b });
  }
}
function diffKeys(diffs: Diff[], label: string, legacy: any, native: any) {
  for (const k of Object.keys(native || {})) if (!(k in (legacy || {}))) diffs.push({ kind: 'only-native', key: `${label}#${k}` });
  for (const k of Object.keys(legacy || {})) if (!(k in (native || {}))) diffs.push({ kind: 'only-legacy', key: `${label}#${k}` });
}
const SYS = new Set(['part_code_assigned_at', 'specification', 'brand', 'id', 'created_at', 'updated_at', 'created_by', 'updated_by', 'deleted_at', 'deleted_by', 'name', 'code', 'part_code', 'item_category_id', 'legacy_part_code', 'model', 'storage_path', 'uploaded_at', 'uploaded_by', 'file_name']);
// 整併第二批（使用者定稿，計畫第 7 節）：料件分類改為品類與品號。舊版回的 category（料件分類）已退場；新版多回品號相關欄位與 item_category。
// 這兩類欄位是設計上的結構變更，不列為對等差異；其餘欄位仍逐欄比對。
const B2_RETIRED_LEGACY = ['category'];
const B2_NEW_NATIVE = ['legacy_part_code', 'part_code_assigned_at', 'default_warranty_months', 'label_position_note', 'item_category'];
const without = (r: any, keys: string[]) => Object.fromEntries(Object.entries(r || {}).filter(([k]) => !keys.includes(k)));
const dbCols = (r: any) => Object.keys(r || {}).filter((k) => !SYS.has(k));
const form = (files: { name: string; mimeType: string; buffer: Buffer }[], fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files) fd.append('files', new Blob([new Uint8Array(f.buffer)], { type: f.mimeType }), f.name);
  return fd;
};

test('料件清單：同一個搜尋、同一個登入者，料件 id 與欄位相同；店長看不到備註；搜尋含逗號括號時舊版壞掉、新版正常', async () => {
  const e = entry('parts-read');
  for (let i = 0; i < 4; i += 1) await seedPartWithCategory(ctx.itemCat.id, `PR${i}`, { brand: `PB${i}`, notes: `備註 ${i}` });
  await seedPartWithCategory(ctx.itemCat.id, 'PR-off', { is_active: false });
  const diffs: Diff[] = [];
  let compared = 0;
  for (const role of ['ga_staff', 'ga_part_view', 'ga_part_edit', 'real_store_manager']) {
    const lr = await apis[role].get(`${L}/parts?search=${encodeURIComponent('[自動測試]M7M8')}&pageSize=100&sortBy=name&sortOrder=asc`);
    const nr = await apis[role].get(`${N}/parts?search=${encodeURIComponent('[自動測試]M7M8')}&pageSize=100&sortBy=name&sortOrder=asc`);
    if (lr.status() !== nr.status()) diffs.push({ kind: 'status', key: `${role}:status`, legacy: lr.status(), native: nr.status() });
    const legacy = await body(lr);
    const native = await body(nr);
    expect(legacy.data?.length, role).toBeGreaterThan(3);
    if (legacy.meta.total !== native.meta.total) diffs.push({ kind: 'count', key: `${role}:total`, legacy: legacy.meta.total, native: native.meta.total });
    const nm = new Map((native.data as any[]).map((r) => [r.id, r]));
    for (const l0 of legacy.data as any[]) {
      const n0 = nm.get(l0.id);
      const l: any = without(l0, B2_RETIRED_LEGACY);
      const n: any = n0 && without(n0, B2_NEW_NATIVE.concat(B2_RETIRED_LEGACY));
      compared += 1;
      if (!n) { diffs.push({ kind: 'only-legacy', key: `${role}:${l.id}` }); continue; }
      const q5 = role === 'real_store_manager';
      diffRows(diffs, `${role}:${l.id}`, l, n, Object.keys(l).filter((k) => !(q5 && k === 'notes')));
      if (q5) {
        if ('notes' in l && !('notes' in n) && !diffs.some((d) => d.key === 'q5-store-manager-notes')) diffs.push({ kind: 'only-legacy', key: 'q5-store-manager-notes' });
        const { notes: _a, ...lrest } = l;
        diffKeys(diffs, `${role}`, lrest, n);
      } else diffKeys(diffs, `${role}`, l, n);
    }
    diffKeys(diffs, `${role}:top`, legacy, native);
  }
  // 搜尋輸入逗號、括號
  for (const q of ['螺絲(M4),長', 'a,b', '")']) {
    const lr = await apis.ga_staff.get(`${L}/parts?search=${encodeURIComponent(q)}`);
    const nr = await apis.ga_staff.get(`${N}/parts?search=${encodeURIComponent(q)}`);
    compared += 1;
    if (lr.status() !== nr.status()) diffs.push({ kind: 'status', key: 'parts-search-special-chars', legacy: lr.status(), native: nr.status() });
    expect(nr.status()).toBe(200);
  }
  assertNoUnlistedDiffs(record({ entry: e.id, mechanism: 'api-read', title: '料件清單', legacy: { endpoint: `GET ${L}/parts` }, native: { endpoint: `GET ${N}/parts`, status: 200 }, compared: { rows: compared }, diffs }));
});

test('附件讀取：附件 id、檔名、格式、大小相同，簽名網址由 24 小時改 10 分鐘且不回儲存路徑', async () => {
  const eAtt = entry('attachments-read');
  const p1 = await seedPartWithCategory(ctx.itemCat.id, 'CR1');

  const png = makePng({ width: 32, height: 32, inkPixels: 6 });
  const up = await apis.ga_staff.post(`${N}/attachments`, { multipart: form([{ name: `${M7_FILE_PREFIX}p.png`, mimeType: 'image/png', buffer: png }, { name: `${M7_FILE_PREFIX}p.pdf`, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') }], { resource_type: 'PART', resource_id: p1.id, purpose: 'GENERAL' }) });
  expect(up.status()).toBe(201);
  const ad: Diff[] = [];
  const la = await body(await apis.ga_staff.get(`${L}/attachments?resourceType=PART&resourceId=${p1.id}`));
  const na = await body(await apis.ga_staff.get(`${N}/attachments?resourceType=PART&resourceId=${p1.id}`));
  expect(la.data).toHaveLength(2);
  const nmap = new Map((na.data as any[]).map((r) => [r.id, r]));
  const ttl = (url: string) => { const t = new URL(url).searchParams.get('token'); const p = JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString()); return p.exp - p.iat; };
  for (const l of la.data as any[]) {
    const n = nmap.get(l.id);
    diffRows(ad, `att:${l.id}`, l, n, ['id', 'resource_type', 'resource_id', 'purpose', 'file_name', 'content_type', 'size_bytes', 'is_primary', 'sort_order', 'uploaded_by']);
    diffKeys(ad, 'att', l, n);
    if (ttl(l.signed_url) !== ttl(n.signed_url)) ad.push({ kind: 'changed', key: 'att#signed_url_ttl', legacy: ttl(l.signed_url), native: ttl(n.signed_url) });
  }
  assertNoUnlistedDiffs(record({ entry: eAtt.id, mechanism: 'api-read', title: '附件列表', legacy: { endpoint: `GET ${L}/attachments` }, native: { endpoint: `GET ${N}/attachments`, status: 200 }, compared: { rows: 2 }, diffs: ad }));
});

test('料件寫入：新增只剩新版（舊版已關閉回 400）；編輯回讀相同；Q6 重複、有庫存改單位、有庫存刪除，舊版放行、新版擋下；缺欄位與權限錯誤相同', async () => {
  const e = entry('part-write');
  const diffs: Diff[] = [];
  const fields = (suffix: string, over: Record<string, unknown> = {}) => ({ name: m7Name(suffix), brand: 'PB', model: `PM-${suffix}`, specification: `PS-${suffix}`, base_unit: '個', purchase_unit: '箱', purchase_to_base_rate: 6, minimum_issue_qty: 2, allow_unpacking: true, tags: ['x'], notes: '備註', ...over });
  // 新版：品類必選、品號由系統產生
  const input = (suffix: string, over: Record<string, unknown> = {}) => ({ item_category_id: ctx.itemCat.id, ...fields(suffix), ...over });
  // 舊版新增已關閉（無法取品號），舊版這邊的對照列改由資料庫直接建立，欄位與新版相同
  const legacyPart = (suffix: string, over: Record<string, unknown> = {}) => seedPartWithCategory(ctx.itemCat.id, suffix, { part_code: m7Code(suffix), ...fields(suffix), ...over });
  const closed = await apis.ga_staff.post(`${L}/parts`, { data: { ...fields('WC'), part_code: m7Code('WC') } });
  expect(closed.status()).toBe(400);
  const b = await apis.ga_staff.post(`${N}/parts`, { data: input('WB') });
  expect(b.status()).toBe(201);
  const ra = await legacyPart('WA');
  const rb = (await body(b)).data;
  const da = (await rowsWhere('ga_parts', 'id', ra.id))[0], db = (await rowsWhere('ga_parts', 'id', rb.id))[0];
  diffRows(diffs, 'create', da, db, dbCols(da));
  const pa = await apis.ga_staff.patch(`${L}/parts/${ra.id}`, { data: { description: '新說明', minimum_issue_qty: 3, is_active: false } });
  const pb = await apis.ga_staff.patch(`${N}/parts/${rb.id}`, { data: { description: '新說明', minimum_issue_qty: 3, is_active: false } });
  if (pa.status() !== pb.status()) diffs.push({ kind: 'status', key: 'edit:status', legacy: pa.status(), native: pb.status() });
  diffRows(diffs, 'edit', (await rowsWhere('ga_parts', 'id', ra.id))[0], (await rowsWhere('ga_parts', 'id', rb.id))[0], ['description', 'minimum_issue_qty', 'is_active']);
  for (const [label, data] of [['no-name', input('WX', { name: '' })], ['no-unit', input('WY', { base_unit: '' })], ['manual-code', input('WA', { part_code: m7Code('WA') })], ['no-item-category', input('WN', { item_category_id: '' })], ['system-field', input('WZ', { created_by: 'x' })]] as const) {
    expect((await apis.ga_staff.post(`${N}/parts`, { data })).status(), `create-error:${label}`).toBe(400);
  }
  for (const role of ['ga_part_view', 'denied']) {
    const x = await apis[role].post(`${L}/parts`, { data: input('WP') });
    const y = await apis[role].post(`${N}/parts`, { data: input('WP') });
    if (x.status() !== y.status()) diffs.push({ kind: 'status', key: `create-permission:${role}`, legacy: x.status(), native: y.status() });
  }
  // Q6 重複（品牌＋型號＋規格）
  // 舊版新增已關閉；新版先建一筆，同品牌型號規格再建第二筆要 409 DUPLICATE（舊版原本直接放行）
  const dupN = await apis.ga_staff.post(`${N}/parts`, { data: input('DN', { model: 'DUPM2', specification: 'DUPS2', brand: 'DUPB2' }) });
  const dupN2 = await apis.ga_staff.post(`${N}/parts`, { data: input('DN2', { model: 'DUPM2', specification: 'DUPS2', brand: 'DUPB2' }) });
  expect(dupN.status()).toBe(201);
  expect(dupN2.status()).toBe(409);
  // Q6 有庫存改單位、刪除
  const loc = await seedLocation(null, 'WL');
  await seedBalance(loc.id, ra.id, 2);
  await seedBalance(loc.id, rb.id, 2);
  const ul = await apis.ga_staff.patch(`${L}/parts/${ra.id}`, { data: { base_unit: '箱', purchase_unit: null, purchase_to_base_rate: null } });
  const un = await apis.ga_staff.patch(`${N}/parts/${rb.id}`, { data: { base_unit: '箱', purchase_unit: null, purchase_to_base_rate: null } });
  if (ul.status() !== un.status()) diffs.push({ kind: 'status', key: 'part-unit-change-with-stock', legacy: ul.status(), native: un.status() });
  const xl = await apis.ga_staff.delete(`${L}/parts/${ra.id}`, { data: { deletion_reason: '對等' } });
  const xn = await apis.ga_staff.delete(`${N}/parts/${rb.id}`, { data: { deletion_reason: '對等' } });
  if (xl.status() !== xn.status()) diffs.push({ kind: 'status', key: 'part-delete-with-stock', legacy: xl.status(), native: xn.status() });
  // 沒庫存、沒未結單時刪除：兩邊都成功，回讀相同
  const c1 = await legacyPart('XL', { model: 'XM1', specification: 'XS1' });
  const c2 = (await body(await apis.ga_staff.post(`${N}/parts`, { data: input('XN', { model: 'XM2', specification: 'XS2' }) }))).data;
  const d1 = await apis.ga_staff.delete(`${L}/parts/${c1.id}`, { data: { deletion_reason: '一樣的原因' } });
  const d2 = await apis.ga_staff.delete(`${N}/parts/${c2.id}`, { data: { deletion_reason: '一樣的原因' } });
  if (d1.status() !== d2.status()) diffs.push({ kind: 'status', key: 'part-delete-clean:status', legacy: d1.status(), native: d2.status() });
  diffRows(diffs, 'delete', (await rowsWhere('ga_parts', 'id', c1.id))[0], (await rowsWhere('ga_parts', 'id', c2.id))[0], ['is_active', 'deletion_reason']);
  const r1 = (await rowsWhere('ga_parts', 'id', c1.id))[0], r2 = (await rowsWhere('ga_parts', 'id', c2.id))[0];
  expect(!!r1.deleted_at && !!r2.deleted_at && r1.deleted_by === r2.deleted_by).toBe(true);
  // 刪除沒填原因：兩邊都 400
  const n1 = await apis.ga_staff.delete(`${L}/parts/${rb.id}`, { data: {} });
  const n2 = await apis.ga_staff.delete(`${N}/parts/${rb.id}`, { data: {} });
  if (n1.status() !== n2.status()) diffs.push({ kind: 'status', key: 'part-delete-no-reason', legacy: n1.status(), native: n2.status() });
  assertNoUnlistedDiffs(record({ entry: e.id, mechanism: 'write-readback', title: '料件寫入', legacy: { endpoint: `POST/PATCH/DELETE ${L}/parts` }, native: { endpoint: `POST/PATCH/DELETE ${N}/parts`, status: 201 }, compared: { steps: 14 }, diffs }));
});

test('附件寫入：同一份檔案的資料庫列相同；Q3 超過 4MB 舊版收、新版擋；刪除時舊版連實體檔一起刪、新版只標記', async () => {
  const e = entry('attachment-write');
  const diffs: Diff[] = [];
  const part = await seedPartWithCategory(ctx.itemCat.id, 'AW');
  const png = makePng({ width: 40, height: 40, inkPixels: 8 });
  const file = (n: string) => [{ name: `${M7_FILE_PREFIX}${n}.png`, mimeType: 'image/png', buffer: png }];
  const fields = { resource_type: 'PART', resource_id: part.id, purpose: 'GENERAL' };
  const a = await apis.ga_staff.post(`${L}/attachments`, { multipart: form(file('l'), fields) });
  const b = await apis.ga_staff.post(`${N}/attachments`, { multipart: form(file('n'), fields) });
  if (a.status() !== b.status()) diffs.push({ kind: 'status', key: 'upload:status', legacy: a.status(), native: b.status() });
  expect([a.status(), b.status()], JSON.stringify([await body(a), await body(b)])).toEqual([201, 201]);
  const ra = (await body(a)).data[0], rb = (await body(b)).data[0];
  const da = (await rowsWhere('ga_resource_attachments', 'id', ra.id))[0], db = (await rowsWhere('ga_resource_attachments', 'id', rb.id))[0];
  diffRows(diffs, 'upload', da, db, ['resource_type', 'resource_id', 'purpose', 'storage_bucket', 'content_type', 'size_bytes', 'is_primary', 'sort_order', 'metadata']);
  const shape = (p: string) => p.replace(/\d{13}-[0-9a-f-]{36}/, '<ts>-<uuid>');
  if (shape(da.storage_path) !== shape(db.storage_path)) diffs.push({ kind: 'changed', key: 'upload#storage_path_shape', legacy: shape(da.storage_path), native: shape(db.storage_path) });
  expect(da.uploaded_by).toBe(db.uploaded_by);
  // 錯誤輸入：兩邊狀態相同
  const bad: [string, any[], Record<string, string>][] = [
    ['text-file', [{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }], fields],
    ['bad-resource', file('x'), { ...fields, resource_type: 'WORK_ORDER' }],
    ['no-resource-id', file('x'), { ...fields, resource_id: '' }],
    ['eleven-files', Array.from({ length: 11 }, (_, i) => file(String(i))[0]), fields],
  ];
  for (const [label, files, f] of bad) {
    const x = await apis.ga_staff.post(`${L}/attachments`, { multipart: form(files, f) });
    const y = await apis.ga_staff.post(`${N}/attachments`, { multipart: form(files, f) });
    // 舊版把資源類型錯誤回 500、新版回 400：兩邊都拒絕就視為相同行為（資料庫沒有新增列）
    if ((x.status() < 300) !== (y.status() < 300)) diffs.push({ kind: 'status', key: `upload-error:${label}`, legacy: x.status(), native: y.status() });
  }
  for (const role of ['ga_part_view', 'denied']) {
    const x = await apis[role].post(`${L}/attachments`, { multipart: form(file('p'), fields) });
    const y = await apis[role].post(`${N}/attachments`, { multipart: form(file('p'), fields) });
    if ((x.status() === 201) !== (y.status() === 201)) diffs.push({ kind: 'status', key: `upload-permission:${role}`, legacy: x.status(), native: y.status() });
  }
  // Q3：4MB 以上的 PDF
  const big = [{ name: `${M7_FILE_PREFIX}big.pdf`, mimeType: 'application/pdf', buffer: Buffer.alloc(4 * 1024 * 1024 + 1024, 1) }];
  const bl = await apis.ga_staff.post(`${L}/attachments`, { multipart: form(big, fields) });
  const bn = await apis.ga_staff.post(`${N}/attachments`, { multipart: form(big, fields) });
  if (bl.status() !== bn.status()) diffs.push({ kind: 'status', key: 'attachment-over-4mb', legacy: bl.status(), native: bn.status() });
  // 刪除：舊版刪實體檔、新版保留
  const xl = await apis.ga_staff.delete(`${L}/attachments/${ra.id}`, { data: { deletion_reason: '對等' } });
  const xn = await apis.ga_staff.delete(`${N}/attachments/${rb.id}`, { data: { deletion_reason: '對等' } });
  if (xl.status() !== xn.status()) diffs.push({ kind: 'status', key: 'delete:status', legacy: xl.status(), native: xn.status() });
  const ma = (await rowsWhere('ga_resource_attachments', 'id', ra.id))[0], mb = (await rowsWhere('ga_resource_attachments', 'id', rb.id))[0];
  diffRows(diffs, 'delete', ma, mb, ['deletion_reason']);
  expect(!!ma.deleted_at && !!mb.deleted_at && ma.deleted_by === mb.deleted_by).toBe(true);
  const exists = async (p: string) => !(await adminDb().storage.from('general-affairs-attachments').download(p)).error;
  const ea = await exists(ma.storage_path), eb = await exists(mb.storage_path);
  if (ea !== eb) diffs.push({ kind: 'changed', key: 'attachment-delete-storage-object', legacy: ea, native: eb });
  // 上傳大檔如果舊版收下了，清掉它（這是測試自己建立的檔案）
  if (bl.status() === 201) for (const r of (await body(bl)).data) await adminDb().storage.from('general-affairs-attachments').remove([(await rowsWhere('ga_resource_attachments', 'id', r.id))[0].storage_path]);
  assertNoUnlistedDiffs(record({ entry: e.id, mechanism: 'write-readback', title: '附件寫入', legacy: { endpoint: `POST/DELETE ${L}/attachments` }, native: { endpoint: `POST/DELETE ${N}/attachments`, status: 201 }, compared: { steps: 12 }, diffs }));
});

// 舊版把「只寫權限碼」的側欄項目對所有人顯示（旗標判斷寫成永遠為真）；新版已移植的頁面依 capability 把關。差異聚合成兩種：分類與型號的顯示條件（問卷已核可）、新增料件與適用料件設定的顯示條件（同一個修正的延伸，待核可）。
const NAV_CATEGORY_TEMPLATE = new Set(['equipment-categories', 'facility-categories', 'part-categories', 'equipment-templates', 'facility-templates', 'equipment', 'facilities', 'parts']);
const NAV_PART_MANAGE = new Set(['part-new', 'part-compatibilities', 'parts-list']);
const NAV_EQUIPMENT_MANAGE = new Set(['equipment-new']); // 第 2 批：新增設備（舊版對沒有設備管理權限的店長也顯示）
const NAV_FACILITY_MANAGE = new Set(['facility-new']); // 第 2 批 G08：新增設施（舊版對沒有設施管理權限的設施查看者也顯示）
const NAV_WARRANTY_VIEW = new Set(['equipment-warranties']); // 第 2 批 G09：保固管理（舊版對店長也顯示；新版只給設備／設施查看或管理）
const NAV_LABELS_VIEW = new Set(['equipment-labels']); // 第 2 批 G10：QR 標籤列印（舊版對店長也顯示；新版只給設備／設施查看或管理）
const navKey = (id: string) => (NAV_LABELS_VIEW.has(id) ? 'nav-labels-view-conditions' : NAV_CATEGORY_TEMPLATE.has(id) ? 'nav-category-template-conditions' : NAV_PART_MANAGE.has(id) ? 'nav-part-manage-conditions' : NAV_EQUIPMENT_MANAGE.has(id) ? 'nav-equipment-manage-conditions' : NAV_FACILITY_MANAGE.has(id) ? 'nav-facility-manage-conditions' : NAV_WARRANTY_VIEW.has(id) ? 'nav-warranty-view-conditions' : `unexpected:${id}`);
test('總務側欄：每個角色的舊版規則項目 id 集合 vs 新版 gaNavigation（差異只有已移植頁面的 capability 把關與店長不列設施架型）', async () => {
  const e = entry('sidebar-visibility');
  const fixture = JSON.parse((await import('node:fs')).readFileSync((await import('node:path')).resolve(__dirname, '..', 'fixtures', 'role-matrix.json'), 'utf8')) as { accounts: any[] };
  const diffs: Diff[] = [];
  const ADMIN = ['admin', 'system_admin', 'full_admin', 'full_admin_role', 'dev_full_admin', 'owner', 'owner_role', 'admin_role'];
  let compared = 0;
  for (const role of ['ga_staff', 'ga_works', 'ga_part_view', 'ga_part_edit', 'ga_category_view', 'ga_category_edit', 'ga_template_view', 'ga_template_edit', 'ga_facility_view', 'ga_facility_edit', 'ga_vendor_manager', 'ga_store_manager_b', 'store_manager', 'denied']) {
    const acc = fixture.accounts.find((a) => a.key === role);
    if (!acc) continue; // 第二批整併：總務分類／型號範本專屬角色已從角色矩陣移除，沒有帳號可比
    const session = await body(await apis[role].get('/api/workspace/session'));
    // 權限集合：以 session 回報的資料庫語意權限；角色碼：fixture 的 systemRoles
    const roleCodes = new Set<string>([...(acc.systemRoles || [])]);
    const perms = new Set<string>(session.permissions);
    const isAdmin = acc.profileRole === 'admin' || [...roleCodes].some((c) => ADMIN.includes(c));
    const access = resolveAccess([{ is_active: true, role: { code: 'x', role_permissions: [...perms].map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }], acc.profileRole);
    // 舊版規則（與 hooks/useNavbarPermissions.ts 旗標同一套，nav.ts 的 legacyNavFlags 是它的移植；這裡直接呼叫舊版 getVisible… 取舊版 id 集合）
    const { legacyNavFlags } = await import('../../lib/workspace/general-affairs/nav');
    const storeMember = (acc.stores || []).length > 0; // 第 2 批：設備與貼標入口認店長名單身分（正式區店長同時有 store_manager 角色，兩邊相同；測試帳號的角色代碼不同）
    const flags = legacyNavFlags({ has: access.has, permissions: access.permissions as any, roleCodes, isAdmin, storeMember });
    const legacyIds = new Set(flattenGeneralAffairsNavItems(getVisibleGeneralAffairsNavGroups({ permissionCodes: perms, permissionFlags: flags, isAdminLike: isAdmin })).map((i) => i.id));
    const flat = (session.gaNavigation as any[]).flatMap((g) => g.items.flatMap((i: any) => [i, ...(i.children || [])])).map((i) => i.id);
    const nativeIds = new Set<string>(flat);
    compared += legacyIds.size;
    for (const id of legacyIds) if (!nativeIds.has(id)) diffs.push({ kind: 'only-legacy', key: navKey(id), legacy: `${role}:${id}` });
    for (const id of nativeIds) if (!legacyIds.has(id)) diffs.push({ kind: 'only-native', key: `native-only:${id}`, native: `${role}:${id}` });
    // session 的 gaNavigation 要和單元層的規則（nav.ts 以同一組輸入）一致：不能因為 session 組裝而漂移
    const expected = gaNavigation({ has: access.has, permissions: access.permissions as any, roleCodes, isAdmin, storeMember, rosterMember: storeMember }); // 第 3 批 G11：名單任何身分都有庫存位置唯讀入口
    const expectedIds = new Set(expected.flatMap((g) => g.items.flatMap((i) => [i, ...(i.children || [])])).map((i) => i.id));
    expect([...nativeIds].sort(), `${role}: session 與 nav.ts 規則不一致`).toEqual([...expectedIds].sort());
  }
  // 同一個 key 只留第一筆（細節放在 detail）
  const seen = new Set<string>();
  for (let i = diffs.length - 1; i >= 0; i -= 1) { if (seen.has(diffs[i].key) && diffs[i].key.startsWith('nav-')) diffs.splice(i, 1); else seen.add(diffs[i].key); }
  assertNoUnlistedDiffs(record({ entry: e.id, mechanism: 'navigation', title: '總務側欄項目', legacy: { endpoint: 'components/general-affairs/navigation.tsx' }, native: { endpoint: 'GET /api/workspace/session gaNavigation', status: 200 }, compared: { items: compared }, diffs }));
});
