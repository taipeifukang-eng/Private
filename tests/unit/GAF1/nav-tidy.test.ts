import { describe, expect, it } from 'vitest';
import { gaNavigation, tidyGaNavItems, type GaNavItem } from '@/lib/workspace/general-affairs/nav';
import { parseCatalogFilters, onboardingStatusText } from '@/lib/workspace/general-affairs/property-register-rules';
import { WORKSPACE_PAGE_META } from '../../../vue-workspace/src/workspace-page-meta';
import { resolveAccess } from '@/lib/workspace/permission-semantics';

// 總務整併第一批 F：選單整理（拿掉停用項與淘汰入口、改名、去重複）與建檔確認頁貼標狀態。
const access = (codes: string[]) =>
  resolveAccess([{ is_active: true, role: { code: 'x', role_permissions: codes.map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }]);
const admin = () => resolveAccess([{ is_active: true, role: { code: 'admin', role_permissions: [] } }], 'admin');
const flat = (groups: any[]): any[] => groups.flatMap((g) => g.items.flatMap((i: any) => [i, ...(i.children || [])]));
const nav = (a: ReturnType<typeof access>) => gaNavigation({ has: a.has, permissions: a.permissions as any, roleCodes: a.roleCodes, isAdmin: a.isAdmin });
const ALL = access(['general_affairs.service_center.access', 'general_affairs.equipment.manage', 'general_affairs.facility.manage', 'general_affairs.part.manage', 'general_affairs.part_category.manage', 'general_affairs.inventory_transfer.manage', 'general_affairs.inventory_balance.view', 'general_affairs.inventory_transaction.manage', 'general_affairs.property.manage', 'general_affairs.stocktake.manage']);

describe('選單整理', () => {
  it('沒有任何停用（規劃中）項目', () => {
    for (const a of [ALL, admin()]) expect(flat(nav(a)).filter((i) => i.disabled)).toEqual([]);
  });
  it('拿掉「新增設備」「料件分類」入口；「盤點」「使用紀錄」規劃中項目不見', () => {
    const labels = flat(nav(admin())).map((i) => i.label);
    for (const gone of ['新增設備', '料件分類', '使用紀錄', '盤點']) expect(labels, gone).not.toContain(gone);
    // 真正可用的「盤點作業」群組保留（有盤點權限時）
    const g = nav(access(['general_affairs.service_center.access', 'general_affairs.stocktake.manage'])).find((x) => x.id === 'stocktake');
    expect(g?.label).toBe('盤點作業');
    expect(g!.items.length).toBeGreaterThan(0);
  });
  it('整併第二批：型號、分類、架型、新增設施、設施維修紀錄、適用料件設定入口都已退場', () => {
    const labels = flat(nav(admin())).map((i) => i.label);
    for (const gone of ['公司設備型號', '公司設施架型', '設備分類', '設施分類', '料件分類', '新增設施', '適用料件設定']) expect(labels, gone).not.toContain(gone);
    // 設施清冊（併入設備清冊、只看 07）與設備維修紀錄還在
    for (const keep of ['設施清冊', '設備清冊', '維修紀錄']) expect(labels, keep).toContain(keep);
  });
  it('改名一致：設備轉移單、庫存調撥與收貨、Excel 匯入（已停用）；舊名不再出現', () => {
    const items = flat(nav(admin()));
    const labels = items.map((i) => i.label);
    expect(labels).toContain('設備轉移單');
    expect(labels).toContain('庫存調撥與收貨');
    expect(labels).toContain('Excel 匯入（已停用）');
    for (const old of ['轉移單', '調撥與收貨', 'Excel 匯入']) expect(labels, old).not.toContain(old);
    expect(WORKSPACE_PAGE_META['ga-transfers'].title).toBe('設備轉移單');
    expect(WORKSPACE_PAGE_META['ga-inventory-transfers'].title).toBe('庫存調撥與收貨');
    expect(WORKSPACE_PAGE_META['ga-asset-import'].title).toBe('Excel 匯入（已停用）');
  });
  it('庫存調撥與收貨只剩一個入口', () => {
    expect(flat(nav(ALL)).filter((i) => i.kind === 'ga-inventory-transfers')).toHaveLength(1);
  });
  it('新版選單沒有連到舊版的入口（每個有網址的項目都有新版頁面 kind）', () => {
    expect(flat(nav(admin())).filter((i) => i.href && !i.kind).map((i) => i.label)).toEqual([]);
  });
  it('tidyGaNavItems：停用項、空殼容器被拿掉，子項保留', () => {
    const input: GaNavItem[] = [
      { id: 'a', label: 'A', disabled: '規劃中' },
      { id: 'b', label: 'B', children: [{ id: 'b1', label: 'B1', disabled: '規劃中' }] },
      { id: 'c', label: 'C', children: [{ id: 'c1', label: 'C1', kind: 'ga-parts', href: '/x' }, { id: 'equipment-new', label: '新增設備', kind: 'ga-equipment-create' }] },
    ];
    const out = tidyGaNavItems(input);
    expect(out.map((i) => i.id)).toEqual(['c']);
    expect(out[0].children!.map((i) => i.id)).toEqual(['c1']);
  });
});

describe('建檔確認：貼標狀態', () => {
  it('白話名稱沿用貼標流程', () => {
    expect(onboardingStatusText('NEEDS_EQUIPMENT_PHOTO')).toBe('待上傳設備照片');
    expect(onboardingStatusText('NEEDS_LABEL_PHOTO')).toBe('待上傳貼標照片');
    expect(onboardingStatusText('PENDING_GA_REVIEW')).toBe('待總務複核');
    expect(onboardingStatusText('COMPLETED')).toBe('已完成');
    expect(onboardingStatusText(null)).toBe('—');
  });
  it('onboarding 篩選參數：只收合法值，其餘忽略', () => {
    expect(parseCatalogFilters(new URLSearchParams('onboarding=pending_ga_review')).onboarding).toBe('PENDING_GA_REVIEW');
    expect(parseCatalogFilters(new URLSearchParams('onboarding=bogus')).onboarding).toBe('');
    expect(parseCatalogFilters(new URLSearchParams('')).onboarding).toBe('');
  });
});

import { readFileSync } from 'node:fs';
describe('建檔確認頁接線', () => {
  const vue = readFileSync('vue-workspace/src/pages/ga/PropertyConfirm.vue', 'utf8');
  const api = readFileSync('lib/workspace/general-affairs/property.ts', 'utf8');
  it('頁面有貼標狀態欄與篩選，並帶 onboarding 參數；API 讀欄位並套篩選', () => {
    expect(vue).toContain('<th>貼標狀態</th>');
    expect(vue).toContain('data-testid="filter-onboarding"');
    expect(vue).toContain('p.set("onboarding"');
    expect(api).toContain('onboarding_status');
    expect(api).toContain('f.onboarding');
  });
});
