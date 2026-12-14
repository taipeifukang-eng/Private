import { describe, expect, it } from 'vitest';
import {
  ALL_PRIORITIES, COST_ROW_KEYS, STORE_PRIORITIES, allowedPriorities, claimBlockReason, costStateOf, groupClaimRows, isCostMissing, isOverQuote, isOverdue, isPinned, maskWorkOrderRequest,
  metadataHasCost, overQuoteReasonMissing, payLightOf, sortWorkOrders, splitFeeAmount, stripCostFields, stripHistoryCost, validateCostSetPayload, validateFeePayload, validatePaymentCreatePayload,
  validatePriorityPayload, validateSchedulePayload, warrantyBlocksActual, warrantyLabel, warrantyStateOf, workOrderCostAbilities, WoCostInputError,
} from '@/lib/workspace/general-affairs/work-order-cost-rules';

// 第二批 F 組：工單維修金額與轉請款規則（純函式）。與資料庫 ga_wo_warranty_state／ga_wo_cost_state／ga_wo_claim_block_reason／ga_wo_pay_light 逐條對齊。
const U = '3f2b1c4e-5d6a-4b7c-8d9e-0a1b2c3d4e5f';
const V = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const has = (...codes: string[]) => ({ has: (c: string) => codes.includes(c) });
const throwsMsg = (fn: () => unknown, part: string) => { try { fn(); } catch (e) { expect(e).toBeInstanceOf(WoCostInputError); expect((e as Error).message).toContain(part); return; } throw new Error('應該丟錯'); };

describe('金額權限', () => {
  it('看＝view 或 manage；填＝manage；轉請款＝看金額＋請款管理（缺什麼講清楚）', () => {
    const none = workOrderCostAbilities(has('general_affairs.work_order.update'));
    expect(none).toEqual({ canView: false, canManage: false, canClaim: false, claimMissing: ['看工單維修金額', '請款管理'] });
    expect(workOrderCostAbilities(has('general_affairs.work_order_cost.view')).canView).toBe(true);
    expect(workOrderCostAbilities(has('general_affairs.work_order_cost.manage')).canView).toBe(true);
    const claim = workOrderCostAbilities(has('general_affairs.work_order_cost.view', 'general_affairs.purchase_payment.manage'));
    expect(claim.canClaim).toBe(true);
    expect(claim.canManage).toBe(false);
    expect(workOrderCostAbilities(has('general_affairs.work_order_cost.view')).claimMissing).toEqual(['請款管理']);
    expect(workOrderCostAbilities(has('general_affairs.purchase_payment.manage')).claimMissing).toEqual(['看工單維修金額']);
  });
});

describe('保固內外三態（只是提示，無法判斷不可寫成已過保）', () => {
  it('提出日對比保固到期日；到期當天仍算保固內', () => {
    expect(warrantyStateOf('2027-01-01', '2026-12-01')).toBe('IN');
    expect(warrantyStateOf('2026-12-01', '2026-12-01')).toBe('IN');
    expect(warrantyStateOf('2026-11-30', '2026-12-01')).toBe('OUT');
  });
  it('沒設備、沒保固日、格式錯一律無法判斷', () => {
    expect(warrantyStateOf(null, '2026-12-01')).toBe('UNKNOWN');
    expect(warrantyStateOf(undefined, '2026-12-01')).toBe('UNKNOWN');
    expect(warrantyStateOf('2027-01-01', null)).toBe('UNKNOWN');
    expect(warrantyStateOf('abc', '2026-12-01')).toBe('UNKNOWN');
    expect(warrantyLabel('UNKNOWN')).toBe('無法判斷');
    expect(warrantyLabel('x')).toBe('無法判斷');
    expect(warrantyLabel('IN')).toBe('保固內');
    expect(warrantyLabel('OUT')).toBe('保固外');
    expect(warrantyLabel('UNKNOWN')).not.toContain('過保');
  });
  it('保固內：沒勾仍收費就不能填實際金額', () => {
    expect(warrantyBlocksActual('IN', false)).toBe(true);
    expect(warrantyBlocksActual('IN', true)).toBe(false);
    expect(warrantyBlocksActual('OUT', false)).toBe(false);
    expect(warrantyBlocksActual('UNKNOWN', false)).toBe(false);
  });
});

