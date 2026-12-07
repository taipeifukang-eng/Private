import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { categoryPayload } from '@/lib/workspace/general-affairs/item-categories';
import {
  ALWAYS_CARD_MGMT_CODES, CATEGORY_REQUIRE_FLAGS, MGMT_CATEGORIES, WARRANTY_REQUIRED_MESSAGE,
  normalizeWarrantyMonths, partWarrantyError, warrantyDbMessage,
} from '@/lib/workspace/general-affairs/item-master-rules';
import { partColumns } from '@/lib/workspace/general-affairs/rules';
import { validatePartPayload } from '@/lib/general-affairs/parts/validation';
import { emptyPart, partFromRow, partPayload, validatePartForm } from '../../../vue-workspace/src/lib/ga-parts';
import { splitCode } from '../../../vue-workspace/src/lib/ga-labels';

// 總務整併第二批 G1：品類必填旗標、品號預設保固月數與貼標說明、相容性改放品號、舊分類與型號範本退場。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(root, p));

describe('品類 4 個必填旗標', () => {
  it('旗標清單與資料庫欄位一致', () => {
    expect(CATEGORY_REQUIRE_FLAGS.map((f) => f.key)).toEqual(['requires_brand', 'requires_model', 'requires_serial_number', 'requires_warranty']);
  });
  it('categoryPayload 只放有帶的旗標，且只有 true 才算勾選', () => {
    const base = { code: 'moni', mgmt_code: '01', name: '螢幕' };
    expect(categoryPayload(base, true)).not.toHaveProperty('requires_brand');
    const out = categoryPayload({ ...base, requires_brand: true, requires_model: false, requires_serial_number: 'yes', requires_warranty: true }, true);
    expect(out).toMatchObject({ requires_brand: true, requires_model: false, requires_serial_number: false, requires_warranty: true });
  });
  it('API 清單查詢帶 4 個旗標欄位，畫面有 4 個勾選', () => {
    const api = read('lib/workspace/general-affairs/item-categories.ts');
    for (const f of CATEGORY_REQUIRE_FLAGS) expect(api).toContain(f.key);
    const vue = read('vue-workspace/src/pages/ga/ItemMaster.vue');
    expect(vue).toContain('CATEGORY_REQUIRE_FLAGS');
    expect(vue).toContain('data-testid="im-form-requires"');
  });
  it('管理分類多了 07 設施，且一律建卡', () => {
    expect(MGMT_CATEGORIES.map((m) => m.code)).toEqual(['01', '02', '03', '04', '05', '06', '07']);
    expect(ALWAYS_CARD_MGMT_CODES).toContain('07');
    expect(ALWAYS_CARD_MGMT_CODES).not.toContain('03');
  });
});

