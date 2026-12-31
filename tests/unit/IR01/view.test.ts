import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { KpiItem, RotationCaps, RotationSession, RotationSupportDay } from '@/lib/workspace/inventory-rotation/types';
import {
  assignedStoreIds, belowMinText, canSchedule, decidablePending, isBelowMin, isOverdue, laterAssignmentChanges, noTargetText, sessionStatusText, defaultMemberId, filterStores, kpiStatusText, kpiValue, needMoreStores, pageAccess,
  requiredStores, resultError, sameIds, sessionActions, subTabs, taipeiTime, toTimestamp,
  byRemaining, cellParts, coverageText, fitCellText, isStale, MAP_STRETCH, mapCells, percent, progressState, remainingOf, toggleKeys, weekDates, weekSessionTarget, weekSummary, weekSummaryText,
} from '@/vue-workspace/src/components/inventory-rotation/view';

describe('儲位圖格子裡的字', () => {
  const info = (keys: string[], done = 0) => ({ keys, total: 20, done });
  it('兩碼不同一定寫兩個；相同只寫一次；沒對到的格子標「盤」', () => {
    expect(cellParts('1035', info(['1024']))).toEqual(['1024', '盤1035', '剩20']);
    expect(cellParts('1001', info(['1001'], 20))).toEqual(['1001', '✓完成']);
    expect(cellParts('1001', info(['1001', '1002']))).toEqual(['1001+1', '盤1001', '剩20']);
    expect(cellParts('1024', undefined)).toEqual(['盤1024']);
  });
  // 用實際的圖資料驗：每一格的字都寫得出來（不省略），拉高後字級仍看得到
  const dir = path.resolve(__dirname, '../../../tools/inventory-rotation-maps/data');
  it('所有門市圖的格子：號碼與剩幾項都在，字級不小於 7', () => {
    let linked = 0;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const map = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      const byCell = new Map<string, string[]>();
      for (const l of map.links ?? []) byCell.set(l.cell, [...(byCell.get(l.cell) ?? []), l.key]);
      for (const page of map.pages ?? []) {
        for (const [code, x0, y0, x1, y1] of page.cells) {
          const keys = byCell.get(code);
          const parts = cellParts(code, keys ? { keys, total: 188, done: 0 } : undefined);
          const fit = fitCellText(parts, Math.abs(x1 - x0), Math.abs(y1 - y0) * MAP_STRETCH);
          expect(fit.rows.join(' '), `${file} ${code}`).toBe(parts.join(' '));
          expect(fit.size, `${file} ${code}`).toBeGreaterThanOrEqual(7);
          if (keys) linked += 1;
        }
      }
    }
    expect(linked).toBeGreaterThan(1000);
  });
});

describe('門市完成率文字', () => {
  const c = { storeCount: 2, total: 100, done: 45, pct: 45, minPct: 16, goalPct: 19, status: 'met' as const };
  it('只有看本月才寫達標；未同步的門市不判斷', () => {
    expect(coverageText(c, '2027-01', '2027-01-31')).toBe('達目標（本月最低 16%、目標 19%）');
    expect(coverageText({ ...c, minPct: null, goalPct: null, status: 'none' }, '2027-01', '2027-03-15')).toBe('這是目前的完成率；只有查看本月時才判斷是否達標');
    expect(coverageText({ ...c, unsynced: 3, status: 'none' }, '2027-01', '2027-01-31')).toBe('尚無法判斷：3 間門市還沒同步過庫存');
    expect(coverageText({ ...c, pct: null, total: 0 }, '2027-01', '2027-01-31')).toBe('尚無資料');
  });
});

const caps = (o: Partial<RotationCaps> = {}): RotationCaps => ({ plan: false, kpiOwn: false, manage: false, import: false, ...o });
const session = (o: Partial<RotationSession> = {}): RotationSession => ({
  id: 's1', storeId: 'a', planDate: '2027-01-05', userId: 'u', status: 'planned', sameDayAdded: false, orderNo: null, totalItems: null,
  validItems: null, isClosing: false, source: null, startedAt: null, endedAt: null, note: null, reason: null, movedTo: null, version: 1,
  cycleId: null, slots: [], slotCount: 0, plannedItems: null, importVersion: null, ...o,
});

