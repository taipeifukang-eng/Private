import { describe, expect, it } from 'vitest';
import { carryForwardMonthlyStatus, crossStoreCarryStores, isOneTimeMonthlyStatus } from '@/lib/monthly-staff/carry-forward';

const CLEAN = { monthly_status: 'full_month', partial_month_reason: null, partial_month_days: null, partial_month_notes: null };

describe('每月初始化：從上月複製時的狀態（對齊 SQL workspace_roster_init_month）', () => {
  it('兼職到職（區塊 5／6）帶到下個月變整月在職，並清掉抄來的「入職」原因', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: 'new_hire', calculated_block: 6, partial_month_reason: '入職' })).toEqual(CLEAN);
    expect(carryForwardMonthlyStatus({ monthly_status: 'new_hire', calculated_block: 5 }).monthly_status).toBe('full_month');
  });

  it('調入、留停復職、升職也只算發生的那個月', () => {
    for (const s of ['transferred_in', 'leave_return', 'promoted']) {
      expect(carryForwardMonthlyStatus({ monthly_status: s, calculated_block: 1, partial_month_reason: '調入店', partial_month_days: 10 })).toEqual(CLEAN);
    }
  });

  it('區塊 3（月中異動）重設為整月在職並清空', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: 'full_month', calculated_block: 3, partial_month_reason: '調出店', partial_month_days: 12 })).toEqual(CLEAN);
  });

  it('其餘狀態（支援卡班、留停、離職、調出、跨店支援）一律改回整月並清原因、天數、說明', () => {
    for (const s of ['support_rotation', 'leave_of_absence', 'resigned', 'transferred_out', 'cross_store_support', 'full_month']) {
      expect(carryForwardMonthlyStatus({ monthly_status: s, calculated_block: 4, partial_month_reason: '離職', partial_month_days: 15, partial_month_notes: 'x' }), s).toEqual(CLEAN);
    }
  });

  it('跨店支援（狀態與原因「跨店支援」）不沿用：沿用成整月在職並清掉原因', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: 'cross_store_support', partial_month_reason: '跨店支援', partial_month_days: 12, partial_month_notes: '支援 0019 華興 12 天' })).toEqual(CLEAN);
  });

  it('擔任雙店長連同原因沿用（天數與說明不沿用）', () => {
    for (const reason of ['店長-雙', '代理店長-雙']) {
      expect(carryForwardMonthlyStatus({ monthly_status: 'dual_store_manager', calculated_block: 3, partial_month_reason: reason, partial_month_days: 15, partial_month_notes: '02/10擔任雙店長' }))
        .toEqual({ monthly_status: 'dual_store_manager', partial_month_reason: reason, partial_month_days: null, partial_month_notes: null });
    }
  });

  it('擔任雙店長上月沒有原因時，依是否代理店長補', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: 'dual_store_manager' }).partial_month_reason).toBe('店長-雙');
    expect(carryForwardMonthlyStatus({ monthly_status: 'dual_store_manager', is_acting_manager: true }).partial_month_reason).toBe('代理店長-雙');
    expect(carryForwardMonthlyStatus({ monthly_status: 'dual_store_manager', partial_month_reason: '  ', is_acting_manager: false }).partial_month_reason).toBe('店長-雙');
  });

  it('上月沒有狀態時當整月在職', () => {
    expect(carryForwardMonthlyStatus({ monthly_status: null })).toEqual(CLEAN);
  });

  it('單次狀態清單', () => {
    expect(isOneTimeMonthlyStatus('new_hire')).toBe(true);
    expect(isOneTimeMonthlyStatus('full_month')).toBe(false);
    expect(isOneTimeMonthlyStatus(undefined)).toBe(false);
  });
});

describe('X2：跨店支援初始化沿用只回主店', () => {
  it('天數較多的店是主店，支援店不列', () => {
    expect(crossStoreCarryStores([{ store_id: 'A', work_days: 20 }, { store_id: 'B', work_days: 11 }])).toEqual({ keepStoreIds: ['A'], needsHqReview: false });
    expect(crossStoreCarryStores([{ store_id: 'A', work_days: '9' }, { store_id: 'B', work_days: '22' }]).keepStoreIds).toEqual(['B']);
  });
  it('天數相同兩店都保留並提醒總部確認', () => {
    expect(crossStoreCarryStores([{ store_id: 'A', work_days: 15 }, { store_id: 'B', work_days: 15 }])).toEqual({ keepStoreIds: ['A', 'B'], needsHqReview: true });
  });
  it('只有一列照常保留，沒有列回空', () => {
    expect(crossStoreCarryStores([{ store_id: 'A', work_days: 5 }])).toEqual({ keepStoreIds: ['A'], needsHqReview: false });
    expect(crossStoreCarryStores([])).toEqual({ keepStoreIds: [], needsHqReview: false });
  });
});
