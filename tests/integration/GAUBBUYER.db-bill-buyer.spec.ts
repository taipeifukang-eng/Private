import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { cleanupGaup, seedPayee, setupGaupUsers, type GaupKey, type GaupUser } from '../support/g46-fixtures';
import { cleanupGabs, clearStoreMap, seedBuyer, withDefault } from '../support/gaubbuyer-fixtures';

// ga-ub-buyer-split（帳單買受人）：新增帳單沒帶買受人時，伺服端依「同號碼上一筆帳單 → 門市預設 → 公司預設」決定（四種來源各一）；帶了就用；
// 編輯沒帶或帶空白＝不動；帳單 JSON 與列表帶買受人；自動帶入函式回門市預設、公司預設與各號碼最近一筆的買受人（停用公司不帶）。
// 公司預設只在需要的呼叫前後短暫設定（DEV 有其他測試同時在建帳單）。
test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);
const KEYS: GaupKey[] = ['clerk', 'ubview', 'nobody'];
let users: Record<string, GaupUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let A: Awaited<ReturnType<typeof seedBuyer>>;
let B: Awaited<ReturnType<typeof seedBuyer>>;
let C: Awaited<ReturnType<typeof seedBuyer>>;
const db = () => adminDb();
const fn = (who: GaupKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
let seq = 0;
const ident = (s = 'I') => `QA-GAUP-BB-${String(Date.now()).slice(-6)}-${String((seq += 1)).padStart(3, '0')}-${s}`;
let monthSeq = 0;
const nextMonth = () => {
  const i = monthSeq;
  monthSeq += 1;
  return `${2037 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
const body = (over: Record<string, unknown> = {}) => {
  const m = nextMonth();
  return { store_id: st.ZT01.id, expense_type: 'WATER', billing_month: m, provider_name: `QA-GAUP-BB-${runTag}`, service_period_start: `${m}-01`, service_period_end: `${m}-28`, service_identifier: ident(), amount: 100, ...over };
};
const runTag = crypto.randomBytes(3).toString('hex');
const save = (p: Record<string, unknown>, id: string | null = null, expected: string | null = null) => fn('clerk', 'ga_ws_ub_save', { p_id: id, p_payload: p, p_expected_updated_at: expected, p_confirm_paid_change: false });
const mk = async (over: Record<string, unknown> = {}) => {
  const r = await save(body(over));
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
};
const fresh = async (id: string) => (await fn('clerk', 'ga_ws_ub_get', { p_id: id })).data as any;
const af = (who: GaupKey, q: Record<string, unknown>) => fn(who, 'ga_ws_ub_autofill', { p_payload: q, p_exclude_id: null });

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
  C = await seedBuyer('C');
  await clearStoreMap([st.ZT01.id, st.ZT02.id, st.VW002.id]);
});
test.afterAll(async () => {
  await clearStoreMap([st.ZT01.id, st.ZT02.id, st.VW002.id]);
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupGabs(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號與臨時角色').toEqual([]);
});

test('新增沒帶買受人：依「同號碼上一筆 → 門市預設 → 公司預設」伺服端決定；帶了就用帶的', async () => {
  // 公司預設（門市沒對應、沒有歷史）
  const viaDefault = await withDefault(A.id, () => mk({ store_id: st.ZT02.id }));
  expect(viaDefault.buyer_company_id).toBe(A.id);
  expect(viaDefault.buyer_name).toBe(A.name);
  expect(viaDefault.buyer_tax_id).toBe(A.tax_id);
  // 門市預設：ZT01 → C
  expect((await fn('clerk', 'ga_ws_buyer_store_set', { p_company: C.id, p_store_ids: [st.ZT01.id], p_confirm_move: true, p_expected_version: null })).ok).toBe(true);
  const viaStore = await withDefault(A.id, () => mk({ store_id: st.ZT01.id }));
  expect(viaStore.buyer_company_id).toBe(C.id);
  // 同號碼上一筆：同店同類型同號碼已有一筆買受人 B 的帳單 → 沿用 B（比門市預設 C 優先）
  const num = ident('SAME');
  const first = await mk({ store_id: st.ZT01.id, service_identifier: num, buyer_company_id: B.id });
  expect(first.buyer_company_id).toBe(B.id);
  const viaIdent = await withDefault(A.id, () => mk({ store_id: st.ZT01.id, service_identifier: num }));
  expect(viaIdent.buyer_company_id).toBe(B.id);
  // 號碼大小寫與前後空白不影響；不同費用類型不沿用（電費沒有歷史 → 門市預設 C）
  const viaIdent2 = await mk({ store_id: st.ZT01.id, service_identifier: ` ${num.toLowerCase()} ` });
  expect(viaIdent2.buyer_company_id).toBe(B.id);
  const otherType = await mk({ store_id: st.ZT01.id, service_identifier: num, expense_type: 'ELECTRICITY', electricity_kwh: 10 });
  expect(otherType.buyer_company_id).toBe(C.id);
  // 該號碼上一筆的買受人已停用 → 視為沒有，退回門市預設
  const D = await seedBuyer('D');
  const numD = ident('DEAD');
  await mk({ store_id: st.ZT01.id, service_identifier: numD, buyer_company_id: D.id });
  await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', D.id);
  const fallback = await mk({ store_id: st.ZT01.id, service_identifier: numD });
  expect(fallback.buyer_company_id).toBe(C.id);
  // 帶了就用帶的（即使門市有預設）
  const explicit = await mk({ store_id: st.ZT01.id, buyer_company_id: A.id });
  expect(explicit.buyer_company_id).toBe(A.id);
  // 沒有任何來源（沒有預設公司、門市沒對應、沒有歷史）→ NULL，視為公司預設
  const none = await mk({ store_id: st.ZT02.id });
  const def = (await db().from('ga_buyer_companies').select('id').eq('is_default', true).eq('is_active', true).maybeSingle()).data?.id ?? null;
  expect(none.buyer_company_id ?? null).toBe(def);
});

test('編輯：沒帶或帶空白＝不動（不能用編輯清成 NULL）；帶新的就換；格式錯誤與停用的公司被擋；JSON 帶買受人與鎖定欄位', async () => {
  const b = await mk({ store_id: st.ZT02.id, buyer_company_id: B.id });
  expect(b.locked).toEqual([]);
  const notes = await save({ notes: '只改備註' }, b.id, b.updated_at);
  expect(notes.ok, JSON.stringify(notes)).toBe(true);
  expect(notes.data.buyer_company_id).toBe(B.id);
  const empty = await save({ buyer_company_id: '', notes: '帶空白' }, b.id, notes.data.updated_at);
  expect(empty.ok, JSON.stringify(empty)).toBe(true);
  expect(empty.data.buyer_company_id).toBe(B.id);
  const changed = await save({ buyer_company_id: C.id }, b.id, empty.data.updated_at);
  expect(changed.ok, JSON.stringify(changed)).toBe(true);
  expect(changed.data).toMatchObject({ buyer_company_id: C.id, buyer_name: C.name, buyer_tax_id: C.tax_id });
  expect(await save({ buyer_company_id: 'not-a-uuid' }, b.id, changed.data.updated_at)).toMatchObject({ ok: false });
  expect(await save({ buyer_company_id: crypto.randomUUID() }, b.id, changed.data.updated_at)).toMatchObject({ ok: false, status: 404, code: 'BUYER_NOT_FOUND' });
  // 列表與詳情都帶買受人
  const got = await fresh(b.id);
  expect(got.buyer_company_id).toBe(C.id);
  const listed = await fn('clerk', 'ga_ws_ub_list', { p_filters: { search: b.service_identifier }, p_page: 1, p_page_size: 20 });
  expect(listed.ok, JSON.stringify(listed)).toBe(true);
  expect((listed.data.rows as any[]).find((r) => r.id === b.id)).toMatchObject({ buyer_company_id: C.id, buyer_name: C.name });
});

test('自動帶入函式：回門市預設、公司預設與各號碼最近一筆的買受人；停用公司不帶；沒帶據點也回公司預設；沒權限 403', async () => {
  expect((await fn('clerk', 'ga_ws_buyer_store_set', { p_company: C.id, p_store_ids: [st.VW002.id], p_confirm_move: true, p_expected_version: null })).ok).toBe(true);
  const numB = ident('AFB');
  const numNone = ident('AFN');
  const numDead = ident('AFD');
  await mk({ store_id: st.VW002.id, service_identifier: numB, buyer_company_id: B.id });
  await mk({ store_id: st.VW002.id, service_identifier: numNone });
  const E = await seedBuyer('E');
  await mk({ store_id: st.VW002.id, service_identifier: numDead, buyer_company_id: E.id });
  await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', E.id);
  const r = await withDefault(A.id, () => af('clerk', { store_id: st.VW002.id, expense_type: 'WATER' }));
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.store_buyer).toEqual({ company_id: C.id, name: C.name, tax_id: C.tax_id });
  expect(r.data.default_buyer).toEqual({ company_id: A.id, name: A.name, tax_id: A.tax_id });
  const byNum = new Map<string, any>((r.data.identifiers as any[]).map((i) => [i.service_identifier, i]));
  expect(byNum.get(numB)).toMatchObject({ buyer_company_id: B.id, buyer_name: B.name, buyer_tax_id: B.tax_id });
  // 沒有指定買受人的號碼：伺服端新增時已依序決定（門市預設 C）
  expect(byNum.get(numNone)).toMatchObject({ buyer_company_id: C.id });
  expect(byNum.get(numDead)).toMatchObject({ buyer_company_id: null, buyer_name: null, buyer_tax_id: null });
  // 沒有門市預設的門市：store_buyer 為 null；其他據點（沒有 store_id）也回公司預設
  const noStore = await withDefault(A.id, () => af('clerk', { store_id: st.ZT02.id, expense_type: 'WATER' }));
  expect(noStore.data.store_buyer).toBeNull();
  expect(noStore.data.default_buyer).toMatchObject({ company_id: A.id });
  const other = await withDefault(A.id, () => af('clerk', { location_name: '其他據點-QA', expense_type: 'WATER' }));
  expect(other.ok).toBe(true);
  expect(other.data.store_buyer).toBeNull();
  expect(other.data.default_buyer).toMatchObject({ company_id: A.id });
  // 條件不足的短路回傳也含這兩個欄位
  const short = await withDefault(A.id, () => af('clerk', { expense_type: 'NOPE' }));
  expect(short.data).toMatchObject({ last_payee: null, identifiers: [], store_buyer: null, default_buyer: { company_id: A.id } });
  expect((await af('ubview', { store_id: st.VW002.id, expense_type: 'WATER' })).ok).toBe(true);
  expect(await af('nobody', { store_id: st.VW002.id, expense_type: 'WATER' })).toMatchObject({ ok: false, status: 403 });
});

test('繳費單位仍在：自動帶入的繳費單位與買受人互不影響（帶買受人不改 last_payee）', async () => {
  const payee = await seedPayee('AFPAYEE');
  const num = ident('PAYEE');
  // 帳單月份用 2041：「最近一筆」依帳單月份排序，要比 DEV 上其他測試的 2038 帳單新
  await mk({ store_id: st.ZT02.id, service_identifier: num, payee_vendor_id: payee.id, buyer_company_id: B.id, billing_month: '2041-03', service_period_start: '2041-03-01', service_period_end: '2041-03-28' });
  const r = await af('clerk', { store_id: st.ZT02.id, expense_type: 'WATER' });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.last_payee).toMatchObject({ vendor_id: payee.id });
  expect((r.data.identifiers as any[]).find((i) => i.service_identifier === num)).toMatchObject({ payee_vendor_id: payee.id, buyer_company_id: B.id });
});
