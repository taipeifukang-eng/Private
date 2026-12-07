import { describe, expect, it } from 'vitest';
import { directAssetNotCardMessage, grossBaseFromInput, noStockBlockMessage, previewCardForItem, type CardCategory } from '@/lib/workspace/general-affairs/po-card-rules';
import { categoryPayload } from '@/lib/workspace/general-affairs/item-categories';

const cat = (over: Partial<CardCategory> = {}): CardCategory => ({ mgmt_code: '01', name: '印表機', is_info_storage: false, default_asset_class_code: '71', default_useful_life_years: 3, ...over });

describe('採購品項預計建卡（規格第 1、2 節）', () => {
  it('01 列管設備每件都建卡；單價 19,999 建卡但不編財產編號、20,000 列管、80,000 且耐用 3 年列帳', () => {
    expect(previewCardForItem(cat(), 19_999)).toMatchObject({ known: true, needs_card: true, property_type: 'NONE', asset_class_missing: false });
    expect(previewCardForItem(cat(), 20_000)).toMatchObject({ needs_card: true, property_type: 'CONTROL', property_label: '列管' });
    expect(previewCardForItem(cat(), 79_999).property_type).toBe('CONTROL');
    expect(previewCardForItem(cat(), 80_000).property_type).toBe('LEDGER');
  });
  it('高價但耐用不到 2 年（或沒設耐用年數）只列管', () => {
    expect(previewCardForItem(cat({ default_useful_life_years: 1 }), 90_000).property_type).toBe('CONTROL');
    expect(previewCardForItem(cat({ default_useful_life_years: null }), 90_000).property_type).toBe('CONTROL');
  });
  it('03 一般用品低於門檻只做數量管理，達 20,000 才建卡；資訊儲存設備不論金額都建卡並至少列管', () => {
    const c3 = cat({ mgmt_code: '03', name: '紙', default_asset_class_code: null, default_useful_life_years: null });
    expect(previewCardForItem(c3, 500)).toMatchObject({ needs_card: false, property_type: 'NONE', property_label: '不建卡' });
    expect(previewCardForItem(c3, 20_000)).toMatchObject({ needs_card: true, property_type: 'CONTROL', asset_class_missing: true });
    expect(previewCardForItem(cat({ mgmt_code: '03', is_info_storage: true }), 300)).toMatchObject({ needs_card: true, property_type: 'CONTROL' });
  });
  it('需要財產編號但品類沒有資產分類碼 → 標記缺分類碼', () => {
    expect(previewCardForItem(cat({ default_asset_class_code: null }), 30_000).asset_class_missing).toBe(true);
    expect(previewCardForItem(cat({ default_asset_class_code: null }), 1_000).asset_class_missing).toBe(false);
  });
  it('料件還沒有指定品類 → 無法判斷', () => {
    const p = previewCardForItem(null, 50_000);
    expect(p.known).toBe(false);
    expect(p.needs_card).toBe(false);
  });
});

describe('要建卡的品項不可選只登錄到貨', () => {
  it('NO_STOCK + 需建卡 → 擋下並寫出第幾項；其他處理方式、不需建卡、無法判斷都放行', () => {
    const need = previewCardForItem(cat(), 25_000);
    const msg = noStockBlockMessage(2, 'EPSON 印表機', 'NO_STOCK', need);
    expect(msg).toContain('第 2 項');
    expect(msg).toContain('EPSON 印表機');
    expect(msg).toContain('只登錄到貨');
    expect(noStockBlockMessage(2, 'x', 'STOCK', need)).toBeNull();
    expect(noStockBlockMessage(2, 'x', 'DIRECT_ASSET', need)).toBeNull();
    expect(noStockBlockMessage(1, 'x', 'NO_STOCK', previewCardForItem(cat({ mgmt_code: '03' }), 100))).toBeNull();
    expect(noStockBlockMessage(1, 'x', 'NO_STOCK', previewCardForItem(null, 99_999))).toBeNull();
  });
});

