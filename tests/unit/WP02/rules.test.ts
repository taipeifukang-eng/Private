import { describe, expect, it } from 'vitest';
import {
  STATUS_LABEL, addDays, canAdminTask, canChangeStatus, canEditTask, canReturn, diffDays, errorText, formatDate,
  isLate, isMoved, isOffDay, needsDueReason, plannerCaps, weekRange,
  canUndoDue, inDateRange,
} from '@/lib/workspace/work-planner/rules';

const task = { ownerId: 'owner', requesterId: 'boss', status: 'done' as const, dueDate: '2026-12-28', agreedDue: '2026-12-28' };
const own = { ...task, requesterId: 'owner' };

describe('plannerCaps', () => {
  const caps = (...codes: string[]) => plannerCaps(new Set(codes));
  it('沒有權限碼什麼都不行', () => expect(caps()).toEqual({ view: false, edit: false, manage: false }));
  it('view 只能看；edit 含 view；manage 含 view 不含 edit', () => {
    expect(caps('work_planner.board.view')).toEqual({ view: true, edit: false, manage: false });
    expect(caps('work_planner.board.edit')).toEqual({ view: true, edit: true, manage: false });
    expect(caps('work_planner.board.manage')).toEqual({ view: true, edit: false, manage: true });
  });
});

describe('逾期與日期改過', () => {
  it('截止日早於今天且未完成才逾期', () => {
    expect(isLate({ dueDate: '2026-12-28', status: 'doing' }, '2026-12-29')).toBe(true);
    expect(isLate({ dueDate: '2026-12-29', status: 'doing' }, '2026-12-29')).toBe(false);
    expect(isLate({ dueDate: '2026-12-28', status: 'done' }, '2026-12-29')).toBe(false);
    expect(isLate({ dueDate: null, status: 'todo' }, '2026-12-29')).toBe(false);
  });
  it('與約定截止日不同才算改過，改回去就消失', () => {
    expect(isMoved({ dueDate: '2026-12-31', agreedDue: '2026-12-28' })).toBe(true);
    expect(isMoved({ dueDate: null, agreedDue: '2026-12-28' })).toBe(true);
    expect(isMoved({ dueDate: '2026-12-28', agreedDue: '2026-12-28' })).toBe(false);
    expect(isMoved({ dueDate: null, agreedDue: null })).toBe(false);
  });
});

describe('身分規則', () => {
  it('負責人與交辦人可編輯，無關成員只能看', () => {
    expect([canEditTask(task, 'owner'), canEditTask(task, 'boss'), canEditTask(task, 'other')]).toEqual([true, true, false]);
  });
  it('只有負責人能改狀態，只有交辦人能改負責人、私人、刪除', () => {
    expect([canChangeStatus(task, 'owner'), canChangeStatus(task, 'boss')]).toEqual([true, false]);
    expect([canAdminTask(task, 'boss'), canAdminTask(task, 'owner'), canAdminTask(own, 'owner')]).toEqual([true, false, true]);
  });
  it('退回：交辦人、負責人是別人、已完成', () => {
    expect(canReturn(task, 'boss')).toBe(true);
    expect(canReturn(task, 'owner')).toBe(false);
    expect(canReturn(own, 'owner')).toBe(false);
    expect(canReturn({ ...task, status: 'doing' }, 'boss')).toBe(false);
  });
  it('改期原因', () => {
    expect(needsDueReason(task, 'owner', '2026-12-31')).toBe(true);
    expect(needsDueReason(task, 'owner', null)).toBe(true);
    expect(needsDueReason(task, 'owner', '2026-12-28')).toBe(false);
    expect(needsDueReason(task, 'boss', '2026-12-31')).toBe(false);
    expect(needsDueReason(own, 'owner', '2026-12-31')).toBe(false);
    expect(needsDueReason({ ...task, dueDate: null, agreedDue: null }, 'owner', '2026-12-31')).toBe(false);
    // 清空後再填仍要原因
    expect(needsDueReason({ ...task, dueDate: null }, 'owner', '2026-12-31')).toBe(true);
  });
  it('負責人第一次替交辦工作填日期不提供日期復原', () => {
    const blank = { ...task, dueDate: null, agreedDue: null };
    expect(canUndoDue(blank, 'owner', '2026-12-31')).toBe(false);
    expect(canUndoDue(blank, 'boss', '2026-12-31')).toBe(true);
    expect(canUndoDue({ ...blank, requesterId: 'owner' }, 'owner', '2026-12-31')).toBe(true);
    expect(canUndoDue(task, 'owner', '2026-12-31')).toBe(true);
  });
  it('日期只收 2000～2100 年', () => {
    expect(['0115-01-05', '1999-12-31', '2000-01-01', '2100-12-31', '2101-01-01'].map(inDateRange)).toEqual([false, false, true, true, false]);
  });
});

describe('日期', () => {
  it('加減跨月跨年', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(diffDays('2026-12-28', '2027-01-04')).toBe(7);
    expect(diffDays('2027-01-04', '2026-12-28')).toBe(-7);
  });
  it('格式', () => {
    expect(formatDate('2026-12-28')).toBe('12/28（一）');
    expect(formatDate('2027-01-03')).toBe('1/3（日）');
    expect(formatDate(null)).toBe('未排日期');
  });
  it('週一到週日', () => {
    const week = { start: '2026-12-28', end: '2027-01-03' };
    expect(weekRange('2026-12-28')).toEqual(week);
    expect(weekRange('2026-12-31')).toEqual(week);
    expect(weekRange('2027-01-03')).toEqual(week);
  });
  it('週末、國定假日、補假是休；補班日不是', () => {
    const map = new Map([
      ['2026-12-25', { type: 'national_holiday' as const }],
      ['2026-12-24', { type: 'substitute_holiday' as const }],
      ['2026-12-26', { type: 'makeup_workday' as const }],
    ]);
    expect(['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'].map((d) => isOffDay(d, map)))
      .toEqual([false, true, true, false, true]);
  });
});

describe('文字', () => {
  it('狀態名稱與錯誤訊息', () => {
    expect(STATUS_LABEL).toEqual({ todo: '未開始', doing: '進行中', done: '完成', blocked: '卡住' });
    for (const code of ['not_found', 'forbidden', 'conflict', 'reason_required', 'invalid_title', 'invalid_dates', 'invalid_owner',
      'invalid_project', 'invalid_checks', 'invalid_status', 'invalid_name', 'duplicate_name', 'invalid_input',
      'successor_required', 'invalid_successor', 'already_member', 'expired']) {
      expect(errorText(code)).not.toBe(errorText('unknown'));
    }
    expect(errorText('toString')).toBe('操作失敗，請稍後再試');
  });
});
