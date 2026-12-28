// 各督導損益表「圖表」分頁的純邏輯（不含 Vue、不碰網路，Vitest 直接測）：
// 快照 → 督導區／門市七項數字（含健保的合計三項＋拆成門市營收與健保的四項）→ 圓餅切片與標籤位置 → 下載用的 SVG。
// 未鎖定的預覽也先用 buildLockSnapshot 組成同樣的快照再進來，所以預覽與鎖定後的圖用同一套數字。
import type { LockSnapshot } from "../../../lib/workspace/supervisor-pnl/calc";
import { ALL_MONTHS } from "../../../lib/workspace/supervisor-pnl/calc";
import { UNASSIGNED_LABEL } from "./supervisor-pnl-view";

export type ChartMetric = "opRevenue" | "opGp" | "net" | "revenue" | "gp" | "nhPoints" | "nhGp";
export interface MetricDef {
  key: ChartMetric;
  title: string;
  source: string;
}
/** 第一排是合計，第二排把營業額與毛利拆成門市營收、健保兩塊（營收＋健保＝合計）。 */
export const CHART_GROUPS: Array<{ id: "total" | "split"; title: string; metrics: MetricDef[] }> = [
  {
    id: "total",
    title: "合計（含健保）",
    metrics: [
      { key: "opRevenue", title: "營業額", source: "營業收入合計（含健保）" },
      { key: "opGp", title: "毛利", source: "營業毛利合計（含健保）" },
      { key: "net", title: "淨利", source: "營業淨利（稅前）" },
    ],
  },
  {
    id: "split",
    title: "營收與健保分開看",
    metrics: [
      { key: "revenue", title: "營收營業額", source: "門市營收（不含健保）" },
      { key: "gp", title: "營收毛利額", source: "門市營收毛利（不含健保）" },
      { key: "nhPoints", title: "健保營業額", source: "健保處方點值" },
      { key: "nhGp", title: "健保毛利額", source: "健保毛利（一般×70＋慢×120）" },
    ],
  },
];
export const CHART_METRICS: MetricDef[] = CHART_GROUPS.flatMap((g) => g.metrics);

/** 分類色：固定順序不循環，第 9 個起用灰階（圖上有直接標名稱，不只靠顏色）。 */
export const PIE_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647", "#8a8f94", "#5f656b"];
export const PIE_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263", "#8f969b", "#b9bfc4"];
export const colorSlot = (i: number): number => (i < 8 ? i : 8 + (i % 2));

type Values = Record<ChartMetric, number>;
export interface ChartItem {
  /** 全區＝督導 key（未指派為空字串）；單一督導區＝門市 id */
  key: string;
  name: string;
  /** 全區才有：該區門市數 */
  storeCount: number | null;
  color: number;
  values: Values;
}
export interface ChartData {
  items: ChartItem[];
  totals: Values;
}

type SnapStore = LockSnapshot["stores"][number];
const supKey = (s: SnapStore) => s.supervisor_name?.trim() || "";
const zero = (): Values => ({ opRevenue: 0, opGp: 0, net: 0, revenue: 0, gp: 0, nhPoints: 0, nhGp: 0 });
function sumStores(stores: SnapStore[], months: number[]): Values {
  const out = zero();
  for (const s of stores)
    for (const m of months) {
      const f = s.months[m]?.final;
      if (f) for (const { key } of CHART_METRICS) out[key] += f[key] ?? 0;
    }
  return out;
}

/** 快照裡的督導區（圖表的範圍選單用），依名稱排序、未指派排最後。 */
export function chartScopes(snap: LockSnapshot): Array<{ key: string; name: string; count: number }> {
  const n = new Map<string, number>();
  for (const s of snap.stores) n.set(supKey(s), (n.get(supKey(s)) ?? 0) + 1);
  return [...n]
    .map(([key, count]) => ({ key, name: key || UNASSIGNED_LABEL, count }))
    .sort((a, b) => (a.key === "" ? 1 : b.key === "" ? -1 : a.name.localeCompare(b.name, "zh-Hant-TW")));
}

/**
 * scope 為 null＝全區（每項一個督導區），否則為該督導區（每項一家門市）。
 * 順序與顏色固定用「全年營業額由大到小」決定，切換月／季／年或換到另一張圓餅都不會變色。
 */
