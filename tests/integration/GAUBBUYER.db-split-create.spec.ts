import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, stores } from '../support/m7m8-fixtures';
import { anonClient } from '../support/m7m8-po-fixtures';
import { addBillAttachment, cleanupGaup, mkBill, seedPayee, setupGaupUsers, type GaupKey, type GaupUser } from '../support/g46-fixtures';
import { cleanupGabs, seedBuyer, withDefault } from '../support/gaubbuyer-fixtures';

// ga-ub-buyer-split（核心）：同一繳費單位同月 10 張帳單（8 張買受人 A、1 張 B、1 張 C）一次建立依買受人拆成 3 張請款單；
// 冪等（同 key 重送、內容不同、不同人）、交易原子性、帳單買受人與請款單買受人不同的所有入口都被擋、各張獨立送出與自動標記。
// 測試資料：買受人公司自建（QA-GAIB1- 標記）、帳單供應商與廠商 QA-GAUP- 標記、只用 VW／ZT 測試門市、帳單月份 2038；結束只清自己的。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);
const KEYS: GaupKey[] = ['clerk', 'ubview', 'nobody', 'ga45_clerk', 'novendor', 'payview'];
let users: Record<string, GaupUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let A: Awaited<ReturnType<typeof seedBuyer>>;
let B: Awaited<ReturnType<typeof seedBuyer>>;
let C: Awaited<ReturnType<typeof seedBuyer>>;
const db = () => adminDb();
const fn = (who: GaupKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
const key = () => crypto.randomUUID();
let monthSeq = 0;
/** 每個案例用自己的帳單月份（2037 年起逐月往後），互不干擾。 */
const nextMonth = () => {
  const i = monthSeq;
  monthSeq += 1;
  return `${2037 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
const mk = (payee: string, month: string, buyer: string | null, over: Record<string, unknown> = {}) =>
  mkBill(users.clerk.client, { payee_vendor_id: payee, billing_month: `${month}-01`, service_period_start: `${month}-01`, service_period_end: `${month}-28`, amount: 1000, ...(buyer ? { buyer_company_id: buyer } : {}), ...over });
/** 建立 8＋1＋1 的帳單；回 { payee, month, a: [8 張], b, c }。 */
async function seed10(month = nextMonth()) {
  const payee = await seedPayee('SPLIT');
  const a: any[] = [];
  for (let i = 0; i < 8; i += 1) a.push(await mk(payee.id, month, A.id, { amount: 1000 + i, store_id: i % 2 ? st.VW002.id : st.VW001.id }));
  const b = await mk(payee.id, month, B.id, { amount: 5000, store_id: st.ZT01.id });
  const c = await mk(payee.id, month, C.id, { amount: 7000, store_id: st.ZT02.id });
  return { payee, month, a, b, c };
}
const batch = (payload: Record<string, unknown>, k = key(), who: GaupKey = 'clerk') => fn(who, 'ga_ws_pay_ub_create_batch', { p_payload: payload, p_key: k });
const reqRows = async (k: string) => (await db().from('ga_payment_requests').select('*').or(`idempotency_key.eq.${k},split_batch_key.eq.${k}`).order('pr_no')).data as any[];
const lines = async (prId: string) => ((await db().from('ga_payment_request_bill_lines').select('bill_id,claim_total,active').eq('pr_id', prId)).data || []) as any[];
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
  C = await seedBuyer('C');
});
test.afterAll(async () => {
  expect(await cleanupGaup(), '清除水電請款測試資料').toEqual([]);
  expect(await cleanupGabs(), '清除買受人測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號與臨時角色').toEqual([]);
});

test('10 張帳單（8＋1＋1）一次建立：拆成 3 張請款單，各自單號與買受人、金額正確、明細只含該組帳單、事件有 split 紀錄', async () => {
  const s = await seed10();
  const k = key();
  // 預設公司只在建立這一刻短暫設定（DEV 有其他測試同時在建帳單）
  const r = await withDefault(A.id, () => batch({ vendor_id: s.payee.id, bill_month: s.month, notes: '拆單測試', expected_pay_date: '2038-12-31' }, k));
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.status).toBe(201);
  expect(r.replay).toBe(false);
  expect(r.data.count).toBe(3);
  const reqs = r.data.requests as any[];
  expect(reqs).toHaveLength(3);
  expect(new Set(reqs.map((x) => x.pr_no)).size).toBe(3);
  // 順序：預設公司 A 在最前，其後依公司排序（B 比 C 先建立）
  const groups = r.data.groups as any[];
  expect(groups.map((g) => g.buyer_company_id)).toEqual([A.id, B.id, C.id]);
  expect(groups.map((g) => g.bill_count)).toEqual([8, 1, 1]);
  const sumA = s.a.reduce((x, y) => x + Number(y.amount), 0);
  expect(groups.map((g) => Number(g.amount))).toEqual([sumA, 5000, 7000]);
  const rows = await reqRows(k);
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row.split_batch_key).toBe(k);
    expect(row.idempotency_key.startsWith(`${k}#`)).toBe(true);
    expect(row.status).toBe('DRAFT');
    expect(row.source).toBe('UTILITY');
    expect(row.notes).toBe('拆單測試');
    expect(String(row.expected_pay_date).slice(0, 10)).toBe('2038-12-31');
    expect(row.auto_mark_paid).toBe(true);
  }
  const byBuyer = new Map<string, any>(rows.map((x) => [x.buyer_company_id as string, x]));
  expect([...byBuyer.keys()].sort()).toEqual([A.id, B.id, C.id].sort());
  expect((await lines(byBuyer.get(A.id).id)).map((l) => l.bill_id).sort()).toEqual(s.a.map((x) => x.id).sort());
  expect((await lines(byBuyer.get(B.id).id)).map((l) => l.bill_id)).toEqual([s.b.id]);
  expect((await lines(byBuyer.get(C.id).id)).map((l) => l.bill_id)).toEqual([s.c.id]);
  expect(Number(byBuyer.get(A.id).amount_total)).toBe(sumA);
  expect(Number(byBuyer.get(B.id).amount_total)).toBe(5000);
  // 事件：create 帶 split 資訊
  const ev = (await db().from('ga_payment_request_events').select('pr_id,event_type,payload').in('pr_id', rows.map((x) => x.id)).eq('event_type', 'create')).data as any[];
  expect(ev).toHaveLength(3);
  expect(ev.map((e) => e.payload.split.count)).toEqual([3, 3, 3]);
  expect(ev.map((e) => e.payload.split.index).sort()).toEqual([1, 2, 3]);
  expect(ev.every((e) => e.payload.split.batch_key === k)).toBe(true);
  // 請款單詳情顯示同批拆單的其他請款單
  const detail = await fn('clerk', 'ga_ws_pay_request_get', { p_id: byBuyer.get(B.id).id });
  expect(detail.ok, JSON.stringify(detail)).toBe(true);
  const sib = (detail.data.split_siblings || []) as any[];
  expect(sib.map((x) => x.pr_no).sort()).toEqual([byBuyer.get(A.id).pr_no, byBuyer.get(C.id).pr_no].sort());
  expect(detail.data.split_batch_key).toBe(k);
});

