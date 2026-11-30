import { expect, request as pwRequest, test, type APIRequestContext } from '@playwright/test';
import { TEST_ORIGIN } from '../support/auth';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8 } from '../support/m7m8-fixtures';
import { anonClient } from '../support/m7m8-po-fixtures';
import { freshInvalidTaxId, freshValidTaxId, ga6Name, seedGa6Vendor, setupGa6Users, type Ga6Key, type Ga6User } from '../support/m7m8-ga6-fixtures';

// 廠商統編官方查核（資料庫層與 API 層，DEV）：
//   防偽造：登入者不能執行 ga_vendor_registry_apply、不能直接改資料表的 registry_* 欄位、廠商儲存函式與 API 忽略前端送來的查核欄位；
//   service_role 寫入查核結果（不改 updated_at、機密欄位只在完整版、列表帶核對狀態）、連線失敗不蓋掉上次結果、查詢期間統編被改不能寫入；
//   統編變動自動清空查核欄位、不改統編的編輯保留；檢查碼錯誤擋下（RPC 與 API）；GET tax-registry 的權限與檢查碼（不連網的部分）。
// 政府 API 是真的外部網路：這裡只斷言「與網路結果無關」的行為（寫入的狀態一定落在合法值內、前端偽造的值不會出現）。
test.describe.configure({ mode: 'serial' });

const V = '/api/workspace/general-affairs/vendors';
const T = '/api/workspace/general-affairs/tax-registry';
const KEYS: Ga6Key[] = ['vendor_mgr', 'vendor_view', 'coop_only', 'nobody'];
const STATUSES = ['MATCH', 'NAME_MISMATCH', 'NOT_FOUND', 'DISSOLVED', 'UNAVAILABLE', 'CHECKSUM_INVALID'];
let users: Record<string, Ga6User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
const apis: Record<string, APIRequestContext> = {};
let seq = 0;
/** 名稱要和官方登記相同才測得到 MATCH，所以沒有 QA-GA6 標記；自己記下 id，結束時刪掉。 */
const extraIds: string[] = [];
const db = () => adminDb();
const vname = (s = 'R') => ga6Name(`${s}${String((seq += 1)).padStart(3, '0')}`);
const row = async (id: string) => (await db().from('ga_vendors').select('*').eq('id', id).maybeSingle()).data as any;
const save = (who: Ga6Key, payload: Record<string, unknown>, id: string | null = null, expected: string | null = null) =>
  callFn(users[who].client, 'ga_ws_vendor_save', { p_id: id, p_payload: payload, p_expected_updated_at: expected });
const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})), text: await r.text().catch(() => '') });
const get = async (k: string, p: string) => j(await apis[k].get(p));
const send = async (k: string, method: 'post' | 'patch', p: string, data?: unknown) => j(await (apis[k] as any)[method](p, { data: data ?? {} }));
/** service role 直接寫入查核結果（模擬伺服端 API 在查完政府資料之後的呼叫）。 */
const apply = (id: string, result: Record<string, unknown>, tax: string | null = null) => db().rpc('ga_vendor_registry_apply', { p_vendor_id: id, p_result: result, p_expected_tax_id: tax });
const MATCH = { status: 'MATCH', source: 'FIA_BIZ', name: '測試官方名稱有限公司', address: '測試市測試路1號', hq_tax_id: '03795904', hq_name: '測試總機構', status_desc: '營業中（稅籍有效）' };

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupGa6Users(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  for (const k of KEYS) apis[k] = await apiForUser(users[k] as any);
});
test.afterAll(async () => {
  test.setTimeout(300_000);
  if (extraIds.length) await db().from('ga_vendors').delete().in('id', extraIds);
  for (const a of Object.values(apis)) await a.dispose();
  const a = await cleanupM7M8();
  const b = await teardownUsers();
  const rest = [...a, ...b];
  if (rest.length) throw new Error(`清除殘留：${rest.join('; ')}`);
});