export function buildChart(snap: LockSnapshot, scope: string | null, months: number[]): ChartData {
  const groups = new Map<string, { name: string; stores: SnapStore[] }>();
  for (const s of snap.stores) {
    if (scope !== null && supKey(s) !== scope) continue;
    const key = scope === null ? supKey(s) : s.store_id;
    const g = groups.get(key) ?? { name: scope === null ? key || UNASSIGNED_LABEL : s.short_name, stores: [] };
    g.stores.push(s);
    groups.set(key, g);
  }
  const items = [...groups]
    .map(([key, g]) => ({ key, ...g, year: sumStores(g.stores, ALL_MONTHS).opRevenue }))
    .sort((a, b) => b.year - a.year || a.name.localeCompare(b.name, "zh-Hant-TW"))
    .map((g, i): ChartItem => ({
      key: g.key,
      name: g.name,
      storeCount: scope === null ? g.stores.length : null,
      color: colorSlot(i),
      values: sumStores(g.stores, months),
    }))
    // 該期間還沒開幕（各項都是 0）的不列
    .filter((it) => CHART_METRICS.some(({ key }) => it.values[key] !== 0));
  const totals = zero();
  for (const it of items) for (const { key } of CHART_METRICS) totals[key] += it.values[key];
  return { items, totals };
}

export interface PieSlice {
  item: ChartItem;
  value: number;
  /** 占正數合計的比例（0～1） */
  share: number;
}
export interface PieData {
  slices: PieSlice[];
  /** 正數合計（圓餅的 100%） */
  positive: number;
  /** 負數項目，虧最多的在前 */
  losses: Array<{ item: ChartItem; value: number }>;
  lossTotal: number;
  total: number;
}
/** 圓餅只畫正數；負數另外列出（問卷 C2）。 */
export function pieOf(chart: ChartData, metric: ChartMetric): PieData {
  const all = chart.items.map((item) => ({ item, value: item.values[metric] }));
  const pos = all.filter((x) => x.value > 0);
  const losses = all.filter((x) => x.value < 0).sort((a, b) => a.value - b.value);
  const positive = pos.reduce((t, x) => t + x.value, 0);
  return {
    slices: pos.map((x) => ({ ...x, share: x.value / positive })),
    positive,
    losses,
    lossTotal: losses.reduce((t, x) => t + x.value, 0),
    total: chart.totals[metric],
  };
}

/* ---------------- 數字 ---------------- */
export const fmtFull = (v: number): string => {
  const n = Math.round(v);
  return (n === 0 ? 0 : n).toLocaleString("en-US");
};
/** 圖上用的短寫：4.87 億、4,677 萬 */
export function fmtShort(v: number): string {
  const a = Math.abs(v);
  // 9,999.5 萬以上四捨五入會變成 10,000 萬，直接用億
  if (a >= 99_995_000) return `${(v / 1e8).toFixed(2)} 億`;
  if (a >= 10_000) return `${Math.round(v / 1e4).toLocaleString("en-US")} 萬`;
  return fmtFull(v);
}
export const fmtShare = (s: number): string => `${(s * 100).toFixed(1)}%`;
/** 某項在表格的占比；負數與沒有正數時為「—」 */
export const shareText = (value: number, pie: PieData): string => (value > 0 && pie.positive > 0 ? fmtShare(value / pie.positive) : "—");

/** 數字表的比率欄，排在第一組（合計）之後；營業費用＝營業毛利－營業淨利（同 calc.ts 的 expenses），故毛利率－費用率＝淨利率。 */
export const CHART_RATES: Array<{ title: string; hint: string; part: (v: Values) => number }> = [
  { title: "營業毛利率", hint: "營業毛利 ÷ 營業收入合計", part: (v) => v.opGp },
  { title: "營業費用率", hint: "（營業毛利 − 營業淨利）÷ 營業收入合計", part: (v) => v.opGp - v.net },
  { title: "淨利率", hint: "營業淨利 ÷ 營業收入合計", part: (v) => v.net },
];
/** 營業額不是正數時為「—」；先四捨五入到一位小數，避免出現 -0.0% */
export function rateOf(rate: (typeof CHART_RATES)[number], v: Values): { text: string; neg: boolean } {
  if (!(v.opRevenue > 0)) return { text: "—", neg: false };
  const n = Math.round((rate.part(v) / v.opRevenue) * 1000) / 1000;
  return { text: fmtShare(n === 0 ? 0 : n), neg: n < 0 };
}

/* ---------------- 圓餅幾何 ---------------- */
export const PIE_W = 480;
export const PIE_H = 350;
const CX = PIE_W / 2;
const CY = PIE_H / 2;
const R = 104;
const LABEL_GAP = 34;
/** 一邊最多排得下的標籤數 */
const SIDE_MAX = Math.floor((PIE_H - 10) / LABEL_GAP);

