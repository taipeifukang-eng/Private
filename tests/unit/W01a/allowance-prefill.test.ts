import { describe, expect, it } from 'vitest';
import { prefillPeople, previousMonth, validateAllowance } from '../../../lib/workspace/monthly-tools';
import { hasContent, isSkipped, nameRowInError, toSave, withPrefill } from '../../../vue-workspace/src/allowance-prefill';

const people = [
  { employee_code: 'FK0001', employee_name: '甲', position: '店長', is_pharmacist: false },
  { employee_code: 'FK0002', employee_name: '乙', position: '專員', is_pharmacist: true },
];
const kinds = ['support', 'transport', 'talent', 'spring', 'meal'];

describe('獎金／津貼視窗自動帶出名單', () => {
  it('前一個月，1 月要回到去年 12 月', () => {
    expect(previousMonth('2026-12')).toBe('2026-11');
    expect(previousMonth('2027-01')).toBe('2026-12');
  });
  it('名單去掉沒有員編或姓名的列，員編去重並排序', () => {
    expect(prefillPeople([{ employee_code: 'fk0002', employee_name: '乙' }, { employee_code: 'FK0002', employee_name: '乙' }, { employee_code: null, employee_name: '無' }, { employee_code: 'FK0003', employee_name: ' ' }, { employee_code: 'FK0001', employee_name: '甲' }]).map((p) => p.employee_code)).toEqual(['FK0001', 'FK0002']);
  });
  it.each(kinds)('%s：都沒填就一筆也不送出', (kind) => {
    const rows = withPrefill(kind, [], people);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => isSkipped(kind, r))).toBe(true);
    expect(toSave(kind, rows)).toEqual([]);
  });
  it('已存的人不重複帶出，同一人多筆保留；存過的 0 元列照留', () => {
    const saved = [{ employee_code: 'FK0002', employee_name: '乙', bonus_amount: 0 }, { employee_code: 'FK0002', employee_name: '乙', bonus_amount: 5 }];
    const rows = withPrefill('support', saved, people);
    expect(rows.map((r) => [r.employee_code, !!r.auto])).toEqual([['FK0001', true], ['FK0002', false], ['FK0002', false]]);
    expect(toSave('support', rows)).toEqual(saved);
  });
  it('身分與分類自動帶，但不算有填', () => {
    expect(withPrefill('spring', [], people).map((r) => [r.category, r.bonus_amount])).toEqual([['主管', 0], ['藥師', 0]]);
    expect(withPrefill('meal', [], people).map((r) => r.employee_type)).toEqual(['非藥師', '藥師']);
  });
  it('填一半的列要送出檢查，不能默默略過', () => {
    expect(hasContent('meal', { record_date: '12/03' })).toBe(true);
    expect(hasContent('talent', { cultivation_target: '新人' })).toBe(true);
    expect(hasContent('spring', { bonus_amount: 1500 })).toBe(true);
  });
  it('填好的列通過伺服器檢查，且不帶畫面標記', () => {
    const rows = withPrefill('talent', [], people);
    Object.assign(rows[1], { cultivation_bonus: 300, cultivation_target: '新人' });
    expect(validateAllowance('talent', toSave('talent', rows), '2026-12')).toEqual([{ employee_code: 'FK0002', employee_name: '乙', cultivation_bonus: 300, cultivation_target: '新人' }]);
    expect(toSave('talent', rows)[0]).not.toHaveProperty('auto');
  });
  it('錯誤訊息的列號改成人名', () => {
    expect(nameRowInError('第 1 列：交通費須填寫原因', [{ employee_code: 'FK0002', employee_name: '乙' }])).toBe('FK0002 乙：交通費須填寫原因');
    expect(nameRowInError('儲存失敗', [])).toBe('儲存失敗');
  });
});