test('防偽造：登入者與匿名不能執行寫入查核結果的函式（只有 service_role）', async () => {
  const v = await seedGa6Vendor('REG-FORGE', { tax_id: await freshValidTaxId() });
  for (const who of ['vendor_mgr', 'vendor_view', 'nobody'] as const) {
    const r = await callFn(users[who].client, 'ga_vendor_registry_apply', { p_vendor_id: v.id, p_result: MATCH, p_expected_tax_id: null });
    expect(r.ok, who).toBe(false);
    expect(String(r.error), who).toMatch(/permission denied|not allowed|42501/i);
  }
  const anon = await callFn(anonClient(), 'ga_vendor_registry_apply', { p_vendor_id: v.id, p_result: MATCH, p_expected_tax_id: null });
  expect(anon.ok).toBe(false);
  expect((await row(v.id)).registry_status).toBeNull();
});

test('防偽造：有廠商管理權限的人直接改資料表的 registry_* 欄位也會被擋（觸發器），新增時帶查核欄位同樣擋', async () => {
  const v = await seedGa6Vendor('REG-DIRECT', { tax_id: await freshValidTaxId() });
  const c = users.vendor_mgr.client;
  const upd = await c.from('ga_vendors').update({ registry_status: 'MATCH', registry_name: '偽造官方名稱' }).eq('id', v.id).select('id');
  expect(upd.error, '直接更新應被擋').toBeTruthy();
  expect(String(upd.error?.message)).toMatch(/REGISTRY_READONLY|官方查核欄位/);
  const ins = await c.from('ga_vendors').insert({ name: vname('INS'), vendor_type: 'company', tax_id: await freshValidTaxId(), registry_status: 'MATCH' }).select('id');
  expect(ins.error, '直接新增應被擋').toBeTruthy();
  const r = await row(v.id);
  expect(r.registry_status).toBeNull();
  expect(r.registry_name).toBeNull();
  // 其他欄位的直接更新不受影響（既有 RLS 行為）
  const ok = await c.from('ga_vendors').update({ description: '直接改簡介' }).eq('id', v.id).select('id');
  expect(ok.error).toBeNull();
  expect((await row(v.id)).description).toBe('直接改簡介');
});

test('防偽造：廠商儲存函式與 API 忽略前端送來的 registry_*', async () => {
  const tax = await freshValidTaxId();
  const forged = { registry_status: 'MATCH', registry_checked_at: '2026-01-01T00:00:00Z', registry_source: 'GCIS', registry_name: '偽造名稱', registry_address: '偽造地址', registry_hq_tax_id: '03795904', registry_hq_name: '偽造總機構', registry_status_desc: '偽造' };
  const r = await save('vendor_mgr', { name: vname('FG'), tax_id: tax, ...forged });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const dbRow = await row(r.data.id);
  for (const k of Object.keys(forged)) expect(dbRow[k], `RPC 不應寫入 ${k}`).toBeNull();
  // API：伺服器自己查官方並寫入（結果依外部網路，但一定不是前端偽造的值）
  const a = await send('vendor_mgr', 'post', V, { name: vname('FG2'), tax_id: await freshValidTaxId(), ...forged });
  expect(a.status, a.text).toBe(201);
  const apiRow = await row(a.body.data.id);
  expect(apiRow.registry_name).not.toBe('偽造名稱');
  expect(apiRow.registry_status_desc).not.toBe('偽造');
  expect(apiRow.registry_checked_at).not.toBe('2026-01-01T00:00:00+00:00');
  if (apiRow.registry_status) expect(STATUSES).toContain(apiRow.registry_status);
  expect(a.body.data.registry_name).not.toBe('偽造名稱');
});

