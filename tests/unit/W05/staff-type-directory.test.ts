import { describe, expect, it } from 'vitest';
import { employeeDirectory } from '../../../lib/workspace/employee-directory';
import { parseStaffType } from '../../../lib/workspace/employee-org-units';

// 員工管理「門市人員／總部人員」：directory 回傳類別、同員編多列的取列邏輯、類別參數解析。
const base = { birthday: null, newbie_level: null, employment_status: 'active' };
const unit = { code: 'HR01004', name: '總務組' };

describe('employeeDirectory 人員類別', () => {
  it('回傳 staff_type、store_name、org_unit_id、org_unit_label；總部列帶單位', () => {
    const [hq, st] = employeeDirectory([
      { ...base, employee_code: 'FK2', employee_name: 'B', start_date: null, current_position: '店員', is_active: true, last_movement_date: null, staff_type: 'hq', org_unit_id: 'u1', org_unit: unit, store: { store_name: '總部' } },
      { ...base, employee_code: 'FK1', employee_name: 'A', start_date: null, current_position: '店員', is_active: true, last_movement_date: null, staff_type: 'store', store: { store_name: '一店' } },
    ], [], []).sort((a, b) => b.employee_code.localeCompare(a.employee_code));
    expect(hq).toMatchObject({ staff_type: 'hq', org_unit_id: 'u1', org_unit_label: 'HR01004 總務組', store_name: '總部' });
    expect(st).toMatchObject({ staff_type: 'store', org_unit_id: null, org_unit_label: null, store_name: '一店' });
  });
  it('沒有 staff_type 的舊資料與只存在月結／異動的員工一律是 store', () => {
    const rows = employeeDirectory([{ ...base, employee_code: 'FK3', employee_name: 'C', start_date: null, current_position: null, is_active: true, last_movement_date: null }], [{ employee_code: 'FK4', employee_name: 'D', position: '店員', year_month: '2026-01', monthly_status: 'full_month', start_date: null }], []);
    expect(rows.map(r => r.staff_type)).toEqual(['store', 'store']);
  });
  it('同員編多列：在職列優先，再取 last_movement_date 最新', () => {
    const mk = (o: any) => ({ ...base, employee_code: 'FK5', employee_name: 'E', start_date: null, current_position: '店員', ...o });
    const a = employeeDirectory([mk({ is_active: false, employment_status: 'resigned', last_movement_date: '2026-12-01', staff_type: 'store' }), mk({ is_active: true, last_movement_date: '2026-01-01', staff_type: 'hq' })], [], [])[0];
    expect(a.staff_type).toBe('hq');
    const b = employeeDirectory([mk({ is_active: true, last_movement_date: '2026-01-01', staff_type: 'hq' }), mk({ is_active: true, last_movement_date: '2026-06-01', staff_type: 'store' })], [], [])[0];
    expect(b.staff_type).toBe('store');
  });
});

describe('employeeDirectory 正職／兼職', () => {
  const mk = (o: any) => ({ ...base, employee_code: 'FK6', employee_name: 'F', start_date: null, current_position: '店員', ...o });
  it('帶出主檔 employment_type；同員編多列跟著被選中的在職列', () => {
    const a = employeeDirectory([mk({ is_active: false, employment_status: 'resigned', last_movement_date: '2026-12-01', employment_type: 'full_time' }), mk({ is_active: true, last_movement_date: '2026-01-01', employment_type: 'part_time' })], [], [])[0];
    expect(a.employment_type).toBe('part_time');
    const b = employeeDirectory([mk({ is_active: true, employment_type: 'full_time' })], [], [])[0];
    expect(b.employment_type).toBe('full_time');
  });
  it('空值、未知值、沒有主檔列（月結或異動補出的人）皆為 null', () => {
    const rows = employeeDirectory([mk({ is_active: true, employment_type: null }), mk({ employee_code: 'FK7', is_active: true, employment_type: 'other' })],
      [{ employee_code: 'FK8', employee_name: 'G', position: '店員', year_month: '2026-01', monthly_status: 'full_month', start_date: null }],
      [{ employee_code: 'FK9', employee_name: 'H', movement_type: 'onboarding', new_value: null, movement_date: '2026-02-01' }]);
    expect(rows.map(r => r.employment_type)).toEqual([null, null, null, null]);
  });
});

describe('parseStaffType', () => {
  it('沒帶回 undefined、合法值原樣、其他回 null', () => {
    expect(parseStaffType(undefined)).toBeUndefined();
    expect(parseStaffType('hq')).toBe('hq');
    expect(parseStaffType('store')).toBe('store');
    for (const bad of ['HQ', '', null, 1]) expect(parseStaffType(bad)).toBeNull();
  });
});
