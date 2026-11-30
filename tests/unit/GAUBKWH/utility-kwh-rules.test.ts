import { describe, expect, it } from 'vitest';
import { checkKwh, formatKwh, isKwhRequired, kwhSummary, matrixKwhTable, sumKwhStats } from '@/lib/workspace/general-affairs/utility-kwh-rules';
import { parseAutofillParams, payeeLabel } from '@/lib/workspace/general-affairs/utility-autofill-rules';
import type { MatrixData } from '@/lib/workspace/general-affairs/utility-report-matrix';

const UUID = '11111111-2222-4333-8444-555555555555';

describe('電費度數必填（A5）', () => {
  it('只有電費必填；水、電話、網路不用度數', () => {
    expect(isKwhRequired('ELECTRICITY')).toBe(true);
    for (const t of ['WATER', 'PHONE', 'INTERNET', '', null, undefined]) expect(isKwhRequired(t as any)).toBe(false);
    expect(checkKwh('WATER', '')).toEqual({ ok: true });
  });
  it('新增電費缺度數：空字串、空白、null、undefined 都擋', () => {
    for (const v of ['', '  ', null, undefined]) {
      const r = checkKwh('ELECTRICITY', v);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('KWH_REQUIRED');
        expect(r.message).toBe('電費帳單請填寫用電度數');
      }
    }
  });
  it('度數 0 合法；小數與數字型別合法', () => {
    for (const v of [0, '0', '1234', 1234.5, '0.5']) expect(checkKwh('ELECTRICITY', v)).toEqual({ ok: true });
  });
  it('負數、文字、超過上限擋（KWH_INVALID）', () => {
    for (const v of ['-1', 'abc', '1e3', '12,3']) {
      const r = checkKwh('ELECTRICITY', v);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('KWH_INVALID');
    }
    expect(checkKwh('ELECTRICITY', '10000000000').ok).toBe(false);
  });
  it('編輯舊帳單缺度數：要求補填並提示；沒有任何豁免（含鎖定）', () => {
    const r = checkKwh('ELECTRICITY', '', { isLegacyEdit: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('請這次一併補上');
    // 不再有 locked 豁免：多傳 locked 也一樣被擋
    expect(checkKwh('ELECTRICITY', '', { isLegacyEdit: true, locked: true } as any).ok).toBe(false);
    expect(checkKwh('ELECTRICITY', '-5', { isLegacyEdit: true }).ok).toBe(false);
  });
});

describe('報表度數顯示（A1～A4）', () => {
  it('千分位與小數', () => {
    expect(formatKwh(1234)).toBe('1,234');
    expect(formatKwh('1234.5')).toBe('1,234.5');
    expect(formatKwh(1234.567)).toBe('1,234.57');
    expect(formatKwh(0)).toBe('0');
    expect(formatKwh(null)).toBe('0');
  });
  it('全填：(1,234 度)', () => {
    const s = kwhSummary({ electricity_kwh: 1234, electricity_bill_count: 3, electricity_kwh_missing: 0 });
    expect(s).toMatchObject({ kind: 'ok', text: '(1,234 度)', kwh: 1234, missing: 0 });
  });
  it('部分未填：只加總有填的並標示筆數', () => {
    const s = kwhSummary({ electricity_kwh: '1234', electricity_bill_count: '3', electricity_kwh_missing: '1' });
    expect(s).toMatchObject({ kind: 'partial', text: '(1,234 度，1 筆未填)', missing: 1 });
  });
  it('全部未填：(未填度數)；沒有電費帳單：空字串不顯示', () => {
    expect(kwhSummary({ electricity_kwh: 0, electricity_bill_count: 2, electricity_kwh_missing: 2 })).toMatchObject({ kind: 'all_missing', text: '(未填度數)' });
    for (const v of [null, undefined, {}, { electricity_kwh: 0, electricity_bill_count: 0, electricity_kwh_missing: 0 }]) expect(kwhSummary(v as any)).toMatchObject({ kind: 'none', text: '' });
  });
  it('填 0 度的電費帳單視為有填（不是未填）', () => {
    expect(kwhSummary({ electricity_kwh: 0, electricity_bill_count: 1, electricity_kwh_missing: 0 }).text).toBe('(0 度)');
  });
  it('sumKwhStats 加總並容忍空值', () => {
    expect(sumKwhStats([{ electricity_kwh: 10.5, electricity_bill_count: 1, electricity_kwh_missing: 0 }, null, { electricity_kwh: '2', electricity_bill_count: 2, electricity_kwh_missing: 1 }])).toEqual({ electricity_kwh: 12.5, electricity_bill_count: 3, electricity_kwh_missing: 1 });
  });
  it('年度逐月：每格、全年合計、合計列、全年合計都有度數說明', () => {
    const cell = (kwh: number, n: number, miss: number) => ({ WATER: 0, ELECTRICITY: 100 * n, PHONE: 0, INTERNET: 0, total: 100 * n, bill_count: n, electricity_kwh: kwh, electricity_bill_count: n, electricity_kwh_missing: miss });
    const empty = () => cell(0, 0, 0);
    const monthsA = Array.from({ length: 12 }, (_, i) => (i === 0 ? cell(1000, 1, 0) : i === 1 ? cell(0, 1, 1) : empty()));
    const monthsB = Array.from({ length: 12 }, (_, i) => (i === 0 ? cell(234, 2, 1) : empty()));
    const data = { year: 2038, rows: [{ store_id: 'a', store_code: '001', location_name: 'A店', months: monthsA }, { store_id: null, store_code: null, location_name: 'B據點', months: monthsB }], month_totals: [] } as unknown as MatrixData;
    const t = matrixKwhTable(data);
    expect(t.rows[0].months[0].text).toBe('(1,000 度)');
    expect(t.rows[0].months[1].text).toBe('(未填度數)');
    expect(t.rows[0].months[2].text).toBe('');
    expect(t.rows[0].sum.text).toBe('(1,000 度，1 筆未填)');
    expect(t.rows[1].months[0].text).toBe('(234 度，1 筆未填)');
    expect(t.monthTotals[0].text).toBe('(1,234 度，1 筆未填)');
    expect(t.monthTotals[1].text).toBe('(未填度數)');
    expect(t.monthTotals[5].text).toBe('');
    expect(t.grandTotal.text).toBe('(1,234 度，2 筆未填)');
  });
});

describe('自動帶入參數與標籤（C）', () => {
  it('費用類型必填且要合法；據點二擇一', () => {
    expect(() => parseAutofillParams(new URLSearchParams(`store_id=${UUID}`))).toThrow('費用類型');
    expect(() => parseAutofillParams(new URLSearchParams('expense_type=GAS&store_id=' + UUID))).toThrow('費用類型');
    expect(() => parseAutofillParams(new URLSearchParams('expense_type=WATER'))).toThrow('據點');
    expect(() => parseAutofillParams(new URLSearchParams('expense_type=WATER&store_id=bad'))).toThrow('據點格式');
  });
  it('門市優先於其他據點名稱；類型轉大寫；exclude_id 驗格式', () => {
    expect(parseAutofillParams(new URLSearchParams(`expense_type=electricity&store_id=${UUID}&location_name=X`))).toEqual({ expense_type: 'ELECTRICITY', store_id: UUID });
    expect(parseAutofillParams(new URLSearchParams(`expense_type=WATER&location_name=${encodeURIComponent('  某據點 ')}&exclude_id=${UUID}`))).toEqual({ expense_type: 'WATER', location_name: '某據點', exclude_id: UUID });
    expect(() => parseAutofillParams(new URLSearchParams('expense_type=WATER&location_name=x&exclude_id=zz'))).toThrow('帳單 id');
  });
  it('繳費單位標籤：有統編顯示（統編），沒有只顯示名稱', () => {
    expect(payeeLabel({ name: '台灣電力公司', tax_id: '03795904' })).toBe('台灣電力公司（03795904）');
    expect(payeeLabel({ name: '自來水公司', tax_id: null })).toBe('自來水公司');
    expect(payeeLabel({ name: '自來水公司', tax_id: '  ' })).toBe('自來水公司');
    expect(payeeLabel(null)).toBe('');
  });
});
