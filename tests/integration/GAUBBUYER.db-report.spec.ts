import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { anonClient } from '../support/m7m8-po-fixtures';
import { billPayload, cleanupGaup, mkBill, setupGaupUsers, type GaupKey, type GaupUser } from '../support/g46-fixtures';
import { cleanupGabs, seedBuyer, setFranchise, withDefault } from '../support/gaubbuyer-fixtures';

// ga-ub-buyer-split（報表）：買受人篩選與「排除加盟店」（月／季／年、年度逐月、帳單明細三支 _ex 函式）；沒有篩選時與舊函式結果一致；
// 指定買受人時不補零列；NULL 買受人算公司預設；權限。測試資料用 2036 年（其他測試不使用）、只用 VW／ZT 測試門市。
test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);
const KEYS: GaupKey[] = ['clerk', 'ubview', 'nobody'];
let users: Record<string, GaupUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let restoreFranchise: () => Promise<void> = async () => {};
let A: Awaited<ReturnType<typeof seedBuyer>>;
let B: Awaited<ReturnType<typeof seedBuyer>>;
const fn = (who: GaupKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
const M = '2036-03';
let b1: any; let b2: any; let b3: any; let b4: any;
const mk = (over: Record<string, unknown>) =>
  mkBill(users.clerk.client, { billing_month: `${M}-01`, service_period_start: `${M}-01`, service_period_end: `${M}-28`, ...over });
const rep = (who: GaupKey, args: Record<string, unknown> = {}) => fn(who, 'ga_ws_ub_report_ex', { p_mode: 'month', p_year: 2036, p_period: M, p_buyer: null, p_exclude_franchise: false, ...args });
const codes = (r: any) => (r.data.rows as any[]).map((x) => x.store_code).filter(Boolean);

test.beforeAll(async () => {
  test.setTimeout(240_000);
  await assertGaBaseline();
  const left = [...(await cleanupGaup()), ...(await cleanupM7M8()), ...(await cleanupGabs())];
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  st = await stores();
  const made = await setupGaupUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  A = await seedBuyer('A');
  B = await seedBuyer('B');
  restoreFranchise = await setFranchise([st.ZT05.id]);
  // 帳單：VW001＝A 水 100、ZT05（加盟）＝B 水 200、ZT01＝B 電 300（度數 50）、其他據點＝A 電話 400（沒有門市）
  b1 = await mk({ store_id: st.VW001.id, expense_type: 'WATER', amount: 100, buyer_company_id: A.id });
  b2 = await mk({ store_id: st.ZT05.id, expense_type: 'WATER', amount: 200, buyer_company_id: B.id });
  b3 = await mk({ store_id: st.ZT01.id, expense_type: 'ELECTRICITY', amount: 300, electricity_kwh: 50, buyer_company_id: B.id });
  const other = await fn('clerk', 'ga_ws_ub_save', {
    p_id: null, p_payload: billPayload({ billing_month: `${M}-01`, service_period_start: `${M}-01`, service_period_end: `${M}-28`, expense_type: 'PHONE', amount: 400, buyer_company_id: A.id, location_name: 'QA-GAUP-報表其他據點' }),
    p_expected_updated_at: null, p_confirm_paid_change: false,
  });
  expect(other.ok, JSON.stringify(other)).toBe(true);
  b4 = other.data;
});
test.afterAll(async () => {
  await restoreFranchise();
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupGabs(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號與臨時角色').toEqual([]);
});

test('月報表：沒有篩選時與舊函式結果一致；買受人篩選只列有帳單的據點（不補零列）；排除加盟店連零列也不列', async () => {
  const old = await fn('clerk', 'ga_ws_ub_report', { p_mode: 'month', p_year: 2036, p_period: M });
  const none = await rep('clerk');
  expect(none.ok, JSON.stringify(none)).toBe(true);
  expect(none.data.rows).toEqual(old.data.rows);
  expect(none.data.totals).toEqual(old.data.totals);
  expect(none.data.filters).toEqual({ buyer_company_id: null, buyer_name: null, exclude_franchise: false });
  expect(codes(none)).toEqual(expect.arrayContaining(['VW001', 'ZT05', 'ZT01']));
  expect(Number(none.data.totals.total)).toBe(1000);
  // 買受人 A：VW001 與其他據點，總額 500，沒有其他門市的零列
  const ra = await rep('clerk', { p_buyer: A.id });
  expect(ra.ok, JSON.stringify(ra)).toBe(true);
  expect((ra.data.rows as any[]).map((x) => x.location_name).sort()).toEqual([expect.stringContaining('VW001'), 'QA-GAUP-報表其他據點'].sort((x: any, y: any) => String(x).localeCompare(String(y))));
  expect(Number(ra.data.totals.total)).toBe(500);
  expect(ra.data.filters).toEqual({ buyer_company_id: A.id, buyer_name: A.name, exclude_franchise: false });
  // 買受人 B：ZT05 與 ZT01（含度數）
  const rb = await rep('clerk', { p_buyer: B.id });
  expect(codes(rb).sort()).toEqual(['ZT01', 'ZT05']);
  expect(Number(rb.data.totals.total)).toBe(500);
  expect(Number(rb.data.totals.electricity_kwh)).toBe(50);
  // 排除加盟店：ZT05 不見（連 0 元列都不列）、金額少 200；沒有門市的其他據點仍算
  const ex = await rep('clerk', { p_exclude_franchise: true });
  expect(codes(ex)).not.toContain('ZT05');
  expect(codes(ex)).toEqual(expect.arrayContaining(['VW001', 'ZT01']));
  expect(Number(ex.data.totals.total)).toBe(800);
  expect(ex.data.filters.exclude_franchise).toBe(true);
  // 組合：買受人 B 且排除加盟店 → 只剩 ZT01
  const combo = await rep('clerk', { p_buyer: B.id, p_exclude_franchise: true });
  expect(codes(combo)).toEqual(['ZT01']);
  expect(Number(combo.data.totals.total)).toBe(300);
  // 季與年報表同樣生效
  const q = await fn('clerk', 'ga_ws_ub_report_ex', { p_mode: 'quarter', p_year: 2036, p_period: '1', p_buyer: A.id, p_exclude_franchise: false });
  expect(Number(q.data.totals.total)).toBe(500);
  const y = await fn('clerk', 'ga_ws_ub_report_ex', { p_mode: 'year', p_year: 2036, p_period: null, p_buyer: null, p_exclude_franchise: true });
  expect(Number(y.data.totals.total)).toBe(800);
});

test('NULL 買受人算公司預設：篩選預設公司會含到；找不到買受人 404；停用公司仍可查（歷史帳單還屬於它）', async () => {
  const u = await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: null }).eq('id', b1.id).select('id');
  expect(u.error).toBeNull();
  const ra = await withDefault(A.id, () => rep('clerk', { p_buyer: A.id }));
  expect(Number(ra.data.totals.total)).toBe(500);
  const rb = await withDefault(B.id, () => rep('clerk', { p_buyer: A.id }));
  expect(Number(rb.data.totals.total)).toBe(400);
  expect((await withDefault(B.id, () => rep('clerk', { p_buyer: B.id }))).data.totals.total).toBe(600);
  await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: A.id }).eq('id', b1.id);
  expect(await rep('clerk', { p_buyer: crypto.randomUUID() })).toMatchObject({ ok: false, status: 404, code: 'BUYER_NOT_FOUND' });
  const D = await seedBuyer('D');
  await mk({ store_id: st.ZT02.id, expense_type: 'WATER', amount: 1, buyer_company_id: D.id });
  await adminDb().from('ga_buyer_companies').update({ is_active: false }).eq('id', D.id);
  const rd = await rep('clerk', { p_buyer: D.id });
  expect(rd.ok, JSON.stringify(rd)).toBe(true);
  expect(Number(rd.data.totals.total)).toBe(1);
});

