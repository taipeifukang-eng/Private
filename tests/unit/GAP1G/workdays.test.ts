import { describe, expect, it } from 'vitest';
import {
  CONFIRM_WORKDAYS, addDays, addWorkdays, calendarMissing, calendarYearReady, confirmDueOn, isWorkday, proxyDue, workdaysBetween, workdaysLeft, type WorkCalendar,
} from '@/lib/workspace/general-affairs/workdays-rules';

// 第二批 G 組：工作天規則（前端鏡像；資料庫函式 ga_add_workdays 等在整合測試 GAP1G.direct-receive 逐項比對）。
// 假想年曆：2027 已發布；元旦（週五）、春節連假、補班週六、假日遇週末；2028 未匯入。
const CAL: WorkCalendar = {
  publishedYears: [2026, 2027],
  days: {
    '2027-01-01': 'national_holiday', // 週五
    '2027-02-05': 'national_holiday', // 週五（除夕）
    '2027-02-06': 'makeup_workday', // 週六補班：算上班
    '2027-02-08': 'national_holiday', // 週一
    '2027-02-09': 'substitute_holiday', // 週二
    '2027-02-13': 'national_holiday', // 週六：假日遇週末，不影響前後的平日
    '2027-12-31': 'national_holiday', // 跨年前夕（週五）
  },
};

describe('GAP1G 工作天：基本', () => {
  it('週一至週五是工作天；週六日不是；已發布的假日不是；補班日（週六）是', () => {
    expect(isWorkday(CAL, '2027-03-01')).toBe(true); // 週一
    expect(isWorkday(CAL, '2027-03-06')).toBe(false); // 週六
    expect(isWorkday(CAL, '2027-03-07')).toBe(false); // 週日
    expect(isWorkday(CAL, '2027-01-01')).toBe(false); // 元旦
    expect(isWorkday(CAL, '2027-02-09')).toBe(false); // 補假
    expect(isWorkday(CAL, '2027-02-06')).toBe(true); // 補班週六
    expect(isWorkday(CAL, '2027-02-13')).toBe(false); // 週六的假日
  });
  it('到貨日當天不算：週一到貨，第 1 個工作天是週二；第 5 個工作天是下週一', () => {
    expect(addWorkdays(CAL, '2027-03-01', 1)).toBe('2027-03-02');
    expect(addWorkdays(CAL, '2027-03-01', 5)).toBe('2027-03-08');
    expect(addWorkdays(CAL, '2027-03-01', 0)).toBe('2027-03-01');
    expect(confirmDueOn(CAL, '2027-03-01')).toBe('2027-03-08');
    expect(CONFIRM_WORKDAYS).toBe(5);
  });
  it('週五到貨：次一個工作天是下週一，第 5 個工作天是下週五', () => {
    expect(addWorkdays(CAL, '2027-03-05', 1)).toBe('2027-03-08');
    expect(addWorkdays(CAL, '2027-03-05', 5)).toBe('2027-03-12');
  });
  it('補班週六算上班：春節前一週（含補班）', () => {
    // 2027-02-04（週四）到貨：次日 02-05 是假日、02-06 週六補班算上班（1）、02-07 日、02-08 假日、02-09 補假、02-10 週三（2）…
    expect(addWorkdays(CAL, '2027-02-04', 1)).toBe('2027-02-06');
    expect(addWorkdays(CAL, '2027-02-04', 2)).toBe('2027-02-10');
    expect(addWorkdays(CAL, '2027-02-04', 5)).toBe('2027-02-15'); // 10(2) 11(3) 12(4) 13 假日遇週六略過 14 日 15(5)
  });
  it('假日遇週末不多扣：2027-02-13 是週六假日，不會讓前後的平日少算', () => {
    expect(workdaysBetween(CAL, '2027-02-10', '2027-02-15')).toBe(3); // 11、12、15
  });
  it('跨年：2027 年末到 2028 年初（2028 沒有年曆，只扣週六日）', () => {
    expect(addWorkdays(CAL, '2027-12-29', 1)).toBe('2027-12-30');
    expect(addWorkdays(CAL, '2027-12-29', 2)).toBe('2028-01-03'); // 12-31 假日、1-1 週六、1-2 週日
    expect(addWorkdays(CAL, '2027-12-29', 5)).toBe('2028-01-06');
  });
});

describe('GAP1G 工作天：區間、剩餘、年曆缺漏', () => {
  it('workdaysBetween 不含起日、含迄日；倒過來回 0', () => {
    expect(workdaysBetween(CAL, '2027-03-01', '2027-03-08')).toBe(5);
    expect(workdaysBetween(CAL, '2027-03-08', '2027-03-01')).toBe(0);
    expect(workdaysBetween(CAL, '2027-03-01', '2027-03-01')).toBe(0);
  });
  it('剩餘工作天：今天含、到期日含；到期日當天剩 1；到期日已過回 0', () => {
    expect(workdaysLeft(CAL, '2027-03-02', '2027-03-08')).toBe(5); // 2、3、4、5、8
    expect(workdaysLeft(CAL, '2027-03-08', '2027-03-08')).toBe(1);
    expect(workdaysLeft(CAL, '2027-03-09', '2027-03-08')).toBe(0);
  });
  it('可代確認：第 5 個工作天「結束後」才可（今天要大於到期日）', () => {
    expect(proxyDue('2027-03-08', '2027-03-08')).toBe(false);
    expect(proxyDue('2027-03-09', '2027-03-08')).toBe(true);
  });
  it('年曆缺漏：區間跨到沒有已發布年曆的年度就回 true；全在已發布年度回 false', () => {
    expect(calendarYearReady(CAL, 2027)).toBe(true);
    expect(calendarYearReady(CAL, 2028)).toBe(false);
    expect(calendarMissing(CAL, '2027-03-01', '2027-03-08')).toBe(false);
    expect(calendarMissing(CAL, '2027-12-28', '2028-01-05')).toBe(true);
    expect(calendarMissing(CAL, '2028-01-01', '2028-01-05')).toBe(true);
    expect(calendarMissing(CAL, '2026-12-28', '2027-01-05')).toBe(false);
  });
  it('未匯入年曆時退回只扣週六日', () => {
    const empty: WorkCalendar = { publishedYears: [], days: {} };
    expect(addWorkdays(empty, '2027-01-01', 1)).toBe('2027-01-04'); // 元旦（週五）當天不算、次日週六日略過
    expect(isWorkday(empty, '2027-01-01')).toBe(true);
    expect(isWorkday(empty, '2027-01-02')).toBe(false);
  });
  it('日期工具與格式檢查', () => {
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(() => addWorkdays(CAL, '2027-13-01', 1)).toThrow();
    expect(() => isWorkday(CAL, '2027/01/01')).toThrow();
  });
});
