import { describe, expect, it } from 'vitest';
import { gaFlags } from '@/lib/workspace/general-affairs/access';
import { GA_PAGE_BY_HREF, gaNavigation } from '@/lib/workspace/general-affairs/nav';
import { WORKSPACE_TAB_KINDS } from '@/lib/workspace/page-kinds';
import { resolveAccess } from '@/lib/workspace/permission-semantics';
import { WORKSPACE_PAGE_META } from '../../../vue-workspace/src/workspace-page-meta';

// G13：入口旗標（調撥／流水查看或管理、餘額查看，或門市名單任何身分）、側欄「調撥與收貨」入口、頁面註冊。
const SC = 'general_affairs.service_center.access'; // 2026-12-01 入口總開關：店長角色／名單身分要同時有這個權限才放行
const access = (codes: string[], opts: { roleCode?: string } = {}) =>
  resolveAccess([{ is_active: true, role: { code: opts.roleCode || 'x', role_permissions: codes.map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }]);
const items = (a: ReturnType<typeof access>, o: { storeMember?: boolean; rosterMember?: boolean } = {}) =>
  gaNavigation({ has: a.has, permissions: a.permissions as any, roleCodes: a.roleCodes, isAdmin: a.isAdmin, storeMember: !!o.storeMember, rosterMember: !!o.rosterMember })
    .flatMap((g) => g.items.flatMap((i: any) => [i, ...(i.children || [])])) as any[];

describe('gaInventoryTransfers 旗標', () => {
  it('調撥查看／管理、流水查看／交易管理、餘額查看：有；位置與料件權限不算', () => {
    for (const c of ['general_affairs.inventory_transfer.view', 'general_affairs.inventory_transfer.manage', 'general_affairs.inventory_transaction.view', 'general_affairs.inventory_transaction.manage', 'general_affairs.inventory_balance.view']) {
      expect(gaFlags(access([c]).has, false).gaInventoryTransfers, c).toBe(true);
    }
    for (const c of ['general_affairs.inventory_location.manage', 'general_affairs.part.view', 'general_affairs.service_center.access']) {
      expect(gaFlags(access([c]).has, false).gaInventoryTransfers, c).toBe(false);
    }
  });
  it('門市名單任何身分：有；只有店長角色代碼但不在名單：沒有', () => {
    expect(gaFlags(access([SC]).has, false, false, true).gaInventoryTransfers).toBe(true);
    expect(gaFlags(access([SC]).has, true, true, false).gaInventoryTransfers).toBe(false);
    expect(gaFlags(access([]).has, false).gaInventoryTransfers).toBe(false);
  });
  it('入口總開關：名單身分沒有 service_center.access，沒有調撥與收貨', () => {
    expect(gaFlags(access([]).has, false, false, true).gaInventoryTransfers).toBe(false);
    expect(gaFlags(access([]).has, true, true, true).gaInventoryTransfers).toBe(false);
  });
});

describe('側欄：調撥與收貨', () => {
  it('舊網址 /general-affairs/inventory/transfers 對應到新頁面 kind 與旗標（不轉址，舊路徑先保留）', () => {
    expect(GA_PAGE_BY_HREF['/general-affairs/inventory/transfers']).toEqual({ kind: 'ga-inventory-transfers', flag: 'gaInventoryTransfers' });
  });
  it('導覽共四個庫存 href：總覽、流水（完整 href 對應）、位置、調撥', () => {
    const hrefs = Object.keys(GA_PAGE_BY_HREF).filter((h) => h.startsWith('/general-affairs/inventory'));
    expect(hrefs.sort()).toEqual(['/general-affairs/inventory', '/general-affairs/inventory/locations', '/general-affairs/inventory/transfers', '/general-affairs/inventory?view=transactions'].sort());
  });
  it('有調撥權限：新版選單只留「庫存管理」底下一個庫存調撥與收貨入口（作業管理那個重複入口已拿掉）；沒有任何相關權限：沒有', () => {
    const list = items(access(['general_affairs.service_center.access', 'general_affairs.inventory_transfer.manage'])).filter((i) => i.kind === 'ga-inventory-transfers');
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe('庫存調撥與收貨');
    expect(list.every((i) => i.href === '/general-affairs/inventory/transfers')).toBe(true);
    expect(items(access(['general_affairs.service_center.access'])).filter((i) => i.kind === 'ga-inventory-transfers')).toHaveLength(0);
  });
  it('只憑門市名單身分（舊側欄不列）：補一個「調撥與收貨」入口（唯讀）；有店長角色時舊側欄已列，不再補', () => {
    const r = items(access([SC]), { rosterMember: true }).filter((i) => i.kind === 'ga-inventory-transfers');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ label: '庫存調撥與收貨' });
    const sm = items(access([SC], { roleCode: 'store_manager' }), { rosterMember: true }).filter((i) => i.kind === 'ga-inventory-transfers');
    expect(sm.length).toBeGreaterThan(0);
    expect(sm.every((i) => i.href === '/general-affairs/inventory/transfers')).toBe(true);
    // 入口總開關：沒勾 service_center.access，名單身分與店長角色都沒有
    expect(items(access([]), { rosterMember: true }).filter((i) => i.kind === 'ga-inventory-transfers')).toHaveLength(0);
    expect(items(access([], { roleCode: 'store_manager' }), { rosterMember: true }).filter((i) => i.kind === 'ga-inventory-transfers')).toHaveLength(0);
    expect(items(access([])).filter((i) => i.kind === 'ga-inventory-transfers')).toHaveLength(0);
  });
  it('頁面 kind 已註冊並綁旗標', () => {
    expect(WORKSPACE_TAB_KINDS).toContain('ga-inventory-transfers');
    expect(WORKSPACE_PAGE_META['ga-inventory-transfers'].permission).toEqual(['gaInventoryTransfers']);
  });
});
