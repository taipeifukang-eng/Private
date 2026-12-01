import crypto from 'node:crypto';
import { expect, test, request as pwRequest, type APIRequestContext } from '@playwright/test';
import { TEST_ORIGIN } from '../support/auth';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { anonClient } from '../support/m7m8-po-fixtures';
import { addBillAttachment, cleanupGaup, gaupName, mkBill, seedPayee, setupGaupUsers, type GaupKey, type GaupUser } from '../support/g46-fixtures';

// ga-ub-autofill-kwh（後端）：電費度數必填（新增、編輯舊帳單補填、不再有鎖定豁免）、payees 回 tax_id、自動帶入 RPC／API（最近一筆繳費單位、識別號碼清單、停用單位不帶入、
// 類型與據點隔離、其他據點名稱正規化、不含已刪除、exclude_id、權限）、月季年報表與年度逐月的度數加總與未填筆數。
// 測試資料：廠商與帳單供應商名稱帶 QA-GAUP- 標記、只用 VW／ZT 測試門市；帳單月份 2038（報表案例用 2040 整年，其他案例都不使用）；結束只清自己的。
test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);
const UB = '/api/workspace/general-affairs/utility-bills';
const KEYS: GaupKey[] = ['clerk', 'ubview', 'nobody', 'store_mgr'];
let users: Record<string, GaupUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
const apis: Record<string, APIRequestContext> = {};
const db = () => adminDb();
const fn = (who: GaupKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
let seq = 0;
const ident = (s = 'I') => `QA-GAUP-KWH-${String(Date.now()).slice(-6)}-${String((seq += 1)).padStart(3, '0')}-${s}`;
const j = async (r: any) => ({ status: r.status() as number, body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(p));
const send = async (k: string, method: 'post' | 'patch', p: string, data?: unknown) => j(await (apis[k] as any)[method](p, { data: data ?? {} }));
const body = (over: Record<string, unknown> = {}) => ({ store_id: st.VW001.id, expense_type: 'ELECTRICITY', billing_month: '2038-03', provider_name: gaupName('PRV'), service_period_start: '2038-03-01', service_period_end: '2038-03-31', service_identifier: ident(), amount: 1000, electricity_kwh: 100, ...over });
const save = (p: Record<string, unknown>, id: string | null = null, expected: string | null = null) => fn('clerk', 'ga_ws_ub_save', { p_id: id, p_payload: p, p_expected_updated_at: expected, p_confirm_paid_change: false });
const mk = async (over: Record<string, unknown> = {}) => {
  const r = await save(body(over));
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
};
const dbBill = async (id: string) => (await db().from('ga_utility_bills').select('*').eq('id', id).single()).data as any;
const fresh = async (id: string) => (await fn('clerk', 'ga_ws_ub_get', { p_id: id })).data as any;
/** 直接把度數清成 null（水電管理者可對資料表直接寫入）：模擬套用前就存在、沒填度數的舊電費帳單。 */
async function makeLegacy(id: string) {
  const r = await users.clerk.client.from('ga_utility_bills').update({ electricity_kwh: null }).eq('id', id).select('id');
  expect(r.error, JSON.stringify(r.error)).toBeNull();
  return fresh(id);
}
const af = (who: GaupKey, q: Record<string, string>) => fn(who, 'ga_ws_ub_autofill', { p_payload: q, p_exclude_id: null });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = [...(await cleanupGaup()), ...(await cleanupM7M8())];
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  st = await stores();
  const made = await setupGaupUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  for (const k of KEYS) apis[k] = await apiForUser(users[k] as any);
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號與臨時角色').toEqual([]);
});