test('service_role 寫入查核結果：欄位完整、查核時間用資料庫時間、不改 updated_at；完整版與列表都帶出', async () => {
  const v = await seedGa6Vendor('REG-APPLY', { tax_id: await freshValidTaxId() });
  const before = await row(v.id);
  const r = await apply(v.id, MATCH);
  expect(r.error).toBeNull();
  expect(r.data.ok, JSON.stringify(r.data)).toBe(true);
  expect(r.data.kept).toBe(false);
  const after = await row(v.id);
  expect(after).toMatchObject({ registry_status: 'MATCH', registry_source: 'FIA_BIZ', registry_name: MATCH.name, registry_address: MATCH.address, registry_hq_tax_id: '03795904', registry_hq_name: '測試總機構', registry_status_desc: '營業中（稅籍有效）' });
  expect(Date.now() - Date.parse(after.registry_checked_at)).toBeLessThan(60_000);
  expect(after.updated_at).toBe(before.updated_at); // 查核不算人為編輯，不讓編輯中的人遇到 STALE
  // 前端送來的 checked_at 不收
  const r2 = await apply(v.id, { ...MATCH, checked_at: '2000-01-01T00:00:00Z' });
  expect(r2.data.ok).toBe(true);
  expect(Date.parse((await row(v.id)).registry_checked_at)).toBeGreaterThan(Date.parse('2020-01-01'));
  // 完整版（詳情）
  const g = await callFn(users.vendor_view.client, 'ga_ws_vendor_get', { p_id: v.id });
  expect(g.ok, JSON.stringify(g)).toBe(true);
  expect(g.data).toMatchObject({ registry_status: 'MATCH', registry_source: 'FIA_BIZ', registry_name: MATCH.name, registry_hq_tax_id: '03795904', registry_hq_name: '測試總機構', registry_status_desc: '營業中（稅籍有效）' });
  expect(g.data.registry_checked_at).toBeTruthy();
  // 列表每列有核對狀態與時間，但不含官方名稱等機密明細
  const l = await callFn(users.vendor_view.client, 'ga_ws_vendor_list', { p_filters: { search: v.name }, p_page: 1, p_page_size: 5 });
  const lr = (l.data.rows as any[]).find((x) => x.id === v.id);
  expect(lr).toMatchObject({ registry_status: 'MATCH' });
  expect(lr.registry_checked_at).toBeTruthy();
  expect(lr).not.toHaveProperty('registry_name');
  // API 詳情
  const d = await get('vendor_view', `${V}/${v.id}`);
  expect(d.status).toBe(200);
  expect(d.body.data.registry_status).toBe('MATCH');
  expect(d.body.data.registry_name).toBe(MATCH.name);
});

test('寫入內容驗證：狀態與來源必須合法；沒有統編不能查核；找不到廠商 404', async () => {
  const v = await seedGa6Vendor('REG-VAL', { tax_id: await freshValidTaxId() });
  expect((await apply(v.id, { status: 'WHATEVER' })).data).toMatchObject({ ok: false, status: 400 });
  expect((await apply(v.id, { status: 'MATCH', source: 'FAKE' })).data).toMatchObject({ ok: false, status: 400 });
  expect((await apply('00000000-0000-4000-8000-000000000000', { status: 'MATCH' })).data).toMatchObject({ ok: false, status: 404 });
  const personal = await seedGa6Vendor('REG-NOTAX', { vendor_type: 'personal', tax_id: null });
  expect((await apply(personal.id, { status: 'MATCH' })).data).toMatchObject({ ok: false, status: 400, code: 'TAX_ID_REQUIRED' });
  expect((await row(v.id)).registry_status).toBeNull();
});

