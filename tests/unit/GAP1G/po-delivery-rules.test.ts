import { describe, expect, it } from 'vitest';
import {
  CARD_PENDING_MESSAGE, PENDING_CARD_ALLOWED, PENDING_CARD_GUARDS, canConfirmDelivery, deliveryBlockReason, deliveryStatusLabel, nextDeliveryStatus, pendingCardAllows,
  remainingText, validateConfirmPayload, validateListFilters, validateProxyPayload, validateReceivePreviewPayload, validateReceiversPayload, validateReleasePayload, validateReportPayload,
  type DeliveryFacts, type DeliveryRow,
} from '@/lib/workspace/general-affairs/po-delivery-rules';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const facts = (over: Partial<DeliveryFacts> = {}): DeliveryFacts => ({ status: 'PENDING', today: '2027-03-05', dueOn: '2027-03-08', ...over });

describe('GAP1G 確認人身分', () => {
  it('門市：只有名單內店長（含代理店長，同為 store_manager）；督導與區經理不行', () => {
    expect(canConfirmDelivery({ destType: 'STORE', storeRoleTypes: ['store_manager'] })).toBe(true);
    expect(canConfirmDelivery({ destType: 'STORE', storeRoleTypes: ['supervisor'] })).toBe(false);
    expect(canConfirmDelivery({ destType: 'STORE', storeRoleTypes: ['area_manager'] })).toBe(false);
    expect(canConfirmDelivery({ destType: 'STORE', storeRoleTypes: ['supervisor', 'store_manager'] })).toBe(true);
    expect(canConfirmDelivery({ destType: 'STORE', storeRoleTypes: [] })).toBe(false);
    expect(canConfirmDelivery({ destType: 'STORE', isUnitManager: true })).toBe(false);
  });
  it('部門：主管（含副主管、代理主管）或收貨人；其他人不行；都沒有就走總務代確認', () => {
    expect(canConfirmDelivery({ destType: 'DEPARTMENT', isUnitManager: true })).toBe(true);
    expect(canConfirmDelivery({ destType: 'DEPARTMENT', isUnitReceiver: true })).toBe(true);
    expect(canConfirmDelivery({ destType: 'DEPARTMENT' })).toBe(false);
    expect(canConfirmDelivery({ destType: 'DEPARTMENT', storeRoleTypes: ['store_manager'] })).toBe(false);
  });
});

describe('GAP1G 狀態機', () => {
  it('待確認：可確認、可回報異常；超過到期日（第 5 個工作天結束後）才可代確認', () => {
    expect(nextDeliveryStatus(facts(), 'confirm')).toBe('CONFIRMED');
    expect(nextDeliveryStatus(facts(), 'report')).toBe('REPORTED');
    expect(nextDeliveryStatus(facts(), 'proxy')).toBeNull();
    expect(nextDeliveryStatus(facts({ today: '2027-03-08' }), 'proxy')).toBeNull(); // 到期日當天不可
    expect(nextDeliveryStatus(facts({ today: '2027-03-09' }), 'proxy')).toBe('PROXY_CONFIRMED');
  });
  it('異常保留：暫停倒數，不可確認、不可代確認（即使已過期）；放行回待確認；退貨維持異常', () => {
    const rep = facts({ status: 'REPORTED', today: '2027-04-01' });
    expect(nextDeliveryStatus(rep, 'confirm')).toBeNull();
    expect(nextDeliveryStatus(rep, 'proxy')).toBeNull();
    expect(nextDeliveryStatus(rep, 'release')).toBe('PENDING');
    expect(nextDeliveryStatus(rep, 'return')).toBe('REPORTED');
    expect(deliveryBlockReason(rep, 'proxy')).toContain('異常');
    expect(deliveryBlockReason(rep, 'confirm')).toContain('回報異常');
  });
  it('已處理完（確認、代確認）不能再動；退貨處理中不能再放行', () => {
    for (const status of ['CONFIRMED', 'PROXY_CONFIRMED'] as const) for (const a of ['confirm', 'report', 'proxy', 'release', 'return'] as const) expect(nextDeliveryStatus(facts({ status, today: '2027-04-01' }), a)).toBeNull();
    expect(nextDeliveryStatus(facts({ status: 'REPORTED', releaseAction: 'RETURN' }), 'release')).toBeNull();
  });
  it('閉店門市：店長不能確認或回報，只有總務代確認', () => {
    expect(nextDeliveryStatus(facts({ storeClosed: true }), 'confirm')).toBeNull();
    expect(nextDeliveryStatus(facts({ storeClosed: true }), 'report')).toBeNull();
    expect(nextDeliveryStatus(facts({ storeClosed: true, today: '2027-03-10' }), 'proxy')).toBe('PROXY_CONFIRMED');
    expect(deliveryBlockReason(facts({ storeClosed: true }), 'confirm')).toContain('閉店');
  });
  it('未超過期限代確認的說明含到期日', () => {
    expect(deliveryBlockReason(facts(), 'proxy')).toContain('2027-03-08');
  });
});

