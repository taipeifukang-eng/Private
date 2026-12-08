import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, stores } from '../support/m7m8-fixtures';
import { clientForCredentials, uniqueTaxId } from '../support/m7m8-po-fixtures';
import { runDevSql } from '../support/gaubbuyer-fixtures';

// 總務第一期 D 組（補丁 122）：搬遷填新統編 → 統編歷史與買受人對照同步；補建沿革／補登舊統編；已閉店門市登錄水電帳單（統編須在歷史內、歇業提醒與「我已評估」、
// 暫時無法查核不擋）；使用中門市行為不變；水電報表仍出現閉店門市。資料庫層（以注入的 tax_check 取代政府站回應，測試不連真實政府站）。
// 自建一間測試門市（代碼 ZGP1D…）、三個測試帳號（gap1d-test-*@example.test，使用 DEV 既有的真實角色），資料只用本檔自己的標記清除（不呼叫全域清除函式，避免誤刪同時在跑的其他測試資料）。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);
type GaupKey = 'clerk' | 'ubview' | 'nobody';
type GaupUser = { id: string; client: any };
const ROLE_OF: Record<GaupKey, string | null> = { clerk: 'vue_workspace_gaup_clerk', ubview: 'vue_workspace_ga6_util_view', nobody: null };
let users: Record<string, GaupUser> = {};
const companyIds: string[] = [];
let st: Awaited<ReturnType<typeof stores>>;
let storeId = '';
const tag = crypto.randomBytes(3).toString('hex');
const code = `ZGP1D${tag}`.toUpperCase();
const db = () => adminDb();
const fn = (who: GaupKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
const requests: string[] = [];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

async function storeRow() {
  const r = await db().rpc('workspace_store_catalog', { p_inactive: true, p_id: storeId });
  expect(r.error).toBeNull();
  return (r.data as any[])[0];
}
/** 呼叫 workspace_store_mutate；回 { ok, data, message }。 */
async function mut(op: string, data: Record<string, unknown>, expected: string | null | 'store' = 'store') {
  const requestId = crypto.randomUUID();
  requests.push(requestId);
  const exp = expected === 'store' ? (await storeRow()).version : expected;
  const r = await db().rpc('workspace_store_mutate', { p_actor: users.clerk.id, p_request: requestId, p_operation: op, p_data: data, p_expected: exp });
  return { ok: !r.error, data: r.data, message: r.error?.message ?? '' };
}
const taxRows = async () => ((await db().from('ga_store_tax_ids').select('*').eq('store_id', storeId)).data || []) as any[];
const mapRow = async () => (await db().from('ga_buyer_company_stores').select('buyer_company_id').eq('store_id', storeId).maybeSingle()).data as any;
const storeEvents = async () => ((await db().from('ga_buyer_company_store_events').select('*').eq('store_id', storeId).order('created_at')).data || []) as any[];
const relocate = async (over: Record<string, unknown>) => {
  const s = await storeRow();
  return mut('relocate', { id: storeId, relocation_date: today, new_store_code: s.store_code, new_store_name: s.store_name, new_short_name: s.short_name, new_hr_store_code: s.hr_store_code, new_manager_name: s.manager_name, note: 'GAP1D', ...over });
};

let seq = 0;
let monthSeq = 0;
const nextMonth = () => { const i = monthSeq; monthSeq += 1; return `${2037 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`; };
const bill = (over: Record<string, unknown> = {}) => {
  const m = nextMonth();
  return { store_id: storeId, expense_type: 'WATER', billing_month: m, provider_name: `QA-GAUP-GP1D-${tag}`, service_period_start: `${m}-01`, service_period_end: `${m}-28`, service_identifier: `QA-GAUP-GP1D-${tag}-${String((seq += 1)).padStart(3, '0')}`, amount: 123, ...over };
};
const save = (who: GaupKey, p: Record<string, unknown>, id: string | null = null, expected: string | null = null) =>
  fn(who, 'ga_ws_ub_save', { p_id: id, p_payload: p, p_expected_updated_at: expected, p_confirm_paid_change: false });
const billCount = async () => (await db().from('ga_utility_bills').select('id', { count: 'exact', head: true }).eq('store_id', storeId)).count ?? 0;
const dbBill = async (id: string) => (await db().from('ga_utility_bills').select('*').eq('id', id).maybeSingle()).data as any;

let T1 = '';
let T2 = '';
let T3 = '';
let T0 = '';
type Company = { id: string; name: string; tax_id: string };
let companyB: Company;
let companyOutside: Company;
// 公司名稱用 QA-GAP1D- 標記（不要用 QA-GAIB1-：其他測試的全域清除會刪掉那個標記的公司，連帶清掉門市對應）。
async function seedCompany(suffix: string, tax: string): Promise<Company> {
  const r = await db().from('ga_buyer_companies').insert({ name: `QA-GAP1D-${tag}-${suffix}`, tax_id: tax, is_active: true, is_default: false, sort_order: 900 }).select('id,name,tax_id').single();
  if (r.error) throw new Error(`建立測試公司失敗：${r.error.message}`);
  return r.data as Company;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  st = await stores();
  for (const key of Object.keys(ROLE_OF) as GaupKey[]) {
    const email = `gap1d-test-${key}-${tag}@example.test`;
    const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
    const created = await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `GAP1D ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    await db().from('profiles').update({ role: 'member', job_title: '測試', department: null }).eq('id', uid);
    const code = ROLE_OF[key];
    if (code) {
      const role = (await db().from('roles').select('id').eq('code', code).maybeSingle()).data as { id: string } | null;
      if (!role) throw new Error(`DEV 沒有角色 ${code}`);
      const ur = await db().from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true });
      if (ur.error) throw new Error(`指派角色 ${key} 失敗：${ur.error.message}`);
    }
    users[key] = { id: uid, client: await clientForCredentials(email, password) };
  }
  [T1, T2, T3, T0] = [uniqueTaxId(), uniqueTaxId(), uniqueTaxId(), uniqueTaxId()];
  companyB = await seedCompany('B', T2);
  companyOutside = await seedCompany('OUT', uniqueTaxId());
  companyIds.push(companyB.id, companyOutside.id);
  const created = await mut('create', { store_code: code, store_name: `QA-GAP1D-${tag}`, is_franchise: false, short_name: 'GP1D', hr_store_code: null, manager_name: null, address: null, phone: null, gps_latitude: null, gps_longitude: null }, null);
  expect(created.ok, created.message).toBe(true);
  storeId = created.data.id;
});
test.afterAll(async () => {
  test.setTimeout(300_000);
  // 只清本檔建立的資料：帳單（供應商標記帶本檔 tag）→ 對照事件與公司事件（不可改刪的表，單一交易內暫停觸發器）→ 公司 → 門市 → 請款識別 → 帳號。
  const ids = (await db().from('ga_buyer_companies').select('id').in('tax_id', [T1, T2].filter(Boolean))).data?.map((x: any) => x.id as string) ?? [];
  const all = Array.from(new Set([...companyIds, ...ids])).filter(Boolean);
  const list = all.map((x) => `'${x}'`).join(',') || "'00000000-0000-0000-0000-000000000000'";
  const reqs = requests.map((x) => `'${x}'`).join(',') || "'00000000-0000-0000-0000-000000000000'";
  const sid = storeId || '00000000-0000-0000-0000-000000000000';
  runDevSql(`BEGIN;
DELETE FROM public.ga_utility_bills WHERE provider_name LIKE 'QA-GAUP-GP1D-${tag}%';
ALTER TABLE public.ga_buyer_company_store_events DISABLE TRIGGER trg_ga_bc_store_events_immutable;
DELETE FROM public.ga_buyer_company_store_events WHERE store_id = '${sid}' OR from_company_id IN (${list}) OR to_company_id IN (${list});
ALTER TABLE public.ga_buyer_company_store_events ENABLE TRIGGER trg_ga_bc_store_events_immutable;
ALTER TABLE public.ga_buyer_company_events DISABLE TRIGGER trg_ga_buyer_company_events_immutable;
DELETE FROM public.ga_buyer_company_events WHERE company_id IN (${list});
ALTER TABLE public.ga_buyer_company_events ENABLE TRIGGER trg_ga_buyer_company_events_immutable;
DELETE FROM public.stores WHERE id = '${sid}';
DELETE FROM public.ga_buyer_companies WHERE id IN (${list});
DELETE FROM public.workspace_store_requests WHERE request_id IN (${reqs});
COMMIT;`);
  for (const u of Object.values(users)) {
    await db().from('user_roles').delete().eq('user_id', u.id);
    await db().auth.admin.deleteUser(u.id);
  }
  const left = await db().from('ga_utility_bills').select('id', { count: 'exact', head: true }).like('provider_name', `QA-GAUP-GP1D-${tag}%`);
  expect(left.count ?? 0).toBe(0);
  expect((await db().from('stores').select('id', { count: 'exact', head: true }).eq('store_code', code)).count ?? 0).toBe(0);
});

test('搬遷填新統編：新統編沒有對應公司時要新公司名稱；有填就同交易建公司、更新統編歷史與買受人對照、寫對照事件與搬遷紀錄', async () => {
  const noName = await relocate({ new_tax_id: T1 });
  expect(noName.ok).toBe(false);
  expect(noName.message).toContain('COMPANY_NAME_REQUIRED');
  expect(await taxRows()).toHaveLength(0);
  expect(await mapRow()).toBeNull();

  const name = `QA-GAP1D-${tag}-NEW`;
  const r = await relocate({ new_tax_id: T1, new_company_name: name });
  expect(r.ok, r.message).toBe(true);
  const cq = await db().from('ga_buyer_companies').select('*').eq('tax_id', T1).eq('is_active', true).maybeSingle();
  expect(cq.error, JSON.stringify(cq.error) + JSON.stringify(r.data) + T1).toBeNull();
  const company = cq.data as any;
  expect(company?.name).toBe(name);
  expect(company.is_default).toBe(false);
  expect((await mapRow()).buyer_company_id).toBe(company.id);
  const rows = await taxRows();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ tax_id: T1, source: 'RELOCATION', effective_to: null, buyer_company_id: company.id, effective_from: today });
  const ev = await storeEvents();
  expect(ev.map((e) => e.event_type)).toEqual(['set']);
  expect(ev[0]).toMatchObject({ from_company_id: null, to_company_id: company.id });
  expect(ev[0].payload).toMatchObject({ reason: 'relocation', tax_id: T1 });
  const hist = (await db().from('store_relocation_history').select('*').eq('store_id', storeId)).data as any[];
  expect(hist).toHaveLength(1);
  expect(hist[0]).toMatchObject({ new_tax_id: T1, old_tax_id: null });
});

test('再搬遷填另一個已有公司的統編：舊統編區間結束、新統編使用中、對照改成該公司（move 事件）；沒變更與檢查碼錯誤被擋；沒填新統編不動對照', async () => {
  const r = await relocate({ new_tax_id: T2, new_store_name: `QA-GAP1D-${tag}-改` });
  expect(r.ok, r.message).toBe(true);
  const rows = await taxRows();
  const t1 = rows.find((x) => x.tax_id === T1);
  const t2 = rows.find((x) => x.tax_id === T2);
  expect(t1.effective_to).toBe(today);
  expect(t2).toMatchObject({ effective_to: null, buyer_company_id: companyB.id, source: 'RELOCATION' });
  expect((await mapRow()).buyer_company_id).toBe(companyB.id);
  expect((await storeEvents()).map((e) => e.event_type)).toEqual(['set', 'move']);
  expect((await db().from('ga_buyer_companies').select('id', { count: 'exact', head: true }).eq('tax_id', T2)).count).toBe(1); // 沿用既有公司，沒有多建
  const hist = ((await db().from('store_relocation_history').select('*').eq('store_id', storeId).order('created_at')).data as any[]).pop();
  expect(hist).toMatchObject({ old_tax_id: T1, new_tax_id: T2 });

  const same = await relocate({ new_tax_id: T2 });
  expect(same.ok).toBe(false);
  expect(same.message).toContain('WORKSPACE_NO_CHANGE');
  const bad = await relocate({ new_tax_id: '12345678', new_store_name: `QA-GAP1D-${tag}-壞` });
  expect(bad.ok).toBe(false);
  expect(bad.message).toContain('TAX_CHECKSUM_INVALID');
  const fmt = await relocate({ new_tax_id: '1234', new_store_name: `QA-GAP1D-${tag}-壞` });
  expect(fmt.message).toContain('TAX_ID_FORMAT');

  const mapBefore = await mapRow();
  const rowsBefore = (await taxRows()).length;
  const rename = await relocate({ new_store_name: `QA-GAP1D-${tag}-三` });
  expect(rename.ok, rename.message).toBe(true);
  expect(await mapRow()).toEqual(mapBefore);
  expect(await taxRows()).toHaveLength(rowsBefore);
  const last = ((await db().from('store_relocation_history').select('*').eq('store_id', storeId).order('created_at')).data as any[]).pop();
  expect(last.new_tax_id).toBeNull();
});

test('補建沿革只補歷史統編（不改門市主檔與對照）；補登舊統編：重複、使用中重複被擋；只能刪手動補登的', async () => {
  const before = await storeRow();
  const mapBefore = await mapRow();
  const h = await mut('history-add', { id: storeId, relocation_date: '2020-01-01', old_store_code: 'OLD1', old_store_name: '舊名', new_store_code: before.store_code, new_store_name: before.store_name, old_tax_id: T0, new_tax_id: null, note: '補建' });
  expect(h.ok, h.message).toBe(true);
  const t0 = (await taxRows()).find((x) => x.tax_id === T0);
  expect(t0).toMatchObject({ effective_to: '2020-01-01', source: 'RELOCATION' });
  const after = await storeRow();
  expect({ code: after.store_code, name: after.store_name }).toEqual({ code: before.store_code, name: before.store_name });
  expect(await mapRow()).toEqual(mapBefore);
  expect((await taxRows()).filter((x) => x.effective_to === null)).toHaveLength(1);

  const add = await mut('tax-add', { id: storeId, tax_id: T3, effective_from: '2019-01-01', effective_to: '2019-12-31', note: '手動補登' });
  expect(add.ok, add.message).toBe(true);
  const dup = await mut('tax-add', { id: storeId, tax_id: T3, effective_from: null, effective_to: '2019-12-31', note: null });
  expect(dup.message).toContain('TAX_ID_DUPLICATE');
  const cur = await mut('tax-add', { id: storeId, tax_id: companyOutside.tax_id, effective_from: null, effective_to: null, note: null });
  expect(cur.message).toContain('TAX_CURRENT_EXISTS');
  const range = await mut('tax-add', { id: storeId, tax_id: companyOutside.tax_id, effective_from: '2020-02-01', effective_to: '2020-01-01', note: null });
  expect(range.message).toContain('TAX_RANGE');
  const badTax = await mut('tax-add', { id: storeId, tax_id: '12345678', effective_to: '2019-12-31' });
  expect(badTax.message).toContain('TAX_CHECKSUM_INVALID');

  const rows = await taxRows();
  const manual = rows.find((x) => x.tax_id === T3);
  const t1 = rows.find((x) => x.tax_id === T1);
  const delBad = await mut('tax-delete', { id: storeId, tax_row_id: t1.id }, crypto.createHash('md5').update('x').digest('hex'));
  expect(delBad.ok).toBe(false);
  const lister = await db().rpc('workspace_store_tax_ids', { p_id: storeId });
  // 使用中的區間（買受人對照產生）不能刪；已結束的補建沿革區間（RELOCATION）可以刪。
  const curRow = rows.find((x) => x.effective_to === null);
  const vCur = (lister.data as any[]).find((x) => x.id === curRow.id).version;
  const notManual = await mut('tax-delete', { id: storeId, tax_row_id: curRow.id }, vCur);
  expect(notManual.message).toContain('TAX_ROW_NOT_MANUAL');
  const vm = (lister.data as any[]).find((x) => x.id === manual.id).version;
  const del = await mut('tax-delete', { id: storeId, tax_row_id: manual.id }, vm);
  expect(del.ok, del.message).toBe(true);
  expect((await taxRows()).some((x) => x.tax_id === T3)).toBe(false);
  // 補建沿革補上的歷史區間填錯時可以刪（RELOCATION 且已有結束日）。
  const h2 = await mut('history-add', { id: storeId, relocation_date: '2018-01-01', old_store_code: 'OLD2', old_store_name: '更舊', new_store_code: before.store_code, new_store_name: before.store_name, old_tax_id: T3, new_tax_id: null, note: '補建2' });
  expect(h2.ok, h2.message).toBe(true);
  const rel = (await taxRows()).find((x) => x.tax_id === T3);
  expect(rel).toMatchObject({ source: 'RELOCATION', effective_to: '2018-01-01' });
  const vRel = ((await db().rpc('workspace_store_tax_ids', { p_id: storeId })).data as any[]).find((x) => x.id === rel.id).version;
  const delRel = await mut('tax-delete', { id: storeId, tax_row_id: rel.id }, vRel);
  expect(delRel.ok, delRel.message).toBe(true);
  expect((await taxRows()).some((x) => x.tax_id === T3)).toBe(false);
});

test('買受人對照有任何異動，統編歷史自動同步（觸發器）：清除對照→結束使用中；重新對照→重新開啟', async () => {
  const cur = (await taxRows()).find((x) => x.effective_to === null);
  expect(cur.tax_id).toBe(T2);
  expect((await db().from('ga_buyer_company_stores').delete().eq('store_id', storeId)).error).toBeNull();
  const afterDel = await taxRows();
  expect(afterDel.find((x) => x.tax_id === T2)!.effective_to, JSON.stringify({ afterDel, map: await mapRow(), companyB: companyB.id })).toBe(today);
  expect((await db().from('ga_buyer_company_stores').insert({ store_id: storeId, buyer_company_id: companyB.id })).error).toBeNull();
  expect((await taxRows()).find((x) => x.tax_id === T2)!.effective_to).toBeNull();
});

test('查看統編歷史：水電檢視可看（含統編對應的啟用中公司）；沒權限 403；補登舊統編沒有組織權限 403；登入者直接讀表受政策限制、不能直接寫', async () => {
  const h = await fn('ubview', 'ga_ws_store_tax_history', { p_store_id: storeId });
  expect(h.ok, JSON.stringify(h)).toBe(true);
  expect(h.data.store).toMatchObject({ id: storeId, is_active: true });
  expect(h.data.rows.map((r: any) => r.tax_id).sort()).toEqual([T0, T1, T2].sort());
  expect(h.data.rows.find((r: any) => r.is_current).tax_id).toBe(T2);
  const names = h.data.companies.map((c: any) => c.tax_id);
  expect(names).toContain(T2);
  expect(names).toContain(T1);
  expect(names).not.toContain(T0); // 沒有對應的啟用中公司
  expect(await fn('nobody', 'ga_ws_store_tax_history', { p_store_id: storeId })).toMatchObject({ ok: false, status: 403 });
  expect(await fn('ubview', 'ga_ws_store_tax_add', { p_store_id: storeId, p_payload: { tax_id: T3, effective_to: '2019-12-31' } })).toMatchObject({ ok: false, status: 403 });
  expect(await fn('clerk', 'ga_ws_store_tax_add', { p_store_id: storeId, p_payload: { tax_id: T3, effective_to: '2019-12-31' } })).toMatchObject({ ok: false, status: 403 });
  const read = await users.ubview.client.from('ga_store_tax_ids').select('tax_id').eq('store_id', storeId);
  expect((read.data || []).length).toBe(3);
  const none = await users.nobody.client.from('ga_store_tax_ids').select('tax_id').eq('store_id', storeId);
  expect((none.data || []).length).toBe(0);
  const w = await users.clerk.client.from('ga_store_tax_ids').insert({ store_id: storeId, tax_id: T3, source: 'MANUAL' });
  expect(w.error).not.toBeNull();
});

test('已閉店門市：門市清單含閉店門市；統編不在歷史被擋；歷史內的統編先要求查核（不寫入）；歇業沒勾評估被擋、勾了才存並記錄人員與時間', async () => {
  expect((await db().from('stores').update({ is_active: false }).eq('id', storeId)).error).toBeNull();
  const list = await fn('clerk', 'ga_ws_ub_stores', {});
  const mine = list.data.find((s: any) => s.id === storeId);
  expect(mine).toMatchObject({ is_active: false });
  expect(list.data.find((s: any) => s.id === st.VW001.id).is_active).toBe(true);

  const outside = await save('clerk', bill({ buyer_company_id: companyOutside.id }));
  expect(outside).toMatchObject({ ok: false, status: 409, code: 'TAX_ID_NOT_STORE_HISTORY' });
  expect(outside.error).toBe('這個統一編號不是這間門市用過的，請改選，或先到門市沿革補登');
  expect(await billCount()).toBe(0);
  const noBuyer = await save('clerk', bill());
  expect(['TAX_ID_NOT_STORE_HISTORY', 'TAX_CHECK_NEEDED']).toContain(noBuyer.code); // 沒帶買受人：依解析結果（預設公司不在歷史內就擋）

  const need = await save('clerk', bill({ buyer_company_id: companyB.id }));
  expect(need).toMatchObject({ ok: false, status: 409, code: 'TAX_CHECK_NEEDED', tax_id: T2 });
  expect(await billCount()).toBe(0);

  const dissolved = { status: 'DISSOLVED', summary: '官方登記已「解散」：測試公司', lookup: { status: 'DISSOLVED', ban: T2, name: '測試公司', status_desc: '解散', source: 'GCIS', address: null, hq_tax_id: null, hq_name: null } };
  const noAck = await save('clerk', bill({ buyer_company_id: companyB.id, tax_check: dissolved }));
  expect(noAck).toMatchObject({ ok: false, status: 409, code: 'TAX_ID_DISSOLVED', error: '此統一編號已經歇業，請評估是否使用', tax_id: T2 });
  expect(noAck.lookup.status).toBe('DISSOLVED');
  expect(await billCount()).toBe(0);

  const ok = await save('clerk', bill({ buyer_company_id: companyB.id, tax_check: dissolved, dissolved_ack: true }));
  expect(ok.ok, JSON.stringify(ok)).toBe(true);
  const row = await dbBill(ok.data.id);
  expect(row).toMatchObject({ dissolved_check_status: 'DISSOLVED', dissolved_ack_by: users.clerk.id, dissolved_ack_tax_id: T2, buyer_company_id: companyB.id, store_id: storeId });
  expect(row.dissolved_ack_at).toBeTruthy();
  expect(row.dissolved_check_summary).toContain('解散');
  const got = await fn('clerk', 'ga_ws_ub_get', { p_id: ok.data.id });
  expect(got.data).toMatchObject({ dissolved_check_status: 'DISSOLVED', dissolved_ack_tax_id: T2 });
  expect(got.data.dissolved_ack_by_name).toBeTruthy();
  expect(got.data.store.is_active).toBe(false);

  // 原本就存在的閉店帳單改其他欄位：不重查、評估紀錄保留
  const edit = await save('clerk', { notes: '改備註' }, ok.data.id, ok.data.updated_at);
  expect(edit.ok, JSON.stringify(edit)).toBe(true);
  expect(await dbBill(ok.data.id)).toMatchObject({ dissolved_ack_by: users.clerk.id, dissolved_check_status: 'DISSOLVED' });
});

test('已閉店門市：營業中直接存；暫時無法查核與查無資料只提醒不擋（不需評估）；過去用過的統編（已結束區間）也允許；水電報表仍出現閉店門市', async () => {
  const active = await save('clerk', bill({ buyer_company_id: companyB.id, tax_check: { status: 'ACTIVE', summary: '✓ 測試公司', lookup: null } }));
  expect(active.ok, JSON.stringify(active)).toBe(true);
  expect(await dbBill(active.data.id)).toMatchObject({ dissolved_check_status: 'ACTIVE', dissolved_ack_by: null, dissolved_ack_at: null });
  expect(active.warnings.some((w: any) => String(w.code).startsWith('TAX_CHECK'))).toBe(false);

  const unknown = await save('clerk', bill({ buyer_company_id: companyB.id, tax_check: { status: 'UNKNOWN', summary: '暫時無法查核', lookup: null } }));
  expect(unknown.ok, JSON.stringify(unknown)).toBe(true);
  expect(unknown.warnings.map((w: any) => w.code)).toContain('TAX_CHECK_UNAVAILABLE');
  expect(await dbBill(unknown.data.id)).toMatchObject({ dissolved_check_status: 'UNKNOWN', dissolved_ack_by: null });

  const nf = await save('clerk', bill({ buyer_company_id: companyB.id, tax_check: { status: 'NOT_FOUND', summary: '查無', lookup: null } }));
  expect(nf.ok, JSON.stringify(nf)).toBe(true);
  expect(nf.warnings.map((w: any) => w.code)).toContain('TAX_CHECK_NOT_FOUND');

  // T1 是這間門市過去用過的統編（區間已結束），對應公司仍啟用 → 允許
  const t1Company = (await db().from('ga_buyer_companies').select('id').eq('tax_id', T1).eq('is_active', true).maybeSingle()).data as any;
  const past = await save('clerk', bill({ buyer_company_id: t1Company.id, tax_check: { status: 'ACTIVE', summary: 'ok', lookup: null } }));
  expect(past.ok, JSON.stringify(past)).toBe(true);
  expect(await dbBill(past.data.id)).toMatchObject({ dissolved_ack_tax_id: null });

  // 換買受人（改成不在歷史的公司）→ 擋；換成歷史內的另一家 → 要重新查核
  const swapBad = await save('clerk', { buyer_company_id: companyOutside.id }, active.data.id, active.data.updated_at);
  expect(swapBad).toMatchObject({ ok: false, code: 'TAX_ID_NOT_STORE_HISTORY' });
  const swap = await save('clerk', { buyer_company_id: t1Company.id }, active.data.id, active.data.updated_at);
  expect(swap).toMatchObject({ ok: false, code: 'TAX_CHECK_NEEDED', tax_id: T1 });

  // 水電報表與年度矩陣：有帳單的閉店門市仍出現
  const matrix = await fn('clerk', 'ga_ws_ub_year_matrix', { p_year: 2037 });
  expect(matrix.ok, JSON.stringify(matrix)).toBe(true);
  expect(matrix.data.rows.some((r: any) => r.store_id === storeId)).toBe(true);
  const matrixEx = await fn('clerk', 'ga_ws_ub_year_matrix_ex', { p_year: 2037, p_buyer: null, p_exclude_franchise: false });
  expect(matrixEx.data.rows.some((r: any) => r.store_id === storeId)).toBe(true);
  const report = await fn('clerk', 'ga_ws_ub_report', { p_mode: 'year', p_year: 2037, p_period: null });
  expect(report.ok, JSON.stringify(report)).toBe(true);
  expect(JSON.stringify(report.data)).toContain(code);
});

test('使用中門市與其他據點完全不變：不需要統編歷史、不查核、不寫評估欄位；閉店門市重新營業後換回使用中也恢復', async () => {
  const live = await save('clerk', { ...bill({ store_id: st.VW001.id }) });
  expect(live.ok, JSON.stringify(live)).toBe(true);
  expect(await dbBill(live.data.id)).toMatchObject({ dissolved_check_status: null, dissolved_ack_by: null });
  const other = await save('clerk', { ...bill({ store_id: null, location_name: 'QA-GAUP-GP1D 其他據點' }) });
  expect(other.ok, JSON.stringify(other)).toBe(true);
  expect(await dbBill(other.data.id)).toMatchObject({ dissolved_check_status: null });
  // 已評估歇業的閉店帳單改到使用中門市：評估欄位清掉
  const closedBill = ((await db().from('ga_utility_bills').select('*').eq('store_id', storeId).eq('dissolved_check_status', 'DISSOLVED')).data as any[])[0];
  const moved = await save('clerk', { store_id: st.VW001.id }, closedBill.id, closedBill.updated_at);
  expect(moved.ok, JSON.stringify(moved)).toBe(true);
  expect(await dbBill(closedBill.id)).toMatchObject({ dissolved_check_status: null, dissolved_ack_by: null, dissolved_ack_tax_id: null });
  // 重新營業：使用中門市不再要求歷史
  expect((await db().from('stores').update({ is_active: true }).eq('id', storeId)).error).toBeNull();
  const reopened = await save('clerk', bill({ buyer_company_id: companyOutside.id }));
  expect(reopened.ok, JSON.stringify(reopened)).toBe(true);
  expect(await dbBill(reopened.data.id)).toMatchObject({ dissolved_check_status: null });
});
