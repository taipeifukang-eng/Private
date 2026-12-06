import { describe, expect, it } from 'vitest';
import { partCreateCategoryError, PART_CREATE_NEEDS_CATEGORY_MESSAGE, PART_CREATE_NO_MANUAL_CODE_MESSAGE } from '@/lib/workspace/general-affairs/item-master-rules';
import { validatePartPayload } from '@/lib/general-affairs/parts/validation';
import { emptyPart, partPayload, validatePartForm } from '../../../vue-workspace/src/lib/ga-parts';
import { BALANCE_CSV_COLUMNS, TRANSACTION_CSV_COLUMNS } from '@/lib/workspace/general-affairs/inventory-stock-rules';

const CAT = '11111111-1111-4111-8111-111111111111';

describe('A3 新增料件品類必選', () => {
  it('沒選品類就擋；有選品類但手打代碼也擋', () => {
    expect(partCreateCategoryError({})).toBe(PART_CREATE_NEEDS_CATEGORY_MESSAGE);
    expect(partCreateCategoryError({ item_category_id: '  ' })).toBe(PART_CREATE_NEEDS_CATEGORY_MESSAGE);
    expect(partCreateCategoryError({ item_category_id: CAT, part_code: 'ABC-1' })).toBe(PART_CREATE_NO_MANUAL_CODE_MESSAGE);
    expect(partCreateCategoryError({ item_category_id: CAT, part_code: '' })).toBeNull();
    expect(partCreateCategoryError({ item_category_id: CAT })).toBeNull();
  });
  it('舊料件分類 category_id 不再必填：空值轉 null、有值仍要是 uuid', () => {
    const base = { name: 'x', base_unit: '個' };
    expect((validatePartPayload(base) as any).category_id).toBeNull();
    expect((validatePartPayload({ ...base, category_id: '' }) as any).category_id).toBeNull();
    expect((validatePartPayload({ ...base, category_id: CAT }) as any).category_id).toBe(CAT);
    expect(() => validatePartPayload({ ...base, category_id: 'zz' })).toThrow('格式錯誤');
    expect('category_id' in (validatePartPayload({ name: 'y' }, { partial: true }) as any)).toBe(false);
  });
  it('前端表單：新增沒選品類要擋、不再要求料件分類；送出內容不含 category_id 與手打代碼', () => {
    const f = { ...emptyPart(), name: '滑鼠', base_unit: '個' };
    expect(validatePartForm(f, { creating: true }).item_category_id).toBeTruthy();
    expect(validatePartForm(f, { creating: true }).category_id).toBeUndefined();
    expect(validatePartForm(f).category_id).toBeUndefined();
    const out = partPayload({ ...f, item_category_id: CAT, part_code: 'MANUAL' }, { canSeeNotes: true, creating: true });
    expect('category_id' in out).toBe(false);
    expect('part_code' in out).toBe(false);
    expect(out.item_category_id).toBe(CAT);
  });
});

describe('F 匯出欄位用「品號」', () => {
  it('庫存餘額與流水匯出不再有「料件代碼」，改「品號」並附「舊代碼」', () => {
    for (const cols of [BALANCE_CSV_COLUMNS, TRANSACTION_CSV_COLUMNS] as any[]) {
      const heads = cols.map((c: any) => c.header);
      expect(heads).not.toContain('料件代碼');
      expect(heads).toContain('品號');
      expect(heads).toContain('舊代碼');
    }
    const row: any = { part: { part_code: '01MONI001', legacy_part_code: 'OLD-1' } };
    const v = (cols: any[], h: string) => cols.find((c) => c.header === h).value(row);
    expect(v(BALANCE_CSV_COLUMNS as any, '品號')).toBe('01MONI001');
    expect(v(BALANCE_CSV_COLUMNS as any, '舊代碼')).toBe('OLD-1');
  });
});