test('電費度數必填：新增缺度數被擋（資料庫與 API 都擋）；0 度合法；其他類型不用填；編輯不能清空度數', async () => {
  const noKwh = await save(body({ electricity_kwh: undefined }));
  expect(noKwh).toMatchObject({ ok: false, status: 400, code: 'KWH_REQUIRED' });
  for (const v of ['', '   ', null]) expect(await save(body({ electricity_kwh: v })), `kwh=${JSON.stringify(v)}`).toMatchObject({ ok: false, status: 400, code: 'KWH_REQUIRED' });
  expect(await save(body({ electricity_kwh: '-3' }))).toMatchObject({ ok: false, status: 400 });
  const zero = await mk({ electricity_kwh: 0 });
  expect(Number(zero.electricity_kwh)).toBe(0);
  const water = await mk({ expense_type: 'WATER', electricity_kwh: undefined });
  expect(water.electricity_kwh ?? null).toBeNull();
  // 編輯：把度數清空要被擋，原值不變
  const e = await mk({ electricity_kwh: 55 });
  const clear = await save({ electricity_kwh: '' }, e.id, e.updated_at);
  expect(clear).toMatchObject({ ok: false, status: 400, code: 'KWH_REQUIRED' });
  expect(Number((await dbBill(e.id)).electricity_kwh)).toBe(55);
  // 費用類型改成電費也要有度數
  const w = await mk({ expense_type: 'WATER' });
  expect(await save({ expense_type: 'ELECTRICITY' }, w.id, w.updated_at)).toMatchObject({ ok: false, status: 400, code: 'KWH_REQUIRED' });
  // API：新增缺度數 400 並帶代碼；有度數 201
  const a1 = await send('clerk', 'post', UB, body({ electricity_kwh: undefined }));
  expect(a1.status).toBe(400);
  expect(a1.body.code).toBe('KWH_REQUIRED');
  expect(a1.body.error).toContain('用電度數');
  const a2 = await send('clerk', 'post', UB, body({ electricity_kwh: 321 }));
  expect(a2.status).toBe(201);
  expect(Number(a2.body.data.electricity_kwh)).toBe(321);
  const a3 = await send('clerk', 'post', UB, body({ expense_type: 'PHONE', electricity_kwh: undefined }));
  expect(a3.status).toBe(201);
});

test('舊電費帳單（沒有度數）：編輯要求補填並提示；補填後可存；未鎖定的舊帳單不豁免', async () => {
  const b = await mk({ electricity_kwh: 10 });
  const legacy = await makeLegacy(b.id);
  expect(legacy.electricity_kwh ?? null).toBeNull();
  const onlyNotes = await save({ notes: '只改備註' }, b.id, legacy.updated_at);
  expect(onlyNotes).toMatchObject({ ok: false, status: 400, code: 'KWH_REQUIRED' });
  expect(onlyNotes.error).toContain('請這次一併補上');
  const fixed = await save({ notes: '補填', electricity_kwh: 888 }, b.id, legacy.updated_at);
  expect(fixed.ok, JSON.stringify(fixed)).toBe(true);
  expect(Number((await dbBill(b.id)).electricity_kwh)).toBe(888);
  // API 編輯同樣被擋
  const b2 = await mk({ electricity_kwh: 10 });
  const l2 = await makeLegacy(b2.id);
  const r = await send('clerk', 'patch', `${UB}/${b2.id}`, { notes: 'x', expected_updated_at: l2.updated_at });
  expect(r.status).toBe(400);
  expect(r.body.error).toContain('用電度數');
});

test('舊電費帳單已在已送出的請款單內（鎖定）：沒度數也會被擋（KWH_REQUIRED），補填度數才能存；清空規則不變', async () => {
  const payee = await seedPayee('KWH');
  const b = await mkBill(users.clerk.client, { payee_vendor_id: payee.id, billing_month: '2038-04-01', service_period_start: '2038-04-01', service_period_end: '2038-04-30', amount: 500 });
  await addBillAttachment(users.clerk.client, b.id, users.clerk.id);
  const pr = await fn('clerk', 'ga_ws_pay_ub_create', { p_payload: { vendor_id: payee.id, bill_month: '2038-04', auto_mark_paid: false }, p_key: crypto.randomUUID() });
  expect(pr.ok, JSON.stringify(pr)).toBe(true);
  const sub = await fn('clerk', 'ga_ws_pay_request_action', { p_id: pr.data.id, p_action: 'submit', p_payload: {}, p_key: crypto.randomUUID(), p_expected_updated_at: pr.data.updated_at });
  expect(sub.ok, JSON.stringify(sub)).toBe(true);
  const legacy = await makeLegacy(b.id);
  expect((legacy.locked as string[]).length).toBeGreaterThan(0);
  const notes = await save({ notes: '鎖定中只改備註' }, b.id, legacy.updated_at);
  expect(notes).toMatchObject({ ok: false, status: 400, code: 'KWH_REQUIRED' });
  expect((await dbBill(b.id)).notes ?? '').not.toBe('鎖定中只改備註');
  // 鎖定的欄位仍然鎖：改金額被請款單鎖定擋下
  const cur = await fresh(b.id);
  const amt = await save({ amount: 999, electricity_kwh: 55 }, b.id, cur.updated_at);
  expect(amt.ok).toBe(false);
  expect(amt.code).not.toBe('KWH_REQUIRED');
  // 補填度數可以
  const fill = await save({ electricity_kwh: 77 }, b.id, (await fresh(b.id)).updated_at);
  expect(fill.ok, JSON.stringify(fill)).toBe(true);
  // 已有度數的鎖定帳單不能把度數清掉
  const clear = await save({ electricity_kwh: '' }, b.id, (await fresh(b.id)).updated_at);
  expect(clear).toMatchObject({ ok: false, status: 400, code: 'KWH_REQUIRED' });
});

