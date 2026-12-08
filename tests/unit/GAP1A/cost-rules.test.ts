import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  ASSET_COST_COLUMNS, CATALOG_COST_HEADERS, CATALOG_COST_KEYS, COST_SURFACES, deepHasCostKey, dropCostFromPatch, hasCostKey, maskAssetCost, maskCatalogCost, mergeCostRows, omitKeys, stripAssetCost,
} from '@/lib/workspace/general-affairs/asset-cost-rules';
import { BASIC_COLUMNS, FULL_ONLY_KEYS, pickAssetFields } from '@/lib/workspace/general-affairs/asset-fields';
import { CATALOG_EXPORT_HEADERS, catalogExportHeaders, catalogExportRow, type CatalogRow } from '@/lib/workspace/general-affairs/property-register-rules';
import { GA, GA_ASSET_COST_CODES, GA_CENTER_CODES } from '@/lib/workspace/general-affairs/access';
import { FEATURE_NAMES } from '@/types/rbac';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

const card = {
  id: 'e1', store_id: 's1', name: '冷氣', asset_code: 'IC01', barcode: 'B1', brand: 'Daikin', model: 'X1', serial_number: 'SN-1', status: 'ACTIVE',
  purchase_amount: 12345, acquisition_amount_gross: 13000, acquisition_amount_net: 12380, specs: {}, tags: [], notes: 'n', has_warranty: true, warranty_end_date: '2027-01-01',
  onboarding_status: 'COMPLETED', updated_at: '2026-11-10T00:00:00+00:00', qr_token: 'abcdefghijklmnopqrstuvwx', store: { id: 's1' }, item_category: { id: 'c', name: '空調', mgmt_code: '01' },
};

describe('權限碼登記', () => {
  it('權限碼與命名慣例（general_affairs.<功能>.view）', () => {
    expect(GA.assetCostView).toBe('general_affairs.asset_cost.view');
    expect(GA_ASSET_COST_CODES).toEqual(['general_affairs.asset_cost.view']);
    expect(GA.assetCostView).toMatch(/^general_affairs\.[a-z_]+\.view$/);
  });
  it('只有金額權限進不了總務服務中心（不是入口碼）', () => {
    expect(GA_CENTER_CODES).not.toContain(GA.assetCostView);
  });
  it('權限勾選頁的功能名稱有登記（白話顯示）', () => {
    expect(FEATURE_NAMES.asset_cost).toBe('設備與財產金額');
  });
  it('權限碼沒有跟其他碼撞名：整個 repo 只有 A 組用 asset_cost', () => {
    const all = read('lib/workspace/general-affairs/access.ts').match(/general_affairs\.[a-z_]+\.[a-z_]+/g) || [];
    expect(all.filter((c) => c.includes('asset_cost'))).toEqual(['general_affairs.asset_cost.view']);
  });
});

describe('金額欄位白名單函式', () => {
  it('三個金額欄', () => {
    expect([...ASSET_COST_COLUMNS]).toEqual(['purchase_amount', 'acquisition_amount_gross', 'acquisition_amount_net']);
  });
  it('stripAssetCost 拿掉三個鍵、不改原物件、其他欄位全保留', () => {
    const out = stripAssetCost(card);
    for (const k of ASSET_COST_COLUMNS) expect(out).not.toHaveProperty(k);
    expect(Object.keys(out).length).toBe(Object.keys(card).length - 3);
    expect(card.purchase_amount).toBe(12345);
    expect(out.name).toBe('冷氣');
  });
  it('maskAssetCost／maskCatalogCost：有權限原樣、沒權限拿掉鍵（不是 null）', () => {
    expect(maskAssetCost(card, true)).toBe(card);
    expect('purchase_amount' in maskAssetCost(card, false)).toBe(false);
    const row = { id: 'x', grossAmount: 1, netAmount: 2, name: 'n' };
    expect(maskCatalogCost(row, true)).toBe(row);
    expect(Object.keys(maskCatalogCost(row, false)).sort()).toEqual(['id', 'name']);
  });
  it('dropCostFromPatch：沒權限送來的金額一律丟掉；有權限保留', () => {
    const patch = { name: 'a', purchase_amount: 1, acquisition_amount_gross: 2 };
    expect(dropCostFromPatch(patch, false)).toEqual({ name: 'a' });
    expect(dropCostFromPatch(patch, true)).toEqual(patch);
  });
  it('hasCostKey／deepHasCostKey 抓得到巢狀金額鍵', () => {
    expect(hasCostKey(card)).toBe(true);
    expect(hasCostKey(stripAssetCost(card))).toBe(false);
    expect(deepHasCostKey({ data: [{ id: 1, cards: [{ price_gross: 3 }] }] })).toBe(true);
    expect(deepHasCostKey({ data: [{ id: 1, name: 'x' }], meta: { total: 1 } })).toBe(false);
    expect(deepHasCostKey(null)).toBe(false);
  });
  it('omitKeys 對空值安全', () => {
    expect(omitKeys(undefined as any, ['a'])).toEqual({});
  });
  it('mergeCostRows：只合併有回傳的列；沒有金額列的設備不補鍵', () => {
    const rows: any[] = [{ id: 'a' }, { id: 'b' }];
    mergeCostRows(rows, [{ id: 'a', purchase_amount: 5, acquisition_amount_gross: 6, acquisition_amount_net: null, extra: 'x' }]);
    expect(rows[0]).toEqual({ id: 'a', purchase_amount: 5, acquisition_amount_gross: 6, acquisition_amount_net: null });
    expect(rows[1]).toEqual({ id: 'b' });
    expect(() => mergeCostRows(rows, null)).not.toThrow();
  });
});

