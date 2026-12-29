import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  PG_BUCKET, PG_REGIONS, adminDb, adminUserId, pgApproval, pgCode, pgConfirm, pgContractInput, pgCreateContract, pgLine, pgPublicClient, pgPurge,
  pgRows, pgRpc, pgSeedRateId, pgStores, pgVersion, type PgStore,
} from '../support/pg-fixtures';

// 藥師服務保證金資料庫層（補丁 179）：每支 RPC 的正常與被擋、版本衝突、唯一進行中、確認順序、解鎖、退款流轉、匯入單一交易、一般角色不可讀寫。
// 以 service role 直接呼叫函式；本模組表整組清空。
const msg = (r: { error: any }) => String(r.error?.message ?? '');
const good = (r: { data: any; error: any }) => { expect(r.error, msg(r)).toBeNull(); return r.data; };
const bad = (r: { error: any }, text: string) => expect(msg(r)).toContain(text);
const INVALID = 'WORKSPACE_INVALID';
const LOCKED = 'WORKSPACE_LOCKED';
const CONFLICT = 'WORKSPACE_CONFLICT';
const contract = async (id: string) => (await pgRows('contracts', { id }))[0];

test.describe('PG01 藥師服務保證金（資料庫）', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });
  let A: PgStore, B: PgStore;

  test.beforeAll(async () => {
    ({ a: A, b: B } = await pgStores());
  });
  test.beforeEach(async () => {
    await pgPurge();
  });
  test.afterAll(async () => {
    await pgPurge();
  });

  test('金額表：新增、修改、刪除；格式、重複、已被合約使用、早於確認月份被擋', async () => {
    const rate = { effective_from: '2030-01-01', renewal_use_new: true, regions: PG_REGIONS, note: '調整公告' };
    const id = good(await pgRpc('rate_save', { p_rate: rate })).id;
    expect((await pgRows('rates', { id }))[0]).toMatchObject({ renewal_use_new: true, note: '調整公告' });
    good(await pgRpc('rate_save', { p_rate: { ...rate, id, note: '改過' } }));
    expect((await pgRows('rates', { id }))[0].note).toBe('改過');
    bad(await pgRpc('rate_save', { p_rate: rate }), INVALID);
    const [n, s] = PG_REGIONS;
    for (const regions of [[], [n, { ...s, counties: ['台北市'] }], [n, { ...s, key: 'north' }], [{ ...n, y1: 0 }], [{ ...n, y2: 1.5 }], [{ ...n, y2: '7000' }], [{ ...n, counties: 'x' }]]) {
      bad(await pgRpc('rate_save', { p_rate: { ...rate, effective_from: '2031-01-01', regions } }), INVALID);
    }
    bad(await pgRpc('rate_save', { p_rate: { ...rate, effective_from: 'abc' } }), INVALID);
    bad(await pgRpc('rate_save', { p_rate: rate }, 1), CONFLICT);

    const c = await pgCreateContract(1, A);
    const seed = await pgSeedRateId();
    bad(await pgRpc('rate_save', { p_rate: { ...rate, id: seed, effective_from: '2025-05-01' } }), INVALID);
    bad(await pgRpc('rate_delete', { p_id: seed }), INVALID);
    good(await pgConfirm('2025-05', [pgLine(c)]));
    bad(await pgRpc('rate_save', { p_rate: { ...rate, effective_from: '2025-05-31' } }), LOCKED);
    bad(await pgRpc('rate_save', { p_rate: { ...rate, id: seed, effective_from: '2032-01-01' } }), LOCKED);
    bad(await pgRpc('rate_delete', { p_id: seed }), LOCKED);
    good(await pgRpc('rate_delete', { p_id: id }));
    expect(await pgRows('rates', { id })).toHaveLength(0);
    bad(await pgRpc('rate_delete', { p_id: id }), INVALID);
  });

  test('新簽與修改：版本 +1 與稽核；起算月、金額、破例、唯一進行中、舊約重疊被擋', async () => {
    const input = await pgContractInput(1, A, { sign_date: '2025-05-02', start_month: '2025-06' });
    const before = await pgVersion();
    const made = good(await pgRpc('contract_create', { p_contract: input }));
    expect(made.version).toBe(before + 1);
    expect(await contract(made.id)).toMatchObject({ employee_code: pgCode(1), origin: 'new', end_type: null, start_month: '2025-06', monthly_amount: 7000, created_by: adminUserId() });
    expect(await pgRows('events', { action: 'contract_create' })).toHaveLength(1);

    bad(await pgRpc('contract_create', { p_contract: input }), '已有進行中的合約');
    for (const over of [
      { sign_date: '2025-05-02', start_month: '2025-05' }, { start_month: '2025-06' }, { monthly_amount: 9999 }, { region_key: 'south' }, { term_years: 3 },
      { sign_date: null }, { sign_date: '2025-04-01', start_month: '2025-04' }, { store_id: randomUUID() }, { rate_id: randomUUID() },
      { exception: { approver: '甲' } },
    ]) bad(await pgRpc('contract_create', { p_contract: await pgContractInput(2, A, over) }), INVALID);
    expect(await pgRows('contracts'), '被擋的不留資料').toHaveLength(1);
    // 破例：簽約當月起算
    good(await pgRpc('contract_create', { p_contract: await pgContractInput(2, B, { sign_date: '2025-05-15', start_month: '2025-05', exception: pgApproval('破例') }) }));
    bad(await pgRpc('contract_create', { p_contract: await pgContractInput(3, A) }, 1), CONFLICT);
    bad(await adminDb().rpc('workspace_pg_contract_create', { p_actor: null, p_expected_version: await pgVersion(), p_contract: await pgContractInput(3, A) }), INVALID);

    good(await pgRpc('contract_update', { p_id: made.id, p_patch: { file_path: 'x/y.pdf', note: '備註' } }));
    expect(await contract(made.id)).toMatchObject({ file_path: 'x/y.pdf', note: '備註' });
    bad(await pgRpc('contract_update', { p_id: made.id, p_patch: { monthly_amount: 1 } }), INVALID);
    bad(await pgRpc('contract_update', { p_id: randomUUID(), p_patch: { note: 'x' } }), INVALID);

    // 結束後的新約起算月要晚於舊約最後月
    good(await pgRpc('contract_end', { p_id: made.id, p_end: { type: 'breach', last_month: '2025-08', end_date: '2025-08-31' } }));
    bad(await pgRpc('contract_create', { p_contract: await pgContractInput(1, A, { sign_date: '2025-08-01', start_month: '2025-08' }) }), '晚於舊約');
    good(await pgRpc('contract_create', { p_contract: await pgContractInput(1, A, { sign_date: '2025-09-01', start_month: '2025-09' }) }));
  });

  test('併發：同版本兩筆寫入只成功一筆，另一筆 WORKSPACE_CONFLICT', async () => {
    const v = await pgVersion();
    const inputs = [await pgContractInput(1, A), await pgContractInput(2, B)];
    const rs = await Promise.all(inputs.map((p_contract) => pgRpc('contract_create', { p_contract }, v)));
    expect(rs.filter((r) => !r.error)).toHaveLength(1);
    expect(msg(rs.find((r) => r.error)!)).toContain(CONFLICT);
    expect(await pgRows('contracts')).toHaveLength(1);
    expect(await pgVersion()).toBe(v + 1);

    const c = (await pgRows('contracts'))[0];
    const v2 = await pgVersion();
    const cs = await Promise.all([pgConfirm('2025-05', [pgLine(c)], {}, v2), pgConfirm('2025-05', [pgLine(c)], {}, v2)]);
    expect(cs.filter((r) => !r.error)).toHaveLength(1);
    expect(msg(cs.find((r) => r.error)!)).toContain(CONFLICT);
    expect(await pgRows('lines')).toHaveLength(1);
  });

  test('每月確認：依序、月份已結束、金額與合計、補扣合計、名單內容；成功後鎖定', async () => {
    const c = await pgCreateContract(1, A);
    const d = await pgCreateContract(2, B);
    bad(await pgConfirm('2099-01', [pgLine(c)]), '還沒結束');
    bad(await pgConfirm('2025-05', [pgLine(c, { amount: 1 })]), '本薪加補扣');
    bad(await pgConfirm('2025-05', [pgLine(c, { base: 0, adjust: -1 })]), '小於 0');
    bad(await pgConfirm('2025-05', [pgLine(c), pgLine(c)]), '重複');
    bad(await pgConfirm('2025-05', [pgLine(c)], { p_total: 1 }), '合計或人數');
    bad(await pgConfirm('2025-05', [pgLine(c)], { p_people: 2 }), '合計或人數');
    bad(await pgConfirm('2025-05', [pgLine(c, { employee_code: pgCode(9) })]), '名單內容');
    bad(await pgConfirm('2025-05', [pgLine(c, { status: 'paused' })]), '名單內容');
    bad(await pgConfirm('2025-04', [pgLine(c)]), '名單內容');
    bad(await pgConfirm('2025-05', [pgLine(c, { adjust: 100 })]), '補扣金額');
    bad(await pgConfirm('2025-05', [pgLine(c, { term_no: null })]), INVALID);
    expect(await pgRows('runs'), '被擋的不留資料').toHaveLength(0);
    expect(await pgRows('lines')).toHaveLength(0);

    const adj = good(await pgRpc('adjust_save', { p_adjust: { contract_id: c.id, pay_month: '2025-05', target_month: '2025-05', amount: 500, kind: 'makeup', reason: '補發' } })).id;
    bad(await pgConfirm('2025-05', [pgLine(c)]), '補扣金額');
    bad(await pgConfirm('2025-05', [pgLine(d)]), '補扣金額');
    const lines = [pgLine(c, { adjust: 500 }), pgLine(d, { base: 0, status: 'paused' })];
    const done = good(await pgConfirm('2025-05', lines));
    expect(done).toMatchObject({ month: '2025-05', people: 1, total: 7500 });
    expect((await pgRows('runs'))[0]).toMatchObject({ month: '2025-05', source: 'system', people: 1, total: 7500, confirmed_by: adminUserId() });
    expect(await pgRows('lines')).toHaveLength(2);
    expect((await pgRows('adjustments', { id: adj }))[0].applied).toBe(true);

    bad(await pgConfirm('2025-05', [pgLine(c)]), LOCKED);
    bad(await pgConfirm('2025-07', [pgLine(c)]), '依序');
    bad(await pgConfirm('2025-04', []), '依序');
    good(await pgConfirm('2025-06', [pgLine(c), pgLine(d)]));
  });

  test('補發扣回：新增、修改、刪除；正負號、月份、留停扣回與已確認月份被擋', async () => {
    const c = await pgCreateContract(1, A);
    const base = { contract_id: c.id, pay_month: '2025-07', target_month: '2025-06', amount: -100, kind: 'clawback', reason: '扣回' };
    const save = (o: Record<string, unknown> = {}) => pgRpc('adjust_save', { p_adjust: { ...base, ...o } });
    for (const o of [{ amount: 0 }, { amount: 100 }, { kind: 'makeup' }, { reason: ' ' }, { target_month: '2025-08' }, { pay_month: '2025-13' }, { contract_id: randomUUID() }, { kind: 'x' }]) bad(await save(o), INVALID);
    const id = good(await save()).id;
    good(await save({ id, amount: -200 }));
    expect((await pgRows('adjustments', { id }))[0]).toMatchObject({ amount: -200, employee_code: pgCode(1), applied: false });
    bad(await save({ kind: 'leave_clawback' }), '已確認發放');
    good(await pgRpc('adjust_delete', { p_id: id }));
    bad(await pgRpc('adjust_delete', { p_id: id }), INVALID);

    good(await pgConfirm('2025-05', [pgLine(c)]));
    good(await pgConfirm('2025-06', [pgLine(c)]));
    bad(await save({ pay_month: '2025-06' }), LOCKED);
    const leave = good(await save({ kind: 'leave_clawback', amount: -7000 })).id;
    bad(await save({ kind: 'leave_clawback', amount: -7000, pay_month: '2025-08' }), '已經登錄過');
    good(await pgConfirm('2025-07', [pgLine(c, { adjust: -7000 })]));
    bad(await save({ id: leave, kind: 'leave_clawback', amount: -1, pay_month: '2025-09' }), LOCKED);
    bad(await pgRpc('adjust_delete', { p_id: leave }), LOCKED);
  });

  test('解除鎖定：只解最後一個、要原因；之後的退款或留停扣回擋下；解除後補扣回到未套用', async () => {
    const c = await pgCreateContract(1, A);
    const adj = good(await pgRpc('adjust_save', { p_adjust: { contract_id: c.id, pay_month: '2025-06', target_month: '2025-05', amount: 300, kind: 'makeup', reason: '補發' } })).id;
    good(await pgConfirm('2025-05', [pgLine(c)]));
    good(await pgConfirm('2025-06', [pgLine(c, { adjust: 300 })]));
    const unlock = (month: string, reason = '重算') => pgRpc('month_unlock', { p_month: month, p_reason: reason });
    bad(await unlock('2025-05'), '最後一個');
    bad(await unlock('2025-06', ' '), INVALID);

    good(await pgRpc('adjust_save', { p_adjust: { contract_id: c.id, pay_month: '2025-07', target_month: '2025-06', amount: -7000, kind: 'leave_clawback', reason: '留停' } }));
    bad(await unlock('2025-06'), LOCKED);
    good(await pgRpc('adjust_delete', { p_id: (await pgRows('adjustments', { kind: 'leave_clawback' }))[0].id }));

    good(await pgRpc('contract_end', { p_id: c.id, p_end: { type: 'resigned', last_month: '2025-06', end_date: '2025-06-30', refund: { term_no: 1, amount: 14300, detail: [{ month: '2025-05', amount: 7000 }, { month: '2025-06', amount: 7300 }] } } }));
    bad(await unlock('2025-06'), '退款');
    good(await pgRpc('contract_reopen', { p_id: c.id, p_reason: '撤銷' }));
    good(await unlock('2025-06'));
    expect((await pgRows('runs')).map((r) => r.month)).toEqual(['2025-05']);
    expect(await pgRows('lines')).toHaveLength(1);
    expect((await pgRows('adjustments', { id: adj }))[0].applied).toBe(false);
    const ev = (await pgRows('events', { action: 'month_unlock' }))[0];
    expect(ev.detail).toMatchObject({ reason: '重算' });
    expect(ev.detail.lines).toHaveLength(1);
    bad(await unlock('2025-06'), INVALID);
  });

  test('終止：離職退款、免退、超額與重複終止被擋；撤銷與作廢', async () => {
    const c = await pgCreateContract(1, A);
    good(await pgConfirm('2025-05', [pgLine(c)]));
    const end = (p: Record<string, unknown>, id = c.id) => pgRpc('contract_end', { p_id: id, p_end: { type: 'resigned', last_month: '2025-06', end_date: '2025-06-15', ...p } });
    const refund = { term_no: 1, amount: 7000, detail: [{ month: '2025-05', amount: 7000 }] };
    bad(await end({ refund: { ...refund, amount: 7001 } }), '超過');
    bad(await end({ refund: { ...refund, status: 'collected' } }), INVALID);
    bad(await end({ refund: { ...refund, status: 'waived' } }), '免退');
    bad(await end({ refund: { ...refund, term_no: null } }), INVALID);
    bad(await end({ new_contract: await pgContractInput(1, A) }), INVALID);
    bad(await end({ type: 'void' }), INVALID);
    bad(await end({ last_month: '2025-03' }), INVALID);
    expect((await contract(c.id)).end_type, '失敗整筆回滾').toBeNull();
    const r = good(await end({ refund }));
    expect((await pgRows('refunds', { id: r.refund_id }))[0]).toMatchObject({ contract_id: c.id, amount: 7000, status: 'pending', term_no: 1 });
    expect(await contract(c.id)).toMatchObject({ end_type: 'resigned', last_month: '2025-06', end_date: '2025-06-15' });
    bad(await end({}), '已經結束');
    bad(await pgRpc('contract_void', { p_id: c.id, p_reason: '登錯' }), LOCKED);

    bad(await pgRpc('contract_reopen', { p_id: c.id, p_reason: '' }), INVALID);
    good(await pgRpc('refund_step', { p_id: r.refund_id, p_step: { to: 'confirmed', date: '2025-07-01' } }));
    bad(await pgRpc('contract_reopen', { p_id: c.id, p_reason: '撤銷' }), '退回待確認');
    good(await pgRpc('refund_step', { p_id: r.refund_id, p_step: { to: 'pending', reason: '退回' } }));
    good(await pgRpc('contract_reopen', { p_id: c.id, p_reason: '撤銷' }));
    expect(await contract(c.id)).toMatchObject({ end_type: null, last_month: null, end_date: null, end_info: null });
    expect(await pgRows('refunds')).toHaveLength(0);
    bad(await pgRpc('contract_reopen', { p_id: c.id, p_reason: '撤銷' }), INVALID);

    // 作廢：沒有確認明細才行
    const d = await pgCreateContract(2, B, { sign_date: '2025-06-01', start_month: '2025-06' });
    const adj = good(await pgRpc('adjust_save', { p_adjust: { contract_id: d.id, pay_month: '2025-06', target_month: '2025-06', amount: 1, kind: 'makeup', reason: 'x' } })).id;
    bad(await pgRpc('contract_void', { p_id: d.id, p_reason: '登錯' }), '補發扣回');
    good(await pgRpc('adjust_delete', { p_id: adj }));
    bad(await pgRpc('contract_void', { p_id: d.id, p_reason: ' ' }), INVALID);
    good(await pgRpc('contract_void', { p_id: d.id, p_reason: '登錯' }));
    expect(await contract(d.id)).toMatchObject({ end_type: 'void', last_month: null });
    bad(await pgRpc('contract_void', { p_id: d.id, p_reason: '登錯' }), INVALID);
    bad(await pgRpc('contract_reopen', { p_id: d.id, p_reason: 'x' }), INVALID);
    bad(await pgRpc('adjust_save', { p_adjust: { contract_id: d.id, pay_month: '2025-06', target_month: '2025-06', amount: 1, kind: 'makeup', reason: 'x' } }), '作廢');
    bad(await pgConfirm('2025-06', [pgLine(d)]), '名單內容');
    good(await pgRpc('contract_create', { p_contract: await pgContractInput(2, B) }));
  });

  test('改約與期滿改年限：同一交易建新約；缺同意、逾期通知、已發放月份被擋；有新約不可撤銷', async () => {
    const c = await pgCreateContract(1, A, { term_years: 1, monthly_amount: 5000 });
    good(await pgConfirm('2025-05', [pgLine(c)]));
    good(await pgConfirm('2025-06', [pgLine(c)]));
    const next = await pgContractInput(1, B, { sign_date: '2025-07-01', start_month: '2025-07', region_key: 'south', monthly_amount: 4000 });
    const conv = (p: Record<string, unknown> = {}) => pgRpc('contract_end', { p_id: c.id, p_end: { type: 'converted', last_month: '2025-06', end_date: '2025-06-30', info: { approval: pgApproval('改約') }, new_contract: next, ...p } });
    bad(await conv({ info: {} }), '同意經理');
    bad(await conv({ new_contract: null }), '新約');
    bad(await conv({ refund: { term_no: 1, amount: 0, detail: [] } }), INVALID);
    bad(await conv({ new_contract: { ...next, employee_code: pgCode(2) } }), '員編');
    bad(await conv({ last_month: '2025-05' }), LOCKED);
    bad(await conv({ new_contract: { ...next, monthly_amount: 1 } }), INVALID);
    expect((await contract(c.id)).end_type, '新約失敗時舊約也不動').toBeNull();
    const r = good(await conv());
    expect(await contract(r.new_contract_id)).toMatchObject({ origin: 'renegotiated', previous_contract_id: c.id, monthly_amount: 4000, end_type: null, approval: { reason: '改約' } });
    expect((await contract(c.id)).end_type).toBe('converted');
    bad(await pgRpc('contract_reopen', { p_id: c.id, p_reason: 'x' }), '已有新約');
    good(await pgRpc('contract_void', { p_id: r.new_contract_id, p_reason: '登錯' }));
    good(await pgRpc('contract_reopen', { p_id: c.id, p_reason: '重來' }));

    // 期滿：1 年約 2025-05～2026-04，通知期限 2026-03-31
    const exp = (info: Record<string, unknown>, p: Record<string, unknown> = {}) => pgRpc('contract_end', { p_id: c.id, p_end: { type: 'expired', last_month: '2026-04', end_date: '2026-04-30', info, ...p } });
    bad(await exp({}), '通知日');
    bad(await exp({ notice_date: '2026-04-01' }), '逾期');
    bad(await exp({ notice_date: '2026-03-31' }, { last_month: '2026-03' }), '尚未做滿');
    const two = await pgContractInput(1, A, { sign_date: '2026-05-01', start_month: '2026-05' });
    const e = good(await exp({ notice_date: '2026-03-31' }, { new_contract: two }));
    expect(await contract(e.new_contract_id)).toMatchObject({ origin: 'term_change', previous_contract_id: c.id, approval: null });

    const d = await pgCreateContract(2, B, { term_years: 1, monthly_amount: 5000 });
    good(await pgRpc('contract_end', { p_id: d.id, p_end: { type: 'expired', last_month: '2026-04', end_date: '2026-04-30', info: { notice_date: '2026-04-20', approval: pgApproval('逾期同意') } } }));
    expect((await contract(d.id)).end_type).toBe('expired');
  });

  test('退款流轉：依序、退回要原因、免退要經理；不可跳級', async () => {
    const c = await pgCreateContract(1, A);
    good(await pgConfirm('2025-05', [pgLine(c)]));
    const id = good(await pgRpc('contract_end', { p_id: c.id, p_end: { type: 'breach', last_month: '2025-05', end_date: '2025-05-31', refund: { term_no: 1, amount: 7000, detail: [] } } })).refund_id;
    const step = (p_step: Record<string, unknown>) => pgRpc('refund_step', { p_id: id, p_step });
    const row = async () => (await pgRows('refunds', { id }))[0];
    bad(await step({ to: 'collected', date: '2025-07-01' }), INVALID);
    bad(await step({ to: 'confirmed' }), '日期');
    bad(await step({ to: 'confirmed', date: '2099-01-01' }), '日期');
    bad(await step({ to: 'confirmed', date: 'x' }), INVALID);
    good(await step({ to: 'confirmed', date: '2025-07-02' }));
    expect(await row()).toMatchObject({ status: 'confirmed', confirmed_on: '2025-07-02', confirmed_by: adminUserId() });
    bad(await step({ to: 'waived', waiver: pgApproval() }), INVALID);
    bad(await step({ to: 'collected', date: '2025-07-01' }), '早於');
    good(await step({ to: 'collected', date: '2025-07-10' }));
    bad(await step({ to: 'pending', reason: 'x' }), INVALID);
    bad(await step({ to: 'confirmed' }), '原因');
    good(await step({ to: 'confirmed', reason: '收錯' }));
    expect(await row()).toMatchObject({ status: 'confirmed', collected_on: null, collected_by: null, confirmed_on: '2025-07-02' });
    good(await step({ to: 'pending', reason: '重核' }));
    bad(await step({ to: 'waived' }), '免退');
    good(await step({ to: 'waived', waiver: pgApproval('免退') }));
    expect(await row()).toMatchObject({ status: 'waived', confirmed_on: null, amount: 7000, waiver: { reason: '免退' } });
    bad(await step({ to: 'confirmed', date: '2025-07-02' }), INVALID);
    good(await step({ to: 'pending', reason: '撤回免退' }));
    expect((await row()).waiver).toBeNull();
    expect(await pgRows('events', { action: 'refund_step' })).toHaveLength(6);
    bad(await pgRpc('refund_step', { p_id: randomUUID(), p_step: { to: 'confirmed', date: '2025-07-02' } }), INVALID);
  });

  test('匯入：整批單一交易、任一列錯誤全部回滾；匯入月份不可解鎖；有資料後不可再匯入', async () => {
    const rate = await pgSeedRateId();
    const c1 = await pgContractInput(1, A, { id: randomUUID(), rate_id: null, sign_date: null, schedule_override: { '2025-06': 1000 }, end_type: null });
    const c2 = await pgContractInput(2, B, { id: randomUUID(), end_type: 'resigned', last_month: '2025-05', end_date: '2025-05-31', end_info: {}, rate_id: rate });
    const lines = [{ month: '2025-05', ...pgLine(c1) }, { month: '2025-05', ...pgLine(c2) }, { month: '2025-06', ...pgLine(c1, { base: 1000 }) }];
    const payload = {
      through: '2025-06', contracts: [c1, c2], lines,
      runs: [{ month: '2025-05', people: 2, total: 14000 }, { month: '2025-06', people: 1, total: 1000 }],
      adjustments: [{ contract_id: c1.id, pay_month: '2025-07', target_month: '2025-06', amount: 4000, kind: 'makeup', reason: '補發' }],
      refunds: [{ contract_id: c2.id, term_no: 1, amount: 7000, detail: [], status: 'collected', confirmed_on: '2025-06-10' }],
    };
    const imp = (p: Record<string, unknown> = {}) => pgRpc('import', { p_payload: { ...payload, ...p } });
    const v = await pgVersion();
    for (const p of [
      { through: '2099-01' }, { through: '2025-07' }, { runs: [payload.runs[1]] }, { runs: [{ ...payload.runs[0], total: 1 }, payload.runs[1]] },
      { lines: [...lines.slice(0, 2), { ...lines[2], amount: 1 }] }, { lines: [...lines, { ...lines[0], month: '2025-04' }] },
      { adjustments: [{ ...payload.adjustments[0], contract_id: randomUUID() }] },
      { refunds: [{ ...payload.refunds[0], status: 'x' }] },
      { contracts: [c1, c2, { ...c1, id: randomUUID() }] },
      { refunds: null },
    ]) bad(await imp(p), INVALID);
    for (const t of ['contracts', 'runs', 'lines', 'adjustments', 'refunds', 'events']) expect(await pgRows(t), `${t} 全部回滾`).toHaveLength(0);
    expect(await pgVersion()).toBe(v);

    expect(good(await imp())).toMatchObject({ contracts: 2, runs: 2, lines: 3, adjustments: 1, refunds: 1, through: '2025-06', version: v + 1 });
    expect((await pgRows('state'))[0].imported_through).toBe('2025-06');
    expect((await pgRows('runs')).every((r) => r.source === 'import')).toBe(true);
    expect((await contract(c1.id))).toMatchObject({ origin: 'import', sign_date: null, schedule_override: { '2025-06': 1000 } });
    expect((await pgRows('adjustments'))[0]).toMatchObject({ applied: false, employee_code: pgCode(1) });
    bad(await pgRpc('month_unlock', { p_month: '2025-06', p_reason: 'x' }), LOCKED);
    bad(await imp(), LOCKED);
    good(await pgConfirm('2025-07', [pgLine(c1, { adjust: 4000 })]));
  });

  test('匯入：已有合約就不能匯入', async () => {
    await pgCreateContract(1, A);
    bad(await pgRpc('import', { p_payload: { through: '2025-05', contracts: [], runs: [], lines: [], adjustments: [], refunds: [] } }), LOCKED);
  });

  test('作廢的合約不擋匯入、不鎖金額表版本', async () => {
    const extra = { effective_from: '2030-01-01', renewal_use_new: false, regions: PG_REGIONS };
    const rateId = good(await pgRpc('rate_save', { p_rate: extra })).id;
    const c = await pgCreateContract(1, A, { rate_id: rateId, sign_date: '2030-01-01', start_month: '2030-01' });
    good(await pgRpc('contract_void', { p_id: c.id, p_reason: '試建' }));
    good(await pgRpc('rate_save', { p_rate: { ...extra, id: rateId, note: '改過' } }));
    good(await pgRpc('rate_delete', { p_id: rateId }));
    expect(await contract(c.id)).toMatchObject({ end_type: 'void', rate_id: null });

    const c1 = await pgContractInput(1, A, { id: randomUUID(), rate_id: null, sign_date: null, end_type: null });
    const payload = { through: '2025-05', contracts: [c1], runs: [{ month: '2025-05', people: 1, total: 7000 }], lines: [{ month: '2025-05', ...pgLine(c1) }], adjustments: [], refunds: [] };
    expect(good(await pgRpc('import', { p_payload: payload }))).toMatchObject({ contracts: 1 });
  });

  test('違約終止：日期不可早於簽約日或在未來；所屬月份之後已有發放就擋下', async () => {
    const c = await pgCreateContract(1, A);
    good(await pgConfirm('2025-05', [pgLine(c)]));
    good(await pgConfirm('2025-06', [pgLine(c)]));
    const breach = (p: Record<string, unknown>) => pgRpc('contract_end', { p_id: c.id, p_end: { type: 'breach', last_month: '2025-06', end_date: '2025-06-30', ...p } });
    bad(await breach({ end_date: '2025-04-30' }), '不可早於簽約日');
    bad(await breach({ end_date: '2099-01-01' }), '未來');
    bad(await breach({ last_month: '2025-05', end_date: '2025-05-31' }), LOCKED);
    good(await breach({}));
  });

  test('期滿結束後的順延月份：有留停紀錄才可確認', async () => {
    const make = async (n: number) => pgCreateContract(n, A, { term_years: 1, monthly_amount: 5000 });
    const c = await make(1);
    const expire = (id: string) => pgRpc('contract_end', { p_id: id, p_end: { type: 'expired', last_month: '2026-04', end_date: '2026-04-30', info: { notice_date: '2026-03-01', term_no: 1 } } });
    good(await expire(c.id));
    bad(await pgConfirm('2026-05', [pgLine(c)]), '名單內容');
    good(await pgConfirm('2026-04', [pgLine(c, { status: 'paused', base: 0 })]));
    good(await pgConfirm('2026-05', [pgLine(c)]));
  });

  test('期滿改年限的新約：順延時起算月往後，提前縮回時可早於登錄的起算月', async () => {
    const c = await pgCreateContract(1, A, { term_years: 1, monthly_amount: 5000 });
    const two = await pgContractInput(1, A, { sign_date: '2026-06-01', start_month: '2026-06' });
    const made = good(await pgRpc('contract_end', { p_id: c.id, p_end: { type: 'expired', last_month: '2026-05', end_date: '2026-05-31', info: { notice_date: '2026-03-01' }, new_contract: two } }));
    const next = { ...two, id: made.new_contract_id };
    bad(await pgConfirm('2026-04', [pgLine(next)]), '名單內容');
    good(await pgConfirm('2026-05', [pgLine(next)]));
  });

  test('一般角色（anon、登入者）：不能讀表、不能執行函式、不能讀寫儲存桶', async () => {
    await pgCreateContract(1, A);
    const up = await adminDb().storage.from(PG_BUCKET).upload('pg01/a.pdf', Buffer.from('%PDF-1.4'), { contentType: 'application/pdf' });
    expect(up.error).toBeNull();
    for (const signedIn of [false, true]) {
      const client = await pgPublicClient(signedIn);
      for (const t of ['state', 'rates', 'contracts', 'runs', 'lines', 'adjustments', 'refunds', 'events']) {
        const r = await client.from(`pharmacist_guarantee_${t}`).select('*').limit(1);
        expect(msg(r), `${t} ${signedIn}`).toContain('permission denied');
      }
      const id = randomUUID();
      const calls: [string, Record<string, unknown>][] = [
        ['rate_save', { p_rate: {} }], ['rate_delete', { p_id: id }], ['contract_create', { p_contract: {} }], ['contract_update', { p_id: id, p_patch: {} }],
        ['contract_end', { p_id: id, p_end: {} }], ['contract_reopen', { p_id: id, p_reason: 'x' }], ['contract_void', { p_id: id, p_reason: 'x' }],
        ['adjust_save', { p_adjust: {} }], ['adjust_delete', { p_id: id }], ['month_confirm', { p_month: '2025-05', p_lines: [], p_people: 0, p_total: 0 }],
        ['month_unlock', { p_month: '2025-05', p_reason: 'x' }], ['refund_step', { p_id: id, p_step: {} }], ['import', { p_payload: {} }],
      ];
      for (const [fn, args] of calls) {
        const r = await client.rpc(`workspace_pg_${fn}`, { p_actor: id, p_expected_version: 1, ...args });
        expect(msg(r), `${fn} ${signedIn}`).toContain('permission denied');
      }
      expect((await client.storage.from(PG_BUCKET).download('pg01/a.pdf')).error).not.toBeNull();
      expect((await client.storage.from(PG_BUCKET).upload('pg01/b.pdf', Buffer.from('%PDF-1.4'), { contentType: 'application/pdf' })).error).not.toBeNull();
    }
  });
});
