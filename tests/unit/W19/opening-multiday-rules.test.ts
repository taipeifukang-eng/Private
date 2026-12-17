import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  addDays,
  campaignSections,
  campaignTypeLabel,
  dayLabel,
  defaultOpeningDates,
  defaultSupportDates,
  formatDateList,
  isMultiDay,
  maxDaysForType,
  normalizeActivityDates,
  openingScheduleWarnings,
  planLegacyScheduleSync,
  resizeOpeningDates,
  scheduleDates,
  schedulesOutsideRange,
  supportConflicts,
  supportDatesSubset,
  validateActivityDates,
} from '../../../lib/workspace/campaign-rules';

const root = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

describe('開幕活動：類型與分頁', () => {
  it('類型標籤含開幕，沿用促銷的七個分頁（S9）', () => {
    expect(campaignTypeLabel('opening')).toBe('開幕活動');
    expect(campaignTypeLabel('inventory')).toBe('盤點活動');
    expect(campaignTypeLabel('promotion')).toBe('促銷（母親節／周年慶等）');
    expect(campaignSections('opening').map((s) => s[0])).toEqual(['schedule', 'stores', 'preview', 'trips', 'checklist', 'marketing', 'merchandise']);
    expect(campaignSections('inventory')).toHaveLength(3);
  });
  it('只有開幕可以多天（S4）', () => {
    expect(maxDaysForType('opening')).toBe(7);
    expect(maxDaysForType('promotion')).toBe(1);
    expect(maxDaysForType('inventory')).toBe(1);
    expect(maxDaysForType(null)).toBe(1);
  });
});

describe('日期清單正規化與驗證（S3）', () => {
  it('排序、去重、截成 yyyy-mm-dd，丟掉無效日期', () => {
    expect(normalizeActivityDates(['2099-01-11', '2099-01-09T00:00:00Z', '2099-01-11', 'abc', '', null, '2099-02-30'])).toEqual(['2099-01-09', '2099-01-11']);
    expect(normalizeActivityDates(undefined)).toEqual([]);
  });
  it('開幕 1～7 天都可以，可不連續；8 天或 0 天不行', () => {
    expect(validateActivityDates(['2099-01-09', '2099-01-11'], 'opening')).toBeNull();
    expect(validateActivityDates(Array.from({ length: 7 }, (_, i) => addDays('2099-01-01', i)), 'opening')).toBeNull();
    expect(validateActivityDates(Array.from({ length: 8 }, (_, i) => addDays('2099-01-01', i)), 'opening')).toMatch(/最多 7 天/);
    expect(validateActivityDates([], 'opening')).toMatch(/至少/);
    expect(validateActivityDates(['2099-13-01'], 'opening')).toMatch(/格式/);
  });
  it('促銷與盤點只能 1 天；重複同一天算 1 天', () => {
    expect(validateActivityDates(['2099-01-09'], 'promotion')).toBeNull();
    expect(validateActivityDates(['2099-01-09', '2099-01-09'], 'inventory')).toBeNull();
    expect(validateActivityDates(['2099-01-09', '2099-01-10'], 'promotion')).toMatch(/只有開幕/);
    expect(validateActivityDates(['2099-01-09', '2099-01-10'], 'inventory')).toMatch(/只有開幕/);
  });
  it('scheduleDates：沒有 activity_dates 的舊資料退回單一 activity_date', () => {
    expect(scheduleDates({ activity_date: '2099-01-09' })).toEqual(['2099-01-09']);
    expect(scheduleDates({ activity_date: '2099-01-09', activity_dates: ['2099-01-12', '2099-01-09'] })).toEqual(['2099-01-09', '2099-01-12']);
    expect(isMultiDay(['2099-01-09', '2099-01-10'])).toBe(true);
    expect(isMultiDay(['2099-01-09'])).toBe(false);
  });
  it('預設起日＋隔天連續 2 天；可調 1～7 天', () => {
    expect(defaultOpeningDates('2099-01-31')).toEqual(['2099-01-31', '2099-02-01']);
    expect(resizeOpeningDates(['2099-01-09', '2099-01-10'], 4)).toEqual(['2099-01-09', '2099-01-10', '2099-01-11', '2099-01-12']);
    expect(resizeOpeningDates(['2099-01-09', '2099-01-11', '2099-01-12'], 1)).toEqual(['2099-01-09']);
    expect(resizeOpeningDates(['2099-01-09'], 99)).toHaveLength(7);
    expect(resizeOpeningDates(['2099-01-09'], 0)).toEqual(['2099-01-09']);
  });
  it('顯示日期清單', () => {
    expect(formatDateList(['2099-01-11', '2099-01-09'])).toBe('1/9、1/11');
  });
});

