import { describe, expect, it } from 'vitest';
import {
  applyBaseBuyer, applyIdentifierBuyer, buyerHint, buyerLabel, groupBillsByBuyer, hasReportFilters, parseReportFilters, pickBuyerField, reportFileSuffix, reportFilterArgs, reportFilterNote,
  draftBuyerLockedText, identStoreMismatchText, splitPreviewText, validateUtilityBatchPayload, type BuyerLite, type BuyerState,
} from '../../../lib/workspace/general-affairs/utility-buyer-rules';

// ga-ub-buyer-split：帳單表單買受人自動帶入優先序、依買受人分組與預覽、一次建立多張的輸入驗證、帳單儲存欄位、報表篩選參數。
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const U4 = '44444444-4444-4444-8444-444444444444';
const store: BuyerLite = { company_id: U2, name: '百福新豐活力藥局', tax_id: '90000002' };
const def: BuyerLite = { company_id: U1, name: '富康活力醫藥股份有限公司', tax_id: '90000001' };
const ids = [U1, U2, U3];
const none: BuyerState = { value: '', source: 'none' };

describe('applyBaseBuyer：門市預設 ＞ 公司預設；手動與由號碼帶出的不覆蓋', () => {
  it('有門市預設用門市預設；沒有用公司預設；兩者都沒有維持沒有', () => {
    expect(applyBaseBuyer(none, store, def, ids)).toEqual({ value: U2, source: 'store' });
    expect(applyBaseBuyer(none, null, def, ids)).toEqual({ value: U1, source: 'default' });
    expect(applyBaseBuyer(none, null, null, ids)).toEqual(none);
  });
  it('手動選過、由號碼帶出的不被覆蓋', () => {
    const manual: BuyerState = { value: U3, source: 'manual' };
    const ident: BuyerState = { value: U3, source: 'ident' };
    expect(applyBaseBuyer(manual, store, def, ids)).toBe(manual);
    expect(applyBaseBuyer(ident, store, def, ids)).toBe(ident);
  });
  it('換門市：上一次是自動帶入（門市或預設）的會被新的底層預設取代；新的底層預設不可用就清掉', () => {
    expect(applyBaseBuyer({ value: U2, source: 'store' }, null, def, ids)).toEqual({ value: U1, source: 'default' });
    expect(applyBaseBuyer({ value: U1, source: 'default' }, store, def, ids)).toEqual({ value: U2, source: 'store' });
    expect(applyBaseBuyer({ value: U1, source: 'default' }, null, null, ids)).toEqual(none);
    expect(applyBaseBuyer({ value: U2, source: 'store' }, store, def, [U1])).toEqual({ value: U1, source: 'default' });
  });
  it('門市預設已停用（不在可選清單）時退回公司預設', () => {
    expect(applyBaseBuyer(none, { ...store, company_id: U4 }, def, ids)).toEqual({ value: U1, source: 'default' });
  });
});

describe('applyIdentifierBuyer：該號碼上一筆的買受人覆蓋底層預設，手動不覆蓋', () => {
  it('號碼有可用買受人 → ident（比門市預設優先）', () => {
    expect(applyIdentifierBuyer({ value: U2, source: 'store' }, { buyer_company_id: U3 }, store, def, ids)).toEqual({ value: U3, source: 'ident' });
    expect(applyIdentifierBuyer(none, { buyer_company_id: U3 }, null, def, ids)).toEqual({ value: U3, source: 'ident' });
  });
  it('手動選過不被號碼覆蓋', () => {
    const manual: BuyerState = { value: U1, source: 'manual' };
    expect(applyIdentifierBuyer(manual, { buyer_company_id: U3 }, store, def, ids)).toBe(manual);
  });
  it('號碼沒有買受人或買受人不在可選清單 → 退回底層預設，不保留舊的 ident 值', () => {
    const ident: BuyerState = { value: U3, source: 'ident' };
    expect(applyIdentifierBuyer(ident, { buyer_company_id: null }, store, def, ids)).toEqual({ value: U2, source: 'store' });
    expect(applyIdentifierBuyer(ident, { buyer_company_id: U4 }, null, def, ids)).toEqual({ value: U1, source: 'default' });
    expect(applyIdentifierBuyer(ident, null, null, null, ids)).toEqual(none);
    expect(applyIdentifierBuyer(none, { buyer_company_id: null }, null, def, ids)).toEqual({ value: U1, source: 'default' });
  });
  it('優先序矩陣：ident ＞ store ＞ default ＞ none', () => {
    const cases: Array<[{ buyer_company_id: string | null }, BuyerLite | null, BuyerLite | null, string, string]> = [
      [{ buyer_company_id: U3 }, store, def, U3, 'ident'],
      [{ buyer_company_id: null }, store, def, U2, 'store'],
      [{ buyer_company_id: null }, null, def, U1, 'default'],
      [{ buyer_company_id: null }, null, null, '', 'none'],
    ];
    for (const [i, s, d, v, src] of cases) expect(applyIdentifierBuyer(none, i, s, d, ids)).toEqual({ value: v, source: src });
  });
});

