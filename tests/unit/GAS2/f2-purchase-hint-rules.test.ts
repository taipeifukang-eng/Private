import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EQUIPMENT_PURCHASE_HINT, NO_STOCK_REQUEST_HINT, PLACE_ORDER_NO_STOCK_HINT, needsEquipmentModeHint } from '../../../lib/workspace/general-affairs/purchase-order-rules';

// F2 轉採購提醒：純規則（哪些需求要提醒、提醒文字逐字）＋畫面接線靜態檢查。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const vue = (rel: string) => fs.readFileSync(path.join(ROOT, 'vue-workspace', 'src', rel), 'utf8').replace(/\r\n/g, '\n');

describe('F2 needsEquipmentModeHint', () => {
  it('設備、設施、其他採購一律提醒', () => {
    for (const t of ['EQUIPMENT', 'FACILITY', 'OTHER_PURCHASE']) expect(needsEquipmentModeHint({ resource_type: t }), t).toBe(true);
  });
  it('沒有標的類型（舊單）視同非料件，提醒', () => {
    expect(needsEquipmentModeHint({ resource_type: null })).toBe(true);
    expect(needsEquipmentModeHint({})).toBe(true);
  });
  it('料件：只有該料件有對應設備型號才提醒', () => {
    expect(needsEquipmentModeHint({ resource_type: 'PART', part_has_equipment_template: true })).toBe(true);
    expect(needsEquipmentModeHint({ resource_type: 'PART', part_has_equipment_template: false })).toBe(false);
    expect(needsEquipmentModeHint({ resource_type: 'PART' })).toBe(false);
  });
  it('一般耗材不提醒（不會建設備）', () => {
    expect(needsEquipmentModeHint({ resource_type: 'GENERAL_SUPPLY' })).toBe(false);
    expect(needsEquipmentModeHint({ resource_type: 'general_supply', part_has_equipment_template: true })).toBe(false);
  });
});

describe('F2 提醒文字', () => {
  it('評估轉採購的提醒逐字等於規格', () => {
    expect(NO_STOCK_REQUEST_HINT).toBe('如果買的是設備（例如印表機），產生採購單後請把品項的入庫方式改成『到貨直接建立設備』並選門市與型號，否則到貨後不會建立設備、QR 標籤和貼標待辦。');
  });
  it('採購單品項與下訂面板提醒同樣意思：提到到貨直接建立設備、門市與型號、QR 標籤和貼標待辦', () => {
    for (const t of [EQUIPMENT_PURCHASE_HINT, PLACE_ORDER_NO_STOCK_HINT]) {
      expect(t).toContain('到貨直接建立設備');
      expect(t).toContain('貼標待辦');
    }
    expect(EQUIPMENT_PURCHASE_HINT).toContain('QR 標籤');
    expect(EQUIPMENT_PURCHASE_HINT).toContain('門市與型號');
  });
});

describe('F2 畫面接線（靜態）', () => {
  it('採購評估：選進入採購且 needsEquipmentModeHint 才顯示 rv-equipment-hint', () => {
    const s = vue('components/ga/RequestPurchaseReview.vue');
    expect(s).toContain('data-testid="rv-equipment-hint"');
    expect(s).toContain('needsEquipmentModeHint');
    expect(s).toMatch(/isPurchase\.value && needsEquipmentModeHint/);
    expect(s).toContain('part_has_equipment_template');
  });
  it('採購單編輯：NO_STOCK 且連結需求單才顯示、不擋儲存（沒有把提醒接進 validate／disabled）', () => {
    const s = vue('pages/ga/PurchaseOrderEdit.vue');
    expect(s).toContain("'pe-equipment-hint-' + idx");
    expect(s).toMatch(/fulfil_mode === "NO_STOCK" && \(!!it\.request_id \|\| !!detail\.value\?\.source_request_id\)/);
    const fn = s.slice(s.indexOf('async function save()'), s.indexOf('async function reload()'));
    expect(fn).not.toContain('showEquipmentHint');
  });
  it('下訂面板：有 NO_STOCK 品項且連結需求單時提醒一行，不擋下訂', () => {
    const s = vue('components/ga/PoDetailDialog.vue');
    expect(s).toContain('data-testid="po-no-stock-hint"');
    expect(s).toMatch(/action\.value === "place_order" && po\.value\.items\.some\(\(i\) => i\.fulfil_mode === "NO_STOCK"\)/);
    const fn = s.slice(s.indexOf('async function submitAction()'), s.indexOf('async function submitAction()') + 1200);
    expect(fn).not.toContain('showNoStockHint');
  });
});
