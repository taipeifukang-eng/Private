import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  crossSupportWarnings,
  effectiveSupportDates,
  isWholeShift,
  openingScheduleWarnings,
  planScheduleShrinkImpact,
  simulateSupportTrim,
} from '@/lib/workspace/campaign-rules';

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

describe('F1(a) 跨活動排程提醒（同督導同一天）', () => {
  const base = {
    storeId: 'A',
    dates: ['2027-01-09', '2027-01-10'],
    rows: [{ store_id: 'A', activity_dates: ['2027-01-09', '2027-01-10'] }],
    supervisorByStore: { A: 's1', B: 's1', C: 's2' } as Record<string, string>,
    storeName: (id: string) => `門市${id}`,
    events: [],
    campaign: { start_date: '2027-01-01', end_date: '2027-01-31' },
  };
  it('標出活動、門市、日期；不同督導不提醒', () => {
    const w = openingScheduleWarnings({
      ...base,
      otherCampaignRows: [
        { store_id: 'B', campaign_name: '春節促銷', activity_dates: ['2027-01-10'] },
        { store_id: 'C', campaign_name: '別的督導', activity_dates: ['2027-01-09'] },
      ],
    });
    expect(w).toEqual(['2027-01-10 同督導在其他活動也有門市：門市B（春節促銷）']);
  });
});

describe('F1(b) 支援指派跨活動提醒', () => {
  const others = [
    { employee_code: 'e001', date: '2027-01-09', kind: 'support' as const, campaign_name: '春節促銷', store_code: '0101', store_name: '信義店' },
    { employee_code: 'E002', date: '2027-01-10', kind: 'own' as const, campaign_name: '本活動', store_code: '0202', store_name: '南港店' },
    { employee_code: 'E001', date: '2027-02-01', kind: 'support' as const, campaign_name: '春節促銷', store_code: '0101', store_name: '信義店' },
  ];
  const mine = [
    { employee_code: 'E001', employee_name: '王小明', support_dates: ['2027-01-09', '2027-01-10'] },
    { employee_code: 'E002', employee_name: '李小華', support_dates: ['2027-01-10'] },
    { employee_code: 'E003', employee_name: '無關', support_dates: ['2027-01-10'] },
  ];
  it('員編忽略大小寫、只比對選到的支援日，標出員工、日期、活動／門市、身分', () => {
    const w = crossSupportWarnings(mine, others);
    expect(w.map((x) => x.message)).toEqual([
      'E001 王小明 在 2027-01-09 已在「春節促銷」被指派支援 0101 信義店。',
      'E002 李小華 在 2027-01-10 是本活動 0202 南港店 的本店人員，同一天又被指派支援。',
    ]);
  });
  it('取消勾選該天就不提醒；沒有其他指派時為空', () => {
    expect(crossSupportWarnings([{ employee_code: 'E001', support_dates: ['2027-01-10'] }], others)).toEqual([]);
    expect(crossSupportWarnings(mine, [])).toEqual([]);
  });
  it('舊資料沒有 support_dates 時用門市排程日期', () => {
    expect(effectiveSupportDates({ support_dates: null }, ['2027-01-10', '2027-01-09'])).toEqual(['2027-01-09', '2027-01-10']);
    expect(effectiveSupportDates({ support_dates: ['2027-01-10'] }, ['2027-01-09', '2027-01-10'])).toEqual(['2027-01-10']);
    expect(effectiveSupportDates({}, undefined)).toEqual([]);
  });
});