test('冪等：同 key 同內容重送回同一批（replay、不新增）；內容不同或不同人 409 IDEMPOTENCY_CONFLICT；一組時 idempotency_key 就是 p_key', async () => {
  const s = await seed10();
  const k = key();
  const payload = { vendor_id: s.payee.id, bill_month: s.month };
  const first = await batch(payload, k);
  expect(first.ok, JSON.stringify(first)).toBe(true);
  const again = await batch(payload, k);
  expect(again.ok).toBe(true);
  expect(again.status).toBe(200);
  expect(again.replay).toBe(true);
  expect(again.data.count).toBe(3);
  expect((again.data.requests as any[]).map((x) => x.id).sort()).toEqual((first.data.requests as any[]).map((x) => x.id).sort());
  expect(await reqRows(k)).toHaveLength(3);
  expect((again.data.groups as any[]).map((g) => g.buyer_company_id).sort()).toEqual([A.id, B.id, C.id].sort());
  // 內容不同（少選一張）
  const diff = await batch({ ...payload, bill_ids: [s.a[0].id] }, k);
  expect(diff).toMatchObject({ ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT' });
  // 不同使用者（同樣有請款管理＋水電管理）
  const other = await batch(payload, k, 'novendor');
  expect(other).toMatchObject({ ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT' });
  expect(await reqRows(k)).toHaveLength(3);
  // 一組時：idempotency_key = p_key
  const one = await seed10();
  const k1 = key();
  const r1 = await batch({ vendor_id: one.payee.id, bill_month: one.month, bill_ids: one.a.map((x) => x.id) }, k1);
  expect(r1.ok, JSON.stringify(r1)).toBe(true);
  expect(r1.data.count).toBe(1);
  const rows = await reqRows(k1);
  expect(rows).toHaveLength(1);
  expect(rows[0].idempotency_key).toBe(k1);
  expect(rows[0].split_batch_key).toBe(k1);
  expect(rows[0].buyer_company_id).toBe(A.id);
  // 同 key 用單張建立（內容 hash 不同）→ 同一個 key 空間，視為衝突，不會悄悄多開一張
  const old = await fn('clerk', 'ga_ws_pay_ub_create', { p_payload: { vendor_id: one.payee.id, bill_month: one.month }, p_key: k1 });
  expect(old).toMatchObject({ ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT' });
  // 重送一組的批次
  const r1b = await batch({ vendor_id: one.payee.id, bill_month: one.month, bill_ids: one.a.map((x) => x.id) }, k1);
  expect(r1b).toMatchObject({ ok: true, replay: true });
  expect(r1b.data.count).toBe(1);
});

test('原子性：第 2 組失敗（帳單已在別張請款單）→ 整批回復，沒有任何新請款單；之後正常建立不受影響', async () => {
  const s = await seed10();
  // 先把 B 的那張帳單放進另一張請款單（單獨建立）
  const pre = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [s.b.id] });
  expect(pre.ok, JSON.stringify(pre)).toBe(true);
  const k = key();
  // 明確指定帳單（含已在別張單內的 B 帳單）：A 組可以、B 組失敗
  const r = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [...s.a.map((x) => x.id), s.b.id, s.c.id] }, k);
  expect(r).toMatchObject({ ok: false, status: 409, code: 'BILL_IN_OTHER_REQUEST' });
  expect(await reqRows(k)).toHaveLength(0);
  for (const a of s.a) expect((await db().from('ga_payment_request_bill_lines').select('id').eq('bill_id', a.id)).data).toHaveLength(0);
  // 不含 B 的 A＋C 兩組成功
  const ok = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [...s.a.map((x) => x.id), s.c.id] });
  expect(ok.ok, JSON.stringify(ok)).toBe(true);
  expect(ok.data.count).toBe(2);
});

