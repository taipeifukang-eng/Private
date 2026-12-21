import { describe, expect, it } from 'vitest';
import { ALL_MONTHS, DEFAULT_TEMPLATE, planPickToggle, progressStats } from '@/lib/workspace/supervisor-pnl/calc';
import type { HqMonth, StoreMonthRow, SupMonth } from '@/lib/workspace/supervisor-pnl/types';
import {
  UNASSIGNED_LABEL,
  applyOpsToRows,
  buildColumnDefs,
  buildExportSheets,
  cellTags,
  chunkOps,
  computeColumns,
  diffSupUploads,
  diffValue,
  exceptionKeys,
  exportFileName,
  fmtCell,
  fmtPct,
  fmtDiff,
  groupBySupervisor,
  indexRowsByStore,
  isUndecided,
  listExceptions,
  parseNumberInput,
  periodLabel,
  periodMonths,
  pickState,
  planEditOps,
  scopeStores,
  sideEmpty,
  toWireOps,
  undecidedByStore,
  visibleStores,
  type PnlStoreInfo,
} from '@/vue-workspace/src/lib/supervisor-pnl-view';
import * as viewModule from '@/vue-workspace/src/lib/supervisor-pnl-view';
import * as calcModule from '@/lib/workspace/supervisor-pnl/calc';
import { PNL_ROWS, rowValue } from '@/lib/workspace/supervisor-pnl/rows';

const YEAR = 2027;
const ctx = { year: YEAR, template: DEFAULT_TEMPLATE };

const hq = (over: Partial<HqMonth> = {}): HqMonth => ({
  daily_gp: 30000,
  revenue_json: 2790000,
  days: 31,
  gross_margin_pct: 33.33,
  event_revenue: 0,
  opening_date: '2015-01-01',
  is_new: false,
  ...over,
});
const sup = (over: Partial<SupMonth> = {}): SupMonth => ({
  supervisor_label: 'A',
  daily_gp: 28000,
  gp_file: 868000,
  file_days: 31,
  one_off: 0,
  revenue_file: 2600000,
  revenue_source: 'file',
  implied_margin: 0.33,
  rx_general: 100,
  rx_chronic: 500,
  hc_pharmacist: 2,
  hc_staff: 3,
  hc_admin: 1,
  hc_parttime: 1,
  overtime: 0,
  bonus: 0,
  rent_house: 60000,
  rent_other: 1000,
  rent_source: 'file',
  repair: null,
  marketing: null,
  entertainment: null,
  stationery: null,
  issues: [],
  ...over,
});
const store = (id: string, shortName: string, supervisorName: string | null, code = id): PnlStoreInfo => ({
  id,
  code,
  shortName,
  supervisorName,
});
const STORES: PnlStoreInfo[] = [
  store('s1', '甲店', '王小明', '001'),
  store('s2', '乙店', '王小明', '002'),
  store('s3', '丙店', '李大華', '003'),
  store('s4', '丁店', null, '004'),
  store('s5', '戊店(無資料)', '李大華', '005'),
];
function row(store_id: string, month: number, over: Partial<StoreMonthRow> = {}): StoreMonthRow {
  return { store_id, month, hq: hq(), sup: sup(), manual: null, fixed_override: null, pick_revenue: null, pick_gp: null, ...over };
}
function fullRows(ids = ['s1', 's2', 's3', 's4']): StoreMonthRow[] {
  return ids.flatMap((id) => ALL_MONTHS.map((m) => row(id, m)));
}

describe('期間展開', () => {
  it('月、季、年對應的月份', () => {
    expect(periodMonths('m', 0)).toEqual([1]);
    expect(periodMonths('m', 11)).toEqual([12]);
    expect(periodMonths('q', 0)).toEqual([1, 2, 3]);
    expect(periodMonths('q', 3)).toEqual([10, 11, 12]);
    expect(periodMonths('y', 0)).toEqual(ALL_MONTHS);
  });
  it('期間標籤', () => {
    expect(periodLabel('m', 4)).toBe('5 月');
    expect(periodLabel('q', 1)).toBe('Q2');
    expect(periodLabel('y', 0)).toBe('全年');
  });
  it('整批點選（批次範圍、整區全採）已移除', () => {
    expect((viewModule as Record<string, unknown>).bulkSelection).toBeUndefined();
    expect((calcModule as Record<string, unknown>).planBulkPick).toBeUndefined();
  });
});

