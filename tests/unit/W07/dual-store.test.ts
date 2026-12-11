import { describe, expect, it } from 'vitest';
import {
  DUAL_BLOCK_HINT, DUAL_TYPES, MAX_DUAL_OPS, dualActiveKey, dualBlockedRows, dualCheckTargets, dualErrorOf, dualErrors, dualOpNumber, dualOpStoreIds, isDualBlockedMovement, isDualType, validateDualOps,
} from '../../../lib/workspace/dual-store';
import { historyMovementTypes } from '../../../lib/workspace/employee-movements';
import { movementTypes, validateMovementFields } from '../../../lib/workspace/movement-fields';
import { validateMovementReferences } from '../../../lib/workspace/movement-references';
import { movementErrors } from '../../../lib/workspace/movement-errors';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const assign = (o: Record<string, unknown> = {}) => ({ action: 'assign', employee_code: 'fkf70001', employee_name: '王小明', effective_date: '2099-08-10', stores: [{ store_id: A, role: 'manager' }, { store_id: B, role: 'acting_manager' }], notes: '', ...o });
const end = (o: Record<string, unknown> = {}) => ({ action: 'end', employee_code: 'FKF70001', employee_name: '王小明', effective_date: '2099-09-01', keep_store_id: A, notes: '', ...o });

describe('validateDualOps 輸入驗證', () => {
  it('擔任：合法輸入通過，員編轉大寫、門市 id 轉小寫', () => {
    const r = validateDualOps([assign({ stores: [{ store_id: A.toUpperCase(), role: 'manager' }, { store_id: B, role: 'acting_manager' }] })]);
    expect(r.valid).toBe(true);
    expect(r.ops[0]).toMatchObject({ action: 'assign', employee_code: 'FKF70001', stores: [{ store_id: A, role: 'manager' }, { store_id: B, role: 'acting_manager' }] });
  });
  it('取消：合法輸入通過；同日改組＝取消＋擔任可一起送', () => {
    expect(validateDualOps([end()]).valid).toBe(true);
    const r = validateDualOps([end({ effective_date: '2099-09-01' }), assign({ effective_date: '2099-09-01', stores: [{ store_id: A, role: 'manager' }, { store_id: C, role: 'manager' }] })]);
    expect(r.valid).toBe(true);
    expect(r.ops.map((o) => o.action)).toEqual(['end', 'assign']);
  });
  it('動作數量限制 1～10', () => {
    expect(validateDualOps([]).valid).toBe(false);
    expect(validateDualOps('x').valid).toBe(false);
    expect(validateDualOps(Array.from({ length: MAX_DUAL_OPS + 1 }, () => end())).valid).toBe(false);
    expect(validateDualOps(Array.from({ length: MAX_DUAL_OPS }, () => end())).valid).toBe(true);
  });
  it('擔任至少 2 間門市、不可重複、每間要有有效角色', () => {
    expect(validateDualOps([assign({ stores: [{ store_id: A, role: 'manager' }] })]).errors[0].message).toContain('至少要選 2 間');
    expect(validateDualOps([assign({ stores: [{ store_id: A, role: 'manager' }, { store_id: A.toUpperCase(), role: 'manager' }] })]).errors.some((e) => e.message.includes('重複'))).toBe(true);
    expect(validateDualOps([assign({ stores: [{ store_id: A, role: 'manager' }, { store_id: B, role: 'boss' }] })]).errors.some((e) => e.message.includes('店長或代理店長'))).toBe(true);
    expect(validateDualOps([assign({ stores: [{ store_id: A, role: 'manager' }, { store_id: 'x', role: 'manager' }] })]).errors.some((e) => e.message.includes('有效的門市'))).toBe(true);
    expect(validateDualOps([assign({ stores: 'abc' })]).valid).toBe(false);
  });
  it('取消必須有留任門市；員編、姓名、日期、備註長度檢查', () => {
    expect(validateDualOps([end({ keep_store_id: '' })]).errors[0].field).toBe('keep_store_id');
    expect(validateDualOps([end({ employee_code: 'bad code!' })]).errors[0].field).toBe('employee_code');
    expect(validateDualOps([end({ employee_name: '' })]).errors[0].field).toBe('employee_name');
    expect(validateDualOps([end({ effective_date: '2099-02-30' })]).errors[0].field).toBe('effective_date');
    expect(validateDualOps([end({ effective_date: '115-01-01' })]).errors[0].field).toBe('effective_date');
    expect(validateDualOps([end({ notes: 'x'.repeat(5001) })]).errors[0].field).toBe('notes');
    expect(validateDualOps([{ action: 'void' }]).errors[0].field).toBe('action');
  });
  it('不同員工的動作不能放在同一次', () => {
    const r = validateDualOps([end(), end({ employee_code: 'FKF70002' })]);
    expect(r.valid).toBe(false);
    expect(r.errors.at(-1)?.message).toContain('同一位員工');
  });
  it('欄位型別不是文字會被擋', () => {
    expect(validateDualOps([end({ employee_code: 123 })]).valid).toBe(false);
  });
  it('dualOpStoreIds：去重後列出所有用到的門市', () => {
    const r = validateDualOps([end(), assign({ stores: [{ store_id: A, role: 'manager' }, { store_id: C, role: 'manager' }] })]);
    expect(dualOpStoreIds(r.ops).sort()).toEqual([A, C].sort());
  });
});