describe('單價換算成每基本單位含稅單價', () => {
  it('未稅 x (1 + 稅率)；含稅直接用；採購單位除以換算率', () => {
    expect(grossBaseFromInput(20_000, 'EXCL', 0.05, false, null)).toBeCloseTo(21_000);
    expect(grossBaseFromInput(21_000, 'INCL', 0.05, false, null)).toBe(21_000);
    expect(grossBaseFromInput(120_000, 'INCL', 0.05, true, 12)).toBe(10_000);
    expect(grossBaseFromInput(100, 'INCL', 0.05, true, null)).toBe(100);
  });
  it('未稅 19,000 含稅 19,950 未達列管；未稅 19,100 含稅 20,055 列管', () => {
    expect(previewCardForItem(cat(), grossBaseFromInput(19_000, 'EXCL', 0.05, false, null)).property_type).toBe('NONE');
    expect(previewCardForItem(cat(), grossBaseFromInput(19_100, 'EXCL', 0.05, false, null)).property_type).toBe('CONTROL');
  });
});

describe('品類欄位整理', () => {
  it('新增：英文碼轉大寫、缺管理分類或名稱報錯', () => {
    const ok = categoryPayload({ code: 'moni', mgmt_code: '01', name: ' 螢幕 ', label_spec: 'BIG' }, true);
    expect(ok).toMatchObject({ code: 'MONI', mgmt_code: '01', name: '螢幕', label_spec: 'BIG' });
    expect(() => categoryPayload({ code: 'MON', mgmt_code: '01', name: 'x' }, true)).toThrow('4 個英文字母');
    expect(() => categoryPayload({ code: 'MONI', mgmt_code: '1', name: 'x' }, true)).toThrow('管理分類');
    expect(() => categoryPayload({ code: 'MONI', mgmt_code: '01', name: '' }, true)).toThrow('名稱');
    expect(() => categoryPayload({ code: 'MONI', mgmt_code: '01', name: 'x', label_spec: 'HUGE' }, true)).toThrow('標籤規格');
  });
  it('修改：只處理有帶的欄位；耐用年數空字串代表清空；負數報錯', () => {
    expect(categoryPayload({ is_active: false }, false)).toEqual({ is_active: false });
    expect(categoryPayload({ default_useful_life_years: '' }, false)).toEqual({ default_useful_life_years: '' });
    expect(categoryPayload({ default_useful_life_years: 3 }, false)).toEqual({ default_useful_life_years: '3' });
    expect(() => categoryPayload({ default_useful_life_years: -1 }, false)).toThrow('耐用年數');
    expect(() => categoryPayload({ default_asset_class_code: '7' }, false)).toThrow('資產分類碼');
  });
});

describe('到貨直送門市只給卡品項（整併第二批，與資料庫 DIRECT_NOT_CARD 相同）', () => {
  it('料件沒品類或不需建卡 → 擋下並寫出第幾項；要建卡的品項、其他處理方式放行', () => {
    expect(directAssetNotCardMessage(3, 'POS 主機', 'DIRECT_ASSET', previewCardForItem(null, 25_000))).toContain('第 3 項');
    expect(directAssetNotCardMessage(3, 'POS 主機', 'DIRECT_ASSET', previewCardForItem(null, 25_000))).toContain('還沒有指定品類');
    expect(directAssetNotCardMessage(1, '紙', 'DIRECT_ASSET', previewCardForItem(cat({ mgmt_code: '03' }), 500))).toContain('不需要建設備卡');
    expect(directAssetNotCardMessage(1, '印表機', 'DIRECT_ASSET', previewCardForItem(cat(), 500))).toBeNull();
    expect(directAssetNotCardMessage(1, '展示架', 'DIRECT_ASSET', previewCardForItem(cat({ mgmt_code: '07', name: '招牌' }), 100))).toBeNull();
    expect(directAssetNotCardMessage(1, 'x', 'STOCK', previewCardForItem(null, 50_000))).toBeNull();
    expect(directAssetNotCardMessage(1, 'x', 'NO_STOCK', previewCardForItem(null, 50_000))).toBeNull();
  });
  it('只登錄到貨的擋訊息改指向入總部庫存或到貨直送門市', () => {
    const msg = noStockBlockMessage(2, '印表機', 'NO_STOCK', previewCardForItem(cat(), 500));
    expect(msg).toContain('入總部庫存');
    expect(msg).toContain('到貨直送門市');
    expect(msg).not.toContain('到貨直接建設備');
  });
});