describe('含稅別換算與金額驗證（整數新台幣、未稅＋稅額＝總額）', () => {
  it('含稅／未稅／免稅', () => {
    expect(splitFeeAmount(1050, 'INCLUDED')).toEqual({ amount_untaxed: 1000, tax_amount: 50, amount_total: 1050 });
    expect(splitFeeAmount(1000, 'EXCLUDED')).toEqual({ amount_untaxed: 1000, tax_amount: 50, amount_total: 1050 });
    expect(splitFeeAmount(1000, 'EXEMPT')).toEqual({ amount_untaxed: 1000, tax_amount: 0, amount_total: 1000 });
    for (const n of [1, 7, 99, 1234, 56789]) for (const m of ['INCLUDED', 'EXCLUDED', 'EXEMPT'] as const) {
      const r = splitFeeAmount(n, m);
      expect(r.amount_untaxed + r.tax_amount).toBe(r.amount_total);
    }
    expect(splitFeeAmount(-5, 'INCLUDED').amount_total).toBe(0);
  });
  it('費用輸入：新增要 kind；金額兩種寫法；總額 0 擋；小數擋；超大擋', () => {
    const ok = validateFeePayload({ kind: 'actual', vendor_id: V, item_name: ' 工資 ', amount: 1050, tax_mode: 'included' });
    expect(ok).toEqual({ kind: 'ACTUAL', vendor_id: V, item_name: '工資', amount_untaxed: 1000, tax_amount: 50 });
    expect(validateFeePayload({ id: U, vendor_id: V, item_name: 'x', amount_untaxed: 100, tax_amount: 5, note: ' 備註 ' })).toEqual({ id: U, vendor_id: V, item_name: 'x', amount_untaxed: 100, tax_amount: 5, note: '備註' });
    throwsMsg(() => validateFeePayload({ kind: 'BAD', vendor_id: V, item_name: 'x', amount_untaxed: 1 }), '報價或實際金額');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: '', item_name: 'x', amount_untaxed: 1 }), '廠商');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: V, item_name: '', amount_untaxed: 1 }), '項目名稱');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: V, item_name: 'x', amount_untaxed: 0, tax_amount: 0 }), '大於 0');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: V, item_name: 'x', amount_untaxed: 10.5 }), '正整數');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: V, item_name: 'x', amount_untaxed: -1 }), '正整數');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: V, item_name: 'x', amount_untaxed: 1_000_000_000 }), '太大');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: V, item_name: 'x', amount: 100 }), '含稅別');
    throwsMsg(() => validateFeePayload({ kind: 'ACTUAL', vendor_id: V, item_name: 'x'.repeat(101), amount_untaxed: 1 }), '不可超過');
    throwsMsg(() => validateFeePayload({ id: 'nope', vendor_id: V, item_name: 'x', amount_untaxed: 1 }), '識別碼');
  });
  it('費用設定：勾保固內仍收費必須寫原因；沒有要改的內容擋', () => {
    expect(validateCostSetPayload({ no_cost: true })).toEqual({ no_cost: true });
    expect(validateCostSetPayload({ warranty_charge: true, warranty_charge_reason: ' 人為損壞 ' })).toEqual({ warranty_charge: true, warranty_charge_reason: '人為損壞' });
    expect(validateCostSetPayload({ warranty_charge: false })).toEqual({ warranty_charge: false });
    expect(validateCostSetPayload({ over_quote_reason: null })).toEqual({ over_quote_reason: null });
    throwsMsg(() => validateCostSetPayload({ warranty_charge: true }), '必須寫原因');
    throwsMsg(() => validateCostSetPayload({ no_cost: 'yes' }), '格式錯誤');
    throwsMsg(() => validateCostSetPayload({}), '沒有要修改');
  });
});