describe('顯示文字', () => {
  it('buyerLabel／buyerHint', () => {
    expect(buyerLabel({ name: '富康', tax_id: '90000001' })).toBe('富康（90000001）');
    expect(buyerLabel({ name: '富康', tax_id: '' })).toBe('富康');
    expect(buyerLabel(null)).toBe('');
    expect(buyerLabel({ name: '', tax_id: '1' })).toBe('');
    expect(buyerHint('ident')).toContain('同號碼');
    expect(buyerHint('store')).toContain('門市預設');
    expect(buyerHint('default')).toContain('公司預設');
    expect(buyerHint('manual')).toBe('');
    expect(buyerHint('none')).toBe('');
  });
});

describe('groupBillsByBuyer 與預覽文字（10 張 → 8＋1＋1）', () => {
  const bills = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, buyer_company_id: U1, buyer_name: 'A', buyer_tax_id: '1', amount: 1000 })),
    { id: 'b0', buyer_company_id: U2, buyer_name: 'B', buyer_tax_id: '2', amount: 5000 },
    { id: 'c0', buyer_company_id: U3, buyer_name: 'C', buyer_tax_id: '3', amount: 7000 },
  ];
  it('依伺服端順序分組、組內依 id 排序、張數與金額正確', () => {
    const g = groupBillsByBuyer(bills.slice().reverse(), [U1, U2, U3]);
    expect(g.map((x) => [x.name, x.bill_count, x.amount])).toEqual([['A', 8, 8000], ['B', 1, 5000], ['C', 1, 7000]]);
    expect(g[0].bill_ids).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
  });
  it('順序清單決定組的先後；不在清單內的排後面（依名稱）；沒有買受人的最後', () => {
    expect(groupBillsByBuyer(bills, [U3, U2, U1]).map((x) => x.name)).toEqual(['C', 'B', 'A']);
    const extra = [...bills, { id: 'z', buyer_company_id: null, buyer_name: null, amount: 1 }, { id: 'y', buyer_company_id: U4, buyer_name: 'D', amount: 2 }];
    expect(groupBillsByBuyer(extra, [U2, U1]).map((x) => x.buyer_company_id)).toEqual([U2, U1, U3, U4, null]);
  });
  it('預覽文字：多組列出每組；一組也能產生', () => {
    const g = groupBillsByBuyer(bills, [U1, U2, U3]);
    expect(splitPreviewText(g)).toBe('將產生 3 張請款單：A 8 張 $8,000、B 1 張 $5,000、C 1 張 $7,000');
    expect(splitPreviewText(groupBillsByBuyer(bills.slice(0, 2), [U1]))).toBe('將產生 1 張請款單：A 2 張 $2,000');
    expect(splitPreviewText([])).toBe('');
    expect(splitPreviewText([{ name: '', bill_count: 1, amount: 10 }])).toContain('（未指定買受人）');
  });
  it('金額字串與小數也能加總', () => {
    expect(groupBillsByBuyer([{ id: 'x', buyer_company_id: U1, buyer_name: 'A', amount: '10.5' }, { id: 'y', buyer_company_id: U1, buyer_name: 'A', amount: 2 }], [U1])[0].amount).toBe(12.5);
  });
});

