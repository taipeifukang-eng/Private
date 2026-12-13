import { describe, expect, it } from 'vitest';
import {
  PARTIAL_MONTH_REASON_OPTIONS,
  REASON_STATUS_MAP,
  checkEventDate,
  checkReasonStatus,
  eventDatePrefix,
  expectedStatusForReason,
  isFullMonthByDays,
  reasonEventDay,
  reasonRequiresEventDate,
  reasonStatusMismatches,
  suggestReasonForStatus,
  suggestStatusForReason,
  notesPlaceholderForReason,
  CROSS_STORE_NOTES_PLACEHOLDER,
  withEventDatePrefix,
  type ReasonStatusRow,
} from '@/lib/monthly-staff/reason-status';
import { MONTHLY_STATUS_OPTIONS } from '@/types/workflow';

const YM = '2026-10'; // 31 天
const ALL_STATUSES = MONTHLY_STATUS_OPTIONS.map((o) => o.value as string);
const REASONS = Object.keys(REASON_STATUS_MAP);

const ft = (o: Partial<ReasonStatusRow>): ReasonStatusRow => ({ year_month: YM, employment_type: 'full_time', total_days_in_month: 31, work_days: 10, ...o });
const pt = (o: Partial<ReasonStatusRow>): ReasonStatusRow => ({ year_month: YM, employment_type: 'part_time', ...o });

describe('對照表', () => {
  it('九個原因對應的狀態（含跨店支援）', () => {
    expect(REASON_STATUS_MAP).toEqual({
      入職: 'new_hire', 復職: 'leave_return', 調入店: 'transferred_in', 調出店: 'transferred_out', 離職: 'resigned', 留職停薪: 'leave_of_absence',
      '店長-雙': 'dual_store_manager', '代理店長-雙': 'dual_store_manager', 跨店支援: 'cross_store_support',
    });
    expect(PARTIAL_MONTH_REASON_OPTIONS).toHaveLength(9);
    expect(PARTIAL_MONTH_REASON_OPTIONS[8]).toBe('跨店支援');
  });
  it('不在表內的原因（含系統內部原因、空白）不檢查', () => {
    for (const r of ['跨月更正保留', '其他', '', '  ', null, undefined]) {
      expect(expectedStatusForReason(r)).toBeNull();
      expect(suggestStatusForReason(r)).toBeNull();
      expect(checkReasonStatus(ft({ monthly_status: 'resigned', partial_month_reason: r })).ok).toBe(true);
    }
  });
  it('選原因自動帶出狀態', () => {
    expect(suggestStatusForReason('調出店')).toBe('transferred_out');
    expect(suggestStatusForReason(' 店長-雙 ')).toBe('dual_store_manager');
  });
  it('型別選項含跨店支援', () => {
    expect(MONTHLY_STATUS_OPTIONS.find((o) => o.value === 'cross_store_support')?.label).toBe('跨店支援');
  });
});

describe('正職：原因 × 狀態 × 滿月矩陣', () => {
  for (const reason of REASONS) {
    const expected = REASON_STATUS_MAP[reason];
    for (const status of ALL_STATUSES) {
      it(`不滿月：${reason} × ${status} → ${status === expected ? '通過' : '擋下'}`, () => {
        const r = checkReasonStatus(ft({ partial_month_reason: reason, monthly_status: status, work_days: 20 }));
        expect(r.ok).toBe(status === expected);
        expect(r.expected).toBe(expected);
        if (!r.ok) expect(r.message).toContain(`原因「${reason}」應搭配狀態`);
      });
      // C1：跨店支援不適用「滿月可整月在職」例外，其他原因維持例外
      const fullOk = status === expected || (status === 'full_month' && reason !== '跨店支援');
      it(`滿月：${reason} × ${status} → ${fullOk ? '通過' : '擋下'}`, () => {
        expect(checkReasonStatus(ft({ partial_month_reason: reason, monthly_status: status, work_days: 31 })).ok).toBe(fullOk);
      });
    }
  }
  it('天數剛好差一天算不滿月，多填也算滿月', () => {
    expect(checkReasonStatus(ft({ partial_month_reason: '調入店', monthly_status: 'full_month', work_days: 30 })).ok).toBe(false);
    expect(checkReasonStatus(ft({ partial_month_reason: '調入店', monthly_status: 'full_month', work_days: '31' })).ok).toBe(true);
    expect(checkReasonStatus(ft({ partial_month_reason: '調入店', monthly_status: 'full_month', work_days: 32 })).ok).toBe(true);
  });
  it('不符訊息寫明原因、應搭配狀態與目前狀態（中文）', () => {
    expect(checkReasonStatus(ft({ partial_month_reason: '調入店', monthly_status: 'full_month', work_days: 10 })).message).toBe('原因「調入店」應搭配狀態「調入」（目前是「整月在職」）');
    expect(checkReasonStatus(ft({ partial_month_reason: '店長-雙', monthly_status: 'new_hire', work_days: 10 })).message).toContain('擔任雙店長');
  });
});