describe('超報價與待補金額', () => {
  it('實際高於報價（報價要大於 0）必填原因；不擋、不需核准', () => {
    expect(isOverQuote(1000, 1200)).toBe(true);
    expect(isOverQuote(1000, 1000)).toBe(false);
    expect(isOverQuote(0, 500)).toBe(false);
    expect(overQuoteReasonMissing(1000, 1200, '')).toBe(true);
    expect(overQuoteReasonMissing(1000, 1200, '  ')).toBe(true);
    expect(overQuoteReasonMissing(1000, 1200, '多換零件')).toBe(false);
    expect(overQuoteReasonMissing(1000, 900, '')).toBe(false);
  });
  it('實際金額狀態：有實際費用＞無對外費用＞保固內預設 0＞待補金額', () => {
    expect(costStateOf({ actualCount: 1, noCost: true, warrantyState: 'IN', warrantyCharge: false })).toBe('FILLED');
    expect(costStateOf({ actualCount: 0, noCost: true, warrantyState: 'OUT', warrantyCharge: false })).toBe('NO_COST');
    expect(costStateOf({ actualCount: 0, noCost: false, warrantyState: 'IN', warrantyCharge: false })).toBe('WARRANTY_ZERO');
    expect(costStateOf({ actualCount: 0, noCost: false, warrantyState: 'IN', warrantyCharge: true })).toBe('UNFILLED');
    expect(costStateOf({ actualCount: 0, noCost: false, warrantyState: 'UNKNOWN', warrantyCharge: false })).toBe('UNFILLED');
  });
  it('待補金額：已完成、非舊工單、狀態待補金額', () => {
    expect(isCostMissing({ status: 'COMPLETED', claimLocked: false, costState: 'UNFILLED' })).toBe(true);
    expect(isCostMissing({ status: 'COMPLETED', claimLocked: true, costState: 'UNFILLED' })).toBe(false);
    expect(isCostMissing({ status: 'PROCESSING', claimLocked: false, costState: 'UNFILLED' })).toBe(false);
    expect(isCostMissing({ status: 'COMPLETED', claimLocked: false, costState: 'NO_COST' })).toBe(false);
    expect(isCostMissing({ status: 'COMPLETED', claimLocked: false, costState: 'WARRANTY_ZERO' })).toBe(false);
  });
});

describe('可請款判斷與請款燈號', () => {
  const base = { status: 'COMPLETED', cost_claim_locked: false, actual_count: 1, quote_total: 0, actual_total: 500 };
  it('只有已完成、非舊工單、有實際金額、超報價有原因才可請款', () => {
    expect(claimBlockReason(base)).toBeNull();
    expect(claimBlockReason({ ...base, status: 'PROCESSING' })).toContain('還沒完成');
    expect(claimBlockReason({ ...base, cost_claim_locked: true })).toContain('舊工單');
    expect(claimBlockReason({ ...base, actual_count: 0 })).toContain('實際金額');
    expect(claimBlockReason({ ...base, quote_total: 100, actual_total: 500 })).toContain('原因');
    expect(claimBlockReason({ ...base, quote_total: 100, actual_total: 500, over_quote_reason: '加料' })).toBeNull();
  });
  it('燈號：沒費用＝NA；都沒占用＝未請款；有占用有沒占用＝部分；全占用且全付款＝已付款；全占用沒付款＝已進請款單', () => {
    expect(payLightOf([])).toBe('NA');
    expect(payLightOf([{ holdStatus: null }, { holdStatus: null }])).toBe('NONE');
    expect(payLightOf([{ holdStatus: 'DRAFT' }, { holdStatus: null }])).toBe('PARTIAL');
    expect(payLightOf([{ holdStatus: 'PAID' }, { holdStatus: 'PAID' }])).toBe('PAID');
    expect(payLightOf([{ holdStatus: 'PENDING_SIGN' }, { holdStatus: 'RETURNED' }])).toBe('IN_REQUEST');
    expect(payLightOf([{ holdStatus: 'PAID' }, { holdStatus: 'SENT_TO_FINANCE' }])).toBe('PARTIAL');
  });
  it('分組：同廠商＋同買受人才合併（順序＝第一次出現）', () => {
    const rows = [
      { vendor_id: 'v1', buyer_company_id: 'b1', amount_total: 100 },
      { vendor_id: 'v1', buyer_company_id: 'b2', amount_total: 200 },
      { vendor_id: 'v2', buyer_company_id: 'b1', amount_total: 50 },
      { vendor_id: 'v1', buyer_company_id: 'b1', amount_total: 25 },
      { vendor_id: 'v1', amount_total: 5 },
    ];
    const g = groupClaimRows(rows);
    expect(g.map((x) => [x.vendor_id, x.buyer_company_id, x.amount_total, x.rows.length])).toEqual([['v1', 'b1', 125, 2], ['v1', 'b2', 200, 1], ['v2', 'b1', 50, 1], ['v1', null, 5, 1]]);
  });
  it('轉請款輸入：每組有廠商與明細、同一筆費用不能出現兩次、最多 20 組', () => {
    const line = (fee: string) => ({ fee_id: fee, usage_unit_type: 'STORE', usage_unit_id: U });
    expect(validatePaymentCreatePayload({ groups: [{ vendor_id: V, lines: [line(U)] }] }).groups[0]).toMatchObject({ vendor_id: V, buyer_company_id: null });
    expect(validatePaymentCreatePayload({ groups: [{ vendor_id: V, buyer_company_id: U, expected_pay_date: '2026-12-31', notes: ' 備 ', lines: [line(U)] }] }).groups[0]).toMatchObject({ buyer_company_id: U, expected_pay_date: '2026-12-31', notes: '備' });
    throwsMsg(() => validatePaymentCreatePayload({}), '至少選擇一組');
    throwsMsg(() => validatePaymentCreatePayload({ groups: [] }), '至少選擇一組');
    throwsMsg(() => validatePaymentCreatePayload({ groups: [{ vendor_id: '', lines: [line(U)] }] }), '缺少廠商');
    throwsMsg(() => validatePaymentCreatePayload({ groups: [{ vendor_id: V, lines: [] }] }), '明細');
    throwsMsg(() => validatePaymentCreatePayload({ groups: [{ vendor_id: V, lines: [line(U), line(U)] }] }), '只能選一次');
    throwsMsg(() => validatePaymentCreatePayload({ groups: [{ vendor_id: V, lines: [line('x')] }] }), '識別碼');
    throwsMsg(() => validatePaymentCreatePayload({ groups: [{ vendor_id: V, expected_pay_date: '12/31', lines: [line(U)] }] }), '預計付款日');
    throwsMsg(() => validatePaymentCreatePayload({ groups: Array.from({ length: 21 }, () => ({ vendor_id: V, lines: [line(crypto.randomUUID())] })) }), '最多 20 組');
  });
});

