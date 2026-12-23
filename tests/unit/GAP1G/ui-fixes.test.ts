import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buyerBlankLabel, selectableCompanies, type BuyerCompany } from '../../../lib/workspace/general-affairs/buyer-company-rules';
import { showReadOnlyNotice } from '../../../vue-workspace/src/lib/ga-work-orders';

// 手冊拍攝發現的 4 個畫面問題：採購單門市空括號、店長唯讀橫幅、待收貨手機版排版與底部留白、買受人下拉空白。
const root = path.resolve(__dirname, '..', '..', '..');
const src = (p: string) => fs.readFileSync(path.join(root, 'vue-workspace/src', p), 'utf8').replace(/\r/g, '');
const co = (o: Partial<BuyerCompany>): BuyerCompany => ({ id: 'x', name: '甲公司', tax_id: '12345678', is_default: false, is_active: true, ...o });

describe('1 門市選擇器：代碼空白不顯示空括號', () => {
  const picker = src('components/ga/PoPicker.vue');
  it('門市文字只在有 store_code 時才加括號', () => {
    expect(picker).toContain('it.store_code ? "（" + it.store_code + "）" : ""');
    expect(picker).not.toContain('（${it.store_code}）');
  });
});

describe('2 工單唯讀橫幅：只給能看全部的總務端', () => {
  it('店長（只看自己門市）不顯示；只有查看權限的總務端仍顯示原因', () => {
    expect(showReadOnlyNotice(false, true, '您沒有修改工單的權限')).toBe(false);
    expect(showReadOnlyNotice(true, true, '您只有查看工單的權限，不能修改')).toBe(true);
    expect(showReadOnlyNotice(true, false, null)).toBe(false);
    expect(showReadOnlyNotice(true, true, null)).toBe(false);
  });
  it('工單明細用這個判斷', () => {
    expect(src('components/ga/WorkOrderDetail.vue')).toContain('showReadOnlyNotice(gaSide, ab.read_only, ab.read_only_reason)');
  });
});

describe('3 待收貨手機版排版', () => {
  const page = src('pages/ga/PoReceiveList.vue');
  it('標題拆成單號、送達對象（最多 2 行）、到貨日；對象不再被拆行', () => {
    expect(page).toContain('class="muted pr-dest"');
    expect(page).toContain('-webkit-line-clamp: 2');
    expect(page).toContain('.pr-arrived { white-space: nowrap; }');
  });
  it('有底部確認列時清單加 padding 與 safe-area，確認列貼著 safe-area', () => {
    expect(page).toContain('.pr-list.has-bar { padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px)); }');
    expect(page).toContain('bottom: env(safe-area-inset-bottom, 0px)');
  });
});

describe('4 買受人下拉：沒有預設公司仍列出可選公司', () => {
  const rows = [co({ id: 'a', name: 'A 公司' }), co({ id: 'b', name: 'B 公司', is_active: false })];
  it('第一個空值選項依有無預設公司給白話提示', () => {
    expect(buyerBlankLabel([co({ is_default: true, name: '預設公司' })])).toBe('（沿用預設公司：預設公司）');
    expect(buyerBlankLabel(rows)).toBe('（未指定，沿用請款設定的抬頭）');
    expect(buyerBlankLabel([])).toBe('（沿用請款設定的抬頭）');
  });
  it('沒有預設公司時啟用中的公司都在選項裡，已選的停用公司也保留', () => {
    expect(selectableCompanies(rows).map((r) => r.id)).toEqual(['a']);
    expect(selectableCompanies(rows, 'b').map((r) => r.id)).toEqual(['a', 'b']);
  });
  it('工單請款的新建與編輯下拉都有空值選項', () => {
    const pay = src('components/ga/WorkOrderPaymentEdit.vue');
    expect(pay).toContain('data-testid="wp-buyer-blank"');
    expect(pay).toContain('data-testid="wp-edit-buyer" @change="dirty"><option value="">{{ buyerBlankLabel(companies) }}</option>');
    expect(src('components/ga/PayeeBuyerFields.vue')).toContain('buyerBlankLabel(companies)');
  });
});

describe('5 回報異常表單與底部確認列；沒有工單權限不讀工單', () => {
  it('表單展開時底部列與留白一起收起，重載後該列不見要清掉表單狀態', () => {
    const page = src('pages/ga/PoReceiveList.vue');
    expect(page).toContain('confirmable.value.length > 0 && !reportFor.value');
    expect(page).toContain('<div v-if="showBar" class="pr-bar"');
    expect(page).toContain("'has-bar': showBar");
    expect(page).toContain('watch(rows,');
  });
  it('工單摘要只在有工單權限時發請求，仍會通知上層載入完成', () => {
    const wos = src('components/ga/WorkOrderSummary.vue');
    expect(wos).toMatch(/if \(canOpen\.value\) \{\s*try \{ data\.value = \(await api/);
    expect(wos).toMatch(/\}\s*await nextTick\(\);\s*emit\("loaded"\)/);
  });
});
