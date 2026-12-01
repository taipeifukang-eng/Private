import { describe, expect, it } from 'vitest';
import { gaFlags, GA } from '@/lib/workspace/general-affairs/access';
import { gaNavigation } from '@/lib/workspace/general-affairs/nav';
import { resolveAccess } from '@/lib/workspace/permission-semantics';

// ga-s2 F4 設備報廢頁的導覽旗標：入口（總務、有設備查看、店長／名單成員、持報廢確認者）、管理（設備管理）、待我確認分頁（報廢確認，資料庫語意，管理員後備不算）。
const access = (codes: string[], opts: { profileRole?: string; roleCode?: string } = {}) =>
  resolveAccess([{ is_active: true, role: { code: opts.roleCode || 'x', role_permissions: codes.map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }], opts.profileRole);
const flags = (codes: string[], opts: { storeManager?: boolean; storeMember?: boolean; profileRole?: string } = {}) => {
  const a = access(codes, { profileRole: opts.profileRole });
  return gaFlags(a.has, !!opts.storeManager, !!opts.storeMember, false, (...c: string[]) => c.some((x) => (a.permissions as any).has(x)));
};
const flatten = (groups: any[]): any[] => groups.flatMap((g) => g.items.flatMap((i: any) => [i, ...(i.children || [])]));
const nav = (a: ReturnType<typeof access>) => gaNavigation({ has: a.has, permissions: a.permissions as any, roleCodes: a.roleCodes, isAdmin: a.isAdmin });

describe('F4 旗標', () => {
  it('總務（設備管理）：入口與管理都有，沒有確認', () => {
    expect(flags([GA.equipmentManage])).toMatchObject({ gaEquipmentScraps: true, gaEquipmentScrapManage: true, gaEquipmentScrapApprove: false });
  });
  it('只能查看設備：有入口，不能管理與確認', () => {
    expect(flags([GA.equipmentView])).toMatchObject({ gaEquipmentScraps: true, gaEquipmentScrapManage: false, gaEquipmentScrapApprove: false });
  });
  it('主管（只有報廢確認）：有入口與確認，沒有管理', () => {
    expect(flags([GA.scrapApprove])).toMatchObject({ gaEquipmentScraps: true, gaEquipmentScrapManage: false, gaEquipmentScrapApprove: true });
  });
  it('店長與門市名單成員：有入口（看待處理報廢），沒有管理與確認', () => {
    expect(flags([GA.serviceAccess], { storeManager: true })).toMatchObject({ gaEquipmentScraps: true, gaEquipmentScrapManage: false, gaEquipmentScrapApprove: false });
    expect(flags([GA.serviceAccess], { storeMember: true })).toMatchObject({ gaEquipmentScraps: true, gaEquipmentScrapApprove: false });
  });
  it('入口總開關：店長與門市名單成員沒有 service_center.access，沒有報廢入口', () => {
    expect(flags([], { storeManager: true })).toMatchObject({ gaEquipmentScraps: false, gaEquipmentScrapManage: false, gaEquipmentScrapApprove: false });
    expect(flags([], { storeMember: true })).toMatchObject({ gaEquipmentScraps: false, gaEquipmentScrapApprove: false });
  });
  it('什麼都沒有：全部沒有', () => {
    expect(flags([])).toMatchObject({ gaEquipmentScraps: false, gaEquipmentScrapManage: false, gaEquipmentScrapApprove: false });
  });
  it('舊式管理員（只有應用層後備、資料庫沒勾權限）：入口與管理看得到，報廢確認旗標看資料庫語意，沒勾不顯示', () => {
    const f = flags([], { profileRole: 'admin' });
    expect(f.gaEquipmentScraps).toBe(true);
    expect(f.gaEquipmentScrapManage).toBe(true);
    expect(f.gaEquipmentScrapApprove).toBe(false);
  });
  it('管理員身分有勾報廢確認：看得到確認分頁（不是因為管理員，是因為有勾）', () => {
    expect(flags([GA.scrapApprove], { profileRole: 'admin' }).gaEquipmentScrapApprove).toBe(true);
  });
});

describe('F4 導覽項目', () => {
  it('旗標為真才出現「設備報廢」，且在「資產與庫存」群組', () => {
    for (const codes of [[GA.equipmentManage], [GA.equipmentView]]) {
      const groups = nav(access(codes));
      const item = flatten(groups).find((i) => i.kind === 'ga-equipment-scraps');
      expect(item?.label, codes.join()).toBe('設備報廢');
      expect(groups.find((g: any) => g.items.some((i: any) => i.kind === 'ga-equipment-scraps'))?.id).toBe('assets-inventory');
    }
    expect(flatten(nav(access([GA.scrapApprove, GA.serviceAccess]))).some((i) => i.kind === 'ga-equipment-scraps')).toBe(true);
    expect(flatten(nav(access([GA.serviceAccess]))).some((i) => i.kind === 'ga-equipment-scraps')).toBe(false);
  });
});
