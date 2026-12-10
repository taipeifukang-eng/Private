import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, setAutoUsageUnit, stores } from '../support/m7m8-fixtures';
import { seedGa45Vendor } from '../support/m7m8-ga45-fixtures';
import { addBillAttachment, pastMonth, softDeleteAttachment, todayIso } from '../support/g46-fixtures';
import { runIdOrThrow } from '../support/m5-fixtures';
import { anyDepartmentId, removeTmpDepartment, categoryId, cleanupGap1c, mkGap1cBill, seedGap1cPayee, setupGap1cUsers, withDims, type Gap1cKey, type Gap1cUser } from '../support/gap1c-fixtures';

// 第一期 C 組 整合測試（資料庫層，連 DEV）：請款六狀態（不可跳步、事件、原因）、水電帳單在進入待送簽時標已繳、退回補件／作廢只釋放自動標記者、
// 額度占用（退回補件仍占、作廢釋放）、使用單位與費用類別（水電自動帶、採購手選、送簽必填、鎖定單補填只能填空白）、費用類別管理 RPC、清單篩選、自動付款只處理已送財會。
// 權限語意照正式區 has_permission：帳號全部掛 DEV 真實角色（不建立臨時角色），email 前綴 gap1c-test-，只清自己的帳號；資料用 QA-GAUP-／QA-GA45- 標記（沿用既有清除函式）。
// 同時在跑的其他測試套件會用預設標記（QA-GAUP-%、QA-GA45-%）全域清除測試資料，偶爾會把本測試進行到一半的資料一起刪掉；整組序列重跑可避開（失敗原因若是別的才會連續失敗）。
test.describe.configure({ mode: 'serial', retries: 1 });
setAutoUsageUnit(false); // 本檔要測「沒選使用單位被擋」，不要自動補
test.setTimeout(240_000);

const KEYS: Gap1cKey[] = ['clerk', 'accountant', 'ga45_clerk', 'viewer'];
let users: Record<string, Gap1cUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
const db = () => adminDb();
const key = () => crypto.randomUUID();
const fn = (who: Gap1cKey, name: string, args: Record<string, unknown>) => callFn(users[who].client, name, args);
const okData = (r: any) => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
};
function expectErr(r: any, status: number, code?: string, part?: string) {
  expect(r.ok, JSON.stringify(r)).toBe(false);
  expect(r.status, JSON.stringify(r)).toBe(status);
  if (code) expect(r.code, JSON.stringify(r)).toBe(code);
  if (part) expect(r.error as string).toContain(part);
  expect(r.error as string).not.toMatch(/ERROR|SQLSTATE|violates|constraint/i);
}
const act = (who: Gap1cKey, pr: any, action: string, payload: Record<string, unknown> = {}, expected: string | null = pr.updated_at) =>
  fn(who, 'ga_ws_pay_request_action', { p_id: pr.id, p_action: action, p_payload: payload, p_key: key(), p_expected_updated_at: expected });
const fresh = async (who: Gap1cKey, id: string) => okData(await fn(who, 'ga_ws_pay_request_get', { p_id: id }));
const dbPr = async (id: string) => (await db().from('ga_payment_requests').select('*').eq('id', id).single()).data as any;
const dbBill = async (id: string) => (await db().from('ga_utility_bills').select('*').eq('id', id).single()).data as any;
const dbBillLines = async (prId: string) => ((await db().from('ga_payment_request_bill_lines').select('*').eq('pr_id', prId).order('line_no')).data || []) as any[];
const events = async (id: string) => ((await db().from('ga_payment_request_events').select('*').eq('pr_id', id).order('created_at').order('id')).data || []) as any[];
const month = (n: number) => `2038-${String(n).padStart(2, '0')}`;
const payArgs = { pay_method: 'TRANSFER' };

async function mkUbRequest(payee: any, m: string, amounts: number[], auto = true) {
  const bills = [] as any[];
  for (const a of amounts) {
    const b = await mkGap1cBill(users.clerk.client, { payee_vendor_id: payee.id, billing_month: `${m}-01`, amount: a });
    await addBillAttachment(users.clerk.client, b.id, users.clerk.id);
    bills.push(b);
  }
  const pr = okData(await fn('clerk', 'ga_ws_pay_ub_create', { p_payload: { vendor_id: payee.id, bill_month: m, auto_mark_paid: auto }, p_key: key() }));
  return { bills, pr };
}

