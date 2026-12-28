import { describe, expect, it } from 'vitest';
import type { LockSnapshot } from '@/lib/workspace/supervisor-pnl/calc';
import { buildChart, CHART_GROUPS, chartFileName, CHART_RATES, chartScopes, chartSvg, colorSlot, fmtShort, layoutPie, PIE_H, pieOf, rateOf, shareText } from '@/vue-workspace/src/lib/supervisor-pnl-chart';

// 每店每月 [營業收入合計, 營業毛利合計, 營業淨利]；健保固定占營業額 40%、毛利 20%，其餘為門市營收
const store = (id: string, sup: string | null, months: Record<number, [number, number, number]>): LockSnapshot['stores'][number] => ({
  store_id: id, code: id, short_name: `店${id}`, supervisor_name: sup,
  months: Object.fromEntries(Object.entries(months).map(([m, [opRevenue, opGp, net]]) => [m, { pick_margin: null, pick_gp: null, final: { opRevenue, opGp, net, revenue: opRevenue * 0.6, gp: opGp * 0.8, nhPoints: opRevenue * 0.4, nhGp: opGp * 0.2 } }])) as any,
});
const snap = (stores: LockSnapshot['stores']): LockSnapshot => ({ version: 1, year: 2027, template: {} as any, undecided_count: 0, stores });
const S = snap([
  store('1', '甲', { 1: [100, 30, 10], 2: [100, 30, 10] }),
  store('2', '甲', { 1: [50, 10, -20], 2: [50, 10, 5] }),
  store('3', '乙', { 1: [400, 90, 40], 2: [10, 5, 1] }),
  store('4', null, { 2: [20, 6, 3] }),
]);

