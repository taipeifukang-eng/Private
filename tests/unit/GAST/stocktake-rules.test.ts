import { describe, expect, it } from 'vitest';
import {
  STOCKTAKE_ACTIONS, STOCKTAKE_STATUSES, STOCKTAKE_TRANSITIONS, canTransition, classifyItem, defaultDisposition, dispositionOptions, effectiveDisposition, extractQrToken,
  finalQty, isCounted, quantityDiff, sampleSize, stocktakeAbilities, summarizeItems, validateCreatePayload, validateMarkPayload, type StocktakeItemLike,
} from '@/lib/workspace/general-affairs/stocktake-rules';

const eq = (o: Partial<StocktakeItemLike> = {}): StocktakeItemLike => ({ item_kind: 'EQUIPMENT', equipment_id: 'e1', ...o });
const qty = (o: Partial<StocktakeItemLike> = {}): StocktakeItemLike => ({ item_kind: 'QUANTITY', system_qty: 10, ...o });

describe('盤點狀態流轉', () => {
  it('合法流轉與權限', () => {
    const manage = { manage: true, approve: false };
    const approve = { manage: false, approve: true };
    expect(canTransition('COUNTING', 'start_recount', manage)).toBe(true);
    expect(canTransition('COUNTING', 'start_recount', approve)).toBe(false);
    expect(canTransition('RECOUNTING', 'submit', manage)).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'approve', approve)).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'approve', manage)).toBe(false);
    expect(canTransition('PENDING_APPROVAL', 'reject', approve)).toBe(true);
    expect(canTransition('RECOUNTING', 'reopen', manage)).toBe(true);
  });
  it('不能跳關或在結案後再動', () => {
    const both = { manage: true, approve: true };
    expect(canTransition('COUNTING', 'submit', both)).toBe(false);
    expect(canTransition('COUNTING', 'approve', both)).toBe(false);
    expect(canTransition('RECOUNTING', 'approve', both)).toBe(false);
    for (const a of STOCKTAKE_ACTIONS) {
      expect(canTransition('CLOSED', a, both), `CLOSED ${a}`).toBe(false);
      expect(canTransition('CANCELED', a, both), `CANCELED ${a}`).toBe(false);
    }
  });
  it('駁回與取消一定要寫原因，目標狀態都是合法狀態', () => {
    expect(STOCKTAKE_TRANSITIONS.reject.noteRequired).toBe(true);
    expect(STOCKTAKE_TRANSITIONS.cancel.noteRequired).toBe(true);
    for (const a of STOCKTAKE_ACTIONS) expect(STOCKTAKE_STATUSES).toContain(STOCKTAKE_TRANSITIONS[a].to);
  });
  it('各階段可做的事', () => {
    const a = stocktakeAbilities('COUNTING', { manage: true, approve: false });
    expect(a.can_count).toBe(true);
    expect(a.can_review).toBe(false);
    expect(stocktakeAbilities('RECOUNTING', { manage: true, approve: false }).can_review).toBe(true);
    // 店長只有初盤權限：能初盤、不能複盤或流轉
    const mgr = stocktakeAbilities('COUNTING', { manage: false, approve: false, countUnits: true });
    expect(mgr.can_count).toBe(true);
    expect(mgr.can_start_recount).toBe(false);
    expect(stocktakeAbilities('RECOUNTING', { manage: false, approve: false, countUnits: true }).can_count).toBe(false);
  });
});

