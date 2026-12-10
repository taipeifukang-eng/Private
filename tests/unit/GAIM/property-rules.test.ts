import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROPERTY_THRESHOLDS, assetClassRequired, formatPropertyNo, grossUnitPriceBase, judgeProperty, needsEquipmentCard, parsePropertyNo, thresholdsFromSettings,
} from '@/lib/workspace/general-affairs/property-rules';
import { formatPartCode, isItemCategoryCode, isNewPartCode, parsePartCode } from '@/lib/workspace/general-affairs/item-master-rules';

// 規格第 2 節邊界；同一組案例也寫在 DEV 資料庫驗證（ga_property_judge），兩邊必須一致。
describe('列帳／列管判斷', () => {
  const j = (price: number | null, life: number | null, info = false) => judgeProperty({ priceGross: price, usefulLifeYears: life, isInfoStorage: info });
  it('金額邊界 19,999／20,000／79,999／80,000', () => {
    expect(j(19999, 3)).toBe('NONE');
    expect(j(20000, 3)).toBe('CONTROL');
    expect(j(79999, 3)).toBe('CONTROL');
    expect(j(80000, 3)).toBe('LEDGER');
  });
  it('耐用 1 年與 2 年', () => {
    expect(j(80000, 1)).toBe('CONTROL');
    expect(j(80000, 2)).toBe('LEDGER');
    expect(j(200000, 1.9)).toBe('CONTROL');
    expect(j(80000, null)).toBe('CONTROL');
  });
  it('資訊儲存設備低價至少列管，高價仍可列帳', () => {
    expect(j(100, 1, true)).toBe('CONTROL');
    expect(j(0, null, true)).toBe('CONTROL');
    expect(j(80000, 3, true)).toBe('LEDGER');
    expect(j(100, 1, false)).toBe('NONE');
  });
  it('空金額視為 0', () => {
    expect(j(null, null)).toBe('NONE');
  });
  it('門檻可由設定值覆寫', () => {
    const t = thresholdsFromSettings([{ key: 'property_ledger_threshold', value_num: '100000' }, { key: 'property_control_threshold', value_num: 30000 }]);
    expect(t).toEqual({ ledgerThreshold: 100000, controlThreshold: 30000, ledgerMinLifeYears: 2 });
    expect(judgeProperty({ priceGross: 99999, usefulLifeYears: 3 }, t)).toBe('CONTROL');
    expect(judgeProperty({ priceGross: 29999, usefulLifeYears: 3 }, t)).toBe('NONE');
    expect(thresholdsFromSettings(null)).toEqual(DEFAULT_PROPERTY_THRESHOLDS);
  });
});

describe('建卡規則', () => {
  it('01、02、06 一律建卡', () => {
    for (const m of ['01', '02', '06', '07']) expect(needsEquipmentCard(m, 0, false)).toBe(true);
  });
  it('03、04、05 達列管門檻或資訊儲存才建卡', () => {
    for (const m of ['03', '04', '05']) {
      expect(needsEquipmentCard(m, 19999, false)).toBe(false);
      expect(needsEquipmentCard(m, 20000, false)).toBe(true);
      expect(needsEquipmentCard(m, 10, true)).toBe(true);
    }
    expect(needsEquipmentCard('99', 999999, true)).toBe(false);
  });
});

describe('採購品項換算每基本單位含稅單價', () => {
  it('一箱 10 個 1050 元 → 每個 105', () => {
    expect(grossUnitPriceBase(1050, 1, 10)).toBe(105);
  });
  it('基本單位為 0 回 0', () => {
    expect(grossUnitPriceBase(100, 1, 0)).toBe(0);
  });
});

describe('財產編號組字與解析', () => {
  it('單件 11 碼、同批 14 碼', () => {
    expect(formatPropertyNo('LEDGER', '71', 123)).toBe('FKR17100123');
    expect(formatPropertyNo('CONTROL', '51', 7, 2)).toBe('FKR85100007002');
    expect(formatPropertyNo('LEDGER', '71', 1, 1)).toBe('FKR17100001001');
    expect(formatPropertyNo('CONTROL', '61', 99999, 999)).toBe('FKR86199999999');
  });
  it('錯誤輸入', () => {
    expect(() => formatPropertyNo('LEDGER', '7', 1)).toThrow();
    expect(() => formatPropertyNo('LEDGER', '71', 0)).toThrow();
    expect(() => formatPropertyNo('LEDGER', '71', 100000)).toThrow();
    expect(() => formatPropertyNo('LEDGER', '71', 1, 0)).toThrow();
    expect(() => formatPropertyNo('NONE' as any, '71', 1)).toThrow();
  });
  it('解析是組字的反運算', () => {
    expect(parsePropertyNo('FKR17100123')).toEqual({ type: 'LEDGER', assetClassCode: '71', serial: 123, sub: null });
    expect(parsePropertyNo('fkr85100007002')).toEqual({ type: 'CONTROL', assetClassCode: '51', serial: 7, sub: 2 });
    expect(parsePropertyNo('FKR27100123')).toBeNull();
    expect(parsePropertyNo('FKR1710012')).toBeNull();
    expect(parsePropertyNo(null)).toBeNull();
  });
  it('需要財產編號但沒有資產分類碼', () => {
    expect(assetClassRequired('LEDGER', null)).toBe(true);
    expect(assetClassRequired('CONTROL', '99')).toBe(true);
    expect(assetClassRequired('CONTROL', '71')).toBe(false);
    expect(assetClassRequired('NONE', null)).toBe(false);
  });
});

describe('品號格式', () => {
  it('組字與解析', () => {
    expect(formatPartCode('01', 'MONI', 1)).toBe('01MONI001');
    expect(formatPartCode('06', 'RSTP', 999)).toBe('06RSTP999');
    expect(parsePartCode('01MONI001')).toEqual({ mgmtCode: '01', categoryCode: 'MONI', serial: 1 });
    expect(parsePartCode('OLD-1')).toBeNull();
  });
  it('新舊格式判斷與品類碼規則', () => {
    expect(isNewPartCode('01MONI001')).toBe(true);
    expect(isNewPartCode('01moni001')).toBe(false);
    expect(isNewPartCode('PART-001')).toBe(false);
    expect(isItemCategoryCode('ABCD')).toBe(true);
    expect(isItemCategoryCode('ABC')).toBe(false);
    expect(isItemCategoryCode('AB1D')).toBe(false);
    expect(() => formatPartCode('1', 'MONI', 1)).toThrow();
    expect(() => formatPartCode('01', 'MONI', 1000)).toThrow();
  });
});