describe('盤點頁分頁', () => {
  it('只有輪盤權限的人預設開輪盤且不讀分析', () => {
    expect(pageAccess(['inventory.rotation.plan'], false)).toEqual({ rotation: true, rotationOnly: true });
    expect(pageAccess(['inventory.rotation.plan', 'inventory.inventory.view'], false)).toEqual({ rotation: true, rotationOnly: false });
    expect(pageAccess(['inventory.inventory.view'], false)).toEqual({ rotation: false, rotationOnly: false });
  });
  it('管理員不自動取得輪盤，有輪盤權限時仍保留原分頁', () => {
    expect(pageAccess([], true)).toEqual({ rotation: false, rotationOnly: false });
    expect(pageAccess(['inventory.rotation.kpi_manage'], true)).toEqual({ rotation: true, rotationOnly: false });
  });
  it('子分頁依權限', () => {
    expect(subTabs(caps({ plan: true })).map((t) => t.key)).toEqual(['calendar', 'stores']);
    expect(subTabs(caps({ import: true })).map((t) => t.key)).toEqual(['calendar', 'stores']);
    expect(subTabs(caps({ kpiOwn: true })).map((t) => t.key)).toEqual(['kpi', 'support']);
    expect(subTabs(caps({ plan: true, kpiOwn: true, manage: true })).map((t) => t.key)).toEqual(['calendar', 'stores', 'kpi', 'support', 'settings']);
  });
});

