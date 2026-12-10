import { describe, expect, it } from 'vitest';
import { BILL_LOCK_FIELDS, EXCLUDED_LABELS, UTILITY_ERROR_HINTS, autoPickBills, billEligibility, excludedStats, lockedFields, utilityErrorMessage } from '../../../lib/workspace/general-affairs/utility-payment-rules';
import { UTILITY_BILL_CODE_MESSAGES } from '../../../lib/workspace/general-affairs/utility-bill-messages';

// ga-ub-buyer-split：帳單能不能請款多一條「買受人相同」（放最後，與資料庫 ga_pay_ub_eligible 逐條對齊）。
const V = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ok = { id: 'b1', payee_vendor_id: V, billing_month: '2038-03-01', paid_at: null, amount: 1000, buyer_company_id: A };
const ctx = { vendorId: V, month: '2038-03' };

describe('billEligibility 買受人', () => {
  it('requestBuyerId 沒給（undefined）＝預覽，不檢查', () => {
    expect(billEligibility(ok, ctx)).toEqual({ eligible: true });
    expect(billEligibility({ ...ok, buyer_company_id: B }, ctx)).toEqual({ eligible: true });
  });
  it('買受人相同可請款；不同回 BILL_BUYER_MISMATCH 並寫出雙方名稱', () => {
    expect(billEligibility(ok, { ...ctx, requestBuyerId: A })).toEqual({ eligible: true });
    const r = billEligibility({ ...ok, buyer_company_id: B }, { ...ctx, requestBuyerId: A, billBuyerName: '百福新豐', requestBuyerName: '富康活力' });
    expect(r).toMatchObject({ eligible: false, code: 'BILL_BUYER_MISMATCH' });
    expect((r as { message: string }).message).toBe('買受人不同：這筆帳單是「百福新豐」，這張請款單是「富康活力」（請款時系統會依買受人分成不同請款單）');
  });
  it('NULL＝公司預設：兩邊都是 NULL 相符；一邊 NULL 另一邊是預設公司也相符；沒有預設公司時 NULL 對有值不相符', () => {
    expect(billEligibility({ ...ok, buyer_company_id: null }, { ...ctx, requestBuyerId: null })).toEqual({ eligible: true });
    expect(billEligibility({ ...ok, buyer_company_id: null }, { ...ctx, requestBuyerId: A, defaultBuyerId: A })).toEqual({ eligible: true });
    expect(billEligibility({ ...ok, buyer_company_id: A }, { ...ctx, requestBuyerId: null, defaultBuyerId: A })).toEqual({ eligible: true });
    expect(billEligibility({ ...ok, buyer_company_id: null }, { ...ctx, requestBuyerId: B, defaultBuyerId: A })).toMatchObject({ code: 'BILL_BUYER_MISMATCH' });
    expect(billEligibility({ ...ok, buyer_company_id: null }, { ...ctx, requestBuyerId: A })).toMatchObject({ code: 'BILL_BUYER_MISMATCH' });
  });
  it('買受人檢查排在最後：其他不可請款原因優先', () => {
    const c = { ...ctx, requestBuyerId: A };
    const mismatch = { ...ok, buyer_company_id: B };
    expect(billEligibility({ ...mismatch, deleted_at: '2038-01-01' }, c)).toMatchObject({ code: 'BILL_DELETED' });
    expect(billEligibility({ ...mismatch, payee_vendor_id: null }, c)).toMatchObject({ code: 'BILL_NO_PAYEE' });
    expect(billEligibility({ ...mismatch, payee_vendor_id: 'other' }, c)).toMatchObject({ code: 'BILL_PAYEE_MISMATCH' });
    expect(billEligibility({ ...mismatch, billing_month: '2038-04-01' }, c)).toMatchObject({ code: 'BILL_MONTH_MISMATCH' });
    expect(billEligibility({ ...mismatch, paid_at: '2038-03-05' }, c)).toMatchObject({ code: 'BILL_ALREADY_PAID' });
    expect(billEligibility({ ...mismatch, amount: 0 }, c)).toMatchObject({ code: 'BILL_AMOUNT_INVALID' });
    expect(billEligibility(mismatch, { ...c, otherRequestNo: 'PY-1' })).toMatchObject({ code: 'BILL_IN_OTHER_REQUEST' });
  });
  it('autoPickBills／excludedStats 帶請款單買受人時只挑相符的、統計「買受人不同」', () => {
    const bills = [{ ...ok, id: 'x1' }, { ...ok, id: 'x2', buyer_company_id: B }, { ...ok, id: 'x3', buyer_company_id: B }];
    expect(autoPickBills(bills, { ...ctx, requestBuyerId: B })).toEqual(['x2', 'x3']);
    expect(autoPickBills(bills, ctx)).toEqual(['x1', 'x2', 'x3']);
    expect(excludedStats(bills, { ...ctx, requestBuyerId: A })).toEqual({ BILL_BUYER_MISMATCH: 2 });
  });
});

describe('文字與鎖定欄位', () => {
  it('排除原因標籤、錯誤提示、錯誤代碼白話', () => {
    expect(EXCLUDED_LABELS.BILL_BUYER_MISMATCH).toBe('買受人不同');
    expect(UTILITY_ERROR_HINTS.BILL_BUYER_MISMATCH).toContain('重新建立');
    expect(utilityErrorMessage('BILL_BUYER_MISMATCH', '買受人不同：x')).toContain('系統會依買受人自動分單');
    for (const code of ['BILL_BUYER_MISMATCH', 'BUYER_NOT_FOUND', 'BUYER_BY_BILLS', 'TOO_MANY_BUYERS', 'STORE_ALREADY_MAPPED', 'TOO_MANY_STORES']) expect(UTILITY_BILL_CODE_MESSAGES[code], code).toBeTruthy();
  });
  it('已送出、已付款的請款單內，帳單買受人鎖定（草稿不鎖）', () => {
    expect(BILL_LOCK_FIELDS).toContain('buyer_company_id');
    expect(lockedFields({ status: 'PENDING_SIGN' })).toContain('buyer_company_id');
    expect(lockedFields({ status: 'PAID', auto_mark_paid: true })).toEqual([...BILL_LOCK_FIELDS, 'paid_at']);
    expect(lockedFields({ status: 'DRAFT' })).toEqual([]);
  });
});
