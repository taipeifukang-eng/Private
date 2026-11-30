import crypto from 'node:crypto';
import { expect, test, request as pwRequest, type APIRequestContext } from '@playwright/test';
import { TEST_ORIGIN } from '../support/auth';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { cleanupGaup, mkBill, seedPayee, setupGaupUsers, todayIso, type GaupKey, type GaupUser } from '../support/g46-fixtures';
import { cleanupGabs, clearStoreMap, seedBuyer, setFranchise } from '../support/gaubbuyer-fixtures';

// ga-ub-buyer-split（API）：拆單建立（utility-batch：401/403/400/405、201／200 replay）、候選清單分組、買受人清單、適用門市（清單、設定、搬移確認、版本、歷史帳單改買受人）、
// 帳單儲存的買受人、報表篩選（買受人、排除加盟店）、對帳匯出的買受人欄。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);
const PR = '/api/workspace/general-affairs/payment-requests';
const UB = '/api/workspace/general-affairs/utility-bills';
const BC = '/api/workspace/general-affairs/buyer-companies';
const KEYS: GaupKey[] = ['clerk', 'ubview', 'nobody', 'ga45_clerk', 'payview'];
let users: Record<string, GaupUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let restoreFranchise: () => Promise<void> = async () => {};
let A: Awaited<ReturnType<typeof seedBuyer>>;
let B: Awaited<ReturnType<typeof seedBuyer>>;
const apis: Record<string, APIRequestContext> = {};
const j = async (r: any) => ({ status: r.status() as number, body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(p));
const send = async (k: string, method: 'post' | 'patch', p: string, data?: unknown) => j(await (apis[k] as any)[method](p, { data: data ?? {} }));
const key = () => crypto.randomUUID();
const M = '2036-05';
const mk = (over: Record<string, unknown>) => mkBill(users.clerk.client, { billing_month: `${M}-01`, service_period_start: `${M}-01`, service_period_end: `${M}-28`, ...over });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = [...(await cleanupGaup()), ...(await cleanupM7M8()), ...(await cleanupGabs())];
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  st = await stores();
  const made = await setupGaupUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  for (const k of KEYS) apis[k] = await apiForUser(users[k] as any);
  A = await seedBuyer('A');
  B = await seedBuyer('B');
  restoreFranchise = await setFranchise([st.ZT05.id]);
  await clearStoreMap([st.VW001.id, st.VW002.id, st.ZT01.id, st.ZT05.id]);
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  await clearStoreMap([st.VW001.id, st.VW002.id, st.ZT01.id, st.ZT05.id]);
  await restoreFranchise();
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupGabs(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號與臨時角色').toEqual([]);
});

test('買受人清單 GET utility-bills/buyers：水電檢視可看（只有名稱與統編）、沒有權限 403、未登入 401', async () => {
  const ok = await get('ubview', `${UB}/buyers`);
  expect(ok.status).toBe(200);
  expect((ok.body.data as any[]).some((c) => c.id === A.id && c.name === A.name && c.tax_id === A.tax_id)).toBe(true);
  expect(Object.keys(ok.body.data[0]).sort()).toEqual(['id', 'is_active', 'is_default', 'name', 'tax_id']);
  // 預設只回啟用中的公司；include_inactive=1（報表用）才多附有帳單的已停用公司
  expect((ok.body.data as any[]).every((c) => c.is_active === true)).toBe(true);
  expect((await get('nobody', `${UB}/buyers`)).status).toBe(403);
  const anon = await pwRequest.newContext({ baseURL: TEST_ORIGIN });
  expect((await anon.get(`${UB}/buyers`)).status()).toBe(401);
  await anon.dispose();
});