describe('預設保固月數', () => {
  it('空白是沒填；0 到 120 的整數可用；其他丟白話錯誤', () => {
    expect(normalizeWarrantyMonths('')).toBeNull();
    expect(normalizeWarrantyMonths(null)).toBeNull();
    expect(normalizeWarrantyMonths(undefined)).toBeNull();
    expect(normalizeWarrantyMonths('0')).toBe(0);
    expect(normalizeWarrantyMonths(12)).toBe(12);
    expect(normalizeWarrantyMonths('120')).toBe(120);
    for (const bad of ['121', '-1', '1.5', 'abc']) expect(() => normalizeWarrantyMonths(bad)).toThrow('預設保固月數');
  });
  it('品類勾必填保固時，品號一定要填（0 也算有填）', () => {
    expect(partWarrantyError(true, null)).toBe(WARRANTY_REQUIRED_MESSAGE);
    expect(partWarrantyError(true, undefined)).toBe(WARRANTY_REQUIRED_MESSAGE);
    expect(partWarrantyError(true, 0)).toBeNull();
    expect(partWarrantyError(true, 24)).toBeNull();
    expect(partWarrantyError(false, null)).toBeNull();
    expect(partWarrantyError(undefined, null)).toBeNull();
  });
  it('資料庫觸發器訊息轉成白話，其他訊息不處理', () => {
    expect(warrantyDbMessage('WARRANTY_REQUIRED: 這個品類要求填寫保固月數，請先填「預設保固月數」')).toBe(WARRANTY_REQUIRED_MESSAGE);
    expect(warrantyDbMessage('別的錯誤')).toBeNull();
    expect(warrantyDbMessage(null)).toBeNull();
  });
  it('validatePartPayload 收保固月數與貼標說明，不再收分類與設備型號', () => {
    const out = validatePartPayload({ name: '螢幕', base_unit: '台', category_id: 'x', equipment_template_id: 'y', default_warranty_months: '12', label_position_note: '  貼背面  ' }) as any; // m8-ok：刻意送舊欄位，驗證會被丟掉
    expect(out.default_warranty_months).toBe(12);
    expect(out.label_position_note).toBe('貼背面');
    expect(out).not.toHaveProperty('category_id');
    expect(out).not.toHaveProperty('equipment_template_id');
    expect(() => validatePartPayload({ name: '螢幕', base_unit: '台', default_warranty_months: '999' })).toThrow('預設保固月數');
    expect(() => validatePartPayload({ name: '螢幕', base_unit: '台', label_position_note: 'a'.repeat(201) })).toThrow('200');
    // 沒帶就不送（編輯時不會清掉）
    expect(validatePartPayload({ name: '螢幕' }, { partial: true })).not.toHaveProperty('default_warranty_months');
    expect(validatePartPayload({ default_warranty_months: '' }, { partial: true })).toMatchObject({ default_warranty_months: null });
  });
  it('API 欄位清單換成保固月數與貼標說明，拿掉舊分類與設備型號', () => {
    const cols = partColumns(true).split(',');
    expect(cols).toEqual(expect.arrayContaining(['default_warranty_months', 'label_position_note', 'item_category_id']));
    expect(cols).not.toContain('category_id');
    expect(cols).not.toContain('equipment_template_id');
  });
});

describe('品號表單轉換', () => {
  it('空白表單不帶舊欄位，保固與貼標說明預設空字串', () => {
    const f = emptyPart() as any;
    expect(f.default_warranty_months).toBe('');
    expect(f.label_position_note).toBe('');
    expect(f).not.toHaveProperty('category_id');
    expect(f).not.toHaveProperty('equipment_template_id');
  });
  it('從資料列帶入、送出時轉成數字或 null', () => {
    const f = partFromRow({ name: 'EPSON L6490', base_unit: '台', default_warranty_months: 12, label_position_note: '貼機身右側' });
    expect(f.default_warranty_months).toBe('12');
    expect(f.label_position_note).toBe('貼機身右側');
    expect(partPayload(f, { canSeeNotes: true }).default_warranty_months).toBe(12);
    expect(partPayload({ ...f, default_warranty_months: '' }, { canSeeNotes: true }).default_warranty_months).toBeNull();
    expect(partPayload({ ...f, default_warranty_months: '0' }, { canSeeNotes: true }).default_warranty_months).toBe(0);
    expect(partPayload(f, { canSeeNotes: true })).not.toHaveProperty('equipment_template_id');
  });
  it('表單檢查：保固必填、範圍、貼標說明字數', () => {
    const f = { ...emptyPart(), name: 'A', base_unit: '個', item_category_id: 'c' };
    expect(validatePartForm(f, { creating: true }).default_warranty_months).toBeUndefined();
    expect(validatePartForm(f, { creating: true, requiresWarranty: true }).default_warranty_months).toBe(WARRANTY_REQUIRED_MESSAGE);
    expect(validatePartForm({ ...f, default_warranty_months: '0' }, { creating: true, requiresWarranty: true }).default_warranty_months).toBeUndefined();
    expect(validatePartForm({ ...f, default_warranty_months: '121' }, { creating: true }).default_warranty_months).toContain('0 到 120');
    expect(validatePartForm({ ...f, default_warranty_months: '1.5' }, { creating: true }).default_warranty_months).toContain('整數');
    expect(validatePartForm({ ...f, label_position_note: 'a'.repeat(201) }, { creating: true }).label_position_note).toContain('200');
    expect(validatePartForm({ ...f, label_position_note: 'a'.repeat(200) }, { creating: true }).label_position_note).toBeUndefined();
  });
});