describe('狀態不是整月、原因空白：允許', () => {
  for (const status of ALL_STATUSES)
    it(`${status} 無原因`, () => {
      expect(checkReasonStatus(ft({ monthly_status: status, partial_month_reason: null, work_days: 5 })).ok).toBe(true);
      expect(checkReasonStatus(pt({ monthly_status: status, partial_month_reason: '' })).ok).toBe(true);
    });
});

describe('兼職與手動新增：用異動日期判斷是否滿月（X8）', () => {
  const day = (d: string) => `${YM}-${d}`;
  it('起點類原因（入職、復職、調入店、雙店長）：1 號算整月，其他日不整月', () => {
    for (const reason of ['入職', '復職', '調入店', '店長-雙', '代理店長-雙']) {
      expect(checkReasonStatus(pt({ partial_month_reason: reason, partial_month_event_date: day('01'), monthly_status: 'full_month' })).ok, `${reason} 1號`).toBe(true);
      expect(checkReasonStatus(pt({ partial_month_reason: reason, partial_month_event_date: day('02'), monthly_status: 'full_month' })).ok, `${reason} 2號`).toBe(false);
      expect(checkReasonStatus(pt({ partial_month_reason: reason, partial_month_event_date: day('15'), monthly_status: REASON_STATUS_MAP[reason] })).ok).toBe(true);
    }
  });
  it('終點類原因（調出店、離職）：月底最後一天算整月，其他日不整月', () => {
    for (const reason of ['調出店', '離職']) {
      expect(checkReasonStatus(pt({ partial_month_reason: reason, partial_month_event_date: day('31'), monthly_status: 'full_month' })).ok).toBe(true);
      expect(checkReasonStatus(pt({ partial_month_reason: reason, partial_month_event_date: day('30'), monthly_status: 'full_month' })).ok).toBe(false);
      expect(checkReasonStatus(pt({ partial_month_reason: reason, partial_month_event_date: day('01'), monthly_status: 'full_month' })).ok).toBe(false);
    }
  });
  it('2 月月底是 28 號（閏年 29 號）', () => {
    expect(checkReasonStatus(pt({ year_month: '2027-02', partial_month_reason: '離職', partial_month_event_date: '2027-02-28', monthly_status: 'full_month' })).ok).toBe(true);
    expect(checkReasonStatus(pt({ year_month: '2028-02', partial_month_reason: '離職', partial_month_event_date: '2028-02-28', monthly_status: 'full_month' })).ok).toBe(false);
    expect(checkReasonStatus(pt({ year_month: '2028-02', partial_month_reason: '離職', partial_month_event_date: '2028-02-29', monthly_status: 'full_month' })).ok).toBe(true);
  });
  it('留職停薪永遠不算整月', () => {
    expect(isFullMonthByDays(pt({ partial_month_reason: '留職停薪', partial_month_event_date: day('01') }))).toBe(false);
    expect(checkReasonStatus(pt({ partial_month_reason: '留職停薪', partial_month_event_date: day('01'), monthly_status: 'full_month' })).ok).toBe(false);
    expect(checkReasonStatus(pt({ partial_month_reason: '留職停薪', partial_month_event_date: day('01'), monthly_status: 'leave_of_absence' })).ok).toBe(true);
  });
  it('沒有異動日期也沒有線索：無法判斷，整月在職或對應狀態放行，其他仍擋', () => {
    expect(isFullMonthByDays(pt({ partial_month_reason: '調入店' }))).toBe('unknown');
    expect(checkReasonStatus(pt({ partial_month_reason: '調入店', monthly_status: 'full_month' })).ok).toBe(true);
    expect(checkReasonStatus(pt({ partial_month_reason: '調入店', monthly_status: 'transferred_in' })).ok).toBe(true);
    expect(checkReasonStatus(pt({ partial_month_reason: '調入店', monthly_status: 'new_hire' })).ok).toBe(false);
    expect(checkReasonStatus(pt({ partial_month_reason: '調入店', monthly_status: 'resigned' })).ok).toBe(false);
  });
  it('異動日期不在本月視為無法判斷', () => {
    expect(isFullMonthByDays(pt({ partial_month_reason: '調入店', partial_month_event_date: '2026-09-01' }))).toBe('unknown');
    expect(isFullMonthByDays(pt({ partial_month_reason: '調入店', partial_month_event_date: '2026-10-45' }))).toBe('unknown');
  });
  it('正職有天數時以天數為準，不看異動日期', () => {
    expect(checkReasonStatus(ft({ partial_month_reason: '調入店', partial_month_event_date: day('01'), monthly_status: 'full_month', work_days: 10 })).ok).toBe(false);
    expect(checkReasonStatus(ft({ partial_month_reason: '調入店', partial_month_event_date: day('20'), monthly_status: 'full_month', work_days: 31 })).ok).toBe(true);
  });
  it('正職沒有天數（例如雙職務督導）時退而用異動日期', () => {
    expect(isFullMonthByDays(ft({ work_days: null, partial_month_reason: '調入店', partial_month_event_date: day('01') }))).toBe(true);
    expect(isFullMonthByDays(ft({ work_days: null, partial_month_reason: '調入店' }))).toBe('unknown');
  });
});