describe('錯誤碼對照', () => {
  it('每個新錯誤碼都有訊息與狀態，且 movement-errors 也有對應', () => {
    for (const k of ['WORKSPACE_DUAL_STORES', 'WORKSPACE_DUAL_OVERLAP', 'WORKSPACE_DUAL_NOT_ACTIVE', 'WORKSPACE_DUAL_KEEP_INVALID', 'WORKSPACE_DUAL_DATE', 'WORKSPACE_DUAL_MOVEMENT']) {
      expect(dualErrors[k].message.length).toBeGreaterThan(5);
      expect(dualErrors[k].status).toBe(409);
      expect(movementErrors[k]).toBeTruthy();
    }
    expect(dualErrors.WORKSPACE_NOT_FOUND.status).toBe(404);
    expect(dualErrors.WORKSPACE_DUAL_OVERLAP.message).toContain('取消雙店長');
  });
  it('dualErrorOf 由錯誤訊息找碼；dualOpNumber 讀 DETAIL', () => {
    expect(dualErrorOf('WORKSPACE_DUAL_OVERLAP')).toBe('WORKSPACE_DUAL_OVERLAP');
    expect(dualErrorOf('xx WORKSPACE_NOT_LATEST yy')).toBe('WORKSPACE_NOT_LATEST');
    expect(dualErrorOf('其他錯誤')).toBeNull();
    expect(dualErrorOf(undefined)).toBeNull();
    expect(dualOpNumber('op=2')).toBe(2);
    expect(dualOpNumber('')).toBeNull();
  });
});

describe('異動歷史類型', () => {
  it('歷史類型含 8 種原有＋2 種雙店長，雙店長有中文標籤；批次輸入類型不含雙店長', () => {
    expect(historyMovementTypes).toHaveLength(movementTypes.length + 2);
    expect(historyMovementTypes.find((t) => t.value === 'dual_store_assign')?.label).toBe('擔任雙店長');
    expect(historyMovementTypes.find((t) => t.value === 'dual_store_end')?.label).toBe('取消雙店長');
    expect(movementTypes.some((t) => (DUAL_TYPES as readonly string[]).includes(t.value))).toBe(false);
  });
  it('批次輸入不接受雙店長類型', () => {
    const row = { employee_code: 'FKF70001', employee_name: '王', store_id: A, movement_type: 'dual_store_assign', effective_date: '2099-08-10' };
    const r = validateMovementFields([row], '2026-12-11');
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === 'movement_type')).toBe(true);
  });
  it('isDualType', () => {
    expect(isDualType('dual_store_end')).toBe(true);
    expect(isDualType('promotion')).toBe(false);
    expect(isDualType(null)).toBe(false);
  });
});

describe('X5：雙店長期間擋調店／離職／留停', () => {
  const rows = [
    { employee_code: 'fkf70001', effective_date: '2099-08-10', movement_type: 'store_transfer' },
    { employee_code: 'FKF70001', effective_date: '2099-08-10', movement_type: 'resignation' },
    { employee_code: 'FKF70001', effective_date: '2099-08-10', movement_type: 'leave_without_pay' },
    { employee_code: 'FKF70001', effective_date: '2099-08-10', movement_type: 'promotion' },
    { employee_code: 'FKF70001', effective_date: '2099-08-10', movement_type: 'return_to_work' },
    { employee_code: 'FKF70002', effective_date: '2099-08-10', movement_type: 'resignation' },
  ];
  it('只有調店、離職、留停需要查資料庫，去重', () => {
    expect(['store_transfer', 'resignation', 'leave_without_pay'].every(isDualBlockedMovement)).toBe(true);
    expect(isDualBlockedMovement('promotion')).toBe(false);
    const t = dualCheckTargets(rows);
    expect(t).toEqual([{ code: 'FKF70001', date: '2099-08-10' }, { code: 'FKF70002', date: '2099-08-10' }]);
  });
  it('dualBlockedRows：只擋在雙店長期間的調店／離職／留停，提示先登記取消', () => {
    const active = new Set([dualActiveKey('FKF70001', '2099-08-10')]);
    const out = dualBlockedRows(rows, active);
    expect(out.map((o) => o.row)).toEqual([1, 2, 3]);
    expect(out[0].message).toContain(DUAL_BLOCK_HINT);
    expect(out[0].message).toContain('調店');
    expect(out[1].message).toContain('離職');
    expect(out[2].message).toContain('留職停薪');
    expect(dualBlockedRows(rows, new Set())).toEqual([]);
  });
  it('validateMovementReferences 帶入 dualActive 時，被擋的列出現錯誤；沒帶時不變', () => {
    const draft = (type: string) => ({ employee_code: 'FKF70001', employee_name: '王小明', store_id: A, movement_type: type, birthday: '', position: '', newbie_level: '', effective_date: '2099-08-10', notes: '', from_store_id: '', to_store_id: '', onboarding_is_pharmacist: false });
    const sources = { stores: [{ id: A, store_code: 'A', store_name: '甲店', is_active: true }], units: [], employees: [{ employee_code: 'FKF70001', employee_name: '王小明', store_id: A }], history: [] };
    const rowsIn = [draft('resignation'), draft('promotion')];
    expect(validateMovementReferences(rowsIn as any, sources as any).valid).toBe(true);
    const blocked = validateMovementReferences(rowsIn as any, { ...sources, dualActive: new Set([dualActiveKey('FKF70001', '2099-08-10')]) } as any);
    expect(blocked.valid).toBe(false);
    expect(blocked.errors.filter((e) => e.row === 1)).toHaveLength(1);
    expect(blocked.errors[0].message).toContain('請先登記取消雙店長');
    expect(blocked.errors.some((e) => e.row === 2)).toBe(false);
  });
});