test('bill_ids 子集只依勾選的帳單分組；沒有可請款帳單 NO_BILLS；帶 buyer_company_id 被拒；格式錯誤', async () => {
  const s = await seed10();
  const r = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [s.a[0].id, s.a[1].id, s.b.id] });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.count).toBe(2);
  expect((r.data.groups as any[]).map((g) => g.bill_count)).toEqual([2, 1]);
  const empty = await seedPayee('EMPTY');
  expect(await batch({ vendor_id: empty.id, bill_month: s.month })).toMatchObject({ ok: false, status: 409, code: 'NO_BILLS' });
  expect(await batch({ vendor_id: s.payee.id, bill_month: s.month, buyer_company_id: A.id })).toMatchObject({ ok: false, status: 400, code: 'BUYER_BY_BILLS' });
  expect(await batch({ vendor_id: s.payee.id, bill_month: '2038-13' })).toMatchObject({ ok: false, status: 400 });
  expect(await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [] })).toMatchObject({ ok: false, status: 400, code: 'BILLS_REQUIRED' });
  expect(await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: ['not-a-uuid'] })).toMatchObject({ ok: false });
  const k = '';
  expect(await batch({ vendor_id: s.payee.id, bill_month: s.month }, k)).toMatchObject({ ok: false, status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
});

test('同仁代墊等共同設定套用到每一張；買受人超過 20 種被擋', async () => {
  const s = await seed10();
  const r = await batch({ vendor_id: s.payee.id, bill_month: s.month, auto_mark_paid: false, notes: '共同備註' });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  for (const q of r.data.requests as any[]) {
    expect(q.auto_mark_paid).toBe(false);
    expect(q.notes).toBe('共同備註');
    expect(q.payee_type).toBe('VENDOR');
  }
  // 21 種買受人
  const month = nextMonth();
  const payee = await seedPayee('MANY');
  for (let i = 0; i < 21; i += 1) {
    const c = await seedBuyer(`M${i}`);
    await mk(payee.id, month, c.id, { amount: 100 + i });
  }
  expect(await batch({ vendor_id: payee.id, bill_month: month })).toMatchObject({ ok: false, status: 400, code: 'TOO_MANY_BUYERS' });
});