describe('事件日解析', () => {
  it('異動日期欄優先，其次說明開頭 MM/DD（月份須相同），入職再用到職日', () => {
    expect(reasonEventDay(pt({ partial_month_event_date: '2026-10-07', partial_month_notes: '10/09到職' }))).toBe('2026-10-07');
    expect(reasonEventDay(pt({ partial_month_notes: '10/09到職' }))).toBe('2026-10-09');
    expect(reasonEventDay(pt({ partial_month_notes: '09/09到職' }))).toBeNull();
    expect(reasonEventDay(pt({ partial_month_notes: '備註 10/09' }))).toBeNull();
    expect(reasonEventDay(pt({ partial_month_reason: '入職', start_date: '2026-10-12' }))).toBe('2026-10-12');
    expect(reasonEventDay(pt({ partial_month_reason: '調入店', start_date: '2026-10-12' }))).toBeNull();
    expect(reasonEventDay(pt({ partial_month_reason: '入職', start_date: '2026-03-12' }))).toBeNull();
  });
  it('說明開頭的 MM/DD 可用來判斷滿月', () => {
    expect(checkReasonStatus(pt({ partial_month_reason: '調入店', partial_month_notes: '10/01調入', monthly_status: 'full_month' })).ok).toBe(true);
    expect(checkReasonStatus(pt({ partial_month_reason: '調入店', partial_month_notes: '10/08調入', monthly_status: 'full_month' })).ok).toBe(false);
  });
});

describe('X8 異動日期必填與說明開頭 MM/DD', () => {
  it('選了表內原因就必填，且須在本月內', () => {
    expect(reasonRequiresEventDate('離職')).toBe(true);
    expect(reasonRequiresEventDate('跨月更正保留')).toBe(false);
    expect(reasonRequiresEventDate('跨店支援')).toBe(false); // C2：跨店支援例外
    expect(reasonRequiresEventDate('')).toBe(false);
    expect(checkEventDate(pt({ partial_month_reason: '離職' })).ok).toBe(false);
    expect(checkEventDate(pt({ partial_month_reason: '離職' })).message).toContain('異動日期');
    expect(checkEventDate(pt({ partial_month_reason: '離職', partial_month_event_date: '2026-09-30' })).ok).toBe(false);
    expect(checkEventDate(pt({ partial_month_reason: '離職', partial_month_event_date: '2026-10-31' })).ok).toBe(true);
    expect(checkEventDate(pt({ partial_month_reason: '', })).ok).toBe(true);
    expect(checkEventDate(pt({ partial_month_reason: '其他' })).ok).toBe(true);
  });
  it('自動寫進說明開頭', () => {
    expect(eventDatePrefix('2026-10-07')).toBe('10/07');
    expect(eventDatePrefix('壞')).toBe('');
    expect(withEventDatePrefix('', '2026-10-07')).toBe('10/07');
    expect(withEventDatePrefix('到職', '2026-10-07')).toBe('10/07 到職');
    expect(withEventDatePrefix('10/01到職', '2026-10-07')).toBe('10/07 到職');
    expect(withEventDatePrefix('  離職交接 ', '2026-10-31')).toBe('10/31 離職交接');
    expect(withEventDatePrefix('原說明', null)).toBe('原說明');
  });
});

