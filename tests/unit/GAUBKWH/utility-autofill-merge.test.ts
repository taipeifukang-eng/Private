import { describe, expect, it } from 'vitest';
import {
  applyIdentifierPayee, applyLastPayee, filterIdentifiers, identifierHint, mergeAutoField, providerNameFor,
  type AutofillIdentifier, type AutofillLastPayee,
} from '@/lib/workspace/general-affairs/utility-autofill-rules';
import { matrixSheet, periodSheet, type MatrixData } from '@/lib/workspace/general-affairs/utility-report-matrix';

// 帶入衝突規則（C1、C4）、供應商名稱（B2）與 Excel 度數欄的純函式。
const last: AutofillLastPayee = { vendor_id: 'p1', vendor_name: '台灣電力公司', tax_id: '03795904', source_bill_id: 'b1', source_billing_month: '2038-05-01' };
const ident = (over: Partial<AutofillIdentifier> = {}): AutofillIdentifier => ({
  service_identifier: 'E-1', billing_month: '2038-05-01', bill_id: 'b1', bill_count: 2, payee_vendor_id: 'p2', payee_vendor_name: '另一家', payee_tax_id: null,
  account_number: 'ACC-1', service_label: null, equipment_serial: null, ...over,
});
const VALID = ['p1', 'p2'];

describe('C1 依上一筆帶入繳費單位', () => {
  it('還沒指定時帶入並標記來源 last', () => {
    expect(applyLastPayee({ value: '', source: 'none' }, last, VALID)).toEqual({ value: 'p1', source: 'last' });
  });
  it('使用者手動選過（含手動選「未指定」）不再覆蓋', () => {
    expect(applyLastPayee({ value: 'p2', source: 'manual' }, last, VALID)).toEqual({ value: 'p2', source: 'manual' });
    expect(applyLastPayee({ value: '', source: 'manual' }, last, VALID)).toEqual({ value: '', source: 'manual' });
  });
  it('找不到上一筆、或繳費單位已停用／不在清單：不帶入；先前自動帶入的值會清掉', () => {
    expect(applyLastPayee({ value: '', source: 'none' }, null, VALID)).toEqual({ value: '', source: 'none' });
    expect(applyLastPayee({ value: '', source: 'none' }, last, ['p9'])).toEqual({ value: '', source: 'none' });
    expect(applyLastPayee({ value: 'p1', source: 'last' }, null, VALID)).toEqual({ value: '', source: 'none' });
  });
  it('換據點後上一筆不同：自動帶入的值跟著換', () => {
    expect(applyLastPayee({ value: 'p1', source: 'last' }, { ...last, vendor_id: 'p2' }, VALID)).toEqual({ value: 'p2', source: 'last' });
  });
});

describe('C4 號碼帶出的繳費單位', () => {
  it('覆蓋上一筆的預設，但不覆蓋手動選的', () => {
    expect(applyIdentifierPayee({ value: 'p1', source: 'last' }, ident(), VALID)).toEqual({ value: 'p2', source: 'ident' });
    expect(applyIdentifierPayee({ value: '', source: 'none' }, ident(), VALID)).toEqual({ value: 'p2', source: 'ident' });
    expect(applyIdentifierPayee({ value: 'p1', source: 'manual' }, ident(), VALID)).toEqual({ value: 'p1', source: 'manual' });
  });
  it('號碼沒有可用的繳費單位（停用或不在清單）時不動', () => {
    expect(applyIdentifierPayee({ value: 'p1', source: 'last' }, ident({ payee_vendor_id: null }), VALID)).toEqual({ value: 'p1', source: 'last' });
    expect(applyIdentifierPayee({ value: 'p1', source: 'last' }, ident({ payee_vendor_id: 'p9' }), VALID)).toEqual({ value: 'p1', source: 'last' });
  });
  it('號碼帶出後，上一筆預設不再覆蓋它', () => {
    expect(applyLastPayee({ value: 'p2', source: 'ident' }, last, VALID)).toEqual({ value: 'p2', source: 'ident' });
  });
});

