import { describe, expect, it } from 'vitest';
import {
  DUE_BATCH_LIMIT, DUE_HORIZON_DAYS, DUE_SOON_DAYS, DUE_SOURCES, DUE_STATUSES, DUE_TABS, LIFE_SUGGESTIONS, ROSTER_FORBIDDEN_HEADER_PATTERN, ROSTER_HEADERS, UNSET_HEADERS,
  dueTab, daysLeft, daysLeftText, effectiveLifeYears, isIsoDate, lifeDueDate, lifeState, lifeSuggestionFor, parseDueFilters, parseRosterFilters, rosterCsv, rosterSheetRows, safeCell,
  tabIncludes, unsetSheetRows, validateLifeDefaults, validateNotePayload, validateStatusPayload,
} from '@/lib/workspace/general-affairs/due-board-rules';
import { WARRANTY_EXPIRING_DAYS, warrantyState } from '@/lib/workspace/general-affairs/asset-fields';

const UUID = '3f2b1c4e-5d6a-4b7c-8d9e-0a1b2c3d4e5f';

describe('GAP1E 年限到期日 lifeDueDate（與資料庫 ga_due_life_date 同義）', () => {
  it('整年與 0.5 年、1.5 年', () => {
    expect(lifeDueDate('2026-03-15', 3)).toBe('2029-03-15');
    expect(lifeDueDate('2026-03-15', 0.5)).toBe('2026-09-15');
    expect(lifeDueDate('2026-03-15', 1.5)).toBe('2027-09-15');
    expect(lifeDueDate('2026-11-30', 0.1)).toBe('2026-12-30'); // 0.1 年 ≈ 1.2 個月 → 1 個月
  });
  it('月底收斂：沒有的日子退到該月最後一天，含閏年二月底', () => {
    expect(lifeDueDate('2026-08-31', 0.5)).toBe('2027-02-28');
    expect(lifeDueDate('2023-08-31', 0.5)).toBe('2024-02-29'); // 閏年
    expect(lifeDueDate('2024-02-29', 1)).toBe('2025-02-28');
    expect(lifeDueDate('2024-02-29', 4)).toBe('2028-02-29');
    expect(lifeDueDate('2026-01-31', 0.3)).toBe('2026-05-31'); // 0.3 年 = 3.6 → 4 個月
  });
  it('跨年進位', () => {
    expect(lifeDueDate('2026-11-15', 0.5)).toBe('2027-05-15');
    expect(lifeDueDate('2026-12-31', 1)).toBe('2027-12-31');
  });
  it('缺取得日、年數為空或 0 回 null', () => {
    expect(lifeDueDate(null, 3)).toBeNull();
    expect(lifeDueDate('2026-03-15', null)).toBeNull();
    expect(lifeDueDate('2026-03-15', 0)).toBeNull();
    expect(lifeDueDate('壞日期', 3)).toBeNull();
  });
});

describe('GAP1E 有效耐用年數：單件優先、品類預設、0 視為未設', () => {
  it('單件優先', () => expect(effectiveLifeYears(5, 3)).toBe(5));
  it('單件沒填用品類預設', () => { expect(effectiveLifeYears(null, 3)).toBe(3); expect(effectiveLifeYears('', '2.5')).toBe(2.5); });
  it('0 視同未設（單件 0 不會回頭用品類預設，與資料庫 COALESCE 後再 NULLIF 相同）', () => {
    expect(effectiveLifeYears(0, 3)).toBeNull();
    expect(effectiveLifeYears(null, 0)).toBeNull();
    expect(effectiveLifeYears(undefined, undefined)).toBeNull();
  });
  it('lifeState 分辨缺年數與缺取得日', () => {
    expect(lifeState('2026-01-01', 3)).toBe('ok');
    expect(lifeState('2026-01-01', null)).toBe('no_life');
    expect(lifeState(null, 3)).toBe('no_purchased_at');
    expect(lifeState(null, null)).toBe('no_life');
  });
});

