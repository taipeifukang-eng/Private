import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs } from '../support/auth';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, row, seedPartWithCategory } from '../support/m7m8-fixtures';
import { makePng } from '../support/png';

// 總務整併第二批 G1 整合層（只寫、之後排時段輪流跑）：品類 4 個必填旗標、品號預設保固月數（品類勾必填時一定要填）、
// 貼標位置說明與範例圖（放在品號）、適用料件（相容性，主設備品號 -> 耗材品號，整批取代、版本衝突）。
// 資料只用帶 [自動測試]M7M8 標記的品號，自建測試品類 GB2Q，結束時清除。
const BASE = '/api/workspace/general-affairs';
const apis: Record<string, APIRequestContext> = {};
const ROLES = ['ga_staff', 'ga_part_edit', 'ga_part_view', 'denied'];
let cat: any;

const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(`${BASE}/${p}`));
const send = async (k: string, method: 'post' | 'patch' | 'put' | 'delete', p: string, data?: unknown) => j(await (apis[k] as any)[method](`${BASE}/${p}`, data === undefined ? {} : { data }));
const dropCat = async () => {
  const cats = (await adminDb().from('ga_item_categories').select('id').eq('code', 'GBQW')).data || [];
  if (!cats.length) return;
  await adminDb().from('ga_item_part_seq').delete().in('item_category_id', cats.map((c: any) => c.id));
  await adminDb().from('ga_item_categories').delete().in('id', cats.map((c: any) => c.id));
};

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  for (const k of ROLES) apis[k] = await apiAs(k);
  await dropCat();
  const made = await adminDb().from('ga_item_categories').insert({ mgmt_code: '01', code: 'GBQW', name: '[自動測試]M7M8 GB2 品類', default_useful_life_years: 3, label_spec: 'BIG' }).select('*').single();
  if (made.error) throw new Error(`建立測試品類失敗：${made.error.message}`);
  cat = made.data;
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  await dropCat();
});

test('品類必填旗標：新增與編輯可勾 4 個旗標，清單回傳；只有查看權限不能寫', async () => {
  const list = await get('ga_staff', `item-categories?search=GBQW`);
  expect(list.status).toBe(200);
  const mine = list.body.data.find((c: any) => c.code === 'GBQW');
  expect(mine).toMatchObject({ requires_brand: false, requires_model: false, requires_serial_number: false, requires_warranty: false });
  const saved = await send('ga_staff', 'patch', `item-categories/${cat.id}`, { requires_brand: true, requires_model: true, requires_serial_number: true, requires_warranty: true, expected_updated_at: mine.updated_at });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect(await row('ga_item_categories', cat.id)).toMatchObject({ requires_brand: true, requires_model: true, requires_serial_number: true, requires_warranty: true });
  // 沒帶的旗標維持原值
  const again = await get('ga_staff', `item-categories?search=GBQW`);
  const cur = again.body.data.find((c: any) => c.code === 'GBQW');
  expect((await send('ga_staff', 'patch', `item-categories/${cat.id}`, { name: '[自動測試]M7M8 GB2 品類改', expected_updated_at: cur.updated_at })).status).toBe(200);
  expect(await row('ga_item_categories', cat.id)).toMatchObject({ requires_warranty: true, requires_serial_number: true });
  expect((await send('ga_part_view', 'patch', `item-categories/${cat.id}`, { requires_brand: false })).status).toBe(403);
});