describe('卡號顯示拆行', () => {
  it('新格式（品類 4 碼＋日期 8 碼＋流水 3 碼）拆成三行，舊格式與空值不拆', () => {
    expect(splitCode('MONI20261206001')).toEqual(['MONI', '20261206', '001']);
    expect(splitCode('SIGN20261207012')).toEqual(['SIGN', '20261207', '012']);
    expect(splitCode('IC0120261101001')).toEqual(['IC0120261101001']);
    expect(splitCode(null)).toEqual([]);
  });
});

describe('相容性改放品號、舊分類與型號範本退場（靜態）', () => {
  it('舊檔案已刪除', () => {
    for (const p of [
      'lib/workspace/general-affairs/templates.ts', 'lib/workspace/general-affairs/categories.ts', 'lib/workspace/general-affairs/asset-code-hint.ts',
      'lib/general-affairs/categories/access.ts', 'lib/general-affairs/categories/validation.ts',
      'app/api/general-affairs/categories/route.ts', 'app/api/general-affairs/equipment/templates/route.ts',
      'app/api/general-affairs/parts/target-compatibilities/route.ts', 'app/api/general-affairs/parts/[id]/compatibilities/route.ts',
      'components/general-affairs/equipment/EquipmentTemplatesClient.tsx', 'components/general-affairs/parts/PartCompatibilityManagementClient.tsx',
      'components/general-affairs/assets/AssetCategoryManagementClient.tsx',
    ]) expect(exists(p), p).toBe(false);
  });
  it('相容性只剩 PART，路由在 parts/:id/compat', () => {
    const s = read('lib/workspace/general-affairs/part-compat.ts');
    expect(s).toContain('p_target_type: "PART"');
    expect(s).not.toContain('EQUIPMENT_TEMPLATE');
    expect(s).not.toContain('FACILITY_TEMPLATE');
    const parts = read('lib/workspace/general-affairs/parts.ts');
    expect(parts).toMatch(/method === "GET" && id && action === "compat"/);
    expect(parts).toMatch(/method === "PUT" && id && action === "compat"/);
  });
  it('品號 API 不再讀舊分類與設備型號，保固必填回 422 WARRANTY_REQUIRED', () => {
    const s = read('lib/workspace/general-affairs/parts.ts');
    expect(s).not.toContain('ga_part_categories');
    expect(s).not.toContain('TEMPLATE_INVALID');
    expect(s).not.toContain('equipment_template_id');
    expect(s).toContain('WARRANTY_REQUIRED');
    expect(s).toContain('new GaError(422');
  });
  it('品號表單：拿掉設備型號下拉，加保固、貼標說明、範例圖、適用料件', () => {
    const s = read('vue-workspace/src/components/ga/PartForm.vue');
    expect(s).not.toContain('part-equipment-template');
    expect(s).not.toContain('templates/equipment');
    for (const id of ['part-warranty-months', 'part-label-note', 'part-compat-box', 'part-compat-save']) expect(s).toContain(`data-testid="${id}"`);
    expect(s).toContain('general-affairs/parts/${props.partId}/compat');
  });
  it('品類選擇器改讀品類（item-categories），不再讀舊分類 API', () => {
    const s = read('vue-workspace/src/components/ga/AssetCategoryPicker.vue');
    expect(s).toContain('general-affairs/item-categories');
    expect(s).not.toContain('general-affairs/categories');
  });
  it('三個退場頁已刪除', () => {
    for (const f of ['AssetCategories', 'AssetTemplates', 'PartCompatibilities']) {
      expect(fs.existsSync(path.join(process.cwd(), `vue-workspace/src/pages/ga/${f}.vue`))).toBe(false);
    }
  });
});
