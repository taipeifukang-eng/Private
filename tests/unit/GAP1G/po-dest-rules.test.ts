import { describe, expect, it } from 'vitest';
import { validateHeader, validateItems } from '@/lib/workspace/general-affairs/purchase-order-rules';

// 第二批 G 組：採購單單頭預設出貨對象與品項覆蓋的輸入驗證（資料庫行為在整合測試 GAP1G.direct-receive）。
const P = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const U = '33333333-3333-4333-8333-333333333333';
const item = (over: Record<string, unknown> = {}) => ({ part_id: P, quantity: 1, unit_price: 800, ...over });

describe('GAP1G 單頭預設出貨對象', () => {
  it('三種對象；指定門市要門市、總部部門要部門；空白視為總部倉庫；錯誤值擋下', () => {
    expect(validateHeader({ dest_type: 'STORE', dest_store_id: S })).toMatchObject({ dest_type: 'STORE', dest_store_id: S, dest_unit_id: null });
    expect(validateHeader({ dest_type: 'DEPARTMENT', dest_unit_id: U })).toMatchObject({ dest_type: 'DEPARTMENT', dest_unit_id: U, dest_store_id: null });
    expect(validateHeader({ dest_type: 'WAREHOUSE', dest_store_id: S })).toMatchObject({ dest_type: 'WAREHOUSE', dest_store_id: null, dest_unit_id: null });
    expect(validateHeader({ dest_type: '' })).toMatchObject({ dest_type: 'WAREHOUSE' });
    expect(() => validateHeader({ dest_type: 'STORE' })).toThrow('請選擇門市');
    expect(() => validateHeader({ dest_type: 'DEPARTMENT' })).toThrow('請選擇部門');
    expect(() => validateHeader({ dest_type: 'MOON' })).toThrow('總部倉庫、總部部門或指定門市');
    expect(() => validateHeader({ dest_type: 'STORE', dest_store_id: 'bad' })).toThrow('格式錯誤');
  });
  it('不帶 dest_type 的單頭不會多出對象欄位（維持舊行為）', () => {
    const h = validateHeader({ notes: 'x' });
    expect('dest_type' in h).toBe(false);
  });
});

describe('GAP1G 品項出貨對象', () => {
  it('品項自己指定對象時，處理方式由對象決定：倉庫＝入總部庫存、門市或部門＝到貨直送', () => {
    expect(validateItems([item({ dest_type: 'WAREHOUSE' })])[0]).toMatchObject({ fulfil_mode: 'STOCK', dest_type: 'WAREHOUSE', target_store_id: null });
    expect(validateItems([item({ dest_type: 'STORE', dest_store_id: S })])[0]).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', dest_type: 'STORE', dest_store_id: S, target_store_id: S });
    expect(validateItems([item({ dest_type: 'DEPARTMENT', dest_unit_id: U })])[0]).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', dest_type: 'DEPARTMENT', dest_unit_id: U, target_store_id: null });
  });
  it('沿用單頭（INHERIT）：直送不需要門市；舊式（直送＋門市）照舊；直送沒門市也沒說沿用單頭仍被擋', () => {
    expect(validateItems([item({ fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' })])[0]).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', dest_type: null, target_store_id: null });
    expect(validateItems([item({ fulfil_mode: 'DIRECT_ASSET', target_store_id: S })])[0]).toMatchObject({ fulfil_mode: 'DIRECT_ASSET', target_store_id: S, dest_type: null });
    expect(() => validateItems([item({ fulfil_mode: 'DIRECT_ASSET' })])).toThrow('送往的門市');
  });
  it('只登錄到貨（NO_STOCK）不帶出貨對象；格式與缺欄位被擋', () => {
    expect(validateItems([{ item_name: '運費', quantity: 1, unit_price: 100, fulfil_mode: 'NO_STOCK', dest_type: 'STORE', dest_store_id: S }])[0]).toMatchObject({ fulfil_mode: 'NO_STOCK', dest_type: null, dest_store_id: null });
    expect(() => validateItems([item({ dest_type: 'STORE' })])).toThrow('請選擇門市');
    expect(() => validateItems([item({ dest_type: 'DEPARTMENT' })])).toThrow('請選擇部門');
    expect(() => validateItems([item({ dest_type: 'MOON' })])).toThrow('出貨對象只能是');
    expect(() => validateItems([item({ dest_type: 'STORE', dest_store_id: 'bad' })])).toThrow('格式錯誤');
  });
});