test('品號保固：品類勾必填時，新增與改成空白都回 422 WARRANTY_REQUIRED；0 月與 12 月可存；範圍外回 400', async () => {
  const body = (suffix: string, over: Record<string, unknown> = {}) => ({ item_category_id: cat.id, name: m7Name(suffix), base_unit: '台', ...over });
  const none = await send('ga_staff', 'post', 'parts', body('W0'));
  expect(none.status).toBe(422);
  expect(none.body.code).toBe('WARRANTY_REQUIRED');
  expect((await adminDb().from('ga_parts').select('id').eq('name', m7Name('W0'))).data).toEqual([]); // 沒有留下半成品
  expect((await send('ga_staff', 'post', 'parts', body('W1', { default_warranty_months: '' }))).status).toBe(422);
  expect((await send('ga_staff', 'post', 'parts', body('W2', { default_warranty_months: 121 }))).status).toBe(400);
  expect((await send('ga_staff', 'post', 'parts', body('W3', { default_warranty_months: 1.5 }))).status).toBe(400);
  const zero = await send('ga_staff', 'post', 'parts', body('W4', { default_warranty_months: 0 }));
  expect(zero.status, JSON.stringify(zero.body)).toBe(201);
  const ok = await send('ga_staff', 'post', 'parts', body('W5', { default_warranty_months: 12, label_position_note: ' 貼背面 ' }));
  expect(ok.status).toBe(201);
  expect(await row('ga_parts', ok.body.data.id)).toMatchObject({ default_warranty_months: 12, label_position_note: '貼背面' });
  // 編輯成空白：擋下，原值不變
  const clear = await send('ga_staff', 'patch', `parts/${ok.body.data.id}`, { default_warranty_months: null, expected_updated_at: ok.body.data.updated_at });
  expect(clear.status).toBe(422);
  expect(clear.body.code).toBe('WARRANTY_REQUIRED');
  expect((await row('ga_parts', ok.body.data.id)).default_warranty_months).toBe(12);
  // 改成 24：可以
  const fix = await send('ga_staff', 'patch', `parts/${ok.body.data.id}`, { default_warranty_months: 24 });
  expect(fix.status).toBe(200);
  // 品類沒勾必填的品號可以不填保固
  await adminDb().from('ga_item_categories').update({ requires_warranty: false }).eq('id', cat.id);
  expect((await send('ga_staff', 'post', 'parts', body('W6'))).status).toBe(201);
  // 舊的設備型號與料件分類欄位不再被接受
  const legacy = await send('ga_staff', 'post', 'parts', body('W7', { category_id: '3f2b8c1e-5b0e-4f6a-9d3e-0a1b2c3d4e5f', equipment_template_id: '3f2b8c1e-5b0e-4f6a-9d3e-0a1b2c3d4e5f' })); // m8-ok 刻意送舊欄位驗證不被寫入
  expect(legacy.status).toBe(201);
  const db = await row('ga_parts', legacy.body.data.id);
  expect(db.equipment_template_id ?? null).toBeNull(); // 舊欄位在補丁 118 前還在表上，但不會被寫入 // m8-ok
  expect(db.category_id ?? null).toBeNull();
});