/** 兩行：名稱一行、「百分比・金額」一行。每側只有約 106 單位寬，擠在同一行時 5 字以上的名稱會把百分比切掉。 */
export interface PieLabel {
  x: number;
  y: number;
  anchor: "start" | "end";
  line: string;
  name: string;
  share: string;
  amount: string;
}
export interface PieArc {
  key: string;
  color: number;
  path: string;
  slice: PieSlice;
  label: PieLabel | null;
}
const r1 = (n: number) => Math.round(n * 10) / 10;
const at = (a: number, r: number): [number, number] => [CX + r * Math.sin(a), CY - r * Math.cos(a)];

export function layoutPie(pie: PieData): PieArc[] {
  let start = 0;
  const arcs = pie.slices.map((slice) => {
    const end = start + slice.share * Math.PI * 2;
    const mid = (start + end) / 2;
    let path: string;
    if (slice.share > 0.99999) {
      path = `M${CX} ${CY - R}A${R} ${R} 0 1 1 ${CX} ${CY + R}A${R} ${R} 0 1 1 ${CX} ${CY - R}Z`;
    } else {
      const [x0, y0] = at(start, R);
      const [x1, y1] = at(end, R);
      path = `M${CX} ${CY}L${x0.toFixed(2)} ${y0.toFixed(2)}A${R} ${R} 0 ${end - start > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}Z`;
    }
    start = end;
    return { arc: { key: slice.item.key, color: slice.item.color, path, slice, label: null } as PieArc, mid };
  });
  for (const right of [true, false]) {
    let side = arcs.filter((a) => Math.sin(a.mid) >= 0 === right);
    // 太擠時只標較大的，其餘看表格
    if (side.length > SIDE_MAX) {
      const keep = new Set([...side].sort((a, b) => b.arc.slice.share - a.arc.slice.share).slice(0, SIDE_MAX));
      side = side.filter((a) => keep.has(a));
    }
    const pts = side.map((a) => ({ a, y: at(a.mid, R + 20)[1] })).sort((p, q) => p.y - q.y);
    const half = LABEL_GAP / 2;
    pts.forEach((p, i) => (p.y = Math.max(p.y, i ? pts[i - 1].y + LABEL_GAP : half)));
    for (let i = pts.length - 1; i >= 0; i--) pts[i].y = Math.min(pts[i].y, i === pts.length - 1 ? PIE_H - half : pts[i + 1].y - LABEL_GAP);
    for (const { a, y } of pts) {
      const [ax, ay] = at(a.mid, R + 2);
      const [bx, by] = at(a.mid, R + 10);
      const x = right ? CX + R + 26 : CX - R - 26;
      const s = a.arc.slice;
      a.arc.label = {
        x: right ? x + 4 : x - 4,
        y: r1(y),
        anchor: right ? "start" : "end",
        line: `${r1(ax)},${r1(ay)} ${r1(bx)},${r1(by)} ${x},${r1(y)}`,
        name: s.item.name.length > 5 ? `${s.item.name.slice(0, 5)}…` : s.item.name,
        share: fmtShare(s.share),
        amount: fmtShort(s.value),
      };
    }
  }
  return arcs.map((a) => a.arc);
}