test('權限：只有水電檢視、沒有權限、有請款管理但沒有水電管理都是 403；未登入被拒', async () => {
  const s = await seed10();
  const payload = { vendor_id: s.payee.id, bill_month: s.month };
  for (const who of ['ubview', 'nobody', 'ga45_clerk'] as GaupKey[]) expect(await batch(payload, key(), who), who).toMatchObject({ ok: false, status: 403, code: 'PERMISSION_DENIED' });
  const anon = await anonClient().rpc('ga_ws_pay_ub_create_batch', { p_payload: payload, p_key: key() });
  expect(anon.error || anon.data?.ok === false, JSON.stringify(anon)).toBeTruthy();
  expect(anon.data?.ok).not.toBe(true);
});

test('舊的單張建立（ga_ws_pay_ub_create）只帶入與請款單買受人相符的帳單；指定不同買受人的帳單 BILL_BUYER_MISMATCH', async () => {
  const s = await seed10();
  const r = await fn('clerk', 'ga_ws_pay_ub_create', { p_payload: { vendor_id: s.payee.id, bill_month: s.month, buyer_company_id: A.id }, p_key: key() });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.buyer_company_id).toBe(A.id);
  expect(await lines(r.data.id)).toHaveLength(8);
  const mixed = await fn('clerk', 'ga_ws_pay_ub_create', { p_payload: { vendor_id: s.payee.id, bill_month: s.month, bill_ids: [s.b.id, s.c.id] }, p_key: key() });
  expect(mixed).toMatchObject({ ok: false, status: 409, code: 'BILL_BUYER_MISMATCH' });
  expect(mixed.error).toContain('買受人不同');
  // 指定請款單買受人 B，只剩 B 的帳單可帶入
  const month2 = nextMonth();
  const s2 = await seed10(month2);
  const rb = await fn('clerk', 'ga_ws_pay_ub_create', { p_payload: { vendor_id: s2.payee.id, bill_month: month2, buyer_company_id: B.id }, p_key: key() });
  expect(rb.ok, JSON.stringify(rb)).toBe(true);
  expect((await lines(rb.data.id)).map((l) => l.bill_id)).toEqual([s2.b.id]);
});

test('修改草稿：換買受人＋換帳單成功；只換買受人但明細不符、或加入不同買受人的帳單 → BILL_BUYER_MISMATCH', async () => {
  const s = await seed10();
  const created = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: s.a.map((x) => x.id) });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  let q = created.data.requests[0];
  const upd = (p: Record<string, unknown>) => fn('clerk', 'ga_ws_pay_ub_update', { p_id: q.id, p_payload: p, p_expected_updated_at: q.updated_at });
  expect(await upd({ buyer_company_id: B.id })).toMatchObject({ ok: false, status: 409, code: 'BILL_BUYER_MISMATCH' });
  const add = await upd({ bill_ids: [...s.a.map((x) => x.id), s.b.id] });
  expect(add).toMatchObject({ ok: false, status: 409, code: 'BILL_BUYER_MISMATCH' });
  // 失敗不留痕：明細仍是 8 張、買受人仍是 A
  expect(await lines(q.id)).toHaveLength(8);
  expect((await db().from('ga_payment_requests').select('buyer_company_id').eq('id', q.id).single()).data?.buyer_company_id).toBe(A.id);
  const swap = await upd({ buyer_company_id: B.id, bill_ids: [s.b.id] });
  expect(swap.ok, JSON.stringify(swap)).toBe(true);
  expect(swap.data.buyer_company_id).toBe(B.id);
  expect((await lines(q.id)).map((l) => l.bill_id)).toEqual([s.b.id]);
  // 重新帶入不改買受人
  q = swap.data;
  const refresh = await upd({ refresh: true });
  expect(refresh.ok, JSON.stringify(refresh)).toBe(true);
});

test('直接寫入也擋：明細放不同買受人的帳單、直接改請款單買受人（service role）', async () => {
  const s = await seed10();
  const created = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [s.b.id] });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  const q = created.data.requests[0];
  const ins = await db().from('ga_payment_request_bill_lines').insert({
    pr_id: q.id, line_no: 9, bill_id: s.a[0].id, claim_total: 1000, store_id: s.a[0].store_id, location_name: s.a[0].location_name, expense_type: s.a[0].expense_type, billing_month: s.a[0].billing_month,
  });
  expect(ins.error?.message || '', JSON.stringify(ins)).toContain('BILL_BUYER_MISMATCH');
  const upd = await db().from('ga_payment_requests').update({ buyer_company_id: C.id }).eq('id', q.id);
  expect(upd.error?.message || '', JSON.stringify(upd)).toContain('BILL_BUYER_MISMATCH');
  // 沒有明細衝突時可以改（其他請款單：請款單內沒有帳單的草稿）
  expect((await db().from('ga_payment_requests').select('buyer_company_id').eq('id', q.id).single()).data?.buyer_company_id).toBe(B.id);
});

