import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { anonClient } from '../support/m7m8-po-fixtures';
import { addBillAttachment, cleanupGaup, mkBill, seedPayee, setupGaupUsers, type GaupKey, type GaupUser } from '../support/g46-fixtures';
import { backfillSql, cleanupGabs, clearStoreMap, runDevSql, seedBuyer, setFranchise, withDefault } from '../support/gaubbuyer-fixtures';

// ga-ub-buyer-split（資料庫）：門市預設買受人對應（設定、搬移需確認、版本檢查、停用公司自動清除、事件不可改刪、資料表不對外開放）、
// 把門市的歷史帳單改成該買受人（試算、草稿與鎖定的不動、紀錄可還原）、回填後的資料一致性、NULL 買受人＝公司預設、直接寫入驗證買受人。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);
const KEYS: GaupKey[] = ['clerk', 'ubview', 'nobody', 'ga45_clerk', 'payview'];
let users: Record<string, GaupUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let restoreFranchise: () => Promise<void> = async () => {};
let A: Awaited<ReturnType<typeof seedBuyer>>;
let B: Awaited<ReturnType<typeof seedBuyer>>;
const db = () => adminDb();
const fn = (who: GaupKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
const key = () => crypto.randomUUID();
const TEST_STORE_CODES = ['VW001', 'VW002', 'ZT01', 'ZT02', 'ZT05'];
const ids = () => TEST_STORE_CODES.map((c) => st[c].id);
const setStores = (who: GaupKey, company: string, storeIds: string[], confirm = false, version: string | null = null) =>
  fn(who, 'ga_ws_buyer_store_set', { p_company: company, p_store_ids: storeIds, p_confirm_move: confirm, p_expected_version: version });
const list = async (who: GaupKey = 'clerk') => (await fn(who, 'ga_ws_buyer_store_list', {})).data as any;
const mapOf = async (storeId: string) => (await db().from('ga_buyer_company_stores').select('*').eq('store_id', storeId).maybeSingle()).data as any;
const events = async (storeId: string) => ((await db().from('ga_buyer_company_store_events').select('*').eq('store_id', storeId).order('created_at')).data || []) as any[];
let monthSeq = 0;
const nextMonth = () => {
  const i = monthSeq;
  monthSeq += 1;
  return `${2037 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
const mk = (payee: string, month: string, buyer: string | null, over: Record<string, unknown> = {}) =>
  mkBill(users.clerk.client, { payee_vendor_id: payee, billing_month: `${month}-01`, service_period_start: `${month}-01`, service_period_end: `${month}-28`, amount: 1000, ...(buyer ? { buyer_company_id: buyer } : {}), ...over });
const bill = async (id: string) => (await db().from('ga_utility_bills').select('*').eq('id', id).single()).data as any;

test.beforeAll(async () => {
  test.setTimeout(300_000);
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
  await clearStoreMap(ids());
});
test.afterAll(async () => {
  await clearStoreMap(ids());
  await restoreFranchise();
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupGabs(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號與臨時角色').toEqual([]);
});

test('適用門市：設定、清單（加盟店、尚未設定的加盟店數）、整份取代與清除都寫變更紀錄', async () => {
  const before = await list();
  expect(before.unmapped_franchise_count).toBeGreaterThanOrEqual(1);
  const row = (before.stores as any[]).find((s) => s.store_id === st.ZT05.id);
  expect(row).toMatchObject({ is_franchise: true, buyer_company_id: null });
  const set = await setStores('clerk', A.id, [st.VW001.id, st.ZT01.id, st.ZT05.id]);
  expect(set.ok, JSON.stringify(set)).toBe(true);
  expect(set.data.added).toBe(3);
  const after = set.data;
  expect((after.stores as any[]).filter((s) => s.buyer_company_id === A.id).map((s) => s.store_code).sort()).toEqual(['VW001', 'ZT01', 'ZT05']);
  expect(after.unmapped_franchise_count).toBe(before.unmapped_franchise_count - 1);
  expect((await events(st.VW001.id)).map((e) => e.event_type)).toEqual(['set']);
  // 整份取代：拿掉 ZT01
  const rep = await setStores('clerk', A.id, [st.VW001.id, st.ZT05.id]);
  expect(rep.ok, JSON.stringify(rep)).toBe(true);
  expect(rep.data.removed).toBe(1);
  expect(await mapOf(st.ZT01.id)).toBeNull();
  expect((await events(st.ZT01.id)).map((e) => e.event_type)).toEqual(['set', 'clear']);
  // 沒變更不寫事件
  const same = await setStores('clerk', A.id, [st.VW001.id, st.ZT05.id]);
  expect(same.ok).toBe(true);
  expect((await events(st.VW001.id))).toHaveLength(1);
  // 不存在的門市
  expect(await setStores('clerk', A.id, [crypto.randomUUID()])).toMatchObject({ ok: false, status: 404, code: 'STORE_NOT_FOUND' });
  expect(await setStores('clerk', crypto.randomUUID(), [])).toMatchObject({ ok: false, status: 404 });
});

test('搬移別家公司的門市要確認（409 STORE_ALREADY_MAPPED 附清單）；確認後搬走並寫 move 事件；版本不符 STALE', async () => {
  const cur = await list();
  const r = await setStores('clerk', B.id, [st.VW001.id]);
  expect(r).toMatchObject({ ok: false, status: 409, code: 'STORE_ALREADY_MAPPED' });
  expect(r.conflicts).toHaveLength(1);
  expect(r.conflicts[0]).toMatchObject({ store_code: 'VW001', company_id: A.id, company_name: A.name });
  expect((await mapOf(st.VW001.id)).buyer_company_id).toBe(A.id);
  // 版本落後：別人已經改過
  const stale = await setStores('clerk', B.id, [st.VW001.id], true, '2020-01-01T00:00:00+00:00');
  expect(stale).toMatchObject({ ok: false, status: 409, code: 'STALE' });
  expect((await mapOf(st.VW001.id)).buyer_company_id).toBe(A.id);
  // 帶最新版本與確認 → 搬走
  const ok = await setStores('clerk', B.id, [st.VW001.id], true, cur.map_version);
  expect(ok.ok, JSON.stringify(ok)).toBe(true);
  expect(ok.data.moved).toBe(1);
  expect((await mapOf(st.VW001.id)).buyer_company_id).toBe(B.id);
  const ev = await events(st.VW001.id);
  expect(ev.map((e) => e.event_type)).toEqual(['set', 'move']);
  expect(ev[1]).toMatchObject({ from_company_id: A.id, to_company_id: B.id });
  // 版本會往前進
  expect(new Date((await list()).map_version).getTime()).toBeGreaterThan(new Date(cur.map_version).getTime());
});

test('買受人公司被停用：它的門市對應自動清掉並寫 auto_clear（直接停用與經函式停用都一樣）；停用的公司不能設定適用門市', async () => {
  const C = await seedBuyer('C');
  const D = await seedBuyer('D');
  expect((await setStores('clerk', C.id, [st.ZT02.id])).ok).toBe(true);
  expect((await mapOf(st.ZT02.id)).buyer_company_id).toBe(C.id);
  const off = await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', C.id);
  expect(off.error).toBeNull();
  expect(await mapOf(st.ZT02.id)).toBeNull();
  const ev = await events(st.ZT02.id);
  expect(ev.map((e) => e.event_type)).toEqual(['set', 'auto_clear']);
  expect(ev[1]).toMatchObject({ from_company_id: C.id, to_company_id: null });
  expect(await setStores('clerk', C.id, [st.ZT02.id])).toMatchObject({ ok: false, status: 409, code: 'INVALID_STATE' });
  // 經函式停用（公司儲存函式的另一條路）
  expect((await setStores('clerk', D.id, [st.ZT02.id])).ok).toBe(true);
  const dea = await fn('clerk', 'ga_ws_buyer_company_deactivate', { p_id: D.id });
  expect(dea.ok, JSON.stringify(dea)).toBe(true);
  expect(await mapOf(st.ZT02.id)).toBeNull();
  expect((await events(st.ZT02.id)).map((e) => e.event_type).slice(-2)).toEqual(['set', 'auto_clear']);
});

test('變更紀錄不可改刪；兩張新表不對外開放（登入者與匿名都讀不到）；權限：請款檢視、水電檢視可看清單，只有請款管理可設定', async () => {
  const ev = (await events(st.VW001.id))[0];
  const up = await db().from('ga_buyer_company_store_events').update({ payload: { x: 1 } }).eq('id', ev.id);
  expect(up.error).not.toBeNull();
  const del = await db().from('ga_buyer_company_store_events').delete().eq('id', ev.id);
  expect(del.error).not.toBeNull();
  for (const t of ['ga_buyer_company_stores', 'ga_buyer_company_store_events', 'ga_utility_bills_buyer_backfill_bak']) {
    const r = await users.clerk.client.from(t).select('*').limit(1);
    expect(r.error || (r.data || []).length === 0, `${t}（登入者）`).toBeTruthy();
    expect(r.data && r.data.length ? 'readable' : 'blocked', t).toBe('blocked');
    const a = await anonClient().from(t).select('*').limit(1);
    expect(a.data && a.data.length ? 'readable' : 'blocked', `${t}（匿名）`).toBe('blocked');
  }
  for (const who of ['clerk', 'ubview', 'payview', 'ga45_clerk'] as GaupKey[]) expect((await fn(who, 'ga_ws_buyer_store_list', {})).ok, who).toBe(true);
  expect(await fn('nobody', 'ga_ws_buyer_store_list', {})).toMatchObject({ ok: false, status: 403 });
  expect((await list('clerk')).can_edit).toBe(true);
  expect((await list('ubview')).can_edit).toBe(false);
  for (const who of ['ubview', 'payview', 'nobody'] as GaupKey[]) expect(await setStores(who, A.id, [st.ZT01.id]), who).toMatchObject({ ok: false, status: 403 });
  const anon = await anonClient().rpc('ga_ws_buyer_store_list', {});
  expect(anon.data?.ok).not.toBe(true);
  // 水電人員取買受人清單：只回啟用中公司的名稱與統編
  const b = await withDefault(A.id, () => fn('ubview', 'ga_ws_ub_buyers', {}));
  expect(b.ok, JSON.stringify(b)).toBe(true);
  expect((b.data.companies as any[]).some((c) => c.id === A.id && c.name === A.name && c.tax_id === A.tax_id && c.is_default === true)).toBe(true);
  expect(b.data.default_id).toBe(A.id);
  expect(Object.keys(b.data.companies[0]).sort()).toEqual(['id', 'is_active', 'is_default', 'name', 'tax_id']);
  expect(await fn('nobody', 'ga_ws_ub_buyers', {})).toMatchObject({ ok: false, status: 403 });
});

test('把門市的歷史帳單改成該買受人：試算、草稿請款單內的不改並列出、已送出的鎖定不動；執行後留紀錄可還原；沒有水電管理權限被拒', async () => {
  const month = nextMonth();
  const payee = await seedPayee('REAPPLY');
  // VW002 對應 B；帳單原本都是 A
  expect((await setStores('clerk', B.id, [st.VW001.id, st.VW002.id])).ok).toBe(true);
  const free1 = await mk(payee.id, month, A.id, { store_id: st.VW002.id, amount: 100 });
  const free2 = await mk(payee.id, `${month.slice(0, 5)}${String((Number(month.slice(5)) % 12) + 1).padStart(2, '0')}`, A.id, { store_id: st.VW002.id, amount: 200 });
  const inDraft = await mk(payee.id, month, A.id, { store_id: st.VW002.id, amount: 300 });
  const inSub = await mk(payee.id, month, A.id, { store_id: st.VW002.id, amount: 400 });
  const other = await mk(payee.id, month, A.id, { store_id: st.ZT01.id, amount: 500 });
  // 草稿請款單（含 inDraft）與已送出請款單（含 inSub）
  const d = await fn('clerk', 'ga_ws_pay_ub_create_batch', { p_payload: { vendor_id: payee.id, bill_month: month, bill_ids: [inDraft.id] }, p_key: key() });
  expect(d.ok, JSON.stringify(d)).toBe(true);
  const s = await fn('clerk', 'ga_ws_pay_ub_create_batch', { p_payload: { vendor_id: payee.id, bill_month: month, bill_ids: [inSub.id] }, p_key: key() });
  expect(s.ok, JSON.stringify(s)).toBe(true);
  await addBillAttachment(users.clerk.client, inSub.id, users.clerk.id);
  const sub = await fn('clerk', 'ga_ws_pay_request_action', { p_id: s.data.requests[0].id, p_action: 'submit', p_payload: {}, p_key: key(), p_expected_updated_at: s.data.requests[0].updated_at });
  expect(sub.ok, JSON.stringify(sub)).toBe(true);
  const call = (who: GaupKey, over: Record<string, unknown> = {}) => fn(who, 'ga_ws_buyer_store_reapply', { p_company: B.id, p_store_ids: null, p_from_month: null, p_dry_run: true, ...over });
  const dry = await call('clerk', { p_store_ids: [st.VW002.id] });
  expect(dry.ok, JSON.stringify(dry)).toBe(true);
  expect(dry.data).toMatchObject({ dry_run: true, count: 2, skipped_draft_count: 1, skipped_locked_count: 1 });
  expect(dry.data.skipped_draft_requests).toEqual([d.data.requests[0].pr_no]);
  expect((dry.data.by_store as any[])[0]).toMatchObject({ store_id: st.VW002.id, count: 2 });
  expect((await bill(free1.id)).buyer_company_id).toBe(A.id);
  // 只動「這家公司的門市」：ZT01 沒對應 B，正式執行即使指定也不處理（試算則照勾選的門市算，讓儲存前就能看到張數）
  expect((await call('clerk', { p_store_ids: [st.ZT01.id] })).data.count).toBeGreaterThanOrEqual(1);
  const none = await call('clerk', { p_store_ids: [st.ZT01.id], p_dry_run: false });
  expect(none.data).toMatchObject({ count: 0, updated: 0 });
  expect((await bill(other.id)).buyer_company_id).toBe(A.id);
  // 起始月份：只改 free1 當月（之後月份的 free2 也會被改，因為是「起」）→ 以未來月份驗證不處理
  const future = await call('clerk', { p_store_ids: [st.VW002.id], p_from_month: '2090-01-01' });
  expect(future.data.count).toBe(0);
  // 權限
  expect(await call('ga45_clerk', { p_dry_run: false })).toMatchObject({ ok: false, status: 403 });
  expect(await call('ubview')).toMatchObject({ ok: false, status: 403 });
  // 執行
  const run = await call('clerk', { p_store_ids: [st.VW002.id], p_dry_run: false });
  expect(run.ok, JSON.stringify(run)).toBe(true);
  expect(run.data).toMatchObject({ dry_run: false, count: 2, updated: 2 });
  expect((await bill(free1.id)).buyer_company_id).toBe(B.id);
  expect((await bill(free2.id)).buyer_company_id).toBe(B.id);
  expect((await bill(inDraft.id)).buyer_company_id).toBe(A.id);
  expect((await bill(inSub.id)).buyer_company_id).toBe(A.id);
  expect((await bill(other.id)).buyer_company_id).toBe(A.id);
  // 紀錄：每間門市一筆，內含帳單與原買受人
  const ev = (await events(st.VW002.id)).filter((e) => e.event_type === 'reapply');
  expect(ev).toHaveLength(1);
  expect(ev[0].to_company_id).toBe(B.id);
  expect(ev[0].payload.count).toBe(2);
  expect((ev[0].payload.bills as any[]).map((x) => x.from)).toEqual([A.id, A.id]);
  // 再執行一次沒有可改的
  expect((await call('clerk', { p_store_ids: [st.VW002.id] })).data.count).toBe(0);
});

test('審查修正：試算可看尚未儲存的勾選、正式執行只處理已對應的門市、事件記的帳單＝實際被改的帳單；清單回 can_reapply；報表買受人清單可附已停用公司', async () => {
  const month = nextMonth();
  const payee = await seedPayee('REAPPLY2');
  await clearStoreMap(ids());
  const b1 = await mk(payee.id, month, A.id, { store_id: st.VW001.id, amount: 111 });
  const call = (over: Record<string, unknown> = {}) => fn('clerk', 'ga_ws_buyer_store_reapply', { p_company: B.id, p_store_ids: [st.VW001.id], p_from_month: `${month}-01`, p_dry_run: true, ...over });  // 起始月份＝這個測試的月份：只算這個測試自己的帳單，不碰同門市其他月份的資料
  // 試算：ZT02 還沒對應 B，勾選的門市照給的算（讓設定視窗儲存前就能顯示張數）
  const dry = await call();
  expect(dry.ok, JSON.stringify(dry)).toBe(true);
  expect(dry.data).toMatchObject({ dry_run: true, count: 1, updated: 0 });
  // 正式執行：還沒對應就不處理（不會因為前端送了門市就改）
  const early = await call({ p_dry_run: false });
  expect(early.data).toMatchObject({ count: 0, updated: 0 });
  expect((await bill(b1.id)).buyer_company_id).toBe(A.id);
  // 儲存對應後再執行：改到該張帳單，事件記的就是實際被改的那張與原買受人
  expect((await setStores('clerk', B.id, [st.VW001.id])).ok).toBe(true);
  const run = await call({ p_dry_run: false });
  expect(run.data).toMatchObject({ count: 1, updated: 1 });
  expect((await bill(b1.id)).buyer_company_id).toBe(B.id);
  const ev = (await events(st.VW001.id)).filter((e) => e.event_type === 'reapply');
  expect(ev).toHaveLength(1);
  expect(ev[0].payload.count).toBe(1);
  expect(ev[0].payload.bills).toEqual([{ id: b1.id, from: A.id }]);
  // 清單回 can_reapply：請款管理＋水電管理才有；只有檢視的沒有
  expect((await list('clerk')).can_reapply).toBe(true);
  expect((await list('ubview')).can_reapply).toBe(false);
  expect((await list('payview')).can_reapply).toBe(false);
  // 報表用的買受人清單：預設不含已停用公司；include_inactive 時附有帳單的已停用公司（標 is_active＝false）
  const X = await seedBuyer('X');
  await mk(payee.id, nextMonth(), X.id, { store_id: st.VW002.id, amount: 222 });
  expect((await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', X.id)).error).toBeNull();
  const plain = await fn('ubview', 'ga_ws_ub_buyers', {});
  expect((plain.data.companies as any[]).some((x) => x.id === X.id)).toBe(false);
  const withOff = await fn('ubview', 'ga_ws_ub_buyers', { p_include_inactive: true });
  expect((withOff.data.companies as any[]).find((x) => x.id === X.id)).toMatchObject({ name: X.name, is_active: false });
  // 沒有帳單的已停用公司不列
  const Y = await seedBuyer('Y');
  expect((await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', Y.id)).error).toBeNull();
  expect(((await fn('ubview', 'ga_ws_ub_buyers', { p_include_inactive: true })).data.companies as any[]).some((x) => x.id === Y.id)).toBe(false);
  await clearStoreMap(ids());
});

test('回填後的資料一致：所有有效請款單內的帳單，買受人與請款單相同；NULL 買受人＝公司預設，拆單時歸在預設公司那一組', async () => {
  const lines = ((await db().from('ga_payment_request_bill_lines').select('bill_id, pr_id').eq('active', true)).data || []) as any[];
  const bills = new Map<string, any>();
  const reqs = new Map<string, any>();
  const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
  for (const c of chunk([...new Set(lines.map((l) => l.bill_id))], 100)) for (const b of ((await db().from('ga_utility_bills').select('id,buyer_company_id').in('id', c)).data || []) as any[]) bills.set(b.id, b);
  for (const c of chunk([...new Set(lines.map((l) => l.pr_id))], 100)) for (const q of ((await db().from('ga_payment_requests').select('id,buyer_company_id,status,source').in('id', c)).data || []) as any[]) reqs.set(q.id, q);
  const def = (await db().from('ga_buyer_companies').select('id').eq('is_default', true).eq('is_active', true).maybeSingle()).data?.id ?? null;
  const eff = (x: string | null) => x ?? def;
  const bad = lines.filter((l) => eff(bills.get(l.bill_id)?.buyer_company_id ?? null) !== eff(reqs.get(l.pr_id)?.buyer_company_id ?? null));
  expect(bad.map((l) => `${l.pr_id}/${l.bill_id}`), '買受人與請款單不一致的有效明細').toEqual([]);
  // NULL 買受人帳單：水電管理者直接寫入資料表清成 NULL，視為公司預設（這裡預設是 A）
  const month = nextMonth();
  const payee = await seedPayee('NULLB');
  const a1 = await mk(payee.id, month, A.id, { amount: 10 });
  const legacy = await mk(payee.id, month, B.id, { amount: 20 });
  const u = await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: null }).eq('id', legacy.id).select('id');
  expect(u.error, JSON.stringify(u.error)).toBeNull();
  const [j, r] = await withDefault(A.id, async () => [
    await fn('clerk', 'ga_ws_ub_get', { p_id: legacy.id }),
    await fn('clerk', 'ga_ws_pay_ub_create_batch', { p_payload: { vendor_id: payee.id, bill_month: month }, p_key: key() }),
  ]);
  expect(j.data.buyer_company_id).toBeNull();
  expect(j.data.buyer_name).toBe(A.name);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.count).toBe(1);
  expect(r.data.groups[0]).toMatchObject({ buyer_company_id: A.id, bill_count: 2 });
});

test('直接寫入資料表也驗證買受人：停用公司與不存在的公司被擋；原本就是停用公司的帳單可以保持不變', async () => {
  const month = nextMonth();
  const payee = await seedPayee('DIRECT');
  const E = await seedBuyer('E');
  const b = await mk(payee.id, month, A.id, { amount: 10 });
  const off = await seedBuyer('F');
  await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', off.id);
  const upd = await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: off.id }).eq('id', b.id).select('id');
  expect(upd.error?.message || '', JSON.stringify(upd)).toContain('BUYER_NOT_FOUND');
  const none = await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: crypto.randomUUID() }).eq('id', b.id).select('id');
  expect(none.error, '不存在的公司').not.toBeNull();
  const ok = await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: E.id }).eq('id', b.id).select('id');
  expect(ok.error).toBeNull();
  // 透過儲存函式：停用公司不能新選、原值保留
  const cur = await fn('clerk', 'ga_ws_ub_get', { p_id: b.id });
  expect(await fn('clerk', 'ga_ws_ub_save', { p_id: b.id, p_payload: { buyer_company_id: off.id }, p_expected_updated_at: cur.data.updated_at, p_confirm_paid_change: false })).toMatchObject({ ok: false, status: 404, code: 'BUYER_NOT_FOUND' });
  await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', E.id);
  const cur2 = await fn('clerk', 'ga_ws_ub_get', { p_id: b.id });
  const keep = await fn('clerk', 'ga_ws_ub_save', { p_id: b.id, p_payload: { buyer_company_id: E.id, notes: '原買受人已停用仍可保留' }, p_expected_updated_at: cur2.data.updated_at, p_confirm_paid_change: false });
  expect(keep.ok, JSON.stringify(keep)).toBe(true);
  expect(keep.data.buyer_company_id).toBe(E.id);
});

test('回填（執行 migration 的回填段落）：已在請款單內的以請款單買受人為準；其餘依門市對應、再依公司預設；已刪除的不回填；重跑不覆蓋已有的值', async () => {
  const month = nextMonth();
  const payee = await seedPayee('BACKFILL');
  // 門市對應：VW002 → B（A 是預設公司）
  expect((await setStores('clerk', B.id, [st.VW002.id])).ok).toBe(true);
  // (1) 在草稿請款單內：請款單買受人 B，帳單被清成 NULL → 回填成 B（不是預設 A）
  const inReq = await mk(payee.id, month, B.id, { store_id: st.ZT01.id, amount: 11 });
  const made = await fn('clerk', 'ga_ws_pay_ub_create_batch', { p_payload: { vendor_id: payee.id, bill_month: month, bill_ids: [inReq.id] }, p_key: key() });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  // (2) 沒有請款單、門市對應到 B → B；(3) 沒有對應 → 預設 A；(4) 已刪除 → 不回填
  const mapped = await mk(payee.id, month, A.id, { store_id: st.VW002.id, amount: 12 });
  const plain = await mk(payee.id, month, B.id, { store_id: st.ZT02.id, amount: 13 });
  const gone = await mk(payee.id, month, B.id, { store_id: st.VW001.id, amount: 14 });
  // 模擬套用前的舊資料：請款單內的帳單沒有買受人（套用後這是被擋的：草稿內的帳單不能單獨改買受人），所以這一張只能暫停寫入觸發器再清成 NULL（與回填同一種做法）。
  runDevSql(`ALTER TABLE public.ga_utility_bills DISABLE TRIGGER trg_ga_utility_bills_before_write;
UPDATE public.ga_utility_bills SET buyer_company_id = NULL WHERE id = '${inReq.id}';
ALTER TABLE public.ga_utility_bills ENABLE TRIGGER trg_ga_utility_bills_before_write;`);
  // 草稿內的帳單直接改買受人（不經過儲存函式）也被擋：觸發器擋得到所有寫入路徑
  const blocked = await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: A.id }).eq('id', inReq.id).select('id');
  expect(String(blocked.error?.message || ''), '草稿內直接改買受人').toContain('BILL_BUYER_MISMATCH');
  for (const b of [mapped, plain, gone]) {
    const u = await users.clerk.client.from('ga_utility_bills').update({ buyer_company_id: null }).eq('id', b.id).select('id');
    expect(u.error, JSON.stringify(u.error)).toBeNull();
    expect(u.data, '直接清成 NULL').toHaveLength(1);
  }
  const goneNow = await fn('clerk', 'ga_ws_ub_get', { p_id: gone.id });
  const del = await fn('clerk', 'ga_ws_ub_delete', { p_id: gone.id, p_reason: '測試刪除', p_confirm_paid_change: false, p_expected_updated_at: goneNow.data.updated_at });
  expect(del.ok, JSON.stringify(del)).toBe(true);
  await withDefault(A.id, async () => { runDevSql(backfillSql()); });
  expect((await bill(inReq.id)).buyer_company_id, '依請款單').toBe(B.id);
  expect((await bill(mapped.id)).buyer_company_id, '依門市對應').toBe(B.id);
  expect((await bill(plain.id)).buyer_company_id, '依公司預設').toBe(A.id);
  expect((await bill(gone.id)).buyer_company_id, '已刪除不回填').toBeNull();
  const bak = ((await db().from('ga_utility_bills_buyer_backfill_bak').select('bill_id,source,buyer_company_id').in('bill_id', [inReq.id, mapped.id, plain.id, gone.id])).data || []) as any[];
  const src = new Map(bak.map((x) => [x.bill_id, x.source]));
  expect(src.get(inReq.id)).toBe('REQUEST');
  expect(src.get(mapped.id)).toBe('STORE');
  expect(src.get(plain.id)).toBe('DEFAULT');
  expect(src.has(gone.id)).toBe(false);
  // 回填不動 updated_at（編輯中的人不會遇到 STALE）；重跑不覆蓋後來改過的值
  const upd = await fn('clerk', 'ga_ws_ub_get', { p_id: plain.id });
  const chg = await fn('clerk', 'ga_ws_ub_save', { p_id: plain.id, p_payload: { buyer_company_id: B.id }, p_expected_updated_at: upd.data.updated_at, p_confirm_paid_change: false });
  expect(chg.ok, JSON.stringify(chg)).toBe(true);
  runDevSql(backfillSql());
  expect((await bill(plain.id)).buyer_company_id).toBe(B.id);
  // 回填備份表沒有外鍵：測試帳單被清掉前先刪掉自己的備份列
  await db().from('ga_utility_bills_buyer_backfill_bak').delete().in('bill_id', [inReq.id, mapped.id, plain.id, gone.id]);
});