test('繳費單位下拉（payees）：多回 tax_id（沒有統編回 null）；公用事業以外與停用的不出現；沒有水電權限 403、未登入 401', async () => {
  const withTax = await seedPayee('TAX');
  const noTax = await seedPayee('NOTAX', { tax_id: null });
  const plain = await seedPayee('PLAIN', { service_category_ids: [] });
  const inactive = await seedPayee('INACT', { status: 'inactive' });
  for (const who of ['clerk', 'ubview']) {
    const r = await get(who, `${UB}/payees`);
    expect(r.status, who).toBe(200);
    const rows = r.body.data as any[];
    expect(rows.find((x) => x.id === withTax.id)).toEqual({ id: withTax.id, name: withTax.name, tax_id: withTax.tax_id });
    expect(rows.find((x) => x.id === noTax.id)).toEqual({ id: noTax.id, name: noTax.name, tax_id: null });
    expect(rows.some((x) => x.id === plain.id || x.id === inactive.id)).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('123-456-789012');
    expect(JSON.stringify(r.body)).not.toMatch(/bank|billing_|payment_terms/);
  }
  for (const who of ['nobody', 'store_mgr']) expect((await get(who, `${UB}/payees`)).status, who).toBe(403);
  const anon = await pwRequest.newContext({ baseURL: TEST_ORIGIN });
  try { expect((await anon.get(`${UB}/payees`)).status()).toBe(401); } finally { await anon.dispose(); }
});