describe('「開幕 第 n／N 天」標示（S8）', () => {
  it('多天才加註，單天不加註', () => {
    const d = ['2099-01-09', '2099-01-11'];
    expect(dayLabel(d, '2099-01-09')).toBe('開幕 第 1／2 天');
    expect(dayLabel(d, '2099-01-11')).toBe('開幕 第 2／2 天');
    expect(dayLabel(d, '2099-01-10')).toBe('');
    expect(dayLabel(['2099-01-09'], '2099-01-09')).toBe('');
  });
});

describe('排程超出活動期間（S6：開幕只提醒）', () => {
  const rows = [
    { activity_date: '2099-01-09', activity_dates: ['2099-01-09', '2099-01-12'] },
    { activity_date: '2099-01-06', activity_dates: ['2099-01-06'] },
  ];
  it('任一天超出期間就算超出', () => {
    expect(schedulesOutsideRange(rows, '2099-01-05', '2099-01-10')).toEqual([rows[0]]);
    expect(schedulesOutsideRange([{ activity_date: '2099-01-12' }], '2099-01-05', '2099-01-10')).toHaveLength(1);
  });
});

describe('開幕手動排程提醒（S6）', () => {
  const base = {
    storeId: 'A',
    dates: ['2099-01-09', '2099-01-11'],
    rows: [
      { store_id: 'A', activity_date: '2099-01-09', activity_dates: ['2099-01-09', '2099-01-11'] },
      { store_id: 'B', activity_date: '2099-01-11', activity_dates: ['2099-01-11'] },
      { store_id: 'C', activity_date: '2099-01-09', activity_dates: ['2099-01-09'] },
    ],
    supervisorByStore: { A: 's1', B: 's1', C: 's2' } as Record<string, string>,
    events: [{ event_date: '2099-01-09', description: '公司活動', is_blocked: true }],
    campaign: { start_date: '2099-01-09', end_date: '2099-01-10' },
  };
  it('同督導同天、禁止日、超出期間三種都提醒', () => {
    const w = openingScheduleWarnings({ ...base, storeName: (id) => '門市' + id });
    expect(w.some((x) => x.includes('2099-01-11') && x.includes('同督導') && x.includes('門市B'))).toBe(true);
    expect(w.some((x) => x.includes('2099-01-09') && x.includes('禁止排程日'))).toBe(true);
    expect(w.some((x) => x.includes('2099-01-11') && x.includes('超出活動期間'))).toBe(true);
    expect(w.some((x) => x.includes('門市C'))).toBe(false); // 不同督導不算
  });
  it('其他活動的同督導門市也會提醒（有傳才查）', () => {
    const w = openingScheduleWarnings({ ...base, events: [], campaign: { start_date: '2099-01-01', end_date: '2099-01-31' }, rows: [base.rows[0]], otherCampaignRows: [{ store_id: 'B', campaign_name: '週年慶', activity_dates: ['2099-01-09'] }] });
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('週年慶');
  });
  it('沒有任何問題時沒有提醒', () => {
    expect(openingScheduleWarnings({ ...base, rows: [base.rows[0]], events: [], campaign: { start_date: '2099-01-01', end_date: '2099-01-31' } })).toEqual([]);
  });
});

describe('支援人員分天（S10）', () => {
  const sched = ['2099-01-09', '2099-01-11'];
  it('支援日必須是排程日期子集、至少 1 天', () => {
    expect(supportDatesSubset(['2099-01-09'], sched)).toBe(true);
    expect(supportDatesSubset(['2099-01-09', '2099-01-11'], sched)).toBe(true);
    expect(supportDatesSubset(['2099-01-10'], sched)).toBe(false);
    expect(supportDatesSubset([], sched)).toBe(false);
    expect(supportDatesSubset(null, sched)).toBe(false);
    expect(supportDatesSubset(['2099-01-09', '2099-01-09'], sched)).toBe(false);
  });
  it('預設全選', () => {
    expect(defaultSupportDates(['2099-01-11', '2099-01-09'])).toEqual(sched);
  });
  it('同一人同一天不能在兩間門市（逐日比對、員編忽略大小寫）', () => {
    const mine = [{ employee_code: 'fk001', employee_name: '甲', requesting_store_id: 'A', dates: ['2099-01-09', '2099-01-11'] }];
    const others = [
      { employee_code: 'FK001 ', requesting_store_id: 'B', dates: ['2099-01-11', '2099-01-12'] },
      { employee_code: 'FK002', requesting_store_id: 'B', dates: ['2099-01-09'] },
    ];
    expect(supportConflicts(mine, others)).toEqual([{ employee_code: 'fk001', employee_name: '甲', date: '2099-01-11', store_id: 'B' }]);
  });
  it('日期不重疊或同一前往門市都不算衝突', () => {
    const mine = [{ employee_code: 'FK001', requesting_store_id: 'A', dates: ['2099-01-09'] }];
    expect(supportConflicts(mine, [{ employee_code: 'FK001', requesting_store_id: 'B', dates: ['2099-01-10'] }])).toEqual([]);
    expect(supportConflicts(mine, [{ employee_code: 'FK001', requesting_store_id: 'A', dates: ['2099-01-09'] }])).toEqual([]);
  });
});

