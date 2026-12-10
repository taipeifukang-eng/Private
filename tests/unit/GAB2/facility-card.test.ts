import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FACILITY_STORE_ONLY_MESSAGE, parseTransferTarget } from '@/lib/workspace/general-affairs/transfer-rules';
import { ASSET_TYPE, BASIC_COLUMNS, openTransferBlockMessage } from '@/lib/workspace/general-affairs/asset-fields';
import { EQUIPMENT_STATUS_LABEL, emptyEquipmentForm, equipmentPatch, validateEquipmentForm } from '../../../vue-workspace/src/lib/ga-assets';

// 整併第二批 G2：設施（管理分類 07）併入設備卡、IN_STOCK 庫存中、D10 設施只能轉到門市、設備轉移單用語。
const root = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r/g, '');
const S1 = '11111111-1111-4111-8111-111111111111';
const L1 = '22222222-2222-4222-8222-222222222222';
const D1 = '33333333-3333-4333-8333-333333333333';

describe('D10 設施只能轉到門市（TS 層）', () => {
  it('設施卡轉到總部或倉庫被擋，訊息白話；轉到門市可以', () => {
    expect(FACILITY_STORE_ONLY_MESSAGE).toBe('設施只能轉到門市');
    expect(parseTransferTarget({ toKind: 'WAREHOUSE', toLocationId: L1 }, true)).toEqual({ ok: false, message: '設施只能轉到門市' });
    expect(parseTransferTarget({ toKind: 'DEPARTMENT', toDepartmentId: D1 }, true)).toEqual({ ok: false, message: '設施只能轉到門市' });
    expect(parseTransferTarget({ toKind: 'STORE', toStoreId: S1 }, true).ok).toBe(true);
    // 沒指定 toKind 時當門市（舊版呼叫方式）
    expect(parseTransferTarget({ toStoreId: S1 }, true).ok).toBe(true);
  });
  it('一般設備卡不受限：可轉倉庫與總部', () => {
    expect(parseTransferTarget({ toKind: 'WAREHOUSE', toLocationId: L1 }).ok).toBe(true);
    expect(parseTransferTarget({ toKind: 'DEPARTMENT', toDepartmentId: D1 }).ok).toBe(true);
  });
  it('後端 transfers.ts：發起前查卡的品號是否屬 07，並把結果交給 parseTransferTarget；設施管理權限只能發起設施卡', () => {
    const src = read('lib/workspace/general-affairs/transfers.ts');
    expect(src).toContain('facilityCardIds([b.assetId])');
    expect(src).toContain('parseTransferTarget(b, isFacility)');
    expect(src).toContain('(isFacility && dbCan(ctx.permissions, GA.facilityManage))');
  });
  it('發起視窗：選到設施卡只列門市（allowHq 為 false），並有說明', () => {
    const vue = read('vue-workspace/src/components/ga/TransferCreateDialog.vue');
    expect(vue).toContain('const allowHq = computed(() => !picked.value?.facility)');
    expect(vue).toContain('設施只能轉到門市');
    expect(vue).toContain('data-testid="transfer-facility-note"');
    expect(vue).toContain('<Modal title="發起設備轉移單"');
  });
});

describe('設施併入設備卡', () => {
  it('資產類型只剩設備；基本欄位帶品號而不是設備分類', () => {
    expect(Object.keys(ASSET_TYPE)).toEqual(['equipment']);
    expect(BASIC_COLUMNS.equipment).toContain('part_id');
    expect(BASIC_COLUMNS.equipment).not.toContain('category_id');
  });
  it('舊設施 API（Next 與工作台）回 410，不再碰設施表', () => {
    const ws = read('lib/workspace/general-affairs/assets.ts');
    expect(ws).toContain('code: "FACILITY_RETIRED"');
    expect(ws).not.toContain('ga_equipment_categories');
    expect(ws).not.toContain('ga_equipment_templates');
    for (const f of ['app/api/general-affairs/facilities/route.ts', 'app/api/general-affairs/facilities/[id]/route.ts', 'app/api/general-affairs/facility-templates/route.ts']) {
      expect(read(f)).toContain('status: 410');
      expect(read(f)).not.toContain('ga_facilities');
    }
  });
  it('設施清冊入口開同一個設備清冊並預帶管理分類 07；新增設施導向期初建檔', () => {
    expect(read('vue-workspace/src/workspace-pages.ts')).toContain('"ga-facilities": Equipment');
    expect(read('vue-workspace/src/pages/ga/Equipment.vue')).toContain('props.tab.kind === "ga-facilities" ? "07"');
  });
  it('庫存中（IN_STOCK）有標籤；設備表單不再有設備分類與型號範本', () => {
    expect(EQUIPMENT_STATUS_LABEL.IN_STOCK).toBe('庫存中');
    const f = emptyEquipmentForm() as Record<string, unknown>;
    expect(f).not.toHaveProperty('category_id');
    expect(f).not.toHaveProperty('template_id');
    expect(validateEquipmentForm({ ...emptyEquipmentForm(), name: 'n' }, {})).toEqual({});
    expect(equipmentPatch(emptyEquipmentForm(), { ...emptyEquipmentForm(), name: 'x' })).toEqual({ name: 'x' });
  });
  it('設備清冊、轉移單等畫面用語統一為「設備轉移單」', () => {
    expect(openTransferBlockMessage('equipment', 'RETIRED', 'AT1')).toContain('設備轉移單');
    for (const f of ['vue-workspace/src/pages/ga/AssetTransfers.vue', 'vue-workspace/src/pages/ga/Equipment.vue']) {
      expect(read(f).match(/(?<!設備)轉移單(?!號)/g)).toBeNull();
    }
    expect(read('vue-workspace/src/pages/ga/Equipment.vue')).toContain('發起設備轉移單');
  });
  it('設備卡報修標的、貼標與掃描頁不再有設施分支', () => {
    const rc = read('vue-workspace/src/pages/ga/ReportCreate.vue');
    expect(rc).not.toContain('facility_id');
    expect(rc).toContain('［設施］');
    expect(read('lib/workspace/general-affairs/onboarding.ts')).toContain('if (t !== "EQUIPMENT") throw new GaError(400, "資產類型錯誤")');
  });
});
