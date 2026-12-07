import { describe, expect, it } from 'vitest';
import { gaFlags } from '@/lib/workspace/general-affairs/access';
import { GA_PAGE_BY_HREF, gaNavigation } from '@/lib/workspace/general-affairs/nav';
import { resolveAccess } from '@/lib/workspace/permission-semantics';

const SC = 'general_affairs.service_center.access'; // 2026-12-01 入口總開關：店長角色／名單身分要同時有這個權限才放行
const access = (codes: string[], opts: { profileRole?: string; roleCode?: string } = {}) =>
  resolveAccess([{ is_active: true, role: { code: opts.roleCode || 'x', role_permissions: codes.map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }], opts.profileRole);
const flatten = (groups: any[]): any[] => groups.flatMap((g) => g.items.flatMap((i: any) => [i, ...(i.children || [])]));
const nav = (a: ReturnType<typeof access>, storeMember = false) => gaNavigation({ has: a.has, permissions: a.permissions as any, roleCodes: a.roleCodes, isAdmin: a.isAdmin, storeMember });
const KEYS = ['gaFacilities', 'gaEquipmentWarranties', 'gaEquipmentHistory'] as const;
const pick = (f: Record<string, boolean>) => KEYS.map((k) => f[k]);

// 整併第二批：設施併入設備卡（管理分類 07）。設施專用的新增、保固、維修紀錄、標籤旗標與頁面都已移除，
// 只剩「設施清冊」入口（開設備清冊並預帶 07）；保固、維修紀錄、標籤走設備那幾頁。
describe('第 2 批 G08／G09 旗標（整併後）：設施清冊、設備保固頁、設備維修紀錄', () => {
  it('完全沒權限全部 false', () => {
    expect(pick(gaFlags(access([]).has, false) as any)).toEqual([false, false, false]);
  });
  it('設施查看：只有設施清冊；設備保固與維修紀錄要設備權限', () => {
    expect(pick(gaFlags(access(['general_affairs.facility.view']).has, false) as any)).toEqual([true, false, false]);
  });
  it('設施管理：只有設施清冊（不再有新增設施旗標）', () => {
    const f = gaFlags(access(['general_affairs.facility.manage']).has, false) as any;
    expect(f).toMatchObject({ gaFacilities: true });
    for (const k of ['gaFacilityCreate', 'gaFacilityWarranties', 'gaFacilityHistory', 'gaFacilityLabels']) expect(Object.keys(f), k).not.toContain(k);
  });
  it('設備查看：設備保固與設備維修紀錄，沒有設施清冊', () => {
    expect(pick(gaFlags(access(['general_affairs.equipment.view']).has, false) as any)).toEqual([false, true, true]);
  });
  it('店長身分：設施清冊與設備維修紀錄（只看自己門市），沒有保固頁', () => {
    expect(pick(gaFlags(access([SC]).has, true) as any)).toEqual([true, false, true]);
  });
  it('入口總開關：店長、名單內人員沒有 service_center.access，設施／維修紀錄入口全部沒有', () => {
    expect(pick(gaFlags(access([]).has, true) as any)).toEqual([false, false, false]);
    expect(pick(gaFlags(access([]).has, false, true) as any)).toEqual([false, false, false]);
    expect(pick(gaFlags(access([]).has, true, true, true) as any)).toEqual([false, false, false]);
  });
  it('名單內任何身分（督導、區經理）也進得了設施清冊與設備維修紀錄', () => {
    expect(pick(gaFlags(access([SC]).has, false, true) as any)).toEqual([true, false, true]);
  });
});

describe('側欄接線（舊網址對應新版頁面）', () => {
  it('設施專用舊網址（新增、保固、維修紀錄、分類、架型）不再對應新版頁面；設施清冊與設備頁仍對應', () => {
    expect(GA_PAGE_BY_HREF['/general-affairs/facilities']).toEqual({ kind: 'ga-facilities', flag: 'gaFacilities' });
    for (const h of ['new', 'warranties', 'maintenance-history', 'categories', 'templates']) {
      expect(GA_PAGE_BY_HREF[`/general-affairs/facilities/${h}`], h).toBeUndefined();
    }
    expect(GA_PAGE_BY_HREF['/general-affairs/equipment/warranties'].kind).toBe('ga-equipment-warranties');
    expect(GA_PAGE_BY_HREF['/general-affairs/equipment/maintenance-history'].kind).toBe('ga-equipment-history');
  });
  it('設施管理者側欄只有「設施清冊」一個設施項目，沒有新增設施、架型、分類、維修紀錄、保固、標籤', () => {
    const items = flatten(nav(access(['general_affairs.service_center.access', 'general_affairs.facility.manage'])));
    expect(items.find((i) => i.id === 'facility-list')).toMatchObject({ kind: 'ga-facilities' });
    for (const id of ['facility-new', 'facility-templates', 'facility-categories', 'facility-maintenance-history', 'facility-warranties', 'facility-labels']) {
      expect(items.find((i) => i.id === id), id).toBeUndefined();
    }
  });
  it('設施查看者側欄有設施清冊', () => {
    const items = flatten(nav(access(['general_affairs.service_center.access', 'general_affairs.facility.view'])));
    expect(items.find((i) => i.id === 'facility-list')).toMatchObject({ kind: 'ga-facilities' });
  });
  it('名單內身分（沒有 store_manager 角色代碼）沒有舊版的「設施管理」群組：新版把設施清冊補在「資產與庫存」', () => {
    const groups = nav(access([SC]), true);
    const items = flatten(groups);
    expect(items.find((i) => i.id === 'facility-list-new')).toMatchObject({ kind: 'ga-facilities' });
    expect(items.find((i) => i.id === 'facility-history-new')).toBeUndefined();
    expect(groups.find((g) => g.id === 'assets-inventory')!.items.some((i) => i.id === 'facility-list-new')).toBe(true);
  });
  it('店長角色代碼：舊版側欄本來就有「設施管理」群組，不重複補', () => {
    const items = flatten(nav(access([SC], { roleCode: 'store_manager' })));
    expect(items.find((i) => i.id === 'facility-list')).toMatchObject({ kind: 'ga-facilities' });
    expect(items.find((i) => i.id === 'facility-list-new')).toBeUndefined();
  });
  it('入口總開關：店長角色或名單身分沒有 service_center.access，側欄沒有任何設施入口', () => {
    for (const items of [flatten(nav(access([], { roleCode: 'store_manager' }))), flatten(nav(access([]), true)), flatten(nav(access([], { roleCode: 'store_manager' }), true))]) {
      expect(items.filter((i) => String(i.kind || '').startsWith('ga-facilit'))).toEqual([]);
    }
  });
  it('有設施權限時走舊版「設施管理」群組，不重複補；群組裡不再有保固管理與 QR 標籤列印', () => {
    const items = flatten(nav(access(['general_affairs.service_center.access', 'general_affairs.facility.view'])));
    expect(items.find((i) => i.id === 'facility-list-new')).toBeUndefined();
    const fac = items.find((i) => i.id === 'facilities');
    expect(fac.children.map((c: any) => c.id)).toEqual(['facility-list']);
  });
  it('設備查看者：保固管理與維修紀錄開新版頁籤', () => {
    const items = flatten(nav(access(['general_affairs.service_center.access', 'general_affairs.equipment.view'])));
    expect(items.find((i) => i.id === 'equipment-warranties')).toMatchObject({ kind: 'ga-equipment-warranties' });
    expect(items.find((i) => i.id === 'equipment-maintenance-history')).toMatchObject({ kind: 'ga-equipment-history' });
  });
});