describe('GAP1E 頁籤分界：到期日當天不算逾期，同一筆只在一個頁籤', () => {
  it('分界點', () => {
    expect(dueTab(-1)).toBe('overdue');
    expect(dueTab(0)).toBe('d30');
    expect(dueTab(30)).toBe('d30');
    expect(dueTab(31)).toBe('d60');
    expect(dueTab(60)).toBe('d60');
    expect(dueTab(61)).toBe('d90');
    expect(dueTab(90)).toBe('d90');
    expect(dueTab(91)).toBeNull();
    expect(dueTab(-3650)).toBe('overdue'); // 逾期沒有下限
  });
  it('每個剩餘天數最多落在一個頁籤', () => {
    for (let d = -400; d <= 120; d++) {
      const hits = DUE_TABS.filter((t) => tabIncludes(t, d));
      expect(hits.length, `days=${d}`).toBe(d > DUE_HORIZON_DAYS ? 0 : 1);
    }
  });
  it('within30＝逾期加 30 天內；all＝90 天內含逾期', () => {
    expect(tabIncludes('within30', -5)).toBe(true);
    expect(tabIncludes('within30', 30)).toBe(true);
    expect(tabIncludes('within30', 31)).toBe(false);
    expect(tabIncludes('all', 90)).toBe(true);
    expect(tabIncludes('all', 91)).toBe(false);
  });
  it('分界與保固頁一致：到期日當天仍在保固內、30 天為即將到期的門檻（單一來源）', () => {
    expect(DUE_SOON_DAYS).toBe(WARRANTY_EXPIRING_DAYS);
    const now = new Date('2026-12-09T04:00:00Z'); // 台北 12:00
    const w = (end: string) => warrantyState({ has_warranty: true, end_date: end }, now);
    expect(w('2026-12-09').state).toBe('expiring'); // 當天不算過期
    expect(daysLeft('2026-12-09', now)).toBe(0);
    expect(dueTab(daysLeft('2026-12-09', now))).toBe('d30');
    expect(w('2026-12-08').state).toBe('expired');
    expect(dueTab(daysLeft('2026-12-08', now))).toBe('overdue');
    expect(w('2027-01-08').state).toBe('expiring'); // +30
    expect(dueTab(daysLeft('2027-01-08', now))).toBe('d30');
    expect(w('2027-01-09').state).toBe('active'); // +31
    expect(dueTab(daysLeft('2027-01-09', now))).toBe('d60');
  });
  it('台北日界：UTC 16:00 已經是台北隔天', () => {
    expect(daysLeft('2026-12-09', new Date('2026-12-08T16:30:00Z'))).toBe(0);
    expect(daysLeft('2026-12-09', new Date('2026-12-08T15:30:00Z'))).toBe(1);
  });
  it('文字', () => {
    expect(daysLeftText(-3)).toBe('逾期 3 天');
    expect(daysLeftText(0)).toBe('今天到期');
    expect(daysLeftText(12)).toBe('12 天後到期');
  });
});

describe('GAP1E 輸入驗證', () => {
  it('看板查詢參數：預設、錯誤值丟中文訊息', () => {
    const f = parseDueFilters(new URLSearchParams(''));
    expect(f).toEqual({ source: '', tab: 'all', status: 'open', storeId: '', q: '' });
    expect(() => parseDueFilters(new URLSearchParams('source=X'))).toThrow('提醒來源不正確');
    expect(() => parseDueFilters(new URLSearchParams('tab=d99'))).toThrow('頁籤不正確');
    expect(() => parseDueFilters(new URLSearchParams('status=zzz'))).toThrow('處理狀態不正確');
    expect(() => parseDueFilters(new URLSearchParams('storeId=abc'))).toThrow('門市格式不正確');
    expect(parseDueFilters(new URLSearchParams(`source=${DUE_SOURCES[1]}&tab=within30&status=all`)).tab).toBe('within30');
  });
  const item = { source: 'EQUIPMENT_WARRANTY', ref_id: UUID, due_date: '2026-12-20' };
  it('批次標狀態：不需處理必須有原因', () => {
    expect(() => validateStatusPayload({ items: [item], status: 'NOT_NEEDED' })).toThrow('必須填寫原因');
    expect(() => validateStatusPayload({ items: [item], status: 'NOT_NEEDED', reason: '  ' })).toThrow('必須填寫原因');
    expect(validateStatusPayload({ items: [item], status: 'NOT_NEEDED', reason: '已汰換' }).reason).toBe('已汰換');
    // 其他狀態不帶原因
    expect(validateStatusPayload({ items: [item], status: 'DONE', reason: '多餘' }).reason).toBeNull();
  });
  it('批次標狀態：四種狀態、上限 200、格式', () => {
    for (const s of DUE_STATUSES) expect(() => validateStatusPayload({ items: [item], status: s, reason: 'x' })).not.toThrow();
    expect(() => validateStatusPayload({ items: [item], status: 'OPEN' })).toThrow('處理狀態不正確');
    expect(() => validateStatusPayload({ items: [], status: 'DONE' })).toThrow('請選擇');
    expect(() => validateStatusPayload({ items: Array(DUE_BATCH_LIMIT + 1).fill(item), status: 'DONE' })).toThrow('一次最多標示 200 筆');
    expect(validateStatusPayload({ items: Array(DUE_BATCH_LIMIT).fill(item), status: 'DONE' }).items.length).toBe(200);
    expect(() => validateStatusPayload({ items: [{ ...item, ref_id: 'x' }], status: 'DONE' })).toThrow('格式不正確');
    expect(() => validateStatusPayload({ items: [{ ...item, due_date: '2026-02-30' }], status: 'DONE' })).toThrow('格式不正確');
    expect(() => validateStatusPayload({ items: [{ ...item, source: 'OTHER' }], status: 'DONE' })).toThrow('格式不正確');
  });
  it('備註：必填、500 字內', () => {
    expect(() => validateNotePayload({ ...item, note: '  ' })).toThrow('請輸入備註內容');
    expect(() => validateNotePayload({ ...item, note: 'a'.repeat(501) })).toThrow('最多 500 字');
    expect(validateNotePayload({ ...item, note: ' 已聯絡廠商 ' }).note).toBe('已聯絡廠商');
  });
  it('品類預設耐用年數：大於 0、最多一位小數、不超過 99', () => {
    expect(validateLifeDefaults({ items: [{ category_id: UUID, years: 3 }] }).overwrite).toBe(false);
    expect(validateLifeDefaults({ items: [{ category_id: UUID, years: 0.5 }], overwrite: true }).overwrite).toBe(true);
    for (const y of [0, -1, 100, 1.25, 'x']) expect(() => validateLifeDefaults({ items: [{ category_id: UUID, years: y }] }), String(y)).toThrow();
    expect(() => validateLifeDefaults({ items: [{ category_id: 'bad', years: 3 }] })).toThrow('品類格式不正確');
  });
  it('清冊區間參數', () => {
    expect(parseRosterFilters(new URLSearchParams('from=2026-01-01&to=2026-12-31&status=open'))).toMatchObject({ from: '2026-01-01', to: '2026-12-31', status: 'open' });
    expect(() => parseRosterFilters(new URLSearchParams('from=2026-12-31&to=2026-01-01'))).toThrow('起日不能晚於迄日');
    expect(() => parseRosterFilters(new URLSearchParams('from=bad'))).toThrow('起日格式不正確');
  });
  it('isIsoDate', () => {
    expect(isIsoDate('2024-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-1-1')).toBe(false);
  });
});