describe('SP06 督導圓餅圖', () => {
  it('全區依督導加總，未指派另成一組，順序依全年營業額', () => {
    const c = buildChart(S, null, [1, 2]);
    expect(c.items.map((i) => [i.name, i.storeCount, { opRevenue: i.values.opRevenue, opGp: i.values.opGp, net: i.values.net }])).toEqual([
      ['乙', 1, { opRevenue: 410, opGp: 95, net: 41 }],
      ['甲', 2, { opRevenue: 300, opGp: 80, net: 5 }],
      ['未指派', 1, { opRevenue: 20, opGp: 6, net: 3 }],
    ]);
    expect(c.totals).toMatchObject({ opRevenue: 730, opGp: 181, net: 49 });
    expect(chartScopes(S).map((s) => [s.key, s.count])).toEqual([['乙', 1], ['甲', 2], ['', 1]]);
  });
  it('營收與健保分開：四項各自加總，且營收＋健保＝合計', () => {
    expect(CHART_GROUPS.map((g) => g.metrics.map((m) => m.key))).toEqual([['opRevenue', 'opGp', 'net'], ['revenue', 'gp', 'nhPoints', 'nhGp']]);
    const c = buildChart(S, null, [1, 2]);
    expect(c.totals.revenue).toBeCloseTo(438);
    expect(c.totals.nhPoints).toBeCloseTo(292);
    for (const v of [c.totals, ...c.items.map((i) => i.values)]) {
      expect(v.revenue + v.nhPoints).toBeCloseTo(v.opRevenue);
      expect(v.gp + v.nhGp).toBeCloseTo(v.opGp);
    }
    expect(pieOf(c, 'nhGp').slices.reduce((t, x) => t + x.share, 0)).toBeCloseTo(1);
    const { svg } = chartSvg({ title: '', subtitle: '', itemHeader: '督導區', chart: c });
    for (const t of ['營收營業額', '營收毛利額', '健保營業額', '健保毛利額']) expect(svg).toContain(t);
  });
  it('比率：各列與合計（用加總重算），毛利率－費用率＝淨利率', () => {
    expect(CHART_RATES.map((r) => r.title)).toEqual(['營業毛利率', '營業費用率', '淨利率']);
    const c = buildChart(S, null, [1, 2]);
    const texts = (v: (typeof c)['totals']) => CHART_RATES.map((r) => rateOf(r, v).text);
    expect(texts(c.items[0].values)).toEqual(['23.2%', '13.2%', '10.0%']);
    expect(texts(c.totals)).toEqual(['24.8%', '18.1%', '6.7%']); // 181/730、132/730、49/730，不是各列平均
    for (const v of [c.totals, ...c.items.map((i) => i.values)]) {
      const [gross, expense, net] = CHART_RATES.map((r) => r.part(v) / v.opRevenue);
      expect(gross - expense).toBeCloseTo(net);
    }
    const loss = buildChart(S, '甲', [1]).items[1].values;
    expect(rateOf(CHART_RATES[2], loss)).toEqual({ text: '-40.0%', neg: true });
    expect(rateOf(CHART_RATES[2], { ...loss, net: -0.001 })).toEqual({ text: '0.0%', neg: false });
    expect(CHART_RATES.map((r) => rateOf(r, { ...loss, opRevenue: 0 }).text)).toEqual(['—', '—', '—']);
    const { svg } = chartSvg({ title: '', subtitle: '', itemHeader: '督導區', chart: c });
    for (const r of CHART_RATES) expect(svg).toContain(`>${r.title}</text>`);
    expect(svg).toContain('>24.8%</text>');
  });
  it('切換期間順序與顏色不變，還沒開幕的不列', () => {
    expect(buildChart(S, null, [2]).items.map((i) => [i.name, i.color])).toEqual([['乙', 0], ['甲', 1], ['未指派', 2]]);
    expect(buildChart(S, null, [1]).items.map((i) => i.name)).toEqual(['乙', '甲']);
  });
  it('單一督導區每項一家門市；虧損不進圓餅，占比以獲利合計為底', () => {
    const c = buildChart(S, '甲', [1]);
    expect(c.items.map((i) => i.key)).toEqual(['1', '2']);
    const p = pieOf(c, 'net');
    expect(p.slices.map((s) => [s.item.key, s.share])).toEqual([['1', 1]]);
    expect(p.losses.map((l) => [l.item.key, l.value])).toEqual([['2', -20]]);
    expect([p.positive, p.lossTotal, p.total]).toEqual([10, -20, -10]);
    expect(shareText(-20, p)).toBe('—');
    expect(layoutPie(p)[0].path).not.toContain('NaN');
  });
  it('全部虧損時沒有切片也不出錯', () => {
    const p = pieOf(buildChart(snap([store('1', '甲', { 1: [10, 1, -5] })]), null, [1]), 'net');
    expect(p.slices).toEqual([]);
    expect(layoutPie(p)).toEqual([]);
  });
  it('標籤同一側不重疊、不超出畫布，並同時有百分比與金額', () => {
    const many = snap(Array.from({ length: 30 }, (_, i) => store(String(i), '甲', { 1: [i ? 1e6 : 5e8, 1e5, 1e4] })));
    const labels = layoutPie(pieOf(buildChart(many, '甲', [1]), 'opRevenue')).flatMap((a) => (a.label ? [a.label] : []));
    for (const side of ['start', 'end']) {
      const ys = labels.filter((l) => l.anchor === side).map((l) => l.y).sort((a, b) => a - b);
      ys.forEach((y, i) => {
        expect(y).toBeGreaterThanOrEqual(16);
        expect(y).toBeLessThanOrEqual(PIE_H - 16);
        if (i) expect(y - ys[i - 1]).toBeGreaterThanOrEqual(33.8);
      });
    }
    expect(labels.find((l) => l.name === '店0')).toMatchObject({ share: '94.5%', amount: '5.00 億' });
  });
  it('數字短寫、顏色不循環、檔名與下載圖跳脫字元', () => {
    expect([fmtShort(486_500_000), fmtShort(99_996_000), fmtShort(46_770_000), fmtShort(-947_035), fmtShort(9_000)]).toEqual(['4.87 億', '1.00 億', '4,677 萬', '-95 萬', '9,000']);
    expect([0, 7, 8, 9, 10].map(colorSlot)).toEqual([0, 7, 8, 9, 8]);
    expect(chartFileName(2027, '全區', '1 月')).toBe('督導圓餅圖_2027_全區_1月.png');
    const { svg } = chartSvg({ title: 'A<b>', subtitle: '', itemHeader: '門市', chart: buildChart(S, '甲', [1]) });
    expect(svg).toContain('A&lt;b&gt;');
    expect(svg).toContain('虧損 1 個');
    expect(svg).not.toMatch(/NaN|undefined/);
  });
});