describe('GAP1G 待確認卡守衛清單', () => {
  it('七個被擋的動作各對應一張資料表；只有列印貼標籤放行', () => {
    expect(PENDING_CARD_GUARDS.map((g) => g.table)).toEqual([
      'ga_asset_transfers', 'ga_equipment_scrap_orders', 'ga_stocktake_items', 'ga_card_issue_items', 'ga_handover_items', 'ga_custody_handover_items', 'ga_custody_holding_items',
    ]);
    expect(PENDING_CARD_GUARDS.map((g) => g.action)).toEqual(['transfer', 'scrap', 'stocktake', 'card_issue', 'handover', 'custody_handover', 'custody_holding']);
    expect(PENDING_CARD_ALLOWED).toEqual(['print_label']);
    expect(pendingCardAllows('print_label')).toBe(true);
    for (const g of PENDING_CARD_GUARDS) expect(pendingCardAllows(g.action), g.action).toBe(false);
    expect(CARD_PENDING_MESSAGE).toContain('確認收貨');
  });
});

describe('GAP1G 輸入驗證', () => {
  it('確認：ids 必填、最多 100、去重；備註最多 200 字；不明欄位擋下', () => {
    expect(validateConfirmPayload({ ids: [U1, U1, U2], note: ' 好 ' })).toEqual({ ids: [U1, U2], note: '好' });
    expect(() => validateConfirmPayload({ ids: [] })).toThrow('請至少勾選');
    expect(() => validateConfirmPayload({ ids: ['x'] })).toThrow('格式錯誤');
    expect(() => validateConfirmPayload({ ids: Array.from({ length: 101 }, (_, i) => `${U1.slice(0, -3)}${String(i).padStart(3, '0')}`) })).toThrow('最多');
    expect(() => validateConfirmPayload({ ids: [U1], note: 'x'.repeat(201) })).toThrow('200');
    expect(() => validateConfirmPayload({ ids: [U1], extra: 1 })).toThrow('不支援的欄位');
    expect(() => validateConfirmPayload(null)).toThrow();
  });
  it('回報異常：說明必填、最多 500 字', () => {
    expect(validateReportPayload({ text: ' 少 1 台 ' })).toEqual({ text: '少 1 台' });
    expect(() => validateReportPayload({ text: '   ' })).toThrow('必須填寫說明');
    expect(() => validateReportPayload({ text: 'x'.repeat(501) })).toThrow('500');
  });
  it('代確認：原因必填；放行與退貨：退貨要說明、動作只收 RELEASE／RETURN', () => {
    expect(validateProxyPayload({ ids: [U1], reason: '電話確認' })).toEqual({ ids: [U1], reason: '電話確認' });
    expect(() => validateProxyPayload({ ids: [U1], reason: '' })).toThrow('必須填寫原因');
    expect(validateReleasePayload({ action: 'release' })).toEqual({ action: 'RELEASE', note: null });
    expect(validateReleasePayload({ action: 'RETURN', note: '退貨' })).toEqual({ action: 'RETURN', note: '退貨' });
    expect(() => validateReleasePayload({ action: 'RETURN' })).toThrow('退貨必須');
    expect(() => validateReleasePayload({ action: 'x' })).toThrow('放行或退貨');
  });
  it('到貨預覽與收貨人：格式、數量、人數上限', () => {
    expect(validateReceivePreviewPayload({ po_id: U1, received_date: '2027-03-01', lines: [{ po_item_id: U2, delivered_qty: '2', accepted_qty: '1' }] }).lines[0]).toEqual({ po_item_id: U2, delivered_qty: '2', accepted_qty: '1' });
    expect(() => validateReceivePreviewPayload({ po_id: 'x', lines: [] })).toThrow('採購單');
    expect(() => validateReceivePreviewPayload({ po_id: U1, received_date: '3/1', lines: [] })).toThrow('日期');
    expect(() => validateReceivePreviewPayload({ po_id: U1, lines: [{ po_item_id: U2, delivered_qty: 'abc' }] })).toThrow('數字');
    expect(validateReceiversPayload({ user_ids: [U1, U1] })).toEqual({ user_ids: [U1] });
    expect(() => validateReceiversPayload({ user_ids: Array.from({ length: 11 }, (_, i) => `${U1.slice(0, -2)}${String(i).padStart(2, '0')}`) })).toThrow('最多指定 10');
    expect(() => validateReceiversPayload({ user_ids: ['x'] })).toThrow();
  });
  it('清單篩選：預設待處理；只收 OPEN／DONE／ALL', () => {
    expect(validateListFilters(new URLSearchParams())).toEqual({ status: 'OPEN', q: null, store_id: null });
    expect(validateListFilters(new URLSearchParams('status=done&q=PO-1'))).toEqual({ status: 'DONE', q: 'PO-1', store_id: null });
    expect(() => validateListFilters(new URLSearchParams('status=zzz'))).toThrow();
    expect(() => validateListFilters(new URLSearchParams('storeId=bad'))).toThrow();
  });
});