describe('差異計算（與資料庫 ga_stocktake_item_tags 等價）', () => {
  it('設備：未盤、在、不在', () => {
    expect(classifyItem(eq())).toEqual(['UNCOUNTED']);
    expect(classifyItem(eq({ count_result: 'PRESENT', condition: 'GOOD' }))).toEqual([]);
    expect(classifyItem(eq({ count_result: 'ABSENT' }))).toEqual(['MISSING']);
  });
  it('複盤結果優先於初盤', () => {
    expect(classifyItem(eq({ count_result: 'ABSENT', recount_result: 'PRESENT' }))).toEqual([]);
    expect(classifyItem(eq({ count_result: 'PRESENT', recount_result: 'ABSENT' }))).toEqual(['MISSING']);
  });
  it('資料不符、閒置、毀損可同時成立', () => {
    expect(classifyItem(eq({ count_result: 'PRESENT', location_mismatch: true }))).toEqual(['MISMATCH']);
    expect(classifyItem(eq({ count_result: 'PRESENT', label_missing: true }))).toEqual(['MISMATCH']);
    expect(classifyItem(eq({ count_result: 'PRESENT', custodian_mismatch: true, condition: 'DAMAGED' }))).toEqual(['MISMATCH', 'DAMAGED']);
    expect(classifyItem(eq({ count_result: 'PRESENT', condition: 'IDLE' }))).toEqual(['IDLE']);
  });
  it('清冊外的盤點是盤盈', () => {
    expect(classifyItem({ item_kind: 'SURPLUS', count_result: 'PRESENT' })).toEqual(['SURPLUS']);
    expect(classifyItem({ item_kind: 'SURPLUS', count_result: 'PRESENT', condition: 'DAMAGED' })).toEqual(['SURPLUS', 'DAMAGED']);
  });
  it('數量品項：多了盤盈、少了盤虧、一樣沒差異、沒盤未盤', () => {
    expect(classifyItem(qty())).toEqual(['UNCOUNTED']);
    expect(classifyItem(qty({ counted_qty: 12 }))).toEqual(['SURPLUS']);
    expect(classifyItem(qty({ counted_qty: 7 }))).toEqual(['MISSING']);
    expect(classifyItem(qty({ counted_qty: 10 }))).toEqual([]);
    expect(classifyItem(qty({ counted_qty: '10.0000' }))).toEqual([]);
    expect(classifyItem(qty({ counted_qty: 7, recount_qty: 10 }))).toEqual([]);
  });
  it('數量差異與實盤數量', () => {
    expect(quantityDiff(qty({ counted_qty: 12.5 }))).toBe(2.5);
    expect(quantityDiff(qty({ counted_qty: 7, recount_qty: 9 }))).toBe(-1);
    expect(quantityDiff(qty())).toBeNull();
    expect(finalQty(qty({ counted_qty: 3, recount_qty: 0 }))).toBe(0);
    expect(quantityDiff(qty({ counted_qty: 0 }))).toBe(-10);
  });
  it('是否已盤', () => {
    expect(isCounted(eq())).toBe(false);
    expect(isCounted(eq({ count_result: 'ABSENT' }))).toBe(true);
    expect(isCounted(qty())).toBe(false);
    expect(isCounted(qty({ counted_qty: 0 }))).toBe(true);
    expect(isCounted({ item_kind: 'SURPLUS' })).toBe(true);
  });
  it('彙總', () => {
    const items: StocktakeItemLike[] = [
      eq({ count_result: 'PRESENT' }),
      eq({ count_result: 'ABSENT' }),
      eq({ count_result: 'PRESENT', condition: 'DAMAGED', location_mismatch: true }),
      eq(),
      qty({ counted_qty: 12 }),
      { item_kind: 'SURPLUS', count_result: 'PRESENT' },
    ];
    const s = summarizeItems(items);
    expect(s.total).toBe(6);
    expect(s.counted).toBe(5);
    expect(s.uncounted).toBe(1);
    expect(s.ok).toBe(1);
    expect(s.withDiff).toBe(4);
    expect(s.byTag).toEqual({ SURPLUS: 2, MISSING: 1, MISMATCH: 1, IDLE: 0, DAMAGED: 1, UNCOUNTED: 1 });
  });
});

describe('處理方式預設', () => {
  it('依種類與差異決定', () => {
    expect(defaultDisposition('EQUIPMENT', true, ['MISSING'])).toBe('SCRAP');
    expect(defaultDisposition('EQUIPMENT', true, ['MISMATCH', 'DAMAGED'])).toBe('UPDATE_RECORD');
    expect(defaultDisposition('EQUIPMENT', true, [])).toBe('NONE');
    expect(defaultDisposition('EQUIPMENT', true, ['UNCOUNTED'])).toBe('NONE');
    expect(defaultDisposition('QUANTITY', false, ['SURPLUS'])).toBe('ADJUST_QTY');
    expect(defaultDisposition('QUANTITY', false, [])).toBe('NONE');
    expect(defaultDisposition('QUANTITY', false, ['UNCOUNTED'])).toBe('NONE');
    expect(defaultDisposition('SURPLUS', false, ['SURPLUS'])).toBe('ADD_CARD');
    expect(defaultDisposition('SURPLUS', true, ['SURPLUS'])).toBe('NONE');
  });
  it('人工指定優先，沒指定用預設', () => {
    expect(effectiveDisposition(eq({ count_result: 'ABSENT' }))).toBe('SCRAP');
    expect(effectiveDisposition(eq({ count_result: 'ABSENT', disposition: 'INVESTIGATE' }))).toBe('INVESTIGATE');
  });
  it('各種類可選的處理方式', () => {
    expect(dispositionOptions('QUANTITY')).toEqual(['ADJUST_QTY', 'NONE']);
    expect(dispositionOptions('SURPLUS')).toContain('ADD_CARD');
    expect(dispositionOptions('EQUIPMENT')).not.toContain('ADJUST_QTY');
  });
});