describe('結構：遷移與補丁一致、程式有接上', () => {
  const dev = read('supabase/workspace-dev/20261216100000_campaign_opening_multiday.sql');
  const prod = read('docs/vue-workspace/parity-plan/m9-sql/161_campaign_opening_multiday.sql');
  it('補丁含 DEV 遷移全部內容，並有 md5 守衛與交易鎖逾時', () => {
    const body = dev.slice(dev.indexOf('-- ===== 1)'), dev.indexOf('NOTIFY pgrst'));
    expect(prod.replace(/\r/g, '')).toContain(body.replace(/\r/g, ''));
    expect(prod).toContain("SET LOCAL lock_timeout = '10s'");
    expect(prod).toContain('02b9613de5b3f62e08d715654cc4b00a');
    expect(prod).toContain('9f820db91e387fa71f363a28f4e6c143');
    expect(prod).toContain('正式區未套用');
  });
  it('DB CHECK 與觸發器規則（S1、S4）', () => {
    expect(dev).toContain("CHECK (campaign_type IN ('promotion','inventory','opening'))");
    expect(dev).toContain('CAMPAIGN_MULTIDAY_NOT_ALLOWED');
    expect(dev).toContain('cardinality(activity_dates) BETWEEN 1 AND 7');
  });
  it('API 白名單含 opening，PUT 排程驗證天數', () => {
    expect(read('app/api/workspace/campaigns/route.ts')).toContain('"promotion", "inventory", "opening"');
    expect(read('app/api/campaigns/route.ts')).toContain("'opening'");
    const tools = read('app/api/workspace/campaign-tools/route.ts');
    expect(tools).toContain('validateActivityDates');
    expect(tools).toContain('WORKSPACE_SUPPORT_CONFLICT');
  });
  it('Vue 畫面：開幕不做自動排程、月曆每天顯示卡片與第 n／N 天', () => {
    const sch = read('vue-workspace/src/pages/CampaignSchedule.vue');
    expect(sch).toContain('v-if="!isOpening"');
    expect(sch).toContain('scheduleDates(r).includes(d)');
    expect(sch).toContain('openingScheduleWarnings');
    expect(read('vue-workspace/src/components/ActivityCalendar.vue')).toContain('dayLabel');
    expect(read('vue-workspace/src/components/ActivitySupportAssign.vue')).toContain('support_dates');
  });
});

describe('舊版整批儲存規劃 planLegacyScheduleSync', () => {
  const existing = [
    { store_id: 'A', activity_date: '2027-01-09', activity_dates: ['2027-01-09', '2027-01-10'] },
    { store_id: 'B', activity_date: '2027-01-11', activity_dates: ['2027-01-11'] },
  ];
  it('只送 activity_date 且沒變：不動，多天不會被壓成單日', () => {
    const p = planLegacyScheduleSync(existing, [{ store_id: 'A', activity_date: '2027-01-09' }, { store_id: 'B', activity_date: '2027-01-11' }]);
    expect(p).toEqual({ deleteStoreIds: [], inserts: [], updates: [] });
  });
  it('只送 activity_date 且有變：只更新 activity_date（不帶清單，交給資料庫整組平移）', () => {
    const p = planLegacyScheduleSync(existing, [{ store_id: 'A', activity_date: '2027-01-16' }]);
    expect(p.updates).toEqual([{ store_id: 'A', activity_date: '2027-01-16' }]);
    expect(p.deleteStoreIds).toEqual(['B']);
  });
  it('新門市插入、有帶清單者正規化後更新', () => {
    const p = planLegacyScheduleSync(existing, [{ store_id: 'A', activity_dates: ['2027-01-12', '2027-01-10', '2027-01-10'] }, { store_id: 'C', activity_date: '2027-01-20' }, { store_id: 'B', activity_date: '2027-01-11' }]);
    expect(p.updates).toEqual([{ store_id: 'A', activity_date: '2027-01-10', activity_dates: ['2027-01-10', '2027-01-12'] }]);
    expect(p.inserts).toEqual([{ store_id: 'C', activity_date: '2027-01-20' }]);
  });
});
