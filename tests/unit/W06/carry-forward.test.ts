import { describe, expect, it } from 'vitest';
import { carryForwardMonthlyStatus, isOneTimeMonthlyStatus } from '@/lib/monthly-staff/carry-forward';

describe('每月初始化：從上月複製時的狀態（2026-12-11 兼職到職被一路抄下去的修正）', () => {
  it('兼職到職（區塊 5／6）帶到下個月變整月在職，並清掉抄來的「入職」原因', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: 'new_hire', calculated_block: 6, partial_month_reason: '入職' }))
      .toEqual({ monthly_status: 'full_month', partial_month_reason: null, partial_month_days: null, partial_month_notes: null });
    expect(carryForwardMonthlyStatus({ monthly_status: 'new_hire', calculated_block: 5 }).monthly_status).toBe('full_month');
  });

  it('調入、留停復職、升職也只算發生的那個月', () => {
    for (const s of ['transferred_in', 'leave_return', 'promoted']) {
      expect(carryForwardMonthlyStatus({ monthly_status: s, calculated_block: 1, partial_month_reason: '調入店', partial_month_days: 10 }))
        .toEqual({ monthly_status: 'full_month', partial_month_reason: null, partial_month_days: null, partial_month_notes: null });
    }
  });

  it('區塊 3（月中異動）維持原本行為：重設為整月在職', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: 'full_month', calculated_block: 3, partial_month_reason: '調出店', partial_month_days: 12 }))
      .toEqual({ monthly_status: 'full_month', partial_month_reason: null, partial_month_days: null, partial_month_notes: null });
  });

  it('持續性的狀態照舊帶過去：整月在職、雙店長、支援卡班、留停', () => {
    for (const s of ['full_month', 'dual_store_manager', 'support_rotation', 'leave_of_absence']) {
      const r = carryForwardMonthlyStatus({ monthly_status: s, calculated_block: 4, partial_month_reason: '店長-雙', partial_month_days: 15, partial_month_notes: 'x' });
      expect(r).toEqual({ monthly_status: s, partial_month_reason: '店長-雙', partial_month_days: 15, partial_month_notes: 'x' });
    }
  });

  it('上月沒有狀態時當整月在職', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: null }).monthly_status).toBe('full_month');
  });

  it('單次狀態清單', () => {
    expect(isOneTimeMonthlyStatus('new_hire')).toBe(true);
    expect(isOneTimeMonthlyStatus('full_month')).toBe(false);
    expect(isOneTimeMonthlyStatus(undefined)).toBe(false);
  });
});