describe('抽盤數量', () => {
  it('無條件進位且不超過總數', () => {
    expect(sampleSize(100, 20)).toBe(20);
    expect(sampleSize(10, 15)).toBe(2);
    expect(sampleSize(3, 1)).toBe(1);
    expect(sampleSize(3, 99)).toBe(3);
    expect(sampleSize(0, 50)).toBe(0);
  });
});

describe('輸入驗證', () => {
  const scope = { kind: 'STORE', id: '3737b4f9-0a0c-4c5b-8d6d-dadedc135187' };
  it('建立計畫', () => {
    const ok = validateCreatePayload({ name: ' 年度盤點 ', base_date: '2026-12-31', stocktake_type: 'FULL', scopes: [scope] });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value).toMatchObject({ name: '年度盤點', stocktake_type: 'FULL', sample_percent: null });
    expect(validateCreatePayload({ name: '', base_date: '2026-12-31', scopes: [scope] }).ok).toBe(false);
    expect(validateCreatePayload({ name: 'a', base_date: '', scopes: [scope] }).ok).toBe(false);
    expect(validateCreatePayload({ name: 'a', base_date: '2026-12-31', scopes: [] }).ok).toBe(false);
    expect(validateCreatePayload({ name: 'a', base_date: '2026-12-31', scopes: [{ kind: 'X', id: scope.id }] }).ok).toBe(false);
    expect(validateCreatePayload({ name: 'a', base_date: '2026-12-31', scopes: [{ kind: 'STORE', id: 'bad' }] }).ok).toBe(false);
  });
  it('抽盤要比例 1~99', () => {
    const base = { name: 'a', base_date: '2026-12-31', stocktake_type: 'SAMPLE', scopes: [scope] };
    expect(validateCreatePayload(base).ok).toBe(false);
    expect(validateCreatePayload({ ...base, sample_percent: 0 }).ok).toBe(false);
    expect(validateCreatePayload({ ...base, sample_percent: 100 }).ok).toBe(false);
    expect(validateCreatePayload({ ...base, sample_percent: 12.5 }).ok).toBe(false);
    expect(validateCreatePayload({ ...base, sample_percent: 20 }).ok).toBe(true);
  });
  it('初盤：設備要選在或不在', () => {
    expect(validateMarkPayload({}, 'EQUIPMENT').ok).toBe(false);
    expect(validateMarkPayload({ result: 'PRESENT' }, 'EQUIPMENT').ok).toBe(true);
    expect(validateMarkPayload({ result: 'PRESENT', condition: 'BROKEN' }, 'EQUIPMENT').ok).toBe(false);
    const v = validateMarkPayload({ result: 'PRESENT', condition: 'DAMAGED', location_mismatch: true, actual_location_text: ' 二樓 ', note: '破裂' }, 'EQUIPMENT');
    expect(v.ok && v.value).toMatchObject({ condition: 'DAMAGED', location_mismatch: true, actual_location_text: '二樓', note: '破裂' });
  });
  it('初盤：數量品項要有 0 以上、最多 4 位小數的實盤數', () => {
    expect(validateMarkPayload({}, 'QUANTITY').ok).toBe(false);
    expect(validateMarkPayload({ counted_qty: '' }, 'QUANTITY').ok).toBe(false);
    expect(validateMarkPayload({ counted_qty: -1 }, 'QUANTITY').ok).toBe(false);
    expect(validateMarkPayload({ counted_qty: 1.23456 }, 'QUANTITY').ok).toBe(false);
    expect(validateMarkPayload({ counted_qty: 0 }, 'QUANTITY').ok).toBe(true);
    expect(validateMarkPayload({ counted_qty: '12.5' }, 'QUANTITY').ok).toBe(true);
  });
});

describe('QR 與設備卡號辨識', () => {
  const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  it('永久網址取出 token', () => {
    expect(extractQrToken(`https://example.com/general-affairs/assets/scan/${token}`)).toBe(token);
    expect(extractQrToken(`/general-affairs/assets/scan/${token.toUpperCase()}?x=1`)).toBe(token);
  });
  it('單純 token 也可以；設備卡號不是 token', () => {
    expect(extractQrToken(token)).toBe(token);
    expect(extractQrToken('MONI20261204001')).toBeNull();
    expect(extractQrToken('')).toBeNull();
  });
});