test('自動帶入（RPC）：最近一筆繳費單位、識別號碼清單與帶入欄位、類型與據點隔離、停用單位不帶入、排除自己、已刪除不算', async () => {
  const p1 = await seedPayee('AF1');
  const p2 = await seedPayee('AF2');
  const p3 = await seedPayee('AF3');
  const AFP = 'QA-GAUP-KWH-AF-';
  const idsOf = (r: any) => (r.data.identifiers as any[]).filter((x) => String(x.service_identifier).toUpperCase().startsWith(AFP));
  const idA = `${AFP}A-${Date.now()}`;
  const idB = `${AFP}B-${Date.now()}`;
  // VW001 電費（帳單月份用 2045，比同門市其他測試資料都新）：A 號碼兩筆（2038-01 與 2038-02，最新帶 ACC-A2）、B 號碼一筆（2038-05，繳費單位 p2）
  const a1 = await mk({ service_identifier: idA, billing_month: '2045-01', payee_vendor_id: p1.id, account_number: 'ACC-A1', service_label: 'L-A1' });
  const a2 = await mk({ service_identifier: idA.toLowerCase(), billing_month: '2045-02', payee_vendor_id: p1.id, account_number: 'ACC-A2', service_label: 'L-A2' });
  const b1 = await mk({ service_identifier: idB, billing_month: '2045-05', payee_vendor_id: p2.id, account_number: 'ACC-B' });
  // VW001 水費、VW002 電費（其他門市／類型不能混進來）
  await mk({ expense_type: 'WATER', billing_month: '2045-06', payee_vendor_id: p3.id, service_identifier: `${AFP}W-${Date.now()}`, electricity_kwh: undefined });
  await mk({ store_id: st.VW002.id, billing_month: '2045-07', payee_vendor_id: p3.id, service_identifier: ident('V2') });
  const r = await af('ubview', { store_id: st.VW001.id, expense_type: 'ELECTRICITY' });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.last_payee).toMatchObject({ vendor_id: p2.id, vendor_name: p2.name, tax_id: p2.tax_id, source_bill_id: b1.id });
  const ids = idsOf(r);
  expect(ids.map((x) => x.service_identifier.toLowerCase())).toEqual([idB.toLowerCase(), idA.toLowerCase()]);
  expect(ids[0]).toMatchObject({ bill_id: b1.id, bill_count: 1, payee_vendor_id: p2.id, payee_vendor_name: p2.name, payee_tax_id: p2.tax_id, account_number: 'ACC-B' });
  expect(String(ids[0].billing_month)).toBe('2045-05-01');
  expect(ids[1]).toMatchObject({ bill_id: a2.id, bill_count: 2, payee_vendor_id: p1.id, account_number: 'ACC-A2', service_label: 'L-A2' });
  // 類型隔離：水費只看到水費那筆
  const w = await af('ubview', { store_id: st.VW001.id, expense_type: 'WATER' });
  expect(w.data.last_payee.vendor_id).toBe(p3.id);
  expect(idsOf(w).length).toBe(1);
  // 沒有任何帳單的據點：找不到就空
  const none = await af('ubview', { location_name: `QA-GAUP 沒帳單的據點 ${Date.now()}`, expense_type: 'PHONE' });
  // 拆單之後多回 store_buyer、default_buyer（沒有門市預設與公司預設時是 null）
  expect(none.data).toMatchObject({ last_payee: null, identifiers: [] });
  // exclude_id：排除最新那筆後，最近一筆改為 A2 的繳費單位 p1，B 號碼消失
  const ex = await fn('ubview', 'ga_ws_ub_autofill', { p_payload: { store_id: st.VW001.id, expense_type: 'ELECTRICITY' }, p_exclude_id: b1.id });
  expect(ex.data.last_payee.vendor_id).toBe(p1.id);
  expect(idsOf(ex).length).toBe(1);
  // 已刪除的帳單不算
  const del = await fn('clerk', 'ga_ws_ub_delete', { p_id: b1.id, p_reason: '自動帶入測試', p_confirm_paid_change: false, p_expected_updated_at: b1.updated_at });
  expect(del.ok, JSON.stringify(del)).toBe(true);
  expect((await af('ubview', { store_id: st.VW001.id, expense_type: 'ELECTRICITY' })).data.last_payee.vendor_id).toBe(p1.id);
  // 最近一筆的繳費單位已停用或不在公用事業清單：不帶入（last_payee 為 null），清單裡 payee_vendor_id 為 null 但仍附名稱
  await db().from('ga_vendors').update({ status: 'inactive' }).eq('id', p1.id);
  const off = await af('ubview', { store_id: st.VW001.id, expense_type: 'ELECTRICITY' });
  expect(off.data.last_payee).toBeNull();
  expect(idsOf(off)[0]).toMatchObject({ payee_vendor_id: null, payee_vendor_name: p1.name, payee_tax_id: null });
  await db().from('ga_vendors').update({ status: 'active', service_category_ids: [] }).eq('id', p1.id);
  expect((await af('ubview', { store_id: st.VW001.id, expense_type: 'ELECTRICITY' })).data.last_payee).toBeNull();
  // 最近一筆沒有繳費單位：不往更早的找
  const nb = await mk({ service_identifier: `${AFP}N-${Date.now()}`, billing_month: '2045-09' });
  expect(nb.payee_vendor_id ?? null).toBeNull();
  expect((await af('ubview', { store_id: st.VW001.id, expense_type: 'ELECTRICITY' })).data.last_payee).toBeNull();
  expect(a1.id).toBeTruthy();
});

test('自動帶入（其他據點）：名稱全半形、大小寫、空白正規化後視為同一據點；不會混到有門市的帳單', async () => {
  const p = await seedPayee('AFO');
  const idO = ident('O');
  const o = await mk({ store_id: null, location_name: 'QA-GAUP Foo 倉庫', billing_month: '2038-02', payee_vendor_id: p.id, service_identifier: idO });
  await mk({ store_id: st.VW001.id, billing_month: '2038-12', service_identifier: ident('S') });
  for (const name of ['  qa-gaup   foo  倉庫 ', 'ＱＡ-ＧＡＵＰ ＦＯＯ 倉庫']) {
    const r = await af('clerk', { location_name: name, expense_type: 'ELECTRICITY' });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.data.last_payee).toMatchObject({ vendor_id: p.id, source_bill_id: o.id });
    expect((r.data.identifiers as any[]).map((x) => x.service_identifier)).toEqual([idO]);
  }
  expect((await af('clerk', { location_name: 'QA-GAUP 別的倉庫', expense_type: 'ELECTRICITY' })).data).toMatchObject({ last_payee: null, identifiers: [] });
  // 缺據點與缺類型不報錯，回空
  expect((await af('clerk', { expense_type: 'ELECTRICITY' })).data).toMatchObject({ last_payee: null, identifiers: [] });
  expect((await af('clerk', { store_id: st.VW001.id, expense_type: 'GAS' })).data).toMatchObject({ last_payee: null, identifiers: [] });
});

