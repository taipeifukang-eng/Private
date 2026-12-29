import { describe, expect, it } from 'vitest';
import {
  barGeometry, canvasWidth, dayWidth, dragDates, ganttRange, monthSpans, projectRows, todayScrollLeft,
} from '../../../vue-workspace/src/lib/work-planner-gantt';
import type { PlannerTask } from '../../../lib/workspace/work-planner/types';

const t = (patch: Partial<PlannerTask>) => ({ startDate: null, dueDate: null, status: 'todo', projectId: 'p1', ...patch }) as PlannerTask;

describe('時間軸範圍與座標', () => {
  it('至少涵蓋本月初到三個月後月底，並隨工作日期擴大（跨年）', () => {
    expect(ganttRange([], '2026-12-28')).toMatchObject({ start: '2026-12-01', end: '2027-03-31', total: 121 });
    expect(ganttRange([t({ startDate: '2026-11-20', dueDate: '2027-05-02' })], '2026-12-28')).toMatchObject({ start: '2026-11-01', end: '2027-05-31' });
  });
  it('離譜的日期（打成民國年）不會把時間軸拉到上千年', () => {
    const range = ganttRange([t({ dueDate: '0115-01-05' }), t({ dueDate: '9999-12-31' })], '2026-12-28');
    expect(range.total).toBeLessThan(3800);
    // 開始日在時間軸左緣之外的工作，拖曳不會被強推進來
    expect(dragDates(t({ startDate: '0115-01-01', dueDate: '2026-12-10' }), -2, true, range.start).days).toBe(-2);
  });
  it('週檢視固定 28px；月檢視塞進可視寬度且有下限', () => {
    expect(dayWidth('week', 100, 121, false)).toBe(28);
    expect(dayWidth('month', 1350, 121, false)).toBe(10);
    expect(dayWidth('month', 100, 121, false)).toBe(8);
    expect(dayWidth('month', 100, 121, true)).toBe(6);
    expect(canvasWidth('week', 100, 28)).toBe(108 * 28);
    expect(canvasWidth('month', 100, 10)).toBe(1180);
  });
  it('月份區塊', () => {
    const { days } = ganttRange([], '2026-12-28');
    expect(monthSpans(days, 10).slice(0, 2)).toEqual([
      { key: '2026-12', label: '2026 年 12 月', x: 0, w: 310 },
      { key: '2027-01', label: '2027 年 1 月', x: 310, w: 310 },
    ]);
  });
  it('工作條：起迄、只有截止日、沒有日期、最小寬度', () => {
    expect(barGeometry(t({ startDate: '2026-12-03', dueDate: '2026-12-05' }), '2026-12-01', 28, false)).toEqual({ from: '2026-12-03', x: 56, w: 84 });
    expect(barGeometry(t({ dueDate: '2026-12-02' }), '2026-12-01', 8, false)).toEqual({ from: '2026-12-02', x: 8, w: 12 });
    expect(barGeometry(t({ dueDate: '2026-12-02' }), '2026-12-01', 8, true)!.w).toBe(24);
    expect(barGeometry(t({}), '2026-12-01', 28, false)).toBeNull();
  });
  it('今天捲到偏左中的位置，不會是負數', () => {
    expect(todayScrollLeft('2026-12-01', '2026-12-28', 'week', 28, false)).toBe(27 * 28 - 280);
    expect(todayScrollLeft('2026-12-01', '2026-12-28', 'week', 28, true)).toBe(27 * 28 - 94);
    expect(todayScrollLeft('2026-12-01', '2026-12-02', 'month', 10, false)).toBe(0);
  });
});

describe('拖曳換算日期', () => {
  const task = t({ startDate: '2026-12-10', dueDate: '2026-12-14' });
  it('整條移動：開始與截止一起移，可跨年', () => {
    expect(dragDates(task, 20, false, '2026-12-01')).toEqual({ days: 20, startDate: '2026-12-30', dueDate: '2027-01-03' });
  });
  it('不可移出時間軸左緣', () => {
    expect(dragDates(task, -40, false, '2026-12-01')).toEqual({ days: -9, startDate: '2026-12-01', dueDate: '2026-12-05' });
  });
  it('拖右緣只改截止日，且不早於開始日', () => {
    expect(dragDates(task, 2, true, '2026-12-01')).toEqual({ days: 2, startDate: '2026-12-10', dueDate: '2026-12-16' });
    expect(dragDates(task, -9, true, '2026-12-01')).toEqual({ days: -4, startDate: '2026-12-10', dueDate: '2026-12-10' });
  });
  it('沒有開始日：移動仍沒有開始日；往右拉長時原截止日變開始日；往左拉不動', () => {
    const only = t({ dueDate: '2026-12-10' });
    expect(dragDates(only, 3, false, '2026-12-01')).toEqual({ days: 3, startDate: null, dueDate: '2026-12-13' });
    expect(dragDates(only, 3, true, '2026-12-01')).toEqual({ days: 3, startDate: '2026-12-10', dueDate: '2026-12-13' });
    expect(dragDates(only, -3, true, '2026-12-01')).toEqual({ days: 0, startDate: null, dueDate: '2026-12-10' });
  });
});

describe('專案彙總與排序', () => {
  it('封存的不列、落後件數多的排前面、工作依開始日排序', () => {
    const projects = [
      { id: 'p1', name: '正常', archived: false },
      { id: 'p2', name: '落後', archived: false },
      { id: 'p3', name: '封存', archived: true },
      { id: 'p4', name: '空的', archived: false },
    ];
    const rows = projectRows(projects, [
      t({ id: 'a', projectId: 'p1', startDate: '2027-01-05', dueDate: '2027-01-09' }),
      t({ id: 'b', projectId: 'p1', dueDate: '2026-12-01', status: 'done' }),
      t({ id: 'c', projectId: 'p2', dueDate: '2026-12-20' }),
      t({ id: 'd', projectId: 'p3', dueDate: '2026-12-20' }),
      t({ id: 'e', projectId: null, dueDate: '2026-12-20' }),
    ], '2026-12-28');
    expect(rows.map((r) => r.project.id)).toEqual(['p2', 'p1', 'p4']);
    expect(rows[0].lates.map((x) => x.id)).toEqual(['c']);
    expect(rows[1]).toMatchObject({ done: 1, span: { start: '2026-12-01', end: '2027-01-09' } });
    expect(rows[1].tasks.map((x) => x.id)).toEqual(['b', 'a']);
    expect(rows[2]).toMatchObject({ done: 0, span: null });
  });
});