/* ---------------- 下載用 SVG（淺色，2240 寬：第二排四張圓餅各需 480，數字表另有三欄比率） ---------------- */
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export function chartSvg(args: { title: string; subtitle: string; itemHeader: string; chart: ChartData }): { svg: string; width: number; height: number } {
  const W = 2240;
  const PAD = 40;
  const INK = "#272c27";
  const MUTED = "#687066";
  const RED = "#a3372d";
  const out: string[] = [];
  const text = (x: number, y: number, s: string, o: { size?: number; fill?: string; weight?: number; anchor?: string } = {}) =>
    out.push(`<text x="${r1(x)}" y="${r1(y)}" font-size="${o.size ?? 16}" fill="${o.fill ?? INK}" font-weight="${o.weight ?? 400}" text-anchor="${o.anchor ?? "start"}">${esc(s)}</text>`);
  text(PAD, 62, args.title, { size: 32, weight: 700 });
  text(PAD, 94, args.subtitle, { fill: MUTED });

  const pies = CHART_METRICS.map((m) => ({ m, pie: pieOf(args.chart, m.key) }));
  let bottom = 94;
  for (const g of CHART_GROUPS) {
    const top = bottom + 46;
    text(PAD, top, g.title, { size: 20, weight: 700 });
    const colW = (W - PAD * 2) / g.metrics.length;
    pies.filter(({ m }) => g.metrics.includes(m)).forEach(({ m, pie }, i) => {
      const mid = PAD + colW * (i + 0.5);
      text(mid, top + 34, `${m.title}　${fmtShort(pie.total)}`, { size: 22, weight: 700, anchor: "middle" });
      text(mid, top + 58, m.source, { size: 14, fill: MUTED, anchor: "middle" });
      out.push(`<g transform="translate(${r1(mid - PIE_W / 2)} ${top + 66})">`);
      for (const a of layoutPie(pie)) {
        out.push(`<path d="${a.path}" fill="${PIE_LIGHT[a.color]}" stroke="#fff" stroke-width="2"/>`);
        if (!a.label) continue;
        out.push(`<polyline points="${a.label.line}" fill="none" stroke="#b5bbb0"/>`);
        text(a.label.x, a.label.y - 2, a.label.name, { size: 14, weight: 600, anchor: a.label.anchor });
        text(a.label.x, a.label.y + 14, `${a.label.share}・${a.label.amount}`, { size: 13, fill: MUTED, anchor: a.label.anchor });
      }
      if (!pie.slices.length) text(PIE_W / 2, PIE_H / 2, pie.losses.length ? "本期全部虧損，沒有圓餅可畫" : "本期沒有數字", { fill: MUTED, anchor: "middle" });
      out.push("</g>");
      let y = top + 66 + PIE_H + 24;
      if (pie.losses.length) {
        const x0 = mid - 170;
        const x1 = mid + 170;
        text(x0, y, `虧損 ${pie.losses.length} 個（未畫入圓餅，百分比為占獲利合計）`, { size: 14, weight: 700, fill: RED });
        for (const l of pie.losses) {
          y += 24;
          text(x0, y, l.item.name, { size: 15, fill: RED });
          text(x1, y, fmtFull(l.value), { size: 15, fill: RED, anchor: "end" });
        }
      }
      bottom = Math.max(bottom, y);
    });
  }

  // 數字表：名稱＋每張圖一組（金額、占比）；第一組（合計）之後插入比率欄
  const RATE_W = 110;
  const lead = CHART_GROUPS[0].metrics.length;
  const ratesW = RATE_W * CHART_RATES.length;
  const setW = (W - PAD - 10 - 280 - ratesW) / pies.length;
  const cols = pies.flatMap((_, i) => {
    const right = 280 + setW * (i + 1) + (i < lead ? 0 : ratesW);
    return [right - 78, right];
  });
  const rateX = (j: number) => 280 + setW * lead + RATE_W * (j + 1);
  const rates = (yy: number, v: Values, weight = 400) =>
    CHART_RATES.forEach((c, j) => {
      const r = rateOf(c, v);
      text(rateX(j), yy, r.text, { weight, anchor: "end", fill: r.neg ? RED : INK });
    });
  let y = bottom + 50;
  const rule = (yy: number, c = "#dce0d6") => out.push(`<line x1="${PAD}" x2="${W - PAD}" y1="${yy}" y2="${yy}" stroke="${c}"/>`);
  text(PAD + 10, y, args.itemHeader, { weight: 700 });
  pies.forEach(({ m, pie }, i) => {
    text(cols[i * 2], y, m.title, { weight: 700, anchor: "end" });
    text(cols[i * 2 + 1], y, pie.losses.length ? "占獲利" : "占比", { weight: 700, anchor: "end" });
  });
  CHART_RATES.forEach((c, j) => text(rateX(j), y, c.title, { weight: 700, anchor: "end" }));
  rule(y + 12, "#687066");
  for (const it of args.chart.items) {
    y += 36;
    out.push(`<rect x="${PAD + 10}" y="${y - 13}" width="14" height="14" rx="3" fill="${PIE_LIGHT[it.color]}"/>`);
    text(PAD + 34, y, it.storeCount == null ? it.name : `${it.name}（${it.storeCount} 店）`);
    pies.forEach(({ m, pie }, i) => {
      const v = it.values[m.key];
      text(cols[i * 2], y, fmtFull(v), { anchor: "end", fill: v < 0 ? RED : INK });
      text(cols[i * 2 + 1], y, shareText(v, pie), { anchor: "end" });
    });
    rates(y, it.values);
    rule(y + 12);
  }
  y += 36;
  text(PAD + 34, y, "合計", { weight: 700 });
  pies.forEach(({ pie }, i) => text(cols[i * 2], y, fmtFull(pie.total), { weight: 700, anchor: "end", fill: pie.total < 0 ? RED : INK }));
  rates(y, args.chart.totals, 700);
  const H = y + 40;
  return {
    width: W,
    height: H,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="'Microsoft JhengHei','PingFang TC','Noto Sans TC',sans-serif"><rect width="${W}" height="${H}" fill="#fff"/>${out.join("")}</svg>`,
  };
}
export const chartFileName = (year: number, scopeName: string, period: string): string =>
  `督導圓餅圖_${year}_${scopeName}_${period}.png`.replace(/[\\/:*?"<>|\s]+/g, "");