test('自動帶入（權限與 API）：水電檢視與管理可讀；沒有水電權限 403；未登入 401；匿名不能呼叫函式；API 驗證 400、方法 405', async () => {
  for (const who of ['clerk', 'ubview'] as GaupKey[]) expect((await af(who, { store_id: st.VW001.id, expense_type: 'WATER' })).ok, who).toBe(true);
  for (const who of ['nobody', 'store_mgr'] as GaupKey[]) expect(await af(who, { store_id: st.VW001.id, expense_type: 'WATER' }), who).toMatchObject({ ok: false, status: 403, code: 'PERMISSION_DENIED' });
  const anon = anonClient();
  const direct = await anon.rpc('ga_ws_ub_autofill', { p_payload: { store_id: st.VW001.id, expense_type: 'WATER' }, p_exclude_id: null });
  expect(direct.error, '匿名不能執行').not.toBeNull();
  const q = `store_id=${st.VW001.id}&expense_type=ELECTRICITY`;
  for (const who of ['clerk', 'ubview']) {
    const r = await get(who, `${UB}/autofill?${q}`);
    expect(r.status, who).toBe(200);
    expect(r.body.data).toHaveProperty('last_payee');
    expect(Array.isArray(r.body.data.identifiers)).toBe(true);
  }
  for (const who of ['nobody', 'store_mgr']) expect((await get(who, `${UB}/autofill?${q}`)).status, who).toBe(403);
  const noAuth = await pwRequest.newContext({ baseURL: TEST_ORIGIN });
  try { expect((await noAuth.get(`${UB}/autofill?${q}`)).status()).toBe(401); } finally { await noAuth.dispose(); }
  expect((await get('clerk', `${UB}/autofill?store_id=${st.VW001.id}`)).status).toBe(400);
  expect((await get('clerk', `${UB}/autofill?expense_type=WATER`)).status).toBe(400);
  expect((await get('clerk', `${UB}/autofill?expense_type=WATER&store_id=bad`)).status).toBe(400);
  expect((await get('clerk', `${UB}/autofill?expense_type=WATER&store_id=${st.VW001.id}&exclude_id=zz`)).status).toBe(400);
  expect((await send('clerk', 'post', `${UB}/autofill`, {})).status).toBe(405);
  // exclude_id 經 API 傳入
  const b = await mk({ billing_month: '2038-10', service_identifier: ident('X') });
  const r = await get('clerk', `${UB}/autofill?${q}&exclude_id=${b.id}`);
  expect(r.status).toBe(200);
  expect((r.body.data.identifiers as any[]).some((x) => x.bill_id === b.id)).toBe(false);
});

