import { describe, expect, it } from 'vitest';
import {
  MAX_STORES_PER_SAVE, REAPPLY_BIG_COUNT, UNMAPPED_FRANCHISE_TEXT, filterStoreRows, moveConfirmText, parseReapplyPayload, reapplyDryText, reapplyResultText, storeMapLabel, validateBuyerStoresPayload, type StoreMapRow,
} from '../../../lib/workspace/general-affairs/buyer-store-rules';

const S1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const S2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('validateBuyerStoresPayload（POST buyer-companies/:id/stores）', () => {
  it('門市去重轉小寫；可以是空清單（取消全部）；版本字串原樣傳回', () => {
    const v = '2026-11-30T10:20:30.123456+00:00';
    expect(validateBuyerStoresPayload({ store_ids: [S1, S1.toUpperCase(), S2], confirm_move: true, expected_version: v })).toEqual({ store_ids: [S1, S2], confirm_move: true, expected_version: v });
    expect(validateBuyerStoresPayload({ store_ids: [] })).toEqual({ store_ids: [], confirm_move: false, expected_version: null });
  });
  it('格式錯誤、未知欄位、超過 500 間、版本格式錯誤都丟錯', () => {
    expect(() => validateBuyerStoresPayload({})).toThrow('適用門市清單');
    expect(() => validateBuyerStoresPayload({ store_ids: 'x' })).toThrow();
    expect(() => validateBuyerStoresPayload({ store_ids: ['nope'] })).toThrow('第 1 間');
    expect(() => validateBuyerStoresPayload({ store_ids: [], bogus: 1 })).toThrow('不支援的欄位');
    expect(() => validateBuyerStoresPayload({ store_ids: [], confirm_move: 'yes' })).toThrow();
    expect(() => validateBuyerStoresPayload({ store_ids: [], expected_version: 'yesterday' })).toThrow('版本');
    const many = Array.from({ length: MAX_STORES_PER_SAVE + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(() => validateBuyerStoresPayload({ store_ids: many })).toThrow('500');
  });
});

describe('parseReapplyPayload（POST buyer-companies/stores/reapply）', () => {
  it('預設只試算；月份補成當月 1 日；門市可省略', () => {
    expect(parseReapplyPayload({ company_id: C1 })).toEqual({ company_id: C1, store_ids: null, from_month: null, dry_run: true });
    expect(parseReapplyPayload({ company_id: C1, store_ids: [S1], from_month: '2036-05', dry_run: false })).toEqual({ company_id: C1, store_ids: [S1], from_month: '2036-05-01', dry_run: false });
  });
  it('格式錯誤丟錯', () => {
    expect(() => parseReapplyPayload({})).toThrow('買受人公司');
    expect(() => parseReapplyPayload({ company_id: C1, from_month: '2036-99' })).toThrow('起始月份');
    expect(() => parseReapplyPayload({ company_id: C1, store_ids: 'x' })).toThrow();
    expect(() => parseReapplyPayload({ company_id: C1, dry_run: 'no' })).toThrow();
    expect(() => parseReapplyPayload({ company_id: C1, x: 1 })).toThrow('不支援的欄位');
  });
});

describe('清單篩選與文字', () => {
  const rows: StoreMapRow[] = [
    { store_id: S1, store_code: 'VW001', store_name: '測試一店', short_name: '一店', is_active: true, is_franchise: false, buyer_company_id: C1 },
    { store_id: S2, store_code: 'FR010', store_name: '百福新豐', short_name: null, is_active: true, is_franchise: true, buyer_company_id: null },
    { store_id: 'x', store_code: 'FR011', store_name: '已停用加盟', short_name: null, is_active: false, is_franchise: true, buyer_company_id: null },
  ];
  it('關鍵字（代號或名稱）與「只看尚未設定的加盟店」（不含已停用）', () => {
    expect(filterStoreRows(rows, '', false)).toHaveLength(3);
    expect(filterStoreRows(rows, 'vw0', false).map((r) => r.store_code)).toEqual(['VW001']);
    expect(filterStoreRows(rows, '新豐', false).map((r) => r.store_code)).toEqual(['FR010']);
    expect(filterStoreRows(rows, '', true).map((r) => r.store_code)).toEqual(['FR010']);
  });
  it('標籤、提醒與搬移確認、歷史帳單結果說明', () => {
    expect(storeMapLabel(rows[0])).toBe('VW001 一店');
    expect(storeMapLabel(rows[1])).toBe('FR010 百福新豐');
    expect(UNMAPPED_FRANCHISE_TEXT(0)).toBe('');
    expect(UNMAPPED_FRANCHISE_TEXT(3)).toContain('加盟店 3 間尚未設定買受人');
    expect(moveConfirmText([{ store_code: 'VW001', short_name: '一店', company_name: '甲公司' }], '乙公司')).toContain('確定改成「乙公司」');
    expect(moveConfirmText([{ store_code: 'VW001', short_name: '一店', company_name: '甲公司' }], '乙公司')).toContain('VW001 一店（目前：甲公司）');
    const t = reapplyResultText({ count: 3, updated: 3, skipped_draft_count: 2, skipped_draft_requests: ['PY-1', 'PY-2'], skipped_locked_count: 1 });
    expect(t).toContain('已把 3 張尚未請款的歷史帳單改成這家買受人');
    expect(t).toContain('2 張在草稿請款單內沒有更動（PY-1、PY-2）');
    expect(t).toContain('1 張已在已送出或已付款的請款單內');
    expect(reapplyResultText({ count: 0, updated: 0 })).toBe('已把 0 張尚未請款的歷史帳單改成這家買受人');
  });
});

describe('reapplyDryText（儲存前試算）', () => {
  it('張數、草稿與鎖定的說明；張數很多要再確認的門檻是 50', () => {
    expect(REAPPLY_BIG_COUNT).toBe(50);
    expect(reapplyDryText({ count: 3 })).toBe('會有 3 張尚未請款的歷史帳單改成這家買受人。');
    const t = reapplyDryText({ count: 3, skipped_draft_count: 1, skipped_draft_requests: ['PY-1'], skipped_locked_count: 2 });
    expect(t).toContain('另有 1 張在草稿請款單內不會更動（PY-1）');
    expect(t).toContain('2 張在已送出或已付款的請款單內已鎖定');
  });
});
