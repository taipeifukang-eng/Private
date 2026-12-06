import { describe, expect, it } from 'vitest';
import { ALL_SHEET, DETAIL_HEADERS, TRUNCATED_NOTE, readAllPages, DIFF_SHEET, SUMMARY_SHEET, buildReportSheets, canExportReport, followUpText, normalizeForExport, taipeiTime } from '@/lib/workspace/general-affairs/stocktake-export';

const plan = { id: 'p1', plan_no: 'ST-1', name: '測試盤點', status: 'CLOSED', stocktake_type: 'FULL', created_by_name: '總務', created_at: '2026-12-05T00:00:00Z', submitted_by_name: '總務', submitted_at: '2026-12-05T01:00:00Z', approved_by_name: '主管', approved_at: '2026-12-05T02:30:00Z', approved_note: '核准結案' };
const units = [{ id: 'u1', unit_kind: 'STORE', label: 'VW001 門市' }];
const base = { plan_id: 'p1', unit_id: 'u1' };
const items = [
  { ...base, id: 'i1', item_kind: 'EQUIPMENT', equipment_id: 'e1', item_name: '相符印表機', count_result: 'PRESENT' },
  { ...base, id: 'i2', item_kind: 'EQUIPMENT', equipment_id: 'e2', item_name: '遺失掃描器', count_result: 'ABSENT', counted_by_name: '店長', counted_at: '2026-12-05T00:10:00Z', recount_result: 'ABSENT', recounted_by_name: '總務', recounted_at: '2026-12-05T00:20:00Z', snap_status: 'ACTIVE' },
  { ...base, id: 'i3', item_kind: 'SURPLUS', equipment_id: null, item_name: '清冊外電腦', count_result: null },
  { ...base, id: 'i4', item_kind: 'EQUIPMENT', equipment_id: 'e4', item_name: '地點不符', count_result: 'PRESENT', location_mismatch: true, actual_location_text: '倉庫後方' },
  { ...base, id: 'i5', item_kind: 'EQUIPMENT', equipment_id: 'e5', item_name: '未盤設備' },
];
const scraps = [{ equipment_id: 'e2', scrap_no: 'SC-9', status: 'DRAFT' }];
const todos = [{ item_id: 'i3', status: 'OPEN' }];

describe('盤點匯出：權限', () => {
  it('與差異報告相同：管理、核准、查看任一即可；只有初盤權限不行', () => {
    expect(canExportReport({ manage: true, approve: false, view: false })).toBe(true);
    expect(canExportReport({ manage: false, approve: true, view: false })).toBe(true);
    expect(canExportReport({ manage: false, approve: false, view: true })).toBe(true);
    expect(canExportReport({ manage: false, approve: false, view: false })).toBe(false);
  });
});

describe('盤點匯出：時間與分類', () => {
  it('時間用台北時區', () => {
    expect(taipeiTime('2026-12-05T02:30:00Z')).toBe('2026-12-05 10:30:00');
    expect(taipeiTime(null)).toBe('');
    expect(taipeiTime('不是時間')).toBe('');
  });
  it('分類：盤虧、盤盈、資料不符、未盤', () => {
    const tag = (id: string) => normalizeForExport(items.find((x) => x.id === id)!).tags;
    expect(tag('i1')).toEqual([]);
    expect(tag('i2')).toEqual(['MISSING']);
    expect(tag('i3')).toEqual(['SURPLUS']);
    expect(tag('i4')).toEqual(['MISMATCH']);
    expect(tag('i5')).toEqual(['UNCOUNTED']);
  });
});