test('貼標位置說明與範例圖：獨立 API、200 字上限、版本衝突、路徑在 parts/{id}/label-position/ 底下；查看權限不能寫', async () => {
  const part = await seedPartWithCategory(cat.id, 'LB', { default_warranty_months: 12 });
  const note = await send('ga_staff', 'put', `parts/${part.id}/label-hint`, { note: '貼在機身右側', expected_updated_at: part.updated_at });
  expect(note.status, JSON.stringify(note.body)).toBe(200);
  expect(await row('ga_parts', part.id)).toMatchObject({ label_position_note: '貼在機身右側' });
  expect((await send('ga_staff', 'put', `parts/${part.id}/label-hint`, { note: '舊版本', expected_updated_at: part.updated_at })).status).toBe(409); // 版本已過期
  expect((await send('ga_staff', 'put', `parts/${part.id}/label-hint`, { note: '字'.repeat(201) })).status).toBe(400);
  expect((await send('ga_part_view', 'put', `parts/${part.id}/label-hint`, { note: '偷改' })).status).toBe(403);
  expect((await send('ga_staff', 'put', `parts/not-a-uuid/label-hint`, { note: 'x' })).status).toBe(400);
  // 範例圖：上傳、替換（一品號只有一張有效）、讀取（簽名網址）、移除
  const up = (name: string) => apis.ga_staff.post(`${BASE}/parts/${part.id}/label-image`, { multipart: { file: { name, mimeType: 'image/png', buffer: makePng({ width: 64, height: 40, inkPixels: 10 }) } } });
  const r1 = await up('m7m8t-gb2-1.png');
  expect(r1.status(), await r1.text()).toBe(201);
  expect((await r1.json()).data.label_image.url).toBeTruthy();
  expect((await up('m7m8t-gb2-2.png')).status()).toBe(201);
  const rows = ((await adminDb().from('ga_part_label_images').select('file_name,storage_path,deleted_at').eq('part_id', part.id)).data || []) as any[];
  expect(rows.filter((r) => !r.deleted_at).map((r) => r.file_name)).toEqual(['m7m8t-gb2-2.png']);
  expect(rows.every((r) => r.storage_path.startsWith(`parts/${part.id}/label-position/`))).toBe(true);
  const detail = await get('ga_staff', `parts/${part.id}`);
  expect(detail.body.data.label_image?.url).toBeTruthy();
  expect(detail.body.data).toMatchObject({ label_position_note: '貼在機身右側', default_warranty_months: 12 });
  expect((await apis.ga_part_view.post(`${BASE}/parts/${part.id}/label-image`, { multipart: { file: { name: 'x.png', mimeType: 'image/png', buffer: makePng({ width: 8, height: 8, inkPixels: 1 }) } } })).status()).toBe(403);
  const notImage = await apis.ga_staff.post(`${BASE}/parts/${part.id}/label-image`, { multipart: { file: { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') } } });
  expect(notImage.status()).toBe(400);
  expect((await send('ga_staff', 'delete', `parts/${part.id}/label-image`)).status).toBe(200);
  expect(((await adminDb().from('ga_part_label_images').select('id').eq('part_id', part.id).is('deleted_at', null)).data || [])).toHaveLength(0);
  // 清掉實體檔
  await adminDb().storage.from('general-affairs-attachments').remove(rows.map((r) => r.storage_path));
});

test('適用料件（相容性）：主設備品號 -> 耗材品號整批取代；版本衝突 409；停用耗材、自己、非 uuid 被擋；舊 compat 與範本路由已消失', async () => {
  const main = await seedPartWithCategory(cat.id, 'CM', { default_warranty_months: 12 });
  const c1 = await seedPartWithCategory(cat.id, 'CC1', { default_warranty_months: 12 });
  const c2 = await seedPartWithCategory(cat.id, 'CC2', { default_warranty_months: 12 });
  const off = await seedPartWithCategory(cat.id, 'CC3', { default_warranty_months: 12, is_active: false });
  const first = await get('ga_staff', `parts/${main.id}/compat`);
  expect(first.status).toBe(200);
  expect(first.body.data.parts).toEqual([]);
  const v0 = first.body.data.version;
  const put1 = await send('ga_staff', 'put', `parts/${main.id}/compat`, { partIds: [c1.id, c2.id], expectedVersion: v0 });
  expect(put1.status, JSON.stringify(put1.body)).toBe(200);
  expect(put1.body.data).toMatchObject({ added: 2, removed: 0 });
  const second = await get('ga_staff', `parts/${main.id}/compat`);
  expect(second.body.data.parts.map((r: any) => r.part_id).sort()).toEqual([c1.id, c2.id].sort());
  expect(second.body.data.parts.every((r: any) => r.target_type === 'PART' && r.target_id === main.id)).toBe(true);
  // 拿舊版本碼再存：409 STALE，資料不變
  const stale = await send('ga_staff', 'put', `parts/${main.id}/compat`, { partIds: [c1.id], expectedVersion: v0 });
  expect(stale.status).toBe(409);
  expect((await get('ga_staff', `parts/${main.id}/compat`)).body.data.parts).toHaveLength(2);
  // 換成只剩 c1：移除 1 筆
  const put2 = await send('ga_staff', 'put', `parts/${main.id}/compat`, { partIds: [c1.id], expectedVersion: second.body.data.version });
  expect(put2.body.data).toMatchObject({ added: 0, removed: 1 });
  // 錯誤輸入
  const v = (await get('ga_staff', `parts/${main.id}/compat`)).body.data.version;
  expect((await send('ga_staff', 'put', `parts/${main.id}/compat`, { partIds: [main.id], expectedVersion: v })).status).toBe(400);
  expect((await send('ga_staff', 'put', `parts/${main.id}/compat`, { partIds: [off.id], expectedVersion: v })).status).toBe(400);
  expect((await send('ga_staff', 'put', `parts/${main.id}/compat`, { partIds: ['zz'], expectedVersion: v })).status).toBe(400);
  expect((await send('ga_staff', 'put', `parts/${main.id}/compat`, { partIds: 'x', expectedVersion: v })).status).toBe(400);
  expect((await send('ga_part_view', 'put', `parts/${main.id}/compat`, { partIds: [c1.id], expectedVersion: v })).status).toBe(403);
  expect((await get('denied', `parts/${main.id}/compat`)).status).toBe(403);
  // 刪除主設備品號：連帶軟刪除它的適用料件對照
  const del = await send('ga_staff', 'delete', `parts/${main.id}`, { deletion_reason: '自動測試' });
  expect(del.status, JSON.stringify(del.body)).toBe(200);
  const left = ((await adminDb().from('ga_part_target_compatibilities').select('id').eq('target_type', 'PART').eq('target_id', main.id).is('deleted_at', null)).data || []);
  expect(left).toHaveLength(0);
  // 舊路由消失
  for (const p of ['categories?type=part', 'templates/equipment', 'compat?targetType=EQUIPMENT_TEMPLATE&targetId=3f2b8c1e-5b0e-4f6a-9d3e-0a1b2c3d4e5f', 'unlinked-equipment']) {
    expect((await get('ga_staff', p)).status, p).toBe(404);
  }
});