test('拆單建立 POST payment-requests/utility-batch：權限、輸入驗證、201 與 replay 200、候選清單分組、對帳匯出買受人欄', async () => {
  const payee = await seedPayee('APIBATCH');
  const bills: any[] = [];
  for (let i = 0; i < 3; i += 1) bills.push(await mk({ payee_vendor_id: payee.id, buyer_company_id: A.id, amount: 100 + i, store_id: st.VW001.id }));
  bills.push(await mk({ payee_vendor_id: payee.id, buyer_company_id: B.id, amount: 900, store_id: st.ZT01.id }));
  const body = (over: Record<string, unknown> = {}) => ({ vendor_id: payee.id, bill_month: M, idempotency_key: key(), ...over });
  const anon = await pwRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
  expect((await anon.post(`${PR}/utility-batch`, { data: body() })).status()).toBe(401);
  await anon.dispose();
  for (const who of ['ubview', 'nobody', 'ga45_clerk', 'payview']) expect((await send(who, 'post', `${PR}/utility-batch`, body())).status, who).toBe(403);
  expect((await j(await apis.clerk.get(`${PR}/utility-batch`))).status).toBe(405);
  const noKey = await send('clerk', 'post', `${PR}/utility-batch`, { vendor_id: payee.id, bill_month: M });
  expect(noKey.status).toBe(400);
  const withBuyer = await send('clerk', 'post', `${PR}/utility-batch`, body({ buyer_company_id: A.id }));
  expect(withBuyer.status).toBe(400);
  expect(withBuyer.body.error).toContain('買受人依帳單決定');
  expect((await send('clerk', 'post', `${PR}/utility-batch`, body({ bogus: 1 }))).status).toBe(400);
  expect((await send('clerk', 'post', `${PR}/utility-batch`, body({ bill_month: '2036-13' }))).status).toBe(400);
  expect((await send('clerk', 'post', `${PR}/utility-batch`, body({ vendor_id: 'x' }))).status).toBe(400);
  // 候選清單帶買受人與分組
  const cand = await get('clerk', `${PR}/utility-candidates?month=${M}&vendor_id=${payee.id}`);
  expect(cand.status).toBe(200);
  expect(cand.body.data.groups.map((g: any) => [g.buyer_company_id, g.bill_count])).toEqual([[A.id, 3], [B.id, 1]]);
  expect((cand.body.data.bills as any[]).find((b) => b.id === bills[3].id)).toMatchObject({ buyer_company_id: B.id, buyer_name: B.name });
  // 建立
  const k = key();
  const created = await send('clerk', 'post', `${PR}/utility-batch`, body({ idempotency_key: k, notes: 'API 拆單' }));
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(created.body.replay).toBe(false);
  expect(created.body.data.count).toBe(2);
  expect((created.body.data.requests as any[]).map((r) => r.buyer_company_id).sort()).toEqual([A.id, B.id].sort());
  expect((created.body.data.groups as any[]).map((g) => [g.buyer_company_id, g.bill_count]).sort()).toEqual([[A.id, 3], [B.id, 1]].sort());
  const again = await send('clerk', 'post', `${PR}/utility-batch`, body({ idempotency_key: k, notes: 'API 拆單' }));
  expect(again.status).toBe(200);
  expect(again.body.replay).toBe(true);
  expect((again.body.data.requests as any[]).map((r) => r.id).sort()).toEqual((created.body.data.requests as any[]).map((r) => r.id).sort());
  const conflict = await send('clerk', 'post', `${PR}/utility-batch`, body({ idempotency_key: k, notes: '不同內容' }));
  expect(conflict.status).toBe(409);
  expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
  // 請款單詳情有同批拆單的其他單
  const one = created.body.data.requests[0];
  const detail = await get('clerk', `${PR}/${one.id}`);
  expect(detail.status).toBe(200);
  expect(detail.body.data.split_siblings).toHaveLength(1);
  // 再建立一次（帳單已在請款單內）：NO_BILLS
  const none = await send('clerk', 'post', `${PR}/utility-batch`, body());
  expect(none.status).toBe(409);
  expect(none.body.code).toBe('NO_BILLS');
  // 舊的單張建立仍可用（買受人需相符）：帶 buyer_company_id 的單張建立給不同買受人 → 帳單不相符
  const payee2 = await seedPayee('APIOLD');
  await mk({ payee_vendor_id: payee2.id, buyer_company_id: B.id, amount: 55, billing_month: '2036-06-01', service_period_start: '2036-06-01', service_period_end: '2036-06-28' });
  const old = await send('clerk', 'post', PR, { source: 'UTILITY', vendor_id: payee2.id, bill_month: '2036-06', buyer_company_id: A.id, idempotency_key: key() });
  expect(old.status).toBe(409);
  // 對帳匯出（含草稿）：有「買受人」「買受人統編」欄，各張請款單帶各自的買受人
  const month = todayIso().slice(0, 7);
  const csvRes = await apis.clerk.get(`${PR}/export?month=${month}&source=UTILITY&includeDraft=1&vendorId=${payee.id}`);
  expect(csvRes.status()).toBe(200);
  const csv = await csvRes.text();
  const head = csv.replace(/^﻿/, '').split('\r\n')[0];
  expect(head).toContain('買受人');
  expect(head).toContain('買受人統編');
  expect(csv).toContain(A.name);
  expect(csv).toContain(B.name);
});