describe('門市分組與欄位', () => {
  it('只顯示總部或督導至少有一邊有資料的門市', () => {
    const rows = [row('s1', 1), row('s2', 1, { sup: null }), row('s3', 1, { hq: null, sup: sup() }), row('s4', 1, { hq: null, sup: null })];
    expect(visibleStores(STORES, rows).map((s) => s.id)).toEqual(['s1', 's2', 's3']);
  });
  it('督導依名稱排序、未指派排最後、組內依代號', () => {
    const g = groupBySupervisor([STORES[3], STORES[1], STORES[2], STORES[0]]);
    const named = ['李大華', '王小明'].sort((a, b) => a.localeCompare(b, 'zh-Hant-TW'));
    expect(g.map((x) => x.name)).toEqual([...named, UNASSIGNED_LABEL]);
    expect(g.find((x) => x.name === '王小明')!.stores.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(g[2].key).toBe('');
  });
  it('全區欄位：每區各店＋小計，最後全區合計；單區：各店＋區合計', () => {
    const g = groupBySupervisor(STORES.slice(0, 4));
    const all = buildColumnDefs(g, 'all');
    // 三個督導區（含未指派）：王小明 2 店、李大華 1 店、未指派 1 店；每區後接小計，最後全區合計
    expect(all.filter((c) => c.kind === 'store')).toHaveLength(4);
    expect(all.filter((c) => c.kind === 'sub')).toHaveLength(3);
    expect(all.map((c) => c.kind).slice(-2)).toEqual(['sub', 'total']);
    expect(all[2].kind === 'sub' || all[1].kind === 'sub').toBe(true);
    expect(all[all.length - 1].storeIds).toHaveLength(4);
    expect(all.find((c) => c.key === 'sub:王小明')?.storeIds).toEqual(['s1', 's2']);
    const one = buildColumnDefs(g, '王小明');
    expect(one.map((c) => c.label)).toEqual(['甲店', '乙店', '王小明 區合計']);
    expect(scopeStores(g, '王小明').map((s) => s.id)).toEqual(['s1', 's2']);
    expect(scopeStores(g, 'all')).toHaveLength(4);
  });
  it('欄位損益：小計等於各店相加、季＝三個月相加', () => {
    const rows = fullRows(['s1', 's2']);
    const g = groupBySupervisor(STORES.slice(0, 2));
    const defs = buildColumnDefs(g, '王小明');
    const m1 = computeColumns(defs, rows, [1], ctx);
    const total = m1[m1.length - 1];
    expect(total.sup.gp).toBe(m1[0].sup.gp + m1[1].sup.gp);
    const q1 = computeColumns(defs, rows, [1, 2, 3], ctx);
    expect(q1[0].hq.days).toBe(31 * 3);
    expect(q1[0].sup.gp).toBeCloseTo(m1[0].sup.gp * 3, 6);
    expect(q1[0].hq.monthCount).toBe(3);
  });
  it('只算需要的側（定案版不算總部欄、對照版不算定案欄）', () => {
    const defs = buildColumnDefs(groupBySupervisor(STORES.slice(0, 1)), 'all');
    const cmp = computeColumns(defs, fullRows(['s1']), [1], ctx, ['hq', 'sup']);
    expect(cmp[0].final.n).toBe(0);
    const fin = computeColumns(defs, fullRows(['s1']), [1], ctx, ['final']);
    expect(fin[0].hq.n).toBe(0);
    expect(fin[0].final.n).toBe(1);
  });
});

describe('點選範圍展開', () => {
  const rows = fullRows(['s1', 's2']);
  it('月檢視點單店一格：只設該店該月該科目', () => {
    const ops = planPickToggle(rows, YEAR, { storeIds: ['s1'], months: [3] }, 'margin', 'hq');
    expect(ops).toEqual([{ type: 'pick', store_id: 's1', month: 3, key: 'pick_revenue', value: 'hq' }]);
  });
  it('季檢視點一格＝該期三個月；小計格＝整區各店', () => {
    const ops = planPickToggle(rows, YEAR, { storeIds: ['s1', 's2'], months: [4, 5, 6] }, 'gp', 'sup');
    expect(ops).toHaveLength(6);
    expect(new Set(ops.map((o) => o.month))).toEqual(new Set([4, 5, 6]));
    expect(new Set(ops.map((o) => o.store_id))).toEqual(new Set(['s1', 's2']));
    expect(ops.every((o) => o.key === 'pick_gp' && o.value === 'sup')).toBe(true);
  });
  it('再點一次（全部已選同側）→ 取消；部分已選 → 全部設成該側', () => {
    const picked = applyOpsToRows(rows, planPickToggle(rows, YEAR, { storeIds: ['s1'], months: [1, 2, 3] }, 'margin', 'hq'), YEAR);
    expect(pickState(picked, YEAR, ['s1'], [1, 2, 3], 'margin', 'hq')).toBe('sel');
    const off = planPickToggle(picked, YEAR, { storeIds: ['s1'], months: [1, 2, 3] }, 'margin', 'hq');
    expect(off.every((o) => o.value === null)).toBe(true);
    expect(pickState(picked, YEAR, ['s1'], [1, 2, 3, 4], 'margin', 'hq')).toBe('part');
    const more = planPickToggle(picked, YEAR, { storeIds: ['s1'], months: [1, 2, 3, 4] }, 'margin', 'hq');
    expect(more.every((o) => o.value === 'hq')).toBe(true);
    expect(pickState(picked, YEAR, ['s2'], [1], 'margin', 'hq')).toBe('');
  });
  it('開幕前月份不納入點選格', () => {
    const r = [row('s1', 1, { hq: hq({ opening_date: '2027-03-10' }) }), row('s1', 3, { hq: hq({ opening_date: '2027-03-10' }) })];
    expect(planPickToggle(r, YEAR, { storeIds: ['s1'], months: [1, 3] }, 'gp', 'hq')).toHaveLength(1);
  });
});

describe('定案進度', () => {
  it('依範圍統計已選、未選與各側格數', () => {
    const rows = fullRows(['s1', 's2']);
    const ops = [
      ...planPickToggle(rows, YEAR, { storeIds: ['s1'], months: [1] }, 'margin', 'hq'),
      ...planPickToggle(rows, YEAR, { storeIds: ['s1'], months: [1] }, 'gp', 'sup'),
    ];
    const r2 = applyOpsToRows(rows, ops, YEAR);
    const p = progressStats(r2, YEAR, { storeIds: ['s1', 's2'], months: [1] });
    expect(p).toEqual({ total: 4, done: 2, undecided: 2, hq: 1, sup: 1 });
    expect(progressStats(r2, YEAR, { storeIds: ['s1', 's2'], months: ALL_MONTHS }).total).toBe(48);
  });
  it('未點選依門市彙整', () => {
    const out = undecidedByStore(
      [{ store_id: 's1' }, { store_id: 's1' }, { store_id: 's2' }, { store_id: 'zz' }],
      STORES,
    );
    expect(out[0]).toEqual({ name: '甲店', count: 2 });
    expect(out).toHaveLength(3);
  });
});

describe('寫入操作與樂觀更新', () => {
  it('pick 傳輸 key：pick_revenue→margin、pick_gp→gp，其餘保持', () => {
    const w = toWireOps([
      { type: 'pick', store_id: 's1', month: 1, key: 'pick_revenue', value: 'hq' },
      { type: 'manual', store_id: 's1', month: 1, key: 'overtime', value: 1000 },
    ]);
    // 營收毛利率（pick_revenue）在 API 上叫 margin；gp 只去掉前綴
    expect(w.map((o) => o.key)).toEqual(['margin', 'overtime']);
    expect(toWireOps([{ type: 'pick', store_id: 's1', month: 1, key: 'pick_gp', value: null }])[0].key).toBe('gp');
  });
  it('拆批不超過上限、保持順序', () => {
    const chunks = chunkOps(Array.from({ length: 12001 }, (_, i) => i), 5000);
    expect(chunks.map((c) => c.length)).toEqual([5000, 5000, 2001]);
    expect(chunks[1][0]).toBe(5000);
    expect(chunkOps([], 5000)).toEqual([]);
  });
  it('不改原陣列；列不存在時建立；點選清除督導數字已變更旗標', () => {
    const rows = [row('s1', 1, { pick_revenue: 'sup', sup_changed_after_pick: true })];
    const next = applyOpsToRows(rows, [{ type: 'pick', store_id: 's1', month: 1, key: 'pick_revenue', value: 'hq' }, { type: 'pick', store_id: 's9', month: 2, key: 'gp', value: 'sup' }], YEAR);
    expect(rows[0].pick_revenue).toBe('sup');
    expect(next.find((r) => r.store_id === 's1')).toMatchObject({ pick_revenue: 'hq', sup_changed_after_pick: false });
    expect(next.find((r) => r.store_id === 's9')).toMatchObject({ month: 2, pick_gp: 'sup', hq: null, sup: null });
  });
  it('manual／fixed_override 設值與取消（清到空物件變 null）', () => {
    let rows = [row('s1', 1)];
    rows = applyOpsToRows(rows, [{ type: 'manual', store_id: 's1', month: 1, key: 'overtime', value: 5000 }, { type: 'fixed_override', store_id: 's1', month: 1, key: 'utilities', value: 0 }], YEAR);
    expect(rows[0].manual).toEqual({ overtime: 5000 });
    expect(rows[0].fixed_override).toEqual({ utilities: 0 });
    expect(listExceptions(rows)).toEqual([{ store_id: 's1', month: 1, keys: ['utilities'] }]);
    rows = applyOpsToRows(rows, [{ type: 'manual', store_id: 's1', month: 1, key: 'overtime', value: null }, { type: 'fixed_override', store_id: 's1', month: 1, key: 'utilities', value: null }], YEAR);
    expect(rows[0].manual).toBeNull();
    expect(rows[0].fixed_override).toBeNull();
    expect(listExceptions(rows)).toEqual([]);
  });
  it('例外科目依範圍收集', () => {
    const rows = [row('s1', 1, { fixed_override: { telecom: 100 } }), row('s1', 2, { fixed_override: { misc: 0 } }), row('s2', 1)];
    const idx = indexRowsByStore(rows);
    expect([...exceptionKeys(idx, ['s1'], [1])]).toEqual(['telecom']);
    expect([...exceptionKeys(idx, ['s1', 's2'], [1, 2])].sort()).toEqual(['misc', 'telecom']);
    expect(exceptionKeys(idx, ['s2'], [1]).size).toBe(0);
  });
  it('補改表單只送有變動的欄位', () => {
    const ops = planEditOps('s1', 3, 'manual', { overtime: 1000, bonus: 500 }, { overtime: 1000, bonus: null, rent_house: 70000, repair: null });
    expect(ops).toEqual([
      { type: 'manual', store_id: 's1', month: 3, key: 'bonus', value: null },
      { type: 'manual', store_id: 's1', month: 3, key: 'rent_house', value: 70000 },
    ]);
    expect(planEditOps('s1', 3, 'fixed_override', null, { misc: null })).toEqual([]);
  });
  it('數字輸入：空白＝null、千分位、非數字＝undefined', () => {
    expect(parseNumberInput('')).toBeNull();
    expect(parseNumberInput(' 12,345 ')).toBe(12345);
    expect(parseNumberInput('0')).toBe(0);
    expect(parseNumberInput('abc')).toBeUndefined();
  });
});

describe('格式化與標示', () => {
  const lines = (over: Partial<StoreMonthRow> = {}) => computeColumns(buildColumnDefs(groupBySupervisor(STORES.slice(0, 1)), 'all'), [row('s1', 1, over)], [1], ctx)[0];
  const rowDef = (id: string) => PNL_ROWS.find((r) => r.id === id)!;
  it('金額千分位、營收毛利率兩位小數、範本空白科目顯示空白、無資料顯示 —', () => {
    const c = lines();
    expect(fmtCell(rowDef('gp'), c.sup)).toBe((28000 * 31).toLocaleString('zh-TW'));
    expect(fmtCell(rowDef('gpMargin'), c.hq, 'hq')).toBe('33.33%'); // 總部欄顯示 JSON 毛利率，兩位小數
    expect(fmtCell(rowDef('gpMargin'), c.sup, 'sup')).toMatch(/^\d+\.\d\d%$/);
    expect(fmtCell(rowDef('repair'), c.sup)).toBe('空白');
    expect(fmtCell(rowDef('headcount'), c.sup)).toBe('2／3／1／1');
    const none = lines({ hq: null });
    expect(sideEmpty(none.hq, 'hq')).toBe(true);
    expect(sideEmpty(none.sup, 'sup')).toBe(false);
    expect(lines({ sup: null }).sup.marks.noSup).toBe(1);
    expect(sideEmpty(lines({ sup: null }).sup, 'sup')).toBe(true);
  });
  it('差異：金額差額、比率百分點、只在有差異欄的列', () => {
    const c = lines();
    const d = diffValue(rowDef('gp'), c.sup, c.hq)!;
    expect(d).toBe(28000 * 31 - 30000 * 31);
    expect(fmtDiff(rowDef('gp'), d)).toBe('-62,000'.replace('-', '-'));
    expect(fmtDiff(rowDef('gp'), 1000)).toBe('+1,000');
    expect(fmtDiff(rowDef('gpMargin'), 1.234)).toBe('+1.23pt');
    expect(diffValue(rowDef('labor'), c.sup, c.hq)).toBeNull();
    expect(fmtDiff(rowDef('gp'), null)).toBe('—');
  });
  it('標示：推算、暫估、沿用、含活動、督導數字已變更、未定案', () => {
    const derived = lines({ sup: sup({ revenue_source: 'derived', revenue_file: null, implied_margin: 0.3 }) });
    expect(cellTags('revenue', derived.sup, 'sup').map((t) => t.text)).toContain('推算');
    const est = lines({ sup: sup({ revenue_source: 'estimated', revenue_file: null, implied_margin: null }) });
    expect(cellTags('revenue', est.sup, 'sup').map((t) => t.text)).toContain('暫估');
    expect(cellTags('revenue', est.hq, 'hq')).toEqual([]);
    const carried = lines({ sup: sup({ rent_source: 'carried' }) });
    expect(cellTags('rentHouse', carried.sup, 'sup').map((t) => t.text)).toContain('沿用');
    const ev = lines({ hq: hq({ event_revenue: 500000 }) });
    expect(cellTags('revenue', ev.hq, 'hq').map((t) => t.text)).toEqual(['含活動']);
    const changed = lines({ pick_revenue: 'sup', pick_gp: 'sup', sup_changed_after_pick: true });
    expect(cellTags('gpMargin', changed.final, 'final').map((t) => t.text)).toContain('督導數字已變更');
    expect(cellTags('revenue', changed.final, 'final').map((t) => t.text)).toEqual(['反推']);
    expect(isUndecided('revenue', changed.final)).toBe(false);
    expect(isUndecided('gpMargin', changed.final)).toBe(false);
    const open = lines();
    expect(isUndecided('revenue', open.final)).toBe(true);
    expect(isUndecided('gpMargin', open.final)).toBe(true);
    expect(isUndecided('gp', open.final)).toBe(true);
    expect(isUndecided('labor', open.final)).toBe(false);
  });
});

describe('匯出資料組裝', () => {
  const g = groupBySupervisor(STORES.slice(0, 4));
  const rows = fullRows(['s1', 's2', 's3', 's4']);
  it('每月一張＋年度彙總；加各季時多四張', () => {
    const s = buildExportSheets({ year: YEAR, view: 'cmp', groups: g, rows, template: DEFAULT_TEMPLATE });
    expect(s.map((x) => x.name)).toEqual([...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), '年度彙總']);
    const q = buildExportSheets({ year: YEAR, view: 'final', groups: g, rows, template: DEFAULT_TEMPLATE, withQuarters: true });
    expect(q.map((x) => x.name).slice(12)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', '年度彙總']);
  });
  it('對照版：每欄兩格（督導、總部），標題與科目列數正確，總部只填 ● 列', () => {
    const [jan] = buildExportSheets({ year: YEAR, view: 'cmp', groups: g, rows, template: DEFAULT_TEMPLATE });
    const defs = buildColumnDefs(g, 'all');
    expect(jan.aoa[0]).toHaveLength(1 + defs.length * 2);
    expect(jan.aoa[0][0]).toBe(`科目（${YEAR} 年 1 月）`);
    expect(jan.aoa[0][1]).toBe('甲店（督導）');
    expect(jan.aoa[0][2]).toBe('甲店（總部）');
    expect(jan.aoa).toHaveLength(1 + PNL_ROWS.length);
    const gpRow = jan.aoa.find((r) => r[0] === '營收毛利額')!;
    expect(gpRow[1]).toBe(28000 * 31);
    expect(gpRow[2]).toBe(30000 * 31);
    const laborRow = jan.aoa.find((r) => r[0] === '用人費用小計')!;
    expect(laborRow[2]).toBe('');
    const ratio = jan.aoa.find((r) => r[0] === '營收毛利率')!;
    expect(String(ratio[2])).toMatch(/%$/);
    expect(jan.aoa.find((r) => r[0] === '營業天數（總部設定）')![2]).toBe(31);
  });
  it('年度彙總的全區合計＝各月相加；全區合計欄在最後', () => {
    const sheets = buildExportSheets({ year: YEAR, view: 'cmp', groups: g, rows, template: DEFAULT_TEMPLATE });
    const idx = (s: (typeof sheets)[number]) => s.aoa[0].length - 2;
    const sumMonths = sheets.slice(0, 12).reduce((a, s) => a + (s.aoa.find((r) => r[0] === '營收毛利額')![idx(s)] as number), 0);
    const year = sheets[12];
    expect(year.aoa.find((r) => r[0] === '營收毛利額')![idx(year)]).toBe(sumMonths);
    expect(String(year.aoa[0][idx(year)])).toBe('全區合計（督導）');
  });
  it('定案版：每欄一格；點選總部的格子用總部值；附未點選格數', () => {
    const picked = applyOpsToRows(rows, planPickToggle(rows, YEAR, { storeIds: ['s1'], months: [1] }, 'gp', 'hq'), YEAR);
    const [jan] = buildExportSheets({ year: YEAR, view: 'final', groups: g, rows: picked, template: DEFAULT_TEMPLATE });
    const defs = buildColumnDefs(g, 'all');
    expect(jan.aoa[0]).toHaveLength(1 + defs.length);
    expect(jan.aoa.find((r) => r[0] === '營收毛利額')![1]).toBe(30000 * 31);
    const last = jan.aoa[jan.aoa.length - 1];
    expect(String(last[0])).toContain('未點選格數');
    expect(last[1]).toBe(1); // 甲店：毛利額已選、營收毛利率未選
  });
  it('開幕前月份該店不出現在數字（空白）；檔名依版本', () => {
    const r = rows.map((x) => (x.store_id === 's1' && x.month <= 2 ? { ...x, hq: hq({ opening_date: '2027-03-01' }) } : x));
    const [jan] = buildExportSheets({ year: YEAR, view: 'cmp', groups: g, rows: r, template: DEFAULT_TEMPLATE });
    expect(jan.aoa.find((x) => x[0] === '營收毛利額')![1]).toBe('');
    expect(exportFileName(2027, 'cmp')).toBe('各督導損益表_2027_對照版.xlsx');
    expect(exportFileName(2027, 'final')).toBe('各督導損益表_2027_定案版.xlsx');
  });
});

describe('督導重交前後差', () => {
  const a = [
    { store_id: 's1', month: 1, sup: sup({ daily_gp: 28000, rent_house: 60000 }) },
    { store_id: 's1', month: 2, sup: sup() },
  ];
  it('只列有變動的欄位；新增的店月不比較', () => {
    const b = [
      { store_id: 's1', month: 1, sup: sup({ daily_gp: 29000, rent_house: 60000, overtime: 800 }) },
      { store_id: 's1', month: 2, sup: sup() },
      { store_id: 's2', month: 1, sup: sup() },
    ];
    const d = diffSupUploads(a, b);
    expect(d).toEqual([
      { store_id: 's1', month: 1, field: 'daily_gp', before: 28000, after: 29000 },
      { store_id: 's1', month: 1, field: 'overtime', before: 0, after: 800 },
    ]);
    expect(diffSupUploads(null, b)).toEqual([]);
    expect(diffSupUploads(a, a)).toEqual([]);
  });
});

describe('採用後金額列（營業收入合計／營業毛利合計／營業淨利／稅／稅後損益）', () => {
  const NEW = [
    ['opRevenue', 'adoptedOpRevenue', '採用後營業收入合計'],
    ['opGp', 'adoptedOpGp', '採用後營業毛利合計'],
    ['net', 'adoptedNet', '採用後營業淨利'],
    ['tax', 'adoptedTax', '採用後營業稅／所得稅'],
    ['after', 'adoptedAfter', '採用後稅後損益'],
  ] as const;
  it('各在原列正下方，取 final 金額，未定案判斷同採用後營業額', () => {
    const ids = PNL_ROWS.map((r) => r.id);
    const cs = computeColumns(buildColumnDefs(groupBySupervisor(STORES.slice(0, 2)), 'all'), [row('s1', 4, { pick_revenue: 'hq', pick_gp: 'hq' }), row('s2', 4, {})], [4], ctx, ['hq', 'sup', 'final']);
    for (const [base, id, label] of NEW) {
      expect(ids[ids.indexOf(base) + 1]).toBe(id);
      const r = PNL_ROWS.find((x) => x.id === id)!;
      expect(r.label).toBe(label);
      expect(r.special).toBe('adopted');
      expect(r.key).toBe(base);
      expect(r.fmt).toBe('amount');
      for (const c of cs) {
        if (c.final.n === 0) continue;
        expect(rowValue(r, c.final)).toBe((c.final as any)[base]);
        expect(isUndecided(id, c.final)).toBe(isUndecided('adopted', c.final));
        expect(cellTags(id, c.final, 'final')).toEqual([]);
      }
    }
    // 點選總部後，採用後營業毛利合計與督導欄不同（跟著點選變）
    const s1 = cs.find((c) => c.key === 's1')!;
    expect(s1.final.opGp).not.toBe(s1.sup.opGp);
  });
});

describe('採用後比率列（營業毛利率／費用率／營業淨利率）', () => {
  const NEW = [
    ['opGpMargin', 'adoptedOpGpMargin', '採用後營業毛利率（含健保）', 'opGpMargin'],
    ['expenseRateGp', 'adoptedExpenseRate', '採用後費用率', 'expenseRate'],
    ['netRateGp', 'adoptedNetRate', '採用後營業淨利率', 'netRate'],
  ] as const;
  const cols = () =>
    computeColumns(buildColumnDefs(groupBySupervisor(STORES.slice(0, 2)), 'all'), [row('s1', 4, {}), row('s2', 4, {})], [4], ctx, ['hq', 'sup', 'final']);
  it('三列各在原比率列正下方，標籤正確且為採用後（special adopted、ratio）', () => {
    const ids = PNL_ROWS.map((r) => r.id);
    for (const [base, id, label, key] of NEW) {
      expect(ids[ids.indexOf(base) + 1]).toBe(id);
      const r = PNL_ROWS.find((x) => x.id === id)!;
      expect(r.label).toBe(label);
      expect(r.special).toBe('adopted');
      expect(r.key).toBe(key);
      expect(r.fmt).toBe('ratio');
    }
    expect(ids.indexOf('adoptedOpGpMargin')).toBeLessThan(ids.indexOf('adoptedExpenseRate'));
    expect(ids.indexOf('adoptedExpenseRate')).toBeLessThan(ids.indexOf('adoptedNetRate'));
  });
  it('取 final 值；小計與合計比率由加總金額重算，不是各店比率相加', () => {
    const cs = cols();
    for (const c of cs) {
      if (c.final.n === 0) continue;
      const r = PNL_ROWS.find((x) => x.id === 'adoptedOpGpMargin')!;
      expect(rowValue(r, c.final)).toBeCloseTo(c.final.opGp / c.final.opRevenue, 12);
      expect(fmtCell(r, c.final, 'final')).toBe(fmtPct(c.final.opGp / c.final.opRevenue, 1));
    }
    const stores = cs.filter((c) => c.kind === 'store' && c.final.n > 0);
    const agg = cs.find((c) => c.kind === 'total')!;
    if (stores.length >= 2) {
      const gp = stores.reduce((t, c) => t + c.final.opGp, 0);
      const rev = stores.reduce((t, c) => t + c.final.opRevenue, 0);
      expect(agg.final.opGpMargin).toBeCloseTo(gp / rev, 12);
    }
  });
  it('未定案：毛利額或毛利率未點選時三列都標未定案，點選後解除', () => {
    const c0 = computeColumns(buildColumnDefs(groupBySupervisor(STORES.slice(0, 1)), 'all'), [row('s1', 4, {})], [4], ctx, ['hq', 'sup', 'final'])[0];
    const c1 = computeColumns(buildColumnDefs(groupBySupervisor(STORES.slice(0, 1)), 'all'), [row('s1', 4, { pick_revenue: 'sup', pick_gp: 'sup' })], [4], ctx, ['hq', 'sup', 'final'])[0];
    for (const [, id] of NEW) {
      expect(isUndecided(id, c0.final)).toBe(isUndecided('adopted', c0.final));
      expect(isUndecided(id, c1.final)).toBe(isUndecided('adopted', c1.final));
      expect(cellTags(id, c0.final, 'final')).toEqual([]);
    }
  });
  it('匯出：對照版含三列（數字在督導欄、總部欄空白、百分比文字），位置同畫面；定案版沒有', () => {
    const g = groupBySupervisor(STORES.slice(0, 1));
    const rows = fullRows(['s1']);
    const cmp = buildExportSheets({ year: YEAR, view: 'cmp', groups: g, rows, template: DEFAULT_TEMPLATE })[0];
    const fin = buildExportSheets({ year: YEAR, view: 'final', groups: g, rows, template: DEFAULT_TEMPLATE })[0];
    const col = computeColumns(buildColumnDefs(g, 'all'), rows, [4], ctx, ['hq', 'sup', 'final'])[0];
    const labels = cmp.aoa.map((r) => r[0]);
    for (const [base, id, label, key] of NEW) {
      const i = labels.indexOf(label);
      expect(i).toBeGreaterThan(-1);
      expect(labels[i - 1]).toBe(PNL_ROWS.find((r) => r.id === base)!.label);
      expect(cmp.aoa[i][1]).toBe(fmtPct((col.final as any)[key], 1));
      expect(cmp.aoa[i][2]).toBe('');
      expect(fin.aoa.find((r) => r[0] === label)).toBeUndefined();
      void id;
    }
  });
});

describe('第 9 節畫面資料：採用後營業額、總部目標標示、毛利率格', () => {
  const lines = (over: Partial<StoreMonthRow> = {}, hqOver: Partial<HqMonth> = {}) =>
    computeColumns(buildColumnDefs(groupBySupervisor(STORES.slice(0, 1)), 'all'), [row('s1', 4, { hq: hq(hqOver), ...over })], [4], ctx, ['hq', 'sup', 'final'])[0];
  const rowDef = (id: string) => PNL_ROWS.find((r) => r.id === id)!;
  it('營業額列不可點；採用後營業額列在營業額列正下方；毛利率列可點選', () => {
    const ids = PNL_ROWS.map((r) => r.id);
    expect(ids[ids.indexOf('revenue') + 1]).toBe('adopted');
    expect(rowDef('revenue').pick).toBeUndefined();
    expect(rowDef('gpMargin').pick).toBe('margin');
    expect(rowDef('gp').pick).toBe('gp');
  });
  it('定案版營業額標示：兩項都採總部＝總部目標；其餘＝反推', () => {
    expect(cellTags('revenue', lines({ pick_revenue: 'hq', pick_gp: 'hq' }).final, 'final').map((t) => t.text)).toEqual(['總部目標']);
    expect(cellTags('revenue', lines({ pick_revenue: 'hq', pick_gp: 'sup' }).final, 'final').map((t) => t.text)).toEqual(['反推']);
  });
  it('採用後營業額：活動月且非兩項都採總部加註「含活動 +N」；兩項都採總部不加', () => {
    const ev = { event_revenue: 450000, daily_gp: 21500, days: 30, revenue_json: 2280000, gross_margin_pct: 34 };
    const a = lines({ pick_revenue: 'hq', pick_gp: 'sup' }, ev);
    expect(cellTags('adopted', a.final, 'final').map((t) => t.text)).toEqual(['含活動 +382,941']);
    const b = lines({ pick_revenue: 'hq', pick_gp: 'hq' }, ev);
    expect(cellTags('adopted', b.final, 'final')).toEqual([]);
    expect(isUndecided('adopted', lines({}, ev).final)).toBe(true);
    expect(isUndecided('adopted', b.final)).toBe(false);
  });
  it('督導毛利率格帶暫估／推算標示；沒有可用毛利率顯示「—」', () => {
    const est = lines({ sup: sup({ revenue_source: 'estimated', revenue_file: null, implied_margin: null }) });
    expect(cellTags('gpMargin', est.sup, 'sup').map((t) => t.text)).toContain('暫估');
    const none = lines({ hq: hq({ gross_margin_pct: 0 }) });
    expect(fmtCell(rowDef('gpMargin'), none.hq, 'hq')).toBe('—');
  });
  it('匯出：對照版有採用後營業額列（數字在督導欄），定案版沒有；欄名為營收毛利率', () => {
    const g = groupBySupervisor(STORES.slice(0, 1));
    const rows = fullRows(['s1']);
    const cmp = buildExportSheets({ year: YEAR, view: 'cmp', groups: g, rows, template: DEFAULT_TEMPLATE })[0];
    const ad = cmp.aoa.find((r) => r[0] === '採用後營業額（反推）')!;
    expect(typeof ad[1]).toBe('number');
    expect(ad[2]).toBe('');
    expect(cmp.aoa.find((r) => r[0] === '營收毛利率')).toBeTruthy();
    const fin = buildExportSheets({ year: YEAR, view: 'final', groups: g, rows, template: DEFAULT_TEMPLATE })[0];
    expect(fin.aoa.find((r) => r[0] === '採用後營業額（反推）')).toBeUndefined();
    expect(String(fin.aoa[fin.aoa.length - 1][0])).toContain('營收毛利率採用');
  });
});