test('政府網站連不上：已有結果就保留上一次；原本沒有才寫 UNAVAILABLE；查詢期間統編被改不能寫入', async () => {
  const tax = await freshValidTaxId();
  const v = await seedGa6Vendor('REG-KEEP', { tax_id: tax });
  const first = await apply(v.id, { status: 'UNAVAILABLE' });
  expect(first.data.kept).toBe(false);
  expect((await row(v.id)).registry_status).toBe('UNAVAILABLE');
  expect((await apply(v.id, MATCH)).data.ok).toBe(true);
  const kept = await apply(v.id, { status: 'UNAVAILABLE' });
  expect(kept.data).toMatchObject({ ok: true, kept: true });
  expect(await row(v.id)).toMatchObject({ registry_status: 'MATCH', registry_name: MATCH.name });
  // 保留上一次結果時，伺服器可依已存的官方名稱重算核對狀態（改名後標示不過期）；只改核對狀態，不動查核時間、官方資料與 updated_at
  const beforeKept = await row(v.id);
  const recomputed = await apply(v.id, { status: 'UNAVAILABLE', kept_status: 'NAME_MISMATCH' });
  expect(recomputed.data).toMatchObject({ ok: true, kept: true });
  const afterKept = await row(v.id);
  expect(afterKept).toMatchObject({ registry_status: 'NAME_MISMATCH', registry_name: MATCH.name });
  expect(afterKept.registry_checked_at).toBe(beforeKept.registry_checked_at);
  expect(afterKept.updated_at).toBe(beforeKept.updated_at);
  expect((await apply(v.id, { status: 'UNAVAILABLE', kept_status: 'NOT_FOUND' })).data.kept).toBe(true); // 不合法的 kept_status 一律忽略
  expect((await row(v.id)).registry_status).toBe('NAME_MISMATCH');
  expect((await apply(v.id, MATCH)).data.ok).toBe(true);
  const stale = await apply(v.id, MATCH, await freshValidTaxId());
  expect(stale.data).toMatchObject({ ok: false, status: 409, code: 'TAX_CHANGED' });
  expect((await apply(v.id, MATCH, ` ${tax} `)).data.ok).toBe(true); // 同一個統編（含空白）可寫入
});

test('統編變動自動清空查核欄位；統編沒改的編輯保留；直接用資料表改統編也清空', async () => {
  const v = await seedGa6Vendor('REG-CLEAR', { tax_id: await freshValidTaxId() });
  expect((await apply(v.id, MATCH)).data.ok).toBe(true);
  const keep = await save('vendor_mgr', { description: '只改簡介', tax_id: v.tax_id }, v.id, (await row(v.id)).updated_at);
  expect(keep.ok, JSON.stringify(keep)).toBe(true);
  expect(await row(v.id)).toMatchObject({ registry_status: 'MATCH', registry_name: MATCH.name });
  expect(keep.data.registry_status).toBe('MATCH');
  const changed = await save('vendor_mgr', { tax_id: await freshValidTaxId() }, v.id, (await row(v.id)).updated_at);
  expect(changed.ok, JSON.stringify(changed)).toBe(true);
  const r = await row(v.id);
  for (const k of ['registry_status', 'registry_checked_at', 'registry_source', 'registry_name', 'registry_address', 'registry_hq_tax_id', 'registry_hq_name', 'registry_status_desc']) expect(r[k], k).toBeNull();
  expect(changed.data.registry_status).toBeNull();
  // 登入者直接改統編：查核欄位自動清空（不是被擋）
  expect((await apply(v.id, MATCH)).data.ok).toBe(true);
  const direct = await users.vendor_mgr.client.from('ga_vendors').update({ tax_id: await freshValidTaxId() }).eq('id', v.id).select('id');
  expect(direct.error).toBeNull();
  expect((await row(v.id)).registry_status).toBeNull();
});