describe('C4 帳號等欄位：只在空白或仍是自動帶入值時才填', () => {
  it('空白就填', () => expect(mergeAutoField('', '', 'ACC-1')).toEqual({ value: 'ACC-1', applied: 'ACC-1' }));
  it('仍是上次自動帶入的值：換成新號碼的值；新號碼沒有就清空', () => {
    expect(mergeAutoField('ACC-1', 'ACC-1', 'ACC-2')).toEqual({ value: 'ACC-2', applied: 'ACC-2' });
    expect(mergeAutoField('ACC-1', 'ACC-1', null)).toEqual({ value: '', applied: '' });
  });
  it('手動輸入的不覆蓋', () => {
    expect(mergeAutoField('我自己填的', 'ACC-1', 'ACC-2')).toEqual({ value: '我自己填的', applied: 'ACC-1' });
    expect(mergeAutoField('我自己填的', '', 'ACC-2')).toEqual({ value: '我自己填的', applied: '' });
  });
});

describe('號碼清單與附註', () => {
  const list = [ident({ service_identifier: 'AB-100' }), ident({ service_identifier: 'cd-200', payee_vendor_name: null })];
  it('依輸入文字篩選（不分大小寫、含即可）；空白列全部', () => {
    expect(filterIdentifiers(list, '').length).toBe(2);
    expect(filterIdentifiers(list, ' CD ').map((i) => i.service_identifier)).toEqual(['cd-200']);
    expect(filterIdentifiers(list, 'zzz')).toEqual([]);
  });
  it('附註：繳費單位・最近帳單月份；沒有繳費單位只顯示月份', () => {
    expect(identifierHint(list[0])).toBe('另一家・2038-05');
    expect(identifierHint(list[1])).toBe('2038-05');
  });
});

describe('B2 供應商名稱＝所選繳費單位名稱', () => {
  it('新增：有選繳費單位就帶名稱；沒選為空', () => {
    expect(providerNameFor({ payeeId: 'p1', payeeName: '台灣電力公司', isNew: true, originalPayeeId: null, originalProvider: null })).toBe('台灣電力公司');
    expect(providerNameFor({ payeeId: '', payeeName: null, isNew: true, originalPayeeId: null, originalProvider: null })).toBe('');
  });
  it('編輯：繳費單位沒改就沿用原供應商（不悄悄改舊資料）；改了就跟著改；清掉就清空', () => {
    expect(providerNameFor({ payeeId: 'p1', payeeName: '台灣電力公司', isNew: false, originalPayeeId: 'p1', originalProvider: '舊的供應商字' })).toBe('舊的供應商字');
    expect(providerNameFor({ payeeId: 'p2', payeeName: '另一家', isNew: false, originalPayeeId: 'p1', originalProvider: '舊的供應商字' })).toBe('另一家');
    expect(providerNameFor({ payeeId: '', payeeName: null, isNew: false, originalPayeeId: 'p1', originalProvider: '舊的供應商字' })).toBe('');
    expect(providerNameFor({ payeeId: '', payeeName: null, isNew: false, originalPayeeId: null, originalProvider: '沒繳費單位的舊帳單' })).toBe('沒繳費單位的舊帳單');
  });
});

describe('Excel 度數欄', () => {
  const cell = (m: number, kwh: number, cnt: number, miss: number) => ({ WATER: 0, ELECTRICITY: m, PHONE: 0, INTERNET: 0, total: m, bill_count: cnt, electricity_kwh: kwh, electricity_bill_count: cnt, electricity_kwh_missing: miss });
  const months = Array.from({ length: 12 }, () => cell(0, 0, 0, 0));
  months[0] = cell(1000, 100, 1, 0);
  months[2] = cell(2000, 200, 2, 1);
  const data: MatrixData = { year: 2038, rows: [{ store_id: 's', store_code: 'VW001', location_name: 'VW001 店', months }], month_totals: months };
  it('「電」分頁並列每月度數、全年度數與未填筆數；其他分頁不變', () => {
    const e = matrixSheet(data, 'ELECTRICITY');
    expect(e.aoa[0].slice(14)).toEqual([...Array.from({ length: 12 }, (_, i) => `${i + 1}月度數`), '全年度數', '度數未填筆數']);
    expect(e.aoa[1].slice(14)).toEqual([100, 0, 200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 300, 1]);
    expect(e.aoa[2].slice(14)).toEqual(e.aoa[1].slice(14));
    expect(matrixSheet(data, 'ALL').aoa[0]).toHaveLength(14);
    expect(matrixSheet(data, 'WATER').aoa[0]).toHaveLength(14);
  });
  it('沒有度數欄位的舊回應：度數當 0', () => {
    expect(periodSheet([{ store_id: null, store_code: null, location_name: 'x', WATER: 0, ELECTRICITY: 5, PHONE: 0, INTERNET: 0, total: 5, bill_count: 1 }], null, 'n').aoa[1].slice(7)).toEqual([0, 0]);
  });
});