test('候選清單：每張帳單帶買受人、依買受人分組（groups）；編輯草稿時買受人不同的帳單灰字 BILL_BUYER_MISMATCH；沒有水電檢視只回 groups 張數與金額', async () => {
  const s = await seed10();
  const c = await withDefault(A.id, () => fn('clerk', 'ga_ws_pay_ub_candidates', { p_filters: { month: s.month, vendor_id: s.payee.id } }));
  expect(c.ok, JSON.stringify(c)).toBe(true);
  expect((c.data.bills as any[]).every((b) => b.eligible)).toBe(true);
  expect((c.data.bills as any[]).map((b) => b.buyer_company_id).sort()).toEqual([...Array(8).fill(A.id), B.id, C.id].sort());
  expect(c.data.bills.find((b: any) => b.id === s.b.id)).toMatchObject({ buyer_name: B.name, buyer_tax_id: B.tax_id });
  expect((c.data.groups as any[]).map((g) => [g.buyer_company_id, g.bill_count])).toEqual([[A.id, 8], [B.id, 1], [C.id, 1]]);
  expect((c.data.groups as any[])[0].is_default).toBe(true);
  // 只有請款檢視（沒有水電檢視）：帳單明細被遮蔽，但分組的張數與金額照回
  const masked = await fn('payview', 'ga_ws_pay_ub_candidates', { p_filters: { month: s.month, vendor_id: s.payee.id } });
  expect(masked.ok, JSON.stringify(masked)).toBe(true);
  expect(masked.data.bills_masked).toBe(true);
  expect(masked.data.bills).toBeUndefined();
  expect((masked.data.groups as any[]).map((g) => [g.buyer_company_id, g.bill_count])).toEqual([[A.id, 8], [B.id, 1], [C.id, 1]]);
  // 編輯 A 的草稿：B、C 的帳單不可請款（買受人不同）
  const created = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: s.a.map((x) => x.id) });
  const q = created.data.requests[0];
  const c2 = await fn('clerk', 'ga_ws_pay_ub_candidates', { p_filters: { month: s.month, vendor_id: s.payee.id, pr_id: q.id } });
  const off = (c2.data.bills as any[]).filter((b) => !b.eligible);
  expect(off.map((b) => b.id).sort()).toEqual([s.b.id, s.c.id].sort());
  expect(off.every((b) => b.code === 'BILL_BUYER_MISMATCH' && String(b.reason).includes('買受人不同'))).toBe(true);
});