describe('非整月原因「跨店支援」（2026-12-13 C1～C3）', () => {
  it('C1 原因與狀態對應：選了跨店支援，狀態一律必須是跨店支援，不論天數（正職、兼職、有無異動日期）', () => {
    expect(expectedStatusForReason('跨店支援')).toBe('cross_store_support');
    for (const days of [0, 1, 12, 30, 31, 40]) {
      expect(checkReasonStatus(ft({ partial_month_reason: '跨店支援', monthly_status: 'cross_store_support', work_days: days })).ok, `${days} 天`).toBe(true);
      const bad = checkReasonStatus(ft({ partial_month_reason: '跨店支援', monthly_status: 'full_month', work_days: days }));
      expect(bad.ok, `${days} 天整月在職`).toBe(false);
      expect(bad.expected).toBe('cross_store_support');
      expect(bad.message).toContain('原因「跨店支援」應搭配狀態「跨店支援」');
    }
    for (const status of ALL_STATUSES.filter((x) => x !== 'cross_store_support')) {
      expect(checkReasonStatus(ft({ partial_month_reason: '跨店支援', monthly_status: status, work_days: 31 })).ok, status).toBe(false);
      expect(checkReasonStatus(pt({ partial_month_reason: '跨店支援', monthly_status: status })).ok, `兼職 ${status}`).toBe(false);
    }
    expect(checkReasonStatus(pt({ partial_month_reason: '跨店支援', monthly_status: 'cross_store_support' })).ok).toBe(true);
    expect(checkReasonStatus(pt({ partial_month_reason: '跨店支援', monthly_status: 'full_month', partial_month_event_date: '2026-10-01' })).ok).toBe(false);
  });
  it('C1 送審前批次檢查會列出原因跨店支援卻選整月在職的列', () => {
    const rows = [
      { id: '1', employee_code: 'FK0001', employee_name: '甲', ...ft({ partial_month_reason: '跨店支援', monthly_status: 'full_month', work_days: 31 }) },
      { id: '2', employee_code: 'FK0002', employee_name: '乙', ...ft({ partial_month_reason: '跨店支援', monthly_status: 'cross_store_support', work_days: 8 }) },
    ];
    expect(reasonStatusMismatches(rows).map((m) => [m.id, m.expected_status])).toEqual([['1', 'cross_store_support']]);
  });
  it('C2 不要求異動日期：沒填、填在本月、填在別月都不擋', () => {
    expect(checkEventDate(ft({ partial_month_reason: '跨店支援' })).ok).toBe(true);
    expect(checkEventDate(pt({ partial_month_reason: '跨店支援', partial_month_event_date: '2026-10-05' })).ok).toBe(true);
    expect(checkEventDate(pt({ partial_month_reason: '跨店支援', partial_month_event_date: '2026-09-30' })).ok).toBe(true);
    expect(checkEventDate(pt({ partial_month_reason: '離職' })).ok).toBe(false); // 其他原因仍必填
  });
  it('C2 說明欄 placeholder：選跨店支援提示支援門市與天數，其他原因沿用預設', () => {
    expect(CROSS_STORE_NOTES_PLACEHOLDER).toBe('例如：支援 0019 華興 6 天');
    expect(notesPlaceholderForReason('跨店支援', '預設')).toBe('例如：支援 0019 華興 6 天');
    expect(notesPlaceholderForReason('入職', '預設')).toBe('預設');
    expect(notesPlaceholderForReason('', '預設')).toBe('預設');
  });
  it('C3 狀態選跨店支援且原因空白：自動帶原因；原因已有值或其他狀態不動；空白原因不算錯誤', () => {
    expect(suggestReasonForStatus('cross_store_support', '')).toBe('跨店支援');
    expect(suggestReasonForStatus('cross_store_support', '  ')).toBe('跨店支援');
    expect(suggestReasonForStatus('cross_store_support', null)).toBe('跨店支援');
    expect(suggestReasonForStatus('cross_store_support')).toBe('跨店支援');
    expect(suggestReasonForStatus('cross_store_support', '調入店')).toBeNull();
    for (const s of ['full_month', 'new_hire', 'resigned', 'dual_store_manager', 'support_rotation', '', null, undefined]) expect(suggestReasonForStatus(s as any, ''), String(s)).toBeNull();
    // 原因空白仍可存（不擋）
    expect(checkReasonStatus(ft({ partial_month_reason: '', monthly_status: 'cross_store_support', work_days: 12 })).ok).toBe(true);
    expect(checkEventDate(ft({ partial_month_reason: '', monthly_status: 'cross_store_support' })).ok).toBe(true);
  });
});