test('帳單儲存買受人 POST／PATCH utility-bills：帶了就存；空白編輯不動；格式錯誤 400；停用公司 404', async () => {
  const payee = await seedPayee('APIBILL');
  const base = { store_id: st.VW002.id, expense_type: 'WATER', billing_month: M, provider_name: 'QA-GAUP-API', service_period_start: `${M}-01`, service_period_end: `${M}-28`, service_identifier: `QA-GAUP-API-${Date.now()}`, amount: 321, payee_vendor_id: payee.id };
  const c = await send('clerk', 'post', UB, { ...base, buyer_company_id: B.id });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  expect(c.body.data).toMatchObject({ buyer_company_id: B.id, buyer_name: B.name, buyer_tax_id: B.tax_id });
  const e = await send('clerk', 'patch', `${UB}/${c.body.data.id}`, { notes: '改備註', buyer_company_id: '', expected_updated_at: c.body.data.updated_at });
  expect(e.status).toBe(200);
  expect(e.body.data.buyer_company_id).toBe(B.id);
  const bad = await send('clerk', 'post', UB, { ...base, service_identifier: `${base.service_identifier}-X`, buyer_company_id: 'nope' });
  expect(bad.status).toBe(400);
  const off = await seedBuyer('OFF');
  await adminDb().from('ga_buyer_companies').update({ is_active: false }).eq('id', off.id);
  const dead = await send('clerk', 'post', UB, { ...base, service_identifier: `${base.service_identifier}-Y`, buyer_company_id: off.id });
  expect(dead.status).toBe(404);
  expect(dead.body.code).toBe('BUYER_NOT_FOUND');
  // 沒帶買受人：伺服端保底決定（沒有預設公司時為 null，視為公司預設）
  const none = await send('clerk', 'post', UB, { ...base, service_identifier: `${base.service_identifier}-Z` });
  expect(none.status).toBe(201);
  expect('buyer_company_id' in none.body.data).toBe(true);
});

test('適用門市 API：清單（水電檢視可看）、設定、搬移確認（409 帶 conflicts）、版本、輸入驗證、歷史帳單改買受人（先試算）', async () => {
  const list = await get('ubview', `${BC}/stores`);
  expect(list.status).toBe(200);
  expect(list.body.permissions.canEdit).toBe(false);
  expect(list.body.permissions.canReapply).toBe(false);
  // 請款管理＋水電管理才能一併改歷史帳單（設定視窗依這個決定要不要顯示那個步驟）
  expect((await get('clerk', `${BC}/stores`)).body.permissions).toMatchObject({ canEdit: true, canReapply: true });
  // 報表買受人清單：include_inactive=1 可帶已停用公司（欄位多 is_active）
  expect((await get('ubview', `${UB}/buyers?include_inactive=1`)).status).toBe(200);
  const zt05 = (list.body.data as any[]).find((s) => s.store_id === st.ZT05.id);
  expect(zt05).toMatchObject({ is_franchise: true, buyer_company_id: null });
  expect(list.body.unmapped_franchise_count).toBeGreaterThanOrEqual(1);
  expect(typeof list.body.map_version).toBe('string');
  expect((await get('nobody', `${BC}/stores`)).status).toBe(403);
  expect((await get('payview', `${BC}/stores`)).status).toBe(200);
  // 設定
  expect((await send('ubview', 'post', `${BC}/${A.id}/stores`, { store_ids: [st.VW001.id] })).status).toBe(403);
  expect((await send('payview', 'post', `${BC}/${A.id}/stores`, { store_ids: [st.VW001.id] })).status).toBe(403);
  const set = await send('clerk', 'post', `${BC}/${A.id}/stores`, { store_ids: [st.VW001.id, st.ZT05.id], expected_version: list.body.map_version });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  expect((set.body.data as any[]).filter((s) => s.buyer_company_id === A.id).map((s) => s.store_code).sort()).toEqual(['VW001', 'ZT05']);
  expect(set.body.added).toBe(2);
  // 搬移：409 帶清單，確認後成功
  const conflict = await send('clerk', 'post', `${BC}/${B.id}/stores`, { store_ids: [st.VW001.id] });
  expect(conflict.status).toBe(409);
  expect(conflict.body.code).toBe('STORE_ALREADY_MAPPED');
  expect(conflict.body.conflicts[0]).toMatchObject({ store_code: 'VW001', company_name: A.name });
  const moved = await send('clerk', 'post', `${BC}/${B.id}/stores`, { store_ids: [st.VW001.id], confirm_move: true });
  expect(moved.status).toBe(200);
  expect(moved.body.moved).toBe(1);
  // 舊版本 → 409 STALE；格式錯誤 → 400
  const stale = await send('clerk', 'post', `${BC}/${B.id}/stores`, { store_ids: [st.VW001.id], expected_version: '2020-01-01T00:00:00+00:00' });
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe('STALE');
  for (const bad of [{}, { store_ids: 'x' }, { store_ids: ['nope'] }, { store_ids: [], bogus: 1 }, { store_ids: [], confirm_move: 'yes' }, { store_ids: [], expected_version: 'yesterday' }]) {
    expect((await send('clerk', 'post', `${BC}/${B.id}/stores`, bad)).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await send('clerk', 'post', `${BC}/not-a-uuid/stores`, { store_ids: [] })).status).toBe(400);
  // 歷史帳單改買受人：先試算（預設 dry_run），沒有水電管理權限 403
  const payee = await seedPayee('APIREAPPLY');
  await mk({ payee_vendor_id: payee.id, buyer_company_id: A.id, amount: 77, store_id: st.VW001.id });
  const dry = await send('clerk', 'post', `${BC}/stores/reapply`, { company_id: B.id, store_ids: [st.VW001.id] });
  expect(dry.status, JSON.stringify(dry.body)).toBe(200);
  expect(dry.body.data.dry_run).toBe(true);
  expect(dry.body.data.count).toBeGreaterThanOrEqual(1);
  expect((await send('ga45_clerk', 'post', `${BC}/stores/reapply`, { company_id: B.id })).status).toBe(403);
  expect((await send('clerk', 'post', `${BC}/stores/reapply`, { company_id: 'x' })).status).toBe(400);
  expect((await send('clerk', 'post', `${BC}/stores/reapply`, { company_id: B.id, from_month: '2036-99' })).status).toBe(400);
  const run = await send('clerk', 'post', `${BC}/stores/reapply`, { company_id: B.id, store_ids: [st.VW001.id], from_month: M, dry_run: false });
  expect(run.status).toBe(200);
  expect(run.body.data.updated).toBeGreaterThanOrEqual(1);
});