describe('設備欄位挑選（新版）：金額只有明確授權才輸出', () => {
  it('full 層級預設不含三個金額欄；有權限才含', () => {
    const none = pickAssetFields('equipment', card, 'full');
    for (const k of ASSET_COST_COLUMNS) expect(none, k).not.toHaveProperty(k);
    const withCost = pickAssetFields('equipment', card, 'full', new Date(), true);
    for (const k of ASSET_COST_COLUMNS) expect(withCost, k).toHaveProperty(k);
  });
  it('basic（店長、督導）一律不含金額，即使呼叫端傳 true', () => {
    const out = pickAssetFields('equipment', card, 'basic', new Date(), true);
    for (const k of ASSET_COST_COLUMNS) expect(out, k).not.toHaveProperty(k);
    expect(JSON.stringify(out)).not.toMatch(/12345|13000|12380/);
  });
  it('完整層級專屬鍵清單包含三個金額欄；基本欄位白名單不含任何金額欄', () => {
    for (const k of ASSET_COST_COLUMNS) expect(FULL_ONLY_KEYS.equipment).toContain(k);
    for (const k of ASSET_COST_COLUMNS) expect(BASIC_COLUMNS.equipment).not.toContain(k);
  });
});

describe('匯出欄位表（有／無權限）', () => {
  const row: CatalogRow = {
    id: 'e1', assetCode: 'IC01', propertyNo: 'P1', propertyType: 'LEDGER', partCode: '01AIRC001', legacyPartCode: null, itemCategoryName: null, mgmtCode: '01', name: '冷氣', spec: null, brand: null, model: 'X1', serialNumber: null,
    acquiredAt: '2026-01-01', grossAmount: 13000, netAmount: 12380, usefulLifeYears: 5, assetClassCode: '01', assetClassName: '設備', holderKind: 'STORE', useUnit: 'VW001', custodian: '', location: '', locationDetail: null,
    status: 'ACTIVE', registrationStatus: 'CONFIRMED', onboardingStatus: null, legacyPropertyNo: null, notes: null, updatedAt: '2026-11-10T00:00:00Z',
  };
  it('財產目錄匯出表頭：有權限含「含稅金額」「未稅金額」，沒權限兩欄都沒有', () => {
    const withCost = catalogExportHeaders(true);
    const noCost = catalogExportHeaders(false);
    for (const h of CATALOG_COST_HEADERS) {
      expect(withCost).toContain(h);
      expect(noCost).not.toContain(h);
    }
    expect(noCost.length).toBe(CATALOG_EXPORT_HEADERS.length - CATALOG_COST_HEADERS.length);
    expect(withCost.length).toBe(CATALOG_EXPORT_HEADERS.length);
  });
  it('沒有金額鍵的列也能匯出（金額欄位位置留空）而且金額數字不會跑到別的欄', () => {
    const masked = maskCatalogCost(row, false) as CatalogRow;
    const out = catalogExportRow(masked);
    const visible = catalogExportHeaders(false).map((h) => (out as any)[h]);
    expect(visible.join('|')).not.toMatch(/13000|12380/);
  });
  it('每個金額出口都登記在 COST_SURFACES，且有明確的金額鍵', () => {
    const ids = COST_SURFACES.map((s) => s.id);
    for (const id of ['ga-equipment-list', 'ga-equipment-detail', 'ga-property-catalog', 'ga-property-export', 'ga-property-item', 'ga-property-confirm', 'ga-req-issuable-cards', 'ga-po-dispatch-data', 'legacy-equipment-list', 'legacy-equipment-detail']) {
      expect(ids, id).toContain(id);
    }
    for (const s of COST_SURFACES) expect(s.keys.length, s.id).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...CATALOG_COST_KEYS]).toEqual(['grossAmount', 'netAmount']);
  });
});

