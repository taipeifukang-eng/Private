import { describe, expect, it } from 'vitest';
import { DPOS_CODE_MAX, dposDuplicateMessage, dposKey, normalizeDposCode } from '@/lib/workspace/general-affairs/item-master-rules';
import { validatePartPayload } from '@/lib/general-affairs/parts/validation';
import { emptyPart, partFromRow, partPayload, validatePartForm } from '../../../vue-workspace/src/lib/ga-parts';
import { partColumns, PART_SORT_COLUMNS } from '@/lib/workspace/general-affairs/rules';

// 第一期 B 組：DPOS 貨號（選填、不唯一、一個品號一格；去前後空白、上限 60 字、空白存 NULL）

describe('normalizeDposCode', () => {
  it('去前後空白；空白、空字串、null、undefined 都視為沒填（null）', () => {
    expect(normalizeDposCode('  DP-100234  ')).toBe('DP-100234');
    expect(normalizeDposCode('')).toBeNull();
    expect(normalizeDposCode('   ')).toBeNull();
    expect(normalizeDposCode(null)).toBeNull();
    expect(normalizeDposCode(undefined)).toBeNull();
  });
  it('數字也收（轉成文字）；內部空白保留', () => {
    expect(normalizeDposCode(1234567)).toBe('1234567');
    expect(normalizeDposCode('A B')).toBe('A B');
  });
  it('剛好 60 字可以、61 字報白話錯誤（用字元數，中文算 1 字）', () => {
    expect(DPOS_CODE_MAX).toBe(60);
    expect(normalizeDposCode('A'.repeat(60))).toBe('A'.repeat(60));
    expect(() => normalizeDposCode('A'.repeat(61))).toThrow('DPOS 貨號最多 60 個字');
    expect(normalizeDposCode('貨'.repeat(60))).toBe('貨'.repeat(60));
    expect(() => normalizeDposCode('貨'.repeat(61))).toThrow('60');
  });
});

describe('重複提示（只提示、不擋存）', () => {
  it('dposKey 去空白、不分大小寫（與資料庫 upper(dpos_code) 比對一致）', () => {
    expect(dposKey(' dp-1 ')).toBe('DP-1');
    expect(dposKey(null)).toBe('');
  });
  it('沒有重複回 null；有重複列出前 3 個品號並說明仍可儲存', () => {
    expect(dposDuplicateMessage([])).toBeNull();
    expect(dposDuplicateMessage(null)).toBeNull();
    const one = dposDuplicateMessage([{ part_code: '01MONI001', name: '27 吋螢幕' }])!;
    expect(one).toContain('01MONI001');
    expect(one).toContain('仍可儲存');
    const many = dposDuplicateMessage([1, 2, 3, 4].map((n) => ({ part_code: `01MONI00${n}`, name: `螢幕${n}` })))!;
    expect(many).toContain('4 個品號');
    expect(many).toContain('等');
    expect(many).not.toContain('01MONI004');
  });
});

describe('料件 API 驗證與欄位', () => {
  const base = { name: '螢幕', base_unit: '台' };
  it('新增與修改：dpos_code 被整理（去空白；空白存 null）；沒送就不出現在內容裡（不會把既有值清掉）', () => {
    expect(validatePartPayload({ ...base, dpos_code: ' DP-9 ' }).dpos_code).toBe('DP-9');
    expect(validatePartPayload({ ...base, dpos_code: '   ' }).dpos_code).toBeNull();
    expect('dpos_code' in validatePartPayload(base)).toBe(false);
    expect('dpos_code' in validatePartPayload({ name: 'x' }, { partial: true })).toBe(false);
    expect(validatePartPayload({ dpos_code: '' }, { partial: true }).dpos_code).toBeNull();
  });
  it('超過 60 字被擋', () => {
    expect(() => validatePartPayload({ ...base, dpos_code: 'X'.repeat(61) })).toThrow('60');
  });
  it('列表欄位與排序含 dpos_code；有沒有備註權限都有', () => {
    expect(partColumns(true).split(',')).toContain('dpos_code');
    expect(partColumns(false).split(',')).toContain('dpos_code');
    expect(PART_SORT_COLUMNS.has('dpos_code')).toBe(true);
  });
});

describe('前端表單轉換', () => {
  it('空白表單 dpos_code 是空字串；從列轉表單時 null 變空字串', () => {
    expect(emptyPart().dpos_code).toBe('');
    expect(partFromRow({ dpos_code: null }).dpos_code).toBe('');
    expect(partFromRow({ dpos_code: 'DP-1' }).dpos_code).toBe('DP-1');
  });
  it('送出內容帶 dpos_code；超過 60 字在畫面先擋', () => {
    const v = { ...emptyPart(), name: 'a', base_unit: '台', dpos_code: 'DP-1' };
    expect(partPayload(v, { canSeeNotes: false }).dpos_code).toBe('DP-1');
    expect(validatePartForm({ ...v, dpos_code: 'X'.repeat(61) }).dpos_code).toContain('60');
    expect(validatePartForm(v).dpos_code).toBeUndefined();
  });
});