describe('GAP1E 清冊（Excel／CSV）：欄位固定、不含金額、防公式注入', () => {
  it('欄位依 due7 順序，且沒有任何金額字樣', () => {
    expect([...ROSTER_HEADERS]).toEqual(['財編', '品號', '名稱', '品類', '使用單位', '保管人', '位置', '取得日', '耐用年數', '年限到期日', '剩餘天數', '狀態', '處理狀態']);
    for (const h of [...ROSTER_HEADERS, ...UNSET_HEADERS]) expect(ROSTER_FORBIDDEN_HEADER_PATTERN.test(h), h).toBe(false);
  });
  const row = { property_no: '=cmd|calc', part_code: '+1', name: '@SUM(A1)', category: '-x', use_unit: '\t', custodian: null, location: 'A', purchased_at: '2026-01-01', life_years: 3, life_due_date: '2029-01-01', days_left: 12, status: 'ACTIVE', handled_status: 'IN_PROGRESS' };
  it('xlsx 用 prefix=false：字串原樣（儲存格是純文字型別，不會當公式）；CSV 維持補單引號', () => {
    expect(safeCell('=1+1', false)).toBe('=1+1');
    expect(safeCell('=1+1')).toBe("'=1+1");
    expect(rosterSheetRows([row], false)[0].slice(0, 3)).toEqual(['=cmd|calc', '+1', '@SUM(A1)']);
  });
  it('= + - @ 與 tab 開頭的文字前面補單引號，數字不處理', () => {
    expect(safeCell('=1+1')).toBe("'=1+1");
    expect(safeCell('+1')).toBe("'+1");
    expect(safeCell('-1')).toBe("'-1");
    expect(safeCell('@x')).toBe("'@x");
    expect(safeCell('\tx')).toBe("'\tx");
    expect(safeCell(-5)).toBe(-5);
    expect(safeCell(null)).toBe('');
    const cells = rosterSheetRows([row])[0];
    expect(cells.slice(0, 5)).toEqual(["'=cmd|calc", "'+1", "'@SUM(A1)", "'-x", "'\t"]);
    expect(cells[8]).toBe(3);
    expect(cells[10]).toBe(12);
    expect(cells[11]).toBe('使用中');
    expect(cells[12]).toBe('處理中');
    expect(cells.length).toBe(ROSTER_HEADERS.length);
  });
  it('CSV 同樣防公式注入並帶 BOM', () => {
    const csv = rosterCsv([row]);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv).toContain("'=cmd|calc");
    expect(csv.split('\r\n')[0]).toBe('﻿' + [...ROSTER_HEADERS].join(','));
  });
  it('未設年限附表標明缺哪欄', () => {
    const rows = unsetSheetRows([{ name: 'A', asset_code: 'X1', store_label: '0001 店', category: '螢幕', purchased_at: null, life_years: 3, reason: 'NO_PURCHASED_AT' }, { name: 'B', reason: 'NO_LIFE' }]);
    expect(rows[0][6]).toBe('沒有取得日');
    expect(rows[1][6]).toBe('沒有耐用年數');
    expect(rows[0].length).toBe(UNSET_HEADERS.length);
  });
});

describe('GAP1E 建議耐用年數', () => {
  it('建議表有 02、05、07 品類，年數合理', () => {
    expect(lifeSuggestionFor('02', 'TRAY')).toBe(3);
    expect(lifeSuggestionFor('05', 'ARCH')).toBe(5);
    expect(lifeSuggestionFor('07', 'AIRC')).toBe(8);
    expect(lifeSuggestionFor('03', 'PENS')).toBeNull();
    expect(lifeSuggestionFor('01', 'REFR')).toBeNull();
    for (const s of LIFE_SUGGESTIONS) { expect(s.years).toBeGreaterThan(0); expect(s.years).toBeLessThanOrEqual(99); }
  });
});