describe('行事曆', () => {
  it('週一起算的 7 天與本週小計（只算本人有效場次）', () => {
    const week = { start: '2026-12-28', end: '2027-01-03' };
    expect(weekDates(week)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    const sum = weekSummary([
      session({ planDate: '2026-12-28', plannedItems: 320 }),
      session({ planDate: '2027-01-03', status: 'counted', validItems: 1200 }),
      session({ planDate: '2027-01-03', status: 'missed' }),
      session({ planDate: '2027-01-04', plannedItems: 9 }),
      session({ planDate: '2027-01-01', userId: 'x', plannedItems: 9 }),
    ], 'u', week);
    expect(sum).toEqual({ count: 2, planned: 320, done: 1200 });
    expect(weekSummaryText(sum, 8)).toBe('排了 2／8 場、預估 320 項、已盤 1,200 項');
    expect(weekSummaryText(sum, 0)).toBe('排了 2 場、預估 320 項、已盤 1,200 項');
  });
  it('應排場次：照該週 KPI，大盤週不計，沒有 KPI 用目標', () => {
    const target = { month: '2027-01', outingDaysPerWeek: 4, storesPerDay: 2, minItems: 200, dailyMinItems: 600, dailyGoalItems: 700, closeWorkdays: 5, version: 1 };
    const wk = (applicable: boolean, t: number | null) => ({ start: '', end: '', applicable, inProgress: false, workdays: 0, deductedDays: 0, invalidSessions: 0, unmetDays: [], items: [{ key: 'sessions' as const, target: t, actual: 0, status: 'none' as const }] });
    expect(weekSessionTarget(wk(true, 6), target)).toBe(6);
    expect(weekSessionTarget(wk(false, null), target)).toBe(0);
    expect(weekSessionTarget(undefined, target)).toBe(8);
  });
  it('只排一間提示再排一間；半天支援只需一間；過去日期不提示', () => {
    const list = [session()];
    expect(needMoreStores('2027-01-05', '2027-01-04', list, 2)).toBe(true);
    expect(needMoreStores('2027-01-05', '2027-01-06', list, 2)).toBe(false);
    expect(needMoreStores('2027-01-05', '2027-01-04', [session({ status: 'missed' })], 2)).toBe(false);
    const support = [{ userId: 'u', day: '2027-01-05', status: 'approved', fraction: 0.5 } as RotationSupportDay];
    expect(requiredStores('2027-01-05', 'u', 2, support)).toBe(1);
    expect(requiredStores('2027-01-06', 'u', 2, support)).toBe(2);
  });
  it('場次可做的動作：人工登錄只有主管；匯入要到期且本人或主管', () => {
    const c = caps({ plan: true, import: true });
    const none = { slots: false, import: false, summary: false, move: false, cancel: false, result: false, closing: false, void: false };
    expect(sessionActions(session(), '2027-01-04', c, 'u')).toEqual({ ...none, slots: true, move: true, cancel: true });
    expect(sessionActions(session(), '2027-01-05', c, 'u')).toMatchObject({ import: true, result: false });
    expect(sessionActions(session(), '2027-01-05', c, 'other')).toEqual(none);
    expect(sessionActions(session({ status: 'counted', importVersion: 1, source: 'import' }), '2027-01-06', c, 'u')).toEqual({ ...none, import: true, summary: true });
    // 作廢匯入只有主管，且只限已匯入的場次
    expect(sessionActions(session({ status: 'counted', source: 'import', importVersion: 1 }), '2027-01-06', caps({ manage: true }), 'boss').void).toBe(true);
    expect(sessionActions(session({ status: 'counted', source: 'manual' }), '2027-01-06', caps({ manage: true }), 'boss').void).toBe(false);
    expect(sessionActions(session(), '2027-01-05', caps({ manage: true }), 'boss')).toMatchObject({ slots: true, result: true, closing: true, import: false });
    expect(sessionActions(session({ status: 'counted', source: 'import' }), '2027-01-06', caps({ manage: true }), 'boss').result).toBe(false);
    expect(sessionActions(session({ status: 'missed' }), '2027-01-06', caps({ manage: true }), 'boss')).toEqual(none);
  });
});

describe('進度與儲位圖', () => {
  const loc = (key: string, total: number, done: number) => ({ key, total, done, lastCountedOn: null });
  it('百分比與狀態', () => {
    expect(percent(199, 200)).toBe(99);
    expect(percent(0, 0)).toBeNull();
    expect([progressState(0, 0), progressState(0, 5), progressState(1, 5), progressState(5, 5)]).toEqual(['none', 'todo', 'part', 'done']);
  });
  it('多個代碼對到同一格要合併；圖上沒有的列為找不到位置', () => {
    const map = {
      pages: [{ title: null, mapYear: null, source: null, h: 100, cells: [['1001', 0, 0, 1, 1]] as [string, number, number, number, number][], labels: [], lines: [] }],
      links: [{ key: 'A', cell: '1001', matched: 3, total: 3 }, { key: 'B', cell: '1001', matched: 3, total: 3 }, { key: 'C', cell: '9999', matched: 3, total: 3 }],
    };
    const { cells, unmapped } = mapCells(map, [loc('B', 2, 1), loc('A', 3, 0), loc('C', 1, 0), loc('D', 1, 0), loc('', 7, 0)]);
    expect(cells.get('1001')).toEqual({ keys: ['A', 'B'], total: 5, done: 1 });
    expect(unmapped.map((l) => l.key)).toEqual(['C', 'D']);
  });
  it('依未盤排序、整格點選、合計未盤', () => {
    const list = [loc('A', 3, 3), loc('B', 10, 1), loc('', 4, 0)];
    expect(byRemaining(list).map((l) => l.key)).toEqual(['B', '', 'A']);
    expect(toggleKeys([], ['A', 'B'])).toEqual(['A', 'B']);
    expect(toggleKeys(['A'], ['A', 'B'])).toEqual(['A', 'B']);
    expect(toggleKeys(['A', 'B', ''], ['A', 'B'])).toEqual(['']);
    expect(remainingOf(list, ['B', ''])).toBe(13);
  });
  it('庫存同步超過 2 天要提醒', () => {
    expect(isStale('2027-01-03T00:00:00Z', '2027-01-05')).toBe(false);
    expect(isStale('2027-01-02T00:00:00Z', '2027-01-05')).toBe(true);
    expect(isStale(null, '2027-01-05')).toBe(true);
  });
});

describe('表單與顯示', () => {
  it('登錄結果檢查', () => {
    expect(resultError({ orderNo: ' ', totalItems: 1, validItems: 1 })).toContain('單號');
    expect(resultError({ orderNo: 'A', totalItems: '', validItems: 1 })).toContain('總項數');
    expect(resultError({ orderNo: 'A', totalItems: 10, validItems: 11 })).toContain('不可大於');
    expect(resultError({ orderNo: 'A', totalItems: 10, validItems: 0 })).toBe('');
  });
  it('時間以台北時區來回轉換', () => {
    expect(toTimestamp('2027-01-05', '')).toBeNull();
    expect(toTimestamp('2027-01-05', '09:30')).toBe('2027-01-05T09:30:00+08:00');
    expect(taipeiTime('2027-01-05T01:30:00Z')).toBe('09:30');
  });
  it('KPI 狀態文字', () => {
    const item = (status: KpiItem['status'], actual: number | null): KpiItem => ({ key: 'sessions', target: 30, actual, status });
    expect(kpiStatusText(item('none', null), true, false)).toBe('尚無資料');
    expect(kpiStatusText(item('none', 3), false, false)).toBe('大盤月不計');
    expect(kpiStatusText(item('unmet', 3), true, true)).toBe('目前未達標');
    expect(kpiStatusText(item('met', 30), true, false)).toBe('達標');
    expect(kpiValue('two_store_rate', 50)).toBe('50%');
    expect(kpiValue('outing_days', null)).toBe('—');
    expect(kpiStatusText({ key: 'daily_items', target: 700, floor: 600, actual: 650, status: 'min' }, true, false)).toBe('達最低標準');
    expect(kpiValue('daily_items', 650)).toBe('650 項');
  });
  it('責任門市、搜尋與預設人員', () => {
    const a = [
      { id: '1', storeId: 'a', userId: 'u', from: '2027-01-01', to: '2027-01-09' },
      { id: '2', storeId: 'b', userId: 'u', from: '2027-02-01', to: null },
      { id: '3', storeId: 'c', userId: 'x', from: '2027-01-01', to: null },
    ];
    // 只勾生效日當天有效的：2/1 才開始的 b 不勾
    expect(assignedStoreIds(a, 'u', '2027-01-09')).toEqual(['a']);
    expect(assignedStoreIds(a, 'u', '2027-01-10')).toEqual([]);
    expect(assignedStoreIds(a, 'u', '2027-02-01')).toEqual(['b']);
    expect(sameIds(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameIds(['a'], ['b'])).toBe(false);
    const stores = [{ id: 'a', code: '0001', name: '信義', isFranchise: false, ownerId: null, lastCountedOn: null, countedThisMonth: 0 }];
    expect(filterStores(stores, '信')).toHaveLength(1);
    expect(filterStores(stores, '9')).toHaveLength(0);
    const members = [{ userId: 'x', name: '甲', employeeCode: null, isActive: true, startedOn: '2027-01-01', endedOn: null, version: 1 }];
    expect(defaultMemberId(members, 'me', true)).toBe('x');
    expect(defaultMemberId(members, 'me', false)).toBe('me');
  });
});

describe('審查修正', () => {
  it('責任門市：未來才開始與排定結束的異動要列出，不混進預勾', () => {
    const a = [
      { id: '1', storeId: 's5', userId: 'u', from: '2027-01-01', to: '2027-01-31' },
      { id: '2', storeId: 's1', userId: 'u', from: '2027-02-01', to: null },
      { id: '3', storeId: 's9', userId: 'u', from: '2026-01-01', to: '2026-12-31' },
      { id: '4', storeId: 's8', userId: 'u', from: '2027-01-01', to: null },
    ];
    expect(assignedStoreIds(a, 'u', '2027-01-15')).toEqual(['s5', 's8']);
    expect(laterAssignmentChanges(a, 'u', '2027-01-15').map((c) => [c.storeId, c.text])).toEqual([
      ['s5', '負責到 2027-01-31 為止'],
      ['s1', '2027-02-01 起開始負責'],
    ]);
    expect(laterAssignmentChanges(a, 'u', '2027-02-01')).toEqual([]);
  });
  it('未達單場門檻：只看已盤點且非收尾場', () => {
    const s = (o: Partial<RotationSession>) => session({ status: 'counted', validItems: 199, ...o });
    expect(isBelowMin(s({}), 200)).toBe(true);
    expect(isBelowMin(s({ validItems: 200 }), 200)).toBe(false);
    expect(isBelowMin(s({ isClosing: true }), 200)).toBe(false);
    expect(isBelowMin(session({}), 200)).toBe(false);
    expect(belowMinText(200)).toBe('未達 200 項，不算場次');
  });
  it('日期已過的排定場次顯示待匯入', () => {
    const s = session({ planDate: '2027-01-05' });
    expect(isOverdue(s, '2027-01-05')).toBe(false);
    expect(sessionStatusText(s, '2027-01-05')).toBe('已排定');
    expect(sessionStatusText(s, '2027-01-06')).toBe('待匯入');
    expect(sessionStatusText(session({ status: 'missed' }), '2027-01-06')).toBe('未執行');
  });
  it('排程鈕只出現在今天以後且人員在任的日子', () => {
    const m = { userId: 'u', name: '甲', employeeCode: null, isActive: true, startedOn: '2027-01-10', endedOn: '2027-01-20', version: 1 };
    const ok = (day: string) => canSchedule(m, day, '2027-01-05');
    expect([ok('2027-01-09'), ok('2027-01-10'), ok('2027-01-20'), ok('2027-01-21')]).toEqual([false, true, true, false]);
    expect(canSchedule({ ...m, isActive: false }, '2027-01-10', '2027-01-05')).toBe(false);
    expect(canSchedule(m, '2027-01-11', '2027-01-12')).toBe(false);
    expect(canSchedule(undefined, '2027-01-11', '2027-01-05')).toBe(false);
  });
  it('待核可不含自己；沒有目標時說明最早月份', () => {
    const d = (userId: string) => ({ id: userId, userId, day: '2027-02-01', fraction: 1 as const, reasonType: 'work', note: null, status: 'pending' as const, decideNote: null, version: 1 });
    expect(decidablePending([d('me'), d('a')], 'me').map((x) => x.userId)).toEqual(['a']);
    expect(decidablePending(undefined, 'me')).toEqual([]);
    const t = { month: '2027-01', outingDaysPerWeek: 4, storesPerDay: 2, minItems: 200, dailyMinItems: 600, dailyGoalItems: 700, closeWorkdays: 5, version: 1 };
    expect(noTargetText(t, [t])).toBe('');
    expect(noTargetText(null, [t])).toBe('這個月份還沒有設定目標（最早自 2027 年 1 月起），只顯示實績。');
    expect(noTargetText(null, [])).toBe('還沒有設定任何目標，只顯示實績。');
  });
});
