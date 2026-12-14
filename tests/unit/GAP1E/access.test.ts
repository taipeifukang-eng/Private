import { describe, expect, it } from 'vitest';
import { GA, GA_DUE_BOARD_CODES, gaFlags } from '@/lib/workspace/general-affairs/access';
import { gaNavigation } from '@/lib/workspace/general-affairs/nav';
import { WORKSPACE_TAB_KINDS } from '@/lib/workspace/page-kinds';
import { LEGACY_ROUTE_MAP, NO_LEGACY_REASON } from '@/lib/workspace/legacy-routes';

// 到期提醒的入口旗標：看板權限加上任一來源權限，或店長路徑（名單內門市＋服務中心入口）；標狀態要 manage 加廠商或設備管理。
const SW = 'general_affairs.service_center.access';
const EQV = GA.equipmentView, EQM = GA.equipmentManage, VV = 'general_affairs.vendor.view', VM = 'general_affairs.vendor.manage';
const flags = (codes: string[], opts: { member?: boolean } = {}) => {
  const has = (...c: string[]) => c.some((x) => codes.includes(x));
  return gaFlags(has, false, !!opts.member, !!opts.member, has);
};

describe('GAP1E 旗標 gaDueBoard／gaDueBoardManage', () => {
  it('權限碼常數', () => {
    expect(GA.dueBoardView).toBe('general_affairs.due_board.view');
    expect(GA.dueBoardManage).toBe('general_affairs.due_board.manage');
    expect(GA_DUE_BOARD_CODES).toEqual([GA.dueBoardView, GA.dueBoardManage]);
  });
  it('總務：看板權限＋設備管理 → 看與標；督導：看板 view＋設備 view → 只能看', () => {
    expect(flags([GA.dueBoardView, GA.dueBoardManage, EQM, EQV])).toMatchObject({ gaDueBoard: true, gaDueBoardManage: true });
    expect(flags([GA.dueBoardView, EQV])).toMatchObject({ gaDueBoard: true, gaDueBoardManage: false });
    expect(flags([GA.dueBoardView, VV])).toMatchObject({ gaDueBoard: true, gaDueBoardManage: false });
    expect(flags([GA.dueBoardManage, VM])).toMatchObject({ gaDueBoard: true, gaDueBoardManage: true });
  });
  it('只有看板權限、沒有任何來源權限 → 沒有入口（會是空頁）', () => {
    expect(flags([GA.dueBoardView]).gaDueBoard).toBe(false);
    expect(flags([GA.dueBoardManage]).gaDueBoardManage).toBe(false);
  });
  it('有設備權限但沒有看板權限 → 沒有入口', () => {
    expect(flags([EQV, EQM, VV, VM]).gaDueBoard).toBe(false);
  });
  it('店長路徑：名單內身分＋入口開關 → 有入口但不能標；沒勾入口開關 → 沒有', () => {
    expect(flags([SW], { member: true })).toMatchObject({ gaDueBoard: true, gaDueBoardManage: false });
    expect(flags([], { member: true }).gaDueBoard).toBe(false);
    expect(flags([SW]).gaDueBoard).toBe(false);
  });
  it('只有「店長角色代碼」但不在名單（store_managers）上 → 沒有入口（資料庫只認名單身分，避免點進去 403）', () => {
    const has = (...c: string[]) => c.some((x) => [SW].includes(x));
    expect(gaFlags(has, true, true, false, has).gaDueBoard).toBe(false); // 角色是店長、名單查不到
    expect(gaFlags(has, true, true, true, has).gaDueBoard).toBe(true); // 在名單上
  });
  it('選單與頁面註冊：旗標為 true 才有「到期提醒」項目；頁面沒有舊版', () => {
    const permissions: any = new Set([GA.dueBoardView, EQV, SW]);
    permissions[Symbol.iterator] = Set.prototype[Symbol.iterator];
    const has = (...c: string[]) => c.some((x) => permissions.has(x));
    const nav = gaNavigation({ has, permissions, roleCodes: new Set<string>(), isAdmin: false });
    const kinds = nav.flatMap((g) => g.items.flatMap((i) => [i, ...(i.children || [])])).map((i) => i.kind);
    expect(kinds).toContain('ga-due-board');
    const none = gaNavigation({ has: () => false, permissions: new Set<string>() as any, roleCodes: new Set<string>(), isAdmin: false });
    expect(none.flatMap((g) => g.items).some((i) => i.kind === 'ga-due-board')).toBe(false);
    expect(WORKSPACE_TAB_KINDS).toContain('ga-due-board');
    expect(LEGACY_ROUTE_MAP['ga-due-board']).toBeNull();
    expect(NO_LEGACY_REASON['ga-due-board']).toContain('舊版沒有');
  });
});