test('草稿期間改帳單買受人：當下就被擋（要先把帳單移出請款單）；各張請款單獨立送出，自動標記只動各自的帳單；退回、作廢互不影響', async () => {
  const s = await seed10();
  const created = await batch({ vendor_id: s.payee.id, bill_month: s.month });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  const byBuyer = new Map<string, any>((created.data.requests as any[]).map((x) => [x.buyer_company_id as string, x]));
  for (const b of [...s.a, s.b, s.c]) await addBillAttachment(users.clerk.client, b.id, users.clerk.id);
  const act = (q: any, action: string, extra: Record<string, unknown> = {}) => fn('clerk', 'ga_ws_pay_request_action', { p_id: q.id, p_action: action, p_payload: extra, p_key: key(), p_expected_updated_at: q.updated_at });
  // 草稿期間把 C 那張帳單改成買受人 A：當下就被擋（帳單與請款單的買受人必須一致），並指出請款單號；帳單維持原買受人
  const cur = await fn('clerk', 'ga_ws_ub_get', { p_id: s.c.id });
  const changed = await fn('clerk', 'ga_ws_ub_save', { p_id: s.c.id, p_payload: { buyer_company_id: A.id }, p_expected_updated_at: cur.data.updated_at, p_confirm_paid_change: false });
  expect(changed).toMatchObject({ ok: false, status: 409, code: 'BILL_BUYER_MISMATCH' });
  expect(changed.error).toContain(byBuyer.get(C.id).pr_no);
  expect(changed.error).toContain('請先把它從請款單移出');
  expect((await bill(s.c.id)).buyer_company_id).toBe(C.id);
  // 改成同一個買受人（沒有實際變動）不受影響；C 請款單可以正常送出
  const cur2 = await fn('clerk', 'ga_ws_ub_get', { p_id: s.c.id });
  expect((await fn('clerk', 'ga_ws_ub_save', { p_id: s.c.id, p_payload: { buyer_company_id: C.id }, p_expected_updated_at: cur2.data.updated_at, p_confirm_paid_change: false })).ok).toBe(true);
  const fresh = async (q: any) => (await fn('clerk', 'ga_ws_pay_request_get', { p_id: q.id })).data;
  const sa = await act(await fresh(byBuyer.get(A.id)), 'submit');
  expect(sa.ok, JSON.stringify(sa)).toBe(true);
  // 送出後凍結買受人快照
  const aRow = (await db().from('ga_payment_requests').select('*').eq('id', byBuyer.get(A.id).id).single()).data as any;
  expect(aRow.status).toBe('PENDING_SIGN');
  expect(aRow.buyer_company_id).toBe(A.id);
  expect(aRow.buyer_title_snapshot).toBe(A.name);
  expect(aRow.buyer_tax_id_snapshot).toBe(A.tax_id);
  // 自動標記只動 A 的帳單
  for (const b of s.a) expect((await bill(b.id)).paid_at, 'A 帳單已標記已繳').not.toBeNull();
  expect((await bill(s.b.id)).paid_at).toBeNull();
  expect((await bill(s.c.id)).paid_at).toBeNull();
  // A 已送出：A 的帳單買受人鎖定（BILL_IN_REQUEST）；B 的草稿內仍可改
  const curA = await fn('clerk', 'ga_ws_ub_get', { p_id: s.a[0].id });
  expect(curA.data.locked).toContain('buyer_company_id');
  const lockA = await fn('clerk', 'ga_ws_ub_save', { p_id: s.a[0].id, p_payload: { buyer_company_id: B.id }, p_expected_updated_at: curA.data.updated_at, p_confirm_paid_change: true });
  expect(lockA).toMatchObject({ ok: false, status: 409, code: 'BILL_IN_REQUEST' });
  // B 送出後作廢，A、C 不受影響
  const sb = await act(await fresh(byBuyer.get(B.id)), 'submit');
  expect(sb.ok, JSON.stringify(sb)).toBe(true);
  expect((await bill(s.b.id)).paid_at).not.toBeNull();
  const vb = await act(await fresh(byBuyer.get(B.id)), 'void', { reason: '測試作廢' });
  expect(vb.ok, JSON.stringify(vb)).toBe(true);
  expect((await bill(s.b.id)).paid_at).toBeNull();
  for (const b of s.a) expect((await bill(b.id)).paid_at).not.toBeNull();
  expect((await db().from('ga_payment_requests').select('status').eq('id', byBuyer.get(A.id).id).single()).data?.status).toBe('PENDING_SIGN');
  expect((await db().from('ga_payment_requests').select('status').eq('id', byBuyer.get(C.id).id).single()).data?.status).toBe('DRAFT');
  // 作廢後 B 的帳單釋放，可以重新建立請款單
  const again = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [s.b.id] });
  expect(again.ok, JSON.stringify(again)).toBe(true);
});

test('買受人被停用：已經選了這家公司的帳單仍可請款建立草稿，送出時被擋（請重新選擇抬頭）', async () => {
  const s = await seed10();
  const D = await seedBuyer('D');
  const extra = await mk(s.payee.id, s.month, D.id, { amount: 300 });
  await db().from('ga_buyer_companies').update({ is_active: false }).eq('id', D.id);
  const r = await batch({ vendor_id: s.payee.id, bill_month: s.month, bill_ids: [extra.id] });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.data.requests[0].buyer_company_id).toBe(D.id);
  await addBillAttachment(users.clerk.client, extra.id, users.clerk.id);
  const q = r.data.requests[0];
  const sub = await fn('clerk', 'ga_ws_pay_request_action', { p_id: q.id, p_action: 'submit', p_payload: {}, p_key: key(), p_expected_updated_at: q.updated_at });
  expect(sub.ok).toBe(false);
  expect(sub.code).toBe('BUYER_NOT_FOUND');
});