describe('急迫程度與預計完工日', () => {
  it('門市只能一般／緊急；總務四級；緊急必填原因', () => {
    expect(STORE_PRIORITIES).toEqual(['normal', 'urgent']);
    expect(ALL_PRIORITIES).toEqual(['low', 'normal', 'high', 'urgent']);
    expect(allowedPriorities(false)).toEqual(['normal', 'urgent']);
    expect(allowedPriorities(true)).toEqual(['low', 'normal', 'high', 'urgent']);
    expect(validatePriorityPayload({}, false)).toEqual({ priority: 'normal' });
    expect(validatePriorityPayload({ priority: 'urgent', urgent_reason: ' 冷藏櫃停擺 ' }, false)).toEqual({ priority: 'urgent', urgent_reason: '冷藏櫃停擺' });
    expect(validatePriorityPayload({ priority: 'high', urgent_reason: '不該留' }, true)).toEqual({ priority: 'high' });
    throwsMsg(() => validatePriorityPayload({ priority: 'urgent' }, false), '必須寫一句原因');
    throwsMsg(() => validatePriorityPayload({ priority: 'high' }, false), '只能選');
    throwsMsg(() => validatePriorityPayload({ priority: 'low' }, false), '只能選');
    throwsMsg(() => validatePriorityPayload({ priority: 'weird' }, true), '只能是');
    throwsMsg(() => validatePriorityPayload({ priority: 'urgent', urgent_reason: 'x'.repeat(201) }, true), '不可超過');
  });
  it('總務調整：優先度與預計完工日可單獨送；日期格式；清空', () => {
    expect(validateSchedulePayload({ priority: 'high' })).toEqual({ priority: 'high' });
    expect(validateSchedulePayload({ expected_done_date: '2026-12-31' })).toEqual({ expected_done_date: '2026-12-31' });
    expect(validateSchedulePayload({ expected_done_date: '' })).toEqual({ expected_done_date: null });
    expect(validateSchedulePayload({ expected_done_date: null })).toEqual({ expected_done_date: null });
    expect(validateSchedulePayload({ priority: 'urgent', urgent_reason: '漏水' })).toEqual({ priority: 'urgent', urgent_reason: '漏水' });
    throwsMsg(() => validateSchedulePayload({ expected_done_date: '2026/12/31' }), '格式錯誤');
    throwsMsg(() => validateSchedulePayload({ priority: 'x' }), '只能是');
    throwsMsg(() => validateSchedulePayload({}), '沒有要修改');
  });
  it('逾期與置頂：預計完工日早於今天且未完成才逾期；緊急且未完成才置頂；排序同資料庫', () => {
    expect(isOverdue('2026-12-08', 'ACCEPTED', '2026-12-09')).toBe(true);
    expect(isOverdue('2026-12-09', 'ACCEPTED', '2026-12-09')).toBe(false);
    expect(isOverdue('2026-12-08', 'COMPLETED', '2026-12-09')).toBe(false);
    expect(isOverdue(null, 'ACCEPTED', '2026-12-09')).toBe(false);
    expect(isPinned('urgent', 'PROCESSING')).toBe(true);
    expect(isPinned('urgent', 'COMPLETED')).toBe(false);
    expect(isPinned('high', 'PROCESSING')).toBe(false);
    const rows = [
      { id: 'a', priority: 'normal', status: 'ACCEPTED', reported_at: '2026-12-03' },
      { id: 'b', priority: 'urgent', status: 'COMPLETED', reported_at: '2026-12-09' },
      { id: 'c', priority: 'urgent', status: 'PROCESSING', reported_at: '2026-12-01' },
      { id: 'd', priority: 'normal', status: 'ACCEPTED', reported_at: '2026-12-05' },
    ];
    expect(sortWorkOrders(rows).map((r) => r.id)).toEqual(['c', 'b', 'd', 'a']);
  });
});