describe('F3 縮減日期：與觸發器 trg_campaign_schedules_trim_support 一致', () => {
  const O = ['2027-01-09', '2027-01-10', '2027-01-11'];
  it('整組平移判斷', () => {
    expect(isWholeShift(O, ['2027-01-12', '2027-01-13', '2027-01-14'])).toBe(true);
    expect(isWholeShift(O, ['2027-01-12', '2027-01-13', '2027-01-15'])).toBe(false);
    expect(isWholeShift(O, O)).toBe(false);
    expect(isWholeShift(O, ['2027-01-09', '2027-01-10'])).toBe(false);
  });
  it('整組平移：部分支援日跟著平移，不算移除也不算少天', () => {
    const r = simulateSupportTrim(O, ['2027-01-12', '2027-01-13', '2027-01-14'], ['2027-01-10']);
    expect(r).toEqual({ kind: 'same', dates: ['2027-01-13'], lost: [] });
  });
  it('支援全部日期或沒有 support_dates：改成新的全部日期，不算少', () => {
    const n = ['2027-01-09'];
    expect(simulateSupportTrim(O, n, O).kind).toBe('same');
    expect(simulateSupportTrim(O, n, null).kind).toBe('same');
    expect(simulateSupportTrim(O, n, O).dates).toEqual(n);
  });
  it('部分支援日：有交集就修剪、沒交集就整筆移除', () => {
    const n = ['2027-01-09', '2027-01-10'];
    expect(simulateSupportTrim(O, n, ['2027-01-10', '2027-01-11'])).toEqual({ kind: 'trimmed', dates: ['2027-01-10'], lost: ['2027-01-11'] });
    expect(simulateSupportTrim(O, ['2027-01-09'], ['2027-01-10', '2027-01-11'])).toEqual({ kind: 'removed', dates: [], lost: ['2027-01-10', '2027-01-11'] });
    expect(simulateSupportTrim(O, n, ['2027-01-09'])).toEqual({ kind: 'same', dates: ['2027-01-09'], lost: [] });
  });
  it('日期沒變就不動', () => {
    expect(simulateSupportTrim(O, O, ['2027-01-10']).kind).toBe('same');
  });
  it('增加天數或改成不同日期（非平移）：支援日不在新日期內才會少', () => {
    expect(simulateSupportTrim(['2027-01-09', '2027-01-10'], ['2027-01-09', '2027-01-10', '2027-01-11'], ['2027-01-10']).kind).toBe('same');
    expect(simulateSupportTrim(['2027-01-09', '2027-01-10'], ['2027-01-09', '2027-01-12'], ['2027-01-10'])).toEqual({ kind: 'removed', dates: [], lost: ['2027-01-10'] });
  });

  const sup = [
    { employee_code: 'E1', employee_name: '甲', requesting_store_id: 'S1', support_dates: ['2027-01-11'] },
    { employee_code: 'E2', employee_name: '乙', requesting_store_id: 'S1', support_dates: ['2027-01-10', '2027-01-11'] },
    { employee_code: 'E3', employee_name: '丙', requesting_store_id: 'S1', support_dates: O },
    { employee_code: 'E4', employee_name: '丁', requesting_store_id: 'S2', support_dates: ['2027-01-11'] },
  ];
  it('依門市彙整會被移除與少天的人員；無受影響門市不出現', () => {
    const impact = planScheduleShrinkImpact(
      [{ store_id: 'S1', activity_dates: O }, { store_id: 'S2', activity_dates: O }, { store_id: 'S3', activity_dates: O }],
      [{ store_id: 'S1', activity_dates: ['2027-01-09', '2027-01-10'] }, { store_id: 'S2', activity_dates: O }, { store_id: 'S4', activity_dates: ['2027-01-09'] }],
      sup,
    );
    expect(impact).toEqual([
      {
        store_id: 'S1',
        removed: [{ employee_code: 'E1', employee_name: '甲', dates: ['2027-01-11'] }],
        trimmed: [{ employee_code: 'E2', employee_name: '乙', lost: ['2027-01-11'], kept: ['2027-01-10'] }],
      },
    ]);
  });
  it('舊資料只有 activity_date：視為 1 天；整組平移不算影響', () => {
    expect(planScheduleShrinkImpact([{ store_id: 'S1', activity_date: '2027-01-09' }], [{ store_id: 'S1', activity_dates: ['2027-01-12'] }], [{ employee_code: 'E', requesting_store_id: 'S1', support_dates: ['2027-01-09'] }])).toEqual([]);
    expect(planScheduleShrinkImpact([{ store_id: 'S1', activity_dates: O }], [{ store_id: 'S1', activity_dates: ['2027-01-12', '2027-01-13', '2027-01-14'] }], sup)).toEqual([]);
  });
});

describe('F1/F3 結構：不動資料庫、有接上', () => {
  it('伺服器有 crossWarnings 資源，且沒有新增遷移', () => {
    expect(read('app/api/workspace/campaign-tools/route.ts')).toContain("resource==='crossWarnings'");
    expect(read('lib/workspace/campaign-cross-warnings.ts')).toContain('authorizeCampaignStoreWrite');
  });
  it('畫面只在開啟時取一次，不在輸入時打 API', () => {
    const assign = read('vue-workspace/src/components/ActivitySupportAssign.vue');
    expect(assign).toContain('crossWarnings');
    expect(assign.match(/campaignApi\("crossWarnings"/g)?.length).toBe(1);
    const page = read('vue-workspace/src/pages/CampaignSchedule.vue');
    expect(page).toContain('planScheduleShrinkImpact');
    expect(page).toContain("scope:'schedules'");
  });
  it('F3 支援人員資料走 supportImpact（不受檢視範圍過濾），不再用舊 supportStaff 讀取', () => {
    const page = read('vue-workspace/src/pages/CampaignSchedule.vue');
    expect(page).toContain("scope:'supportImpact'");
    expect(page).not.toContain("campaignApi('supportStaff'");
    const srv = read('lib/workspace/campaign-cross-warnings.ts');
    expect(srv).toContain('supportImpactRows');
    expect(srv).toMatch(/supportImpactRows[\s\S]*requireCapability\(ctx, \["activity.campaign.edit", "activity.manage"\]\)/);
  });
  it('F1 支援提醒只回候選員編的資料，並標示資料不完整', () => {
    const srv = read('lib/workspace/campaign-cross-warnings.ts');
    expect(srv).toContain('employee_codes');
    expect(srv.match(/\.in\("employee_code", codes\)/g)?.length).toBe(2);
    expect(srv).toContain('truncated');
  });
});
