import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRICE_HISTORY_LIMIT, PAY_LIGHT_COLORS, PAY_LIGHT_LABELS, PAY_LIGHTS, historyPrices, isPayLight, isPayUnclaimed, payLight, priceHistory,
} from '@/lib/workspace/general-affairs/purchase-order-rules';

// 第一期 B 組：採購列表請款燈號（與資料庫 ga_pay_po_light_map 同一式）＋歷史價含稅別與 3 筆

describe('請款燈號判斷表（尾差 5）', () => {
  const T = 5;
  it.each([
    // 驗入含稅, 有效請款累計, 燈號
    [0, 0, 'NONE_RECEIVED'], [-10, 0, 'NONE_RECEIVED'], [0, 100, 'NONE_RECEIVED'],
    [1000, 0, 'UNCLAIMED'],
    [1000, 400, 'PARTIAL'], [1000, 994, 'PARTIAL'],
    [1000, 995, 'CLAIMED'], // 剛好差尾差：含尾差視為已請款
    [1000, 996, 'CLAIMED'], [1000, 1000, 'CLAIMED'], [1000, 1005, 'CLAIMED'],
    [3, 0, 'UNCLAIMED'], // 驗入很少、還沒請款：仍是未請款（依規格：累計請款 = 0）
  ])('驗入 %s、累計請款 %s → %s', (rec, clm, expected) => {
    expect(payLight(rec as number, clm as number, T)).toBe(expected);
  });
  it('尾差為 0：差 1 元就是部分請款', () => {
    expect(payLight(1000, 999, 0)).toBe('PARTIAL');
    expect(payLight(1000, 1000, 0)).toBe('CLAIMED');
  });
  it('四態都有中文標籤與顏色：未請款灰、部分請款黃、已請款綠；尚無可請款不亮燈', () => {
    expect(PAY_LIGHTS).toEqual(['NONE_RECEIVED', 'UNCLAIMED', 'PARTIAL', 'CLAIMED']);
    expect(PAY_LIGHT_LABELS).toEqual({ NONE_RECEIVED: '尚無可請款', UNCLAIMED: '未請款', PARTIAL: '部分請款', CLAIMED: '已請款' });
    expect(PAY_LIGHT_COLORS).toEqual({ NONE_RECEIVED: 'none', UNCLAIMED: 'gray', PARTIAL: 'yellow', CLAIMED: 'green' });
    expect(isPayLight('PARTIAL')).toBe(true);
    expect(isPayLight('SUBMITTED')).toBe(false);
    expect(isPayLight(undefined)).toBe(false);
  });
  it('與「待請款」篩選同一個條件：驗入 − 累計 > 尾差 ⇔ 未請款（驗入大於尾差）或部分請款', () => {
    for (let rec = 0; rec <= 40; rec += 1) {
      for (let clm = 0; clm <= 45; clm += 1) {
        const light = payLight(rec, clm, T);
        const unclaimed = isPayUnclaimed(rec, clm, T);
        expect(unclaimed, `驗入 ${rec} 請款 ${clm}`).toBe((light === 'UNCLAIMED' || light === 'PARTIAL') && rec - clm > T);
      }
    }
  });
});

describe('歷史價：預設 3 筆、同時有未稅與含稅', () => {
  it('預設筆數是 3，可調 1 到 20', () => {
    expect(DEFAULT_PRICE_HISTORY_LIMIT).toBe(3);
    const many = Array.from({ length: 8 }, (_, i) => ({ po_no: `PO-${i}`, status: 'ORDERED', ordered_at: `2026-11-10T0${i}:00:00Z`, part_id: 'p', unit_price: 1, quantity: 1 }));
    expect(priceHistory(many, 'p')).toHaveLength(3);
    expect(priceHistory(many, 'p', 20)).toHaveLength(8);
  });
  it('未稅計價：含稅單價用該單當時的稅率換算（四捨五入到小數 2 位）', () => {
    expect(historyPrices({ unit_price: 100, price_mode: 'EXCL', tax_rate: 0.05 })).toEqual({ untaxed: 100, gross: 105, mode: 'EXCL', rate: 0.05 });
    expect(historyPrices({ unit_price: 99.5, tax_rate: 0.1 }).gross).toBe(109.45);
  });
  it('含稅計價：資料庫已存含稅單價就直接用，未稅是推算值', () => {
    const r = historyPrices({ unit_price: 95.2381, unit_price_untaxed: 95.2381, unit_price_gross: 100, price_mode: 'INCL', tax_rate: 0.05 });
    expect(r).toEqual({ untaxed: 95.2381, gross: 100, mode: 'INCL', rate: 0.05 });
  });
  it('沒有計價方式與稅率（舊資料）：以未稅、預設稅率 5% 補算', () => {
    const r = historyPrices({ unit_price: '200', price_mode: null, tax_rate: null });
    expect(r.mode).toBe('EXCL');
    expect(r.gross).toBe(210);
  });
  it('稅率不同的兩張單各自用自己的稅率', () => {
    expect(historyPrices({ unit_price: 100, tax_rate: 0.05 }).gross).toBe(105);
    expect(historyPrices({ unit_price: 100, tax_rate: 0.1 }).gross).toBe(110);
  });
});