describe('伺服端遮蔽（第二道防線）', () => {
  const row = { id: 'w', title: 't', priority: 'normal', warranty_state: 'IN', expected_done_date: '2026-12-20', vendor_id: V, vendor_name: '廠商', cost_state: 'FILLED', quote_total: 1, actual_total: 2, pay_light: 'NONE', cost_claim_locked: false, over_quote: false, cost_missing: false, actual_cost: 9, cost: { a: 1 } };
  it('沒有金額權限：所有金額與廠商鍵移除，一般欄位保留', () => {
    const out = stripCostFields(row, false);
    for (const k of COST_ROW_KEYS) expect(k in out, k).toBe(false);
    expect('cost' in out).toBe(false);
    expect('actual_cost' in out).toBe(false);
    expect(out).toMatchObject({ id: 'w', title: 't', warranty_state: 'IN', expected_done_date: '2026-12-20' });
    expect(stripCostFields(row, true)).toBe(row);
  });
  it('維修履歷：每列實際金額與累計金額一起移除', () => {
    const data = { rows: [{ id: 1, actual_cost: 5 }, { id: 2 }], total: 2, cumulative_cost: 5 };
    expect(stripHistoryCost(data, false)).toEqual({ rows: [{ id: 1 }, { id: 2 }], total: 2 });
    expect(stripHistoryCost(data, true)).toBe(data);
  });
  it('請款單：沒有金額權限時工單明細移除並標記遮蔽；其他來源不動', () => {
    expect(maskWorkOrderRequest({ source: 'WORK_ORDER', wo_lines: [{}], x: 1 }, false)).toEqual({ source: 'WORK_ORDER', x: 1, wo_lines_masked: true });
    expect(maskWorkOrderRequest({ source: 'WORK_ORDER', wo_lines: [{}] }, true).wo_lines).toHaveLength(1);
    const p = { source: 'PURCHASE', lines: [{}] };
    expect(maskWorkOrderRequest(p, false)).toBe(p);
  });
  it('時間軸 metadata 不可含金額與廠商', () => {
    expect(metadataHasCost({ pr_no: 'PY-1' })).toBe(false);
    expect(metadataHasCost({ amount_total: 1 })).toBe(true);
    expect(metadataHasCost({ vendor_id: 'x' })).toBe(true);
    expect(metadataHasCost(null)).toBe(false);
  });
});