describe('GAP1G 顯示文字', () => {
  const row = (over: Partial<DeliveryRow>): any => ({ status: 'PENDING', remaining_days: 3, proxy_due: false, release_action: null, ...over });
  it('狀態標籤', () => {
    expect(deliveryStatusLabel('PENDING')).toBe('待門市確認');
    expect(deliveryStatusLabel('CONFIRMED')).toBe('已確認收貨');
    expect(deliveryStatusLabel('PROXY_CONFIRMED')).toBe('總務代確認');
    expect(deliveryStatusLabel('REPORTED')).toBe('異常保留');
    expect(deliveryStatusLabel('REPORTED', 'RETURN')).toBe('異常（退貨處理）');
  });
  it('店長清單的剩餘工作天文字', () => {
    expect(remainingText(row({}))).toBe('剩 3 個工作天');
    expect(remainingText(row({ remaining_days: 0 }))).toBe('今天是最後一天');
    expect(remainingText(row({ proxy_due: true, remaining_days: 0 }))).toContain('總務可代確認');
    expect(remainingText(row({ status: 'REPORTED' }))).toContain('暫停');
    expect(remainingText(row({ status: 'REPORTED', release_action: 'RETURN' }))).toBe('退貨處理中');
    expect(remainingText(row({ status: 'CONFIRMED' }))).toBe('');
  });
});

import { CARD_PENDING_LABEL, isCardPendingConfirm } from '@/lib/workspace/general-affairs/po-delivery-rules';
describe('GAP1G 待門市確認標示與退貨例外', () => {
  it('待確認與異常保留算待確認；退貨處理後不算（卡可轉回倉庫或報廢）；已確認與沒有確認單的舊卡不算', () => {
    expect(isCardPendingConfirm({ status: 'PENDING', release_action: null })).toBe(true);
    expect(isCardPendingConfirm({ status: 'PENDING', release_action: 'RELEASE' })).toBe(true);
    expect(isCardPendingConfirm({ status: 'REPORTED', release_action: null })).toBe(true);
    expect(isCardPendingConfirm({ status: 'REPORTED', release_action: 'RETURN' })).toBe(false);
    expect(isCardPendingConfirm({ status: 'CONFIRMED' })).toBe(false);
    expect(isCardPendingConfirm({ status: 'PROXY_CONFIRMED' })).toBe(false);
    expect(isCardPendingConfirm(null)).toBe(false);
    expect(CARD_PENDING_LABEL).toBe('待門市確認');
  });
});