test('統編檢查碼：新增與修改統編時錯誤擋下（RPC 與 API，資料不變）；既有檢查碼錯誤的資料不改統編可編輯', async () => {
  const bad = await freshInvalidTaxId();
  const nm = vname('CHK');
  const r = await save('vendor_mgr', { name: nm, tax_id: bad });
  expect(r).toMatchObject({ ok: false, status: 400, code: 'TAX_CHECKSUM_INVALID' });
  expect((await db().from('ga_vendors').select('id', { count: 'exact', head: true }).eq('name', nm)).count).toBe(0);
  const api = await send('vendor_mgr', 'post', V, { name: vname('CHK2'), tax_id: bad });
  expect(api.status).toBe(400);
  expect(api.body.code).toBe('TAX_CHECKSUM_INVALID');
  expect(api.body.error).toContain('檢查碼');
  const ok = await send('vendor_mgr', 'post', V, { name: vname('CHK3'), tax_id: await freshValidTaxId() });
  expect(ok.status, ok.text).toBe(201);
  const patch = await send('vendor_mgr', 'patch', `${V}/${ok.body.data.id}`, { tax_id: bad, expected_updated_at: ok.body.data.updated_at });
  expect(patch.status).toBe(400);
  expect(patch.body.code).toBe('TAX_CHECKSUM_INVALID');
  expect((await row(ok.body.data.id)).tax_id).toBe(ok.body.data.tax_id);
  const legacy = await seedGa6Vendor('REG-LEGACY', { tax_id: bad });
  const e = await send('vendor_mgr', 'patch', `${V}/${legacy.id}`, { description: '舊資料只改簡介', tax_id: bad, expected_updated_at: legacy.updated_at });
  expect(e.status, e.text).toBe(200);
  expect((await row(legacy.id)).description).toBe('舊資料只改簡介');
});

test('API 重新查核：需廠商管理權限；沒有統編 400；只改 registry_*（名稱等資料不動）；結果是合法值', async () => {
  const v = await seedGa6Vendor('REG-RECHECK', { tax_id: await freshValidTaxId() });
  const before = await row(v.id);
  expect((await send('vendor_view', 'post', `${V}/${v.id}/registry-recheck`)).status).toBe(403);
  expect((await send('nobody', 'post', `${V}/${v.id}/registry-recheck`)).status).toBe(403);
  const personal = await seedGa6Vendor('REG-RECHECK-P', { vendor_type: 'personal', tax_id: null });
  expect((await send('vendor_mgr', 'post', `${V}/${personal.id}/registry-recheck`)).status).toBe(400);
  const r = await send('vendor_mgr', 'post', `${V}/${v.id}/registry-recheck`);
  expect(r.status, r.text).toBe(200);
  const after = await row(v.id);
  expect(after.name).toBe(before.name);
  expect(after.billing_title).toBe(before.billing_title);
  expect(after.updated_at).toBe(before.updated_at);
  if (after.registry_status) expect(STATUSES).toContain(after.registry_status);
  expect(r.body.data.registry_status ?? null).toBe(after.registry_status);
  expect(typeof r.body.kept).toBe('boolean');
});

test('GET tax-registry：未登入 401；沒有廠商管理或請款管理權限 403；格式錯 400；檢查碼錯誤不連網直接回 CHECKSUM_INVALID', async () => {
  const anon = await pwRequest.newContext({ baseURL: TEST_ORIGIN });
  expect((await anon.get(`${T}/03795904`)).status()).toBe(401);
  await anon.dispose();
  for (const who of ['vendor_view', 'coop_only', 'nobody']) expect((await get(who, `${T}/03795904`)).status, who).toBe(403);
  expect((await get('vendor_mgr', `${T}/1234`)).status).toBe(400);
  expect((await get('vendor_mgr', `${T}/abcdefgh`)).status).toBe(400);
  const bad = await get('vendor_mgr', `${T}/12345678`);
  expect(bad.status).toBe(200);
  expect(bad.body.data).toMatchObject({ status: 'CHECKSUM_INVALID', ban: '12345678', name: null });
  expect(bad.body.checksum_ok).toBe(false);
  // 檢查碼正確：結果依外部網路，但格式固定、狀態合法（連不上是 UNAVAILABLE，不是錯誤）
  const ok = await get('vendor_mgr', `${T}/03795904`);
  expect(ok.status, ok.text).toBe(200);
  expect(['FOUND', 'DISSOLVED', 'NOT_FOUND', 'UNAVAILABLE']).toContain(ok.body.data.status);
  expect(ok.body.data.ban).toBe('03795904');
  expect(ok.body.checksum_ok).toBe(true);
});