describe('validateUtilityBatchPayload（POST payment-requests/utility-batch）', () => {
  const base = { vendor_id: U1, bill_month: '2038-03' };
  it('接受與單張建立相同的欄位；月份正規化；帳單去重', () => {
    const p = validateUtilityBatchPayload({ ...base, bill_ids: [U2, U2, U3], auto_mark_paid: false, expected_pay_date: '2038-04-05', notes: '備註' }) as Record<string, any>;
    expect(p).toMatchObject({ vendor_id: U1, bill_month: '2038-03', auto_mark_paid: false, expected_pay_date: '2038-04-05', notes: '備註' });
    expect(p.bill_ids).toEqual([U2, U3]);
  });
  it('同仁代墊欄位可帶', () => {
    expect(validateUtilityBatchPayload({ ...base, payee_type: 'EMPLOYEE', payee_profile_id: U2 })).toMatchObject({ payee_type: 'EMPLOYEE', payee_profile_id: U2 });
  });
  it('不接受買受人（依帳單決定）、未知欄位、錯誤格式、超過 200 張', () => {
    expect(() => validateUtilityBatchPayload({ ...base, buyer_company_id: U2 })).toThrow('買受人依帳單決定');
    expect(() => validateUtilityBatchPayload({ ...base, buyer_company_id: null })).toThrow('買受人依帳單決定');
    expect(() => validateUtilityBatchPayload({ ...base, bogus: 1 })).toThrow('不支援的欄位');
    expect(() => validateUtilityBatchPayload({ vendor_id: 'x', bill_month: '2038-03' })).toThrow();
    expect(() => validateUtilityBatchPayload({ ...base, bill_month: '2038-13' })).toThrow();
    expect(() => validateUtilityBatchPayload({ ...base, bill_ids: Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`) })).toThrow('200');
    expect(() => validateUtilityBatchPayload({ ...base, bill_ids: [] })).toThrow();
    expect(() => validateUtilityBatchPayload({ ...base, auto_mark_paid: 'yes' })).toThrow();
  });
});

describe('pickBuyerField（帳單儲存的買受人欄位）', () => {
  it('沒帶、空字串、null → 不帶（編輯不動；新增由伺服端決定）', () => {
    expect(pickBuyerField({})).toEqual({});
    expect(pickBuyerField({ buyer_company_id: '' })).toEqual({});
    expect(pickBuyerField({ buyer_company_id: '  ' })).toEqual({});
    expect(pickBuyerField({ buyer_company_id: null })).toEqual({});
  });
  it('有值驗 uuid', () => {
    expect(pickBuyerField({ buyer_company_id: ` ${U2} ` })).toEqual({ buyer_company_id: U2 });
    expect(() => pickBuyerField({ buyer_company_id: 'nope' })).toThrow('買受人格式錯誤');
  });
});

describe('報表篩選參數', () => {
  const q = (s: string) => new URLSearchParams(s);
  it('沒有篩選；有買受人；排除加盟店 1／true', () => {
    expect(parseReportFilters(q(''))).toEqual({ buyer: null, excludeFranchise: false });
    expect(parseReportFilters(q(`buyer_company_id=${U1}&exclude_franchise=1`))).toEqual({ buyer: U1, excludeFranchise: true });
    expect(parseReportFilters(q('exclude_franchise=true')).excludeFranchise).toBe(true);
    expect(parseReportFilters(q('exclude_franchise=0')).excludeFranchise).toBe(false);
    expect(parseReportFilters(q('exclude_franchise=false')).excludeFranchise).toBe(false);
    expect(parseReportFilters(q('buyer_company_id=')).buyer).toBeNull();
  });
  it('格式錯誤丟錯', () => {
    expect(() => parseReportFilters(q('buyer_company_id=abc'))).toThrow('買受人');
    expect(() => parseReportFilters(q('exclude_franchise=maybe'))).toThrow('排除加盟店');
  });
  it('hasReportFilters／reportFilterArgs／說明與檔名後綴', () => {
    expect(hasReportFilters({ buyer: null, excludeFranchise: false })).toBe(false);
    expect(hasReportFilters({ buyer: U1, excludeFranchise: false })).toBe(true);
    expect(hasReportFilters({ buyer: null, excludeFranchise: true })).toBe(true);
    expect(reportFilterArgs({ buyer: U1, excludeFranchise: true })).toEqual({ p_buyer: U1, p_exclude_franchise: true });
    expect(reportFilterNote({ buyer: null, excludeFranchise: false })).toBe('');
    expect(reportFilterNote({ buyer: U1, excludeFranchise: true }, '富康活力')).toBe('篩選：買受人＝富康活力；已排除加盟店');
    expect(reportFilterNote({ buyer: null, excludeFranchise: true })).toBe('篩選：已排除加盟店');
    // 買受人名稱查不到時不顯示 uuid
    expect(reportFilterNote({ buyer: U1, excludeFranchise: false })).toBe('篩選：已指定買受人');
    expect(reportFileSuffix({ buyer: null, excludeFranchise: false })).toBe('');
    expect(reportFileSuffix({ buyer: U1, excludeFranchise: true }, '富康 活力/藥局')).toBe('-富康活力藥局-排除加盟');
  });
});

describe('審查修正的提示文字', () => {
  it('號碼上一筆與門市設定不同的提醒、草稿內帳單的買受人鎖定說明', () => {
    const t = identStoreMismatchText('百福新豐', '富康活力');
    expect(t).toContain('門市已設定買受人「百福新豐」'.replace('門市已設定', '這間門市已設定'));
    expect(t).toContain('上一筆帳單是「富康活力」');
    expect(draftBuyerLockedText('PY-20261130-001')).toContain('請款單 PY-20261130-001 的草稿內');
  });
});