test('報表度數：月／季／年報表與年度逐月的電費度數只加總有填的、帶電費筆數與未填筆數；其他類型不算；原有欄位不變', async () => {
  const y = 2040;
  const m = (n: number) => `${y}-${String(n).padStart(2, '0')}`;
  const e1 = await mk({ billing_month: m(2), electricity_kwh: 1000, service_identifier: ident('R1'), service_period_start: `${m(2)}-01`, service_period_end: `${m(2)}-28` });
  const e2 = await mk({ billing_month: m(2), electricity_kwh: 234.5, service_identifier: ident('R2'), service_period_start: `${m(2)}-01`, service_period_end: `${m(2)}-28` });
  const e3 = await mk({ billing_month: m(2), electricity_kwh: 5, service_identifier: ident('R3'), service_period_start: `${m(2)}-01`, service_period_end: `${m(2)}-28`, amount: 300 });
  await makeLegacy(e3.id); // 第三張電費沒填度數
  await mk({ billing_month: m(2), expense_type: 'WATER', amount: 70, service_identifier: ident('RW'), service_period_start: `${m(2)}-01`, service_period_end: `${m(2)}-28`, electricity_kwh: undefined });
  await mk({ billing_month: m(2), store_id: st.VW002.id, electricity_kwh: 40, service_identifier: ident('R4'), service_period_start: `${m(2)}-01`, service_period_end: `${m(2)}-28` });
  const l = await mk({ billing_month: m(3), store_id: st.VW002.id, electricity_kwh: 9, service_identifier: ident('R5'), service_period_start: `${m(3)}-01`, service_period_end: `${m(3)}-28` });
  await makeLegacy(l.id);
  const rep = async (mode: string, period: string | null) => (await fn('ubview', 'ga_ws_ub_report', { p_mode: mode, p_year: y, p_period: period })).data as any;
  const month = await rep('month', m(2));
  const vw1 = month.rows.find((r: any) => r.store_code === 'VW001');
  const vw2 = month.rows.find((r: any) => r.store_code === 'VW002');
  expect(vw1).toMatchObject({ ELECTRICITY: 1000 + 1000 + 300, WATER: 70, electricity_kwh: 1234.5, electricity_bill_count: 3, electricity_kwh_missing: 1 });
  expect(vw2).toMatchObject({ electricity_kwh: 40, electricity_bill_count: 1, electricity_kwh_missing: 0 });
  expect(month.totals).toMatchObject({ electricity_kwh: 1274.5, electricity_bill_count: 4, electricity_kwh_missing: 1 });
  // 其他沒有電費的門市：度數欄位為 0、筆數 0
  const other = month.rows.find((r: any) => r.store_code !== 'VW001' && r.store_code !== 'VW002');
  if (other) expect(other).toMatchObject({ electricity_kwh: 0, electricity_bill_count: 0, electricity_kwh_missing: 0 });
  const year = await rep('year', null);
  expect(year.totals).toMatchObject({ electricity_kwh: 1274.5, electricity_bill_count: 5, electricity_kwh_missing: 2 });
  const q1 = await rep('quarter', '1');
  expect(q1.totals).toMatchObject({ electricity_bill_count: 5, electricity_kwh_missing: 2 });
  const q2 = await rep('quarter', '2');
  expect(q2.totals).toMatchObject({ electricity_kwh: 0, electricity_bill_count: 0, electricity_kwh_missing: 0 });
  // 年度逐月：每格與合計列
  const mx = (await fn('ubview', 'ga_ws_ub_year_matrix', { p_year: y })).data as any;
  const row1 = mx.rows.find((r: any) => r.store_code === 'VW001');
  const row2 = mx.rows.find((r: any) => r.store_code === 'VW002');
  expect(row1.months[1]).toMatchObject({ electricity_kwh: 1234.5, electricity_bill_count: 3, electricity_kwh_missing: 1, WATER: 70 });
  expect(row1.months[0]).toMatchObject({ electricity_kwh: 0, electricity_bill_count: 0, electricity_kwh_missing: 0 });
  expect(row2.months[1]).toMatchObject({ electricity_kwh: 40, electricity_bill_count: 1, electricity_kwh_missing: 0 });
  expect(row2.months[2]).toMatchObject({ electricity_kwh: 0, electricity_bill_count: 1, electricity_kwh_missing: 1 });
  expect(mx.month_totals[1]).toMatchObject({ electricity_kwh: 1274.5, electricity_bill_count: 4, electricity_kwh_missing: 1 });
  expect(mx.month_totals[2]).toMatchObject({ electricity_bill_count: 1, electricity_kwh_missing: 1 });
  expect(mx.month_totals).toHaveLength(12);
  // API 同樣帶新欄位
  const api = await get('ubview', `${UB}/report?mode=year&year=${y}`);
  expect(api.status).toBe(200);
  expect(api.body.data.totals).toMatchObject({ electricity_kwh: 1274.5, electricity_kwh_missing: 2 });
  const apiMx = await get('ubview', `${UB}/report-monthly?year=${y}`);
  expect(apiMx.body.data.rows.find((r: any) => r.store_code === 'VW001').months[1].electricity_kwh).toBe(1234.5);
  // 帳單明細頁的度數維持（未填為 null）
  const det = (await fn('ubview', 'ga_ws_ub_report_details', { p_mode: 'month', p_year: y, p_period: m(2) })).data as any;
  const kw = (det.rows as any[]).filter((r) => r.expense_type === 'ELECTRICITY' && r.store_code === 'VW001').map((r) => r.electricity_kwh);
  expect(kw.filter((v) => v === null)).toHaveLength(1);
  expect(e1.id && e2.id).toBeTruthy();
});
