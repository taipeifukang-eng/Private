import { describe, expect, it } from 'vitest';
import { prefillPeople, previousMonth, validateAllowance } from '../../../lib/workspace/monthly-tools';
import { addMealRow, assignMealPerson, groupMeal, hasContent, isSkipped, mealCards, mealError, nameRowInError, newMealPerson, removeMealRow, toSave, withPrefill } from '../../../vue-workspace/src/allowance-prefill';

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

describe('誤餐費：一人一張卡', () => {
  const rec = (code: string, date: string, extra: Record<string, unknown> = {}) => ({ employee_code: code, employee_name: code, record_date: date, work_hours: '09:00-21:00', meal_period: '晚餐', employee_type: '非藥師', ...extra });
  const load = (saved: Record<string, any>[] = []) => groupMeal(withPrefill('meal', saved, people));
  const codes = (rows: Record<string, any>[]) => mealCards(rows).map((c) => [c.code, c.rows.map((x) => x.row.record_date)]);

  it('同一人合併一張卡並依日期排序；名單上其他人各一張空白卡', () => {
    expect(codes(load([rec('FK0002', '12/09'), rec('FK0002', '12/03')]))).toEqual([['FK0001', ['']], ['FK0002', ['12/03', '12/09']]]);
  });
  it('分組標記與 auto 不送出；整列空白的新列不存也不擋', () => {
    let rows = load([rec('FK0002', '12/03')]);
    rows = addMealRow(rows, rows[1]!.group);
    rows.push(newMealPerson());
    expect(mealError(rows)).toBe('');
    expect(toSave('meal', rows)).toEqual([rec('FK0002', '12/03')]);
  });
  it('加列接在同一張卡後面；刪到最後一列保留一列空白', () => {
    let rows = load();
    rows = addMealRow(rows, rows[0]!.group);
    expect(codes(rows)).toEqual([['FK0001', ['', '']], ['FK0002', ['']]]);
    rows = removeMealRow(removeMealRow(load([rec('FK0002', '12/03')]), 1), 1);
    expect(codes(rows)).toEqual([['FK0001', ['']], ['FK0002', ['']]]);
    expect(toSave('meal', rows)).toEqual([]);
  });
  it('空白列按移除換成的新空白列，內容與欄位順序都不變（不會被當成改過）', () => {
    const rows = load();
    const next = removeMealRow(rows, 0);
    expect(JSON.stringify(next)).toBe(JSON.stringify(rows));
  });
  it('各筆身分不同標成 mixed，不改寫', () => {
    const rows = load([rec('FK0002', '12/03'), rec('FK0002', '12/04', { employee_type: '藥師' })]);
    expect(mealCards(rows)[1]!.type).toBe('mixed');
    expect(toSave('meal', rows).map((r) => r.employee_type)).toEqual(['非藥師', '藥師']);
  });
  it('換人：整張卡更新員編、姓名與身分；選回同一人不動', () => {
    const rows = load([rec('FK0002', '12/03')]);
    expect(assignMealPerson(rows, rows[1]!.group, people[1]!).rows).toBe(rows);
    const next = assignMealPerson(rows, rows[1]!.group, { employee_code: 'FK0009', employee_name: '壬', is_pharmacist: true }).rows;
    expect(next[1]).toMatchObject({ employee_code: 'FK0009', employee_name: '壬', employee_type: '藥師', record_date: '12/03' });
  });
  it('選到已有卡的人：併進那張卡，不留多餘空白列', () => {
    let rows = load([rec('FK0002', '12/03')]);
    const blank = newMealPerson();
    let merged = assignMealPerson([...rows, blank], blank.group, people[1]!);
    expect(merged.group).toBe(rows[1]!.group);
    expect(codes(merged.rows)).toEqual([['FK0001', ['']], ['FK0002', ['12/03']]]);
    const filled = Object.assign(newMealPerson(), { record_date: '12/07' });
    merged = assignMealPerson([...rows, filled], filled.group, people[1]!);
    expect(codes(merged.rows)).toEqual([['FK0001', ['']], ['FK0002', ['12/03', '12/07']]]);
    // 兩邊都空白：只留一列
    rows = load();
    const other = newMealPerson();
    expect(codes(assignMealPerson([...rows, other], other.group, people[0]!).rows)).toEqual([['FK0001', ['']], ['FK0002', ['']]]);
  });
  it('填一半、清空已存紀錄、沒選人都擋下並講白話', () => {
    const half = load();
    half[1]!.record_date = '12/03';
    expect(mealError(half)).toBe('FK0002 乙：還沒填上班區間、誤餐時段');
    const cleared = load([rec('FK0002', '12/03')]);
    Object.assign(cleared[1]!, { record_date: '', work_hours: '', meal_period: '' });
    expect(mealError(cleared)).toContain('移除此列');
    expect(mealError([Object.assign(newMealPerson(), { record_date: '12/03' })])).toBe('請為每一張卡選擇人員，或移除空白卡');
  });
});