test('年度逐月：沒有篩選與舊函式一致；買受人與排除加盟店篩選各月合計；指定買受人不補零列', async () => {
  const old = await fn('clerk', 'ga_ws_ub_year_matrix', { p_year: 2036 });
  const none = await fn('clerk', 'ga_ws_ub_year_matrix_ex', { p_year: 2036, p_buyer: null, p_exclude_franchise: false });
  expect(none.ok, JSON.stringify(none)).toBe(true);
  expect(none.data.rows).toEqual(old.data.rows);
  expect(none.data.month_totals).toEqual(old.data.month_totals);
  const mar = (r: any) => Number(r.data.month_totals[2].total);
  expect(mar(none)).toBeGreaterThanOrEqual(1000);
  const ra = await fn('clerk', 'ga_ws_ub_year_matrix_ex', { p_year: 2036, p_buyer: A.id, p_exclude_franchise: false });
  expect(mar(ra)).toBe(500);
  expect((ra.data.rows as any[]).map((r) => r.location_name).sort()).toEqual([expect.stringContaining('VW001'), 'QA-GAUP-報表其他據點'].sort((x: any, y: any) => String(x).localeCompare(String(y))));
  expect(ra.data.filters).toMatchObject({ buyer_company_id: A.id, exclude_franchise: false });
  const ex = await fn('clerk', 'ga_ws_ub_year_matrix_ex', { p_year: 2036, p_buyer: null, p_exclude_franchise: true });
  expect(mar(ex)).toBe(801); // 800 ＋ 前一個案例建立的停用公司那張 1 元帳單
  expect((ex.data.rows as any[]).some((r) => r.store_code === 'ZT05')).toBe(false);
  const rb = await fn('clerk', 'ga_ws_ub_year_matrix_ex', { p_year: 2036, p_buyer: B.id, p_exclude_franchise: true });
  expect(mar(rb)).toBe(300);
  expect(Number(rb.data.rows[0].months[2].electricity_kwh)).toBe(50);
  expect(await fn('clerk', 'ga_ws_ub_year_matrix_ex', { p_year: 1999, p_buyer: null, p_exclude_franchise: false })).toMatchObject({ ok: false, status: 400, code: 'BAD_YEAR' });
});

