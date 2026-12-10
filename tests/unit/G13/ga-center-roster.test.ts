import { describe, expect, it } from 'vitest';
import { gaFlags } from '@/lib/workspace/general-affairs/access';
import { gaNavigation } from '@/lib/workspace/general-affairs/nav';
import { workspaceNavigation } from '@/lib/workspace/navigation';
import { transferAbilities } from '@/lib/workspace/general-affairs/inventory-transfer-rules';
import { resolveAccess } from '@/lib/workspace/permission-semantics';

// 2026-11-11 第 3 批驗收決定 A：門市名單身分（督導、區經理，沒有任何總務權限也沒有店長角色）也有「總務服務中心」入口，
// 進去只看得到唯讀的庫存總覽、調撥與自己門市的清冊，沒有任何要總務權限的操作入口。
// 2026-12-01 入口總開關：名單身分要同時有 service_center.access 才放行；bare() 是「只勾入口權限、沒有任何其他總務權限」，noSwitch() 是完全沒權限。
const SC = 'general_affairs.service_center.access';
const withCodes = (codes: string[]) => resolveAccess([{ is_active: true, role: { code: 'x', role_permissions: codes.map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }]);
const bare = () => withCodes([SC]);
const noSwitch = () => resolveAccess([]);
const nav = (o: { storeMember?: boolean; rosterMember?: boolean }, a = bare()) => {
  return gaNavigation({ has: a.has, permissions: a.permissions as any, roleCodes: a.roleCodes, isAdmin: a.isAdmin, storeMember: !!o.storeMember, rosterMember: !!o.rosterMember });
};
const flat = (o: Parameters<typeof nav>[0], a = bare()) => nav(o, a).flatMap((g) => g.items.flatMap((i: any) => [i, ...(i.children || [])]));

describe('A：gaCenter 旗標', () => {
  it('門市名單身分（沒有角色、沒有權限）有 gaCenter；不在名單、沒權限、沒店長角色沒有', () => {
    expect(gaFlags(bare().has, false, true, true).gaCenter).toBe(true);
    expect(gaFlags(noSwitch().has, false, false, false).gaCenter).toBe(false);
    expect(gaFlags(noSwitch().has, false).gaCenter).toBe(false);
  });
  it('入口總開關：名單身分沒有 service_center.access，沒有 gaCenter，其他唯讀入口旗標也全部沒有', () => {
    const f = gaFlags(noSwitch().has, false, true, true);
    expect(f.gaCenter).toBe(false);
    for (const k of ['gaParts', 'gaEquipment', 'gaFacilities', 'gaInventory', 'gaInventoryTransfers', 'gaInventoryLocations', 'gaTransfers', 'gaOnboardingTasks', 'gaOnboardingProgress', 'gaEquipmentScraps', 'gaEquipmentHistory'] as const) {
      expect(f[k], k).toBe(false);
    }
    expect(Object.values(f).every((v) => v === false)).toBe(true);
  });
  it('名單身分只多出唯讀入口：沒有任何需要總務權限的操作旗標', () => {
    const f = gaFlags(bare().has, false, true, true);
    for (const k of ['gaParts', 'gaPartCreate', 'gaEquipmentCreate', 'gaEquipmentWarranties', 'gaEquipmentLabels', 'gaOnboardingReview', 'gaAssetImport'] as const) {
      expect(f[k], k).toBe(false);
    }
    expect(f).toMatchObject({ gaInventory: true, gaInventoryTransfers: true, gaInventoryLocations: true });
  });
});

describe('A：中心側欄', () => {
  it('名單身分看得到庫存總覽、調撥與收貨、庫存位置；看不到需要權限的項目', () => {
    const items = flat({ storeMember: true, rosterMember: true });
    const kinds = items.map((i: any) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(['ga-inventory', 'ga-inventory-transfers', 'ga-inventory-locations']));
    for (const k of ['ga-equipment-create', 'ga-asset-import', 'ga-onboarding-review', 'ga-parts', 'ga-part-create', 'ga-equipment-labels', 'ga-equipment-warranties']) {
      expect(kinds, k).not.toContain(k);
    }
    // 沒有可點但實際不能用的「壞入口」：每個項目不是有新版頁面 kind，就是有舊版網址／停用說明／子項目
    for (const i of items as any[]) expect(!!(i.kind || i.href || i.disabled || i.children?.length), i.id).toBe(true);
  });
  it('入口總開關：名單身分沒有 service_center.access，中心側欄沒有任何已移植的入口', () => {
    const kinds = flat({ storeMember: true, rosterMember: true }, noSwitch()).map((i: any) => i.kind).filter(Boolean);
    expect(kinds).toEqual([]);
  });
  it('只憑名單身分時，不留舊版外連與停用項目（總務需求工作台、料件處理中心、盤點、工單、廠商、費用等壞入口）', () => {
    const items = flat({ storeMember: true, rosterMember: true }) as any[];
    expect(items.length).toBeGreaterThan(0);
    // 名單身分現在一定同時有 service_center.access（總開關），但總開關不算「其他總務權限」：仍只留新版頁面，不留停用項目與舊版外連。
    for (const i of items) {
      expect(i.disabled, i.id).toBeUndefined();
      if (!i.children?.length) expect(i.kind, i.id).toBeTruthy();
    }
    const hrefs = items.map((i) => i.href);
    for (const h of ['/general-affairs/requests', '/general-affairs/part-fulfillments', '/general-affairs/work-orders', '/general-affairs/vendors', '/general-affairs/utility-bills', '/general-affairs/reports/new']) expect(hrefs).not.toContain(h);
  });
  it('有總務權限的人側欄不受影響（仍保留舊版項目）', () => {
    const a = resolveAccess([{ is_active: true, role: { code: 'x', role_permissions: ['general_affairs.service_center.access', 'general_affairs.request.view_all'].map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }]);
    const g = gaNavigation({ has: a.has, permissions: a.permissions as any, roleCodes: a.roleCodes, isAdmin: a.isAdmin, storeMember: true, rosterMember: true });
    expect(g.flatMap((x) => x.items).map((i: any) => i.href)).toContain('/general-affairs/requests');
  });
});

describe('A：左側選單的「服務中心首頁」', () => {
  const ctxWith = (codes: string[], roles: string[] = []) => ({ isAdmin: false, roleCodes: new Set<string>(roles), has: (...c: string[]) => c.some((x) => codes.includes(x)) }) as any;
  const ctx = ctxWith([SC]);
  const entryOf = (c: any, rosterMember?: boolean) => workspaceNavigation(c, { gaRosterMember: rosterMember }).flatMap((g: any) => g.items).find((i: any) => i.href === '/general-affairs');
  const entry = (rosterMember?: boolean) => entryOf(ctx, rosterMember);
  it('名單身分有勾 service_center.access：有入口且開工作台內的總務中心；沒有名單身分也靠權限碼有入口', () => {
    expect(entry(true)).toMatchObject({ label: '服務中心首頁', kind: 'ga-center' });
    expect(entry(false)).toMatchObject({ label: '服務中心首頁', kind: 'ga-center' });
  });
  it('入口總開關：名單身分或店長角色沒有 service_center.access，左側選單沒有服務中心首頁也沒有庫存管理', () => {
    const none = ctxWith([]);
    expect(entryOf(none, true)).toBeUndefined();
    expect(entryOf(none, false)).toBeUndefined();
    expect(entryOf(none, undefined)).toBeUndefined();
    const sm = ctxWith([], ['store_manager']);
    expect(entryOf(sm, true)).toBeUndefined();
    const smRole = ctxWith([], ['store_manager_role']);
    for (const c of [sm, smRole]) {
      const all = workspaceNavigation(c, { gaRosterMember: true }).flatMap((g: any) => g.items);
      expect(all.find((i: any) => i.href === '/general-affairs')).toBeUndefined();
      expect(all.find((i: any) => i.href === '/general-affairs/inventory')).toBeUndefined();
    }
  });
  it('店長角色有勾 service_center.access：庫存管理入口有；只有入口權限的人（非店長）沒有庫存管理', () => {
    const find = (c: any) => workspaceNavigation(c, {}).flatMap((g: any) => g.items).find((i: any) => i.href === '/general-affairs/inventory');
    expect(find(ctxWith([SC], ['store_manager']))).toBeTruthy();
    expect(find(ctxWith([SC], ['store_manager_role']))).toBeTruthy();
    expect(find(ctxWith([SC]))).toBeUndefined();
  });
  it('整併第二批：全域選單「庫存管理」開新版庫存總覽（kind 為 ga-inventory）；只有調撥權限的人不列入口', () => {
    const find = (c: any) => workspaceNavigation(c, {}).flatMap((g: any) => g.items).find((i: any) => i.href === '/general-affairs/inventory');
    expect(find(ctxWith(['general_affairs.inventory_balance.view', SC], ['store_manager']))).toMatchObject({ kind: 'ga-inventory' });
    expect(find(ctxWith(['general_affairs.inventory_balance.view']))).toMatchObject({ kind: 'ga-inventory' });
    // 只有調撥權限進不了庫存總覽頁，選單不再用調撥權限放行
    expect(find(ctxWith(['general_affairs.inventory_transfer.view']))).toBeUndefined();
    expect(find(ctxWith(['general_affairs.inventory_transfer.manage']))).toBeUndefined();
  });
  it('不會連帶多出舊版庫存管理入口（舊頁面本身不放行督導、區經理）', () => {
    const all = workspaceNavigation(ctx, { gaRosterMember: true }).flatMap((g: any) => g.items);
    expect(all.find((i: any) => i.href === '/general-affairs/inventory')).toBeUndefined();
  });
});

describe('B：C10 回報者包含督導、區經理（abilities 以目的門市名單身分判斷，與角色無關）', () => {
  const roster = { transferManage: false, transactionManage: false, partView: false, destinationStoreManager: true };
  it('名單身分在已交出、運送中、已收貨可回報；沒有庫存操作能力', () => {
    for (const status of ['SOURCE_CONFIRMED', 'IN_TRANSIT', 'RECEIVED']) expect(transferAbilities(roster, { status }).store_report, status).toBe(true);
    expect(transferAbilities(roster, { status: 'IN_TRANSIT' })).toMatchObject({ receive: false, cancel: false, confirm_source: false, ship: false, mark_unreceived: false });
  });
});