describe('出口程式碼檢查：新舊版都不再直接輸出金額欄（靜態檢查）', () => {
  it('新版 assets.ts：一般查詢欄位不含金額欄；詳情不再 select *（對一般登入身分）', () => {
    const t = read('lib/workspace/general-affairs/assets.ts');
    const full = t.match(/const FULL_SELECT[\s\S]*?\};/)![0];
    const prop = t.match(/const PROPERTY = "([^"]+)"/)![1];
    for (const k of ASSET_COST_COLUMNS) {
      expect(full, k).not.toContain(k);
      expect(prop, k).not.toContain(k);
    }
    expect(t).not.toMatch(/\.select\(access\.level === "full" \? "\*"/);
    expect(t).toContain('ga_ws_equipment_cost');
  });
  it('新版財產目錄：欄位清單雖含金額（服務端身分讀），但輸出一律經 maskCatalogCost', () => {
    const t = read('lib/workspace/general-affairs/property.ts');
    expect(t).toContain('maskCatalogCost(row, canSeeCost)');
    // 四個輸出端（列表、匯出、單件、建檔確認）呼叫 toCatalogRows 都要傳入 canSeeCost(ctx)
    const calls = t.split('\n').filter((l) => l.includes('await toCatalogRows(') || l.includes('toCatalogRows(admin, page'));
    expect(calls.length).toBe(4);
    for (const l of calls) expect(l).toContain('canSeeCost(ctx)');
    expect(t).toContain('seeCost: canSeeCost(ctx)');
  });
  it('舊版 equipment 清單與單筆：不再有 purchase_amount 欄位與 select(*)', () => {
    const list = read('app/api/general-affairs/equipment/route.ts');
    expect(list).not.toMatch(/^\s*purchase_amount,\s*$/m);
    expect(list).toContain('legacyAssetAccess');
    const one = read('app/api/general-affairs/equipment/[id]/route.ts');
    expect(one).not.toMatch(/select\('\*'\)/);
    expect(one).toContain('legacyAssetAccess');
    expect(one).toContain('dropCostFromPatch');
    const review = read('app/api/general-affairs/equipment/[id]/onboarding-review/route.ts');
    expect(review).not.toMatch(/select\(`\s*\*/);
  });
  it('舊版 layout 補入口檢查', () => {
    const t = read('app/general-affairs/layout.tsx');
    expect(t).toContain('canEnterGaCenterLegacy');
  });
  it('Vue：金額欄位只在伺服器有送時才顯示（不是顯示 ＊＊＊）', () => {
    expect(read('vue-workspace/src/pages/ga/Equipment.vue')).toContain('v-if="hasCost(detail)"');
    const cat = read('vue-workspace/src/pages/ga/PropertyCatalog.vue');
    expect(cat).toContain('<th v-if="seeCost" class="num">含稅金額</th>');
    expect(cat).toContain('catalogExportHeaders(res.seeCost === true)');
    expect(cat).not.toMatch(/>\s*＊+\s*</);
    expect(read('vue-workspace/src/pages/ga/PropertyConfirm.vue')).toContain('v-if="seeCost"');
    expect(read('vue-workspace/src/components/ga/RequestStockIssue.vue')).toContain('v-if="showPrice"');
    expect(read('vue-workspace/src/components/ga/EquipmentFormFields.vue')).toContain('showCost !== false');
    expect(read('vue-workspace/src/components/ga/EquipmentPropertyPanel.vue')).toContain("'acquisition_amount_gross' in a");
  });
});