test('帳單明細：買受人與排除加盟店篩選；沒有篩選與舊函式一致', async () => {
  const old = await fn('clerk', 'ga_ws_ub_report_details', { p_mode: 'month', p_year: 2036, p_period: M });
  const det = (args: Record<string, unknown> = {}) => fn('clerk', 'ga_ws_ub_report_details_ex', { p_mode: 'month', p_year: 2036, p_period: M, p_buyer: null, p_exclude_franchise: false, ...args });
  const none = await det();
  expect(none.ok, JSON.stringify(none)).toBe(true);
  expect(none.data.rows).toEqual(old.data.rows);
  const ids = (r: any) => (r.data.rows as any[]).map((x) => x.bill_id).sort();
  expect(ids(await det({ p_buyer: A.id }))).toEqual([b1.id, b4.id].sort());
  expect(ids(await det({ p_buyer: B.id }))).toEqual([b2.id, b3.id].sort());
  expect(ids(await det({ p_exclude_franchise: true }))).not.toContain(b2.id);
  expect(ids(await det({ p_buyer: B.id, p_exclude_franchise: true }))).toEqual([b3.id]);
  expect(await det({ p_buyer: crypto.randomUUID() })).toMatchObject({ ok: false, status: 404 });
  expect(await det({ p_mode: 'week' })).toMatchObject({ ok: false, status: 400 });
});

test('報表權限：水電檢視可看，沒有權限 403，匿名被拒', async () => {
  expect((await rep('ubview', { p_buyer: A.id })).ok).toBe(true);
  expect(await rep('nobody')).toMatchObject({ ok: false, status: 403 });
  expect(await fn('nobody', 'ga_ws_ub_year_matrix_ex', { p_year: 2036, p_buyer: null, p_exclude_franchise: false })).toMatchObject({ ok: false, status: 403 });
  expect(await fn('nobody', 'ga_ws_ub_report_details_ex', { p_mode: 'year', p_year: 2036, p_period: null, p_buyer: null, p_exclude_franchise: false })).toMatchObject({ ok: false, status: 403 });
  const anon = await anonClient().rpc('ga_ws_ub_report_ex', { p_mode: 'month', p_year: 2036, p_period: M, p_buyer: null, p_exclude_franchise: false });
  expect(anon.data?.ok).not.toBe(true);
});
