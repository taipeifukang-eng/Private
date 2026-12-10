import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EQUIPMENT_PURCHASE_HINT, PLACE_ORDER_NO_STOCK_HINT } from '../../../lib/workspace/general-affairs/purchase-order-rules';

// F2 採購單提醒（整併第二批改文案：不再選型號，到貨驗收依品號自動建設備卡）：提醒文字逐字＋畫面接線靜態檢查。
// 評估轉採購的提醒（needsEquipmentModeHint／NO_STOCK_REQUEST_HINT）已隨需求單改版移除。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const vue = (rel: string) => fs.readFileSync(path.join(ROOT, 'vue-workspace', 'src', rel), 'utf8').replace(/\r\n/g, '\n');

describe('F2 提醒文字', () => {
  it('採購單品項與下訂面板提醒同樣意思：改成入總部庫存、設備卡、貼標待辦；不再提到型號或到貨直接建立設備', () => {
    expect(EQUIPMENT_PURCHASE_HINT).toBe('如果買的是設備，請把入庫方式改成「入總部庫存」，到貨驗收時才會依品號建立設備卡、QR 標籤和貼標待辦。');
    expect(PLACE_ORDER_NO_STOCK_HINT).toBe('有品項是「不入庫、不建設備」；如果買的是設備，請先改成「入總部庫存」，否則到貨後不會建立設備卡與貼標待辦。');
    for (const t of [EQUIPMENT_PURCHASE_HINT, PLACE_ORDER_NO_STOCK_HINT]) {
      expect(t).toContain('入總部庫存');
      expect(t).toContain('貼標待辦');
      expect(t).not.toContain('型號');
      expect(t).not.toContain('到貨直接建立設備');
    }
    expect(EQUIPMENT_PURCHASE_HINT).toContain('QR 標籤');
  });
});

describe('F2 畫面接線（靜態）', () => {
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
  it('採購單編輯與驗收視窗不再有設備型號選擇；配發視窗已移除', () => {
    expect(vue('pages/ga/PurchaseOrderEdit.vue')).not.toContain('equipment_template');
    expect(vue('components/ga/PoPicker.vue')).not.toContain('"template"');
    expect(fs.existsSync(path.join(ROOT, 'vue-workspace', 'src', 'components', 'ga', 'PoDispatchDialog.vue'))).toBe(false);
    const d = vue('components/ga/PoDetailDialog.vue');
    expect(d).not.toContain('PoDispatchDialog');
    expect(d).not.toContain('act-dispatch');
  });
});
