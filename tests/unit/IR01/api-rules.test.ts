import { describe, expect, it } from 'vitest';
import * as R from '@/lib/workspace/inventory-rotation/api-rules';
import { hasRotationAccess, rotationCaps } from '@/lib/workspace/inventory-rotation/access';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const status = (fn: () => unknown) => {
  try { fn(); } catch (e) { return (e as R.RotationHttpError).status; }
  return 0;
};

describe('IR01 權限', () => {
  it('manage 含另外三項；其他各自獨立；admin 沒有權限碼就沒有', () => {
    expect(rotationCaps(new Set(['inventory.rotation.kpi_manage']))).toEqual({ plan: true, kpiOwn: true, manage: true, import: true });
    expect(rotationCaps(new Set(['inventory.rotation.plan']))).toEqual({ plan: true, kpiOwn: false, manage: false, import: false });
    expect(rotationCaps(new Set(['inventory.rotation.kpi_own']))).toEqual({ plan: false, kpiOwn: true, manage: false, import: false });
    expect(rotationCaps(new Set(['inventory.rotation.import']))).toEqual({ plan: false, kpiOwn: false, manage: false, import: true });
    expect(hasRotationAccess(rotationCaps(new Set(['inventory.rotation.import'])))).toBe(true);
    expect(hasRotationAccess(rotationCaps(new Set(['inventory.inventory.view'])))).toBe(false);
  });
});

describe('IR01 請求解析', () => {
  it('月份、人員、門市指派', () => {
    expect(R.parseMonth('2027-03')).toBe('2027-03');
    expect(status(() => R.parseMonth('2027-13'))).toBe(400);
    expect(R.parseMemberBody({ userId: ID, isActive: true, startedOn: '2027-01-01', endedOn: null, version: null }).version).toBeNull();
    expect(status(() => R.parseMemberBody({ userId: ID, isActive: true, startedOn: '2027-02-01', endedOn: '2027-01-31' }))).toBe(400);
    expect(R.parseAssignmentsBody({ userId: ID, storeIds: [ID2], effectiveFrom: '2027-01-01' }).confirm).toBe(false);
    expect(R.parseAssignmentsBody({ userId: ID, storeIds: [], effectiveFrom: '2027-01-01', confirm: true }).confirm).toBe(true);
    expect(status(() => R.parseAssignmentsBody({ userId: ID, storeIds: [ID2, ID2], effectiveFrom: '2027-01-01' }))).toBe(400);
  });
  it('目標與支援日', () => {
    const t = { month: '2027-01', outingDaysPerWeek: 4, storesPerDay: 2, minItems: 200, dailyMinItems: 600, dailyGoalItems: 700, closeWorkdays: 5, version: 1 };
    expect(R.parseTargetBody(t)).toEqual(t);
    expect(status(() => R.parseTargetBody({ ...t, storesPerDay: 0 }))).toBe(400);
    // 結案工作天與資料庫一致：1～60
    expect(status(() => R.parseTargetBody({ ...t, closeWorkdays: 0 }))).toBe(400);
    expect(status(() => R.parseTargetBody({ ...t, closeWorkdays: 61 }))).toBe(400);
    expect(R.parseTargetBody({ ...t, closeWorkdays: 1 }).closeWorkdays).toBe(1);
    expect(status(() => R.parseTargetBody({ ...t, outingDaysPerWeek: 1.5 }))).toBe(400);
    expect(status(() => R.parseTargetBody({ ...t, outingDaysPerWeek: 8 }))).toBe(400);
    expect(status(() => R.parseTargetBody({ ...t, dailyGoalItems: 599 }))).toBe(400);
    const s = { day: '2027-03-01', fraction: 0.5, reasonType: 'leave', note: '  ' };
    expect(R.parseSupportCreateBody(s)).toEqual({ ...s, note: null, userId: null });
    expect(status(() => R.parseSupportCreateBody({ ...s, fraction: 0.3 }))).toBe(400);
    expect(status(() => R.parseSupportCreateBody({ ...s, reasonType: 'x' }))).toBe(400);
    expect(R.parseSupportActionBody({ action: 'approve', version: 2 }).action).toBe('approve');
    expect(status(() => R.parseSupportActionBody({ action: 'approve' }))).toBe(400);
  });
  it('場次新增與四種操作', () => {
    expect(R.parseSessionCreateBody({ storeId: ID, planDate: '2027-03-01' })).toEqual({ storeId: ID, planDate: '2027-03-01', userId: null, note: null });
    expect(status(() => R.parseSessionCreateBody({ storeId: ID, planDate: '2027-02-30' }))).toBe(400);
    expect(R.parseSessionActionBody({ action: 'move', version: 1, planDate: '2027-03-02', reason: ' 臨時 ' })).toEqual({ action: 'move', version: 1, planDate: '2027-03-02', reason: '臨時' });
    expect(R.parseSessionActionBody({ action: 'cancel', version: 1 })).toEqual({ action: 'cancel', version: 1, reason: null });
    const r = { action: 'result', version: 1, orderNo: 'A1', totalItems: 200, validItems: 200 };
    expect(R.parseSessionActionBody(r)).toMatchObject({ orderNo: 'A1', isClosing: null, startedAt: null });
    expect(status(() => R.parseSessionActionBody({ ...r, validItems: 201 }))).toBe(400);
    expect(status(() => R.parseSessionActionBody({ ...r, validItems: -1 }))).toBe(400);
    expect(status(() => R.parseSessionActionBody({ ...r, orderNo: ' ' }))).toBe(400);
    expect(status(() => R.parseSessionActionBody({ ...r, startedAt: '2027-03-01T10:00:00+08:00', endedAt: '2027-03-01T09:00:00+08:00' }))).toBe(400);
    expect(status(() => R.parseSessionActionBody({ ...r, startedAt: '10:00' }))).toBe(400);
    expect(R.parseSessionActionBody({ action: 'closing', version: 3, isClosing: true })).toMatchObject({ isClosing: true });
    expect(status(() => R.parseSessionActionBody({ action: 'delete', version: 1 }))).toBe(400);
    expect(status(() => R.parseSessionActionBody(null))).toBe(400);
  });
  it('未達原因必填', () => {
    expect(R.parseDayNoteBody({ day: '2027-03-01', reason: '停電', version: null }).userId).toBeNull();
    expect(status(() => R.parseDayNoteBody({ day: '2027-03-01', reason: '' }))).toBe(400);
  });
});

