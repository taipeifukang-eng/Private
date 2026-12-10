import { describe, expect, it } from 'vitest';
import { BATCH_SEND_FINANCE_MAX, batchPickMany, batchPickNoList, batchPickOne, batchSummaryText, canTransition, validateBatchSendFinancePayload } from '@/lib/workspace/general-affairs/payment-request-rules';

// 批次送財會（第一期第一批驗收）：輸入驗證與規則。實際逐張處理在 API（整合測試 G45-pay 與劇本 GAP1 驗證）。
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2038-01-01T00:00:00.000Z';
const item = (n: number) => ({ id: id(n), expected_updated_at: at });

describe('validateBatchSendFinancePayload', () => {
  it('上限是 200 張', () => expect(BATCH_SEND_FINANCE_MAX).toBe(200));
  it('合法：回傳 items，會去除 id 前後空白', () => {
    const r = validateBatchSendFinancePayload({ items: [item(1), { id: ` ${id(2)} `, expected_updated_at: at }], idempotency_key: 'k' });
    expect(r.items).toEqual([item(1), item(2)]);
  });
  it('200 張可以、201 張擋下並寫出張數', () => {
    expect(validateBatchSendFinancePayload({ items: Array.from({ length: 200 }, (_, i) => item(i + 1)) }).items).toHaveLength(200);
    expect(() => validateBatchSendFinancePayload({ items: Array.from({ length: 201 }, (_, i) => item(i + 1)) })).toThrow(/最多批次送財會 200 張.*201 張/);
  });
  it('沒有勾選、不是陣列', () => {
    expect(() => validateBatchSendFinancePayload({ items: [] })).toThrow('請至少勾選一張請款單');
    expect(() => validateBatchSendFinancePayload({})).toThrow('請至少勾選一張請款單');
    expect(() => validateBatchSendFinancePayload({ items: 'x' })).toThrow('請至少勾選一張請款單');
  });
  it('id 格式錯誤、重複、缺版本資訊、版本格式錯誤', () => {
    expect(() => validateBatchSendFinancePayload({ items: [{ id: 'abc', expected_updated_at: at }] })).toThrow(/id 格式錯誤/);
    expect(() => validateBatchSendFinancePayload({ items: [item(1), item(1)] })).toThrow('同一張請款單不可重複勾選');
    expect(() => validateBatchSendFinancePayload({ items: [{ id: id(1) }] })).toThrow(/缺少版本資訊/);
    expect(() => validateBatchSendFinancePayload({ items: [{ id: id(1), expected_updated_at: 'not-a-date' }] })).toThrow(/缺少版本資訊/);
    expect(() => validateBatchSendFinancePayload({ items: [null] })).toThrow(/格式錯誤/);
  });
  it('不接受多餘欄位（不能夾帶 action、status）', () => {
    expect(() => validateBatchSendFinancePayload({ items: [item(1)], action: 'void' })).toThrow('不支援的欄位：action');
    expect(() => validateBatchSendFinancePayload({ items: [{ ...item(1), status: 'PAID' }] })).toThrow('不支援的欄位：status');
  });
});

describe('批次送財會沿用單張規則', () => {
  it('只有待送簽可送財會（草稿、退回補件、已送財會、已付款、已作廢都不行）', () => {
    expect(canTransition('PENDING_SIGN', 'send_finance')).toBe(true);
    for (const s of ['DRAFT', 'RETURNED', 'SENT_TO_FINANCE', 'PAID', 'VOID'] as const) expect(canTransition(s, 'send_finance')).toBe(false);
  });
  it('結果總結文字', () => expect(batchSummaryText({ succeeded: [{} as any, {} as any], skipped: [{} as any] })).toBe('成功 2 張，略過 1 張'));
});

describe('批次勾選（跨頁保留、上限 200）', () => {
  const row = (n: number) => ({ id: id(n), pr_no: `PY-20261209-${String(n).padStart(3, '0')}`, updated_at: at });
  it('勾選與取消；跨頁保留先前勾選', () => {
    let m = batchPickOne(new Map(), row(1), true).map;
    m = batchPickMany(m, [row(2), row(3)], true).map; // 翻到下一頁再全選
    expect([...m.keys()]).toEqual([id(1), id(2), id(3)]);
    m = batchPickOne(m, row(2), false).map;
    expect([...m.keys()]).toEqual([id(1), id(3)]);
    expect(batchPickNoList(m)).toEqual(['PY-20261209-001', 'PY-20261209-003']);
  });
  it('第 201 張擋下並提示；已勾的再勾不算超量', () => {
    const rows = Array.from({ length: 200 }, (_, i) => row(i + 1));
    const full = batchPickMany(new Map(), rows, true);
    expect(full.map.size).toBe(200); expect(full.msg).toBe('');
    const over = batchPickOne(full.map, row(201), true);
    expect(over.map.size).toBe(200); expect(over.msg).toMatch(/最多批次送財會 200 張/);
    expect(batchPickOne(full.map, row(5), true).msg).toBe('');
  });
  it('本頁全選超過上限：只勾到上限並提示', () => {
    const start = batchPickMany(new Map(), Array.from({ length: 199 }, (_, i) => row(i + 1)), true).map;
    const r = batchPickMany(start, [row(200), row(201), row(202)], true);
    expect(r.map.size).toBe(200); expect(r.msg).toMatch(/超過的沒有勾選/);
  });
  it('不改動傳入的表', () => {
    const cur = new Map(); batchPickOne(cur, row(1), true); expect(cur.size).toBe(0);
  });
});