test('報表 API：buyer_company_id 與 exclude_franchise 篩選（月、年度逐月、帳單明細）；格式錯誤 400；沒有篩選維持原樣', async () => {
  const payee = await seedPayee('APIREPORT');
  const year = 2036;
  const m = `${year}-07`;
  const b1 = await mk({ payee_vendor_id: payee.id, buyer_company_id: A.id, amount: 1000, store_id: st.VW002.id, billing_month: `${m}-01`, service_period_start: `${m}-01`, service_period_end: `${m}-28` });
  const b2 = await mk({ payee_vendor_id: payee.id, buyer_company_id: B.id, amount: 2000, store_id: st.ZT05.id, billing_month: `${m}-01`, service_period_start: `${m}-01`, service_period_end: `${m}-28` });
  const q = (extra: string) => `${UB}/report?mode=month&year=${year}&period=${m}${extra}`;
  const all = await get('ubview', q(''));
  expect(all.status).toBe(200);
  expect(Number(all.body.data.totals.total)).toBeGreaterThanOrEqual(3000);
  expect(all.body.data.filters).toBeUndefined();
  const ra = await get('ubview', q(`&buyer_company_id=${A.id}`));
  expect(Number(ra.body.data.totals.total)).toBe(1000);
  expect(ra.body.data.filters.buyer_company_id).toBe(A.id);
  const ex = await get('ubview', q('&exclude_franchise=1'));
  expect((ex.body.data.rows as any[]).some((r) => r.store_code === 'ZT05')).toBe(false);
  expect(Number(ex.body.data.totals.total)).toBe(Number(all.body.data.totals.total) - 2000);
  const both = await get('ubview', q(`&buyer_company_id=${B.id}&exclude_franchise=true`));
  expect(Number(both.body.data.totals.total)).toBe(0);
  const monthly = await get('ubview', `${UB}/report-monthly?year=${year}&buyer_company_id=${B.id}`);
  expect(monthly.status).toBe(200);
  expect(Number(monthly.body.data.month_totals[6].total)).toBe(2000);
  const monthlyEx = await get('ubview', `${UB}/report-monthly?year=${year}&exclude_franchise=1`);
  expect(Number(monthlyEx.body.data.month_totals[6].total)).toBe(1000);
  const det = await get('ubview', `${UB}/report-details?mode=month&year=${year}&period=${m}&buyer_company_id=${A.id}`);
  expect((det.body.data.rows as any[]).map((r) => r.bill_id)).toEqual([b1.id]);
  const detEx = await get('ubview', `${UB}/report-details?mode=month&year=${year}&period=${m}&exclude_franchise=1`);
  expect((detEx.body.data.rows as any[]).map((r) => r.bill_id)).not.toContain(b2.id);
  for (const bad of ['&buyer_company_id=nope', '&exclude_franchise=maybe']) {
    expect((await get('ubview', q(bad))).status, bad).toBe(400);
    expect((await get('ubview', `${UB}/report-monthly?year=${year}${bad}`)).status, bad).toBe(400);
    expect((await get('ubview', `${UB}/report-details?mode=year&year=${year}${bad}`)).status, bad).toBe(400);
  }
  expect((await get('ubview', q(`&buyer_company_id=${crypto.randomUUID()}`))).status).toBe(404);
  expect((await get('nobody', q(`&buyer_company_id=${A.id}`))).status).toBe(403);
});