describe('IR01 第一批請求解析', () => {
  it('列入輪盤、重新開始、里程碑、選儲位', () => {
    expect(R.parseScopeBody({ inScope: false, note: ' 南部 ' })).toEqual({ inScope: false, note: '南部', version: null });
    expect(status(() => R.parseScopeBody({ inScope: 'x' }))).toBe(400);
    expect(R.parseRestartBody({})).toEqual({ cycleId: null, note: null });
    expect(status(() => R.parseRestartBody({ cycleId: 'x' }))).toBe(400);
    expect(R.parseMilestoneBody({ month: '2027-01', minPct: 16, goalPct: 19, version: 1 })).toEqual({ month: '2027-01', minPct: 16, goalPct: 19, version: 1 });
    expect(status(() => R.parseMilestoneBody({ month: '2027-01', minPct: 20, goalPct: 19 }))).toBe(400);
    expect(status(() => R.parseMilestoneBody({ month: '2027-01', minPct: 0, goalPct: 101 }))).toBe(400);
    expect(R.parseSlotsBody({ keys: ['1019', '', '1019'], version: 2 })).toEqual({ keys: ['1019', ''], version: 2 });
    expect(status(() => R.parseSlotsBody({ keys: [1], version: 1 }))).toBe(400);
    expect(status(() => R.parseSlotsBody({ keys: ['x'.repeat(21)], version: 1 }))).toBe(400);
  });
  it('匯入確認欄位：沒帶時區視為台北時間', () => {
    const f = { sha256: 'a'.repeat(64), version: '2', startedAt: '2027-01-05T09:00', endedAt: '2027-01-05T11:00' };
    expect(R.parseImportFields(f)).toEqual({ sha256: f.sha256, version: 2, startedAt: '2027-01-05T09:00+08:00', endedAt: '2027-01-05T11:00+08:00' });
    for (const bad of [{ sha256: 'x' }, { version: '' }, { startedAt: '' }, { endedAt: '2027-01-05T08:00' }]) {
      expect(status(() => R.parseImportFields({ ...f, ...bad }))).toBe(400);
    }
  });
});

describe('IR01 資料庫錯誤對應', () => {
  it.each([
    ['forbidden|您還沒被設為盤點人員', 403, '您還沒被設為盤點人員'],
    ['not_found|找不到場次', 404, '找不到場次'],
    ['version_conflict', 409, '資料已被其他人更新，請重新整理後再試'],
    ['duplicate|這間店當天已經有場次', 409, '這間店當天已經有場次'],
    ['invalid|必須填原因', 400, '必須填原因'],
  ])('%s', (msg, code, text) => {
    const e = R.rpcError(msg);
    expect([e.status, e.message]).toEqual([code, text]);
  });
  it('認不得的訊息回 503，不外露原文', () => {
    const e = R.rpcError('relation "x" does not exist');
    expect(e.status).toBe(503);
    expect(e.message).not.toContain('relation');
    expect(R.rpcError('invalid input syntax for type uuid').status).toBe(503);
    expect(R.rpcError('duplicate key value violates unique constraint "x"').status).toBe(409);
  });
});
