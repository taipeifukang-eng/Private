import { describe, expect, it } from 'vitest';
import { addDays, backdateRange, isBackfilled, isRealDate, taipeiDateOf, taipeiToday, validateOrderedOn, validateReportedOn } from '../../../lib/workspace/general-affairs/backdate-rules';
import { priceHistory, validateActionPayload } from '../../../lib/workspace/general-affairs/purchase-order-rules';
import { REQUEST_SORT } from '../../../lib/workspace/general-affairs/request-rules';

// F1 日期補登：純規則。今天用注入的 now 固定（台北 2026-11-28 12:00）。
const NOW = new Date('2026-11-28T04:00:00Z'); // 台北 12:00
const exp = '2026-11-28T00:00:00.000Z';

describe('F1 補登日期規則', () => {
  it('台北今天：UTC 前一天 16:00 之後已經是台北隔天', () => {
    expect(taipeiToday(new Date('2026-11-27T15:59:59Z'))).toBe('2026-11-27');
    expect(taipeiToday(new Date('2026-11-27T16:00:00Z'))).toBe('2026-11-28');
    expect(taipeiToday(NOW)).toBe('2026-11-28');
  });
  it('日期加減與真實日期檢查', () => {
    expect(addDays('2026-11-28', -60)).toBe('2026-09-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(isRealDate('2026-02-30')).toBe(false);
    expect(isRealDate('2026-02-28')).toBe(true);
    expect(isRealDate('2026-2-8')).toBe(false);
  });
  it('可選範圍＝今天往前 60 天（含頭尾）', () => {
    expect(backdateRange(NOW)).toEqual({ min: '2026-09-29', max: '2026-11-28' });
  });
  for (const [name, fn, label] of [['需求單實際提出日', validateReportedOn, '實際提出日'], ['採購單實際下訂日', validateOrderedOn, '實際下訂日']] as const) {
    describe(name, () => {
      it('空值（含空白、null、undefined）＝不補登', () => {
        expect(fn(undefined, NOW)).toBeNull();
        expect(fn(null, NOW)).toBeNull();
        expect(fn('', NOW)).toBeNull();
        expect(fn('   ', NOW)).toBeNull();
      });
      it('今天、今天 − 59、今天 − 60 都可以', () => {
        expect(fn('2026-11-28', NOW)).toBe('2026-11-28');
        expect(fn('2026-09-30', NOW)).toBe('2026-09-30');
        expect(fn('2026-09-29', NOW)).toBe('2026-09-29');
        expect(fn(' 2026-10-15 ', NOW)).toBe('2026-10-15');
      });
      it('明天（未來）被擋，白話訊息', () => {
        expect(() => fn('2026-11-29', NOW)).toThrow(`${label}不可晚於今天`);
      });
      it('今天 − 61 被擋，訊息帶可補登的最早日期', () => {
        expect(() => fn('2026-09-28', NOW)).toThrow(`${label}不可早於 60 天前（2026-09-29 以後才可補登）`);
      });
      it('格式錯與不存在的日期', () => {
        expect(() => fn('2026/11/20', NOW)).toThrow(`${label}格式錯誤`);
        expect(() => fn('11-20', NOW)).toThrow(`${label}格式錯誤`);
        expect(() => fn('2026-02-30', NOW)).toThrow(`${label}不存在`);
      });
      it('台北午夜前後：UTC 還是前一天但台北已經是隔天，「今天」以台北為準', () => {
        const justAfterMidnightTaipei = new Date('2026-11-27T16:30:00Z'); // 台北 11/28 00:30
        expect(fn('2026-11-28', justAfterMidnightTaipei)).toBe('2026-11-28');
        expect(() => fn('2026-11-29', justAfterMidnightTaipei)).toThrow('不可晚於今天');
        const justBeforeMidnightTaipei = new Date('2026-11-27T15:30:00Z'); // 台北 11/27 23:30
        expect(() => fn('2026-11-28', justBeforeMidnightTaipei)).toThrow('不可晚於今天');
      });
    });
  }
  it('補登標示：實際日期與事件的台北日期不同才算補登', () => {
    expect(taipeiDateOf('2026-11-27T16:30:00Z')).toBe('2026-11-28');
    expect(isBackfilled('2026-11-05', '2026-11-28T04:00:00Z')).toBe(true);
    expect(isBackfilled('2026-11-28', '2026-11-28T04:00:00Z')).toBe(false);
    // 台北隔天凌晨建立、提出日填台北當天＝不是補登（用台北日期比，不是 UTC）
    expect(isBackfilled('2026-11-28', '2026-11-27T16:30:00Z')).toBe(false);
    expect(isBackfilled(null, '2026-11-28T04:00:00Z')).toBe(false);
    expect(isBackfilled('2026-11-05', null)).toBe(false);
    expect(isBackfilled('2026-11-05T00:00:00', '2026-11-05T04:00:00Z')).toBe(false);
  });
});

describe('F1 採購單動作 payload 與歷史價', () => {
  const base = { action: 'place_order', expected_updated_at: exp };
  it('下訂可帶 ordered_on；只有開啟 allowOrderedOn 才收，且只有下訂動作可以帶', () => {
    expect(validateActionPayload({ ...base, ordered_on: '2026-11-15' }, undefined, { allowOrderedOn: true, now: NOW })).toMatchObject({ action: 'place_order', ordered_on: '2026-11-15' });
    expect(validateActionPayload(base, undefined, { allowOrderedOn: true, now: NOW }).ordered_on).toBeNull();
    expect(() => validateActionPayload({ ...base, ordered_on: '2026-11-15' })).toThrow('不支援的欄位：ordered_on');
    expect(() => validateActionPayload({ ...base, action: 'approve', ordered_on: '2026-11-15' }, undefined, { allowOrderedOn: true, now: NOW })).toThrow('只有下訂可以填實際下訂日');
  });
  it('下訂日不可晚於今天、不可早於 60 天前，可以早於採購單建立日（不檢查建立日）', () => {
    expect(() => validateActionPayload({ ...base, ordered_on: '2026-11-29' }, undefined, { allowOrderedOn: true, now: NOW })).toThrow('實際下訂日不可晚於今天');
    expect(() => validateActionPayload({ ...base, ordered_on: '2026-09-28' }, undefined, { allowOrderedOn: true, now: NOW })).toThrow('實際下訂日不可早於 60 天前');
    expect(validateActionPayload({ ...base, ordered_on: '2026-09-29' }, undefined, { allowOrderedOn: true, now: NOW }).ordered_on).toBe('2026-09-29');
  });
  it('歷史價依實際下訂日排序（補登的單照實際日期排，不是登錄時間）', () => {
    const rows = [
      { status: 'ORDERED', part_id: 'p', po_no: 'PO-A', unit_price: 10, quantity: 1, ordered_at: '2026-11-20T02:00:00Z', ordered_on: '2026-11-20' },
      // 11/25 才登錄，但實際是 11/10 下的單：應排在 11/20 之後
      { status: 'ORDERED', part_id: 'p', po_no: 'PO-B', unit_price: 11, quantity: 1, ordered_at: '2026-11-25T02:00:00Z', ordered_on: '2026-11-10' },
      { status: 'CLOSED', part_id: 'p', po_no: 'PO-C', unit_price: 12, quantity: 1, ordered_at: '2026-11-01T02:00:00Z' }, // 舊資料沒有 ordered_on，退回事件日期
      { status: 'DRAFT', part_id: 'p', po_no: 'PO-D', unit_price: 13, quantity: 1, ordered_at: null, ordered_on: null },
    ];
    expect(priceHistory(rows, 'p').map((r) => r.po_no)).toEqual(['PO-A', 'PO-B', 'PO-C']);
  });
});

describe('F1 需求單排序', () => {
  it('可依實際提出日排序（列表預設）', () => {
    expect(REQUEST_SORT.has('reported_on')).toBe(true);
    expect(REQUEST_SORT.has('created_at')).toBe(true);
  });
});