describe('送審前批次檢查', () => {
  it('回傳所有不符的列與應搭配狀態', () => {
    const rows: ReasonStatusRow[] = [
      ft({ id: '1', employee_code: 'A', employee_name: '甲', partial_month_reason: '離職', monthly_status: 'full_month', work_days: 5 }),
      ft({ id: '2', partial_month_reason: '離職', monthly_status: 'resigned', work_days: 5 }),
      ft({ id: '3', partial_month_reason: '跨月更正保留', monthly_status: 'full_month', work_days: 5 }),
      pt({ id: '4', partial_month_reason: '調入店', monthly_status: 'new_hire' }),
    ];
    const r = reasonStatusMismatches(rows);
    expect(r.map((x) => x.id)).toEqual(['1', '4']);
    expect(r[0]).toMatchObject({ employee_code: 'A', employee_name: '甲', expected_status: 'resigned', partial_month_reason: '離職' });
    expect(reasonStatusMismatches([])).toEqual([]);
  });
});

// recompute（SQL）會寫出的列，都必須通過檢查，否則「依異動重算」後就送不了審。
describe('依異動自動產生的列必須通過檢查', () => {
  const cases: [string, Partial<ReasonStatusRow>][] = [
    ['入職（原因空白）', { monthly_status: 'new_hire', partial_month_reason: null, partial_month_notes: '10/12到職', work_days: 20 }],
    ['復職', { monthly_status: 'leave_return', partial_month_reason: '復職', partial_month_notes: '10/12復職', work_days: 20 }],
    ['調入', { monthly_status: 'transferred_in', partial_month_reason: '調入店', partial_month_notes: '10/12調入', work_days: 20 }],
    ['調出', { monthly_status: 'transferred_out', partial_month_reason: '調出店', partial_month_notes: '10/12調出', work_days: 12 }],
    ['離職', { monthly_status: 'resigned', partial_month_reason: '離職', partial_month_notes: '10/12離職', work_days: 12 }],
    ['留停', { monthly_status: 'leave_of_absence', partial_month_reason: '留職停薪', partial_month_notes: '10/12留停', work_days: 11 }],
    ['擔任雙店長（店長）', { monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', partial_month_notes: '10/12擔任雙店長', work_days: 31 }],
    ['擔任雙店長（代理）', { monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙', partial_month_notes: '10/12擔任雙店長', work_days: 31 }],
    ['跨店支援', { monthly_status: 'cross_store_support', partial_month_reason: null, work_days: 12 }],
    ['跨月更正保留', { monthly_status: 'full_month', partial_month_reason: '跨月更正保留', work_days: 31 }],
  ];
  for (const [name, row] of cases)
    it(name, () => {
      expect(checkReasonStatus(ft(row)).ok).toBe(true);
      expect(checkReasonStatus(pt(row)).ok).toBe(true);
    });
});

describe('X1 跨店支援人數計算：兩家店都計入（與支援卡班不同）', async () => {
  const hc = await import('@/lib/monthly-staff/position-headcount');
  const pts = await import('@/lib/monthly-staff/actual-staff-points');
  it('計入名單含跨店支援，支援卡班仍不計', () => {
    expect(hc.COUNTED_STATUSES).toContain('cross_store_support');
    expect(hc.EXCLUDED_STATUSES.cross_store_support).toBeUndefined();
    expect(hc.EXCLUDED_STATUSES.support_rotation).toBeTruthy();
    expect(hc.MONTHLY_STATUS_LABELS_ZH.cross_store_support).toBe('跨店支援');
    expect(pts.MONTHLY_STATUS_LABELS.cross_store_support).toBe('跨店支援');
  });
});