// 採購情境（一張進貨單、整張可請款：未稅 1000、稅 50、含稅 1050）
let seq = 0;
const itemId = (po: any, line: number) => po.items.find((i: any) => i.line_no === line).id as string;
async function purchaseScene() {
  const vendor = await seedGa45Vendor(`P1C${(seq += 1)}`);
  const c = okData(await fn('ga45_clerk', 'ga_ws_po_create', { p_header: { notes: m7Name(`P1C-${seq}`), vendor_id: vendor.id }, p_items: [{ item_name: 'QA-GA45 P1C 品項', unit: '個', quantity: 10, unit_price: 100 }], p_create_key: key() }));
  const po = okData(await fn('ga45_clerk', 'ga_ws_po_action', { p_id: c.id, p_action: 'place_order', p_expected_updated_at: c.updated_at, p_note: null }));
  const receipt = okData(await fn('ga45_clerk', 'ga_ws_po_receive', { p_po_id: po.id, p_header: {}, p_lines: [{ po_item_id: itemId(po, 1), delivered_qty: 10 }], p_key: key() }));
  return { vendor, po, receipt };
}
const createPurchase = async (vendor: any, lines: any[], withUnit = true) =>
  fn('ga45_clerk', 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: withUnit ? await withDims(lines) : lines }, p_key: key() });

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  st = await stores();
  const made = await setupGap1cUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
});
test.afterAll(async () => {
  // 只清自己這一輪的資料：水電用 GAP1C- 標記（ga_dev_cleanup_gap1c）；採購用本輪 runId 的 QA-GA45- 標記。全域清除會連同時在跑的其他測試資料一起刪掉。
  const run = runIdOrThrow();
  expect(await cleanupGap1c(), '清除水電測試資料').toEqual([]);
  await removeTmpDepartment();
  const r = await db().rpc('ga_dev_cleanup_m7m8_b45', { p_vendor_marker: `QA-GA45-${run}-%` });
  expect(r.error, `ga_dev_cleanup_m7m8_b45：${r.error?.message}`).toBeNull();
  const paths = ((r.data as any)?.storage_paths as string[]) || [];
  if (paths.length) await db().storage.from('general-affairs-attachments').remove(paths);
  await cleanupM7M8(); // 採購單、進貨單（best effort；其他測試遺留的資料不在本測試的責任範圍）
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

// ================================================================== 六狀態主劇本
test('主劇本：草稿→送簽（帳單標已繳）→送財會→退回補件（帳單釋放、原因必填）→補完送回待送簽（重新標記）→送財會→標已付款；事件記誰、何時、原因', async () => {
  const payee = await seedGap1cPayee('MAIN');
  const { bills, pr } = await mkUbRequest(payee, month(1), [100, 200]);
  expect(pr.status).toBe('DRAFT');
  for (const b of bills) expect((await dbBill(b.id)).paid_at).toBeNull();
  // 送簽
  const sub = okData(await act('clerk', pr, 'submit'));
  expect(sub.status).toBe('PENDING_SIGN');
  expect(sub.pending_sign_at).toBeTruthy();
  for (const b of bills) expect((await dbBill(b.id)).paid_by_pr_id).toBe(pr.id);
  // 送財會（會計沒有水電管理權限也能推進）
  const fin = okData(await act('accountant', sub, 'send_finance'));
  expect(fin.status).toBe('SENT_TO_FINANCE');
  expect(fin.sent_finance_at).toBeTruthy();
  expect(fin.sent_finance_by).toBe(users.accountant.id);
  // 退回補件：原因必填
  expectErr(await act('accountant', fin, 'return', {}), 400, 'RETURN_REASON_REQUIRED');
  expectErr(await act('accountant', fin, 'return', { reason: '   ' }), 400, 'RETURN_REASON_REQUIRED');
  const ret = okData(await act('accountant', fin, 'return', { reason: '缺一張帳單照片' }));
  expect(ret.status).toBe('RETURNED');
  expect(ret.return_reason).toBe('缺一張帳單照片');
  expect(ret.returned_at).toBeTruthy();
  expect(ret.sent_finance_at).toBeNull();
  for (const b of bills) expect((await dbBill(b.id)).paid_at).toBeNull();
  // 退回補件可編輯，補完送回待送簽（不能直接回已送財會）
  expectErr(await act('accountant', ret, 'send_finance'), 409, 'BAD_TRANSITION');
  const again = okData(await act('clerk', ret, 'resubmit'));
  expect(again.status).toBe('PENDING_SIGN');
  for (const b of bills) expect((await dbBill(b.id)).paid_by_pr_id).toBe(pr.id);
  const fin2 = okData(await act('accountant', again, 'send_finance'));
  const paid = okData(await act('accountant', fin2, 'mark_paid', payArgs));
  expect(paid.status).toBe('PAID');
  expect(paid.paid_by).toBe(users.accountant.id);
  for (const b of bills) expect((await dbBill(b.id)).paid_by_pr_id).toBe(pr.id);
  // 事件：每次狀態變更都有，誰、何時、原因
  const ev = await events(pr.id);
  expect(ev.map((e) => e.event_type)).toEqual(['create', 'submit', 'send_finance', 'return', 'resubmit', 'send_finance', 'mark_paid']);
  expect(ev.map((e) => e.to_status)).toEqual(['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID']);
  const rev = ev.find((e) => e.event_type === 'return');
  expect(rev.reason).toBe('缺一張帳單照片');
  expect(rev.actor_id).toBe(users.accountant.id);
  expect(rev.created_at).toBeTruthy();
  const view = await fresh('viewer', pr.id);
  expect(view.events.find((e: any) => e.event_type === 'return').actor_name).toBeTruthy();
});

test('不可跳步：每個非法起始狀態都回 BAD_TRANSITION（附目前狀態與可做的動作）；已付款只能備註、補填分類、作廢；作廢是終態', async () => {
  const payee = await seedGap1cPayee('STEP');
  const { pr } = await mkUbRequest(payee, month(2), [100]);
  const bad = async (who: Gap1cKey, r: any, action: string, payload: Record<string, unknown> = {}) => {
    const x = await act(who, r, action, payload);
    expect(x.code, `${r.status} + ${action}：${JSON.stringify(x)}`).toBe('BAD_TRANSITION');
    expectErr(x, 409, 'BAD_TRANSITION');
    expect(x.current_status).toBe(r.status);
    expect(Array.isArray(x.allowed_actions)).toBe(true);
    return x;
  };
  // 草稿
  for (const a of ['send_finance', 'return', 'resubmit', 'mark_paid', 'set_dimensions']) await bad('clerk', pr, a, a === 'mark_paid' ? payArgs : a === 'return' ? { reason: 'x' } : {});
  const sub = okData(await act('clerk', pr, 'submit'));
  // 待送簽：不能直接標已付款、不能再送簽、不能補完送回
  const noPay = await bad('accountant', sub, 'mark_paid', payArgs);
  expect(noPay.allowed_actions).toContain('send_finance');
  await bad('clerk', sub, 'submit');
  await bad('clerk', sub, 'resubmit');
  const fin = okData(await act('accountant', sub, 'send_finance'));
  await bad('accountant', fin, 'send_finance');
  await bad('accountant', fin, 'submit');
  const ret = okData(await act('accountant', fin, 'return', { reason: '測試' }));
  await bad('accountant', ret, 'mark_paid', payArgs);
  await bad('accountant', ret, 'return', { reason: 'x' });
  const re = okData(await act('clerk', ret, 'resubmit'));
  const fin2 = okData(await act('accountant', re, 'send_finance'));
  const paid = okData(await act('accountant', fin2, 'mark_paid', payArgs));
  await bad('accountant', paid, 'return', { reason: 'x' });
  await bad('accountant', paid, 'send_finance');
  await bad('accountant', paid, 'mark_paid', payArgs);
  expect(okData(await act('accountant', paid, 'note', { note: '已付款可備註' })).status).toBe('PAID');
  const v = okData(await act('accountant', await fresh('accountant', pr.id), 'void', { reason: '測試作廢' }));
  expect(v.status).toBe('VOID');
  for (const a of ['submit', 'send_finance', 'return', 'resubmit', 'mark_paid', 'void', 'note', 'refresh_bank', 'set_dimensions']) await bad('accountant', v, a, a === 'mark_paid' ? payArgs : { reason: 'x', note: 'x' });
  // 直接改資料庫的跳步也被擋（守衛觸發器）
  const p2 = await mkUbRequest(await seedGap1cPayee('STEP2'), month(2), [100]);
  const upd = await db().from('ga_payment_requests').update({ status: 'PAID' }).eq('id', p2.pr.id);
  expect(upd.error?.message ?? '').toContain('不能從');
});

test('作廢：草稿不必填原因，其他狀態（含退回補件）必填；作廢釋放自動標記的帳單、帳單可再請款', async () => {
  const payee = await seedGap1cPayee('VOID');
  const a = await mkUbRequest(payee, month(3), [100]);
  expect(okData(await act('clerk', a.pr, 'void')).status).toBe('VOID'); // 草稿免原因
  const b = await mkUbRequest(payee, month(4), [100]);
  const sub = okData(await act('clerk', b.pr, 'submit'));
  expectErr(await act('accountant', sub, 'void', {}), 400, 'REASON_REQUIRED');
  const ret = okData(await act('accountant', okData(await act('accountant', sub, 'send_finance')), 'return', { reason: '退回' }));
  expectErr(await act('accountant', ret, 'void', {}), 400, 'REASON_REQUIRED');
  expect((await dbBill(b.bills[0].id)).paid_at).toBeNull();
  const again = okData(await act('clerk', ret, 'resubmit'));
  expect((await dbBill(b.bills[0].id)).paid_by_pr_id).toBe(b.pr.id);
  const v = okData(await act('accountant', again, 'void', { reason: '不請了' }));
  expect(v.status).toBe('VOID');
  expect((await dbBill(b.bills[0].id)).paid_at).toBeNull();
  const lines = await dbBillLines(b.pr.id);
  expect(lines.every((l) => l.active === false)).toBe(true);
  // 釋放後同一張帳單可以放進新的請款單
  const c = okData(await fn('clerk', 'ga_ws_pay_ub_create', { p_payload: { vendor_id: payee.id, bill_month: month(4), auto_mark_paid: true }, p_key: key() }));
  expect(c.bill_count).toBe(1);
});

// ================================================================== 水電帳單同步與鎖定
test('水電帳單：進入待送簽才標已繳；待送簽、已送財會鎖定帳單、退回補件不鎖；退回補件與作廢回復自動標記的帳單；補完送回待送簽重新標記並重驗金額快照', async () => {
  const payee = await seedGap1cPayee('SYNC');
  const { bills, pr } = await mkUbRequest(payee, month(5), [100, 200]);
  // 草稿：帳單沒標
  for (const b of bills) expect((await dbBill(b.id)).paid_at).toBeNull();
  const sub = okData(await act('clerk', pr, 'submit'));
  for (const b of bills) expect((await dbBill(b.id)).paid_by_pr_id).toBe(pr.id);
  // 待送簽：帳單金額鎖定（BILL_IN_REQUEST，訊息帶「待送簽」）
  const saveBill = async (id: string, amount: number) => callFn(users.clerk.client, 'ga_ws_ub_save', { p_id: id, p_payload: { amount }, p_expected_updated_at: (await dbBill(id)).updated_at, p_confirm_paid_change: true });
  const lock = await saveBill(bills[0].id, 999);
  expect(lock.ok, JSON.stringify(lock)).toBe(false);
  expect(lock.code).toBe('BILL_IN_REQUEST');
  expect(lock.error).toContain('待送簽');
  const fin = okData(await act('accountant', sub, 'send_finance'));
  const lock2 = await saveBill(bills[0].id, 999);
  expect(lock2.code).toBe('BILL_IN_REQUEST');
  expect(lock2.error).toContain('已送財會');
  // 退回補件：自動標記的帳單都回復待繳
  const ret = okData(await act('accountant', fin, 'return', { reason: '改金額' }));
  for (const b of bills) expect((await dbBill(b.id)).paid_at).toBeNull();
  const lines = await dbBillLines(pr.id);
  expect(lines.filter((l) => l.auto_revert_reason === 'RETURN')).toHaveLength(2);
  // 退回補件：帳單與草稿一樣不鎖（金額可改）；重送前金額和請款單的快照不符會被擋，且沒有半套狀態
  const edit = await saveBill(bills[0].id, 150);
  expect(edit.ok, JSON.stringify(edit)).toBe(true);
  expectErr(await act('clerk', ret, 'resubmit'), 409, 'BILL_CHANGED');
  expect((await dbPr(pr.id)).status).toBe('RETURNED');
  for (const b of bills) expect((await dbBill(b.id)).paid_at).toBeNull();
  // 重新帶入帳單金額後補完送回：重新標記
  const fixed = okData(await fn('clerk', 'ga_ws_pay_ub_update', { p_id: pr.id, p_payload: { refresh: true }, p_expected_updated_at: (await dbPr(pr.id)).updated_at }));
  expect(Number(fixed.amount_total)).toBe(350);
  const again = okData(await act('clerk', fixed, 'resubmit'));
  expect(again.status).toBe('PENDING_SIGN');
  for (const b of bills) expect((await dbBill(b.id)).paid_by_pr_id).toBe(pr.id);
  // 作廢：回復自動標記的帳單
  const v = okData(await act('accountant', again, 'void', { reason: '作廢' }));
  expect(v.status).toBe('VOID');
  for (const b of bills) expect((await dbBill(b.id)).paid_at).toBeNull();
});

test('沒有自動標記、人工標記的帳單：退回補件與作廢都不動；人工標已繳後補完送回會被擋（BILL_ALREADY_PAID）', async () => {
  const payee = await seedGap1cPayee('MANUAL');
  const { bills, pr } = await mkUbRequest(payee, pastMonth(2).slice(0, 7), [100], false); // 人工標已繳的日期要在帳單月份附近，用過去月份
  const sub = okData(await act('clerk', pr, 'submit'));
  expect((await dbBill(bills[0].id)).paid_at).toBeNull(); // 沒勾自動標記：送簽不標帳單
  const b0 = await dbBill(bills[0].id);
  okData(await fn('clerk', 'ga_ws_ub_pay', { p_id: bills[0].id, p_paid_at: todayIso(), p_expected_updated_at: b0.updated_at }));
  const ret = okData(await act('accountant', sub, 'return', { reason: '退回' }));
  expect((await dbBill(bills[0].id)).paid_at).not.toBeNull(); // 手動標記者不動
  expect((await dbBillLines(pr.id)).filter((l) => l.auto_revert_reason)).toHaveLength(0);
  expectErr(await act('clerk', ret, 'resubmit'), 409, 'BILL_ALREADY_PAID');
  const v = okData(await act('accountant', ret, 'void', { reason: '作廢' }));
  expect(v.status).toBe('VOID');
  expect((await dbBill(bills[0].id)).paid_at).not.toBeNull(); // 作廢也不動手動標記的帳單
});

test('沒勾自動標記：送簽不標帳單；最後一個附件在待送簽、已送財會鎖定，退回補件後可刪', async () => {
  const payee = await seedGap1cPayee('NOAUTO');
  const { bills, pr } = await mkUbRequest(payee, month(6), [100], false);
  const att = (await db().from('ga_resource_attachments').select('id').eq('resource_type', 'UTILITY_BILL').eq('resource_id', bills[0].id).is('deleted_at', null)).data as any[];
  expect(att).toHaveLength(1);
  const sub = okData(await act('clerk', pr, 'submit'));
  expect((await dbBill(bills[0].id)).paid_at).toBeNull();
  const del = await softDeleteAttachment(users.clerk.client, att[0].id);
  expect(JSON.stringify(del.error ?? del.data)).toContain('BILL_LAST_ATTACHMENT_LOCKED');
  const ret = okData(await act('accountant', sub, 'return', { reason: '換附件' }));
  const del2 = await softDeleteAttachment(users.clerk.client, att[0].id);
  expect(del2.error, JSON.stringify(del2.error)).toBeNull();
  expectErr(await act('clerk', ret, 'resubmit'), 409, 'BILL_MISSING_ATTACHMENT');
});

// ================================================================== 使用單位與費用類別
test('水電：使用單位自動帶帳單門市、費用類別依費用類型帶入；送簽必填，缺的列出列號；補選後可送；送簽時快照名稱', async () => {
  const payee = await seedGap1cPayee('DIM');
  const { pr } = await mkUbRequest(payee, month(7), [100, 200]);
  const catElec = await categoryId('ELECTRIC');
  expect(pr.bill_lines).toHaveLength(2);
  for (const l of pr.bill_lines) {
    expect(l.usage_unit_type).toBe('STORE');
    expect(l.usage_unit_id).toBe(st.VW001.id);
    expect(l.expense_category_id).toBe(catElec);
    expect(l.expense_category_name).toBe('電費');
  }
  // 清掉第 2 列的費用類別 → 送簽被擋並列出缺的列號
  const upd = okData(await fn('clerk', 'ga_ws_pay_ub_update', { p_id: pr.id, p_payload: { dims: [{ line_id: pr.bill_lines[1].id, expense_category_id: '' }] }, p_expected_updated_at: pr.updated_at }));
  expect(upd.bill_lines[1].expense_category_id).toBeNull();
  const miss = await act('clerk', upd, 'submit');
  expectErr(miss, 400, 'DIMENSION_REQUIRED', '第 2 列');
  expect(miss.missing_lines).toEqual([{ line_no: 2, need_unit: false, need_category: true }]);
  expect((await dbPr(pr.id)).status).toBe('DRAFT');
  // 清掉使用單位也一樣
  const upd2 = okData(await fn('clerk', 'ga_ws_pay_ub_update', { p_id: pr.id, p_payload: { dims: [{ line_id: pr.bill_lines[0].id, usage_unit_type: '', usage_unit_id: '' }] }, p_expected_updated_at: upd.updated_at }));
  const miss2 = await act('clerk', upd2, 'submit');
  expectErr(miss2, 400, 'DIMENSION_REQUIRED', '第 1、2 列');
  // 補選：使用單位改選總部部門、費用類別選「其他」，備註 40 字內
  const dept = await anyDepartmentId();
  const other = await categoryId('OTHER');
  const fixed = okData(await fn('clerk', 'ga_ws_pay_ub_update', { p_id: pr.id, p_payload: { dims: [
    { line_id: pr.bill_lines[0].id, usage_unit_type: 'DEPARTMENT', usage_unit_id: dept, usage_note: '總部共用', expense_category_id: other },
    { line_id: pr.bill_lines[1].id, expense_category_id: catElec },
  ] }, p_expected_updated_at: upd2.updated_at }));
  expect(fixed.bill_lines[0].usage_unit_type).toBe('DEPARTMENT');
  expect(fixed.bill_lines[0].usage_note).toBe('總部共用');
  const sub = okData(await act('clerk', fixed, 'submit'));
  const lines = await dbBillLines(pr.id);
  expect(lines[0].usage_unit_label).toBeTruthy(); // 送簽時快照
  expect(lines[1].usage_unit_label).toContain('VW001');
  // 備註太長、宿舍預留未開放、不存在的單位
  const { pr: pr2 } = await mkUbRequest(await seedGap1cPayee('DIM2'), month(7), [100]);
  const l0 = pr2.bill_lines[0].id;
  const tryDims = (d: Record<string, unknown>) => fn('clerk', 'ga_ws_pay_ub_update', { p_id: pr2.id, p_payload: { dims: [{ line_id: l0, ...d }] }, p_expected_updated_at: pr2.updated_at });
  expectErr(await tryDims({ usage_note: 'x'.repeat(41) }), 400);
  expectErr(await tryDims({ usage_unit_type: 'DORM', usage_unit_id: crypto.randomUUID() }), 400, 'UNIT_INVALID', '宿舍');
  expectErr(await tryDims({ usage_unit_type: 'STORE', usage_unit_id: crypto.randomUUID() }), 404, 'UNIT_NOT_FOUND');
  expectErr(await tryDims({ expense_category_id: crypto.randomUUID() }), 404, 'CATEGORY_NOT_FOUND');
  expect(sub.status).toBe('PENDING_SIGN');
});

test('鎖定的單補填分類（set_dimensions）：只能補空白欄位，不改金額、寫事件；已有資料的欄位要改請先退回補件', async () => {
  const payee = await seedGap1cPayee('SETDIM');
  const { pr } = await mkUbRequest(payee, month(8), [100]);
  const sub = okData(await act('clerk', pr, 'submit'));
  const lineId = sub.bill_lines[0].id;
  // 已鎖定：直接改明細被擋
  const direct = await db().from('ga_payment_request_bill_lines').update({ usage_note: '偷改' }).eq('id', lineId);
  expect(direct.error?.message ?? '').toContain('只有草稿或退回補件');
  // 補填空白的備註：成功
  const filled = okData(await act('accountant', sub, 'set_dimensions', { lines: [{ line_id: lineId, usage_note: '補填備註' }] }));
  expect(filled.bill_lines[0].usage_note).toBe('補填備註');
  expect(filled.amount_total).toBe(sub.amount_total);
  expect(filled.status).toBe('PENDING_SIGN');
  // 同樣的值再補一次不算改動；要改已有資料的欄位被擋
  expect(okData(await act('accountant', filled, 'set_dimensions', { lines: [{ line_id: lineId, usage_note: '補填備註' }] })).status).toBe('PENDING_SIGN');
  const other = await categoryId('OTHER');
  const f2 = await fresh('accountant', pr.id);
  expectErr(await act('accountant', f2, 'set_dimensions', { lines: [{ line_id: lineId, expense_category_id: other }] }), 409, 'DIMENSION_LOCKED');
  expectErr(await act('accountant', f2, 'set_dimensions', { lines: [{ line_id: lineId, usage_unit_type: 'DEPARTMENT', usage_unit_id: await anyDepartmentId() }] }), 409, 'DIMENSION_LOCKED');
  expectErr(await act('accountant', f2, 'set_dimensions', { lines: [{ line_id: crypto.randomUUID(), usage_note: 'x' }] }), 404, 'LINE_NOT_FOUND');
  const ev = (await events(pr.id)).filter((e) => e.event_type === 'set_dimensions');
  expect(ev).toHaveLength(2);
  expect(ev[0].payload.filled_lines).toBe(1);
  expect(ev[1].payload.filled_lines).toBe(0);
  // 只有請款管理者能補填
  expectErr(await act('viewer', f2, 'set_dimensions', { lines: [{ line_id: lineId, usage_note: 'x' }] }), 403, 'PERMISSION_DENIED');
});

test('採購：費用類別預設「設備採購」、使用單位要手選（沒有直送門市時）；送簽缺使用單位被擋；選好後可送、可退回補件改、可補完送回', async () => {
  const { vendor, receipt } = await purchaseScene();
  const noUnit = okData(await createPurchase(vendor, [{ receipt_id: receipt.id }], false));
  expect(noUnit.lines[0].usage_unit_id).toBeNull();
  expect(noUnit.lines[0].expense_category_name).toBe('設備採購');
  const miss = await act('ga45_clerk', noUnit, 'submit');
  expectErr(miss, 400, 'DIMENSION_REQUIRED', '第 1 列');
  // 修改草稿：帶使用單位（部門）與備註；沒帶的欄位沿用
  const dept = await anyDepartmentId();
  const upd = okData(await fn('ga45_clerk', 'ga_ws_pay_request_update', { p_id: noUnit.id, p_payload: { lines: [{ receipt_id: receipt.id, usage_unit_type: 'DEPARTMENT', usage_unit_id: dept, usage_note: '行政部領用' }] }, p_expected_updated_at: noUnit.updated_at }));
  expect(upd.lines[0].usage_unit_type).toBe('DEPARTMENT');
  expect(upd.lines[0].expense_category_name).toBe('設備採購');
  const sub = okData(await act('ga45_clerk', upd, 'submit'));
  expect(sub.status).toBe('PENDING_SIGN');
  expect(sub.lines[0].usage_unit_label).toBeTruthy();
  // 待送簽不能改明細
  const locked = await fn('ga45_clerk', 'ga_ws_pay_request_update', { p_id: sub.id, p_payload: { notes: '改備註' }, p_expected_updated_at: sub.updated_at });
  expectErr(locked, 409, 'INVALID_STATE', '送簽');
  const ret = okData(await act('ga45_clerk', sub, 'return', { reason: '換使用單位' }));
  expect(ret.status).toBe('RETURNED');
  // 退回補件可改明細（不傳 usage 欄位，沿用舊值）
  const edited = okData(await fn('ga45_clerk', 'ga_ws_pay_request_update', { p_id: ret.id, p_payload: { lines: [{ receipt_id: receipt.id, usage_unit_type: 'STORE', usage_unit_id: st.VW001.id }] }, p_expected_updated_at: ret.updated_at }));
  expect(edited.lines[0].usage_unit_type).toBe('STORE');
  expect(edited.lines[0].usage_note).toBe('行政部領用'); // 沒帶的欄位沿用修改前的值
  const resub = okData(await act('ga45_clerk', edited, 'resubmit'));
  expect(resub.status).toBe('PENDING_SIGN');
});

// ================================================================== 額度占用
test('額度：待送簽、已送財會、退回補件、已付款都占用採購單的請款額度；只有作廢釋放；超額請款仍被擋', async () => {
  const { vendor, receipt } = await purchaseScene();
  const a = okData(await createPurchase(vendor, [{ receipt_id: receipt.id }]));
  const second = async () => createPurchase(vendor, [{ receipt_id: receipt.id }]);
  const isOver = (r: any) => {
    expect(r.ok, JSON.stringify(r)).toBe(false);
    expect(['OVER_CLAIM', 'OVER_PO_TOTAL']).toContain(r.code);
  };
  isOver(await second()); // 草稿就占額度
  const sub = okData(await act('ga45_clerk', a, 'submit'));
  isOver(await second());
  const fin = okData(await act('ga45_clerk', sub, 'send_finance'));
  isOver(await second());
  const ret = okData(await act('ga45_clerk', fin, 'return', { reason: '退回仍占額度' }));
  isOver(await second()); // 退回補件仍占，不能讓別張搶走
  const again = okData(await act('ga45_clerk', ret, 'resubmit'));
  const fin2 = okData(await act('ga45_clerk', again, 'send_finance'));
  const paid = okData(await act('ga45_clerk', fin2, 'mark_paid', payArgs));
  isOver(await second()); // 已付款占用
  const v = okData(await act('ga45_clerk', paid, 'void', { reason: '釋放額度' }));
  expect(v.status).toBe('VOID');
  const b = okData(await second()); // 作廢釋放
  expect(b.status).toBe('DRAFT');
  // 唯一實作：資料庫 ga_pay_po_claimed 與請款單狀態一致
  const claimed = await db().rpc('ga_pay_po_claimed', { p_po: receipt.po_id ?? (await db().from('ga_purchase_receipts').select('po_id').eq('id', receipt.id).single()).data!.po_id });
  expect(Number(claimed.data)).toBe(1050);
});

// ================================================================== 費用類別管理
test('費用類別：9 筆系統預設；新增、改名（代碼不變）、停用、啟用；系統預設不能刪；已被使用的不能刪；同名擋下；沒有管理權限不能改', async () => {
  const list = okData(await fn('clerk', 'ga_ws_expense_category_list', {}));
  const codes = list.map((c: any) => c.code);
  for (const c of ['RENT', 'WATER', 'ELECTRIC', 'GAS', 'TELECOM', 'EQUIPMENT', 'REPAIR', 'SUPPLIES', 'OTHER']) expect(codes).toContain(c);
  expect(list.filter((c: any) => c.is_system)).toHaveLength(9);
  const name = `GAP1C測試類別${Date.now() % 100000}`;
  const created = await fn('clerk', 'ga_ws_expense_category_save', { p_payload: { name } });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  const row = created.data.find((c: any) => c.id === created.id);
  expect(row.is_system).toBe(false);
  expect(row.code).toMatch(/^C\d{4}$/);
  expectErr(await fn('clerk', 'ga_ws_expense_category_save', { p_payload: { name } }), 409, 'DUPLICATE_NAME');
  const renamed = await fn('clerk', 'ga_ws_expense_category_save', { p_payload: { id: created.id, name: `${name}改` } });
  expect(renamed.data.find((c: any) => c.id === created.id)).toMatchObject({ name: `${name}改`, code: row.code });
  // 系統預設可改名、停用，代碼不變；不能刪
  const rent = list.find((c: any) => c.code === 'RENT');
  const rr = await fn('clerk', 'ga_ws_expense_category_save', { p_payload: { id: rent.id, name: '房租（含管理費）' } });
  expect(rr.data.find((c: any) => c.code === 'RENT').name).toBe('房租（含管理費）');
  await fn('clerk', 'ga_ws_expense_category_save', { p_payload: { id: rent.id, name: '房租' } });
  expectErr(await fn('clerk', 'ga_ws_expense_category_delete', { p_id: rent.id }), 409, 'CATEGORY_SYSTEM');
  // 停用後選項清單不能再選（明細設定被擋）；啟用後恢復
  const off = await fn('clerk', 'ga_ws_expense_category_set_active', { p_id: created.id, p_active: false });
  expect(off.data.find((c: any) => c.id === created.id).is_active).toBe(false);
  const { pr } = await mkUbRequest(await seedGap1cPayee('CAT'), month(9), [100]);
  const tryUse = () => fn('clerk', 'ga_ws_pay_ub_update', { p_id: pr.id, p_payload: { dims: [{ line_id: pr.bill_lines[0].id, expense_category_id: created.id }] }, p_expected_updated_at: pr.updated_at });
  expectErr(await tryUse(), 404, 'CATEGORY_NOT_FOUND');
  await fn('clerk', 'ga_ws_expense_category_set_active', { p_id: created.id, p_active: true });
  const used = okData(await tryUse());
  expect(used.bill_lines[0].expense_category_id).toBe(created.id);
  // 已被使用：不能刪，只能停用
  expectErr(await fn('clerk', 'ga_ws_expense_category_delete', { p_id: created.id }), 409, 'CATEGORY_IN_USE');
  expect((await fn('clerk', 'ga_ws_expense_category_list', {})).data.find((c: any) => c.id === created.id).in_use).toBe(1);
  // 沒用過的自建類別可以刪
  const tmp = await fn('clerk', 'ga_ws_expense_category_save', { p_payload: { name: `${name}暫` } });
  expect((await fn('clerk', 'ga_ws_expense_category_delete', { p_id: tmp.id })).ok).toBe(true);
  // 權限：請款檢視者看得到、不能改
  expect((await fn('viewer', 'ga_ws_expense_category_list', {})).ok).toBe(true);
  expectErr(await fn('viewer', 'ga_ws_expense_category_save', { p_payload: { name: `${name}X` } }), 403, 'PERMISSION_DENIED');
  expectErr(await fn('viewer', 'ga_ws_expense_category_set_active', { p_id: created.id, p_active: false }), 403, 'PERMISSION_DENIED');
  // 收尾：把自建類別留著停用（已被明細使用，不能刪；明細由 cleanupGaup 清除後再刪）
  await fn('clerk', 'ga_ws_expense_category_set_active', { p_id: created.id, p_active: false });
});

test('使用單位選項：門市（含已閉店者並標已閉店）與總部部門，不含宿舍；請款檢視者可看', async () => {
  const r = okData(await fn('viewer', 'ga_ws_pay_usage_units', {}));
  expect(r.stores.length).toBeGreaterThan(0);
  expect(r.stores[0]).toHaveProperty('closed');
  expect(r.stores.find((s: any) => s.id === st.VW001.id)?.label).toContain('VW001');
  expect(Array.isArray(r.departments)).toBe(true);
  expect(JSON.stringify(r)).not.toContain('DORM');
});

// ================================================================== 列表篩選
test('清單：六狀態與「未付款」篩選、使用單位與費用類別篩選、統計數字', async () => {
  const payee = await seedGap1cPayee('LIST');
  const a = await mkUbRequest(payee, month(10), [100]);
  const b = await mkUbRequest(payee, month(11), [100]);
  const subA = okData(await act('clerk', a.pr, 'submit'));
  const subB = okData(await act('clerk', b.pr, 'submit'));
  okData(await act('accountant', subB, 'return', { reason: '列表測試' }));
  const list = (filters: Record<string, unknown>) => fn('viewer', 'ga_ws_pay_request_list', { p_filters: { vendor_id: payee.id, ...filters }, p_page: 1, p_page_size: 50 });
  const ids = (r: any) => okData(r).rows.map((x: any) => x.id).sort();
  expect(ids(await list({ status: 'PENDING_SIGN' }))).toEqual([a.pr.id]);
  expect(ids(await list({ status: 'RETURNED' }))).toEqual([b.pr.id]);
  expect(ids(await list({ status: 'UNPAID' }))).toEqual([a.pr.id, b.pr.id].sort());
  expect(ids(await list({ status: 'DRAFT' }))).toEqual([]);
  expectErr(await list({ status: 'SUBMITTED' }), 400, 'BAD_FILTER');
  const sum = okData(await list({}));
  expect(sum.summary).toMatchObject({ pending_sign_count: 1, returned_count: 1, sent_finance_count: 0, unpaid_count: 2 });
  expect(Number(sum.summary.unpaid_amount)).toBe(200);
  expect(ids(await list({ usage_unit_id: st.VW001.id }))).toEqual([a.pr.id, b.pr.id].sort());
  expect(ids(await list({ usage_unit_id: crypto.randomUUID() }))).toEqual([]);
  expect(ids(await list({ expense_category_id: await categoryId('ELECTRIC') }))).toEqual([a.pr.id, b.pr.id].sort());
  expect(ids(await list({ expense_category_id: await categoryId('RENT') }))).toEqual([]);
  const row = okData(await list({ status: 'PENDING_SIGN' })).rows[0];
  expect(row.usage_unit_labels[0]).toContain('VW001');
  expect(row.expense_category_names).toEqual(['電費']);
  // 首頁待付款數字涵蓋待送簽＋已送財會＋退回補件
  const home = okData(await fn('viewer', 'ga_ws_home_summary', {}));
  const item = (home.items || []).find((i: any) => i.key === 'pay_submitted');
  expect(item, JSON.stringify(home)).toBeTruthy();
  expect(item.count).toBeGreaterThanOrEqual(2);
  expect(subA.status).toBe('PENDING_SIGN');
});

// ================================================================== 自動付款
test('自動付款（付款日到期）只處理「已送財會」：待送簽與退回補件都不處理；取消自動付款回到已送財會', async () => {
  const payee = await seedGap1cPayee('AUTO');
  const a = await mkUbRequest(payee, month(12), [100], false);
  const past = '2038-01-05';
  const upd = okData(await fn('clerk', 'ga_ws_pay_ub_update', { p_id: a.pr.id, p_payload: { expected_pay_date: past }, p_expected_updated_at: a.pr.updated_at }));
  const sub = okData(await act('clerk', upd, 'submit'));
  const run = async () => (await db().rpc('ga_apply_due_payment_requests', { p_as_of: '2038-06-01', p_pr_ids: [a.pr.id] })).data as any;
  expect((await run()).marked).toBe(0); // 待送簽不處理
  const fin = okData(await act('accountant', sub, 'send_finance'));
  const ret = okData(await act('accountant', fin, 'return', { reason: '退回' }));
  expect((await run()).marked).toBe(0); // 退回補件不處理
  const again = okData(await act('clerk', ret, 'resubmit'));
  expect((await run()).marked).toBe(0);
  const fin2 = okData(await act('accountant', again, 'send_finance'));
  const r = await run();
  expect(r.marked, JSON.stringify(r)).toBe(1);
  const paid = await dbPr(a.pr.id);
  expect(paid.status).toBe('PAID');
  expect(paid.paid_auto).toBe(true);
  const cancel = await fn('accountant', 'ga_ws_pay_request_cancel_auto_pay', { p_id: a.pr.id, p_reason: '改人工', p_key: key(), p_expected_updated_at: paid.updated_at });
  expect(okData(cancel).status).toBe('SENT_TO_FINANCE');
  expect(fin2.status).toBe('SENT_TO_FINANCE');
});

// ================================================================== 資料轉換
test('舊資料轉換：資料庫已沒有 SUBMITTED；六狀態以外的值寫不進去', async () => {
  const old = await db().from('ga_payment_requests').select('id', { count: 'exact', head: true }).eq('status', 'SUBMITTED');
  expect(old.count).toBe(0);
  // 先有一張真的請款單，再嘗試寫入舊狀態：一定要被擋下（不能用隨機 id，那樣不會命中任何列、等於沒驗到）
  const payee = await seedGap1cPayee('CHK');
  const made = await mkUbRequest(payee, month(11), [100], false);
  const bad = await db().from('ga_payment_requests').update({ status: 'SUBMITTED' }).eq('id', made.pr.id).select('id');
  expect(bad.error, '舊狀態 SUBMITTED 必須寫不進去').not.toBeNull();
  expect((await dbPr(made.pr.id)).status).toBe('DRAFT');
  // 舊資料轉換前後筆數、金額、已標已繳帳單數相等：由補丁內建檢查（不相等整支中止）與 121.verify、DEV 實跑負責，這裡不重做
  const dist = (await db().from('ga_payment_requests').select('status')).data as any[];
  for (const r of dist) expect(['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID']).toContain(r.status);
});

// ================================================================== 審查後追加
test('退回補件保留「已取消自動付款」；我的代墊款不列退回補件的單', async () => {
  const payee = await seedGap1cPayee('KEEP');
  const a = await mkUbRequest(payee, month(10), [100], false);
  // 草稿時先把付款對象設成 viewer 本人（送簽後付款對象不能改）
  const acct = await db().from('ga_employee_payout_accounts').upsert({ profile_id: users.viewer.id, bank_name: '測試銀行', bank_branch: '測試分行', bank_account: '123-456-789012', bank_account_name: '測試同仁' }, { onConflict: 'profile_id' });
  expect(acct.error, JSON.stringify(acct.error)).toBeNull();
  const pay = okData(await fn('clerk', 'ga_ws_pay_ub_update', { p_id: a.pr.id, p_payload: { payee_type: 'EMPLOYEE', payee_profile_id: users.viewer.id }, p_expected_updated_at: a.pr.updated_at }));
  const sub = okData(await act('clerk', pay, 'submit'));
  const fin = okData(await act('accountant', sub, 'send_finance'));
  // 模擬先前人工取消過自動付款（auto_pay_off = true）
  const set = await db().from('ga_payment_requests').update({ auto_pay_off: true }).eq('id', fin.id).select('id');
  expect(set.error, JSON.stringify(set.error)).toBeNull();
  const mine = async () => ((okData(await fn('viewer', 'ga_ws_pay_my_reimbursements', { p_page: 1, p_page_size: 50 })).rows || []) as any[]).map((r) => r.id);
  expect(await mine()).toContain(fin.id);
  const cur = await fresh('accountant', fin.id);
  const ret = okData(await act('accountant', cur, 'return', { reason: '補件' }));
  expect(ret.status).toBe('RETURNED');
  expect((await dbPr(ret.id)).auto_pay_off).toBe(true); // 退回補件不抹掉取消自動付款的決定
  expect(await mine()).not.toContain(ret.id); // 退回補件與草稿一樣不列給付款對象
  const again = okData(await act('clerk', ret, 'resubmit'));
  expect(again.status).toBe('PENDING_SIGN');
  expect(await mine()).toContain(ret.id);
  expect((await dbPr(ret.id)).auto_pay_off).toBe(true);
});