test('API 新增與編輯廠商：伺服器查官方並寫入核對狀態（名稱相符 MATCH、不符 NAME_MISMATCH、已解散 DISSOLVED，附提醒）；改名後重新核對', async () => {
  // 測試站用固定假資料（GA_TAX_REGISTRY_MODE=mock）；改打遠端真實站時政府網站連不上會是 UNAVAILABLE，這裡只在有結果時斷言內容。
  const okName = await send('vendor_mgr', 'post', V, { name: '台灣電力股份有限公司', tax_id: '03795904', alias: ga6Name('台電別名') });
  expect(okName.status, okName.text).toBe(201);
  const a = okName.body.data;
  extraIds.push(a.id);
  expect(['MATCH', 'UNAVAILABLE']).toContain(a.registry_status);
  if (a.registry_status === 'MATCH') {
    expect(a).toMatchObject({ registry_name: '台灣電力股份有限公司', registry_source: 'FIA_BIZ' });
    expect(a.registry_checked_at).toBeTruthy();
    expect(okName.body.warnings.map((w: any) => w.code)).not.toContain('REGISTRY_NAME_MISMATCH');
  }
  // 名稱不符（廠商登記別的名字）：NAME_MISMATCH 並有提醒；總機構資料一併記錄
  const mism = await send('vendor_mgr', 'post', V, { name: ga6Name('別家公司名'), tax_id: '04860092' });
  expect(mism.status, mism.text).toBe(201);
  const m = mism.body.data;
  extraIds.push(m.id);
  expect(['NAME_MISMATCH', 'UNAVAILABLE']).toContain(m.registry_status);
  if (m.registry_status === 'NAME_MISMATCH') {
    expect(m).toMatchObject({ registry_name: '台灣電力股份有限公司台北南區營業處', registry_hq_tax_id: '03795904', registry_hq_name: '台灣電力股份有限公司' });
    expect(mism.body.warnings.map((w: any) => w.code)).toContain('REGISTRY_NAME_MISMATCH');
    // 改名成總機構名稱後重新核對 → MATCH（官方是分支機構時，寫總機構名稱也算相符）
    const fixed = await send('vendor_mgr', 'patch', `${V}/${m.id}`, { name: '台灣電力股份有限公司', expected_updated_at: m.updated_at });
    expect(fixed.status, fixed.text).toBe(200);
    expect(fixed.body.data.registry_status).toBe('MATCH');
    expect(fixed.body.warnings.map((w: any) => w.code)).not.toContain('REGISTRY_NAME_MISMATCH');
  }
  // 已解散
  const dis = await send('vendor_mgr', 'post', V, { name: '日興隆纖維有限公司', tax_id: '28453101' });
  expect(dis.status, dis.text).toBe(201);
  extraIds.push(dis.body.data.id);
  expect(['DISSOLVED', 'UNAVAILABLE']).toContain(dis.body.data.registry_status);
  if (dis.body.data.registry_status === 'DISSOLVED') {
    expect(dis.body.warnings.map((w: any) => w.code)).toContain('REGISTRY_DISSOLVED');
    expect(dis.body.data.registry_status_desc).toBe('解散');
  }
  // 沒有權限看帳務欄位的人拿不到官方明細（沒有廠商權限者本來就看不到廠商；這裡確認有廠商檢視者可見、完全沒權限者 403）
  expect((await get('nobody', `${V}/${a.id}`)).status).toBe(403);
  expect((await get('coop_only', `${V}/${a.id}`)).status).toBe(403);
});

// 放在最後：連按重新查核會用掉這位使用者每分鐘的額度（10 次），前面的案例不受影響。
test('API 重新查核有節流：同一個人一分鐘內連按超過 10 次會被擋下（429），不會一直打政府網站', async () => {
  const v = await seedGa6Vendor('REG-THROTTLE', { tax_id: await freshValidTaxId() });
  const codes: number[] = [];
  for (let i = 0; i < 14; i += 1) codes.push((await send('vendor_mgr', 'post', `${V}/${v.id}/registry-recheck`)).status);
  expect(codes).toContain(429);
  expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(3);
});