describe('盤點匯出：分頁資料', () => {
  const s = buildReportSheets({ plan, units, items, scraps, todos });
  it('摘要含核准人、核准時間、意見與各類筆數', () => {
    const m = new Map(s.summary);
    expect(m.get('計畫號')).toBe('ST-1');
    expect(m.get('核准人')).toBe('主管');
    expect(m.get('核准時間')).toBe('2026-12-05 10:30:00');
    expect(m.get('核准意見')).toBe('核准結案');
    expect(m.get('狀態')).toBe('已結案');
    expect(m.get('範圍')).toBe('門市：VW001 門市');
    expect([m.get('應盤項目數'), m.get('相符項目數'), m.get('盤盈'), m.get('盤虧'), m.get('資料不符（保管人／位置／標籤）'), m.get('未盤')]).toEqual([5, 1, 1, 1, 1, 1]);
    expect(m.get('補建卡待辦（待處理／已完成／已取消）')).toBe('1／0／0');
  });
  it('差異明細只含有差異的項目（4 筆）；全部明細含相符（5 筆）', () => {
    expect(s.diff.map((r) => r['差異類型'])).toEqual(['盤虧', '盤盈', '資料不符', '未盤']);
    expect(s.all).toHaveLength(5);
    expect(s.all[0]['差異類型']).toBe('相符');
    expect(Object.keys(s.diff[0])).toEqual([...DETAIL_HEADERS]);
  });
  it('盤虧列帶報廢單草稿、初複盤人與台北時間；盤盈列帶補建卡待辦狀態', () => {
    const miss = s.diff[0];
    expect(miss['處理結果']).toBe('報廢單 SC-9（草稿）');
    expect(miss['初盤人']).toBe('店長');
    expect(miss['初盤時間']).toBe('2026-12-05 08:10:00');
    expect(miss['複盤結果']).toBe('不在');
    expect(miss['單位']).toBe('VW001 門市');
    expect(s.diff[1]['處理結果']).toBe('補建卡待辦（待處理）');
    expect(s.diff[2]['實盤狀況']).toBe('位置不符（實際：倉庫後方）');
  });
  it('分頁名稱常數', () => {
    expect([SUMMARY_SHEET, DIFF_SHEET, ALL_SHEET]).toEqual(['摘要', '差異明細', '全部盤點明細']);
  });
  it('補建卡已取消會帶原因', () => {
    const it3 = normalizeForExport(items[2]);
    expect(followUpText(it3, [], [{ item_id: 'i3', status: 'CANCELLED', canceled_reason: '找不到' }], 'CLOSED')).toBe('補建卡待辦（已取消：找不到）');
  });
});

describe('盤點匯出：分頁讀完與截斷註記', () => {
  it('readAllPages 讀完所有頁（超過舊的 500 筆上限也不遺漏）', async () => {
    const data = Array.from({ length: 2500 }, (_, i) => ({ id: i }));
    const calls: Array<[number, number]> = [];
    const r = await readAllPages(async (from, to) => { calls.push([from, to]); return data.slice(from, to + 1); }, 1000, 10000);
    expect(r.rows).toHaveLength(2500);
    expect(r.truncated).toBe(false);
    expect(calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });
  it('剛好整頁結尾要再讀一頁確認沒有更多', async () => {
    const data = Array.from({ length: 2000 }, (_, i) => ({ id: i }));
    const r = await readAllPages(async (from, to) => data.slice(from, to + 1), 1000, 10000);
    expect(r.rows).toHaveLength(2000);
    expect(r.truncated).toBe(false);
  });
  it('超過上限仍滿頁：truncated = true，只回上限內的筆數', async () => {
    const r = await readAllPages(async (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i })), 1000, 3000);
    expect(r.rows).toHaveLength(3000);
    expect(r.truncated).toBe(true);
  });
  it('buildReportSheets：被截斷時摘要頁有一行「資料被截斷」，沒截斷就沒有', () => {
    const cut = buildReportSheets({ plan, units, items, scraps, todos, truncated: true });
    expect(cut.summary.find(([k]) => k === '資料被截斷')?.[1]).toBe(TRUNCATED_NOTE);
    expect(buildReportSheets({ plan, units, items, scraps, todos }).summary.some(([k]) => k === '資料被截斷')).toBe(false);
  });
});

describe('盤點匯出：品號補值', () => {
  it('設備項目沒有品號時由設備→品號主檔補上；已有的、數量型的、對不到的不動', async () => {
    const { applyPartCodes } = await import('@/lib/workspace/general-affairs/stocktake-export');
    const rows = [
      { id: 'a', equipment_id: 'e1', part_code: null },
      { id: 'b', equipment_id: 'e2', part_code: 'KEEP' },
      { id: 'c', equipment_id: null, part_code: null },
      { id: 'd', equipment_id: 'e3', part_code: '' },
      { id: 'e', equipment_id: 'e4', part_code: null },
    ];
    const out = applyPartCodes(rows, new Map([['e1', 'p1'], ['e2', 'p1'], ['e3', null]]), new Map([['p1', 'XX0001001']]));
    expect(out.map((r) => r.part_code)).toEqual(['XX0001001', 'KEEP', null, '', null]);
    expect(rows[0].part_code).toBeNull();
  });
});
